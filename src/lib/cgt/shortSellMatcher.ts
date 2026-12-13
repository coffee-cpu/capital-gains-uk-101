import { BrokerType } from '../../types/broker'
import { EnrichedTransaction } from '../../types/transaction'
import { MatchingResult } from '../../types/cgt'
import { MatchingStage } from './pipeline'
import {
  getEffectiveQuantity,
  isAcquisition,
  isDisposal,
  groupByHolding,
  matchedAcquisition,
  createMatching,
} from './utils'

/**
 * Short Sell Matching Rule
 *
 * Short selling is when you sell shares you don't own, betting the price will fall.
 * You later buy shares to "cover" the short position.
 *
 * This matcher identifies short sells using the explicit `is_short_sell` flag
 * set by broker parsers (e.g., Schwab "Sell Short" action).
 *
 * Key points:
 * - Only transactions with `is_short_sell: true` are treated as short sells
 * - Short positions are matched against subsequent BUYs using FIFO
 * - The SELL is the disposal, the covering BUY is the acquisition
 * - Gain = SELL proceeds - BUY cost (profit if sold high, bought low)
 *
 * This rule runs BEFORE same-day, 30-day, and Section 104 rules.
 */

/**
 * Represents an open short position waiting to be covered
 */
interface ShortPosition {
  /** The original SELL transaction that opened the short */
  transaction: EnrichedTransaction
  /** Remaining quantity that hasn't been covered yet */
  remainingQuantity: number
}

/**
 * Apply short sell matching rule to transactions
 *
 * Identifies short sells using the explicit `is_short_sell` flag and matches
 * them against subsequent BUY transactions to cover the position.
 *
 * @param transactions All enriched transactions
 * @returns Array of matching results for short sell matches
 */
export function applyShortSellRule(
  transactions: EnrichedTransaction[]
): MatchingResult[] {
  const matchings: MatchingResult[] = []

  // Group by holding
  const byHolding = groupByHolding(transactions)

  for (const holdingTransactions of byHolding.values()) {
    // Sort chronologically, with short sells (disposals) before acquisitions on same day
    // This ensures short positions are opened before they can be covered
    const sorted = holdingTransactions.sort((a, b) => {
      const dateCompare = a.date.localeCompare(b.date)
      if (dateCompare !== 0) return dateCompare
      
      // On same day: short sells first, then other disposals, then acquisitions
      const aIsShortSell = isDisposal(a) && a.is_short_sell
      const bIsShortSell = isDisposal(b) && b.is_short_sell
      if (aIsShortSell && !bIsShortSell) return -1
      if (!aIsShortSell && bIsShortSell) return 1
      
      return 0
    })

    // Queue of open short positions (FIFO)
    const shortPositions: ShortPosition[] = []

    // Process each transaction in chronological order
    for (const tx of sorted) {
      const quantity = getEffectiveQuantity(tx)
      if (quantity <= 0) continue

      if (isDisposal(tx) && tx.is_short_sell) {
        // This is an explicit short sell - add to short positions queue
        shortPositions.push({
          transaction: tx,
          remainingQuantity: quantity,
        })
      } else if (isAcquisition(tx) && shortPositions.length > 0) {
        // IB replay already separates a cover from a new long position.
        // A same-day purchase opening a long belongs to the closing sale,
        // even when the balance of that sale opens a short.
        if (tx.source === BrokerType.INTERACTIVE_BROKERS && tx.type === 'OPTIONS_BUY_TO_OPEN') continue

        // BUY can cover open short positions
        let remainingBuyQuantity = quantity

        while (shortPositions.length > 0 && remainingBuyQuantity > 0) {
          const oldestShort = shortPositions[0]
          const quantityToMatch = Math.min(remainingBuyQuantity, oldestShort.remainingQuantity)

          // Create matching result: SELL (disposal) matched with BUY (acquisition)
          const matching = createShortSellMatching(
            oldestShort.transaction,
            tx,
            quantityToMatch
          )
          matchings.push(matching)

          // Update quantities
          remainingBuyQuantity -= quantityToMatch
          oldestShort.remainingQuantity -= quantityToMatch

          // Remove fully covered short positions
          if (oldestShort.remainingQuantity <= 0) {
            shortPositions.shift()
          }
        }
      }
    }
  }

  return matchings
}

/**
 * Create a matching result for a short sell
 *
 * @param disposal The SELL transaction (opening the short)
 * @param acquisition The BUY transaction (covering the short)
 * @param quantity The quantity matched
 */
function createShortSellMatching(
  disposal: EnrichedTransaction,
  acquisition: EnrichedTransaction,
  quantity: number
): MatchingResult {
  return createMatching('SHORT_SELL', disposal, [matchedAcquisition(acquisition, quantity)], quantity)
}


/**
 * Short Sell Rule Pipeline Stage
 *
 * Matches short sell disposals with subsequent covering acquisitions.
 * This stage runs first as it handles explicit short sell transactions.
 */
export const shortSellStage: MatchingStage = {
  name: 'short-sell',
  apply(context) {
    const matchings = applyShortSellRule(context.transactions)
    return {
      ...context,
      matchings: [...context.matchings, ...matchings],
    }
  },
}
