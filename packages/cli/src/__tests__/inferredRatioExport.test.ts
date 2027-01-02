import { beforeEach, describe, expect, it, vi } from 'vitest'
import { normalize } from '../commands/normalize'
import { transactionsToGenericCSV } from '../../../../src/utils/csvExport'
import { createMemoryCacheBackends, setCacheBackends } from '../../../../src/lib/cache'
import { importCSVText } from '../../../../src/lib/import'
import { runPipeline } from '../../../../src/lib/pipeline'
import type { SplitRecord } from '../../../../src/lib/splits/splitDataSource'

/** A worked-out ratio must survive a Generic CSV without becoming a stated one. */

const schwab = (...splits: string[]) => [
  '"Date","Action","Symbol","Description","Quantity","Price","Fees & Comm","Amount"',
  '"01/04/2021","Buy","ACME","","100","$10.00","","-$1000.00"',
  ...splits,
  '"07/01/2021","Sell","ACME","","800","$2.00","","$1600.00"',
].join('\n')
const ONE_ROW = schwab('"06/01/2021","Stock Split","ACME","","700","","",""')
const TWO_ROWS = schwab('"06/01/2021","Stock Split","ACME","","600","","",""', '"06/01/2021","Stock Split","ACME","","100","","",""')

async function calculate(csv: string, fetched: SplitRecord[] = []) {
  const splitSource = { fetchSplitsForYears: async () => fetched }
  const { disposals, dataNotices, transactions } = (await runPipeline(importCSVText(csv, 'file').transactions, { splitSource }))!
  return {
    transactions,
    gains: disposals.map(d => [d.isIncomplete, d.gainOrLossGbp]),
    inferred: dataNotices!.inferredSplitRatios!.map(({ ratio, held, added }) => ({ ratio, held, added })),
    conflicts: dataNotices!.splitConflicts,
  }
}

const exporters: [string, (csv: string) => Promise<string>][] = [
  ['the web app\'s export', async csv => transactionsToGenericCSV((await calculate(csv)).transactions)],
  ['normalize', async csv => normalize([{ path: 'schwab.csv', name: 'schwab.csv', fileId: 'file', text: csv }]).csv],
]

describe.each(exporters)('a worked-out split ratio after %s', (_, toGenericCSV) => {
  beforeEach(() => {
    setCacheBackends(createMemoryCacheBackends())
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('tests are offline'))
  })

  it.each([['one row', ONE_ROW], ['two rows', TWO_ROWS]])('gives the same gains and is still reported (%s)', async (_, csv) => {
    const direct = await calculate(csv)
    const again = await calculate(await toGenericCSV(csv))
    expect(direct.inferred).toEqual([{ ratio: '8:1', held: 100, added: 700 }])
    expect(direct.gains).toEqual([[false, expect.any(Number)]])
    expect(again.inferred).toEqual(direct.inferred)
    expect(again.gains).toEqual(direct.gains)
  })

  it('gives way to split data published later', async () => {
    const published = { symbol: 'ACME', date: '2021-06-01', ratioFrom: 1, ratioTo: 10 } as SplitRecord
    const again = await calculate(await toGenericCSV(ONE_ROW), [published])
    expect(again.transactions.find(tx => tx.type === 'BUY')!.split_adjusted_quantity).toBe(1000)
    expect(again.inferred).toEqual([])
    expect(again.conflicts).toEqual([])
  })

  it('can be corrected by clearing the mark', async () => {
    const csv = (await toGenericCSV(ONE_ROW)).replace(/Stock split \([^)]*\),8:1/, ',10:1')
    const again = await calculate(csv)
    expect(again.inferred).toEqual([])
    expect(again.transactions.find(tx => tx.type === 'BUY')!.split_adjusted_quantity).toBe(1000)
  })
})
