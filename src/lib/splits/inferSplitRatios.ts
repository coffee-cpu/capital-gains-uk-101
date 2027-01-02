import { BrokerType } from '../../types/broker'
import { parseRatioMultiplier, type GenericTransaction, type TransactionWithHolding } from '../../types/transaction'
import { holdingKey, holdingSymbol } from '../assetIdentity'
import { groupBy, QUANTITY_EPSILON } from '../cgt/utils'
import { extractStockSplits } from '../enrichment/enrichers/splitEnricher'
import { FORWARD_SPLIT_NOTE } from '../parsers/schwab'
import { findSplitsWithoutRatio, hasUsableRatio } from './splitLookupService'
import { withinSplitWindow } from './splitWindow'

/** Highest ratio worth believing. Chipotle's 50:1 in 2024 is among the largest; missing purchases make it look larger. */
const MAX_RATIO = 50
/** The only ratios accepted that aren't to one. Allow more, and a wrong holding would "fit" one of them. */
const FRACTIONAL_RATIOS = [[3, 2], [4, 3], [5, 4]]

/**
 * Marks a ratio worked out here. It goes into the notes column of a Generic CSV
 * (the web app's export and the CLI's `normalize`), so that importing the file
 * doesn't turn the ratio into one the user's records state.
 */
export const INFERRED_RATIO_NOTE = 'Stock split (ratio worked out from the shares held)'

export interface InferredSplitRatio {
  id: string
  symbol: string
  date: string
  ratio: string
  held: number
  added: number
}

/**
 * Fill in the ratio of Schwab stock splits that came without one.
 *
 * Schwab's "Stock Split" row gives the shares added, so the ratio is
 * (held + added) / held. That is only as good as the imported history, so it
 * is a last resort, for splits no other record covers, and a split is left
 * without a ratio (and reported) whenever the holding is in doubt.
 *
 * The ratio is set on the rows returned, never on the saved ones.
 *
 * A ratio worked out before the rows were exported to a Generic CSV is used
 * again as it was, in the same last-resort way. It can't be worked out afresh,
 * as the file doesn't say which shares were held at Schwab.
 *
 * @param optionSplits Option splits already worked out. One for the same
 *   company at the same time has to agree.
 * @param exportedRatios From setAsideInferredRatios, by row ID
 */
export function inferSplitRatios(
  transactions: TransactionWithHolding[],
  optionSplits: { underlying: string; date: string; ratio: number }[],
  exportedRatios: ReadonlyMap<string, string> = new Map()
): { transactions: TransactionWithHolding[]; inferred: InferredSplitRatio[] } {
  const inferred: InferredSplitRatio[] = []
  const uncovered = new Set(findSplitsWithoutRatio(transactions).map(split => split.id))
  const pending = transactions
    .filter(tx => uncovered.has(tx.id) && (isForwardSplit(tx) || exportedRatios.has(tx.id)) && tx.quantity)
    .sort((a, b) => a.date.localeCompare(b.date))

  // Oldest first, so a later split's holding includes the earlier ones
  let rows = transactions
  while (pending.length > 0) {
    const first = pending[0]
    const sameSplit = pending.filter(tx => holdingKey(tx) === holdingKey(first) && withinSplitWindow(tx.date, first.date))
    sameSplit.forEach(tx => pending.splice(pending.indexOf(tx), 1))

    const exported = sameSplit.find(tx => exportedRatios.has(tx.id))
    // Only one of a split's rows carries the exported ratio, but all of them added shares
    const addedBy = exported
      ? transactions.filter(tx => uncovered.has(tx.id) && holdingKey(tx) === holdingKey(first) && withinSplitWindow(tx.date, first.date))
      : sameSplit
    const added = addedBy.reduce((sum, tx) => sum + (tx.quantity ?? 0), 0)
    const ratioText = exported && exportedRatios.get(exported.id)!
    const held = ratioText ? added / (parseRatioMultiplier(ratioText) - 1) : sharesHeldBefore(first, rows)
    const ratio = ratioText
      ? { text: ratioText, multiplier: parseRatioMultiplier(ratioText) }
      : held === null ? null : simpleRatio(held, added)
    if (held === null || ratio === null) continue

    const optionSplit = optionSplits.find(o => o.underlying === holdingSymbol(first) && withinSplitWindow(o.date, first.date))
    if (optionSplit && Math.abs(optionSplit.ratio - ratio.multiplier) > QUANTITY_EPSILON) continue

    rows = rows.map(tx => (tx.id === first.id ? { ...tx, ratio: ratio.text, notes: INFERRED_RATIO_NOTE } : tx))
    inferred.push({ id: first.id, symbol: first.symbol, date: first.date, ratio: ratio.text, held, added })
  }
  return { transactions: rows, inferred }
}

