import { EnrichedTransaction } from '../../types/transaction'
import { MatchingResult } from '../../types/cgt'
import { MatchingStage } from './pipeline'
import {
  isAcquisition,
  isDisposal,
  groupBy,
  groupByHolding,
  MatchedQuantityTracker,
  matchedAcquisition,
  createMatching,
  allocateProRata,
  addDaysToISODate,
  QUANTITY_EPSILON,
} from './utils'

/**
 * 30-Day "Bed and Breakfast" Rule (TCGA92/S106A(5) and (5A))
 *
 * "Shares repurchased within 30 days"
 *
 * If you sell shares and buy the same shares within 30 days after the sale,
 * the sale is matched against the repurchase for CGT purposes. This prevents
 * the "bed and breakfast" tax avoidance scheme where investors would sell shares
 * to crystallize a loss and immediately repurchase them.
 *
 * Key points:
 * - The 30-day period starts the day AFTER the disposal
 * - Matches are made in chronological order (FIFO) within the 30-day window
 * - Only unmatched quantities (after same-day rule) are eligible
 *
 * HMRC Reference: CG51560 (TCGA92/S106A(5) and (5A))
 * https://www.gov.uk/hmrc-internal-manuals/capital-gains-manual/cg51560
 */

/**
 * Apply 30-day matching rule to transactions
 *
 * @param transactions All enriched transactions
 * @param sameDayMatchings Previously applied same-day matchings
 * @returns Array of matching results for 30-day matches
 */
export function applyThirtyDayRule(
  transactions: EnrichedTransaction[],
  sameDayMatchings: MatchingResult[]
): MatchingResult[] {
  const matchings: MatchingResult[] = []

  // Tracks quantities consumed by prior rules and by 30-day matchings as
  // they are created, so remaining-quantity lookups are O(1)
  const tracker = new MatchedQuantityTracker(sameDayMatchings)

  // Group by holding
  const byHolding = groupByHolding(transactions)

  for (const holdingTransactions of byHolding.values()) {
    // Sort by date chronologically
    const sorted = holdingTransactions.sort((a, b) => a.date.localeCompare(b.date))

    // Group once, preserving chronological order and the input order of each day's fills.
    const buyDays = [...groupBy(sorted.filter(isAcquisition), tx => tx.date).values()]
    let firstDay = 0
    for (const sell of sorted) {
      if (!isDisposal(sell) || tracker.getRemaining(sell) <= 0) continue

      // Sales only move forward. Past and exhausted days can never match again.
      // Leave a partially used day available for the next sale.
      while (firstDay < buyDays.length) {
        const day = buyDays[firstDay]
        if (day[0].date > sell.date && day.some(buy => tracker.getRemaining(buy) > 0)) break
        firstDay++
      }
      if (firstDay === buyDays.length) break

      const matching = matchSellAgainstBuys(sell, buyDays, firstDay, tracker)
      if (matching) {
        matchings.push(matching)
        tracker.add(matching)
      }
    }
  }

  return matchings
}

function matchSellAgainstBuys(
  sell: EnrichedTransaction,
  buyDays: EnrichedTransaction[][],
  firstDay: number,
  tracker: MatchedQuantityTracker
): MatchingResult | null {
  const lastEligibleDate = addDaysToISODate(sell.date, 30)
  let remainingSellQuantity = tracker.getRemaining(sell)
  const acquisitions: MatchingResult['acquisitions'] = []

  // Match against buys in chronological order (FIFO by day). Buys on the
  // same day are one acquisition (TCGA92/S105(1)), so a partial match draws
  // on them pro rata at the day's average cost. The split uses each buy's
  // remaining quantity, which equals the day's original mix unless an
  // earlier rule (e.g. a short-sell cover) consumed one buy on its own.
  for (let i = firstDay; i < buyDays.length; i++) {
    const dayBuys = buyDays[i]
    if (dayBuys[0].date > lastEligibleDate || remainingSellQuantity <= QUANTITY_EPSILON) break

    const available = tracker.withRemaining(dayBuys)
    const dayAvailable = available.reduce((sum, item) => sum + item.available, 0)
    if (dayAvailable <= QUANTITY_EPSILON) {
      continue
    }

    const quantityFromDay = Math.min(remainingSellQuantity, dayAvailable)

    for (const { transaction: buy, quantity } of allocateProRata(available, quantityFromDay)) {
      if (quantity <= QUANTITY_EPSILON) continue
      acquisitions.push(matchedAcquisition(buy, quantity))
    }

    remainingSellQuantity -= quantityFromDay
  }

  // Return matching result if we matched any quantity
  if (acquisitions.length > 0) {
    const quantityMatched = acquisitions.reduce((sum, acq) => sum + acq.quantityMatched, 0)
    return createMatching('30_DAY', sell, acquisitions, quantityMatched)
  }

  return null
}

/**
 * 30-Day Rule Pipeline Stage (TCGA92/S106A(5))
 *
 * Matches disposals with acquisitions within 30 days (bed and breakfast)
 */
export const thirtyDayStage: MatchingStage = {
  name: 'thirty-day',
  apply(context) {
    const matchings = applyThirtyDayRule(context.transactions, context.matchings)
    return {
      ...context,
      matchings: [...context.matchings, ...matchings],
    }
  },
}

