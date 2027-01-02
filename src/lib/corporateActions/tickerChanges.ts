import type { GenericTransaction, TransactionWithHolding } from '../../types/transaction'
import { holdingKey, isCryptoasset } from '../assetIdentity'
import { addDaysToISODate } from '../cgt/utils'

/**
 * A company whose ticker changed while its shares stayed the same holding.
 *
 * Only for changes that leave the holder with the same number of the same
 * shares: a new name, or a merger in which the listed company carries on and
 * is renamed. A takeover paid in cash or in another company's shares is not
 * one of these. It can be a disposal (TCGA92/S135 decides), so it must not be
 * added here.
 */
export interface TickerChange {
  from: string
  to: string
  /** First trading day under the new ticker (YYYY-MM-DD) */
  effective: string
  /** What happened, for whoever checks or extends this list */
  note: string
}

export const TICKER_CHANGES: TickerChange[] = [
  { from: 'FUSE', to: 'ML', effective: '2021-09-23', note: 'Fusion Acquisition Corp. merged with MoneyLion and was renamed' },
  // Shares are already renamed on import (utils/symbolNormalization.ts); this covers options
  { from: 'FB', to: 'META', effective: '2022-06-09', note: 'Facebook was renamed Meta Platforms' },
]

/**
 * How long after a change a row under the old ticker is still taken to be the
 * old company. Brokers can book a closing row late, while exchanges keep a
 * ticker out of use for longer than this before giving it to someone else.
 */
const LATE_BOOKING_DAYS = 7

/** An OCC option symbol (Interactive Brokers): the ticker padded to six characters, so with no space after one that long */
const OCC_SYMBOL = /^([A-Z]+\d?)\s*(\d{6}[CP]\d{8})$/

/** The leading ticker of a share symbol ("FUSE") or contract ("FUSE 11/19/2021 12.50 P") */
export const tickerOf = (symbol: string) => OCC_SYMBOL.exec(symbol)?.[1] ?? symbol.split(/\s/, 1)[0]

/** The same share or contract under another ticker */
function withTicker(symbol: string, ticker: string): string {
  const contract = OCC_SYMBOL.exec(symbol)?.[2]
  return contract ? ticker.padEnd(6) + contract : ticker + symbol.slice(tickerOf(symbol).length)
}

const byDate = (changes: TickerChange[]) => [...changes].sort((a, b) => a.effective.localeCompare(b.effective))

/** The changes a row's holding has been through since the row's date, in order */
function changesAfter(tx: GenericTransaction, changes: TickerChange[]): TickerChange[] {
  if (isCryptoasset(tx)) return []
  let ticker = tickerOf(tx.symbol)
  return byDate(changes).filter(change => {
    if (change.from !== ticker || tx.date > addDaysToISODate(change.effective, LATE_BOOKING_DAYS)) return false
    ticker = change.to
    return true
  })
}

/**
 * Give each row whose company later changed ticker the holding's current name,
 * for shares and for options on them. The row's own symbol is left as the
 * broker wrote it. The name always comes from the symbol, so this can run
 * again after something else changes the symbols.
 */
export function applyTickerChanges(
  transactions: TransactionWithHolding[],
  changes: TickerChange[] = TICKER_CHANGES
): TransactionWithHolding[] {
  return transactions.map(tx => {
    const ticker = changesAfter(tx, changes).at(-1)?.to
    const holding = ticker && withTicker(tx.symbol, ticker)
    return holding === tx.holding_symbol ? tx : { ...tx, holding_symbol: holding }
  })
}

/** A ticker change that put rows with different symbols into one holding */
export interface AppliedTickerChange {
  from: string
  to: string
  effective: string
  transactionIds: string[]
}

/**
 * The ticker changes that affect the figures: those that joined rows under
 * the old ticker with rows under another one.
 */
export function findTickerChanges(
  transactions: TransactionWithHolding[],
  changes: TickerChange[] = TICKER_CHANGES
): AppliedTickerChange[] {
  const symbolsByHolding = new Map<string, Set<string>>()
  for (const tx of transactions) {
    const key = holdingKey(tx)
    symbolsByHolding.set(key, (symbolsByHolding.get(key) ?? new Set()).add(tx.symbol))
  }
  const joined = transactions.filter(tx => tx.holding_symbol && symbolsByHolding.get(holdingKey(tx))!.size > 1)
  return byDate(changes)
    .map(change => ({
      from: change.from,
      to: change.to,
      effective: change.effective,
      transactionIds: joined.filter(tx => changesAfter(tx, changes).includes(change)).map(tx => tx.id),
    }))
    .filter(change => change.transactionIds.length > 0)
}

/** Whether one ticker later became the other */
export function isLaterTicker(earlier: string, later: string, changes: TickerChange[] = TICKER_CHANGES): boolean {
  let ticker = earlier
  for (const change of byDate(changes)) {
    if (change.from === ticker) ticker = change.to
    if (ticker === later && ticker !== earlier) return true
  }
  return false
}
