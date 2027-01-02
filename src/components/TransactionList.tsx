import { useEffect, useMemo, useRef, useState } from 'react'
import { useTransactionStore, selectTransactions } from '../stores/transactionStore'
import { useMediaQuery } from '../hooks/useMediaQuery'
import { useHelpPanelStore } from '../stores/helpPanelStore'
import { Tooltip } from './Tooltip'
import { IssuePointer } from './IssuePointer'
import { FXSourceSelector } from './FXSourceSelector'
import { AutoSplitsToggle } from './AutoSplitsToggle'
import { exportTransactionsToCSV, genericCSVExportProblem } from '../utils/csvExport'
import { prepareTransactionRows } from '../lib/transactionRows'
import { TransactionCard, TransactionTableRows } from './TransactionRows'
import { useTransactionFilterStore } from '../stores/transactionFilterStore'

/** Chevron over a filter <select> with appearance-none, as on the tax year selector */
function SelectChevron() {
  return (
    <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center pr-2.5 text-gray-400">
      <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
      </svg>
    </div>
  )
}

// The type filter's groups. Tax withheld on dividends and interest goes with income
const TYPE_GROUPS = {
  trades: { label: 'Trades', matches: (type: string) => type === 'BUY' || type === 'SELL' },
  options: { label: 'Options', matches: (type: string) => type.startsWith('OPTIONS_') },
  income: {
    label: 'Income',
    matches: (type: string) => ['DIVIDEND', 'INTEREST', 'TAX_ON_DIVIDEND', 'TAX_ON_INTEREST'].includes(type),
  },
  other: {
    label: 'Other',
    matches: (type: string) =>
      !['trades', 'options', 'income'].some(group => TYPE_GROUPS[group as 'trades' | 'options' | 'income'].matches(type)),
  },
} as const
type TypeGroup = keyof typeof TYPE_GROUPS

