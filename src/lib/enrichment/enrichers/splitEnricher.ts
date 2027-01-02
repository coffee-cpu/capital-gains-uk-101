import { EnrichedTransaction, StockSplitEvent, TransactionWithHolding, parseRatioMultiplier } from '../../../types/transaction'
import type { SplitConflict } from '../../../types/cgt'
import { Enricher } from '../types'
import { withinSplitWindow } from '../../splits/splitWindow'
import { holdingKey } from '../../assetIdentity'
import { resolveOptionSplits } from '../../corporateActions/optionSplits'

type HoldingSplit = StockSplitEvent & { key: string }

/**
 * Extract stock split events from transactions
 * Converts STOCK_SPLIT transactions into StockSplitEvent records
 */
export function extractStockSplits(transactions: TransactionWithHolding[]): HoldingSplit[] {
  return dedupeSplitEvents(parseStockSplits(transactions)).kept
}

/**
 * Split records that were ignored because an earlier record of the same split
 * gave a different ratio. The earliest record is the one applied.
 */
export function findSplitConflicts(transactions: TransactionWithHolding[]): SplitConflict[] {
  return dedupeSplitEvents(parseStockSplits(transactions)).conflicts
}

/**
 * Parse STOCK_SPLIT transactions into split events, sorted by date
 */
function parseStockSplits(transactions: TransactionWithHolding[]): HoldingSplit[] {
  const splits: HoldingSplit[] = []

  for (const tx of transactions) {
    if (tx.type === 'STOCK_SPLIT' && tx.ratio) {
      try {
        const ratioMultiplier = parseRatioMultiplier(tx.ratio)

        splits.push({
          id: tx.id,
          key: holdingKey(tx),
          date: tx.date,
          symbol: tx.symbol,
          ratio: tx.ratio,
          ratioMultiplier,
          source: tx.source,
          originalTransaction: tx,
        })
      } catch (error) {
        // Invalid ratio format - skip this split
        console.warn(`Skipping invalid stock split ratio for ${tx.symbol} on ${tx.date}: ${tx.ratio}`)
      }
    }
  }

  // Sort by date (earliest first) to apply in chronological order
  return splits.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())
}

/**
 * Collapse repeated reports of the same split into one event.
 *
 * The same split often arrives more than once: from two brokers that both
 * held the shares, or from overlapping exports of one broker. Applying each
 * copy would multiply quantities by the ratio twice (10 shares becoming 1,000
 * after a 10:1 split), so events for the same symbol within a few days of
 * each other are treated as one split, keeping the earliest.
 *
 * @param splits Split events sorted by date (earliest first)
 */
function dedupeSplitEvents(
  splits: HoldingSplit[]
): { kept: HoldingSplit[]; conflicts: SplitConflict[] } {
  const kept: HoldingSplit[] = []
  const conflicts: SplitConflict[] = []

  for (const split of splits) {
    const duplicateOf = kept.find(existing =>
      existing.key === split.key && withinSplitWindow(existing.date, split.date)
    )

    if (!duplicateOf) {
      kept.push(split)
      continue
    }

    if (duplicateOf.ratioMultiplier !== split.ratioMultiplier) {
      conflicts.push({
        symbol: split.symbol,
        used: { id: duplicateOf.id, date: duplicateOf.date, ratio: duplicateOf.ratio, source: duplicateOf.source },
        ignored: { id: split.id, date: split.date, ratio: split.ratio, source: split.source },
      })
    }
  }

  return { kept, conflicts }
}

/**
 * Split Enricher
 *
 * Applies stock split adjustments per HMRC TCGA92/S127:
 * - Share reorganisations (including splits) do not create a disposal
 * - The new shares take on the acquisition date of the original shares
 * - Cost basis is preserved (quantity increases, price per share decreases proportionally)
 *
 * Forward normalization strategy:
 * - All quantities are normalized to the most recent split-adjusted units
 * - For a transaction before a 10:1 split, multiply quantity by 10, divide price by 10
 * - This ensures all quantities are comparable for CGT matching
 *
 * Options are adjusted by the broker's own option split rows, which also move
 * them to a new contract (see resolveOptionSplits).
 *
 * Populates fields:
 * - holding_symbol (options that split)
 * - split_adjusted_quantity
 * - split_adjusted_price
 * - split_multiplier
 * - applied_splits
 */
export class SplitEnricher implements Enricher {
  name = 'SplitEnricher'

  async enrich(transactions: EnrichedTransaction[]): Promise<EnrichedTransaction[]> {
    // Extract all stock split events
    const allSplits = extractStockSplits(transactions)

    // Group splits by symbol
    const splitsByHolding = new Map<string, HoldingSplit[]>()
    for (const split of allSplits) {
      const existing = splitsByHolding.get(split.key) || []
      existing.push(split)
      splitsByHolding.set(split.key, existing)
    }

    const { adjustments: optionAdjustments } = resolveOptionSplits(transactions)

    // Process each transaction
    return transactions.map((tx) => {
      const option = optionAdjustments.get(tx.id)
      if (option) {
        return {
          ...tx,
          holding_symbol: option.holdingSymbol,
          split_adjusted_quantity: tx.quantity !== null ? tx.quantity * option.multiplier : null,
          split_adjusted_price: tx.price !== null ? tx.price / option.multiplier : null,
          split_multiplier: option.multiplier,
          applied_splits: option.splitIds,
        }
      }

      // STOCK_SPLIT transactions themselves don't need normalization
      if (tx.type === 'STOCK_SPLIT') {
        return {
          ...tx,
          split_adjusted_quantity: null,
          split_adjusted_price: null,
          split_multiplier: 1.0,
          applied_splits: [],
        }
      }

      // Only BUY and SELL transactions have quantities/prices to adjust
      if (tx.type !== 'BUY' && tx.type !== 'SELL') {
        return {
          ...tx,
          split_adjusted_quantity: null,
          split_adjusted_price: null,
          split_multiplier: 1.0,
          applied_splits: [],
        }
      }

      // Get splits for this symbol
      const splits = splitsByHolding.get(holdingKey(tx)) || []

      // Find splits that occurred AFTER this transaction
      // (we need to normalize to the most recent units)
      const futureSplits = splits.filter(
        (split) => new Date(split.date).getTime() > new Date(tx.date).getTime()
      )

      // If no future splits, no adjustment needed
      if (futureSplits.length === 0) {
        return {
          ...tx,
          split_adjusted_quantity: tx.quantity,
          split_adjusted_price: tx.price,
          split_multiplier: 1.0,
          applied_splits: [],
        }
      }

      // Calculate cumulative multiplier (multiply all split ratios together)
      const cumulativeMultiplier = futureSplits.reduce(
        (mult, split) => mult * split.ratioMultiplier,
        1.0
      )

      // Apply normalization
      const adjustedQuantity = tx.quantity !== null ? tx.quantity * cumulativeMultiplier : null
      const adjustedPrice = tx.price !== null ? tx.price / cumulativeMultiplier : null

      return {
        ...tx,
        split_adjusted_quantity: adjustedQuantity,
        split_adjusted_price: adjustedPrice,
        split_multiplier: cumulativeMultiplier,
        applied_splits: futureSplits.map((s) => s.id),
      }
    })
  }
}
