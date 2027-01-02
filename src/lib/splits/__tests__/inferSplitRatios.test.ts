import { describe, expect, it } from 'vitest'
import { inferSplitRatios } from '../inferSplitRatios'
import { BrokerType } from '../../../types/broker'
import type { TransactionWithHolding } from '../../../types/transaction'

let nextId = 1
function row(date: string, type: TransactionWithHolding['type'], quantity: number | null, overrides: Partial<TransactionWithHolding> = {}): TransactionWithHolding {
  return {
    id: `f-${nextId++}`, source: BrokerType.SCHWAB, symbol: 'ACME', name: null, date, type, quantity,
    price: 1, currency: 'USD', total: null, fee: null, notes: null, ratio: null, ...overrides,
  }
}
const buy = (date: string, quantity: number, overrides = {}) => row(date, 'BUY', quantity, overrides)
const sell = (date: string, quantity: number, overrides = {}) => row(date, 'SELL', quantity, overrides)
const split = (quantity: number | null, overrides = {}) => row('2026-11-20', 'STOCK_SPLIT', quantity, { notes: 'Stock split', ...overrides })

function ratioFor(rows: TransactionWithHolding[], optionSplits: { underlying: string; date: string; ratio: number }[] = []) {
  const { transactions, inferred } = inferSplitRatios(rows, optionSplits)
  const ratio = transactions.find(tx => tx.type === 'STOCK_SPLIT')!.ratio
  expect(inferred.map(i => i.ratio)).toEqual(ratio ? [ratio] : [])
  return ratio
}

describe('inferSplitRatios', () => {
  it('compares the shares added with the shares held', () => {
    const { transactions, inferred } = inferSplitRatios([buy('2026-05-11', 150), sell('2026-06-01', 50), split(700)], [])
    expect(transactions[2].ratio).toBe('8:1')
    expect(inferred).toEqual([{ id: transactions[2].id, symbol: 'ACME', date: '2026-11-20', ratio: '8:1', held: 100, added: 700 }])
  })

  it('reads a 3:2 split and fractional holdings', () => {
    expect(ratioFor([buy('2026-05-11', 100), split(50)])).toBe('3:2')
    expect(ratioFor([buy('2026-05-11', 33.3333), split(233.3331)])).toBe('8:1')
  })

  it('reads a split of a short position', () => {
    expect(ratioFor([sell('2026-05-11', 100, { is_short_sell: true }), split(-700)])).toBe('8:1')
  })

  it('does not count shares bought on or after the split date', () => {
    expect(ratioFor([buy('2026-05-11', 100), buy('2026-11-20', 10), split(700)])).toBe('8:1')
  })

  it('counts earlier splits in the shares held', () => {
    expect(ratioFor([
      buy('2024-05-04', 10), row('2025-02-03', 'STOCK_SPLIT', null, { id: 'auto-split-ACME', source: 'Community', ratio: '10:1' }), split(700),
    ].reverse())).toBe('8:1')
  })

  it('counts only Schwab\'s shares, including transfers in', () => {
    expect(ratioFor([
      buy('2026-05-11', 90), buy('2026-05-11', 25, { source: BrokerType.TRADING212 }), row('2026-05-06', 'TRANSFER', 10), split(700),
    ])).toBe('8:1')
  })

  it('counts a vest left out of the gains for having no price', () => {
    expect(ratioFor([buy('2026-05-11', 100, { ignored: true, incomplete: true, price: null }), split(700)])).toBe('8:1')
  })

  it('adds up a split booked in two rows', () => {
    const { transactions, inferred } = inferSplitRatios([buy('2026-05-11', 100), split(600), split(100)], [])
    expect(transactions.map(tx => tx.ratio)).toEqual([null, '8:1', null])
    expect(inferred).toHaveLength(1)
  })

  describe('leaves the split for the user to fix', () => {
    it('when no shares are held', () => expect(ratioFor([split(700)])).toBeNull())
    it('when the row has no quantity', () => expect(ratioFor([buy('2026-05-11', 100), split(null)])).toBeNull())
    it('when the ratio is not a simple one', () => expect(ratioFor([buy('2026-05-11', 90), split(700)])).toBeNull())
    it('when the ratio is larger than real splits are', () => expect(ratioFor([buy('2026-05-11', 1), split(700)])).toBeNull())
    it('when an earlier row that moved shares was not recognised', () =>
      expect(ratioFor([buy('2026-05-11', 100), row('2026-06-01', 'UNKNOWN', 20), split(700)])).toBeNull())
    it('when more was sold than bought, so history is missing', () =>
      expect(ratioFor([buy('2026-05-11', 50), sell('2026-06-01', 150), buy('2026-07-01', 200), split(700)])).toBeNull())
    it('when the option split on the same date gives another ratio', () =>
      expect(ratioFor([buy('2026-05-11', 50), split(700)], [{ underlying: 'ACME', date: '2026-11-20', ratio: 8 }])).toBeNull())
    it('when it is a reverse split, whose rows don\'t say how many shares were removed', () => {
      expect(ratioFor([buy('2026-05-11', 100), split(50, { notes: 'Reverse split' })])).toBeNull()
      expect(ratioFor([buy('2026-05-11', 100), split(50, { name: 'ACME CORP REVERSE SPLIT' })])).toBeNull()
    })
    it('when it was saved by a version that did not record which kind of split it was', () =>
      expect(ratioFor([buy('2026-05-11', 100), split(50, { notes: null })])).toBeNull())
    it('when vested shares were moved to the brokerage account, as both files list them', () =>
      expect(ratioFor([
        buy('2026-05-05', 100, { source: BrokerType.SCHWAB_EQUITY_AWARDS }), row('2026-05-06', 'TRANSFER', 100), split(400),
      ])).toBeNull())
    it.each([[100, 350, '9:2'], [100, 450, '11:2'], [100, 75, '7:4']])('when %i held and %i added make an unlikely %s', (held, added) =>
      expect(ratioFor([buy('2026-05-11', held), split(added)])).toBeNull())
    it('when an earlier split has no ratio, so the shares held then are not known', () => {
      const { inferred } = inferSplitRatios([
        buy('2024-05-04', 100), row('2025-02-03', 'STOCK_SPLIT', null, { notes: 'Stock split' }), split(3600),
      ], [])
      expect(inferred).toEqual([])
    })
    it('when it came from a broker whose split quantities are not additions', () =>
      expect(ratioFor([buy('2026-05-11', 100, { source: BrokerType.REVOLUT }), split(700, { source: BrokerType.REVOLUT })])).toBeNull())
  })

  it('leaves a split another record already covers alone', () => {
    const { transactions, inferred } = inferSplitRatios([
      buy('2026-05-11', 50), split(700), row('2026-11-19', 'STOCK_SPLIT', null, { id: 'auto-split-ACME', ratio: '8:1' }),
    ], [])
    expect(transactions[1].ratio).toBeNull()
    expect(inferred).toEqual([])
  })
})
