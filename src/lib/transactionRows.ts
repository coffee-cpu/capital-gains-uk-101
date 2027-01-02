import type { CGTCalculationResult } from '../types/cgt'
import { COMMUNITY_SPLIT_SOURCE } from '../types/broker'
import { nowCalled } from './assetIdentity'
import { buildBadgeIndex, buildCGTBadges } from './cgtBadges'
import { isAcquisition, isDisposal } from './cgt/utils'

/** Shared by the transaction table and cards. Rebuild only when the calculation changes. */
export function prepareTransactionRows(result: CGTCalculationResult | null) {
  const transactions = result?.transactions ?? []
  const index = buildBadgeIndex(result?.disposals ?? [], result?.section104Pools ?? new Map())
  const splitDates = new Map(transactions.filter(tx => tx.type === 'STOCK_SPLIT' || tx.type === 'OPTIONS_STOCK_SPLIT').map(tx => [tx.id, tx.date]))
  const years = new Set<string>()
  let attentionCount = 0
  let fxErrorCount = 0
  let hasForeign = false

  // ISO dates sort chronologically. Preserve the original order of same-day fills.
  const rows = [...transactions].sort((a, b) => a.date.localeCompare(b.date)).map(tx => {
    const foreign = tx.currency !== 'GBP'
    const isRelevant = isAcquisition(tx) || isDisposal(tx)
    const isIncomplete = Boolean(tx.incomplete && !tx.ignored)
    const status = tx.fx_error ? 'fxError' : tx.ignored ? 'ignored' : isIncomplete ? 'incomplete' : 'normal'
    // Keep this filter in step with flaggedInTable in the Issues panel.
    const needsAttention = Boolean(tx.incomplete || tx.fx_error || index.disposalsById.get(tx.id)?.isIncomplete)
    if (needsAttention) attentionCount++
    if (tx.fx_error) fxErrorCount++
    if (foreign) hasForeign = true
    if (tx.tax_year) years.add(tx.tax_year)

    return {
      tx, isRelevant, isIncomplete, foreign, status, needsAttention,
      nowCalled: nowCalled(tx),
      cgtBadges: buildCGTBadges(tx, index),
      communitySplit: tx.type === 'STOCK_SPLIT' && tx.source === COMMUNITY_SPLIT_SOURCE,
      hasSplit: tx.split_multiplier != null && tx.split_multiplier !== 1 && tx.split_adjusted_quantity != null,
      splitDates: tx.applied_splits?.map(id => splitDates.get(id)).filter(Boolean).join(', '),
    } as const
  })
  return { rows, attentionCount, fxErrorCount, hasForeign, taxYears: [...years].sort().reverse() }
}

export type TransactionRow = ReturnType<typeof prepareTransactionRows>['rows'][number]