/**
 * Take the ratios marked as worked out off Generic CSV rows, so that nothing
 * treats them as the user's own record: community data has to come first.
 * inferSplitRatios puts back those still needed.
 */
export function setAsideInferredRatios<T extends GenericTransaction>(
  transactions: T[]
): { transactions: T[]; ratios: Map<string, string> } {
  const ratios = new Map<string, string>()
  for (const tx of transactions) {
    if (tx.type === 'STOCK_SPLIT' && tx.source === BrokerType.GENERIC && tx.notes === INFERRED_RATIO_NOTE &&
      tx.quantity && hasUsableRatio(tx.ratio) && parseRatioMultiplier(tx.ratio!) > 1) ratios.set(tx.id, tx.ratio!)
  }
  if (ratios.size === 0) return { transactions, ratios }
  return { transactions: transactions.map(tx => (ratios.has(tx.id) ? { ...tx, ratio: null } : tx)), ratios }
}

/**
 * Whether the row's quantity is known to be shares added. A reverse split's
 * isn't, and rows saved before the note was recorded could be either.
 */
const isForwardSplit = (tx: TransactionWithHolding) =>
  tx.source === BrokerType.SCHWAB && tx.notes === FORWARD_SPLIT_NOTE && !/reverse/i.test(tx.name ?? '')

/**
 * Shares in the Schwab account when it split (negative when sold short), in
 * the units of that time. Null when the history can't be relied on.
 */
function sharesHeldBefore(split: TransactionWithHolding, transactions: TransactionWithHolding[]): number | null {
  const key = holdingKey(split)
  const earlier = transactions.filter(tx => tx.date < split.date && holdingKey(tx) === key)
  // Vested shares moved to the brokerage account are in both files, and those
  // not moved didn't get their new shares from this row
  if (earlier.some(tx => tx.source === BrokerType.SCHWAB_EQUITY_AWARDS)) return null
  const splitsWithoutRatio = new Set(findSplitsWithoutRatio(transactions).map(s => s.id))
  if (earlier.some(tx => splitsWithoutRatio.has(tx.id))) return null

  const earlierSplits = extractStockSplits(earlier)
  const moves = earlier.filter(tx => tx.source === BrokerType.SCHWAB)
  if (moves.some(tx => tx.type === 'UNKNOWN' && tx.quantity)) return null

  const byDate = [...groupBy(moves, tx => tx.date)].sort(([a], [b]) => a.localeCompare(b))
  const soldShort = moves.some(tx => tx.is_short_sell)
  let held = 0
  for (const [date, day] of byDate) {
    const toSplitUnits = earlierSplits.filter(s => s.date > date).reduce((product, s) => product * s.ratioMultiplier, 1)
    held += day.reduce((sum, tx) => sum + sharesMoved(tx), 0) * toSplitUnits
    // Selling more than was bought means some purchases aren't in the files
    if (held < -QUANTITY_EPSILON && !soldShort) return null
  }
  return Math.abs(held) > QUANTITY_EPSILON ? held : null
}

function sharesMoved(tx: TransactionWithHolding): number {
  const quantity = tx.quantity ?? 0
  if (tx.type === 'BUY') return quantity
  if (tx.type === 'SELL') return -quantity
  return tx.type === 'TRANSFER' ? quantity : 0 // already signed
}

/** The ratio as "8:1" or "3:2", or null when the shares added don't make a simple one */
function simpleRatio(held: number, added: number): { text: string; multiplier: number } | null {
  const tolerance = Math.min(0.001, Math.abs(added) / 1000) // brokers round fractional shares
  for (const [newShares, oldShares] of [[Math.round((held + added) / held), 1], ...FRACTIONAL_RATIOS]) {
    const multiplier = newShares / oldShares
    if (multiplier <= 1 || multiplier > MAX_RATIO) continue
    if (Math.abs(held * (multiplier - 1) - added) <= tolerance) return { text: `${newShares}:${oldShares}`, multiplier }
  }
  return null
}
