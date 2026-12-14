import { describe, it, expect } from 'vitest'
import { prepareTransactionRows } from '../transactionRows'
import { calculateCGT } from '../cgt/engine'
import { buildBadgeIndex, buildCGTBadges } from '../cgtBadges'
import { EnrichedTransaction } from '../../types/transaction'
import { getTaxYear } from '../../utils/taxYear'
import { BrokerType } from '../../types/broker'

function tx(id: string, date: string, type: 'BUY' | 'SELL', quantity: number, priceGbp: number,
  extra: Partial<EnrichedTransaction> = {}): EnrichedTransaction {
  return {
    id, source: 'test', symbol: 'AAPL', name: null, date, type, quantity, price: priceGbp,
    currency: 'GBP', total: quantity * priceGbp, fee: null, notes: null,
    fx_rate: 1, price_gbp: priceGbp, value_gbp: quantity * priceGbp, fee_gbp: null,
    fx_source: 'Native GBP', fx_error: null, tax_year: getTaxYear(date),
    ...extra,
  }
}

function badgesFor(transactions: EnrichedTransaction[]) {
  const result = calculateCGT(transactions)
  const index = buildBadgeIndex(result.disposals, result.section104Pools)
  return (id: string) => buildCGTBadges(result.transactions.find(t => t.id === id)!, index)
}

describe('buildCGTBadges', () => {
  it('marks an ignored row Incomplete, not Section 104, since the engine leaves it out', () => {
    const badges = badgesFor([
      tx('vest', '2023-01-10', 'BUY', 10, 0, { source: BrokerType.SCHWAB, ignored: true, incomplete: true }),
      tx('buy', '2023-02-10', 'BUY', 5, 10),
    ])

    expect(badges('vest').map(b => [b.kind, b.label])).toEqual([['IGNORED', 'Incomplete']])
    expect(badges('vest')[0].title).toMatch(/^Not counted: .*Equity Awards file/)
    expect(badges('vest')[0].helpContext).toBe('stock-plan')
    expect(badges('buy').map(b => b.kind)).toEqual(['SECTION_104'])
  })

  it('labels same-day, 30-day and Section 104 matches on both sides', () => {
    const badges = badgesFor([
      tx('pool', '2023-01-10', 'BUY', 100, 10),
      tx('sell', '2023-06-01', 'SELL', 30, 12),
      tx('same', '2023-06-01', 'BUY', 10, 11),
      tx('bnb', '2023-06-10', 'BUY', 5, 11.5),
    ])

    expect(badges('sell').map(b => b.label)).toEqual(['Same Day', '30-Day', 'Section 104'])
    expect(badges('sell')[0].title).toBe('Same Day: Matched 10.00 shares bought on same day (TCGA92/S105(1))')
    expect(badges('sell')[2].title).toBe('Section 104: Matched 15.00 shares at average cost £10.00/share from pooled holdings')
    expect(badges('same').map(b => b.kind)).toEqual(['SAME_DAY'])
    expect(badges('bnb')[0].title).toBe('30-Day: 5.00 shares matched to disposal (bed & breakfast rule TCGA92/S106A(5))')
    expect(badges('pool')[0].title).toBe(
      'Section 104: 100.00 shares added to pool (new balance: 100.00 shares at £10.00/share average cost)'
    )
  })

  it('warns about an incomplete disposal, with original and split-adjusted quantities', () => {
    const badges = badgesFor([
      tx('sell', '2023-06-01', 'SELL', 5, 12, { split_multiplier: 2, split_adjusted_quantity: 10 }),
    ])

    const [warning] = badges('sell')
    expect(warning.kind).toBe('INCOMPLETE')
    expect(warning.helpContext).toBe('incomplete')
    expect(warning.title).toContain('Warning: 5.00 shares (10.00 split-adjusted) could not be matched')
  })

  it('gives no badges to transactions that are neither acquisitions nor disposals', () => {
    const badges = badgesFor([tx('div', '2023-06-01', 'BUY', 1, 1, { type: 'DIVIDEND' })])
    expect(badges('div')).toEqual([])
  })
})

describe('prepareTransactionRows', () => {
  it('keeps the order of same-day fills and leaves the original transactions untouched', () => {
    const result = calculateCGT([
      tx('later', '2024-05-01', 'BUY', 1, 20),
      tx('b', '2023-06-01', 'BUY', 2, 10),
      tx('a', '2023-06-01', 'BUY', 3, 12),
    ])
    const { rows, taxYears } = prepareTransactionRows(result)
    expect(rows.map(row => row.tx.id)).toEqual(['b', 'a', 'later'])
    expect(result.transactions.map(t => t.id)).toEqual(['later', 'b', 'a'])
    expect(taxYears).toEqual(['2024/25', '2023/24'])
  })

  it('flags a disposal with missing acquisitions even when the sale itself is complete', () => {
    const result = calculateCGT([tx('sale', '2024-06-01', 'SELL', 5, 15)])
    const { rows, attentionCount } = prepareTransactionRows(result)
    expect(rows[0]).toMatchObject({ needsAttention: true, isIncomplete: false })
    expect(rows[0].cgtBadges.map(b => b.kind)).toEqual(['INCOMPLETE'])
    expect(attentionCount).toBe(1)
  })

  it('prioritises FX errors over ignored and incomplete states, counting each row once', () => {
    const result = calculateCGT([
      tx('vest', '2024-06-01', 'BUY', 1, 0, { incomplete: true, ignored: true }),
      tx('fx', '2024-06-02', 'BUY', 1, 0, { incomplete: true, ignored: true, currency: 'USD', fx_error: 'Missing rate' }),
      tx('missing', '2024-06-03', 'BUY', 1, 0, { incomplete: true }),
      tx('ok', '2024-06-04', 'BUY', 10, 12),
    ])
    const display = prepareTransactionRows(result)
    expect(display.rows.map(row => row.status)).toEqual(['ignored', 'fxError', 'incomplete', 'normal'])
    expect(display).toMatchObject({ attentionCount: 3, fxErrorCount: 1, hasForeign: true })
  })
})
