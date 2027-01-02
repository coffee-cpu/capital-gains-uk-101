import { TransactionType, type TransactionWithHolding } from '../../types/transaction'
import { holdingSymbol } from '../assetIdentity'
import { tickerOf } from './tickerChanges'

/** An option row with the contract terms its parser read from the symbol */
export type OptionRow = TransactionWithHolding & {
  option_type: 'CALL' | 'PUT'
  expiration_date: string
  strike_price: number
}

export function isOptionRow(tx: TransactionWithHolding): tx is OptionRow {
  return !tx.ignored && tx.option_type != null && tx.expiration_date != null && tx.strike_price != null
}

/** The contract's underlying, under the ticker the company has now */
export const underlyingOf = (tx: OptionRow) => tickerOf(holdingSymbol(tx))

/** Contracts a row adds to (+) or takes from (-) the position. Zero for rows that aren't trades. */
export function signedContracts(tx: TransactionWithHolding): number {
  const quantity = tx.quantity ?? 0
  switch (tx.type) {
    case TransactionType.BUY:
    case TransactionType.OPTIONS_BUY_TO_OPEN:
    case TransactionType.OPTIONS_BUY_TO_CLOSE:
      return Math.abs(quantity)
    case TransactionType.SELL:
    case TransactionType.OPTIONS_SELL_TO_OPEN:
    case TransactionType.OPTIONS_SELL_TO_CLOSE:
      return -Math.abs(quantity)
    // Already signed: positive closes a short position, negative closes a long one
    case TransactionType.OPTIONS_ASSIGNED:
    case TransactionType.OPTIONS_EXPIRED:
      return quantity
    default:
      return 0
  }
}
