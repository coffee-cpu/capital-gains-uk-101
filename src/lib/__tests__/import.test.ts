import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createFileId, describeSkippedRows, importCSVText } from '../import'
import { getEnabledBrokerDefinitions } from '../../config/brokers'
import { BrokerType } from '../../types/broker'
import type { EnrichedTransaction } from '../../types/transaction'
import { calculateCGT } from '../cgt/engine'
import { getTaxYear } from '../../utils/taxYear'
import { findOverlappingImports } from '../../utils/deduplication'
import { transactionsToGenericCSV } from '../../utils/csvExport'

const PUBLIC_DIR = join(__dirname, '../../../public')

function readExample(exampleFile: string): string {
  return readFileSync(join(PUBLIC_DIR, exampleFile), 'utf-8')
}

describe('createFileId', () => {
  it('uses the SHA-256 of the input bytes', async () => {
    const bytes = new TextEncoder().encode('abc')
    expect(await createFileId(bytes.buffer)).toBe('sha256_ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })
})

describe('importCSVText', () => {
  describe('broker example files', () => {
    const definitions = getEnabledBrokerDefinitions().filter(def => def.exampleFile)

    it.each(definitions.map(def => [def.displayName, def] as const))(
      'detects and parses the %s example',
      (_name, definition) => {
        const result = importCSVText(readExample(definition.exampleFile!), 'example')

        expect(result.broker).toBe(definition.type)
        expect(result.confidence).toBeGreaterThanOrEqual(0.8)
        expect(result.transactions.length).toBeGreaterThan(0)
        expect(result.transactions.every(tx => tx.id.startsWith('example-'))).toBe(true)
      }
    )
  })

  it.each([
    ['freetrade-example.csv', 'ORD123456789'],
    ['trading212-example.csv', 'T212-BUY-001'],
    ['coinbase-example.csv', 'abc123def456789a'],
    ['coinbasepro-example.csv', 'XRP-GBP:191723'],
  ])('retains the broker reference separately from the file ID for %s', (file, id) => {
    const { transactions } = importCSVText(readExample('/examples/' + file), 'example')
    expect(transactions).toContainEqual(expect.objectContaining({ broker_transaction_id: id }))
  })

  it('keeps distinct Freetrade orders and removes a repeated order across original and converted files', () => {
    const order = (file: string, reference: string) => importCSVText([
      'Title,Type,Timestamp,Account Currency,Total Amount,Buy / Sell,Ticker,ISIN,Order Type,Price per Share in Account Currency,Quantity,Order ID',
      `Example,ORDER,2024-05-01,GBP,100,BUY,ABC,,MARKET,10,10,${reference}`,
    ].join('\n'), file).transactions[0]
    const a = order('a', ' 001 ')
    const b = order('b', '002')
    const copy = order('c', '001')
    const [converted] = importCSVText(transactionsToGenericCSV([a]), 'converted').transactions
    expect(converted.broker_transaction_id).toBe('freetrade:001')
    for (const rows of [[a, b, copy, converted], [converted, copy, b, a]]) {
      const { kept, removed } = findOverlappingImports(rows)
      expect(kept).toHaveLength(2)
      expect(kept).toContain(b)
      expect(removed).toHaveLength(2)
    }
    for (const missing of ['', ' ', '-']) {
      const legacy = order('old', missing)
      expect(legacy.broker_transaction_id).toBeUndefined()
      expect(findOverlappingImports([legacy, a]).kept).toEqual([a])
    }
  })

  it('keeps both legs of Coinbase Pro trades through Generic CSV without inventing GBP prices', () => {
    const { transactions } = importCSVText(readExample('/examples/coinbasepro-example.csv'), 'cb')
    const imported = importCSVText(transactionsToGenericCSV(transactions), 'generic')
    expect(imported.skippedRows).toEqual([])
    expect(imported.transactions).toHaveLength(transactions.length)
    expect(imported.transactions.find(tx => tx.type === 'SELL' && tx.symbol === 'ETH'))
      .toMatchObject({ price: 1, currency: 'ETH', asset_class: 'crypto' })
  })

  it('preserves a Schwab trade with an explicit zero price through Generic CSV', () => {
    const csv = [
      'Date,Action,Symbol,Description,Quantity,Price,Fees & Comm,Amount',
      '01/15/2024,Buy,AAPL,APPLE INC,10,$0.00,$0.00,$0.00',
    ].join('\n')
    const { transactions } = importCSVText(csv, 'schwab')
    const imported = importCSVText(transactionsToGenericCSV(transactions), 'generic')
    expect(imported.transactions[0]).toMatchObject({ price: 0, quantity: 10 })
  })

  it('checks Trading 212 fills and fee columns before converting pence', () => {
    const csv = [
      'Action,Time,ISIN,Ticker,No. of shares,Price / share,Currency (Price / share),Currency conversion fee',
      'Market buy,2024-05-01,,ABC,10,250,GBX,',
      'Market sell,2024-06-01,,ABC,10,300,GBX,1O',
      'Market sell,2024-06-02,,ABC,0,300,GBX,',
      'Market sell,2024-06-03,,ABC,10,,GBX,',
    ].join('\n')
    const { transactions, skippedRows } = importCSVText(csv, 'trading212')
    expect(transactions).toMatchObject([{ quantity: 10, price: 2.5, total: 25, currency: 'GBP' }])
    expect(skippedRows).toEqual([
      { row: 3, reason: 'invalid Currency conversion fee' },
      { row: 4, reason: 'SELL requires a positive quantity' },
      { row: 5, reason: 'SELL requires a non-negative price' },
    ])
  })

  it('checks Freetrade order direction and costs while retaining free shares', () => {
    const csv = [
      'Title,Type,Timestamp,Buy / Sell,Ticker,ISIN,Order Type,Quantity,Price per Share in Account Currency,Stamp Duty,FX Fee Amount',
      'Acme,FREESHARE_ORDER,2024-01-01,,ABC,,,1,,,',
      'Acme,ORDER,2024-01-02,,ABC,,,3,2,,',
      'Acme,ORDER,2024-01-03,BUY,ABC,,,3,2,1O,',
      'Acme,ORDER,2024-01-04,SELL,ABC,,,3,2,,invalid',
    ].join('\n')
    const { transactions, skippedRows } = importCSVText(csv, 'freetrade')
    expect(transactions).toMatchObject([{ type: 'BUY', quantity: 1, price: 0, total: 0 }])
    expect(skippedRows).toEqual([
      { row: 3, reason: 'ORDER requires BUY or SELL' },
      { row: 4, reason: 'invalid Stamp Duty' },
      { row: 5, reason: 'invalid FX Fee Amount' },
    ])
  })

  it('accepts formatted Revolut amounts and reports partial numbers and missing tickers', () => {
    const csv = [
      'Date,Ticker,Type,Quantity,Price per share,Total Amount,Currency,FX Rate',
      '2024-05-01,ABC,BUY - MARKET,10,USD 125.00,"(USD 1,250.00)",USD,1.25',
      '2024-05-02,ABC,SELL - MARKET,1O,$125.00,1250,USD,1.25',
      '2024-05-03,ABC,SELL - MARKET,10,$125.00,"1,25",USD,1.25',
      '2024-05-04,,SELL - MARKET,10,$125.00,1250,USD,1.25',
    ].join('\n')
    const { transactions, skippedRows } = importCSVText(csv, 'revolut')
    expect(transactions).toMatchObject([{ quantity: 10, price: 125, total: -1250 }])
    expect(skippedRows).toEqual([
      { row: 3, reason: 'SELL requires a positive quantity' },
      { row: 4, reason: 'invalid SELL total' },
      { row: 5, reason: 'SELL requires a symbol' },
    ])
  })

  it('strips a UTF-8 byte order mark before detection', () => {
    const text = readExample('/examples/schwab-transactions-example.csv')

    const withBom = importCSVText('﻿' + text, 'bom')
    const withoutBom = importCSVText(text, 'bom')

    expect(withBom.broker).toBe(BrokerType.SCHWAB)
    expect(withBom.transactions).toEqual(withoutBom.transactions)
  })

  it('normalizes renamed symbols', () => {
    const csv = [
      'date,type,symbol,currency,quantity,price,total,fee',
      '2021-01-04,BUY,FB,USD,10,270,2700,0',
    ].join('\n')

    const result = importCSVText(csv, 'generic')

    expect(result.broker).toBe(BrokerType.GENERIC)
    expect(result.transactions[0].symbol).toBe('META')
  })

  it('preserves gross dividends, withheld tax and signed IB refunds through Generic CSV', async () => {
    const { runPipeline } = await import('../pipeline')
    const base = {
      source: 'Interactive Brokers', symbol: 'ABC', name: null, date: '2024-06-01',
      quantity: null, price: null, currency: 'GBP', fee: null, notes: null,
    }
    const csv = transactionsToGenericCSV([
      { ...base, id: 'f-1', type: 'DIVIDEND', total: 12.1, grossDividend: 13.6, withholdingTax: 1.5 },
      { ...base, id: 'f-2', type: 'TAX_ON_DIVIDEND', total: 0.5 },
    ])
    const imported = importCSVText(csv, 'out')
    expect(imported.skippedRows).toEqual([])
    const result = await runPipeline(imported.transactions, { autoSplits: false })
    expect(result!.taxYearSummaries[0]).toMatchObject({ grossDividendsGbp: 13.6, totalWithholdingTaxGbp: 1 })
  })

  it('reports malformed Generic CSV income amounts', () => {
    const csv = [
      'date,type,symbol,currency,total,gross_dividend,withholding_tax',
      '2024-06-01,DIVIDEND,ABC,GBP,12,13,1',
      '2024-06-02,DIVIDEND,ABC,GBP,12,13x,1',
      '2024-06-03,DIVIDEND,ABC,GBP,12,13,1x',
      '2024-06-04,DIVIDEND,ABC,GBP,12,,1',
      '2024-06-05,DIVIDEND,ABC,GBP,12,,0',
      '2024-06-06,INTEREST,ABC,GBP,12,,1',
    ].join('\n')
    expect(importCSVText(csv, 'out').skippedRows.map(row => row.reason)).toEqual([
      'invalid gross_dividend', 'invalid withholding_tax',
      'DIVIDEND requires gross_dividend when withholding_tax is non-zero',
    ])
  })

  it('reports Generic CSV rows that could not be read', () => {
    const csv = [
      'date,type,symbol,currency,quantity,price,total,fee',
      '2024-01-02,BUY,VOD,GBP,100,1,100,0',
      '2024-06-03,SEL,VOD,GBP,100,2,200,0',
      ',SELL,VOD,GBP,50,2,100,0',
    ].join('\n')

    const result = importCSVText(csv, 'typo')

    expect(result.transactions).toHaveLength(1)
    expect(result.skippedRows).toEqual([
      { row: 3, reason: 'unrecognised type "SEL"' },
      { row: 4, reason: 'missing date' },
    ])
  })

  it('ignores blank spreadsheet rows such as ",,,,"', () => {
    const csv = [
      'date,type,symbol,currency,quantity,price,total,fee',
      '2024-01-02,BUY,VOD,GBP,100,1,100,0',
      ',,,,,,,',
      ' , , ,,,,,',
    ].join('\n')

    const result = importCSVText(csv, 'blank-rows')

    expect(result.transactions).toHaveLength(1)
    expect(result.skippedRows).toEqual([])
  })

  it('reports no skipped rows for a clean file', () => {
    const result = importCSVText(readExample('/examples/generic-example.csv'), 'clean')

    expect(result.skippedRows).toEqual([])
  })

  it('explains why when every row is skipped', () => {
    const csv = 'date,type,symbol,currency,quantity,price,total,fee\n2024-06-03,SEL,VOD,GBP,100,2,200,0'

    expect(() => importCSVText(csv, 'all-bad')).toThrow('No valid transactions found in CSV (row 2: unrecognised type "SEL")')
  })

  it('summarises long lists of skipped rows', () => {
    const rows = [1, 2, 3, 4, 5].map(row => ({ row, reason: 'missing date' }))

    expect(describeSkippedRows(rows)).toBe('row 1: missing date; row 2: missing date; row 3: missing date, and 2 more')
  })

  it('shows just the reason when a skipped row has no row number', () => {
    expect(describeSkippedRows([{ reason: 'UK gilt buy of UKT 1 01/02/30 on 2025-01-02 left out' }]))
      .toBe('UK gilt buy of UKT 1 01/02/30 on 2025-01-02 left out')
  })

  it('counts exempt rows of one kind together, after the rows that change the totals', () => {
    const group = 'UK gilt trades left out: gilts are exempt from Capital Gains Tax'
    const gilts = Array.from({ length: 30 }, (_, i) => ({ reason: `UK gilt buy ${i}`, exempt: true, group }))
    const bond = { reason: 'bond buy of T 4 1/4 11/15/34 on 2024-07-01 left out' }

    expect(describeSkippedRows([...gilts, bond]))
      .toBe(`bond buy of T 4 1/4 11/15/34 on 2024-07-01 left out; 30 ${group}`)
    expect(describeSkippedRows(gilts)).toBe(`30 ${group}`)
    expect(describeSkippedRows([gilts[0]])).toBe('UK gilt buy 0')
  })

  it('reports the gilt trade in the Interactive Brokers example instead of dropping it silently', () => {
    const { skippedRows } = importCSVText(readExample('/examples/interactive-brokers-example.csv'), 'ib')

    expect(skippedRows.map(s => s.reason)).toEqual([
      'UK gilt buy of UKT 0 5/8 06/07/25 on 2025-03-25 left out: gilts are exempt from Capital Gains Tax',
    ])
  })

  it('throws when the format cannot be detected', () => {
    const csv = 'foo,bar,baz\n1,2,3'

    expect(() => importCSVText(csv, 'unknown')).toThrow('Could not detect CSV format')
  })
})

describe('Interactive Brokers debit interest', () => {
  it('is not counted as negative interest income', () => {
    const { transactions } = importCSVText(readExample('/examples/interactive-brokers-example.csv'), 'ib')
    // Enrich with a 1:1 rate: the test is about which rows count as interest
    const enriched = transactions.map(tx => ({
      ...tx,
      fx_rate: 1,
      price_gbp: tx.price,
      value_gbp: tx.total,
      fee_gbp: tx.fee,
      fx_source: 'test',
      tax_year: getTaxYear(tx.date),
    })) as EnrichedTransaction[]

    const debit = enriched.find(tx => tx.name === 'USD Debit Interest for Jan-2022')
    expect(debit?.type).toBe('FEE')

    const summary = calculateCGT(enriched).taxYearSummaries.find(s => s.taxYear === '2021/22')
    expect(summary?.totalInterest ?? 0).toBe(0)
    expect(summary?.grossInterestGbp ?? 0).toBe(0)
  })
})
