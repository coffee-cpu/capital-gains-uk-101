import { useMemo } from 'react'
import { findDataIssues, type DataIssue } from '../lib/issues'
import { useTransactionStore, selectTransactions } from '../stores/transactionStore'
import type { EnrichedTransaction } from '../types/transaction'
import type { CGTCalculationResult } from '../types/cgt'

/** An issue shown in the Issues panel (the same list the CLI reports as warnings) */
export type Issue = DataIssue

/**
 * The issues to show, errors first, then warnings, then notices
 * Exported for testing purposes
 */
export function detectIssues(
  transactions: EnrichedTransaction[],
  cgtResults: CGTCalculationResult | null
): Issue[] {
  if (transactions.length === 0) return []
  return findDataIssues({
    transactions,
    // All tax years, not just the selected one
    disposals: cgtResults?.disposals ?? [],
    dataNotices: cgtResults?.dataNotices,
    metadata: cgtResults?.metadata,
  })
}

/**
 * Hook to aggregate all issues from transactions and CGT results
 *
 * Returns issues sorted by severity (errors first, then warnings, then info)
 */
export function useIssues(): Issue[] {
  const transactions = useTransactionStore(selectTransactions)
  const cgtResults = useTransactionStore((state) => state.cgtResults)
  return useMemo(() => detectIssues(transactions, cgtResults), [transactions, cgtResults])
}
