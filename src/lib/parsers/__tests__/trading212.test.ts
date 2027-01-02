import { describe, it, expect } from 'vitest'
import { normalizeTrading212Transactions } from '../trading212'
import { TransactionType } from '../../../types/transaction'
import type { SkippedRow } from '../../../types/brokerDefinition'

describe('Trading 212 Parser', () => {
  describe('normalizeTrading212Transactions', () => {
    it('should normalize a Market buy transaction', () => {
      const rows = [
        {
          'Action': 'Market buy',
          'Time': '2025-09-09 07:03:13',
          'ISIN': 'IE00BK5BQT80',
          'Ticker': 'VWRP',
          'Name': 'Vanguard FTSE All-World (Acc)',
          'No. of shares': '42.2654268800',
          'Price / share': '118.3000000000',
          'Currency (Price / share)': 'GBP',
          'Exchange rate': '1.00000000',
          'Currency (Result)': 'GBP',
          'Total': '5000.00',
          'Currency (Total)': 'GBP',
          'Withholding tax': '',
          'Currency (Withholding tax)': '',
          'Transaction fee': '',
          'Currency (Transaction fee)': '',
          'Currency conversion fee': '',
          'Currency (Currency conversion fee)': '',
          'Notes': '',
          'ID': 'EOF38462075394',
        },
      ]

      const result = normalizeTrading212Transactions(rows, 'test-file')
      expect(result[0].isin).toBe('IE00BK5BQT80')

      expect(result).toHaveLength(1)
      expect(result[0]).toMatchObject({
        id: 'test-file-1',
        source: 'Trading 212',
        symbol: 'VWRP',
        name: 'Vanguard FTSE All-World (Acc)',
        date: '2025-09-09',
        type: TransactionType.BUY,
        quantity: 42.2654268800,
        price: 118.30,
        currency: 'GBP',
        total: 42.2654268800 * 118.30, // Calculated from price × quantity
      })
    })

    it('should normalize a buy transaction from the newer Trading 212 export format', () => {
      const rows = [
        {
          'Action': 'Market buy',
          'Time (UTC)': '2025-07-16 08:39:58+00:00',
          'Ticker': 'RR',
          'Name': 'Rolls-Royce',
          'No. of shares': '25.9686809800',
          'Price / share': '996.2000000000',
          'Currency (Price / share)': 'GBX',
          'Total': '260.00',
          'Currency (Total)': 'GBP',
          'Stamp duty reserve tax': '1.30',
          'Currency (Stamp duty reserve tax)': 'GBP',
          'Currency conversion fee': '',
          'Currency (Currency conversion fee)': '',
          'Notes': '',
          'ID': 'EOF35712623564',
        },
      ]

      const result = normalizeTrading212Transactions(rows, 'test-file')

      expect(result).toHaveLength(1)
      expect(result[0]).toMatchObject({
        id: 'test-file-1',
        source: 'Trading 212',
        symbol: 'RR',
        name: 'Rolls-Royce',
        date: '2025-07-16',
        type: TransactionType.BUY,
        quantity: 25.9686809800,
        price: 9.962,
        currency: 'GBP',
        total: 25.9686809800 * 9.962,
        fee: 1.3,
      })
    })

    it('should sum concurrent fee columns instead of dropping one', () => {
      const rows = [
        {
          'Action': 'Market buy',
          'Time (UTC)': '2025-07-16 08:39:58+00:00',
          'Ticker': 'RR',
          'Name': 'Rolls-Royce',
          'No. of shares': '100',
          'Price / share': '996.2000000000',
          'Currency (Price / share)': 'GBX',
          'Total': '1002.98',
          'Currency (Total)': 'GBP',
          'Transaction fee': '0.50',
          'Currency (Transaction fee)': 'GBP',
          'Stamp duty reserve tax': '5.00',
          'Currency (Stamp duty reserve tax)': 'GBP',
          'Currency conversion fee': '1.30',
          'Currency (Currency conversion fee)': 'GBP',
        },
      ]

      const result = normalizeTrading212Transactions(rows, 'test-file')

      expect(result).toHaveLength(1)
      // 0.50 transaction fee + 5.00 SDRT + 1.30 conversion fee
      expect(result[0].fee).toBeCloseTo(6.8, 10)
      // GBX quotes normalise to GBP, so the GBP fees are in the row's currency
      expect(result[0].currency).toBe('GBP')
      expect(result[0].fee_currency).toBeUndefined()
    })

    describe('fee currency', () => {
      /** A USD buy in a GBP account */
      const usdBuy = (fees: Record<string, string>) => ({
        'Action': 'Market buy',
        'Time (UTC)': '2024-02-01 14:05:09+00:00',
        'Ticker': 'ACME',
        'No. of shares': '4',
        'Price / share': '25.00',
        'Currency (Price / share)': 'USD',
        'Exchange rate': '1.25',
        'Total': '81.20',
        'Currency (Total)': 'GBP',
        ...fees,
      })

      it('records a GBP fee on a USD trade as GBP', () => {
        const [tx] = normalizeTrading212Transactions([
          usdBuy({ 'Currency conversion fee': '1.20', 'Currency (Currency conversion fee)': 'GBP' }),
        ], 'test-file')

        expect(tx.currency).toBe('USD')
        expect(tx.total).toBe(100)
        expect(tx.fee).toBe(1.2)
        expect(tx.fee_currency).toBe('GBP')
      })

      it('takes a fee without its own currency column to be in the Total currency', () => {
        const [tx] = normalizeTrading212Transactions([
          usdBuy({ 'Transaction fee': '0.80' }),
        ], 'test-file')

        expect(tx.fee).toBe(0.8)
        expect(tx.fee_currency).toBe('GBP')
      })

      it('leaves fee_currency out when the fee is in the price currency', () => {
        const [tx] = normalizeTrading212Transactions([
          usdBuy({ 'Currency (Total)': 'USD', 'Transaction fee': '0.80', 'Currency (Transaction fee)': 'USD' }),
        ], 'test-file')

        expect(tx.fee).toBe(0.8)
        expect(tx.fee_currency).toBeUndefined()
      })

      it('normalises a GBX fee to GBP', () => {
        const [tx] = normalizeTrading212Transactions([
          usdBuy({ 'Stamp duty reserve tax': '50', 'Currency (Stamp duty reserve tax)': 'GBX' }),
        ], 'test-file')

        expect(tx.fee).toBe(0.5)
        expect(tx.fee_currency).toBe('GBP')
      })

      it('skips and reports a row with fees in more than one currency rather than adding them up', () => {
        const skipped: SkippedRow[] = []
        const result = normalizeTrading212Transactions([
          usdBuy({ 'Currency conversion fee': '1.20', 'Currency (Currency conversion fee)': 'GBP' }),
          usdBuy({
            'Transaction fee': '0.40',
            'Currency (Transaction fee)': 'EUR',
            'Currency conversion fee': '1.20',
            'Currency (Currency conversion fee)': 'GBP',
          }),
        ], 'test-file', skipped)

        // The first row is kept with its own ID; the second is reported by its spreadsheet row
        expect(result.map(tx => tx.id)).toEqual(['test-file-1'])
        expect(skipped).toEqual([{
          row: 3,
          reason: "fees in more than one currency (EUR and GBP) aren't supported; " +
            'add this trade to a Generic CSV with the fee converted to one currency',
        }])
      })
    })

    it('should normalize a Limit sell transaction', () => {
      const rows = [
        {
          'Action': 'Limit sell',
          'Time': '2025-09-15 14:30:00',
          'ISIN': 'US0378331005',
          'Ticker': 'AAPL',
          'Name': 'Apple Inc.',
          'No. of shares': '10.00',
          'Price / share': '175.50',
          'Currency (Price / share)': 'USD',
          'Exchange rate': '0.77',
          'Currency (Result)': 'GBP',
          'Total': '1351.35',
          'Currency (Total)': 'GBP',
          'Withholding tax': '',
          'Currency (Withholding tax)': '',
          'Transaction fee': '0.50',
          'Currency (Transaction fee)': 'GBP',
          'Currency conversion fee': '0.15',
          'Currency (Currency conversion fee)': 'GBP',
          'Notes': '',
          'ID': 'TEST123',
        },
      ]

      const result = normalizeTrading212Transactions(rows, 'test-file')

      expect(result).toHaveLength(1)
      expect(result[0].type).toBe(TransactionType.SELL)
      expect(result[0].quantity).toBe(10)
      expect(result[0].price).toBe(175.50)
      expect(result[0].currency).toBe('USD') // Price currency, not result currency
      expect(result[0].total).toBe(1755.00) // 10 × 175.50 in USD
      expect(result[0].fee).toBe(0.65) // 0.50 + 0.15
    })

    it('should normalize dividend transactions', () => {
      const rows = [
        {
          'Action': 'Dividend',
          'Time': '2025-09-20 10:00:00',
          'ISIN': 'US0378331005',
          'Ticker': 'AAPL',
          'Name': 'Apple Inc.',
          'No. of shares': '',
          'Price / share': '',
          'Currency (Price / share)': '',
          'Exchange rate': '0.77',
          'Currency (Result)': 'GBP',
          'Total': '15.75',
          'Currency (Total)': 'GBP',
          'Withholding tax': '2.36',
          'Currency (Withholding tax)': 'GBP',
          'Transaction fee': '',
          'Currency (Transaction fee)': '',
          'Currency conversion fee': '',
          'Currency (Currency conversion fee)': '',
          'Notes': '',
          'ID': 'DIV123',
        },
      ]

      const result = normalizeTrading212Transactions(rows, 'test-file')

      expect(result).toHaveLength(1)
      expect(result[0].type).toBe(TransactionType.DIVIDEND)
      expect(result[0].quantity).toBeNull()
      expect(result[0].price).toBeNull()
      expect(result[0].total).toBe(15.75) // Uses CSV total for dividends (net amount)
      // SA106 fields: grossDividend = net + withholding, withholdingTax = tax withheld
      expect(result[0].grossDividend).toBe(18.11) // 15.75 + 2.36
      expect(result[0].withholdingTax).toBe(2.36)
      expect(result[0].notes).toContain('Gross: 18.11 GBP')
      expect(result[0].notes).toContain('Tax withheld: 2.36 GBP')
    })

    it('should use the Total currency, not the price currency, for a dividend paid in a different currency', () => {
      // Trading 212 can quote a dividend's per-share price in the security's
      // listing currency (USD for AAPL) while crediting the account in the
      // account's base currency (GBP) via Exchange rate - so `Currency (Total)`
      // and `Currency (Price / share)` can legitimately differ.
      const rows = [
        {
          'Action': 'Dividend',
          'Time': '2025-09-20 10:00:00',
          'ISIN': 'US0378331005',
          'Ticker': 'AAPL',
          'Name': 'Apple Inc.',
          'No. of shares': '10.0000000000',
          'Price / share': '0.2400000000',
          'Currency (Price / share)': 'USD',
          'Exchange rate': '0.79',
          'Currency (Result)': 'GBP',
          'Total': '1.61',
          'Currency (Total)': 'GBP',
          'Withholding tax': '0.36',
          'Currency (Withholding tax)': 'USD',
          'Transaction fee': '',
          'Currency (Transaction fee)': '',
          'Currency conversion fee': '',
          'Currency (Currency conversion fee)': '',
          'Notes': '',
          'ID': 'DIV-FX',
        },
      ]

      const result = normalizeTrading212Transactions(rows, 'test-file')

      expect(result).toHaveLength(1)
      expect(result[0].type).toBe(TransactionType.DIVIDEND)
      // `total` (and the SA106 fields derived from it) come from the CSV
      // `Total` column, so `currency` must match `Currency (Total)` - not
      // `Currency (Price / share)` - otherwise FX enrichment would apply a
      // USD->GBP rate to a value that is already in GBP.
      expect(result[0].currency).toBe('GBP')
      expect(result[0].total).toBe(1.61)
      // Withholding tax (0.36 USD) is converted to the transaction currency
      // (GBP) via the CSV Exchange rate (0.79) before being combined with
      // `total` - summing 0.36 and 1.61 as if both were GBP would overstate
      // the gross dividend and the tax withheld.
      expect(result[0].withholdingTax).toBeCloseTo(0.2844, 10) // 0.36 × 0.79
      expect(result[0].grossDividend).toBeCloseTo(1.8944, 10) // 1.61 + 0.2844
    })

    const dividend = {
      Action: 'Dividend', Time: '2024-05-01', Ticker: 'ABC', Total: '85',
      'Currency (Total)': 'GBP', 'Withholding tax': '15', 'Currency (Withholding tax)': 'USD',
      'Currency (Price / share)': 'USD', 'Exchange rate': '0.8', 'No. of shares': '10', 'Price / share': '12.125',
    }

    it.each(['', '0', '-1', '0.8X', '1e400'])('reports missing or invalid cross-currency exchange rate "%s"', rate => {
      const skipped: SkippedRow[] = []
      expect(normalizeTrading212Transactions([{ ...dividend, 'Exchange rate': rate }], 'f', skipped)).toEqual([])
      expect(skipped).toMatchObject([{ row: 2, reason: expect.stringContaining('Exchange rate') }])
    })

    it('checks both exchange-rate conventions against the credited amount', () => {
      const skipped: SkippedRow[] = []
      const rows = [
        dividend, { ...dividend, 'Exchange rate': '1.25' },
        { ...dividend, 'Exchange rate': '1.27' },
        { ...dividend, 'No. of shares': '' },
        { ...dividend, 'Price / share': '1.50', Total: '0' },
        { ...dividend, 'Currency (Total)': 'GBX', Total: '8500', 'Currency (Withholding tax)': 'GBP' },
      ]
      expect(normalizeTrading212Transactions(rows, 'f', skipped)).toMatchObject([
        { grossDividend: 97, withholdingTax: 12 }, { grossDividend: 97, withholdingTax: 12 },
        { grossDividend: 100, withholdingTax: 15, currency: 'GBP', total: 85 },
      ])
      expect(skipped.map(row => row.row)).toEqual([4, 5, 6])
    })

    it('rejects broken income fields and missing dates while retaining valid rows', () => {
      const skipped: SkippedRow[] = []
      expect(normalizeTrading212Transactions([
        { ...dividend, Total: '8S' }, { ...dividend, 'Withholding tax': '1O' },
        { Action: 'Interest on cash', Time: '2024-06-01', Total: '' },
        { ...dividend, Time: '' }, { ...dividend, Action: '' },
        { ...dividend, 'Currency (Withholding tax)': 'EUR' },
        dividend,
      ], 'f', skipped)).toMatchObject([{ total: 85, grossDividend: 97, withholdingTax: 12 }])
      expect(skipped.map(row => row.row)).toEqual([2, 3, 4, 5, 6, 7])
    })

    it('needs no FX rate for zero tax or sterling tax in pence and preserves interest withholding', () => {
      const base = { ...dividend, 'Exchange rate': '' }
      expect(normalizeTrading212Transactions([
        { ...base, 'Withholding tax': '0' },
        { ...base, 'Currency (Withholding tax)': 'GBX', 'Withholding tax': '125' },
        { ...base, Action: 'Interest on cash', 'Currency (Withholding tax)': 'gbp' },
      ], 'f')).toMatchObject([
        { grossDividend: 85, withholdingTax: 0 }, { grossDividend: 86.25, withholdingTax: 1.25 },
        { type: 'INTEREST', total: 85, withholdingTax: 15 },
      ])
    })

    it('should normalize deposit transactions', () => {
      const rows = [
        {
          'Action': 'Deposit',
          'Time': '2025-09-08 22:11:02',
          'ISIN': '',
          'Ticker': '',
          'Name': '',
          'No. of shares': '',
          'Price / share': '',
          'Currency (Price / share)': '',
          'Exchange rate': '',
          'Currency (Result)': 'GBP',
          'Total': '5000.00',
          'Currency (Total)': 'GBP',
          'Withholding tax': '',
          'Currency (Withholding tax)': '',
          'Transaction fee': '',
          'Currency (Transaction fee)': '',
          'Currency conversion fee': '',
          'Currency (Currency conversion fee)': '',
          'Notes': 'Transaction ID: e980e691-68e6-4b3a-96c0-5c3eb860cf66',
          'ID': '49c5d111-d61c-447c-895c-f2bf602d61ec',
        },
      ]

      const result = normalizeTrading212Transactions(rows, 'test-file')

      expect(result).toHaveLength(1)
      expect(result[0].type).toBe(TransactionType.TRANSFER)
      expect(result[0].symbol).toBe('')
      expect(result[0].total).toBe(5000.00) // Uses CSV total for deposits
      expect(result[0].currency).toBe('GBP')
      expect(result[0].notes).toContain('Transaction ID:')
    })

    it('should normalize interest on cash transactions', () => {
      const rows = [
        {
          'Action': 'Interest on cash',
          'Time': '2025-09-30 23:59:59',
          'ISIN': '',
          'Ticker': '',
          'Name': '',
          'No. of shares': '',
          'Price / share': '',
          'Currency (Price / share)': '',
          'Exchange rate': '',
          'Currency (Result)': 'GBP',
          'Total': '1.25',
          'Currency (Total)': 'GBP',
          'Withholding tax': '',
          'Currency (Withholding tax)': '',
          'Transaction fee': '',
          'Currency (Transaction fee)': '',
          'Currency conversion fee': '',
          'Currency (Currency conversion fee)': '',
          'Notes': '',
          'ID': 'INT123',
        },
      ]

      const result = normalizeTrading212Transactions(rows, 'test-file')

      expect(result).toHaveLength(1)
      expect(result[0].type).toBe(TransactionType.INTEREST)
      expect(result[0].total).toBe(1.25) // Uses CSV total for interest
      expect(result[0].currency).toBe('GBP')
    })

    it('should handle empty rows correctly', () => {
      const rows = [
        {
          'Action': '',
          'Time': '',
          'ISIN': '',
          'Ticker': '',
          'Name': '',
          'No. of shares': '',
          'Price / share': '',
          'Currency (Price / share)': '',
          'Exchange rate': '',
          'Currency (Result)': '',
          'Total': '',
          'Currency (Total)': '',
          'Withholding tax': '',
          'Currency (Withholding tax)': '',
          'Transaction fee': '',
          'Currency (Transaction fee)': '',
          'Currency conversion fee': '',
          'Currency (Currency conversion fee)': '',
          'Notes': '',
          'ID': '',
        },
      ]

      const result = normalizeTrading212Transactions(rows, 'test-file')

      expect(result).toHaveLength(0)
    })

    it('should process multiple transactions with sequential IDs', () => {
      const rows = [
        {
          'Action': 'Market buy',
          'Time': '2025-09-09 07:03:13',
          'ISIN': 'IE00BK5BQT80',
          'Ticker': 'VWRP',
          'Name': 'Vanguard FTSE All-World (Acc)',
          'No. of shares': '42.27',
          'Price / share': '118.30',
          'Currency (Price / share)': 'GBP',
          'Exchange rate': '1.00',
          'Currency (Result)': 'GBP',
          'Total': '5000.00',
          'Currency (Total)': 'GBP',
          'Withholding tax': '',
          'Currency (Withholding tax)': '',
          'Transaction fee': '',
          'Currency (Transaction fee)': '',
          'Currency conversion fee': '',
          'Currency (Currency conversion fee)': '',
          'Notes': '',
          'ID': 'TX1',
        },
        {
          'Action': 'Market buy',
          'Time': '2025-09-30 07:00:34',
          'ISIN': 'IE00BK5BQT80',
          'Ticker': 'VWRP',
          'Name': 'Vanguard FTSE All-World (Acc)',
          'No. of shares': '82.09',
          'Price / share': '121.82',
          'Currency (Price / share)': 'GBP',
          'Exchange rate': '1.00',
          'Currency (Result)': 'GBP',
          'Total': '10000.00',
          'Currency (Total)': 'GBP',
          'Withholding tax': '',
          'Currency (Withholding tax)': '',
          'Transaction fee': '',
          'Currency (Transaction fee)': '',
          'Currency conversion fee': '',
          'Currency (Currency conversion fee)': '',
          'Notes': '',
          'ID': 'TX2',
        },
      ]

      const result = normalizeTrading212Transactions(rows, 'test-file')

      expect(result).toHaveLength(2)
      expect(result[0].id).toBe('test-file-1')
      expect(result[1].id).toBe('test-file-2')
    })

    it('should handle transactions with only transaction fee', () => {
      const rows = [
        {
          'Action': 'Market sell',
          'Time': '2025-09-15 14:30:00',
          'ISIN': 'US0378331005',
          'Ticker': 'AAPL',
          'Name': 'Apple Inc.',
          'No. of shares': '5.00',
          'Price / share': '175.00',
          'Currency (Price / share)': 'USD',
          'Exchange rate': '0.77',
          'Currency (Result)': 'GBP',
          'Total': '673.75',
          'Currency (Total)': 'GBP',
          'Withholding tax': '',
          'Currency (Withholding tax)': '',
          'Transaction fee': '0.50',
          'Currency (Transaction fee)': 'GBP',
          'Currency conversion fee': '',
          'Currency (Currency conversion fee)': '',
          'Notes': '',
          'ID': 'SELL1',
        },
      ]

      const result = normalizeTrading212Transactions(rows, 'test-file')

      expect(result).toHaveLength(1)
      expect(result[0].fee).toBe(0.50)
    })

    it('should handle transactions with only currency conversion fee', () => {
      const rows = [
        {
          'Action': 'Market buy',
          'Time': '2025-09-15 14:30:00',
          'ISIN': 'US0378331005',
          'Ticker': 'AAPL',
          'Name': 'Apple Inc.',
          'No. of shares': '5.00',
          'Price / share': '175.00',
          'Currency (Price / share)': 'USD',
          'Exchange rate': '0.77',
          'Currency (Result)': 'GBP',
          'Total': '673.75',
          'Currency (Total)': 'GBP',
          'Withholding tax': '',
          'Currency (Withholding tax)': '',
          'Transaction fee': '',
          'Currency (Transaction fee)': '',
          'Currency conversion fee': '0.15',
          'Currency (Currency conversion fee)': 'GBP',
          'Notes': '',
          'ID': 'BUY1',
        },
      ]

      const result = normalizeTrading212Transactions(rows, 'test-file')

      expect(result).toHaveLength(1)
      expect(result[0].fee).toBe(0.15)
    })

    it('should handle Stop buy transactions', () => {
      const rows = [
        {
          'Action': 'Stop buy',
          'Time': '2024-03-01 09:00:00',
          'ISIN': 'US0378331005',
          'Ticker': 'AAPL',
          'Name': 'Apple Inc.',
          'No. of shares': '5.00',
          'Price / share': '170.00',
          'Currency (Price / share)': 'USD',
          'Exchange rate': '0.79',
          'Currency (Result)': 'GBP',
          'Total': '673.75',
          'Currency (Total)': 'GBP',
          'Withholding tax': '',
          'Currency (Withholding tax)': '',
          'Transaction fee': '',
          'Currency (Transaction fee)': '',
          'Currency conversion fee': '',
          'Currency (Currency conversion fee)': '',
          'Notes': '',
          'ID': 'STOP1',
        },
      ]

      const result = normalizeTrading212Transactions(rows, 'test-file')

      expect(result).toHaveLength(1)
      expect(result[0].type).toBe(TransactionType.BUY)
      expect(result[0].currency).toBe('USD')
    })

    it('should handle dividend with parentheses in action name', () => {
      const rows = [
        {
          'Action': 'Dividend (Ordinary)',
          'Time': '2024-03-15 08:00:00',
          'ISIN': 'US0378331005',
          'Ticker': 'AAPL',
          'Name': 'Apple Inc.',
          'No. of shares': '',
          'Price / share': '',
          'Currency (Price / share)': '',
          'Exchange rate': '0.77',
          'Currency (Result)': 'GBP',
          'Total': '18.50',
          'Currency (Total)': 'GBP',
          'Withholding tax': '',
          'Currency (Withholding tax)': '',
          'Transaction fee': '',
          'Currency (Transaction fee)': '',
          'Currency conversion fee': '',
          'Currency (Currency conversion fee)': '',
          'Notes': '',
          'ID': 'DIV-ORD',
        },
      ]

      const result = normalizeTrading212Transactions(rows, 'test-file')

      expect(result).toHaveLength(1)
      expect(result[0].type).toBe(TransactionType.DIVIDEND)
      expect(result[0].total).toBe(18.50)
    })

    it('should handle Lending interest', () => {
      const rows = [
        {
          'Action': 'Lending interest',
          'Time': '2024-03-31 23:59:59',
          'ISIN': '',
          'Ticker': '',
          'Name': '',
          'No. of shares': '',
          'Price / share': '',
          'Currency (Price / share)': '',
          'Exchange rate': '',
          'Currency (Result)': 'GBP',
          'Total': '0.50',
          'Currency (Total)': 'GBP',
          'Withholding tax': '',
          'Currency (Withholding tax)': '',
          'Transaction fee': '',
          'Currency (Transaction fee)': '',
          'Currency conversion fee': '',
          'Currency (Currency conversion fee)': '',
          'Notes': '',
          'ID': 'LEND-INT',
        },
      ]

      const result = normalizeTrading212Transactions(rows, 'test-file')

      expect(result).toHaveLength(1)
      expect(result[0].type).toBe(TransactionType.INTEREST)
    })

    it('should handle Stock split as STOCK_SPLIT type', () => {
      const rows = [
        {
          'Action': 'Stock Split',
          'Time': '2024-04-01 09:00:00',
          'ISIN': 'US0378331005',
          'Ticker': 'AAPL',
          'Name': 'Apple Inc.',
          'No. of shares': '10.00',
          'Price / share': '',
          'Currency (Price / share)': '',
          'Exchange rate': '',
          'Currency (Result)': 'GBP',
          'Total': '',
          'Currency (Total)': 'GBP',
          'Withholding tax': '',
          'Currency (Withholding tax)': '',
          'Transaction fee': '',
          'Currency (Transaction fee)': '',
          'Currency conversion fee': '',
          'Currency (Currency conversion fee)': '',
          'Notes': '2-for-1 split',
          'ID': 'SPLIT1',
        },
      ]

      const result = normalizeTrading212Transactions(rows, 'test-file')

      expect(result).toHaveLength(1)
      expect(result[0].type).toBe(TransactionType.STOCK_SPLIT)
      expect(result[0].notes).toContain('2-for-1 split')
    })

    it('should handle Result adjustment as FEE type', () => {
      const rows = [
        {
          'Action': 'Result adjustment',
          'Time': '2024-04-15 10:00:00',
          'ISIN': 'US0378331005',
          'Ticker': 'AAPL',
          'Name': 'Apple Inc.',
          'No. of shares': '',
          'Price / share': '',
          'Currency (Price / share)': '',
          'Exchange rate': '',
          'Currency (Result)': 'GBP',
          'Total': '5.00',
          'Currency (Total)': 'GBP',
          'Withholding tax': '',
          'Currency (Withholding tax)': '',
          'Transaction fee': '',
          'Currency (Transaction fee)': '',
          'Currency conversion fee': '',
          'Currency (Currency conversion fee)': '',
          'Notes': 'Tax adjustment',
          'ID': 'ADJ1',
        },
      ]

      const result = normalizeTrading212Transactions(rows, 'test-file')

      expect(result).toHaveLength(1)
      expect(result[0].type).toBe(TransactionType.FEE)
    })

    it('should default to GBP if no currency is specified', () => {
      const rows = [
        {
          'Action': 'Deposit',
          'Time': '2025-09-08 22:11:02',
          'ISIN': '',
          'Ticker': '',
          'Name': '',
          'No. of shares': '',
          'Price / share': '',
          'Currency (Price / share)': '',
          'Exchange rate': '',
          'Currency (Result)': '',
          'Total': '5000.00',
          'Currency (Total)': '',
          'Withholding tax': '',
          'Currency (Withholding tax)': '',
          'Transaction fee': '',
          'Currency (Transaction fee)': '',
          'Currency conversion fee': '',
          'Currency (Currency conversion fee)': '',
          'Notes': '',
          'ID': 'DEP1',
        },
      ]

      const result = normalizeTrading212Transactions(rows, 'test-file')

      expect(result).toHaveLength(1)
      expect(result[0].currency).toBe('GBP')
    })
  })
})

describe('Trading 212 Parser: dates', () => {
  it('skips a row with an impossible date and reports it', () => {
    const skipped: SkippedRow[] = []
    const row = (time: string) => ({
      'Action': 'Market buy', 'Time': time, 'Ticker': 'ACME', 'No. of shares': '5', 'Price / share': '10',
      'Currency (Price / share)': 'GBP', 'Total': '50', 'Currency (Total)': 'GBP',
    })

    const result = normalizeTrading212Transactions([row('2024-02-30 10:00:00'), row('2024-06-10 10:00:00')], 'test-file', skipped)

    expect(result).toHaveLength(1)
    expect(result[0].id).toBe('test-file-2')
    expect(result[0].date).toBe('2024-06-10')
    expect(skipped).toEqual([{ row: 2, reason: 'invalid date "2024-02-30 10:00:00"' }])
  })
})
