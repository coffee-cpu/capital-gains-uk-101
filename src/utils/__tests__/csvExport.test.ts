// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest'
import { csvExportFileName, exportTransactionsToCSV, transactionsToGenericCSV } from '../csvExport'
import { GenericTransaction } from '../../types/transaction'

describe('csvExport', () => {
  // Mock document methods
  let mockLink: HTMLAnchorElement
  let createElementSpy: MockInstance
  let appendChildSpy: MockInstance
  let removeChildSpy: MockInstance
  let createObjectURLSpy: MockInstance
  let revokeObjectURLSpy: MockInstance

  beforeEach(() => {
    // Create a mock link element
    mockLink = {
      setAttribute: vi.fn(),
      click: vi.fn(),
      style: {},
    } as unknown as HTMLAnchorElement

    // Spy on document methods
    createElementSpy = vi.spyOn(document, 'createElement').mockReturnValue(mockLink)
    appendChildSpy = vi.spyOn(document.body, 'appendChild').mockImplementation(() => mockLink)
    removeChildSpy = vi.spyOn(document.body, 'removeChild').mockImplementation(() => mockLink)

    // Mock URL methods if they don't exist (jsdom environment)
    if (!URL.createObjectURL) {
      URL.createObjectURL = vi.fn() as unknown as typeof URL.createObjectURL
    }
    if (!URL.revokeObjectURL) {
      URL.revokeObjectURL = vi.fn() as unknown as typeof URL.revokeObjectURL
    }

    // Spy on URL methods
    createObjectURLSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-url')
    revokeObjectURLSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  const purchase: GenericTransaction = {
    id: 'f-1', source: 'Charles Schwab', type: 'BUY', date: '2024-05-01', symbol: 'ABC',
    name: null, quantity: 1, price: 5, total: 5, currency: 'GBP', fee: null, notes: null,
  }

  it.each([{ is_short_sell: true }, { contract_size: 100 }, { type: 'OPTIONS_EXPIRED' }] as const)(
    'refuses the whole download before creating a blob for %o', fields => {
      expect(() => exportTransactionsToCSV([purchase, { ...purchase, ...fields }])).toThrow('options or short sells')
      expect(createObjectURLSpy).not.toHaveBeenCalled()
    }
  )

  it('leaves ignored rows out even when they carry unsupported fields', () => {
    const ignored = { ...purchase, symbol: 'XYZ', contract_size: 100, ignored: true }
    expect(transactionsToGenericCSV([purchase, ignored])).toBe(transactionsToGenericCSV([purchase]))
  })

  it('should export transactions to CSV with correct format', () => {
    const transactions: GenericTransaction[] = [
      {
        id: 'test-1',
        source: 'Test Broker',
        symbol: 'AAPL',
        name: 'Apple Inc.',
        date: '2024-01-15',
        type: 'BUY',
        quantity: 10,
        price: 150.00,
        currency: 'USD',
        total: 1500.00,
        fee: 5.00,
        notes: 'Test purchase',
      },
      {
        id: 'test-2',
        source: 'Test Broker',
        symbol: 'AAPL',
        name: 'Apple Inc.',
        date: '2024-02-20',
        type: 'SELL',
        quantity: 5,
        price: 160.00,
        currency: 'USD',
        total: 800.00,
        fee: 2.50,
        notes: null,
      },
    ]

    exportTransactionsToCSV(transactions, 'test-export.csv')

    // Verify document.createElement was called
    expect(createElementSpy).toHaveBeenCalledWith('a')

    // Verify link attributes were set
    expect(mockLink.setAttribute).toHaveBeenCalledWith('href', 'blob:mock-url')
    expect(mockLink.setAttribute).toHaveBeenCalledWith('download', 'test-export.csv')

    // Verify link was clicked and cleaned up
    expect(appendChildSpy).toHaveBeenCalledWith(mockLink)
    expect(mockLink.click).toHaveBeenCalled()
    expect(removeChildSpy).toHaveBeenCalledWith(mockLink)
    expect(revokeObjectURLSpy).toHaveBeenCalledWith('blob:mock-url')

    // Verify blob was created with correct content
    expect(createObjectURLSpy).toHaveBeenCalled()
    const blobCall = createObjectURLSpy.mock.calls[0][0] as Blob
    expect(blobCall.type).toBe('text/csv;charset=utf-8;')
  })

  it('should use default filename if not provided', () => {
    const transactions: GenericTransaction[] = [
      {
        id: 'test-1',
        source: 'Test Broker',
        symbol: 'AAPL',
        name: 'Apple Inc.',
        date: '2024-01-15',
        type: 'BUY',
        quantity: 10,
        price: 150.00,
        currency: 'USD',
        total: 1500.00,
        fee: 5.00,
        notes: null,
      },
    ]

    exportTransactionsToCSV(transactions)

    expect(mockLink.setAttribute).toHaveBeenCalledWith('download', 'cgt-visualiser-transactions-2024-01-15.csv')
  })

  describe('csvExportFileName', () => {
    const tx = (id: string, date: string) => ({ id, date }) as GenericTransaction

    it('names the first and last transaction dates, whatever the order', () => {
      expect(csvExportFileName([tx('a', '2023-05-02'), tx('b', '2021-11-30'), tx('c', '2022-01-10')]))
        .toBe('cgt-visualiser-transactions-2021-11-30-to-2023-05-02.csv')
    })

    it('names a single date once', () => {
      expect(csvExportFileName([tx('a', '2022-03-04'), tx('b', '2022-03-04')]))
        .toBe('cgt-visualiser-transactions-2022-03-04.csv')
    })

    it('falls back to the app name with no transactions', () => {
      expect(csvExportFileName([])).toBe('cgt-visualiser-transactions.csv')
    })
  })

  it('should call export functions for transactions with different dates', () => {
    const transactions: GenericTransaction[] = [
      {
        id: 'test-2',
        source: 'Test Broker',
        symbol: 'AAPL',
        name: 'Apple Inc.',
        date: '2024-02-20',
        type: 'SELL',
        quantity: 5,
        price: 160.00,
        currency: 'USD',
        total: 800.00,
        fee: 2.50,
        notes: null,
      },
      {
        id: 'test-1',
        source: 'Test Broker',
        symbol: 'AAPL',
        name: 'Apple Inc.',
        date: '2024-01-15',
        type: 'BUY',
        quantity: 10,
        price: 150.00,
        currency: 'USD',
        total: 1500.00,
        fee: 5.00,
        notes: null,
      },
    ]

    exportTransactionsToCSV(transactions)

    // Verify download was triggered
    expect(createObjectURLSpy).toHaveBeenCalled()
    expect(mockLink.click).toHaveBeenCalled()
  })

  it('should handle null values in transactions', () => {
    const transactions: GenericTransaction[] = [
      {
        id: 'test-1',
        source: 'Test Broker',
        symbol: 'AAPL',
        name: null,
        date: '2024-01-15',
        type: 'DIVIDEND',
        quantity: null,
        price: null,
        currency: 'USD',
        total: 50.00,
        fee: null,
        notes: null,
      },
    ]

    exportTransactionsToCSV(transactions)

    // Verify download was triggered
    expect(createObjectURLSpy).toHaveBeenCalled()
    expect(mockLink.click).toHaveBeenCalled()
  })

  it('should export transactions with special characters', () => {
    const transactions: GenericTransaction[] = [
      {
        id: 'test-1',
        source: 'Test Broker',
        symbol: 'AAPL',
        name: 'Apple, Inc.',
        date: '2024-01-15',
        type: 'BUY',
        quantity: 10,
        price: 150.00,
        currency: 'USD',
        total: 1500.00,
        fee: 5.00,
        notes: 'Note with "quotes" and, commas',
      },
    ]

    exportTransactionsToCSV(transactions)

    // Verify download was triggered
    expect(createObjectURLSpy).toHaveBeenCalled()
    expect(mockLink.click).toHaveBeenCalled()
  })
})

describe('transactionsToGenericCSV - asset_class', () => {
  it('keeps crypto as crypto through export and re-import', async () => {
    const { importCSVText } = await import('../../lib/import')
    const { isCryptoasset } = await import('../../lib/assetIdentity')
    const coinbaseBuy = {
      id: 'cb-1', source: 'Coinbase', symbol: 'BTC', name: 'Bitcoin', date: '2024-05-01', type: 'BUY' as const,
      quantity: 0.1, price: 30000, currency: 'GBP', total: 3000, fee: 0, notes: null,
    }
    const share = { ...coinbaseBuy, id: 'gen-1', source: 'Generic CSV', symbol: 'AAA', name: null }

    const csv = transactionsToGenericCSV([coinbaseBuy, share])
    const reimported = importCSVText(csv, 'roundtrip').transactions

    expect(csv.split('\n')[0]).toContain('asset_class')
    expect(reimported.map(t => [t.symbol, isCryptoasset(t)])).toEqual([['BTC', true], ['AAA', false]])
  })

  it('does not write a currency-based guess as a stated asset_class', () => {
    const gbxShare = {
      id: 'g-1', source: 'Generic CSV', symbol: 'VOD', name: null, date: '2024-05-01', type: 'BUY' as const,
      quantity: 100, price: 70, currency: 'GBX', total: 7000, fee: 0, notes: null,
    }
    const [header, row] = transactionsToGenericCSV([gbxShare]).split('\n')
    const column = header.split(',').indexOf('asset_class')
    expect(row.split(',')[column]).toBe('')
  })
})

describe('transactionsToGenericCSV - isin and asset_class together', () => {
  it('round-trips both columns', async () => {
    const { importCSVText } = await import('../../lib/import')
    const tx = {
      id: 'x-1', source: 'Generic CSV', symbol: 'VUSA', name: null, date: '2024-05-01', type: 'BUY' as const,
      quantity: 10, price: 50, currency: 'GBP', total: 500, fee: 0, notes: null,
      isin: 'IE00B3XXRP09', asset_class: 'share' as const,
    }
    const [reimported] = importCSVText(transactionsToGenericCSV([tx]), 'roundtrip-both').transactions
    expect(reimported).toMatchObject({ isin: 'IE00B3XXRP09', asset_class: 'share' })
  })
})

describe('transactionsToGenericCSV - fee_currency', () => {
  it('round-trips a fee charged in another currency, and leaves the column blank otherwise', async () => {
    const { importCSVText } = await import('../../lib/import')
    const usdBuy = {
      id: 't212-1', source: 'Trading 212', symbol: 'ACME', name: null, date: '2024-05-01', type: 'BUY' as const,
      quantity: 4, price: 25, currency: 'USD', total: 100, fee: 1.2, fee_currency: 'GBP', notes: null,
    }
    const gbpBuy = { ...usdBuy, id: 't212-2', currency: 'GBP', fee_currency: undefined }

    const csv = transactionsToGenericCSV([usdBuy, gbpBuy])
    const [header, , gbpRow] = csv.split('\n')
    expect(gbpRow.split(',')[header.split(',').indexOf('fee_currency')]).toBe('')

    const reimported = importCSVText(csv, 'roundtrip-fee-currency').transactions
    expect(reimported.map(t => [t.currency, t.fee, t.fee_currency])).toEqual([
      ['USD', 1.2, 'GBP'],
      ['GBP', 1.2, undefined],
    ])
  })
})

describe('Generic CSV execution references', () => {
  const row: GenericTransaction = {
    id: 'a-1', date: '2024-01-01', source: 'Coinbase', symbol: 'LTC', currency: 'GBP',
    name: null, type: 'BUY', quantity: 2, price: 3, total: 6, fee: 0, notes: null,
    broker_transaction_id: '001:"ref",123',
  }

  it('keeps references scoped to the broker and stable after a second conversion', async () => {
    const { importCSVText } = await import('../../lib/import')
    const { findOverlappingImports } = await import('../deduplication')
    const convert = (source: string, file: string) =>
      importCSVText(transactionsToGenericCSV([{ ...row, source }]), file).transactions[0]
    const a = convert('Coinbase', 'a')
    const b = convert('Coinbase Pro', 'b')
    const c = convert('Trading 212', 'c')
    expect(a.source).toBe('Generic CSV')
    expect(new Set([a, b, c].map(tx => tx.broker_transaction_id)).size).toBe(3)
    expect(transactionsToGenericCSV([a])).toBe(transactionsToGenericCSV([row]))
    expect(findOverlappingImports([a, b, c, convert('Coinbase', 'd')]).kept).toEqual([a, b, c])
  })

  it('retains Coinbase Pro conflict warnings after conversion, including mixed original and converted files', async () => {
    const { importCSVText } = await import('../../lib/import')
    const { conflictingCoinbaseProFills } = await import('../deduplication')
    const original = { ...row, source: 'Coinbase Pro', broker_transaction_id: 'LTC-GBP:123' }
    const again = (total: number) =>
      importCSVText(transactionsToGenericCSV([{ ...original, total }]), 'f').transactions[0]
    expect([...conflictingCoinbaseProFills([original, again(7)])]).toEqual(['LTC-GBP:123'])
    expect([...conflictingCoinbaseProFills([again(6), again(7)])]).toEqual(['LTC-GBP:123'])
    expect(conflictingCoinbaseProFills([original, again(6)]).size).toBe(0)
  })

  it('matches an unpriced quote leg across original and converted swaps', async () => {
    const { importCSVText } = await import('../../lib/import')
    const { findOverlappingImports, conflictingCoinbaseProFills } = await import('../deduplication')
    const original = {
      ...row, source: 'Coinbase Pro', broker_transaction_id: 'LINK-ETH:17', symbol: 'ETH',
      type: 'SELL' as const, price: null, quantity: 6, total: 6, currency: 'ETH',
    }
    const [converted] = importCSVText(transactionsToGenericCSV([original]), 'converted').transactions
    expect(converted.price).toBe(1)
    expect(findOverlappingImports([original, converted]).kept).toEqual([original])
    expect(conflictingCoinbaseProFills([original, converted]).size).toBe(0)
  })

  it('rejects broken references while accepting a blank reference', async () => {
    const { importCSVText } = await import('../../lib/import')
    const result = importCSVText([
      'date,type,symbol,currency,quantity,price,execution_ref',
      '2024-01-01,BUY,VOD,GBP,1,2,',
      '2024-01-01,BUY,VOD,GBP,1,2,trading212:',
      '2024-01-01,BUY,VOD,GBP,1,2,unknown:123',
    ].join('\n'), 'file')
    expect(result.transactions).toHaveLength(1)
    expect(result.skippedRows.map(s => s.row)).toEqual([3, 4])
  })

  it('keeps an identified copy when an older conversion has no reference', async () => {
    const { importCSVText } = await import('../../lib/import')
    const { findOverlappingImports } = await import('../deduplication')
    const known = importCSVText(transactionsToGenericCSV([row]), 'b').transactions[0]
    const old = { ...known, id: 'old-1', broker_transaction_id: undefined }
    for (const rows of [[old, known], [known, old]]) {
      expect(findOverlappingImports(rows).kept).toEqual([known])
      expect(findOverlappingImports([...rows, row]).kept).toHaveLength(1)
    }
  })
})
