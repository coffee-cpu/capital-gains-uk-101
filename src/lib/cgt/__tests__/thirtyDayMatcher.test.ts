import { describe, it, expect } from 'vitest'
import { applyThirtyDayRule } from '../thirtyDayMatcher'
import { EnrichedTransaction } from '../../../types/transaction'

describe('30-Day Matcher', () => {
  describe('applyThirtyDayRule', () => {
    it('should match a sell with a buy within 30 days', () => {
      const transactions: EnrichedTransaction[] = [
        {
          id: 'tx-1',
          source: 'test',
          symbol: 'AAPL',
          name: 'Apple Inc.',
          date: '2023-06-01',
          type: 'SELL',
          quantity: 10,
          price: 180,
          currency: 'USD',
          total: 1800,
          fee: 5,
          notes: null,
          fx_rate: 1.27,
          price_gbp: 141.73,
          value_gbp: 1417.32,
          fee_gbp: 3.94,
          fx_source: 'HMRC',
          fx_error: null,
          tax_year: '2023/24',
        },
        {
          id: 'tx-2',
          source: 'test',
          symbol: 'AAPL',
          name: 'Apple Inc.',
          date: '2023-06-10',
          type: 'BUY',
          quantity: 10,
          price: 185,
          currency: 'USD',
          total: 1850,
          fee: 5,
          notes: null,
          fx_rate: 1.27,
          price_gbp: 145.67,
          value_gbp: 1456.69,
          fee_gbp: 3.94,
          fx_source: 'HMRC',
          fx_error: null,
          tax_year: '2023/24',
        },
      ]

      const matchings = applyThirtyDayRule(transactions, [])

      expect(matchings).toHaveLength(1)
      expect(matchings[0].rule).toBe('30_DAY')
      expect(matchings[0].disposal.id).toBe('tx-1')
      expect(matchings[0].acquisitions[0].transaction.id).toBe('tx-2')
      expect(matchings[0].quantityMatched).toBe(10)
    })

    it('retains a future buy for a later window and skips a partially used day once it passes', () => {
      const trade = (id: string, date: string, type: 'BUY' | 'SELL', quantity: number) => ({
        id, date, type, quantity, symbol: 'ABC', price_gbp: 1, fee_gbp: 0,
      } as EnrichedTransaction)
      const matches = applyThirtyDayRule([
        trade('future', '2024-03-01', 'BUY', 5),
        trade('early', '2024-01-01', 'SELL', 3),
        trade('first', '2024-02-01', 'SELL', 3),
        trade('partial', '2024-02-05', 'BUY', 10),
        trade('second', '2024-02-08', 'SELL', 8),
      ], [])
      expect(matches.map(m => [m.disposal.id, m.acquisitions[0].transaction.id, m.quantityMatched]))
        .toEqual([['first', 'partial', 3], ['second', 'future', 5]])
    })

    it('should not match a buy that occurred chronologically before the sell', () => {
      const transactions: EnrichedTransaction[] = [
        {
          id: 'tx-1',
          source: 'test',
          symbol: 'AAPL',
          name: 'Apple Inc.',
          date: '2023-05-20',
          type: 'BUY',
          quantity: 10,
          price: 180,
          currency: 'USD',
          total: 1800,
          fee: 5,
          notes: null,
          fx_rate: 1.27,
          price_gbp: 141.73,
          value_gbp: 1417.32,
          fee_gbp: 3.94,
          fx_source: 'HMRC',
          fx_error: null,
          tax_year: '2023/24',
        },
        {
          id: 'tx-2',
          source: 'test',
          symbol: 'AAPL',
          name: 'Apple Inc.',
          date: '2023-06-01',
          type: 'SELL',
          quantity: 10,
          price: 185,
          currency: 'USD',
          total: 1850,
          fee: 5,
          notes: null,
          fx_rate: 1.27,
          price_gbp: 145.67,
          value_gbp: 1456.69,
          fee_gbp: 3.94,
          fx_source: 'HMRC',
          fx_error: null,
          tax_year: '2023/24',
        },
      ]

      const matchings = applyThirtyDayRule(transactions, [])

      expect(matchings).toHaveLength(0) // Buy was before sell, not after
    })

    it('should not match a buy on the same day as the sell', () => {
      const transactions: EnrichedTransaction[] = [
        {
          id: 'tx-1',
          source: 'test',
          symbol: 'AAPL',
          name: 'Apple Inc.',
          date: '2023-06-01',
          type: 'SELL',
          quantity: 10,
          price: 180,
          currency: 'USD',
          total: 1800,
          fee: 5,
          notes: null,
          fx_rate: 1.27,
          price_gbp: 141.73,
          value_gbp: 1417.32,
          fee_gbp: 3.94,
          fx_source: 'HMRC',
          fx_error: null,
          tax_year: '2023/24',
        },
        {
          id: 'tx-2',
          source: 'test',
          symbol: 'AAPL',
          name: 'Apple Inc.',
          date: '2023-06-01',
          type: 'BUY',
          quantity: 10,
          price: 185,
          currency: 'USD',
          total: 1850,
          fee: 5,
          notes: null,
          fx_rate: 1.27,
          price_gbp: 145.67,
          value_gbp: 1456.69,
          fee_gbp: 3.94,
          fx_source: 'HMRC',
          fx_error: null,
          tax_year: '2023/24',
        },
      ]

      const matchings = applyThirtyDayRule(transactions, [])

      expect(matchings).toHaveLength(0) // Same day should be handled by same-day rule
    })

    it('should not match a buy more than 30 days after the sell', () => {
      const transactions: EnrichedTransaction[] = [
        {
          id: 'tx-1',
          source: 'test',
          symbol: 'AAPL',
          name: 'Apple Inc.',
          date: '2023-06-01',
          type: 'SELL',
          quantity: 10,
          price: 180,
          currency: 'USD',
          total: 1800,
          fee: 5,
          notes: null,
          fx_rate: 1.27,
          price_gbp: 141.73,
          value_gbp: 1417.32,
          fee_gbp: 3.94,
          fx_source: 'HMRC',
          fx_error: null,
          tax_year: '2023/24',
        },
        {
          id: 'tx-2',
          source: 'test',
          symbol: 'AAPL',
          name: 'Apple Inc.',
          date: '2023-07-05', // 34 days later
          type: 'BUY',
          quantity: 10,
          price: 185,
          currency: 'USD',
          total: 1850,
          fee: 5,
          notes: null,
          fx_rate: 1.27,
          price_gbp: 145.67,
          value_gbp: 1456.69,
          fee_gbp: 3.94,
          fx_source: 'HMRC',
          fx_error: null,
          tax_year: '2023/24',
        },
      ]

      const matchings = applyThirtyDayRule(transactions, [])

      expect(matchings).toHaveLength(0) // Beyond 30-day window
    })

    it('should match exactly on day 30', () => {
      const transactions: EnrichedTransaction[] = [
        {
          id: 'tx-1',
          source: 'test',
          symbol: 'AAPL',
          name: 'Apple Inc.',
          date: '2023-06-01',
          type: 'SELL',
          quantity: 10,
          price: 180,
          currency: 'USD',
          total: 1800,
          fee: 5,
          notes: null,
          fx_rate: 1.27,
          price_gbp: 141.73,
          value_gbp: 1417.32,
          fee_gbp: 3.94,
          fx_source: 'HMRC',
          fx_error: null,
          tax_year: '2023/24',
        },
        {
          id: 'tx-2',
          source: 'test',
          symbol: 'AAPL',
          name: 'Apple Inc.',
          date: '2023-07-01', // Exactly 30 days later
          type: 'BUY',
          quantity: 10,
          price: 185,
          currency: 'USD',
          total: 1850,
          fee: 5,
          notes: null,
          fx_rate: 1.27,
          price_gbp: 145.67,
          value_gbp: 1456.69,
          fee_gbp: 3.94,
          fx_source: 'HMRC',
          fx_error: null,
          tax_year: '2023/24',
        },
      ]

      const matchings = applyThirtyDayRule(transactions, [])

      expect(matchings).toHaveLength(1) // Day 30 is inclusive
    })

    it('should NOT match on day 31', () => {
      const transactions: EnrichedTransaction[] = [
        {
          id: 'tx-1',
          source: 'test',
          symbol: 'AAPL',
          name: 'Apple Inc.',
          date: '2023-06-01',
          type: 'SELL',
          quantity: 10,
          price: 180,
          currency: 'USD',
          total: 1800,
          fee: 5,
          notes: null,
          fx_rate: 1.27,
          price_gbp: 141.73,
          value_gbp: 1417.32,
          fee_gbp: 3.94,
          fx_source: 'HMRC',
          fx_error: null,
          tax_year: '2023/24',
        },
        {
          id: 'tx-2',
          source: 'test',
          symbol: 'AAPL',
          name: 'Apple Inc.',
          date: '2023-07-02', // 31 days later - outside window
          type: 'BUY',
          quantity: 10,
          price: 185,
          currency: 'USD',
          total: 1850,
          fee: 5,
          notes: null,
          fx_rate: 1.27,
          price_gbp: 145.67,
          value_gbp: 1456.69,
          fee_gbp: 3.94,
          fx_source: 'HMRC',
          fx_error: null,
          tax_year: '2023/24',
        },
      ]

      const matchings = applyThirtyDayRule(transactions, [])

      expect(matchings).toHaveLength(0) // Day 31 is outside the 30-day window
    })

    it('should skip quantities already matched by same-day rule', () => {
      const transactions: EnrichedTransaction[] = [
        {
          id: 'tx-1',
          source: 'test',
          symbol: 'AAPL',
          name: 'Apple Inc.',
          date: '2023-06-01',
          type: 'BUY',
          quantity: 5,
          price: 180,
          currency: 'USD',
          total: 900,
          fee: 5,
          notes: null,
          fx_rate: 1.27,
          price_gbp: 141.73,
          value_gbp: 708.66,
          fee_gbp: 3.94,
          fx_source: 'HMRC',
          fx_error: null,
          tax_year: '2023/24',
        },
        {
          id: 'tx-2',
          source: 'test',
          symbol: 'AAPL',
          name: 'Apple Inc.',
          date: '2023-06-01',
          type: 'SELL',
          quantity: 10,
          price: 185,
          currency: 'USD',
          total: 1850,
          fee: 5,
          notes: null,
          fx_rate: 1.27,
          price_gbp: 145.67,
          value_gbp: 1456.69,
          fee_gbp: 3.94,
          fx_source: 'HMRC',
          fx_error: null,
          tax_year: '2023/24',
        },
        {
          id: 'tx-3',
          source: 'test',
          symbol: 'AAPL',
          name: 'Apple Inc.',
          date: '2023-06-15',
          type: 'BUY',
          quantity: 10,
          price: 190,
          currency: 'USD',
          total: 1900,
          fee: 5,
          notes: null,
          fx_rate: 1.27,
          price_gbp: 149.61,
          value_gbp: 1496.06,
          fee_gbp: 3.94,
          fx_source: 'HMRC',
          fx_error: null,
          tax_year: '2023/24',
        },
      ]

      const sameDayMatchings = [
        {
          disposal: transactions[1],
          acquisitions: [
            {
              transaction: transactions[0],
              quantityMatched: 5,
              costBasisGbp: 708.66,
            },
          ],
          rule: 'SAME_DAY' as const,
          quantityMatched: 5,
          totalCostBasisGbp: 708.66,
        },
      ]

      const matchings = applyThirtyDayRule(transactions, sameDayMatchings)

      expect(matchings).toHaveLength(1)
      expect(matchings[0].quantityMatched).toBe(5) // Only 5 remaining after same-day match
    })

    it('should match multiple buys in FIFO order within 30-day window', () => {
      const transactions: EnrichedTransaction[] = [
        {
          id: 'tx-1',
          source: 'test',
          symbol: 'AAPL',
          name: 'Apple Inc.',
          date: '2023-06-01',
          type: 'SELL',
          quantity: 15,
          price: 180,
          currency: 'USD',
          total: 2700,
          fee: 5,
          notes: null,
          fx_rate: 1.27,
          price_gbp: 141.73,
          value_gbp: 2125.98,
          fee_gbp: 3.94,
          fx_source: 'HMRC',
          fx_error: null,
          tax_year: '2023/24',
        },
        {
          id: 'tx-2',
          source: 'test',
          symbol: 'AAPL',
          name: 'Apple Inc.',
          date: '2023-06-10',
          type: 'BUY',
          quantity: 5,
          price: 185,
          currency: 'USD',
          total: 925,
          fee: 5,
          notes: null,
          fx_rate: 1.27,
          price_gbp: 145.67,
          value_gbp: 728.35,
          fee_gbp: 3.94,
          fx_source: 'HMRC',
          fx_error: null,
          tax_year: '2023/24',
        },
        {
          id: 'tx-3',
          source: 'test',
          symbol: 'AAPL',
          name: 'Apple Inc.',
          date: '2023-06-20',
          type: 'BUY',
          quantity: 10,
          price: 190,
          currency: 'USD',
          total: 1900,
          fee: 5,
          notes: null,
          fx_rate: 1.27,
          price_gbp: 149.61,
          value_gbp: 1496.06,
          fee_gbp: 3.94,
          fx_source: 'HMRC',
          fx_error: null,
          tax_year: '2023/24',
        },
      ]

      const matchings = applyThirtyDayRule(transactions, [])

      expect(matchings).toHaveLength(1)
      expect(matchings[0].acquisitions).toHaveLength(2)
      expect(matchings[0].acquisitions[0].transaction.id).toBe('tx-2') // First buy chronologically
      expect(matchings[0].acquisitions[1].transaction.id).toBe('tx-3')
      expect(matchings[0].quantityMatched).toBe(15)
    })

    it('should not double-match BUY shares when multiple SELLs match within 30 days', () => {
      // Scenario: Multiple SELLs on same day trying to match BUYs within 30 days
      // Two SELLs on 2023-06-01 (100 and 50 shares = 150 total)
      // Two BUYs on 2023-06-15 (30 and 90 shares = 120 total)
      // Expected: First SELL matches 100 shares, second SELL only gets remaining 20 shares
      const transactions: EnrichedTransaction[] = [
        {
          id: 'sell-1',
          source: 'test',
          symbol: 'AAPL',
          name: 'Apple Inc.',
          date: '2023-06-01',
          type: 'SELL',
          quantity: 100,
          price: 180,
          currency: 'USD',
          total: 18000,
          fee: 5,
          notes: null,
          fx_rate: 1.27,
          price_gbp: 141.73,
          value_gbp: 14173,
          fee_gbp: 3.94,
          fx_source: 'HMRC',
          fx_error: null,
          tax_year: '2023/24',
        },
        {
          id: 'sell-2',
          source: 'test',
          symbol: 'AAPL',
          name: 'Apple Inc.',
          date: '2023-06-01',
          type: 'SELL',
          quantity: 50,
          price: 180,
          currency: 'USD',
          total: 9000,
          fee: 5,
          notes: null,
          fx_rate: 1.27,
          price_gbp: 141.73,
          value_gbp: 7086.5,
          fee_gbp: 3.94,
          fx_source: 'HMRC',
          fx_error: null,
          tax_year: '2023/24',
        },
        {
          id: 'buy-1',
          source: 'test',
          symbol: 'AAPL',
          name: 'Apple Inc.',
          date: '2023-06-15',
          type: 'BUY',
          quantity: 30,
          price: 185,
          currency: 'USD',
          total: 5550,
          fee: 5,
          notes: null,
          fx_rate: 1.27,
          price_gbp: 145.67,
          value_gbp: 4370.1,
          fee_gbp: 3.94,
          fx_source: 'HMRC',
          fx_error: null,
          tax_year: '2023/24',
        },
        {
          id: 'buy-2',
          source: 'test',
          symbol: 'AAPL',
          name: 'Apple Inc.',
          date: '2023-06-15',
          type: 'BUY',
          quantity: 90,
          price: 185,
          currency: 'USD',
          total: 16650,
          fee: 5,
          notes: null,
          fx_rate: 1.27,
          price_gbp: 145.67,
          value_gbp: 13110.3,
          fee_gbp: 3.94,
          fx_source: 'HMRC',
          fx_error: null,
          tax_year: '2023/24',
        },
      ]

      const matchings = applyThirtyDayRule(transactions, [])

      // Should have 2 matchings (one per SELL)
      expect(matchings).toHaveLength(2)

      // Each sale takes both fills in the day's 1:3 ratio.
      const firstSellMatching = matchings.find(m => m.disposal.id === 'sell-1')!
      expect(firstSellMatching.quantityMatched).toBe(100)

      expect(firstSellMatching.acquisitions.map(a => a.quantityMatched)).toEqual([25, 75])
      const secondSellMatching = matchings.find(m => m.disposal.id === 'sell-2')!
      expect(secondSellMatching.quantityMatched).toBe(20)
      expect(secondSellMatching.acquisitions.map(a => a.quantityMatched)).toEqual([5, 15])

      // Total matched should equal total BUY shares (120), not exceed it
      const totalMatched = matchings.reduce((sum, m) => sum + m.quantityMatched, 0)
      expect(totalMatched).toBe(120) // 30 + 90 = 120 total available from BUYs
    })
  })
})
