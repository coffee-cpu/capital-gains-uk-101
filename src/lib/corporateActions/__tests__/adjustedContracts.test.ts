import { describe, expect, it } from 'vitest'
import { applyAdjustedContracts } from '../adjustedContracts'
import type { TransactionWithHolding, TransactionTypeValue } from '../../../types/transaction'

function trade(id: string, date: string, type: TransactionTypeValue, underlying: string, quantity: number, overrides: Partial<TransactionWithHolding> = {}): TransactionWithHolding {
  return {
    id, date, type, quantity, source: 'Charles Schwab', symbol: `${underlying} 03/19/2027 200.00 C`, name: null,
    price: 1, currency: 'USD', total: null, fee: null, notes: null, underlying_symbol: underlying, option_type: 'CALL',
    strike_price: 200, expiration_date: '2027-03-19', contract_size: 100, ...overrides,
  }
}
const open = trade('a', '2026-06-10', 'OPTIONS_BUY_TO_OPEN', 'MOD', 2)
const close = trade('b', '2026-10-05', 'OPTIONS_SELL_TO_CLOSE', 'MOD1', 2)

describe('applyAdjustedContracts', () => {
  it('names the original position after the adjusted contract it became', () => {
    const { transactions, adjusted } = applyAdjustedContracts([open, close])
    expect(transactions.map(tx => [tx.symbol, tx.holding_symbol])).toEqual([
      ['MOD 03/19/2027 200.00 C', 'MOD1 03/19/2027 200.00 C'],
      ['MOD1 03/19/2027 200.00 C', undefined],
    ])
    expect(adjusted).toEqual([
      { from: 'MOD 03/19/2027 200.00 C', to: 'MOD1 03/19/2027 200.00 C', transactionIds: ['a', 'b'] },
    ])
  })

  it('leaves trades in the original ticker after the change alone, as they are in a new contract', () => {
    const later = { ...open, id: 'later', date: '2026-10-20' }
    const { transactions } = applyAdjustedContracts([open, close, later])
    expect(transactions.find(tx => tx.id === 'later')!.holding_symbol).toBeUndefined()
  })

  it('reports a contract closed in several trades once', () => {
    const { adjusted: found } = applyAdjustedContracts([open, { ...close, quantity: 1 }, { ...close, id: 'c', date: '2026-10-06', quantity: 1 }])
    expect(found.map(f => f.transactionIds)).toEqual([['a', 'b', 'c']])
  })

  it('follows a position whose adjusted contract was bought again after it was sold', () => {
    const again = trade('c', '2026-11-02', 'OPTIONS_BUY_TO_OPEN', 'MOD1', 2)
    const { transactions } = applyAdjustedContracts([open, close, again].reverse())
    expect(transactions.find(tx => tx.id === 'a')!.holding_symbol).toBe(close.symbol)
  })

  it.each([
    ['the original position was closed', [open, trade('x', '2026-07-01', 'OPTIONS_SELL_TO_CLOSE', 'MOD', 2), close]],
    ['the original was opened later', [{ ...open, date: '2026-11-02' }, close]],
    ['the contract size differs', [open, { ...close, contract_size: 10 }]],
    ['the strike differs', [{ ...open, strike_price: 190, symbol: 'MOD 03/19/2027 190.00 C' }, close]],
    ['the adjusted contract was bought as well as sold', [open, trade('x', '2026-09-01', 'OPTIONS_BUY_TO_OPEN', 'MOD1', 2), close]],
  ])('changes nothing when %s', (_, rows) => {
    expect(applyAdjustedContracts(rows)).toEqual({ transactions: rows, adjusted: [] })
  })
})
