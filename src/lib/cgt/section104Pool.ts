import { fxAttribution } from '../fx/attribution'
import { holdingSymbol, isCryptoasset } from '../assetIdentity'
import { EnrichedTransaction, TransactionType } from '../../types/transaction'
import { Section104Pool, MatchingResult } from '../../types/cgt'
import { MatchingStage } from './pipeline'
import {
  isAcquisition,
  isDisposal,
  groupByHolding,
  MatchedQuantityTracker,
  calculateCostBasis,
  calculateGrossProceeds,
  hasGbpPrice,
  QUANTITY_EPSILON,
} from './utils'

/**
 * Section 104 Pooled Holdings (HMRC CG51575)
 *
 * "Section 104 holding"
 *
 * After applying same-day and 30-day matching rules, any remaining shares
 * are placed in a "Section 104 pool". This pool maintains an average cost basis
 * for all shares of the same class.
 *
 * Key points:
 * - All acquisitions (after other rules) go into the pool at actual cost + fees
 * - All disposals (after other rules) are matched against the pool at average cost
 * - The pool maintains a running total of quantity and cost
 * - Average cost = Total Cost / Total Quantity
 *
 * Reference: https://www.gov.uk/hmrc-internal-manuals/capital-gains-manual/cg51575
 */

/**
 * Apply Section 104 pooling to remaining unmatched transactions
 *
 * @param transactions All enriched transactions
 * @param existingMatchings Previously applied matchings (same-day + 30-day)
 * @returns Tuple of [new matchings for disposals, final pool states by holding key]
 */
export function applySection104Pooling(
  transactions: EnrichedTransaction[],
  existingMatchings: MatchingResult[]
): [MatchingResult[], Map<string, Section104Pool>] {
  const matchings: MatchingResult[] = []
  const pools = new Map<string, Section104Pool>()

  // O(1) remaining-quantity lookups against prior-rule matchings
  const tracker = new MatchedQuantityTracker(existingMatchings)

  // Group by holding
  const byHolding = groupByHolding(transactions)

  // The dashboard indexes series by pool label. Distinguish holdings
  // that would otherwise overwrite one another in the chart.
  const labelCounts = new Map<string, number>()
  for (const [first] of byHolding.values()) {
    const label = holdingSymbol(first)
    labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1)
  }
  for (const [key, holdingTransactions] of byHolding) {
    const first = holdingTransactions[0]
    let symbol = holdingSymbol(first)
    if (labelCounts.get(symbol)! > 1) {
      if (first.option_type) {
        symbol += first.contract_size ? ` (option ×${first.contract_size})` : ' (option per contract)'
      } else if (isCryptoasset(first)) {
        symbol += ' (crypto)'
      }
    }
    // Sort chronologically
    const sorted = holdingTransactions.sort((a, b) => a.date.localeCompare(b.date))

    // Initialize pool for this symbol
    const pool: Section104Pool = {
      symbol,
      quantity: 0,
      totalCostGbp: 0,
      averageCostGbp: 0,
      history: [],
    }

    // Whether the pool's cost includes an acquisition valued at £0 because
    // its exchange rate is missing. Every disposal from the pool shares its
    // average cost, so all of them are affected until the pool empties.
    let poolMissingFx = false
    const poolFxSources = new Set<string>()

    // Process each transaction in chronological order
    for (const tx of sorted) {
      const remainingQuantity = tracker.getRemaining(tx)

      if (remainingQuantity <= 0) {
        continue // Already fully matched by other rules
      }

      if (isAcquisition(tx)) {
        // Add to pool
        addToPool(pool, tx, remainingQuantity)
        if (!hasGbpPrice(tx)) poolMissingFx = true
        const source = fxAttribution(tx)
        if (source) poolFxSources.add(source)
      } else if (isDisposal(tx)) {
        // Match against pool (always returns a result, even if pool is empty/insufficient)
        const matching = matchAgainstPool(pool, tx, remainingQuantity)
        // Snapshot before clearing. A later buy must not change an earlier report.
        if (matching.quantityMatched > 0) {
          if (poolMissingFx) matching.missingFx = true
          if (poolFxSources.size) matching.poolFxSources = [...poolFxSources]
        }
        if (pool.quantity === 0) {
          poolMissingFx = false
          poolFxSources.clear()
        }
        matchings.push(matching)
      }
    }

    pools.set(key, pool)
  }

  return [matchings, pools]
}

