import { describe, expect, it } from 'vitest'
import { applyTickerChanges, findTickerChanges, type TickerChange } from '../tickerChanges'
import type { GenericTransaction } from '../../../types/transaction'

const CHANGES: TickerChange[] = [
  { from: 'OLD', to: 'MID', effective: '2021-03-10', note: 'test' },
  { from: 'MID', to: 'NEW', effective: '2022-03-10', note: 'test' },
]

let nextId = 1
function row(overrides: Partial<GenericTransaction>): GenericTransaction {
  return {
    id: `f-${nextId++}`, source: 'Charles Schwab', symbol: 'OLD', name: null, date: '2021-01-04', type: 'BUY',
    quantity: 1, price: 1, currency: 'USD', total: 1, fee: null, notes: null, ...overrides,
  }
}
const option = (symbol: string, date: string, overrides: Partial<GenericTransaction> = {}) => row({
  symbol, date, type: 'OPTIONS_BUY_TO_OPEN', underlying_symbol: symbol.split(' ')[0],
  option_type: 'CALL', strike_price: 10, expiration_date: '2023-01-20', ...overrides,
})
const holdingOf = (tx: GenericTransaction) => applyTickerChanges([tx], CHANGES)[0].holding_symbol

describe('applyTickerChanges', () => {
  it('names an earlier holding by its current ticker and leaves the statement\'s symbol alone', () => {
    const [tx] = applyTickerChanges([row({ symbol: 'MID', date: '2022-01-04' })], CHANGES)
    expect(tx).toMatchObject({ symbol: 'MID', holding_symbol: 'NEW' })
  })

  it('follows a chain of changes', () => {
    expect(holdingOf(row({ symbol: 'OLD', date: '2021-01-04' }))).toBe('NEW')
  })

  it('renames the underlying in an option contract and keeps its terms', () => {
    expect(holdingOf(option('MID 01/20/2023 10.00 C', '2022-01-04'))).toBe('NEW 01/20/2023 10.00 C')
  })

  it('keeps the padding of a six-character option root', () => {
    const changes = [{ from: 'LONG', to: 'AB', effective: '2022-03-10', note: 'test' }]
    const [tx] = applyTickerChanges([option('LONG  230120C00010000', '2022-01-04')], changes)
    expect(tx.holding_symbol).toBe('AB    230120C00010000')
  })

  it('reads and writes a root that fills all six characters', () => {
    const changes = [{ from: 'LONGER', to: 'SHORT', effective: '2022-03-10', note: 'test' }, { from: 'SHORT', to: 'LATEST', effective: '2022-06-10', note: 'test' }]
    const [tx] = applyTickerChanges([option('LONGER230120C00010000', '2022-01-04')], changes)
    expect(tx.holding_symbol).toBe('LATEST230120C00010000')
  })

  it('still follows a row a broker books under the old ticker a few days late', () => {
    expect(holdingOf(row({ symbol: 'MID', date: '2022-03-14' }))).toBe('NEW')
  })

  it('leaves a later company that reuses the ticker alone', () => {
    expect(holdingOf(row({ symbol: 'MID', date: '2022-06-01' }))).toBeUndefined()
  })

  it('leaves a cryptoasset with the same ticker alone', () => {
    expect(holdingOf(row({ symbol: 'MID', source: 'Coinbase', date: '2022-01-04' }))).toBeUndefined()
  })

  it('works the name out again from the symbol, so an outdated one is not kept', () => {
    const [tx] = applyTickerChanges([{ ...row({ symbol: 'OTHER' }), holding_symbol: 'NEW' }], CHANGES)
    expect(tx.holding_symbol).toBeUndefined()
  })
})

describe('findTickerChanges', () => {
  it('reports each change that joined rows under both tickers, once', () => {
    const rows = applyTickerChanges([
      row({ symbol: 'MID', date: '2022-01-04' }),
      row({ symbol: 'MID', date: '2022-01-05' }),
      row({ symbol: 'NEW', date: '2022-05-04', type: 'SELL' }),
    ], CHANGES)
    expect(findTickerChanges(rows, CHANGES)).toEqual([
      { from: 'MID', to: 'NEW', effective: '2022-03-10', transactionIds: [rows[0].id, rows[1].id] },
    ])
  })

  it('stays quiet when nothing is held under the new ticker', () => {
    const rows = applyTickerChanges([
      row({ symbol: 'MID', date: '2022-01-04' }),
      row({ symbol: 'MID', date: '2022-01-05', type: 'SELL' }),
    ], CHANGES)
    expect(findTickerChanges(rows, CHANGES)).toEqual([])
  })
})
