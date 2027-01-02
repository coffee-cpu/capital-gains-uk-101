import { BrokerType } from '../types/broker'
import type { GenericTransaction, TransactionWithHolding } from '../types/transaction'
import { holdingSymbol } from './assetIdentity'
import { applyTickerChanges } from './corporateActions/tickerChanges'

function isIBOption(tx: GenericTransaction): boolean {
  return tx.source === BrokerType.INTERACTIVE_BROKERS && !!tx.option_type && !!tx.expiration_date
}

/**
 * Old sessions include per-file guesses. Restore the original trade side
 * before comparing overlapping statements, without changing stored records.
 */
export function ibStatementRows(rows: GenericTransaction[]): GenericTransaction[] {
  const result: GenericTransaction[] = []
  for (const tx of rows) {
    if (isIBOption(tx)) {
      if (tx.type === 'OPTIONS_EXPIRED' && /-exp-\d+$/.test(tx.id)) continue
      if (tx.type === 'OPTIONS_BUY_TO_OPEN' || tx.type === 'OPTIONS_BUY_TO_CLOSE') {
        result.push({ ...tx, type: 'BUY' })
        continue
      }
      if (tx.type === 'OPTIONS_SELL_TO_OPEN' || tx.type === 'OPTIONS_SELL_TO_CLOSE') {
        result.push({ ...tx, type: 'SELL' })
        continue
      }
    }
    result.push(tx)
  }
  return result
}

/**
 * The contract under the ticker it expired with. One that expired before its
 * company's ticker changed keeps the old ticker, and is followed to the new one
 * like its trades. After the change, the old ticker would look like another
 * company's, so it takes the new one.
 */
function expiredContract(last: TransactionWithHolding, expiry: string): TransactionWithHolding {
  const [underOldTicker] = applyTickerChanges([{ ...last, date: expiry }])
  return holdingSymbol(underOldTicker) === holdingSymbol(last)
    ? underOldTicker
    : { ...last, symbol: holdingSymbol(last), holding_symbol: undefined }
}

/** A single fill can close an existing position and open the opposite one. */
function leg(tx: TransactionWithHolding, quantity: number, opening: boolean): TransactionWithHolding {
  const buy = tx.type === 'BUY'
  const fraction = quantity / Math.abs(tx.quantity!)
  return {
    ...tx,
    id: opening && fraction < 1 ? `${tx.id}-open` : tx.id,
    type: buy
      ? opening ? 'OPTIONS_BUY_TO_OPEN' : 'OPTIONS_BUY_TO_CLOSE'
      : opening ? 'OPTIONS_SELL_TO_OPEN' : 'OPTIONS_SELL_TO_CLOSE',
    is_short_sell: !buy && opening,
    quantity,
    total: tx.total == null ? null : tx.total * fraction,
    fee: tx.fee == null ? null : tx.fee * fraction,
  }
}

/**
 * IB Transaction History supplies a side, not an opening/closing instruction.
 * Replay each contract once across all statements. With only a calendar date,
 * process buys before sales and assignments last, independent of file order.
 */
export function replayIBOptions(
  rows: TransactionWithHolding[],
  referenceDate = new Date().toISOString().slice(0, 10)
): TransactionWithHolding[] {
  const trades = rows.filter(tx => isIBOption(tx) && !tx.ignored &&
    (tx.type === 'BUY' || tx.type === 'SELL' || tx.type === 'OPTIONS_ASSIGNED'))
  if (trades.length === 0) return rows
  const priority = (tx: GenericTransaction) => tx.type === 'BUY' ? 0 : tx.type === 'SELL' ? 1 : 2
  trades.sort((a, b) => a.date.localeCompare(b.date) || priority(a) - priority(b) ||
    (a.price ?? 0) - (b.price ?? 0) || (a.quantity ?? 0) - (b.quantity ?? 0) || (a.fee ?? 0) - (b.fee ?? 0))

  const unknownAssignments = new Set<string>()
  const positions = new Map<string, { balance: number; last: TransactionWithHolding }>()
  const tradeSet = new Set(trades)
  const result = rows.filter(tx => !tradeSet.has(tx))
  for (const tx of trades) {
    const balance = positions.get(holdingSymbol(tx))?.balance ?? 0
    const quantity = Math.abs(tx.quantity ?? 0)
    if (tx.type === 'OPTIONS_ASSIGNED') {
      // Without a size, we cannot know whether a partial position survived.
      // Suppress the inferred expiry and surface the missing data in Issues.
      if (!quantity) {
        unknownAssignments.add(holdingSymbol(tx))
        result.push(tx)
        continue
      }
      // The parser stores absolute quantities. An assignment closes the held side.
      const delta = balance > 0 ? -quantity : quantity
      result.push(balance ? { ...tx, quantity: delta } : tx)
      // Missing history cannot turn an assignment into a new open position.
      const remaining = Math.sign(balance) * Math.max(0, Math.abs(balance) - quantity)
      positions.set(holdingSymbol(tx), { balance: remaining, last: tx })
      continue
    }

    if (!quantity) {
      result.push(tx)
      continue
    }
    const delta = tx.type === 'BUY' ? quantity : -quantity
    const closing = balance * delta < 0 ? Math.min(quantity, Math.abs(balance)) : 0
    if (closing) result.push(leg(tx, closing, false))
    if (quantity > closing) result.push(leg(tx, quantity - closing, true))
    positions.set(holdingSymbol(tx), { balance: balance + delta, last: tx })
  }

  for (const { balance, last } of positions.values()) {
    if (unknownAssignments.has(holdingSymbol(last))) continue
    if (!balance || !last.expiration_date || last.expiration_date > referenceDate) continue
    result.push({
      ...expiredContract(last, last.expiration_date),
      id: `${last.id}-expiry`,
      name: `${last.underlying_symbol} ${last.option_type} $${last.strike_price} expired`,
      date: last.expiration_date,
      type: 'OPTIONS_EXPIRED',
      quantity: -balance,
      price: 0,
      total: 0,
      fee: null,
      notes: 'Synthetic: assumed expired (no closing activity found)',
    })
  }
  return result
}
