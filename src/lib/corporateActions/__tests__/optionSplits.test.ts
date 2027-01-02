import { describe, expect, it } from 'vitest'
import { resolveOptionSplits } from '../optionSplits'
import type { TransactionWithHolding, TransactionTypeValue } from '../../../types/transaction'

const EXPIRY = '2022-09-16'

function trade(id: string, date: string, type: TransactionTypeValue, strike: number, quantity: number, overrides: Partial<TransactionWithHolding> = {}): TransactionWithHolding {
  return {
    id, date, type, quantity, source: 'Charles Schwab', symbol: `ACME 09/16/2022 ${strike.toFixed(2)} C`, name: null,
    price: 1, currency: 'USD', total: null, fee: null, notes: null, underlying_symbol: 'ACME', option_type: 'CALL',
    strike_price: strike, expiration_date: EXPIRY, contract_size: 100, ...overrides,
  }
}
const buy = (id: string, date: string, strike: number, quantity: number) => trade(id, date, 'OPTIONS_BUY_TO_OPEN', strike, quantity)
const split = (id: string, date: string, strike: number, quantity: number) => trade(id, date, 'OPTIONS_STOCK_SPLIT', strike, quantity)
const contract = (strike: number) => `ACME 09/16/2022 ${strike.toFixed(2)} C`

