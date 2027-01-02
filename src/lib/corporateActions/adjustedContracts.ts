import type { TransactionWithHolding } from '../../types/transaction'
import { holdingSymbol } from '../assetIdentity'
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
 * 44 THRM shares. The holder gives nothing up and is paid nothing when that
 * happens, so it isn't a disposal (CG12700, CG12945) and the original cost
 * carries over. TCGA92/S127 isn't the reason: it covers shares, not options.
 * HMRC's manual has no page on the point, so every match made here is
 * reported for the user to check.
 *
 * No row records the change. A position is followed only when it was still
 * open under the old ticker and was closed under the new one.
 */
export function applyAdjustedContracts(
  transactions: TransactionWithHolding[]
): { transactions: TransactionWithHolding[]; adjusted: AdjustedContract[] } {
  const trades = transactions.filter(isOptionRow).filter(tx => signedContracts(tx) !== 0)
  const position = (rows: TransactionWithHolding[]) => rows.reduce((sum, tx) => sum + signedContracts(tx), 0)
  const adjusted: AdjustedContract[] = []
  const holdings = new Map<string, string>()

  const adjustedTrades = trades.filter(tx => /\D\d$/.test(underlyingOf(tx)))
  for (const [symbol, rows] of groupBy(adjustedTrades, holdingSymbol)) {
    const first = rows.reduce((a, b) => (b.date < a.date ? b : a))
    const originalTicker = underlyingOf(first).slice(0, -1)
    const original = trades.filter(tx => tx.date < first.date && underlyingOf(tx) === originalTicker &&
      tx.expiration_date === first.expiration_date && tx.option_type === first.option_type && tx.strike_price === first.strike_price)

    // Still open under the old ticker, and closed by more than was opened under the new one
    if (position(original) * position(rows) < -QUANTITY_EPSILON) {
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
