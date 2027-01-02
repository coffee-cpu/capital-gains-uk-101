import { beforeEach, describe, expect, it } from 'vitest'
import { createMemoryCacheBackends, setCacheBackends } from '../cache'
import { importCSVText } from '../import'
import { runPipeline } from '../pipeline'
import { prepareTransactionRows } from '../transactionRows'

describe('prepareTransactionRows and corporate actions', () => {
  beforeEach(() => setCacheBackends(createMemoryCacheBackends()))

  async function rows(...lines: string[]) {
    const csv = ['"Date","Action","Symbol","Description","Quantity","Price","Fees & Comm","Amount"', ...lines].join('\n')
    return prepareTransactionRows(await runPipeline(importCSVText(csv, 's').transactions, { autoSplits: false })).rows
  }

  it('gives the name a holding has now, and the date of the option split that changed it', async () => {
    const [open, split] = await rows(
      '"06/14/2021","Buy to Open","NVDA 01/21/2022 720.00 C","","3","$120.00","","-$36000.00"',
      '"07/20/2021","Options Frwd Split","NVDA 01/21/2022 180.00 C","","9","","",""')
    expect(open).toMatchObject({ nowCalled: 'NVDA 01/21/2022 180.00 C', hasSplit: true, splitDates: '2021-07-20' })
    expect(split.nowCalled).toBeNull()
  })

  it('has no other name for an ordinary row', async () => {
    const [buy] = await rows('"06/14/2021","Buy","NVDA","","3","$120.00","","-$360.00"')
    expect(buy.nowCalled).toBeNull()
  })
})