describe('resolveOptionSplits', () => {
  it('carries a long position over to the new contract', () => {
    const { adjustments, applied, unresolved } = resolveOptionSplits([buy('a', '2021-06-07', 800, 2), split('s', '2021-07-20', 200, 6)])
    expect(adjustments.get('a')).toEqual({ holdingSymbol: contract(200), multiplier: 4, splitIds: ['s'] })
    expect(applied).toEqual([{ underlying: 'ACME', date: '2021-07-20', from: contract(800), to: contract(200), ratio: 4 }])
    expect(unresolved).toEqual([])
  })

  it('adds equivalent strike spellings together and leaves other contract sizes alone', () => {
    const { adjustments, unresolved } = resolveOptionSplits([
      buy('a', '2021-06-07', 800, 1),
      { ...buy('b', '2021-06-08', 800, 1), symbol: 'ACME 09/16/2022 800 C' },
      { ...buy('mini', '2021-06-09', 800, 3), contract_size: 10 },
      split('s', '2021-07-20', 200, 5),
      { ...split('s2', '2021-07-20', 200, 1), symbol: 'ACME 09/16/2022 200 C' },
    ])
    expect(unresolved).toEqual([])
    expect([...adjustments.keys()]).toEqual(['a', 'b'])
    expect(adjustments.get('b')).toMatchObject({ holdingSymbol: contract(200), multiplier: 4 })
  })

  it('carries a short position over, from rows with a negative quantity', () => {
    const { adjustments } = resolveOptionSplits([trade('a', '2021-06-07', 'OPTIONS_SELL_TO_OPEN', 800, 2), split('s', '2021-07-20', 200, -6)])
    expect(adjustments.get('a')).toMatchObject({ holdingSymbol: contract(200), multiplier: 4 })
  })

  it('takes the ratio from the contracts still open, not all that were bought', () => {
    const { adjustments } = resolveOptionSplits([
      buy('a', '2021-06-07', 800, 5),
      trade('b', '2021-06-08', 'OPTIONS_SELL_TO_CLOSE', 800, 3),
      split('s', '2021-07-20', 200, 6),
    ])
    expect(adjustments.get('a')!.multiplier).toBe(4)
    expect(adjustments.get('b')!.multiplier).toBe(4)
  })

  it('leaves trades on or after the split date alone', () => {
    const { adjustments } = resolveOptionSplits([
      buy('a', '2021-06-07', 800, 2), split('s', '2021-07-20', 200, 6),
      buy('same-day', '2021-07-20', 200, 1), buy('new-800', '2021-08-02', 800, 1),
    ])
    expect([...adjustments.keys()]).toEqual(['a'])
  })

  it('accepts a strike rounded to the cent', () => {
    const { adjustments } = resolveOptionSplits([buy('a', '2021-06-07', 1000, 1), split('s', '2021-07-20', 333.33, 2)])
    expect(adjustments.get('a')!.multiplier).toBe(3)
  })

  it('picks the strike whose ratio agrees with the quantities', () => {
    const { adjustments, unresolved } = resolveOptionSplits([
      buy('a', '2021-06-07', 800, 2), buy('b', '2021-06-07', 600, 2), split('s', '2021-07-20', 200, 6),
    ])
    expect(adjustments.get('a')!.holdingSymbol).toBe(contract(200))
    expect(unresolved).toEqual([])
  })

  it('restates every earlier contract on the underlying, including one closed before the split', () => {
    const { adjustments, applied, unresolved } = resolveOptionSplits([
      buy('a', '2021-06-07', 800, 2),
      buy('b', '2021-06-10', 200, 3), trade('c', '2021-07-01', 'OPTIONS_SELL_TO_CLOSE', 200, 3),
      split('s', '2021-07-20', 200, 6),
      trade('d', '2021-12-06', 'OPTIONS_SELL_TO_CLOSE', 200, 8),
    ])
    const closed = { holdingSymbol: contract(50), multiplier: 4, splitIds: ['s'] }
    expect(Object.fromEntries(adjustments)).toEqual({
      a: { holdingSymbol: contract(200), multiplier: 4, splitIds: ['s'] }, b: closed, c: closed,
    })
    expect(applied).toHaveLength(1)
    expect(unresolved).toEqual([])
  })

  it('leaves a contract that expired before the split alone', () => {
    const { adjustments } = resolveOptionSplits([
      trade('old', '2021-05-03', 'OPTIONS_BUY_TO_OPEN', 800, 1, { symbol: 'ACME 06/18/2021 800.00 C', expiration_date: '2021-06-18' }),
      buy('a', '2021-06-07', 800, 2), split('s', '2021-07-20', 200, 6),
    ])
    expect([...adjustments.keys()]).toEqual(['a'])
  })

  it('reports splits of one underlying that give different ratios, as at most one can be right', () => {
    const { adjustments, unresolved } = resolveOptionSplits([
      buy('a', '2021-06-07', 800, 2), buy('b', '2021-06-07', 100, 2),
      split('s1', '2021-07-20', 200, 6), split('s2', '2021-07-20', 50, 2),
    ])
    expect(adjustments.size).toBe(0)
    expect(unresolved.map(u => [u.id, u.reason])).toEqual([['s1', 'ratio-mismatch'], ['s2', 'ratio-mismatch']])
  })

  it('ignores the same contract held at another broker', () => {
    const { adjustments, unresolved } = resolveOptionSplits([
      buy('a', '2021-06-07', 800, 2), split('s', '2021-07-20', 200, 6),
      trade('ib', '2021-06-07', 'OPTIONS_BUY_TO_OPEN', 800, 2, { source: 'Interactive Brokers', symbol: 'ACME  220916C00800000' }),
    ])
    expect([...adjustments.keys()]).toEqual(['a'])
    expect(unresolved).toEqual([])
  })

  it('keeps two strikes apart when one splits into the other\'s old strike', () => {
    const { adjustments, unresolved } = resolveOptionSplits([
      buy('a', '2021-06-07', 800, 2), buy('b', '2021-06-07', 200, 3),
      split('s1', '2021-07-20', 200, 6), split('s2', '2021-07-20', 50, 9),
    ])
    expect(adjustments.get('a')!.holdingSymbol).toBe(contract(200))
    expect(adjustments.get('b')!.holdingSymbol).toBe(contract(50))
    expect(unresolved).toEqual([])
  })

  it('follows a contract through two splits', () => {
    const { adjustments } = resolveOptionSplits([
      buy('a', '2021-01-04', 800, 2), split('s1', '2021-07-20', 200, 6), split('s2', '2022-02-01', 100, 8),
    ])
    expect(adjustments.get('a')).toEqual({ holdingSymbol: contract(100), multiplier: 8, splitIds: ['s1', 's2'] })
  })

  it('ignores rows that cancel each other out', () => {
    const { adjustments, unresolved } = resolveOptionSplits([split('s1', '2022-06-10', 800, -9), split('s2', '2022-06-07', 800, 9)])
    expect(adjustments.size).toBe(0)
    expect(unresolved).toEqual([])
  })

  it.each([
    ['no-open-position', 'nothing is open in another strike', [split('s', '2021-07-20', 200, 6)]],
    ['no-open-position', 'the position was already closed', [buy('a', '2021-06-07', 800, 2), trade('b', '2021-06-08', 'OPTIONS_SELL_TO_CLOSE', 800, 2), split('s', '2021-07-20', 200, 6)]],
    ['no-open-position', 'the open position is on the other side', [buy('a', '2021-06-07', 800, 2), split('s', '2021-07-20', 200, -6)]],
    ['no-open-position', 'the expiry differs', [trade('a', '2021-06-07', 'OPTIONS_BUY_TO_OPEN', 800, 2, { expiration_date: '2022-01-21' }), split('s', '2021-07-20', 200, 6)]],
    ['ratio-mismatch', 'some of the purchases are missing', [buy('a', '2021-06-07', 800, 1), split('s', '2021-07-20', 200, 6)]],
  ] as const)('reports %s instead of guessing when %s', (reason, _, rows) => {
    const { adjustments, unresolved } = resolveOptionSplits([...rows])
    expect(adjustments.size).toBe(0)
    expect(unresolved).toEqual([{ id: 's', symbol: contract(200), date: '2021-07-20', source: 'Charles Schwab', reason }])
  })

  it('reports an ambiguous split when two contracts fit equally well', () => {
    // Rounding to the cent makes both strikes a 2:1 match
    const { adjustments, unresolved } = resolveOptionSplits([
      buy('a', '2021-06-07', 5, 1), buy('b', '2021-06-07', 5.01, 1), split('s', '2021-07-20', 2.5, 1),
    ])
    expect(adjustments.size).toBe(0)
    expect(unresolved.map(u => u.reason)).toEqual(['ambiguous'])
  })

  it('finds the position under the ticker its company changed to', () => {
    const { adjustments } = resolveOptionSplits([
      { ...buy('a', '2021-06-07', 800, 2), symbol: 'OLDCO 09/16/2022 800.00 C', underlying_symbol: 'OLDCO', holding_symbol: contract(800) },
      split('s', '2021-07-20', 200, 6),
    ])
    expect(adjustments.get('a')!.holdingSymbol).toBe(contract(200))
  })
})
