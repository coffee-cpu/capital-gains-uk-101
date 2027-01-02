import { TransactionType, type TransactionWithHolding } from '../../types/transaction'
import { holdingSymbol } from '../assetIdentity'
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
 * its date, total cost and fees. As with share splits, every earlier trade in
 * the old contract is restated, not only the part still open. Trades already
 * closed cancel out, and a sale before the split can still be matched with a
 * purchase after it under the 30-day rule.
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

  while (splits.length > 0) {
    // One underlying's contracts all split together. Match every row against
    // the positions from before, as one strike can become another's old one.
    const first = splits[0]
    const together = splits.filter(s => s.underlying === first.underlying && withinSplitWindow(s.date, first.date))
    together.forEach(s => splits.splice(splits.indexOf(s), 1))

    const moves = together.flatMap(split => {
      const candidates = groupBy(
        trades.filter(({ tx, strike }) => tx.date < split.date && strike !== split.row.strike_price &&
          underlyingOf(tx) === split.underlying &&
          tx.expiration_date === split.row.expiration_date && tx.option_type === split.row.option_type),
        trade => trade.symbol
      )
      const open = [...candidates.values()]
        .map(rows => ({ rows, held: rows.reduce((sum, { tx, multiplier }) => sum + signedContracts(tx) * multiplier, 0) }))
        .filter(({ held }) => Math.abs(held) > QUANTITY_EPSILON && Math.sign(held) === Math.sign(split.added))
        .map(({ rows, held }) => ({ rows, ratio: (held + split.added) / held }))
      const agreeing = open.filter(({ rows, ratio }) =>
        Math.abs(rows[0].strike / ratio - split.row.strike_price) <= STRIKE_ROUNDING)

      if (agreeing.length === 1) return [{ split, ...agreeing[0] }]
      const { id, symbol, source } = split.row
      result.unresolved.push({
        id, symbol, date: split.date, source,
        reason: open.length === 0 ? 'no-open-position' : agreeing.length === 0 ? 'ratio-mismatch' : 'ambiguous',
      })
      return []
    })

    for (const { split, rows, ratio } of moves) {
      const to = holdingSymbol(split.row)
      result.applied.push({ underlying: split.underlying, date: split.date, from: rows[0].symbol, to, ratio })
      for (const trade of rows) {
        trade.symbol = to
        trade.strike = split.row.strike_price
        trade.multiplier *= ratio
        trade.splitIds.push(split.row.id)
        result.adjustments.set(trade.tx.id, { holdingSymbol: to, multiplier: trade.multiplier, splitIds: trade.splitIds })
      }
    }
  }
  return result
}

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
    const same = events.find(e => holdingSymbol(e.row) === holdingSymbol(row) && withinSplitWindow(e.date, row.date))
    if (same) same.added += row.quantity!
    else events.push({ row, underlying: underlyingOf(row), date: row.date, added: row.quantity! })
  }
  return events.filter(e => Math.abs(e.added) > QUANTITY_EPSILON)
}
