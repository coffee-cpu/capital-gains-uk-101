// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { TransactionCard } from '../TransactionRows'
import { calculateCGT } from '../../lib/cgt/engine'
import { prepareTransactionRows } from '../../lib/transactionRows'
import type { EnrichedTransaction } from '../../types/transaction'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
afterEach(() => {
  act(() => root?.unmount())
  document.body.innerHTML = ''
})

function cardText(tx: Partial<EnrichedTransaction>): string {
  const [row] = prepareTransactionRows(calculateCGT([{
    id: 'a', source: 'Charles Schwab', symbol: 'FUSE', name: null, date: '2021-08-02', type: 'BUY', quantity: 1, price: 1,
    currency: 'GBP', total: 1, fee: null, notes: null, fx_rate: 1, price_gbp: 1, value_gbp: 1, fee_gbp: null,
    fx_source: 'Native GBP', tax_year: '2021/22', ...tx,
  } as EnrichedTransaction])).rows
  const container = document.body.appendChild(document.createElement('ul'))
  root = createRoot(container)
  act(() => root!.render(<TransactionCard row={row} />))
  return container.textContent!
}

describe('TransactionCard', () => {
  it('shows what a holding is called now under the statement\'s symbol', () => {
    expect(cardText({ holding_symbol: 'ML' })).toMatch(/^FUSEnow ML/)
  })

  it('shows only the symbol when it has not changed', () => {
    expect(cardText({})).not.toContain('now ')
  })
})
