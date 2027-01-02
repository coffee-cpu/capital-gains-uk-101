import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryCacheBackends, setCacheBackends } from '../cache'
import { importCSVText } from '../import'
import { findDataIssues } from '../issues'
import { runPipeline } from '../pipeline'
import type { EnrichedTransaction } from '../../types/transaction'

/**
 * Corporate actions from a Schwab export through to the matched disposal.
 * The trades are made up; the splits and the rename are real events.
 */

const HEADER = '"Date","Action","Symbol","Description","Quantity","Price","Fees & Comm","Amount"'

type Row = [date: string, action: string, symbol: string, quantity: string, price?: string, fee?: string, amount?: string]

async function calculate(rows: Row[]) {
  const csv = [HEADER, ...rows.map(([date, action, symbol, quantity, price = '', fee = '', amount = '']) =>
    [date, action, symbol, '', quantity, price, fee, amount].map(cell => `"${cell}"`).join(','))].join('\n')
  const { transactions } = importCSVText(csv, 'schwab')
  expect(transactions).toHaveLength(rows.length)
  const result = (await runPipeline(transactions, { autoSplits: false }))!
  const issues = findDataIssues({
    transactions: result.transactions,
    disposals: result.disposals,
    dataNotices: result.dataNotices,
    metadata: result.metadata,
  })
  return { ...result, issues, codes: issues.map(issue => issue.code) }
}

/** Price × contracts × 100, in GBP at the trade's own rate, as the statement has it */
const contractValueGbp = (tx: EnrichedTransaction) => tx.price_gbp! * Math.abs(tx.quantity!) * 100

