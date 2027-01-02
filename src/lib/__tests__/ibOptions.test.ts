import { describe, expect, it } from 'vitest'
import { buildPoolBreakdownData } from '../chartData'
import { importCSVText } from '../import'
import { findDataIssues } from '../issues'
import { runPipeline } from '../pipeline'
import type { GenericTransaction } from '../../types/transaction'

const buy = '2024-05-05,U123,Call,Buy,GLD   241220C00580000,1,1,-100,0,-100'
const second = '2024-06-05,U123,Call,Buy,GLD   241220C00580000,1,2,-200,0,-200'
const sale = '2024-07-05,U123,Call,Sell,GLD   241220C00580000,-1,3,300,0,300'
const short = sale.replace('2024-07-05', '2024-04-10')

function statement(file: string, ...rows: string[]) {
  const text = [
    'Statement,Header,Field Name,Field Value',
    'Statement,Data,Title,Transaction History',
    'Summary,Header,Field Name,Field Value',
    'Summary,Data,Base Currency,GBP',
    'Transaction History,Header,Date,Account,Description,Transaction Type,Symbol,Quantity,Price,Gross Amount ,Commission,Net Amount',
    ...rows.map(row => 'Transaction History,Data,' + row),
  ].join('\n')
  return importCSVText(text, file).transactions
}

async function calculate(rows: GenericTransaction[], referenceDate = '2025-01-01') {
  const result = await runPipeline(rows, { autoSplits: false, referenceDate })
  return result!
}

