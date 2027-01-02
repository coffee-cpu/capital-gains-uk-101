import type { TransactionWithHolding } from '../../types/transaction'
import { holdingKey, holdingSymbol } from '../assetIdentity'
import { groupBy, QUANTITY_EPSILON } from '../cgt/utils'
import { isOptionRow, signedContracts, underlyingOf } from './optionContracts'

/** An option position that became an adjusted contract */
export interface AdjustedContract {
  from: string
  to: string
  /** The trades in the original contract, then those in the adjusted one */
  transactionIds: string[]
}

/**
 * Follow option positions into the adjusted contracts they became.
 *
 * After a spin-off or a part-cash merger, options are given a ticker with a
 * digit added (MOD to MOD1) and deliver something else, such as 100 MOD and
 * 44 THRM shares. Carrying the original cost over, with no disposal on the day
 * of the change, is this project's interpretation: the holder gives nothing up
 * and is paid nothing. HMRC's manual has no page on the point, and TCGA92/S127
 * covers shares, not options. So every match made here is reported as a
 * warning for the user to check.
 *
 * No row records the change. A position is followed only when it was still
 * open under the old ticker and was closed under the new one.
 *
 * Limitation: the date of the change isn't known either, so it is taken to be
 * the first trade in the adjusted contract. A new contract bought under the old
 * ticker between the two is wrongly taken for part of the adjusted position,
 * which changes the cost of both.
 */
export function applyAdjustedContracts(
  transactions: TransactionWithHolding[]
): { transactions: TransactionWithHolding[]; adjusted: AdjustedContract[] } {
  const trades = transactions.filter(isOptionRow).filter(tx => signedContracts(tx) !== 0)
  const adjusted: AdjustedContract[] = []
  const holdings = new Map<string, string>()

  const adjustedTrades = trades.filter(tx => /\D\d$/.test(underlyingOf(tx)))
  for (const rows of groupBy(adjustedTrades, holdingKey).values()) {
    const first = rows.reduce((a, b) => (b.date < a.date ? b : a))
    const symbol = holdingSymbol(first)
    const originalTicker = underlyingOf(first).slice(0, -1)
    const original = trades.filter(tx => tx.date < first.date && underlyingOf(tx) === originalTicker &&
      (tx.contract_size ?? 1) === (first.contract_size ?? 1) &&
      tx.expiration_date === first.expiration_date && tx.option_type === first.option_type && tx.strike_price === first.strike_price)

    if (closedBy(position(original), rows)) {
      adjusted.push({ from: holdingSymbol(original[0]), to: symbol, transactionIds: [...original, ...rows].map(tx => tx.id) })
      original.forEach(tx => holdings.set(tx.id, symbol))
    }
  }
  if (holdings.size === 0) return { transactions, adjusted }
  return {
    transactions: transactions.map(tx => (holdings.has(tx.id) ? { ...tx, holding_symbol: holdings.get(tx.id) } : tx)),
    adjusted,
  }
}

const position = (rows: TransactionWithHolding[]) => rows.reduce((sum, tx) => sum + signedContracts(tx), 0)

/**
 * Whether the trades ever close more than they opened, so some of it came from
 * the position given. In date order, as the contract can be bought again later.
 */
function closedBy(open: number, trades: TransactionWithHolding[]): boolean {
  const days = [...groupBy(trades, tx => tx.date)].sort(([a], [b]) => a.localeCompare(b))
  let net = 0
  return days.some(([, day]) => (net += position(day)) * open < -QUANTITY_EPSILON)
}
