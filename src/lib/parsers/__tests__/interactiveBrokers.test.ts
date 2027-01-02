import { replayIBOptions } from '../../ibOptions'
import { describe, it, expect } from 'vitest'
import { normalizeInteractiveBrokersTransactions, preprocessInteractiveBrokersCSV } from '../interactiveBrokers'
import { TransactionType } from '../../../types/transaction'
import { SkippedRow } from '../../../types/brokerDefinition'

// Helper to create IB CSV row format (after preprocessing by preprocessInteractiveBrokersCSV)
// Preprocessed format has columns: Section, RowType, Date, Account, Description, Transaction Type, Symbol, Quantity, Price, Gross Amount, Commission, Net Amount
const createIBRow = (data: {
  Section?: string;
  RowType?: string;
  Date?: string;
  Account?: string;
  Description?: string;
  'Transaction Type'?: string;
  Symbol?: string;
  Quantity?: string;
  Price?: string;
  'Gross Amount '?: string;
  Commission?: string;
  'Net Amount'?: string;
}) => data

describe('Interactive Brokers Parser', () => {
  describe('normalizeInteractiveBrokersTransactions', () => {
    it('should normalize a Buy transaction from Transaction History section', () => {
      const rows = [
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2024-09-27',
          'Account': 'U1234567',
          'Description': 'VANG S&P500 USDD',
          'Transaction Type': 'Buy',
          'Symbol': 'VUSD',
          'Quantity': '100',
          'Price': '108.75',
          'Gross Amount ': '-8132.00',
          'Commission': '-4.49',
          'Net Amount': '-8136.49',
        }),
      ]

      const result = normalizeInteractiveBrokersTransactions(rows, 'test-file')

      expect(result).toHaveLength(1)
      expect(result[0]).toMatchObject({
        id: 'test-file-1',
        source: 'Interactive Brokers',
        symbol: 'VUSD',
        date: '2024-09-27',
        type: TransactionType.BUY,
        quantity: 100,
        price: 81.32, // derived from gross amount / quantity (8132 / 100)
        currency: 'USD', // base currency (default)
        total: 8132.00,
        fee: 4.49,
      })
    })

    it('should normalize a Sell transaction (negative quantity)', () => {
      const rows = [
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2022-05-11',
          'Account': 'U1234567',
          'Description': 'AMD',
          'Transaction Type': 'Sell',
          'Symbol': 'AMD',
          'Quantity': '-10.0',
          'Price': '100.00',
          'Gross Amount ': '1000.00',
          'Commission': '-1.00',
          'Net Amount': '999.00',
        }),
      ]

      const result = normalizeInteractiveBrokersTransactions(rows, 'test-file')

      expect(result).toHaveLength(1)
      expect(result[0]).toMatchObject({
        type: TransactionType.SELL,
        symbol: 'AMD',
        quantity: 10, // Stored as positive
        price: 100, // derived from gross amount / quantity (1000 / 10)
        total: 1000,
        fee: 1,
      })
    })

    it('should handle various transaction types including transfers and unknown', () => {
      const rows = [
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2025-06-02',
          'Account': 'U1234567',
          'Description': 'FX Translations P&L',
          'Transaction Type': 'Adjustment',
          'Symbol': '-',
          'Quantity': '-',
          'Price': '-',
          'Gross Amount ': '-593.38',
          'Commission': '-',
          'Net Amount': '-593.38',
        }),
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2025-03-22',
          'Account': 'U1234567',
          'Description': 'Electronic Fund Transfer',
          'Transaction Type': 'Deposit',
          'Symbol': '-',
          'Quantity': '-',
          'Price': '-',
          'Gross Amount ': '1000.0',
          'Commission': '-',
          'Net Amount': '1000.0',
        }),
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2024-01-15',
          'Account': 'U1234567',
          'Description': 'Disbursement Initiated by John Smith',
          'Transaction Type': 'Withdrawal',
          'Symbol': '-',
          'Quantity': '-',
          'Price': '-',
          'Gross Amount ': '-10000.0',
          'Commission': '-',
          'Net Amount': '-10000.0',
        }),
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2024-09-27',
          'Account': 'U1234567',
          'Description': 'VANG S&P500 USDD',
          'Transaction Type': 'Buy',
          'Symbol': 'VUSD',
          'Quantity': '100.0',
          'Price': '108.75',
          'Gross Amount ': '-8132.00',
          'Commission': '-4.49',
          'Net Amount': '-8136.49',
        }),
      ]

      const result = normalizeInteractiveBrokersTransactions(rows, 'test-file')

      expect(result).toHaveLength(4) // Sorted by date: Withdrawal, Buy, Deposit, Adjustment (FEE)
      expect(result[0].type).toBe(TransactionType.TRANSFER)
      expect(result[0].notes).toBe('Withdrawal')
      expect(result[1].type).toBe(TransactionType.BUY)
      expect(result[1].symbol).toBe('VUSD')
      expect(result[2].type).toBe(TransactionType.TRANSFER)
      expect(result[2].notes).toBe('Deposit')
      expect(result[3].type).toBe(TransactionType.FEE)
      expect(result[3].notes).toBe('Adjustment')
    })

    it.each([
      ['Dividend', 'Gross Amount ', '1O0', 'Gross Amount'],
      ['Dividend', 'Gross Amount ', '-', 'Gross Amount'],
      ['Dividend', 'Net Amount', '8S', 'Net Amount'],
      ['Dividend', 'Net Amount', '101', 'Net Amount'],
      ['Dividend', 'Net Amount', '-85', 'Net Amount'],
      ['Dividend', 'Symbol', '-', 'symbol'],
      ['Dividend', 'Date', '2024-02-30', 'date'],
      ['Credit Interest', 'Gross Amount ', '0.1x', 'Gross Amount'],
      ['Debit Interest', 'Gross Amount ', '-1O', 'Gross Amount'],
      ['Investment Interest Received', 'Gross Amount ', '', 'Gross Amount'],
      ['Investment Interest Paid', 'Gross Amount ', '-4x', 'Gross Amount'],
      ['Foreign Tax Withholding', 'Gross Amount ', '1,5', 'Gross Amount'],
    ])('reports %s with an invalid %s "%s"', (kind, field, bad, reason) => {
      const row = createIBRow({
        Section: 'Transaction History', RowType: 'Data', Date: '2024-06-10',
        'Transaction Type': kind, Symbol: 'ABC', 'Gross Amount ': '100', 'Net Amount': '85', [field]: bad,
      })
      const skipped: SkippedRow[] = []
      expect(normalizeInteractiveBrokersTransactions([row], 'f', skipped)).toEqual([])
      expect(skipped).toMatchObject([{ reason: expect.stringContaining(reason) }])
      expect(skipped[0].reason).toContain(kind)
    })

    it('allows a missing dividend net amount, grouped numbers and explicit zero', () => {
      const base = { Section: 'Transaction History', RowType: 'Data', Date: '2024-06-10', 'Transaction Type': 'Dividend', Symbol: 'ABC' }
      const rows = [
        { ...base, 'Gross Amount': '1 000.50', 'Net Amount': '-' },
        { ...base, 'Gross Amount ': '0', 'Net Amount ': '' },
        { ...base, 'Gross Amount ': '100', 'Net Amount ': '85' },
      ]
      expect(normalizeInteractiveBrokersTransactions(rows, 'f')).toMatchObject([
        { total: 1000.5, grossDividend: 1000.5, withholdingTax: null },
        { total: 0, grossDividend: 0, withholdingTax: null },
        { total: 85, grossDividend: 100, withholdingTax: 15 },
      ])
    })

    it('should parse dividend transactions', () => {
      const rows = [
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2025-04-02',
          'Account': 'U1234567',
          'Description': 'VUSD(IE00B3XXRP09) Cash Dividend USD 0.32063 per Share (Mixed Income)',
          'Transaction Type': 'Dividend',
          'Symbol': 'VUSD',
          'Quantity': '-',
          'Price': '-',
          'Gross Amount ': '24.47',
          'Commission': '-',
          'Net Amount': '24.47',
        }),
      ]

      const result = normalizeInteractiveBrokersTransactions(rows, 'test-file')

      expect(result).toHaveLength(1)
      expect(result[0]).toMatchObject({
        type: TransactionType.DIVIDEND,
        symbol: 'VUSD',
        total: 24.47,
        quantity: null,
        price: null,
      })
    })

    it('should parse credit interest transactions', () => {
      const rows = [
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2024-10-03',
          'Account': 'U1234567',
          'Description': 'USD Credit Interest for Sep-2024',
          'Transaction Type': 'Credit Interest',
          'Symbol': '-',
          'Quantity': '-',
          'Price': '-',
          'Gross Amount ': '0.91',
          'Commission': '-',
          'Net Amount': '0.91',
        }),
      ]

      const result = normalizeInteractiveBrokersTransactions(rows, 'test-file')

      expect(result).toHaveLength(1)
      expect(result[0]).toMatchObject({
        type: TransactionType.INTEREST,
        symbol: 'CASH',
        total: 0.91,
        notes: 'Credit Interest',
      })
    })

    it('should record debit (margin) interest as a fee, not interest income', () => {
      const rows = [
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2022-02-03',
          'Account': 'U1234567',
          'Description': 'USD Debit Interest for Jan-2022',
          'Transaction Type': 'Debit Interest',
          'Symbol': '-',
          'Quantity': '-',
          'Price': '-',
          'Gross Amount ': '-14.63',
          'Commission': '-',
          'Net Amount': '-14.63',
        }),
      ]

      const result = normalizeInteractiveBrokersTransactions(rows, 'test-file')

      expect(result).toHaveLength(1)
      expect(result[0]).toMatchObject({
        type: TransactionType.FEE,
        symbol: 'CASH',
        total: -14.63, // Preserved as negative (money paid out)
        notes: 'Debit Interest',
      })
    })

    it('should keep bond accrued interest paid as negative interest', () => {
      const rows = [
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2025-03-25',
          'Account': 'U1234567',
          'Description': 'Purchase Accrued Interest UKT 0 5/8 06/07/25',
          'Transaction Type': 'Investment Interest Paid',
          'Symbol': 'UKT 0 5/8 06/07/25',
          'Quantity': '-',
          'Price': '-',
          'Gross Amount ': '-1.87',
          'Commission': '-',
          'Net Amount': '-1.87',
        }),
      ]

      const result = normalizeInteractiveBrokersTransactions(rows, 'test-file')

      expect(result).toHaveLength(1)
      expect(result[0]).toMatchObject({
        type: TransactionType.INTEREST,
        total: -1.87,
        notes: 'Investment Interest Paid',
      })
    })

    it('should skip bonds (symbols with fractions)', () => {
      const rows = [
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2025-03-25',
          'Account': 'U1234567',
          'Description': 'UKT 0 5/8 06/07/25',
          'Transaction Type': 'Buy',
          'Symbol': 'UKT 0 5/8 06/07/25',
          'Quantity': '1000.0',
          'Price': '99.312',
          'Gross Amount ': '-993.12',
          'Commission': '-1.0',
          'Net Amount': '-994.12',
        }),
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2024-09-27',
          'Account': 'U1234567',
          'Description': 'VANG S&P500 USDD',
          'Transaction Type': 'Buy',
          'Symbol': 'VUSD',
          'Quantity': '100.0',
          'Price': '108.75',
          'Gross Amount ': '-8132.00',
          'Commission': '-4.49',
          'Net Amount': '-8136.49',
        }),
      ]

      const skippedRows: SkippedRow[] = []
      const result = normalizeInteractiveBrokersTransactions(rows, 'test-file', skippedRows)

      expect(result).toHaveLength(1) // Only the stock, not the bond
      expect(result[0].symbol).toBe('VUSD')
      // Reported, so the trade isn't lost silently
      expect(skippedRows).toEqual([{
        reason: 'UK gilt buy of UKT 0 5/8 06/07/25 on 2025-03-25 left out: gilts are exempt from Capital Gains Tax',
        exempt: true,
        group: 'UK gilt trades left out: gilts are exempt from Capital Gains Tax',
      }])
    })

    it('reports bonds other than gilts as possibly taxable', () => {
      const rows = [
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2025-05-02',
          'Account': 'U1234567',
          'Description': 'T 4 1/4 11/15/34',
          'Transaction Type': 'Sell',
          'Symbol': 'T 4 1/4 11/15/34',
          'Quantity': '-2000.0',
          'Price': '98.5',
          'Gross Amount ': '1970.00',
          'Commission': '-1.0',
          'Net Amount': '1969.00',
        }),
      ]

      const skippedRows: SkippedRow[] = []
      const result = normalizeInteractiveBrokersTransactions(rows, 'test-file', skippedRows)

      expect(result).toHaveLength(0)
      expect(skippedRows).toHaveLength(1)
      expect(skippedRows[0].exempt).toBeUndefined()
      expect(skippedRows[0].reason).toBe(
        "bond sell of T 4 1/4 11/15/34 on 2025-05-02 left out: bonds aren't supported, so if it's taxable add it in a Generic CSV file"
      )
    })


    it('should extract base currency from Summary section', () => {
      const rows = [
        createIBRow({
          'Section': 'Summary',
          'RowType': 'Data',
          'Date': 'Base Currency', // Field Name is in Date column
          'Account': 'GBP', // Field Value is in Account column
        }),
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2024-09-27',
          'Account': 'U1234567',
          'Description': 'VANG S&P500 USDD',
          'Transaction Type': 'Buy',
          'Symbol': 'VUSD',
          'Quantity': '100.0',
          'Price': '108.75',
          'Gross Amount ': '-8132.00',
          'Commission': '-4.49',
          'Net Amount': '-8136.49',
        }),
      ]

      const result = normalizeInteractiveBrokersTransactions(rows, 'test-file')

      expect(result).toHaveLength(1)
      expect(result[0].currency).toBe('GBP')
    })

    it('should always use base currency since Gross/Net are in base currency', () => {
      const rows = [
        createIBRow({
          'Section': 'Summary',
          'RowType': 'Data',
          'Date': 'Base Currency',
          'Account': 'GBP',
        }),
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2024-09-10',
          'Account': 'U1234567',
          'Description': 'Buy 100 shares of AAPL in USD',
          'Transaction Type': 'Buy',
          'Symbol': 'AAPL',
          'Quantity': '100.0',
          'Price': '150.00',
          'Gross Amount ': '-15000.00',
          'Commission': '-1.00',
          'Net Amount': '-15001.00',
        }),
      ]

      const result = normalizeInteractiveBrokersTransactions(rows, 'test-file')

      expect(result).toHaveLength(1)
      expect(result[0].currency).toBe('GBP') // Always uses base currency since Gross/Net are in base currency
      expect(result[0].price).toBe(150) // derived from gross amount / quantity (15000 / 100)
    })

    it('should process multiple transactions with sequential IDs', () => {
      const rows = [
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2024-09-27',
          'Account': 'U1234567',
          'Description': 'VANG S&P500 USDD',
          'Transaction Type': 'Buy',
          'Symbol': 'VUSD',
          'Quantity': '100.0',
          'Price': '81.32',
          'Gross Amount ': '-8132.00',
          'Commission': '-4.49',
          'Net Amount': '-8136.49',
        }),
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2022-05-11',
          'Account': 'U1234567',
          'Description': 'AMD',
          'Transaction Type': 'Sell',
          'Symbol': 'AMD',
          'Quantity': '-10.0',
          'Price': '100.00',
          'Gross Amount ': '1000.00',
          'Commission': '-1.00',
          'Net Amount': '999.00',
        }),
      ]

      const result = normalizeInteractiveBrokersTransactions(rows, 'test-file')

      expect(result).toHaveLength(2)
      // Sorted by date: Sell (2022-05-11) before Buy (2024-09-27)
      expect(result[0].type).toBe(TransactionType.SELL)
      expect(result[1].type).toBe(TransactionType.BUY)
    })

    it.each([
      ['Quantity', '1O'], ['Quantity', '0'], ['Gross Amount ', '-1O0'],
      ['Gross Amount ', ''], ['Commission', '-1O'],
    ])('reports invalid %s "%s" before replay', (field, value) => {
      const row = createIBRow({
        Section: 'Transaction History', RowType: 'Data', Date: '2024-05-16',
        'Transaction Type': 'Buy', Symbol: 'ABC', Quantity: '10', 'Gross Amount ': '-100',
        Commission: '-', [field]: value,
      })
      const skipped: SkippedRow[] = []
      expect(normalizeInteractiveBrokersTransactions([row], 'file', skipped)).toEqual([])
      expect(skipped).toHaveLength(1)
      expect(skipped[0].reason).toContain('Buy ABC on 2024-05-16')
      expect(skipped[0].reason).toContain(field.trim())
    })

    it('should skip rows with missing date or symbol', () => {
      const rows = [
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '',
          'Account': 'U1234567',
          'Description': 'Missing date',
          'Transaction Type': 'Buy',
          'Symbol': 'AAPL',
          'Quantity': '100',
          'Price': '170.50',
          'Gross Amount ': '-17050.00',
          'Commission': '-1.00',
          'Net Amount': '-17051.00',
        }),
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2024-03-15',
          'Account': 'U1234567',
          'Description': 'Missing symbol',
          'Transaction Type': 'Buy',
          'Symbol': '',
          'Quantity': '100',
          'Price': '170.50',
          'Gross Amount ': '-17050.00',
          'Commission': '-1.00',
          'Net Amount': '-17051.00',
        }),
      ]

      const skipped: SkippedRow[] = []
      const result = normalizeInteractiveBrokersTransactions(rows, 'test-file', skipped)

      expect(result).toHaveLength(0)
      expect(skipped.map(s => s.reason)).toEqual([expect.stringContaining('invalid date'), expect.stringContaining('no symbol')])
    })

    it('should handle other sections in CSV without processing them', () => {
      const rows = [
        createIBRow({
          'Section': 'Statement',
          'RowType': 'Data',
          'Date': 'Period',
          'Account': 'January 2024',
        }),
        createIBRow({
          'Section': 'Summary',
          'RowType': 'Data',
          'Date': 'Base Currency',
          'Account': 'GBP',
        }),
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2024-09-27',
          'Account': 'U1234567',
          'Description': 'VANG S&P500 USDD',
          'Transaction Type': 'Buy',
          'Symbol': 'VUSD',
          'Quantity': '100.0',
          'Price': '108.75',
          'Gross Amount ': '-8132.00',
          'Commission': '-4.49',
          'Net Amount': '-8136.49',
        }),
      ]

      const result = normalizeInteractiveBrokersTransactions(rows, 'test-file')

      expect(result).toHaveLength(1) // Only the Transaction History row
      expect(result[0].symbol).toBe('VUSD')
      expect(result[0].currency).toBe('GBP') // Currency from Summary section
    })

    it('should map Foreign Tax Withholding to TAX_ON_DIVIDEND', () => {
      const rows = [
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2025-04-02',
          'Account': 'U1234567',
          'Description': 'VUSD withholding tax',
          'Transaction Type': 'Foreign Tax Withholding',
          'Symbol': 'VUSD',
          'Quantity': '-',
          'Price': '-',
          'Gross Amount ': '-3.67',
          'Commission': '-',
          'Net Amount': '-3.67',
        }),
      ]

      const result = normalizeInteractiveBrokersTransactions(rows, 'test-file')

      expect(result).toHaveLength(1)
      expect(result[0]).toMatchObject({
        type: TransactionType.TAX_ON_DIVIDEND,
        symbol: 'VUSD',
        total: -3.67,
        notes: 'Foreign Tax Withholding',
      })
    })

    it('should map Foreign Tax Withholding with symbol="-" to CASH (not drop the row)', () => {
      const rows = [
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2025-04-02',
          'Account': 'U1234567',
          'Description': 'Summary-level withholding',
          'Transaction Type': 'Foreign Tax Withholding',
          'Symbol': '-',
          'Quantity': '-',
          'Price': '-',
          'Gross Amount ': '-10.00',
          'Commission': '-',
          'Net Amount': '-10.00',
        }),
      ]

      const result = normalizeInteractiveBrokersTransactions(rows, 'test-file')

      expect(result).toHaveLength(1)
      expect(result[0]).toMatchObject({
        type: TransactionType.TAX_ON_DIVIDEND,
        symbol: 'CASH',
        total: -10,
      })
    })

    it('should map Other Fee to FEE', () => {
      const rows = [
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2025-01-15',
          'Account': 'U1234567',
          'Description': 'Monthly subscription fee',
          'Transaction Type': 'Other Fee',
          'Symbol': '-',
          'Quantity': '-',
          'Price': '-',
          'Gross Amount ': '-15.00',
          'Commission': '-',
          'Net Amount': '-15.00',
        }),
      ]

      const result = normalizeInteractiveBrokersTransactions(rows, 'test-file')

      expect(result).toHaveLength(1)
      expect(result[0]).toMatchObject({
        type: TransactionType.FEE,
        symbol: 'CASH',
        total: -15,
        notes: 'Other Fee',
      })
    })

    it('should map Sales Tax to TAX', () => {
      const rows = [
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2025-01-15',
          'Account': 'U1234567',
          'Description': 'VAT on subscription',
          'Transaction Type': 'Sales Tax',
          'Symbol': '-',
          'Quantity': '-',
          'Price': '-',
          'Gross Amount ': '-3.00',
          'Commission': '-',
          'Net Amount': '-3.00',
        }),
      ]

      const result = normalizeInteractiveBrokersTransactions(rows, 'test-file')

      expect(result).toHaveLength(1)
      expect(result[0]).toMatchObject({
        type: TransactionType.TAX,
        symbol: 'CASH',
        total: -3,
        notes: 'Sales Tax',
      })
    })

    it('should map Forex Trade Component to TRANSFER', () => {
      const rows = [
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2025-02-10',
          'Account': 'U1234567',
          'Description': 'FX conversion',
          'Transaction Type': 'Forex Trade Component',
          'Symbol': '-',
          'Quantity': '-',
          'Price': '-',
          'Gross Amount ': '500.00',
          'Commission': '-',
          'Net Amount': '500.00',
        }),
      ]

      const result = normalizeInteractiveBrokersTransactions(rows, 'test-file')

      expect(result).toHaveLength(1)
      expect(result[0]).toMatchObject({
        type: TransactionType.TRANSFER,
        symbol: 'CASH',
        total: 500,
        notes: 'Forex Trade Component',
      })
    })
  })

  describe('Options symbol parsing', () => {
    it('should parse IB options symbol into underlying, strike, expiration, and type', () => {
      const rows = [
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2024-01-15',
          'Account': 'U1234567',
          'Description': 'GLD Call',
          'Transaction Type': 'Buy',
          'Symbol': 'GLD   270115C00580000',
          'Quantity': '1',
          'Price': '5.00',
          'Gross Amount ': '-500.00',
          'Commission': '-1.00',
          'Net Amount': '-501.00',
        }),
      ]

      const result = replayIBOptions(normalizeInteractiveBrokersTransactions(rows, 'test-file'), '2025-01-01')

      expect(result).toHaveLength(1)
      expect(result[0]).toMatchObject({
        type: TransactionType.OPTIONS_BUY_TO_OPEN,
        symbol: 'GLD   270115C00580000',
        underlying_symbol: 'GLD',
        option_type: 'CALL',
        strike_price: 580,
        expiration_date: '2027-01-15',
      })
    })

    it('should parse PUT options and divide strike price by 1000 correctly', () => {
      const rows = [
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2024-06-10',
          'Account': 'U1234567',
          'Description': 'AAPL Put',
          'Transaction Type': 'Buy',
          'Symbol': 'AAPL  240920P00175500',
          'Quantity': '2',
          'Price': '1.25',
          'Gross Amount ': '-250.00',
          'Commission': '-1.00',
          'Net Amount': '-251.00',
        }),
      ]

      const result = replayIBOptions(normalizeInteractiveBrokersTransactions(rows, 'test-file'), '2023-01-01')

      expect(result).toHaveLength(1)
      expect(result[0]).toMatchObject({
        option_type: 'PUT',
        strike_price: 175.5, // 00175500 / 1000
        expiration_date: '2024-09-20',
        underlying_symbol: 'AAPL',
      })
    })
  })

  describe('Options position tracking (buy-to-open vs buy-to-close)', () => {
    it('should classify a buy with no existing position as BUY_TO_OPEN', () => {
      const rows = [
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2024-01-15',
          'Account': 'U1234567',
          'Transaction Type': 'Buy',
          'Symbol': 'GLD   270115C00580000',
          'Quantity': '1',
          'Gross Amount ': '-500.00',
          'Commission': '-1.00',
        }),
      ]

      const result = replayIBOptions(normalizeInteractiveBrokersTransactions(rows, 'test-file'), '2025-01-01')

      expect(result[0].type).toBe(TransactionType.OPTIONS_BUY_TO_OPEN)
    })

    it('should classify a buy covering a short position as BUY_TO_CLOSE', () => {
      const rows = [
        // First sell to open (short)
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2024-01-10',
          'Account': 'U1234567',
          'Transaction Type': 'Sell',
          'Symbol': 'GLD   270115C00580000',
          'Quantity': '-1',
          'Gross Amount ': '500.00',
          'Commission': '-1.00',
        }),
        // Later buy to close
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2024-01-15',
          'Account': 'U1234567',
          'Transaction Type': 'Buy',
          'Symbol': 'GLD   270115C00580000',
          'Quantity': '1',
          'Gross Amount ': '-300.00',
          'Commission': '-1.00',
        }),
      ]

      const result = replayIBOptions(normalizeInteractiveBrokersTransactions(rows, 'test-file'), '2025-01-01')

      expect(result).toHaveLength(2)
      expect(result[0].type).toBe(TransactionType.OPTIONS_SELL_TO_OPEN)
      expect(result[1].type).toBe(TransactionType.OPTIONS_BUY_TO_CLOSE)
    })

    it('should classify a sell against a long position as SELL_TO_CLOSE', () => {
      const rows = [
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2024-01-10',
          'Account': 'U1234567',
          'Transaction Type': 'Buy',
          'Symbol': 'GLD   270115C00580000',
          'Quantity': '2',
          'Gross Amount ': '-1000.00',
          'Commission': '-1.00',
        }),
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2024-01-20',
          'Account': 'U1234567',
          'Transaction Type': 'Sell',
          'Symbol': 'GLD   270115C00580000',
          'Quantity': '-1',
          'Gross Amount ': '600.00',
          'Commission': '-1.00',
        }),
      ]

      const result = replayIBOptions(normalizeInteractiveBrokersTransactions(rows, 'test-file'), '2025-01-01')

      expect(result[0].type).toBe(TransactionType.OPTIONS_BUY_TO_OPEN)
      expect(result[1].type).toBe(TransactionType.OPTIONS_SELL_TO_CLOSE)
    })

    it.each([
      ['Buy', 'Symbol', 'GLD   250229C00580000', 'expiry'],
      ['Sell', 'Symbol', 'GLD   250620P00000000', 'strike'],
      ['Buy', 'Symbol', 'GLD   250620C0058O000', 'symbol'],
      ['Buy', 'Symbol', 'GLD   250620C0058000', 'symbol'],
      ['Sell', 'Quantity', '-1.5', 'Quantity'],
      ['Buy', 'Quantity', '9007199254740992', 'Quantity'],
      ['Assignment', 'Date', '2025-04-31', 'date'],
      ['Assignment', 'Symbol', '-', 'symbol'],
      ['Assignment', 'Symbol', 'GLD', 'trade side'],
      ['Buy', 'Symbol', 'BRK B 250620C00400000', 'unsupported'],
      ['Assignment', 'Gross Amount ', '1O0', 'Gross Amount'],
      ['Assignment', 'Commission', '-1x', 'Commission'],
    ])('reports invalid %s %s "%s" before replay', (side, field, value, reason) => {
      const row = createIBRow({
        Section: 'Transaction History', RowType: 'Data', Date: '2024-04-16',
        'Transaction Type': side, Symbol: 'GLD   250620C00580000', Quantity: '1',
        'Gross Amount ': '-100', Commission: '-', [field]: value,
      })
      const skipped: SkippedRow[] = []
      expect(normalizeInteractiveBrokersTransactions([row], 'file', skipped)).toEqual([])
      expect(skipped).toMatchObject([{ reason: expect.stringContaining(reason) }])
    })

    it('does not invent a purchase for an assignment with only a share ticker', () => {
      const skipped: SkippedRow[] = []
      const rows = ['-', '58000'].map(amount => createIBRow({
        Section: 'Transaction History', RowType: 'Data', Date: '2024-06-20',
        'Transaction Type': 'Assignment', Symbol: 'GLD', Quantity: '-100', 'Gross Amount ': amount,
      }))
      expect(normalizeInteractiveBrokersTransactions(rows, 'f', skipped)).toEqual([])
      expect(skipped).toHaveLength(2)
      for (const row of skipped) expect(row.reason).toContain('trade side')
    })

    it('allows leap-day contracts, signed assignments without proceeds and fractional shares', () => {
      const base = { Section: 'Transaction History', RowType: 'Data', Date: '2024-02-12', Commission: '-' }
      const rows = [
        createIBRow({ ...base, 'Transaction Type': 'Assignment', Symbol: 'GOOGL1240229P00000500', Quantity: '-2', 'Gross Amount ': '-' }),
        createIBRow({ ...base, 'Transaction Type': 'Buy', Symbol: 'GOOGL', Quantity: '0.25', 'Gross Amount ': '-10' }),
      ]
      expect(normalizeInteractiveBrokersTransactions(rows, 'file')).toMatchObject([
        { type: 'OPTIONS_ASSIGNED', expiration_date: '2024-02-29', strike_price: 0.5, quantity: 2, total: null },
        { type: 'BUY', quantity: 0.25 },
      ])
    })

    it('should classify Assignment as OPTIONS_ASSIGNED regardless of position', () => {
      const rows = [
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2024-01-10',
          'Account': 'U1234567',
          'Transaction Type': 'Sell',
          'Symbol': 'GLD   240115C00580000',
          'Quantity': '-1',
          'Gross Amount ': '100.00',
          'Commission': '-1.00',
        }),
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2024-01-15',
          'Account': 'U1234567',
          'Transaction Type': 'Assignment',
          'Symbol': 'GLD   240115C00580000',
          'Quantity': '1',
          'Gross Amount ': '-580.00',
          'Commission': '-',
        }),
      ]

      const result = replayIBOptions(normalizeInteractiveBrokersTransactions(rows, 'test-file'), '2025-01-01')

      expect(result[1].type).toBe(TransactionType.OPTIONS_ASSIGNED)
    })

    it('should return null for options row with unparseable quantity (not misclassify as SELL)', () => {
      const rows = [
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2024-01-10',
          'Account': 'U1234567',
          'Transaction Type': 'Buy',
          'Symbol': 'GLD   270115C00580000',
          'Quantity': '-',
          'Gross Amount ': '-500.00',
          'Commission': '-1.00',
        }),
      ]

      const result = replayIBOptions(normalizeInteractiveBrokersTransactions(rows, 'test-file'), '2025-01-01')

      expect(result).toHaveLength(0)
    })
  })

  describe('Synthetic OPTIONS_EXPIRED injection', () => {
    it('should inject OPTIONS_EXPIRED for long position with past expiration', () => {
      const rows = [
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2023-06-01',
          'Account': 'U1234567',
          'Transaction Type': 'Buy',
          'Symbol': 'GLD   230915C00200000',
          'Quantity': '1',
          'Gross Amount ': '-100.00',
          'Commission': '-1.00',
        }),
      ]

      const result = replayIBOptions(normalizeInteractiveBrokersTransactions(rows, 'test-file'), '2024-01-01')

      expect(result).toHaveLength(2)
      const expired = result.find(t => t.type === TransactionType.OPTIONS_EXPIRED)
      expect(expired).toBeDefined()
      expect(expired).toMatchObject({
        date: '2023-09-15',
        quantity: -1, // negative qty for long position (disposal)
        price: 0,
        total: 0,
        underlying_symbol: 'GLD',
        option_type: 'CALL',
        strike_price: 200,
        expiration_date: '2023-09-15',
      })
    })

    it('should inject OPTIONS_EXPIRED with positive qty for short position past expiration', () => {
      const rows = [
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2023-06-01',
          'Account': 'U1234567',
          'Transaction Type': 'Sell',
          'Symbol': 'GLD   230915C00200000',
          'Quantity': '-1',
          'Gross Amount ': '100.00',
          'Commission': '-1.00',
        }),
      ]

      const result = replayIBOptions(normalizeInteractiveBrokersTransactions(rows, 'test-file'), '2024-01-01')

      expect(result).toHaveLength(2)
      const expired = result.find(t => t.type === TransactionType.OPTIONS_EXPIRED)
      expect(expired).toMatchObject({
        quantity: 1, // positive qty for short position (acquisition to close out)
      })
    })

    it('should NOT inject OPTIONS_EXPIRED for positions fully closed before expiration', () => {
      const rows = [
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2023-06-01',
          'Account': 'U1234567',
          'Transaction Type': 'Buy',
          'Symbol': 'GLD   230915C00200000',
          'Quantity': '1',
          'Gross Amount ': '-100.00',
          'Commission': '-1.00',
        }),
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2023-08-01',
          'Account': 'U1234567',
          'Transaction Type': 'Sell',
          'Symbol': 'GLD   230915C00200000',
          'Quantity': '-1',
          'Gross Amount ': '150.00',
          'Commission': '-1.00',
        }),
      ]

      const result = replayIBOptions(normalizeInteractiveBrokersTransactions(rows, 'test-file'), '2024-01-01')

      expect(result).toHaveLength(2)
      expect(result.some(t => t.type === TransactionType.OPTIONS_EXPIRED)).toBe(false)
    })

    it('should NOT inject OPTIONS_EXPIRED for positions with expiration in the future', () => {
      const rows = [
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2024-06-01',
          'Account': 'U1234567',
          'Transaction Type': 'Buy',
          'Symbol': 'GLD   270915C00200000',
          'Quantity': '1',
          'Gross Amount ': '-100.00',
          'Commission': '-1.00',
        }),
      ]

      const result = replayIBOptions(normalizeInteractiveBrokersTransactions(rows, 'test-file'), '2025-01-01')

      expect(result).toHaveLength(1)
      expect(result.some(t => t.type === TransactionType.OPTIONS_EXPIRED)).toBe(false)
    })

    it('should use the referenceDate parameter for deterministic expiration checks', () => {
      const rows = [
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2023-06-01',
          'Account': 'U1234567',
          'Transaction Type': 'Buy',
          'Symbol': 'GLD   240115C00200000',
          'Quantity': '1',
          'Gross Amount ': '-100.00',
          'Commission': '-1.00',
        }),
      ]

      // Reference date before expiration — no synthetic row
      const beforeExp = replayIBOptions(normalizeInteractiveBrokersTransactions(rows, 'test-file'), '2023-12-31')
      expect(beforeExp.some(t => t.type === TransactionType.OPTIONS_EXPIRED)).toBe(false)

      // Reference date after expiration — synthetic row injected
      const afterExp = replayIBOptions(normalizeInteractiveBrokersTransactions(rows, 'test-file'), '2024-02-01')
      expect(afterExp.some(t => t.type === TransactionType.OPTIONS_EXPIRED)).toBe(true)
    })

    it('should skip symbols that are just dashes', () => {
      const rows = [
        createIBRow({
          'Section': 'Transaction History',
          'RowType': 'Data',
          'Date': '2025-03-22',
          'Account': 'U1234567',
          'Description': 'Electronic Fund Transfer',
          'Transaction Type': 'Buy', // Fake buy with no symbol
          'Symbol': '-',
          'Quantity': '100',
          'Price': '100',
          'Gross Amount ': '10000',
          'Commission': '-',
          'Net Amount': '10000',
        }),
      ]

      const result = normalizeInteractiveBrokersTransactions(rows, 'test-file')

      expect(result).toHaveLength(0) // "-" is not a valid symbol
    })
  })

  describe('preprocessInteractiveBrokersCSV', () => {
    it('should pad Summary rows to match the legacy 10-field Transaction History header', () => {
      // Older IB exports: 10 TH fields → 12 total after Section,RowType prepend
      const csv = [
        'Statement,Header,Field Name,Field Value',
        'Statement,Data,Title,Transaction History',
        'Summary,Header,Field Name,Field Value',
        'Summary,Data,Base Currency,GBP',
        'Transaction History,Header,Date,Account,Description,Transaction Type,Symbol,Quantity,Price,Gross Amount ,Commission,Net Amount',
        'Transaction History,Data,2024-09-27,U1234567,VANG,Buy,VUSD,100.0,108.75,-8132.00,-4.49,-8136.49',
      ].join('\n')

      const out = preprocessInteractiveBrokersCSV(csv)
      const lines = out.split('\n')

      const headerFields = lines[0].split(',').length
      const summaryLine = lines.find(l => l.startsWith('Summary,Data'))!
      expect(headerFields).toBe(12)
      expect(summaryLine.split(',').length).toBe(headerFields)
    })

    it('should pad Summary rows to match the new 11-field Transaction History header', () => {
      // Newer IB exports add an extra TH field (e.g. Code) → 13 total after prepend
      const csv = [
        'Statement,Header,Field Name,Field Value',
        'Statement,Data,Title,Transaction History',
        'Summary,Header,Field Name,Field Value',
        'Summary,Data,Base Currency,GBP',
        'Transaction History,Header,Date,Account,Description,Transaction Type,Symbol,Quantity,Price,Gross Amount ,Commission,Net Amount,Code',
        'Transaction History,Data,2024-09-27,U1234567,VANG,Buy,VUSD,100.0,108.75,-8132.00,-4.49,-8136.49,O',
      ].join('\n')

      const out = preprocessInteractiveBrokersCSV(csv)
      const lines = out.split('\n')

      const headerFields = lines[0].split(',').length
      const summaryLine = lines.find(l => l.startsWith('Summary,Data'))!
      expect(headerFields).toBe(13)
      expect(summaryLine.split(',').length).toBe(headerFields)
    })
  })
})

describe('preprocessInteractiveBrokersCSV - line endings', () => {
  it('reads exports with Windows (CRLF) line endings', () => {
    const lines = [
      'Statement,Header,Field Name,Field Value',
      'Summary,Header,Field Name,Field Value',
      'Summary,Data,Base Currency,GBP',
      'Transaction History,Header,Date,Account,Description,Transaction Type,Symbol,Quantity,Price,Gross Amount ,Commission,Net Amount',
      'Transaction History,Data,2024-09-27,U1234567,VANG,Buy,VUSD,100.0,108.75,-8132.00,-4.49,-8136.49',
    ]

    const crlf = preprocessInteractiveBrokersCSV(lines.join('\r\n'))
    const lf = preprocessInteractiveBrokersCSV(lines.join('\n'))

    expect(crlf).toBe(lf)
    expect(crlf).toContain('VUSD')
  })
})
