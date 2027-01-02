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
  const codes = findDataIssues({
    transactions: result.transactions,
    disposals: result.disposals,
    dataNotices: result.dataNotices,
    metadata: result.metadata,
  }).map(issue => issue.code)
  return { ...result, codes }
}

/** Price × contracts × 100, in GBP at the trade's own rate, as the statement has it */
const contractValueGbp = (tx: EnrichedTransaction) => tx.price_gbp! * Math.abs(tx.quantity!) * 100

describe('corporate actions', () => {
  beforeEach(() => {
    setCacheBackends(createMemoryCacheBackends())
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('tests are offline'))
  })

  it('matches a long option sold after a 4:1 split at its original cost', async () => {
    const { transactions, disposals, codes } = await calculate([
      ['06/14/2021', 'Buy to Open', 'NVDA 06/17/2022 800.00 C', '3', '$120.00', '$1.98', '-$36001.98'],
      ['07/20/2021', 'Options Frwd Split', 'NVDA 06/17/2022 200.00 C', '9'],
      ['05/16/2022', 'Sell to Close', 'NVDA 06/17/2022 200.00 C', '12', '$25.00', '$7.92', '$29992.08'],
    ])
    const [open, , close] = transactions

    expect(disposals).toHaveLength(1)
    expect(disposals[0].isIncomplete).toBe(false)
    expect(disposals[0].allowableCostsGbp).toBeCloseTo(contractValueGbp(open) + open.fee_gbp! + close.fee_gbp!, 6)
    expect(codes).toEqual([])
  })

  it('keeps the statement\'s own symbol, quantity and price on the opening trade', async () => {
    const { transactions: [open] } = await calculate([
      ['06/14/2021', 'Buy to Open', 'NVDA 06/17/2022 800.00 C', '3', '$120.00', '$1.98', '-$36001.98'],
      ['07/20/2021', 'Options Frwd Split', 'NVDA 06/17/2022 200.00 C', '9'],
    ])

    expect(open).toMatchObject({ symbol: 'NVDA 06/17/2022 800.00 C', strike_price: 800, quantity: 3, price: 120 })
    expect(open).toMatchObject({ holding_symbol: 'NVDA 06/17/2022 200.00 C', split_adjusted_quantity: 12, split_adjusted_price: 30 })
  })

  it('matches a short option bought back after a 4:1 split', async () => {
    const { transactions: [open], disposals, codes } = await calculate([
      ['07/01/2021', 'Sell to Open', 'NVDA 08/20/2021 950.00 C', '4', '$12.00', '$2.64', '$4797.36'],
      ['07/20/2021', 'Options Frwd Split', 'NVDA 08/20/2021 237.50 C', '-12'],
      ['07/21/2021', 'Buy to Close', 'NVDA 08/20/2021 237.50 C', '16', '$2.00', '$10.56', '-$3210.56'],
    ])

    expect(disposals).toHaveLength(1)
    expect(disposals[0].isIncomplete).toBe(false)
    expect(disposals[0].matchings.map(m => m.rule)).toEqual(['SHORT_SELL'])
    expect(disposals[0].proceedsGbp).toBeCloseTo(contractValueGbp(open), 6)
    expect(codes).toEqual([])
  })

  it('matches a long option that expired after a 2:1 split as a full loss', async () => {
    const { transactions: [open], disposals, codes } = await calculate([
      ['09/14/2021', 'Buy to Open', 'TQQQ 06/17/2022 130.00 C', '6', '$40.00', '$3.96', '-$24003.96'],
      ['01/13/2022', 'Options Frwd Split', 'TQQQ 06/17/2022 65.00 C', '6'],
      ['06/17/2022', 'Expired', 'TQQQ 06/17/2022 65.00 C', '-12'],
    ])

    expect(disposals).toHaveLength(1)
    expect(disposals[0].isIncomplete).toBe(false)
    expect(disposals[0].gainOrLossGbp).toBeCloseTo(-(contractValueGbp(open) + open.fee_gbp!), 6)
    expect(codes).toEqual([])
  })

  it('warns about an option split it could not place, and changes nothing', async () => {
    const { transactions: [open], dataNotices, codes } = await calculate([
      ['06/14/2021', 'Buy to Open', 'NVDA 06/17/2022 800.00 C', '1', '$120.00', '$0.66', '-$12000.66'],
      ['07/20/2021', 'Options Frwd Split', 'NVDA 06/17/2022 200.00 C', '9'],
    ])
    expect(open.holding_symbol).toBeUndefined()
    expect(dataNotices!.optionSplitsNotApplied).toMatchObject([{ id: 'schwab-2', reason: 'ratio-mismatch' }])
    expect(codes).toContain('OPTION_SPLIT_NOT_APPLIED')
  })

  it('matches a written put assigned under the ticker its company changed to', async () => {
    const { transactions: [open], disposals, codes } = await calculate([
      ['09/17/2021', 'Sell to Open', 'FUSE 10/15/2021 10.00 P', '5', '$1.50', '$3.30', '$746.70'],
      ['10/15/2021', 'Assigned', 'ML 10/15/2021 10.00 P', '5'],
      ['10/15/2021', 'Buy', 'ML', '500', '$10.00', '', '-$5000.00'],
    ])

    expect(disposals).toHaveLength(1)
    expect(disposals[0].isIncomplete).toBe(false)
    expect(disposals[0].proceedsGbp).toBeCloseTo(contractValueGbp(open), 6)
    expect(codes).toEqual(['TICKER_CHANGE_APPLIED'])
  })

  it('warns that an adjusted contract needs checking rather than matching it', async () => {
    const { transactions: [open, close], disposals, dataNotices, codes } = await calculate([
      ['05/04/2026', 'Buy to Open', 'MOD 01/15/2027 260.00 C', '2', '$30.00', '$1.32', '-$6001.32'],
      ['10/05/2026', 'Sell to Close', 'MOD1 01/15/2027 260.00 C', '2', '$45.00', '$1.32', '$8998.68'],
    ])
    expect(close).toMatchObject({ underlying_symbol: 'MOD1', strike_price: 260, contract_size: 100 })
    expect(disposals.map(d => d.isIncomplete)).toEqual([true])
    expect(dataNotices!.adjustedContracts).toMatchObject([{ transactionIds: [open.id, close.id] }])
    expect(codes).toEqual(['INCOMPLETE_DISPOSAL', 'ADJUSTED_OPTION_CONTRACT'])
  })

  it('works out a stock split\'s ratio from the shares it added', async () => {
    const { transactions, disposals, codes } = await calculate([
      ['05/04/2026', 'Buy', 'SNDK', '50', '$400.00', '', '-$20000.00'],
      ['05/05/2026', 'Buy to Open', 'SNDK 01/15/2027 900.00 C', '2', '$80.00', '$1.32', '-$16001.32'],
      ['11/20/2026', 'Stock Split', 'SNDK', '350', '$94.395'],
      ['11/20/2026', 'Options Frwd Split', 'SNDK 01/15/2027 112.50 C', '14'],
      ['12/01/2026', 'Sell to Close', 'SNDK 01/15/2027 112.50 C', '16', '$15.00', '$10.56', '$23989.44'],
      ['12/02/2026', 'Sell', 'SNDK', '400', '$100.00', '', '$40000.00'],
    ])

    expect(transactions.find(tx => tx.type === 'STOCK_SPLIT')!.ratio).toBe('8:1')
    expect(transactions[0].split_adjusted_quantity).toBe(400)
    expect(disposals).toHaveLength(2)
    expect(disposals.every(d => !d.isIncomplete)).toBe(true)
    expect(codes).toEqual(['SPLIT_RATIO_INFERRED'])
  })
})
