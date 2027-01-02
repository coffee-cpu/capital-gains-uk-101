import { describe, it, expect } from 'vitest'
import { legacySwapSales } from '../legacyCoinbasePro'
import { normalizeCoinbaseProTransactions } from '../parsers/coinbasePro'
import { findDataIssues } from '../issues'
import type { EnrichedTransaction } from '../../types/transaction'
import type { DataNotices, DisposalRecord } from '../../types/cgt'

function tx(overrides: Partial<EnrichedTransaction> = {}): EnrichedTransaction {
  return {
    id: 'tx-1',
    source: 'Test Broker',
    symbol: 'ACME',
    name: null,
    date: '2024-06-10',
    type: 'BUY',
    quantity: 10,
    price: 100,
    currency: 'USD',
    total: 1000,
    fee: 0,
    notes: null,
    fx_rate: 1.25,
    price_gbp: 80,
    value_gbp: 800,
    fee_gbp: 0,
    fx_source: 'HMRC Monthly',
    tax_year: '2024/25',
    ...overrides,
  }
}

function disposal(id: string, isIncomplete: boolean): DisposalRecord {
  return {
    id: `disposal-${id}`,
    disposal: tx({ id, type: 'SELL' }),
    matchings: [],
    proceedsGbp: 0,
    allowableCostsGbp: 0,
    gainOrLossGbp: 0,
    taxYear: '2024/25',
    isIncomplete,
  }
}

const NO_NOTICES: DataNotices = { overlappingRows: [], splitConflicts: [] }


const codes = (issues: { code: string }[]) => issues.map(i => i.code)

