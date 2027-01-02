import { describe, expect, it } from 'vitest'
import { findAdjustedContracts } from '../adjustedContracts'
import type { TransactionWithHolding, TransactionTypeValue } from '../../../types/transaction'

function trade(id: string, date: string, type: TransactionTypeValue, underlying: string, quantity: number, overrides: Partial<TransactionWithHolding> = {}): TransactionWithHolding {
  return {
    id, date, type, quantity, source: 'Charles Schwab', symbol: `${underlying} 01/15/2027 260.00 C`, name: null,
    price: 1, currency: 'USD', total: null, fee: null, notes: null, underlying_symbol: underlying, option_type: 'CALL',
    strike_price: 260, expiration_date: '2027-01-15', contract_size: 100, ...overrides,
  }
}
const open = trade('a', '2026-05-04', 'OPTIONS_BUY_TO_OPEN', 'MOD', 2)
const close = trade('b', '2026-10-05', 'OPTIONS_SELL_TO_CLOSE', 'MOD1', 2)

describe('findAdjustedContracts', () => {
  it('links an adjusted contract to the open position it came from', () => {
    expect(findAdjustedContracts([open, close])).toEqual([
      { from: 'MOD 01/15/2027 260.00 C', to: 'MOD1 01/15/2027 260.00 C', transactionIds: ['a', 'b'] },
    ])
  })

  it('reports a contract closed in several trades once', () => {
    const found = findAdjustedContracts([open, { ...close, quantity: 1 }, { ...close, id: 'c', date: '2026-10-06', quantity: 1 }])
    expect(found.map(f => f.transactionIds)).toEqual([['a', 'b', 'c']])
  })

  it.each([
    ['the original position was closed', [open, trade('x', '2026-06-01', 'OPTIONS_SELL_TO_CLOSE', 'MOD', 2), close]],
    ['the original was opened later', [{ ...open, date: '2026-11-02' }, close]],
    ['the strike differs', [{ ...open, strike_price: 250, symbol: 'MOD 01/15/2027 250.00 C' }, close]],
    ['the adjusted contract was bought as well as sold', [open, trade('x', '2026-09-01', 'OPTIONS_BUY_TO_OPEN', 'MOD1', 2), close]],
  ])('says nothing when %s', (_, rows) => {
    expect(findAdjustedContracts(rows)).toEqual([])
  })
})
