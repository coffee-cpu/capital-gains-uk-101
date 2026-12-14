import { describe, it, expect } from 'vitest'
import { normalizeSchwabTransactions } from '../../parsers/schwab'
import { calculateCGT } from '../engine'
import type { GenericTransaction } from '../../../types/transaction'
import { getTaxYear } from '../../../utils/taxYear'

// Use 1:1 FX so the fixtures isolate contract multipliers and fees.
function calculateAtParity(transactions: GenericTransaction[]) {
  return calculateCGT(transactions.map(tx => ({
    ...tx,
    fx_rate: 1,
    price_gbp: tx.price,
    value_gbp: tx.total,
    fee_gbp: tx.fee,
    fx_source: 'test',
    tax_year: getTaxYear(tx.date),
  })))
}

describe('Options Short Sell', () => {
  it('matches the opening sale to expiry at zero cost', () => {
    const rows = [
      {
        Date: '08/18/2025',
        Action: 'Sell to Open',
        Symbol: 'APP 08/22/2025 475.00 C',
        Description: 'CALL APPLOVIN CORP $475 EXP 08/22/25',
        Quantity: '4',
        Price: '$1.10',
        'Fees & Comm': '$2.65',
        Amount: '$437.35'
      },
      {
        Date: '08/25/2025 as of 08/22/2025',
        Action: 'Expired',
        Symbol: 'APP 08/22/2025 475.00 C',
        Description: 'CALL APPLOVIN CORP $475 EXP 08/22/25',
        Quantity: '4',
        Price: '',
        'Fees & Comm': '',
        Amount: ''
      }
    ]

    const transactions = normalizeSchwabTransactions(rows, 'test')
    expect(transactions).toMatchObject([
      { type: 'OPTIONS_SELL_TO_OPEN', quantity: 4, price: 1.10, contract_size: 100, is_short_sell: true },
      { type: 'OPTIONS_EXPIRED', quantity: 4, date: '2025-08-22' },
    ])

    const result = calculateAtParity(transactions)
    expect(result.disposals).toHaveLength(1)
    const [disposal] = result.disposals
    expect(disposal.matchings).toMatchObject([{
      rule: 'SHORT_SELL', quantityMatched: 4, totalCostBasisGbp: 0,
      acquisitions: [{ transaction: { id: transactions[1].id } }],
    }])
    expect(result.transactions.map(tx => tx.match_groups)).toEqual([[transactions[0].id], [transactions[0].id]])
    expect(disposal.isIncomplete).toBe(false)
    expect(disposal.proceedsGbp).toBeCloseTo(440, 2)
    expect(disposal.allowableCostsGbp).toBeCloseTo(2.65, 2)
    expect(disposal.gainOrLossGbp).toBeCloseTo(437.35, 2)
  })

  it('keeps the covered call assignment separate from the share sale', () => {
    const rows = [
      {
        Date: '04/04/2024',
        Action: 'Buy',
        Symbol: 'DELL',
        Description: 'DELL TECHNOLOGIES INC CLASS C',
        Quantity: '500',
        Price: '$135.053',
        'Fees & Comm': '',
        Amount: '-$67526.50'
      },
      {
        Date: '07/02/2025',
        Action: 'Sell to Open',
        Symbol: 'DELL 07/03/2025 125.00 C',
        Description: 'CALL DELL TECHNOLOGIES I$125 EXP 07/03/25',
        Quantity: '5',
        Price: '$0.30',
        'Fees & Comm': '$3.31',
        Amount: '$146.69'
      },
      {
        Date: '07/07/2025 as of 07/03/2025',
        Action: 'Assigned',
        Symbol: 'DELL 07/03/2025 125.00 C',
        Description: 'CALL DELL TECHNOLOGIES I$125 EXP 07/03/25',
        Quantity: '5',
        Price: '',
        'Fees & Comm': '',
        Amount: ''
      },
      {
        Date: '07/07/2025 as of 07/03/2025',
        Action: 'Sell',
        Symbol: 'DELL',
        Description: 'DELL TECHNOLOGIES INC CLASS C',
        Quantity: '500',
        Price: '$125.00',
        'Fees & Comm': '$0.08',
        Amount: '$62499.92'
      }
    ]

    const transactions = normalizeSchwabTransactions(rows, 'test-dell')
    const { disposals } = calculateAtParity(transactions)
    expect(disposals).toHaveLength(2)
    const option = disposals.find(d => d.disposal.type === 'OPTIONS_SELL_TO_OPEN')!
    expect(option.disposal.symbol).toBe('DELL 07/03/2025 125.00 C')
    expect(option.matchings).toMatchObject([{
      rule: 'SHORT_SELL', quantityMatched: 5,
      acquisitions: [{ transaction: { type: 'OPTIONS_ASSIGNED' } }],
    }])
    expect(option.proceedsGbp).toBeCloseTo(150, 2)
    expect(option.allowableCostsGbp).toBeCloseTo(3.31, 2)
    expect(option.gainOrLossGbp).toBeCloseTo(146.69, 2)

    // The 0.08 selling fee belongs in costs. Gross proceeds are 500 × 125.
    const shares = disposals.find(d => d.disposal.symbol === 'DELL')!
    expect(shares.matchings).toMatchObject([{ rule: 'SECTION_104', quantityMatched: 500 }])
    expect(shares.proceedsGbp).toBeCloseTo(62500, 2)
    expect(shares.allowableCostsGbp).toBeCloseTo(67526.58, 2)
    expect(shares.gainOrLossGbp).toBeCloseTo(-5026.58, 2)
  })

  it('adds the shares acquired on put assignment to the pool', () => {
    const rows = [
      {
        Date: '06/12/2025',
        Action: 'Sell to Open',
        Symbol: 'RKLB 06/13/2025 27.00 P',
        Description: 'PUT ROCKET LAB CORP $27 EXP 06/13/25',
        Quantity: '10',
        Price: '$0.55',
        'Fees & Comm': '$6.65',
        Amount: '$543.35'
      },
      {
        Date: '06/16/2025 as of 06/13/2025',
        Action: 'Assigned',
        Symbol: 'RKLB 06/13/2025 27.00 P',
        Description: 'PUT ROCKET LAB CORP $27 EXP 06/13/25',
        Quantity: '10',
        Price: '',
        'Fees & Comm': '',
        Amount: ''
      },
      {
        Date: '06/16/2025 as of 06/13/2025',
        Action: 'Buy',
        Symbol: 'RKLB',
        Description: 'ROCKET LAB CORP',
        Quantity: '1,000',
        Price: '$27.00',
        'Fees & Comm': '',
        Amount: '-$27000.00'
      }
    ]

    const transactions = normalizeSchwabTransactions(rows, 'test-rklb')
    const result = calculateAtParity(transactions)
    expect(result.disposals).toHaveLength(1)
    const [option] = result.disposals
    expect(option.disposal.symbol).toBe('RKLB 06/13/2025 27.00 P')
    expect(option.matchings).toMatchObject([{
      rule: 'SHORT_SELL', quantityMatched: 10,
      acquisitions: [{ transaction: { type: 'OPTIONS_ASSIGNED' } }],
    }])
    expect(option.proceedsGbp).toBeCloseTo(550, 2)
    expect(option.allowableCostsGbp).toBeCloseTo(6.65, 2)
    expect(option.gainOrLossGbp).toBeCloseTo(543.35, 2)
    expect(result.section104Pools.get('RKLB')).toMatchObject({ quantity: 1000, totalCostGbp: 27000 })
  })

  it('matches same-day and next-day buybacks to the correct strike', () => {
    const rows = [
      {
        Date: '03/18/2024',
        Action: 'Sell to Open',
        Symbol: 'SMCI 03/22/2024 1010.00 C',
        Description: 'CALL SUPER MICRO COMPUTE$1010 EXP 03/22/24',
        Quantity: '1',
        Price: '$55.50',
        'Fees & Comm': '$0.70',
        Amount: '$5549.30'
      },
      {
        Date: '03/18/2024',
        Action: 'Sell to Open',
        Symbol: 'SMCI 03/22/2024 1200.00 C',
        Description: 'CALL SUPER MICRO COMPUTE$1200 EXP 03/22/24',
        Quantity: '1',
        Price: '$41.50',
        'Fees & Comm': '$0.69',
        Amount: '$4149.31'
      },
      {
        Date: '03/18/2024',
        Action: 'Buy to Close',
        Symbol: 'SMCI 03/22/2024 1200.00 C',
        Description: 'CALL SUPER MICRO COMPUTE$1200 EXP 03/22/24',
        Quantity: '1',
        Price: '$9.50',
        'Fees & Comm': '$0.66',
        Amount: '-$950.66'
      },
      {
        Date: '03/19/2024',
        Action: 'Buy to Close',
        Symbol: 'SMCI 03/22/2024 1010.00 C',
        Description: 'CALL SUPER MICRO COMPUTE$1010 EXP 03/22/24',
        Quantity: '1',
        Price: '$6.00',
        'Fees & Comm': '$0.66',
        Amount: '-$600.66'
      }
    ]

    const transactions = normalizeSchwabTransactions(rows, 'test-smci')
    expect(transactions.map(tx => tx.type)).toEqual([
      'OPTIONS_SELL_TO_OPEN', 'OPTIONS_SELL_TO_OPEN', 'OPTIONS_BUY_TO_CLOSE', 'OPTIONS_BUY_TO_CLOSE',
    ])
    const { disposals } = calculateAtParity(transactions)
    expect(disposals).toHaveLength(2)

    for (const [strike, close, proceeds, costs, gain] of [
      [1200, transactions[2], 4150, 951.35, 3198.65],
      [1010, transactions[3], 5550, 601.36, 4948.64],
    ] as const) {
      const sale = disposals.find(d => d.disposal.strike_price === strike)!
      expect(sale.matchings).toMatchObject([{
        rule: 'SHORT_SELL', quantityMatched: 1,
        acquisitions: [{ transaction: { id: close.id } }],
      }])
      expect(sale.proceedsGbp).toBeCloseTo(proceeds, 2)
      expect(sale.allowableCostsGbp).toBeCloseTo(costs, 2)
      expect(sale.gainOrLossGbp).toBeCloseTo(gain, 2)
    }
  })
})