/**
 * Add shares to the Section 104 pool
 */
function addToPool(
  pool: Section104Pool,
  transaction: EnrichedTransaction,
  quantity: number
): void {
  const totalCost = calculateCostBasis(transaction, quantity)

  // Update pool
  pool.quantity += quantity
  pool.totalCostGbp += totalCost
  pool.averageCostGbp = pool.quantity > 0 ? pool.totalCostGbp / pool.quantity : 0

  // Record in history
  pool.history.push({
    date: transaction.date,
    type: 'BUY',
    quantity,
    costOrProceeds: totalCost,
    balanceQuantity: pool.quantity,
    balanceCost: pool.totalCostGbp,
    transactionId: transaction.id,
  })
}

/**
 * Match a disposal against the Section 104 pool
 *
 * Returns a MatchingResult even if the pool is empty or insufficient.
 * This allows us to track unmatched disposals for user transparency.
 */
function matchAgainstPool(
  pool: Section104Pool,
  transaction: EnrichedTransaction,
  quantity: number
): MatchingResult {
  // Can only match up to available pool quantity (0 if pool is empty)
  const quantityToMatch = Math.min(quantity, Math.max(0, pool.quantity))

  // Calculate cost basis at average cost (0 if pool is empty)
  const costBasisGbp = pool.averageCostGbp * quantityToMatch

  // Update pool only if we matched something
  if (quantityToMatch > 0) {
    pool.quantity -= quantityToMatch
    pool.totalCostGbp -= costBasisGbp
    // Fully sold: clear floating-point residue rather than leave a phantom holding
    if (pool.quantity <= QUANTITY_EPSILON) {
      pool.quantity = 0
      pool.totalCostGbp = 0
    }
    pool.averageCostGbp = pool.quantity > 0 ? pool.totalCostGbp / pool.quantity : 0
  }

  // Gross proceeds (as on SA108), split-adjusted and scaled by contract size for options
  const proceeds = calculateGrossProceeds(transaction, quantityToMatch)

  // Record in history only if we matched something
  if (quantityToMatch > 0) {
    pool.history.push({
      date: transaction.date,
      type: 'SELL',
      quantity: quantityToMatch,
      costOrProceeds: proceeds,
      balanceQuantity: pool.quantity,
      balanceCost: pool.totalCostGbp,
      transactionId: transaction.id,
    })
  }

  // Create a synthetic acquisition representing the pool (empty array if nothing matched)
  const acquisitions: MatchingResult['acquisitions'] = quantityToMatch > 0 ? [{
    transaction: {
      ...transaction,
      id: `${transaction.id}-s104-pool`,
      type: TransactionType.BUY,
      price_gbp: pool.averageCostGbp,
      quantity: quantityToMatch,
    },
    quantityMatched: quantityToMatch,
    costBasisGbp,
  }] : []

  return {
    disposal: transaction,
    acquisitions,
    rule: 'SECTION_104',
    quantityMatched: quantityToMatch,
    totalCostBasisGbp: costBasisGbp,
  }
}

/**
 * Section 104 Pool Pipeline Stage (TCGA92/S104)
 *
 * Matches remaining disposals against the pooled average cost basis.
 * This stage runs last and handles all transactions not matched by prior rules.
 */
export const section104Stage: MatchingStage = {
  name: 'section-104',
  apply(context) {
    const [matchings, pools] = applySection104Pooling(context.transactions, context.matchings)
    return {
      ...context,
      matchings: [...context.matchings, ...matchings],
      section104Pools: pools,
    }
  },
}

