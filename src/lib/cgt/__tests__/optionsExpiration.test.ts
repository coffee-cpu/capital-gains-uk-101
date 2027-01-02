import { describe, it, expect } from 'vitest'
import { normalizeSchwabTransactions } from '../../parsers/schwab'
import { holdingKey } from '../../assetIdentity'
import { calculateCGT } from '../engine'
import { EnrichedTransaction } from '../../../types/transaction'

describe('Options Expiration', () => {
  it('should handle buy-to-open option that expires worthless (total loss)', () => {
    const rows = [
      {
        Date: '02/16/2024',
        Action: 'Buy to Open',
        Symbol: 'NVDA 02/23/2024 1080.00 C',
        Description: 'CALL NVIDIA CORP $1080 EXP 02/23/24',
        Quantity: '1',
        Price: '$0.93',
        'Fees & Comm': '$0.66',
        Amount: '-$93.66'
      },
      {
        Date: '02/26/2024 as of 02/23/2024',
        Action: 'Expired',
        Symbol: 'NVDA 02/23/2024 1080.00 C',
        Description: 'CALL NVIDIA CORP $1080 EXP 02/23/24',
        Quantity: '-1',
        Price: '',
        'Fees & Comm': '',
        Amount: ''
      }
    ]

    const transactions = normalizeSchwabTransactions(rows, 'test-nvda-expired')

    // Verify parsing
    expect(transactions).toHaveLength(2)
    expect(transactions[0].type).toBe('OPTIONS_BUY_TO_OPEN')
    expect(transactions[0].quantity).toBe(1)
    expect(transactions[0].price).toBeCloseTo(0.93, 2)
    expect(transactions[1].type).toBe('OPTIONS_EXPIRED')
    expect(transactions[1].quantity).toBe(-1) // Negative = closing long position

    // Enrich transactions
    const enriched: EnrichedTransaction[] = transactions.map(tx => ({
      ...tx,
      fx_rate: 1,
      price_gbp: tx.price,
      value_gbp: tx.total ? Math.abs(tx.total) : 0,
      fee_gbp: tx.fee,
      fx_source: 'test',
      tax_year: '2023/24',
    }))

    const result = calculateCGT(enriched)
    expect(result.disposals).toHaveLength(1)
    const [disposal] = result.disposals
    expect(disposal.disposal).toMatchObject({
      symbol: 'NVDA 02/23/2024 1080.00 C', type: 'OPTIONS_EXPIRED', date: '2024-02-23',
    })
    expect(disposal.matchings).toMatchObject([{ rule: 'SECTION_104', quantityMatched: 1 }])
    expect(result.section104Pools.get(holdingKey(disposal.disposal))).toMatchObject({
      quantity: 0, totalCostGbp: 0,
    })

    // One contract of 100 shares at 0.93 plus the 0.66 opening fee.
    expect(transactions[0].contract_size).toBe(100)
    expect(disposal.proceedsGbp).toBe(0)
    expect(disposal.allowableCostsGbp).toBeCloseTo(93.66, 2)
    expect(disposal.gainOrLossGbp).toBeCloseTo(-93.66, 2)
    expect(disposal.isIncomplete).toBe(false)
    expect(disposal.missingFx).toBeFalsy()
  })
})