describe('Interactive Brokers option history', () => {
  it('replays one position across OCC padding differences and overlapping files', async () => {
    const open = buy.replace('241220', '250620')
    const close = sale.replace('241220', '250620').replace('GLD   ', 'GLD ')
    const result = await calculate([
      ...statement('first', open),
      ...statement('next', open.replace('GLD   ', 'GLD'), close),
    ], '2025-07-01')
    expect(result.dataNotices?.overlappingRows).toHaveLength(1)
    expect(result.disposals).toMatchObject([{
      disposal: { type: 'OPTIONS_SELL_TO_CLOSE', symbol: 'GLD 250620C00580000' }, gainOrLossGbp: 200,
    }])
    expect(result.transactions.map(tx => tx.type)).not.toContain('OPTIONS_EXPIRED')
  })

  it('keeps different contract sizes and a share with the same display symbol separate', async () => {
    const [open, close] = statement('a', buy, sale)
    const mini = { ...open, id: 'mini', contract_size: 10, price: 2, total: 20 }
    const share = { ...open, id: 'share', option_type: null, underlying_symbol: null, strike_price: null, expiration_date: null }
    const result = await calculate([open, mini, share, close], '2024-08-01')
    expect(result.disposals).toMatchObject([{ gainOrLossGbp: 200, isIncomplete: false }])
    expect(result.section104Pools.size).toBe(3)
    const chart = buildPoolBreakdownData(result.section104Pools)
    expect(chart.data.at(-1)?.costs).toEqual({
      [open.symbol]: 100,
      [`${open.symbol} (option ×10)`]: 20,
      [`${open.symbol} (option per contract)`]: 0,
    })
  })

  it('uses the stated side for sales with signed or unsigned quantities', async () => {
    for (const close of [sale, sale.replace(',-1,3,', ',1,3,')]) {
      const result = await calculate(statement('a', buy, close))
      expect(result.disposals).toMatchObject([{
        disposal: { type: 'OPTIONS_SELL_TO_CLOSE', date: '2024-07-05' }, gainOrLossGbp: 200,
      }])
      expect(findDataIssues(result)).toEqual([])
    }
  })

  it('reads an adjusted contract, whose ticker ends in a digit, as an option', () => {
    const [tx] = statement('adjusted', '2026-10-05,U123,Call,Sell,MOD1  270319C00200000,-1,3,300,0,300')
    expect(tx).toMatchObject({ underlying_symbol: 'MOD1', strike_price: 200, option_type: 'CALL' })
  })

  it.each([
    ['MOD   ', 'MOD1  '],
    ['GOOGL ', 'GOOGL1'], // six characters, so nothing separates it from the expiry
  ])('closes a %s option sold as the adjusted contract it became, instead of opening a short', async (root, adjusted) => {
    const result = await calculate(statement('adjusted',
      `2024-05-05,U123,Call,Buy,${root}241220C00200000,1,1,-100,0,-100`,
      `2024-10-05,U123,Call,Sell,${adjusted}241220C00200000,-1,3,300,0,300`))
    expect(result.disposals).toMatchObject([{
      disposal: { type: 'OPTIONS_SELL_TO_CLOSE' }, gainOrLossGbp: 200, isIncomplete: false,
    }])
    expect(result.transactions.map(tx => tx.type)).not.toContain('OPTIONS_EXPIRED')
  })

  it('closes a written option bought back under the ticker its company changed to', async () => {
    const result = await calculate(statement('rename',
      '2021-09-08,U123,Put,Sell,FUSE  211119P00012500,-1,3,300,0,300',
      '2021-10-05,U123,Put,Buy,ML    211119P00012500,1,1,-100,0,-100'))
    expect(result.disposals).toMatchObject([{
      disposal: { type: 'OPTIONS_SELL_TO_OPEN' }, gainOrLossGbp: 200, isIncomplete: false,
    }])
    expect(result.transactions.map(tx => tx.type)).not.toContain('OPTIONS_EXPIRED')
  })

  it('expires an option under the ticker its company changed to, at its original cost', async () => {
    const result = await calculate(statement('rename', '2022-05-02,U123,Call,Buy,FB    220715C00200000,1,1,-100,0,-100'))
    expect(result.disposals).toMatchObject([{
      disposal: { type: 'OPTIONS_EXPIRED', date: '2022-07-15' }, gainOrLossGbp: -100, isIncomplete: false,
    }])
  })

  it('does not report a ticker merger just because earlier trades used different padding', async () => {
    const result = await calculate(statement('rename',
      '2022-05-02,U123,Call,Buy,FB    220715C00200000,1,1,-100,0,-100',
      '2022-05-05,U123,Call,Sell,FB 220715C00200000,-1,3,300,0,300'))
    expect(result.dataNotices?.tickerChanges).toEqual([])
    expect(result.disposals).toMatchObject([{ gainOrLossGbp: 200 }])
  })

  it('keeps the old ticker on an option that expired before the change, with nothing to report', async () => {
    const result = await calculate(statement('rename', '2022-01-04,U123,Call,Buy,FB    220318C00200000,1,1,-100,0,-100'))
    expect(result.disposals).toMatchObject([{
      disposal: { type: 'OPTIONS_EXPIRED', symbol: 'FB    220318C00200000' }, gainOrLossGbp: -100, isIncomplete: false,
    }])
    expect(result.dataNotices?.tickerChanges).toEqual([])
  })

  it('expires the combined holding once regardless of file boundaries and import order', async () => {
    const a = statement('a', buy)
    const b = statement('b', second)
    expect(a.map(tx => tx.type)).toEqual(['BUY'])
    for (const rows of [statement('both', buy, second), [...a, ...b], [...b, ...a]]) {
      const result = await calculate(rows)
      expect(result.disposals).toMatchObject([{
        disposal: { type: 'OPTIONS_EXPIRED', quantity: -2 }, gainOrLossGbp: -300, isIncomplete: false,
      }])
      expect(result.dataNotices?.overlappingRows).toHaveLength(0)
    }
  })

  it('matches a short covered after 56 days across statements', async () => {
    const result = await calculate([...statement('b', second), ...statement('a', short)])
    expect(result.disposals).toMatchObject([{
      disposal: { type: 'OPTIONS_SELL_TO_OPEN', is_short_sell: true },
      gainOrLossGbp: 100, isIncomplete: false, matchings: [{ rule: 'SHORT_SELL' }],
    }])
    expect(result.transactions.some(tx => tx.type === 'OPTIONS_EXPIRED')).toBe(false)
  })

  it('expires only the remaining contracts after a partial close and overlapping imports', async () => {
    const result = await calculate([...statement('a', buy, second), ...statement('b', second, sale)])
    expect(result.dataNotices?.overlappingRows).toHaveLength(1)
    expect(result.transactions.filter(tx => tx.type === 'OPTIONS_EXPIRED')).toMatchObject([{ quantity: -1 }])
    expect(result.taxYearSummaries[0].netGainOrLossGbp).toBeCloseTo(0)
  })

  it('replaces stale per-file guesses on every run without modifying the stored rows', async () => {
    const [old] = statement('old', buy)
    const rows: GenericTransaction[] = [
      { ...old, type: 'OPTIONS_BUY_TO_OPEN' },
      { ...old, id: 'old-exp-2', type: 'OPTIONS_EXPIRED', date: '2024-12-20', quantity: -1, price: 0, total: 0 },
    ]
    expect((await calculate(rows, '2024-12-19')).disposals).toHaveLength(0)
    expect((await calculate(rows)).disposals[0].gainOrLossGbp).toBe(-100)
    const closed = await calculate([...rows, ...statement('all', buy, sale)])
    expect(closed.disposals).toMatchObject([{ gainOrLossGbp: 200 }])
    expect(closed.dataNotices?.overlappingRows).toHaveLength(1)
    expect(rows.map(tx => tx.type)).toEqual(['OPTIONS_BUY_TO_OPEN', 'OPTIONS_EXPIRED'])
  })

  it.each(['', '-', '0', '1O', '1.5'])('suppresses expiry for an unreadable assignment count "%s"', async count => {
    const assignment = second.replace(',Buy,', ',Assignment,').replace(',1,2,-200', `,${count},2,-58000`)
    const result = await calculate(statement('a', short, assignment.replace('GLD   ', 'GLD ')))
    expect(result.transactions.map(tx => tx.type)).toEqual(['OPTIONS_SELL_TO_OPEN', 'OPTIONS_ASSIGNED'])
    expect(result.disposals).toMatchObject([{ isIncomplete: true, gainOrLossGbp: 0 }])
    expect(findDataIssues(result)).toContainEqual(expect.objectContaining({
      code: 'IB_OPTION_HISTORY', transactionIds: ['a-2'],
    }))
  })

  it('notes the expiry assumption once for the reported sales and keeps the premium unchanged', async () => {
    const result = await calculate(statement('a', short))
    expect(result.disposals).toMatchObject([{ isIncomplete: false, gainOrLossGbp: 300 }])
    expect(findDataIssues(result)).toMatchObject([{
      code: 'IB_INFERRED_SHORT_EXPIRY', severity: 'info', transactionIds: ['a-1'],
    }])
    expect(findDataIssues({ ...result, disposals: [] })).toEqual([])
  })

  it('keeps incomplete assignments separate from inferred expiries', async () => {
    const assignment = second.replace(',Buy,', ',Assignment,').replace(',1,2,-200', ',,2,-58000')
    const other = short.replace('GLD', 'ABC')
    const result = await calculate(statement('a', short, other, assignment))
    expect(findDataIssues(result)).toContainEqual(expect.objectContaining({
      code: 'IB_OPTION_HISTORY', severity: 'warning', transactionIds: ['a-3'],
    }))
    expect(findDataIssues(result)).toContainEqual(expect.objectContaining({
      code: 'IB_INFERRED_SHORT_EXPIRY', severity: 'info', transactionIds: ['a-2'],
    }))
  })

  it('does not show the note for a closing sale, a buyback or a long expiry', async () => {
    for (const rows of [[buy, sale], [short, second], [buy]]) {
      const result = await calculate(statement('a', ...rows))
      expect(findDataIssues(result).map(issue => issue.code)).not.toContain('IB_INFERRED_SHORT_EXPIRY')
    }
  })

  it('does not infer a second closure for an assigned short position', async () => {
    const assignment = second.replace(',Buy,', ',Assignment,')
    const result = await calculate([...statement('a', short), ...statement('b', assignment)])
    expect(result.transactions.map(tx => tx.type)).toEqual(['OPTIONS_SELL_TO_OPEN', 'OPTIONS_ASSIGNED'])
    const missing = await calculate(statement('only', assignment))
    expect(missing.transactions.map(tx => tx.type)).toEqual(['OPTIONS_ASSIGNED'])
  })

  it('keeps a same-day long purchase available when a larger sale also opens a short', async () => {
    const reversal = short.replace('2024-04-10', '2024-05-05').replace('-1,3,300,0,300', '-2,3,600,0,600')
    for (const rows of [statement('a', reversal, buy, second), statement('b', buy, reversal, second)]) {
      const result = await calculate(rows)
      expect(result.disposals.find(d => d.disposal.type === 'OPTIONS_SELL_TO_CLOSE')).toMatchObject({
        isIncomplete: false, gainOrLossGbp: 200, matchings: [{ rule: 'SAME_DAY' }],
      })
      expect(result.disposals.find(d => d.disposal.type === 'OPTIONS_SELL_TO_OPEN')).toMatchObject({
        isIncomplete: false, gainOrLossGbp: 100, matchings: [{ rule: 'SHORT_SELL' }],
      })
    }
  })

  it('leaves only the open short incomplete before a cover has been imported', async () => {
    const reversal = short.replace('2024-04-10', '2024-05-05').replace('-1,3,300,0,300', '-2,3,600,0,600')
    const result = await calculate(statement('a', buy, reversal), '2024-06-01')
    expect(result.disposals.find(d => d.disposal.type === 'OPTIONS_SELL_TO_CLOSE')).toMatchObject({
      isIncomplete: false, gainOrLossGbp: 200,
    })
    expect(result.disposals.find(d => d.disposal.type === 'OPTIONS_SELL_TO_OPEN')).toMatchObject({
      isIncomplete: true, unmatchedQuantity: 1,
    })
  })

  it('allocates proceeds and fees once when a sale closes a long and opens a short', async () => {
    const reversal = sale.replace('-1,3,300,0,300', '-2,3,600,-2,598')
    const result = await calculate(statement('both', buy, reversal))
    expect(result.transactions.filter(tx => tx.date === '2024-07-05')).toMatchObject([
      { type: 'OPTIONS_SELL_TO_CLOSE', fee: 1, total: 300, quantity: 1 },
      { type: 'OPTIONS_SELL_TO_OPEN', fee: 1, total: 300, quantity: 1 },
    ])
    expect(result.taxYearSummaries[0].netGainOrLossGbp).toBeCloseTo(498)
    expect(new Set(result.transactions.map(tx => tx.id)).size).toBe(result.transactions.length)
  })
})