describe('corporate actions', () => {
  beforeEach(() => {
    setCacheBackends(createMemoryCacheBackends())
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('tests are offline'))
  })

  it('matches equivalent Schwab strikes without changing the reported symbols or rounding nearby strikes', async () => {
    const { transactions, disposals } = await calculate([
      ['05/11/2024', 'Buy to Open', 'ABC 06/20/2025 100.50 C', '1', '$10.00', '', '-$1000'],
      ['05/12/2024', 'Buy to Open', 'ABC 06/20/2025 100.501 C', '1', '$1.00', '', '-$100'],
      ['07/20/2024', 'Sell to Close', 'ABC  06/20/2025 100.5 C', '1', '$12.00', '', '$1200'],
    ])
    expect(disposals).toMatchObject([{
      disposal: { symbol: 'ABC  06/20/2025 100.5 C' }, isIncomplete: false,
      allowableCostsGbp: expect.closeTo(contractValueGbp(transactions[0]), 6),
    }])
  })

  it('matches a long option sold after a 4:1 split at its original cost', async () => {
    const { transactions, disposals, codes } = await calculate([
      ['06/14/2021', 'Buy to Open', 'NVDA 01/21/2022 720.00 C', '3', '$120.00', '$1.98', '-$36001.98'],
      ['07/20/2021', 'Options Frwd Split', 'NVDA 01/21/2022 180.00 C', '9'],
      ['12/06/2021', 'Sell to Close', 'NVDA 01/21/2022 180.00 C', '12', '$25.00', '$7.92', '$29992.08'],
    ])
    const [open, , close] = transactions

    expect(disposals).toHaveLength(1)
    expect(disposals[0].isIncomplete).toBe(false)
    expect(disposals[0].allowableCostsGbp).toBeCloseTo(contractValueGbp(open) + open.fee_gbp! + close.fee_gbp!, 6)
    expect(codes).toEqual([])
  })

  it('keeps a strike traded before a split apart from the same strike created by it', async () => {
    const { transactions, disposals, codes } = await calculate([
      ['06/14/2021', 'Buy to Open', 'NVDA 01/21/2022 720.00 C', '3', '$120.00', '$1.98', '-$36001.98'],
      ['06/16/2021', 'Buy to Open', 'NVDA 01/21/2022 180.00 C', '2', '$550.00', '$1.32', '-$110001.32'],
      ['07/02/2021', 'Sell to Close', 'NVDA 01/21/2022 180.00 C', '2', '$560.00', '$1.32', '$111998.68'],
      ['07/20/2021', 'Options Frwd Split', 'NVDA 01/21/2022 180.00 C', '9'],
      ['12/06/2021', 'Sell to Close', 'NVDA 01/21/2022 180.00 C', '12', '$25.00', '$7.92', '$29992.08'],
    ])
    const [carried, closed] = transactions.filter(tx => tx.type === 'OPTIONS_BUY_TO_OPEN')

    expect(disposals.map(d => d.isIncomplete)).toEqual([false, false])
    expect(disposals.map(d => d.allowableCostsGbp - d.disposal.fee_gbp!)).toEqual([
      expect.closeTo(contractValueGbp(closed) + closed.fee_gbp!, 6),
      expect.closeTo(contractValueGbp(carried) + carried.fee_gbp!, 6),
    ])
    expect(codes).toEqual([])
  })

  it('keeps the statement\'s own symbol, quantity and price on the opening trade', async () => {
    const { transactions: [open] } = await calculate([
      ['06/14/2021', 'Buy to Open', 'NVDA 01/21/2022 720.00 C', '3', '$120.00', '$1.98', '-$36001.98'],
      ['07/20/2021', 'Options Frwd Split', 'NVDA 01/21/2022 180.00 C', '9'],
    ])

    expect(open).toMatchObject({ symbol: 'NVDA 01/21/2022 720.00 C', strike_price: 720, quantity: 3, price: 120 })
    expect(open).toMatchObject({ holding_symbol: 'NVDA 01/21/2022 180.00 C', split_adjusted_quantity: 12, split_adjusted_price: 30 })
  })

  it('matches a short option bought back after a 4:1 split', async () => {
    const { transactions: [open], disposals, codes } = await calculate([
      ['07/01/2021', 'Sell to Open', 'NVDA 09/17/2021 600.00 C', '4', '$12.00', '$2.64', '$4797.36'],
      ['07/20/2021', 'Options Frwd Split', 'NVDA 09/17/2021 150.00 C', '-12'],
      ['08/03/2021', 'Buy to Close', 'NVDA 09/17/2021 150.00 C', '16', '$2.00', '$10.56', '-$3210.56'],
    ])

    expect(disposals).toHaveLength(1)
    expect(disposals[0].isIncomplete).toBe(false)
    expect(disposals[0].matchings.map(m => m.rule)).toEqual(['SHORT_SELL'])
    expect(disposals[0].proceedsGbp).toBeCloseTo(contractValueGbp(open), 6)
    expect(codes).toEqual([])
  })

  it('matches a long option that expired after a 2:1 split as a full loss', async () => {
    const { transactions: [open], disposals, codes } = await calculate([
      ['09/14/2021', 'Buy to Open', 'TQQQ 01/20/2023 120.00 C', '6', '$40.00', '$3.96', '-$24003.96'],
      ['01/13/2022', 'Options Frwd Split', 'TQQQ 01/20/2023 60.00 C', '6'],
      ['01/20/2023', 'Expired', 'TQQQ 01/20/2023 60.00 C', '-12'],
    ])

    expect(disposals).toHaveLength(1)
    expect(disposals[0].isIncomplete).toBe(false)
    expect(disposals[0].gainOrLossGbp).toBeCloseTo(-(contractValueGbp(open) + open.fee_gbp!), 6)
    expect(codes).toEqual([])
  })

  it('warns about an option split it could not place, and changes nothing', async () => {
    const { transactions: [open], dataNotices, codes } = await calculate([
      ['06/14/2021', 'Buy to Open', 'NVDA 01/21/2022 720.00 C', '1', '$120.00', '$0.66', '-$12000.66'],
      ['07/20/2021', 'Options Frwd Split', 'NVDA 01/21/2022 180.00 C', '9'],
    ])
    expect(open.holding_symbol).toBeUndefined()
    expect(dataNotices!.optionSplitsNotApplied).toMatchObject([{ id: 'schwab-2', reason: 'ratio-mismatch' }])
    expect(codes).toContain('OPTION_SPLIT_NOT_APPLIED')
  })

  it('matches a written put assigned under the ticker its company changed to', async () => {
    const { transactions: [open], disposals, codes } = await calculate([
      ['09/08/2021', 'Sell to Open', 'FUSE 11/19/2021 12.50 P', '5', '$1.50', '$3.30', '$746.70'],
      ['11/19/2021', 'Assigned', 'ML 11/19/2021 12.50 P', '5'],
      ['11/19/2021', 'Buy', 'ML', '500', '$12.50', '', '-$6250.00'],
    ])

    expect(disposals).toHaveLength(1)
    expect(disposals[0].isIncomplete).toBe(false)
    expect(disposals[0].proceedsGbp).toBeCloseTo(contractValueGbp(open), 6)
    expect(codes).toEqual(['TICKER_CHANGE_APPLIED'])
  })

  it('matches an adjusted contract at the original contract\'s cost, and warns that it did', async () => {
    const { transactions: [open, close], disposals, issues } = await calculate([
      ['06/10/2026', 'Buy to Open', 'MOD 03/19/2027 200.00 C', '2', '$30.00', '$1.32', '-$6001.32'],
      ['10/05/2026', 'Sell to Close', 'MOD1 03/19/2027 200.00 C', '2', '$45.00', '$1.32', '$8998.68'],
    ])
    expect(close).toMatchObject({ underlying_symbol: 'MOD1', strike_price: 200, contract_size: 100 })
    expect(disposals.map(d => d.isIncomplete)).toEqual([false])
    expect(disposals[0].allowableCostsGbp).toBeCloseTo(contractValueGbp(open) + open.fee_gbp! + close.fee_gbp!, 6)
    expect(issues.map(({ code, severity }) => [code, severity])).toEqual([['ADJUSTED_OPTION_CONTRACT', 'warning']])
    expect(issues[0].description).toContain('bought after the change')
  })

  it('works out a stock split\'s ratio from the shares it added', async () => {
    const { transactions, disposals, codes } = await calculate([
      ['06/08/2026', 'Buy', 'SNDK', '50', '$400.00', '', '-$20000.00'],
      ['06/09/2026', 'Buy to Open', 'SNDK 03/19/2027 800.00 C', '2', '$80.00', '$1.32', '-$16001.32'],
      ['11/20/2026', 'Stock Split', 'SNDK', '350', '$94.395'],
      ['11/20/2026', 'Options Frwd Split', 'SNDK 03/19/2027 100.00 C', '14'],
      ['12/01/2026', 'Sell to Close', 'SNDK 03/19/2027 100.00 C', '16', '$15.00', '$10.56', '$23989.44'],
      ['12/02/2026', 'Sell', 'SNDK', '400', '$100.00', '', '$40000.00'],
    ])

    expect(transactions.find(tx => tx.type === 'STOCK_SPLIT')!.ratio).toBe('8:1')
    expect(transactions[0].split_adjusted_quantity).toBe(400)
    expect(disposals).toHaveLength(2)
    expect(disposals.every(d => !d.isIncomplete)).toBe(true)
    expect(codes).toEqual(['SPLIT_RATIO_INFERRED'])
  })
})
