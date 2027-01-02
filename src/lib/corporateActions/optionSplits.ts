import { TransactionType, type TransactionWithHolding } from '../../types/transaction'
import { holdingKey, holdingSymbol, optionSymbolKey } from '../assetIdentity'
import { groupBy, QUANTITY_EPSILON } from '../cgt/utils'
import { withinSplitWindow } from '../splits/splitWindow'
import { isOptionRow, signedContracts, underlyingOf, type OptionRow } from './optionContracts'

/** Why a broker's option split row was left out of the calculation */
export type OptionSplitProblem = 'no-open-position' | 'ratio-mismatch' | 'ambiguous'

export interface OptionSplitResult {
  /** For each trade made before a split: the contract it became, and how many of them each old contract is worth */
  adjustments: Map<string, { holdingSymbol: string; multiplier: number; splitIds: string[] }>
  applied: { underlying: string; date: string; from: string; to: string; ratio: number }[]
  unresolved: { id: string; symbol: string; date: string; source: string; reason: OptionSplitProblem }[]
}

/** Strikes are quoted to the cent, so a 3:1 split turns $1,000 into $333.33 */
const STRIKE_ROUNDING = 0.005 + 1e-9

/**
 * Work out which contracts an option split changed, and into what.
 *
 * Schwab's "Options Frwd Split" row names only the new contract and the
 * number of contracts added. The old contract is the one with the same
 * underlying, expiry and type whose open position gives the same ratio twice:
 * from the quantities, (held + added) / held, and from the strikes, old / new.
 * Anything else is reported rather than guessed.
 *
 * A split is a reorganisation, not a disposal (TCGA92/S127), so a trade keeps
 * its date, total cost and fees. As with share splits, every earlier trade on
 * the underlying is restated, not only the part still open. A contract closed
 * before the split has no row of its own, but its old strike can be the one
 * another contract moves to, and the two must not be pooled together. A sale
 * before the split can still be matched with a purchase after it under the
 * 30-day rule.
 */
export function resolveOptionSplits(transactions: TransactionWithHolding[]): OptionSplitResult {
  const result: OptionSplitResult = { adjustments: new Map(), applied: [], unresolved: [] }
  const options = transactions.filter(isOptionRow)
  const splits = splitEvents(options)
  if (splits.length === 0) return result

  // Each trade's contract as of the splits handled so far
  const trades = options
    .filter(tx => signedContracts(tx) !== 0)
    .map(tx => ({ tx, symbol: holdingSymbol(tx), strike: tx.strike_price, multiplier: 1, splitIds: [] as string[] }))

  const report = ({ row: { id, symbol, source }, date }: SplitEvent, reason: OptionSplitProblem) =>
    result.unresolved.push({ id, symbol, date, source, reason })

  while (splits.length > 0) {
    // One underlying's contracts all split together. Match every row against
    // the positions from before, as one strike can become another's old one.
    const first = splits[0]
    const sameSplitScope = (tx: OptionRow) => tx.source === first.row.source && underlyingOf(tx) === first.underlying &&
      (tx.contract_size ?? 1) === (first.row.contract_size ?? 1)
    const together = splits.filter(s => sameSplitScope(s.row) && withinSplitWindow(s.date, first.date))
    together.forEach(s => splits.splice(splits.indexOf(s), 1))

    const placed = together.flatMap(split => {
      const candidates = groupBy(
        trades.filter(({ tx, strike }) => tx.date < split.date && strike !== split.row.strike_price &&
          sameSplitScope(tx) &&
          tx.expiration_date === split.row.expiration_date && tx.option_type === split.row.option_type),
        trade => optionSymbolKey(trade.symbol)
      )
      const open = [...candidates.values()]
        .map(rows => ({ rows, held: rows.reduce((sum, { tx, multiplier }) => sum + signedContracts(tx) * multiplier, 0) }))
        .filter(({ held }) => Math.abs(held) > QUANTITY_EPSILON && Math.sign(held) === Math.sign(split.added))
        .map(({ rows, held }) => ({ rows, ratio: (held + split.added) / held }))
      const agreeing = open.filter(({ rows, ratio }) =>
        Math.abs(rows[0].strike / ratio - split.row.strike_price) <= STRIKE_ROUNDING)

      if (agreeing.length === 1) return [{ split, from: agreeing[0].rows[0].symbol, ratio: agreeing[0].ratio }]
      report(split, open.length === 0 ? 'no-open-position' : agreeing.length === 0 ? 'ratio-mismatch' : 'ambiguous')
      return []
    })
    if (placed.length === 0) continue

    // They all split by the same ratio, so if the rows disagree some are wrong
    const { split: { date }, ratio } = placed[0]
    if (placed.some(move => Math.abs(move.ratio - ratio) > QUANTITY_EPSILON)) {
      placed.forEach(({ split }) => report(split, 'ratio-mismatch'))
      continue
    }

    for (const { split, from } of placed) {
      result.applied.push({ underlying: split.underlying, date: split.date, from, to: holdingSymbol(split.row), ratio })
    }
    const moves = new Map(placed.map(({ split, from }) => [optionSymbolKey(from), split]))
    for (const trade of trades) {
      const { tx } = trade
      if (!sameSplitScope(tx)) continue
      const split = moves.get(optionSymbolKey(trade.symbol))
      if (tx.date >= (split?.date ?? date) || tx.expiration_date < date) continue

      trade.strike = split?.row.strike_price ?? Math.round(trade.strike / ratio * 100) / 100
      trade.symbol = split ? holdingSymbol(split.row) : withStrike(trade.symbol, trade.strike)
      trade.multiplier *= ratio
      trade.splitIds.push((split ?? placed[0].split).row.id)
      result.adjustments.set(tx.id, { holdingSymbol: trade.symbol, multiplier: trade.multiplier, splitIds: trade.splitIds })
    }
  }
  return result
}

/** The same Schwab contract ("NVDA 01/21/2022 800.00 C") at another strike */
const withStrike = (symbol: string, strike: number) => symbol.replace(/[\d.]+(?=\s+[CP]$)/, strike.toFixed(2))

interface SplitEvent {
  row: OptionRow
  underlying: string
  date: string
  /** Contracts added: negative for a short position */
  added: number
}

/**
 * The option splits in date order, with the rows for one contract added up.
 * Schwab reverses a row booked in error with an "Options Frwd Split Adj" row,
 * so rows that come to nothing are dropped.
 */
function splitEvents(options: OptionRow[]): SplitEvent[] {
  const rows = options
    .filter(tx => tx.type === TransactionType.OPTIONS_STOCK_SPLIT && tx.quantity)
    .sort((a, b) => a.date.localeCompare(b.date))
  const events: SplitEvent[] = []
  for (const row of rows) {
    const same = events.find(e => e.row.source === row.source &&
      holdingKey(e.row) === holdingKey(row) && withinSplitWindow(e.date, row.date))
    if (same) same.added += row.quantity!
    else events.push({ row, underlying: underlyingOf(row), date: row.date, added: row.quantity! })
  }
  return events.filter(e => Math.abs(e.added) > QUANTITY_EPSILON)
}
