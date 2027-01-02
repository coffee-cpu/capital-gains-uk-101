import type { TransactionWithHolding } from '../../types/transaction'
import { holdingSymbol } from '../assetIdentity'
import { groupBy, QUANTITY_EPSILON } from '../cgt/utils'
import { isOptionRow, signedContracts, underlyingOf } from './optionContracts'

/** An option position that looks to have become an adjusted contract */
export interface AdjustedContract {
  from: string
  to: string
  /** The trades in the original contract, then those in the adjusted one */
  transactionIds: string[]
}

/**
 * Find positions closed under an adjusted contract.
 *
 * After a spin-off or a part-cash merger, options are given a ticker with a
 * digit added (MOD to MOD1) and deliver something else, such as 100 MOD and
 * 44 THRM shares. Whether that is the same asset for CGT depends on the deal,
 * so the two are reported for the user to settle, never matched.
 */
export function findAdjustedContracts(transactions: TransactionWithHolding[]): AdjustedContract[] {
  const trades = transactions.filter(isOptionRow).filter(tx => signedContracts(tx) !== 0)
  const position = (rows: TransactionWithHolding[]) => rows.reduce((sum, tx) => sum + signedContracts(tx), 0)
  const found: AdjustedContract[] = []

  const adjusted = trades.filter(tx => /\D\d$/.test(underlyingOf(tx)))
  for (const [symbol, rows] of groupBy(adjusted, holdingSymbol)) {
    const first = rows.reduce((a, b) => (b.date < a.date ? b : a))
    const originalTicker = underlyingOf(first).slice(0, -1)
    const original = trades.filter(tx => tx.date < first.date && underlyingOf(tx) === originalTicker &&
      tx.expiration_date === first.expiration_date && tx.option_type === first.option_type && tx.strike_price === first.strike_price)

    // Still open under the old name, and closed by more than was opened under the new one
    if (position(original) * position(rows) < -QUANTITY_EPSILON) {
      found.push({ from: holdingSymbol(original[0]), to: symbol, transactionIds: [...original, ...rows].map(tx => tx.id) })
    }
  }
  return found
}