export function TransactionList() {
  const transactions = useTransactionStore(selectTransactions)
  const exportProblem = useMemo(() => genericCSVExportProblem(transactions), [transactions])
  const isLoading = useTransactionStore((state) => state.isLoading)
  const cgtResults = useTransactionStore((state) => state.cgtResults)
  const toggleHelpPanelWithContext = useHelpPanelStore((state) => state.toggleWithContext)
  const [showFxInfo, setShowFxInfo] = useState(false)
  const filterMode = useTransactionFilterStore((state) => state.filterMode)
  const setFilterMode = useTransactionFilterStore((state) => state.setFilterMode)
  const search = useTransactionFilterStore((state) => state.search)
  const setSearch = useTransactionFilterStore((state) => state.setSearch)
  const typeGroup = useTransactionFilterStore((state) => state.typeGroup) as TypeGroup | 'all'
  const setTypeGroup = useTransactionFilterStore((state) => state.setTypeGroup)
  const taxYear = useTransactionFilterStore((state) => state.taxYear)
  const setTaxYear = useTransactionFilterStore((state) => state.setTaxYear)
  const clearFilters = useTransactionFilterStore((state) => state.clearFilters)
  // Phones get cards, wider screens the table (Tailwind's md breakpoint).
  // Only one is rendered, so each transaction is in the page once
  const isWide = useMediaQuery('(min-width: 768px)')

  // Fade the right edge only while there's more table to scroll to
  const scrollRef = useRef<HTMLDivElement>(null)
  const [canScrollRight, setCanScrollRight] = useState(false)
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const update = () => setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 1)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    if (el.firstElementChild) observer.observe(el.firstElementChild)
    el.addEventListener('scroll', update, { passive: true })
    return () => {
      observer.disconnect()
      el.removeEventListener('scroll', update)
    }
  }, [transactions.length, isLoading, isWide])

  const { rows, taxYears, attentionCount, fxErrorCount, hasForeign } = useMemo(
    () => prepareTransactionRows(cgtResults),
    [cgtResults]
  )

  // A chosen year that's gone from the data (e.g. after new imports) counts as all years
  const activeTaxYear = taxYears.includes(taxYear) ? taxYear : 'all'

  // Apply the filters (all must match) to decide which rows to render
  const query = search.trim().toLowerCase()
  const isFiltered = filterMode === 'attention' || query !== '' || typeGroup !== 'all' || activeTaxYear !== 'all'
  const visibleRows = useMemo(() => rows.filter(({ tx, nowCalled, needsAttention }) =>
    (filterMode !== 'attention' || needsAttention) &&
    (query === '' || `${tx.symbol ?? ''}\n${nowCalled ?? ''}`.toLowerCase().includes(query)) &&
    (typeGroup === 'all' || TYPE_GROUPS[typeGroup].matches(tx.type)) &&
    (activeTaxYear === 'all' || tx.tax_year === activeTaxYear)
  ), [rows, filterMode, query, typeGroup, activeTaxYear])
  const emptyMessage = filterMode === 'attention' && query === '' && typeGroup === 'all' && activeTaxYear === 'all'
    ? 'No transactions need attention.'
    : 'No transactions match these filters.'

  if (isLoading) {
    return (
      <div className="bg-white shadow rounded-lg p-6">
        <div className="flex flex-col items-center justify-center py-8">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-brand-600"></div>
          <p className="text-gray-600 mt-4 font-medium">Loading your previously uploaded transactions...</p>
          <p className="text-gray-500 text-sm mt-2">Applying FX rates and calculating CGT rules</p>
        </div>
      </div>
    )
  }

  // Nothing imported yet: the importer above offers a sample portfolio instead
  if (transactions.length === 0) {
    return null
  }

  return (
    <div id="transactions" className="bg-white shadow rounded-lg scroll-mt-6">
      <div className="px-6 py-4 border-b border-gray-200">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-2xl font-semibold text-gray-900">Transactions</h2>
            <p className="text-sm text-gray-500 mt-1">
              {`${transactions.length} total`}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <AutoSplitsToggle />
            <button
              disabled={Boolean(exportProblem)}
              aria-describedby={exportProblem ? 'csv-export-problem' : undefined}
              onClick={() => exportTransactionsToCSV(transactions)}
              className="inline-flex items-center px-3 py-2 border border-gray-300 shadow-sm text-sm leading-4 font-medium rounded-md text-gray-700 bg-white hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-brand-500 disabled:cursor-not-allowed disabled:opacity-60"
              title="Export transactions as Generic CSV"
            >
              <svg className="h-4 w-4 sm:mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
              </svg>
              <span className="hidden sm:inline">Export Generic CSV</span>
            </button>
          </div>
        </div>

        {exportProblem && (
          <p id="csv-export-problem" className="mt-3 text-sm text-amber-900">
            Generic CSV export unavailable. {exportProblem}
          </p>
        )}

        {/* Filters: all of them apply together */}
        <div className="mt-4 flex flex-wrap items-center gap-2" data-testid="transaction-filters">
          <div className="relative w-full sm:w-56">
            <svg className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-4.35-4.35M17 11a6 6 0 11-12 0 6 6 0 0112 0z" />
            </svg>
            <input
              type="search"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search symbol"
              aria-label="Search by symbol"
              className="h-9 w-full rounded-md border border-gray-300 pl-8 pr-3 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
            />
          </div>
          <div className="relative">
            <select
              value={typeGroup}
              onChange={e => setTypeGroup(e.target.value)}
              aria-label="Filter by type"
              className="h-9 appearance-none cursor-pointer rounded-md border border-gray-300 bg-white pl-3 pr-9 text-sm text-gray-700 focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
            >
              <option value="all">All types</option>
              {(Object.keys(TYPE_GROUPS) as TypeGroup[]).map(group => (
                <option key={group} value={group}>{TYPE_GROUPS[group].label}</option>
              ))}
            </select>
            <SelectChevron />
          </div>
          <div className="relative">
            <select
              value={activeTaxYear}
              onChange={e => setTaxYear(e.target.value)}
              aria-label="Filter by tax year"
              className="h-9 appearance-none cursor-pointer rounded-md border border-gray-300 bg-white pl-3 pr-9 text-sm text-gray-700 focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
            >
              <option value="all">All tax years</option>
              {taxYears.map(year => (
                <option key={year} value={year}>{year}</option>
              ))}
            </select>
            <SelectChevron />
          </div>
          {attentionCount > 0 && (
            <button
              onClick={() => setFilterMode(filterMode === 'attention' ? 'all' : 'attention')}
              aria-pressed={filterMode === 'attention'}
              className={`inline-flex h-9 items-center px-3 border text-sm rounded-md focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-yellow-500 transition-colors ${
                filterMode === 'attention'
                  ? 'border-yellow-400 bg-yellow-100 text-yellow-900 hover:bg-yellow-200'
                  : 'border-gray-300 bg-white text-gray-700 hover:bg-gray-50'
              }`}
              title={
                filterMode === 'attention'
                  ? 'Show all transactions'
                  : 'Show only transactions needing attention (missing data or FX errors)'
              }
            >
              <svg className="h-4 w-4 sm:mr-2" viewBox="0 0 20 20" fill="currentColor">
                <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
              </svg>
              <span className="hidden sm:inline">
                {filterMode === 'attention' ? 'Show all' : 'Needs attention'}
              </span>
              <span className="ml-1.5 inline-flex items-center justify-center px-1.5 py-0.5 rounded-full text-xs font-semibold bg-yellow-200 text-yellow-900">
                {attentionCount}
              </span>
            </button>
          )}
        </div>
        {isFiltered && (
          <p className="mt-2 text-sm text-gray-500" data-testid="filter-count">
            Showing {visibleRows.length} of {transactions.length} ·{' '}
            <button onClick={clearFilters} className="text-brand-700 underline hover:text-brand-800">
              Clear filters
            </button>
          </p>
        )}
      </div>

      {fxErrorCount > 0 && (
        <div className="px-6 py-3 border-b border-gray-200">
          <IssuePointer testId="fx-errors-pointer">
            {fxErrorCount} transaction{fxErrorCount !== 1 ? 's have' : ' has'} no GBP exchange rate and {fxErrorCount !== 1 ? 'show' : 'shows'} "Error" below.
            See "FX Rate Errors" in the Issues panel above.
          </IssuePointer>
        </div>
      )}

      {/* FX Rate Information - show if any non-GBP transactions (even if FX failed) */}
      {hasForeign && (
        <div className="px-6 py-4 bg-brand-50 border-b border-brand-200">
          <div className="flex flex-col gap-2 md:flex-row md:items-start md:justify-between md:gap-4">
            <div className="flex flex-1">
              <div className="flex-shrink-0">
                <svg className="h-5 w-5 text-brand-400" viewBox="0 0 20 20" fill="currentColor">
                  <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z" clipRule="evenodd" />
                </svg>
              </div>
              <div className="ml-3">
                <div className="text-sm text-brand-700">
                  <p className="md:hidden">Amounts in GBP · tap one for its rate</p>
                  <p className="hidden md:block">
                    Amounts are in GBP, with your broker's amount underneath for other currencies. Hover over a GBP value to see the rate applied.
                  </p>
                  {!showFxInfo && (
                    <button
                      onClick={() => setShowFxInfo(true)}
                      className="hidden md:inline mt-1 text-brand-600 hover:text-brand-800 underline text-sm"
                    >
                      Learn more about exchange rate options
                    </button>
                  )}
                  {showFxInfo && (
                    <div className="mt-2 space-y-2">
                      <p>
                        <strong>HMRC Guidance:</strong>{' '}
                        <a
                          href="https://www.gov.uk/hmrc-internal-manuals/capital-gains-manual/cg78310"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="underline hover:text-brand-900"
                        >
                          CG78310
                        </a>{' '}
                        states that HMRC does not prescribe a specific exchange rate source.
                        A &quot;reasonable and consistent method&quot; is expected across all transactions.
                      </p>
                      <p>
                        <strong>Available Options:</strong> HMRC Monthly Rates (one rate per month),
                        HMRC Yearly Average (annual averages), or Daily Spot Rates (ECB rates for each transaction date).
                      </p>
                      <button
                        onClick={() => setShowFxInfo(false)}
                        className="text-brand-600 hover:text-brand-800 underline text-sm"
                      >
                        Hide details
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
            {/* Phones: "Learn more" shares a row with the rates picker */}
            <div className="flex items-center justify-between gap-3 pl-8 md:block md:pl-0 md:flex-shrink-0">
              {!showFxInfo ? (
                <button
                  onClick={() => setShowFxInfo(true)}
                  className="md:hidden text-brand-600 hover:text-brand-800 underline text-sm"
                >
                  Learn more
                </button>
              ) : <span className="md:hidden" />}
              <FXSourceSelector />
            </div>
          </div>
        </div>
      )}

      {/* Phones: one card per transaction instead of the wide table */}
      {!isWide && (
        <ul className="divide-y divide-gray-200" data-testid="transaction-cards">
          {visibleRows.length === 0 && (
            <li className="px-4 py-8 text-center text-sm text-gray-500">
              {emptyMessage}
            </li>
          )}
          {visibleRows.map(row => <TransactionCard key={row.tx.id} row={row} />)}
        </ul>
      )}

      {isWide && (
        <div className="relative">
          <div ref={scrollRef} className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200">
            <thead className="bg-gray-50">
              <tr>
                <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider sticky left-0 bg-brand-50 z-10">
                  <div className="flex items-center gap-1.5">
                    <Tooltip content="CGT Rule indicates how HMRC matches this transaction for Capital Gains Tax calculation: Same Day (same calendar day), 30-Day (bed & breakfast rule), or Section 104 (pooled holdings)">
                      <span className="cursor-help border-b border-dotted border-gray-500">
                        CGT Rule
                      </span>
                    </Tooltip>
                    <button
                      onClick={(e) => {
                        e.stopPropagation()
                        toggleHelpPanelWithContext('default')
                      }}
                      className="p-0.5 rounded hover:bg-brand-100 transition-colors"
                      aria-label="Learn about CGT rules"
                    >
                      <svg className="w-3.5 h-3.5 text-brand-600" fill="currentColor" viewBox="0 0 20 20">
                        <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z" clipRule="evenodd" />
                      </svg>
                    </button>
                  </div>
                </th>
                <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                  Date<span className="block normal-case tracking-normal whitespace-nowrap">yyyy-mm-dd</span>
                </th>
                <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                  Symbol
                </th>
                <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                  Type
                </th>
                <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                  Quantity
                </th>
                <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                  Price
                </th>
                <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                  Total
                </th>
                <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                  Fee
                </th>
                <th className="px-3 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                  Source
                </th>
              </tr>
            </thead>
            <tbody className="bg-white divide-y divide-gray-200">
              {visibleRows.length === 0 && (
                <tr>
                  <td colSpan={9} className="px-3 py-8 text-center text-sm text-gray-500">
                    {emptyMessage}
                  </td>
                </tr>
              )}
              <TransactionTableRows rows={visibleRows} />
            </tbody>
          </table>
          </div>
          {canScrollRight && (
            <div className="absolute top-0 right-0 bottom-0 w-12 bg-gradient-to-l from-white via-white/80 to-transparent pointer-events-none"></div>
          )}
        </div>
      )}
    </div>
  )
}