describe('findDataIssues', () => {
  it('returns nothing for clean data', () => {
    expect(findDataIssues({ transactions: [tx()], disposals: [disposal('s1', false)], dataNotices: NO_NOTICES })).toEqual([])
  })

  it('flags identifiable option and short rows from older Generic CSV sessions only', () => {
    const source = 'Generic CSV'
    const transactions = [
      tx({ source, id: 'old-option', type: 'OPTIONS_BUY_TO_OPEN' }),
      tx({ source, id: 'old-short', type: 'SELL', is_short_sell: true }),
      tx({ source, id: 'ignored', type: 'OPTIONS_SELL_TO_CLOSE', ignored: true }),
      tx({ source, id: 'ordinary', type: 'SELL' }),
      tx({ source: 'Charles Schwab', id: 'native', type: 'OPTIONS_SELL_TO_OPEN', is_short_sell: true }),
    ]
    const issues = findDataIssues({ transactions, disposals: [] })
    expect(issues).toMatchObject([{
      code: 'GENERIC_UNSUPPORTED_POSITION', severity: 'warning', count: 2,
      transactionIds: ['old-option', 'old-short'],
    }])
    expect(issues[0].remedy?.web).toContain('original broker')
  })

  it('warns once per conflicting Coinbase Pro fill, even when both swap legs changed', () => {
    const swap = { source: 'Coinbase Pro', broker_transaction_id: 'LINK-ETH:17', currency: 'GBP', price: 10 }
    const old = [
      tx({ ...swap, id: 'old-1', symbol: 'LINK', type: 'SELL', total: 90, fee: 10, price: 9 }),
      tx({ ...swap, id: 'old-2', symbol: 'ETH', quantity: 9, total: 90 }),
    ]
    const current = [
      tx({ ...swap, id: 'new-1', symbol: 'LINK', type: 'SELL', total: 100, fee: 5 }),
      tx({ ...swap, id: 'new-2', symbol: 'ETH', total: 100, fee: 5 }),
      tx({ ...swap, id: 'new-3', symbol: 'ETH', type: 'SELL', quantity: 1, total: 10 }),
    ]
    for (const transactions of [[...old, ...current], [...current, ...old]]) {
      const issues = findDataIssues({ transactions, disposals: [] })
      expect(issues).toHaveLength(1)
      expect(issues[0]).toMatchObject({
        code: 'COINBASE_PRO_FILL_CONFLICT', severity: 'warning', count: 1,
        details: ['LINK-ETH:17'],
      })
      expect(issues[0].remedy?.web).toContain('Start a new session')
    }

    // A sale, acquisition and fee disposal legitimately share one ID.
    expect(findDataIssues({ transactions: current, disposals: [] })).toEqual([])
  })

  it('compares amounts only for the same identified Coinbase Pro leg', () => {
    const fill = tx({ source: 'Coinbase Pro', broker_transaction_id: 'LINK-ETH:17' })
    const copy = { ...fill, id: 'copy' }
    const check = (changes: Partial<EnrichedTransaction>) =>
      codes(findDataIssues({ transactions: [fill, { ...copy, ...changes }], disposals: [] }))
    expect(check({ fee: 1 })).toEqual(['COINBASE_PRO_FILL_CONFLICT'])
    expect(check({ total: 999 })).toEqual(['COINBASE_PRO_FILL_CONFLICT'])
    expect(check({})).toEqual([])
    expect(check({ source: 'Coinbase', total: 999 })).toEqual([])
    expect(check({ broker_transaction_id: undefined, total: 999 })).toEqual([])
    expect(check({ broker_transaction_id: 'LINK-ETH:18', total: 999 })).toEqual([])
  })

  it.each(['Coinbase Pro', 'Generic CSV'])('warns on the old GBP swap fee pattern from %s without relying on stored IDs', source => {
    const base = { source, currency: 'GBP', total: 90, price: 10 }
    const sale = tx({ ...base, id: 'saved-1', symbol: 'LINK', type: 'SELL', price: 9, fee: 10,
      notes: '[Crypto-to-Crypto Disposal] Trade ID: 2' })
    const purchase = tx({ ...base, id: 'saved-2', symbol: 'ETH', quantity: 9, fee: 0,
      notes: '[Crypto-to-Crypto Acquisition] Trade ID: 2' })
    const check = (...transactions: EnrichedTransaction[]) => findDataIssues({ transactions, disposals: [] })
    expect(check(purchase, sale)).toMatchObject([{
      code: 'COINBASE_PRO_LEGACY_SWAP', severity: 'warning', count: 1, transactionIds: ['saved-1'],
    }])
    expect(codes(check(sale, { ...purchase, fee: null }))).toEqual(['COINBASE_PRO_LEGACY_SWAP'])
    expect(check({ ...sale, fee: 5 }, { ...purchase, fee: 5 })).toEqual([])
    expect(check({ ...sale, fee: 0 }, purchase)).toEqual([])
    expect(check(sale, { ...purchase, total: 100 })).toEqual([])
    expect(check(sale, { ...purchase, id: 'different-2' })).toEqual([])
    expect(check(sale, { ...purchase, notes: '[Crypto-to-Crypto Acquisition] Trade ID: 3' })).toEqual([])
    expect(check(sale, { ...purchase, date: '2024-06-11' })).toEqual([])
    expect(check({ ...sale, currency: 'ETH' }, { ...purchase, currency: 'ETH' })).toEqual([])
  })

  it.each([['BUY', '-11'], ['SELL', '9']])('does not flag current Coinbase Pro %s swaps', (side, total) => {
    const rows = normalizeCoinbaseProTransactions([{
      product: 'LINK-ETH', 'trade id': '2', 'created at': '2024-07-11T11:00:00Z',
      side, size: '10', price: '1', total, fee: '1', gbp_value: '10',
    }], 'current')
    expect(rows).toHaveLength(side === 'BUY' ? 2 : 3)
    expect(legacySwapSales(rows)).toEqual([])
  })

  it('lists the affected transactions', () => {
    const failed = tx({ id: 'fx', fx_error: 'No rate' })
    const unknown = tx({ id: 'unk', type: 'UNKNOWN' })
    const issues = findDataIssues({ transactions: [tx(), failed, unknown], disposals: [disposal('s2', true)] })

    expect(issues.map(i => [i.code, i.transactionIds])).toEqual([
      ['FX_RATE_MISSING', ['fx']],
      ['INCOMPLETE_DISPOSAL', ['s2']],
      ['UNKNOWN_TRANSACTION_TYPE', ['unk']],
    ])
  })

  it('lists FX failures per currency and rejected splits with a plain reason', () => {
    const [fx, rejected] = findDataIssues({
      transactions: [
        tx({ id: 'a', fx_error: 'No rate for May' }),
        tx({ id: 'b', fx_error: 'Timeout' }),
        tx({ id: 'c', currency: 'EUR', fx_error: 'No rate for June' }),
      ],
      disposals: [],
      dataNotices: { ...NO_NOTICES, rejectedSplitRecords: [{ symbol: 'ACME', date: '2024-06-10', reason: 'ratio-out-of-range' }] },
    })

    expect(fx.details).toEqual([
      'USD: 2 transactions (first error: No rate for May)',
      'EUR: 1 transaction (first error: No rate for June)',
    ])
    expect(rejected.details).toEqual(['ACME 2024-06-10: ratio too large or too small to be plausible'])
  })

  it('agrees in number with one affected item or several', () => {
    const unknownIssue = (n: number) => findDataIssues({
      transactions: Array.from({ length: n }, (_, i) => tx({ id: `u${i}`, type: 'UNKNOWN' })),
      disposals: [],
    })[0]

    expect(unknownIssue(1).description).toMatch(/^1 transaction has a type .* and was left out/)
    expect(unknownIssue(1).remedy!.web).toMatch(/^If it is a trade/)
    expect(unknownIssue(2).description).toMatch(/^2 transactions have a type .* and were left out/)
    expect(unknownIssue(2).remedy!.web).toMatch(/^If any of them is a trade/)

    const fx = (n: number) => findDataIssues({
      transactions: Array.from({ length: n }, (_, i) => tx({ id: `f${i}`, fx_error: 'No rate' })),
      disposals: [],
    })[0].description
    expect(fx(1)).toContain('its GBP value is missing and totals that include it are wrong')
    expect(fx(2)).toContain('their GBP values are missing and totals that include them are wrong')
  })

  it('checks only the disposals it is given', () => {
    expect(findDataIssues({ transactions: [], disposals: [disposal('s1', false)] })).toEqual([])
  })

  it('gives each channel its own remedy for a split without a ratio', () => {
    const remedy = (notices: Partial<DataNotices>) => findDataIssues({
      transactions: [],
      disposals: [],
      dataNotices: {
        ...NO_NOTICES,
        splitsWithoutRatio: [{ id: 'sp', symbol: 'ACME', date: '2024-06-10', source: 'Test Broker' }],
        ...notices,
      },
    }).find(i => i.code === 'SPLIT_WITHOUT_RATIO')!.remedy!

    expect(remedy({ autoSplits: false }).web).toContain('Turn on "Community split data"')
    expect(remedy({ autoSplits: false }).cli).toContain('without --no-auto-splits')
    expect(remedy({ autoSplits: true, splitDataUnavailableYears: [2024] }).cli).toContain('see SPLIT_DATA_UNAVAILABLE')
    expect(remedy({ autoSplits: true }).cli).toContain("Community split data doesn't have this split")
  })

  it('reports split data that could not be downloaded, by year', () => {
    const [issue] = findDataIssues({
      transactions: [],
      disposals: [],
      dataNotices: { ...NO_NOTICES, splitDataUnavailableYears: [2023, 2024] },
    })
    expect(issue.code).toBe('SPLIT_DATA_UNAVAILABLE')
    expect(issue.description).toContain('for 2023, 2024')
  })

  it('reports skipped rows per file, with no remedy when they are all exempt', () => {
    const issueFor = (exempt: boolean) => findDataIssues({
      transactions: [],
      disposals: [],
      dataNotices: {
        ...NO_NOTICES,
        importedFiles: [
          { fileId: 'a', filename: 'a.csv', skippedRows: [{ row: 3, reason: 'bad date', exempt }] },
          { fileId: 'b', filename: 'b.csv' },
        ],
      },
    })[0]

    expect(issueFor(false).code).toBe('SKIPPED_ROWS')
    expect(issueFor(false).description).toContain('"a.csv" (row 3: bad date)')
    expect(issueFor(false).description).not.toContain('b.csv')
    expect(issueFor(false).remedy).toBeDefined()
    expect(issueFor(true).description).toContain('the totals are unaffected')
    expect(issueFor(true).remedy).toBeUndefined()
  })

  it('names each affected file without adding up potentially overlapping skipped trades', () => {
    const [issue] = findDataIssues({
      transactions: [],
      disposals: [],
      dataNotices: {
        ...NO_NOTICES,
        importedFiles: [
          { fileId: 'a', filename: 'year.csv', skippedRows: [{ row: 3, reason: 'bad date' }] },
          { fileId: 'b', filename: 'all.csv', skippedRows: [{ row: 7, reason: 'bad date' }] },
          { fileId: 'c', filename: 'clean.csv', skippedRows: [] },
        ],
      },
    })
    expect(issue.count).toBeUndefined()
    expect(issue.description).toContain('Rows from 2 files')
    expect(issue.description).toContain('"year.csv" (row 3: bad date)')
    expect(issue.description).toContain('"all.csv" (row 7: bad date)')
  })

  it('notes a history with purchases but no sales', () => {
    const issues = findDataIssues({
      transactions: [tx()],
      disposals: [],
      metadata: { calculatedAt: '', totalTransactions: 1, totalBuys: 1, totalSells: 0 },
    })
    expect(codes(issues)).toEqual(['NO_DISPOSALS'])
  })

  it('lists errors first, then warnings, then notices', () => {
    const issues = findDataIssues({
      transactions: [tx({ id: 'fx', fx_error: 'No rate' }), tx({ id: 'sp', incomplete: true })],
      disposals: [],
      dataNotices: {
        overlappingRows: [tx({ id: 'dup' })],
        splitConflicts: [{
          symbol: 'ACME',
          used: { id: 'u', date: '2024-06-10', ratio: '2:1', source: 'A' },
          ignored: { id: 'i', date: '2024-06-11', ratio: '3:1', source: 'B' },
        }],
        symbolMerges: [{ isin: 'XX0000000001', symbol: 'ACME', mergedSymbols: ['ACM'] }],
      },
    })
    expect(issues.map(i => [i.code, i.severity])).toEqual([
      ['FX_RATE_MISSING', 'error'],
      ['SPLIT_RATIO_CONFLICT', 'warning'],
      ['INCOMPLETE_STOCK_PLAN', 'warning'],
      ['OVERLAPPING_ROWS_REMOVED', 'info'],
      ['SYMBOLS_MATCHED_BY_ISIN', 'info'],
    ])
  })
})
