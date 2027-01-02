import { memo, useState } from 'react'
import type { EnrichedTransaction as EnrichedRow } from '../types/transaction'
import type { TransactionRow } from '../lib/transactionRows'
import type { CGTBadge } from '../lib/cgtBadges'
import type { HelpContext } from '../utils/helpContent'
import { useHelpPanelStore } from '../stores/helpPanelStore'
import { getUnitLabel } from '../lib/cgt/utils'
import { formatQuantity } from '../utils/quantity'
import { formatGbp } from '../utils/currency'
import { feeCurrency } from '../lib/currencies'
import { Tooltip } from './Tooltip'

// Helper to get currency symbol
function getCurrencySymbol(currency: string): string {
  const symbols: Record<string, string> = {
    'GBP': '£',
    'USD': '$',
    'EUR': '€',
    'JPY': '¥',
    'CHF': 'CHF ',
    'CAD': 'CA$',
    'AUD': 'A$',
  }
  return symbols[currency] || currency + ' '
}

// Original-currency amount with thousands separators, matching the GBP columns: 11844.4 → "$11,844.40"
function formatAmount(value: number, currency: string): string {
  const formatted = Math.abs(value).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return `${value < 0 ? '-' : ''}${getCurrencySymbol(currency)}${formatted}`
}

// Helper to format date for FX tooltip based on source type
function formatFxDate(date: string, fxSource: string): string {
  if (fxSource.includes('Annual')) {
    // Yearly average - show just the year
    return date.substring(0, 4)
  } else if (fxSource.includes('European Central Bank') || fxSource.includes('Daily')) {
    // Daily spot rates - show full date
    return date
  }
  // Monthly rates - show year-month
  return date.substring(0, 7)
}

function fxTooltip(tx: EnrichedRow): string {
  return `FX Rate: ${tx.fx_rate?.toFixed(4) ?? '—'} ${tx.currency}/GBP (${tx.fx_source} - ${formatFxDate(tx.date, tx.fx_source)})`
}

function typeBadgeClass(type: string): string {
  return (
    type === 'BUY' ? 'bg-green-100 text-green-800' :
    type === 'SELL' ? 'bg-red-100 text-red-800' :
    type === 'OPTIONS_BUY_TO_OPEN' ? 'bg-green-100 text-green-800' :
    type === 'OPTIONS_BUY_TO_CLOSE' ? 'bg-green-100 text-green-800' :
    type === 'OPTIONS_SELL_TO_OPEN' ? 'bg-red-100 text-red-800' :
    type === 'OPTIONS_SELL_TO_CLOSE' ? 'bg-red-100 text-red-800' :
    type === 'OPTIONS_ASSIGNED' ? 'bg-red-100 text-red-800' :
    type === 'OPTIONS_EXPIRED' ? 'bg-gray-100 text-gray-800' :
    type === 'OPTIONS_STOCK_SPLIT' ? 'bg-indigo-100 text-indigo-800' :
    type === 'DIVIDEND' ? 'bg-brand-100 text-brand-800' :
    type === 'INTEREST' ? 'bg-purple-100 text-purple-800' :
    type === 'TAX' ? 'bg-yellow-100 text-yellow-800' :
    type === 'TRANSFER' ? 'bg-orange-100 text-orange-800' :
    type === 'STOCK_SPLIT' ? 'bg-indigo-100 text-indigo-800 cursor-pointer hover:ring-2 hover:ring-offset-1 hover:ring-indigo-400 transition-all' :
    type === 'UNKNOWN' ? 'bg-amber-100 text-amber-800' :
    'bg-gray-100 text-gray-800'
  )
}

/** A GBP figure (hover or tap it for the rate), "Error" when conversion failed, or "Missing" */
function GbpAmount({ tx, gbp, isIncomplete, showRate = true }: {
  tx: EnrichedRow
  gbp: number | null | undefined
  isIncomplete: boolean
  /** False when the amount wasn't converted at the row's rate (e.g. a fee charged in GBP on a USD trade) */
  showRate?: boolean
}) {
  if (tx.fx_error) return <span className="text-red-600 font-medium">Error</span>
  if (gbp != null) {
    return showRate && tx.currency !== 'GBP' ? (
      <Tooltip content={fxTooltip(tx)}>
        <span className="cursor-help border-b border-dotted border-gray-400">{formatGbp(gbp)}</span>
      </Tooltip>
    ) : (
      <span>{formatGbp(gbp)}</span>
    )
  }
  if (isIncomplete) return <span className="text-yellow-600 font-medium">Missing</span>
  return <span>—</span>
}

/**
 * A money column: the GBP figure, with the broker's own amount underneath in
 * grey for a row in another currency. Hovering the GBP figure shows the rate.
 */
function MoneyCell({ tx, gbp, original, currency = tx.currency, hideZero = false, isIncomplete, children }: {
  tx: EnrichedRow
  gbp: number | null | undefined
  original: number | null
  /** The original amount's currency, when it isn't the row's (e.g. a fee charged in GBP on a USD trade) */
  currency?: string
  hideZero?: boolean
  isIncomplete: boolean
  children?: React.ReactNode
}) {
  const isEmpty = (value: number | null | undefined) => value == null || (hideZero && value === 0)
  if (isEmpty(gbp) && isEmpty(original) && !(isIncomplete && original == null && !hideZero)) {
    return <span>—</span>
  }
  const foreign = currency.toUpperCase() !== 'GBP'
  // The row's rate is only the one used when the amount is in the row's currency
  const showRate = currency.toUpperCase() === tx.currency.toUpperCase()
  const main = <GbpAmount tx={tx} gbp={isEmpty(gbp) ? null : gbp} isIncomplete={isIncomplete} showRate={showRate} />
  return (
    <div>
      <div className="flex items-center gap-2">
        {main}
        {children}
      </div>
      {foreign && !isEmpty(original) && (
        <div className="text-xs text-gray-500">{formatAmount(original!, currency)}</div>
      )}
    </div>
  )
}

function openHelp(event: React.MouseEvent, context: HelpContext) {
  event.stopPropagation()
  useHelpPanelStore.getState().toggleWithContext(context)
}

function TypeBadge({ tx, compact = false }: { tx: EnrichedRow; compact?: boolean }) {
  const size = compact ? 'py-0.5 text-[11px]' : 'py-1 text-xs'
  const className = `inline-flex px-2 font-semibold rounded-full ${size} ${typeBadgeClass(tx.type)}`
  if (tx.type !== 'STOCK_SPLIT') return <span className={className}>{tx.type.replace(/_/g, ' ')}</span>
  return (
    <>
      <button type="button" onClick={e => openHelp(e, 'stock-split')} className={className}>STOCK SPLIT</button>
      {tx.ratio && <span className="text-xs text-gray-600 font-mono">{tx.ratio}</span>}
    </>
  )
}

function RuleBadges({ badges, compact = false }: { badges: CGTBadge[]; compact?: boolean }) {
  return badges.map((badge, index) => {
    const button = (
      <button
        key={index}
        type="button"
        onClick={e => openHelp(e, badge.helpContext)}
        className={`inline-flex px-1.5 py-0.5 text-[10px] font-semibold rounded-full border whitespace-nowrap cursor-pointer hover:ring-2 hover:ring-offset-1 transition-all ${badge.className}`}
      >
        {badge.label}
      </button>
    )
    return compact ? button : <Tooltip key={index} content={badge.title}>{button}</Tooltip>
  })
}

function nonTradeTooltip(tx: EnrichedRow) {
  if (tx.type === 'DIVIDEND') {
    return 'Dividend income is subject to Income Tax, not Capital Gains Tax. Report dividends on your Self Assessment tax return if they exceed the dividend allowance.'
  }
  if (tx.type === 'FEE' && tx.notes === 'Debit Interest') {
    return 'Margin interest charged by your broker. It is not deductible from interest income or capital gains for individuals, so it is not included in any calculation.'
  }
  if (tx.type === 'FEE') {
    return 'Fees are not directly included in CGT calculations. They may be deductible as an allowable cost when calculating gains/losses.'
  }
  if (tx.type === 'INTEREST') {
    return 'Interest income is subject to Income Tax, not Capital Gains Tax. Not included in CGT calculations.'
  }
  if (tx.type === 'TRANSFER') {
    return 'Transfers between accounts do not trigger capital gains events. Not included in CGT calculations.'
  }
  if (tx.type === 'TAX') {
    return 'Tax withholdings are recorded for completeness but do not affect CGT calculations directly.'
  }
  if (tx.type === 'STOCK_SPLIT') {
    return 'Stock splits are treated as share reorganisations under HMRC TCGA92/S127. This split adjusts all transactions for this stock before the split date to post-split quantities for CGT calculations. No disposal occurs.'
  }
  if (tx.type === 'OPTIONS_STOCK_SPLIT') {
    return 'When a share splits, its options become more contracts at a lower strike price. This is treated as a reorganisation (TCGA92/S127): earlier trades in the old contract keep their dates and total cost. No disposal occurs.'
  }
  if (tx.type === 'UNKNOWN') {
    return 'This transaction type was not recognized by the parser. It is not included in CGT calculations. If you believe this should be supported, please create an issue at github.com/coffee-cpu/capital-gains-uk-101/issues'
  }
  return null
}

const rowColours = {
  fxError: { background: 'bg-red-50', sticky: 'bg-red-100' },
  ignored: { background: 'bg-gray-50', sticky: 'bg-gray-100' },
  incomplete: { background: 'bg-yellow-50', sticky: 'bg-yellow-100' },
  normal: { background: '', sticky: '' },
}

export const TransactionCard = memo(function TransactionCard({ row }: { row: TransactionRow }) {
  const { tx, nowCalled, isIncomplete, isRelevant, foreign, cgtBadges, hasSplit, status, communitySplit } = row
  const { background } = rowColours[status]
  return (
    <li className={`px-4 py-3 text-sm ${background} ${!background && !isRelevant ? 'text-gray-500' : 'text-gray-900'}`}>
      {/* An ignored row is faded, but not the line saying why */}
      <div className={status === 'ignored' ? 'opacity-40' : undefined}>
        <div className="flex items-start justify-between gap-3">
          <span className="font-medium break-words min-w-0">
            {tx.symbol || '—'}
            {nowCalled && <span className="block text-xs font-normal text-purple-700">now {nowCalled}</span>}
          </span>
          <span className="shrink-0 text-right font-medium">
            <GbpAmount tx={tx} gbp={tx.value_gbp} isIncomplete={isIncomplete} />
          </span>
        </div>
        <div className="mt-1 flex items-center justify-between gap-3">
          <span className="flex flex-wrap items-center gap-2 min-w-0">
            <span className="text-gray-600">{tx.date}</span>
            <TypeBadge tx={tx} compact />
            {communitySplit && (
              <span className="text-xs text-teal-700">community data</span>
            )}
          </span>
          {foreign && tx.total != null && (
            <span className="shrink-0 text-xs text-gray-500">{formatAmount(tx.total, tx.currency)}</span>
          )}
        </div>
        {(tx.quantity != null || cgtBadges.length > 0) && (
          <div className="mt-1 flex items-center justify-between gap-3">
            <span className="min-w-0 text-gray-600">
              {tx.quantity != null && (
                <>
                  {formatQuantity(tx.quantity)}
                  {tx.price != null && (
                    <>
                      {' × '}
                      <GbpAmount tx={tx} gbp={tx.price_gbp} isIncomplete={isIncomplete} />
                      {foreign && <span className="text-xs text-gray-500"> ({formatAmount(tx.price, tx.currency)})</span>}
                    </>
                  )}
                  {tx.price == null && isIncomplete && <span className="text-yellow-600 font-medium"> · price missing</span>}
                  {tx.fee_gbp != null && tx.fee_gbp !== 0 && <> · fee {formatGbp(tx.fee_gbp)}</>}
                  {hasSplit && (
                    <span className="text-purple-700"> · {formatQuantity(tx.split_adjusted_quantity!)} after split</span>
                  )}
                </>
              )}
            </span>
            {cgtBadges.length > 0 && (
              <span className="flex shrink-0 flex-wrap justify-end gap-1">
                <RuleBadges badges={cgtBadges} compact />
              </span>
            )}
          </div>
        )}
      </div>
      {/* Why a row is flagged or greyed out: the table says this in tooltips */}
      {tx.fx_error && <p className="mt-1 text-xs text-red-700">{tx.fx_error}</p>}
      {status === 'ignored' && (
        <p className="mt-1 text-xs text-gray-600">
          Ignored: Stock Plan Activity is incomplete. Import the Charles Schwab Equity Awards file for the full data.
        </p>
      )}
      {status === 'incomplete' && (
        <p className="mt-1 text-xs text-yellow-800">Missing price data: import the Equity Awards file for complete information.</p>
      )}
    </li>
  )
})

// Most cells do not change when a different match group is highlighted.
const TransactionCells = memo(function TransactionCells({ row, isHighlighted }: {
  row: TransactionRow
  isHighlighted: boolean
}) {
  const { tx, nowCalled, isIncomplete, cgtBadges, communitySplit, hasSplit, splitDates } = row
  const { status } = row
  const { sticky } = rowColours[status]
  const nonRelevantTooltip = nonTradeTooltip(tx)
  return (
    <>
      <td className={`px-3 py-4 text-sm sticky left-0 z-10 transition-all duration-150 ${
        sticky || (isHighlighted ? 'bg-brand-100' : 'bg-brand-50')
      }`}>
        {cgtBadges.length > 0 ? (
          <div className="flex flex-wrap gap-1">
            <RuleBadges badges={cgtBadges} />
          </div>
        ) : (
          <span className="text-gray-400">—</span>
        )}
      </td>
      <td className="px-3 py-4 whitespace-nowrap text-sm text-gray-900">
        {tx.date}
      </td>
      <td className="px-3 py-4 text-sm font-medium text-gray-900">
        {/* Option names wrap ("NVDA 02/23/2024 / 1080.00 C") so the table fits */}
        <div className="flex items-center gap-2 min-w-[7rem] max-w-[9rem]">
          <span>
            {tx.symbol || '—'}
            {nowCalled && <span className="block text-xs font-normal text-purple-700">now {nowCalled}</span>}
          </span>
          {status === 'fxError' && (
            <Tooltip content={tx.fx_error || 'FX rate error'}>
              <svg className="h-4 w-4 text-red-500" viewBox="0 0 20 20" fill="currentColor">
                <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" />
              </svg>
            </Tooltip>
          )}
          {status === 'ignored' && (
            <Tooltip content="Ignored: Stock Plan Activity is incomplete. Upload Charles Schwab Equity Awards file for complete transaction data (see 'Supported formats & export guides' in the Import section).">
              <span className="inline-flex items-center cursor-help">
                <svg className="h-4 w-4 text-gray-400" viewBox="0 0 20 20" fill="currentColor">
                  <path fillRule="evenodd" d="M13.477 14.89A6 6 0 015.11 6.524l8.367 8.368zm1.414-1.414L6.524 5.11a6 6 0 018.367 8.367zM18 10a8 8 0 11-16 0 8 8 0 0116 0z" clipRule="evenodd" />
                </svg>
              </span>
            </Tooltip>
          )}
          {status === 'incomplete' && (
            <Tooltip content="Missing price data - upload Equity Awards file for complete information">
              <svg className="h-4 w-4 text-yellow-500" viewBox="0 0 20 20" fill="currentColor">
                <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
              </svg>
            </Tooltip>
          )}
        </div>
      </td>
      <td className="px-3 py-4 whitespace-nowrap text-sm">
        <div className="flex items-center gap-2">
          <TypeBadge tx={tx} />
          {nonRelevantTooltip && (
            <Tooltip content={nonRelevantTooltip}>
              <svg className="h-4 w-4 text-gray-400 cursor-help" viewBox="0 0 20 20" fill="currentColor">
                <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z" clipRule="evenodd" />
              </svg>
            </Tooltip>
          )}
        </div>
      </td>
      <td className="px-3 py-4 whitespace-nowrap text-sm text-gray-900">
        {tx.quantity !== null ? (
          <div className="flex items-center gap-2">
            <span>{formatQuantity(tx.quantity)}</span>
            {hasSplit && tx.split_adjusted_quantity != null && (() => {
              const splitCount = tx.applied_splits?.length || 0
              const splitText = splitCount === 1 ? 'split' : 'splits'
              const dateText = splitDates ? ` on ${splitDates}` : ''

              return (
                <Tooltip content={`Split-adjusted quantity: ${formatQuantity(tx.split_adjusted_quantity)} ${getUnitLabel(tx)} (${tx.split_multiplier}x multiplier from ${splitCount} ${splitText}${dateText})`}>
                  <div className="flex items-center gap-1 text-[10px] px-1.5 py-0.5 bg-purple-50 text-purple-700 rounded border border-purple-200 cursor-help">
                    <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6" />
                    </svg>
                    <span className="font-mono">{tx.split_adjusted_quantity.toFixed(0)}</span>
                  </div>
                </Tooltip>
              )
            })()}
          </div>
        ) : '—'}
      </td>
      <td className="px-3 py-4 whitespace-nowrap text-sm text-gray-900">
        <MoneyCell tx={tx} gbp={tx.price_gbp} original={tx.price} isIncomplete={isIncomplete}>
          {tx.split_multiplier && tx.split_multiplier !== 1.0 && tx.split_adjusted_price != null && (() => {
            // Split-adjusted price, in GBP when converted, else in the broker's currency
            const adjusted = tx.split_adjusted_price_gbp != null
              ? formatGbp(tx.split_adjusted_price_gbp)
              : formatAmount(tx.split_adjusted_price, tx.currency)
            const originalNote = tx.currency !== 'GBP' && tx.split_adjusted_price_gbp != null
              ? ` (${formatAmount(tx.split_adjusted_price, tx.currency)})`
              : ''
            return (
              <Tooltip content={`Split-adjusted price: ${adjusted}${originalNote}/${getUnitLabel(tx, false)} (original price ÷ ${tx.split_multiplier})`}>
                <div className="flex items-center gap-1 text-[10px] px-1.5 py-0.5 bg-purple-50 text-purple-700 rounded border border-purple-200 cursor-help">
                  <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 17l-5-5m0 0l5-5m-5 5h12" />
                  </svg>
                  <span className="font-mono">{adjusted}</span>
                </div>
              </Tooltip>
            )
          })()}
        </MoneyCell>
      </td>
      <td className="px-3 py-4 whitespace-nowrap text-sm text-gray-900">
        <MoneyCell tx={tx} gbp={tx.value_gbp} original={tx.total} isIncomplete={isIncomplete} />
      </td>
      <td className="px-3 py-4 whitespace-nowrap text-sm text-gray-900">
        <MoneyCell tx={tx} gbp={tx.fee_gbp} original={tx.fee} currency={feeCurrency(tx)} hideZero isIncomplete={isIncomplete} />
      </td>
      <td className="px-3 py-4 text-sm text-gray-500">
        <div className="flex items-center gap-1.5">
          {tx.source}
          {communitySplit && (
            <Tooltip content="This stock split was fetched from community-maintained split data (coffee-cpu/stock-splits-data). It was not included in your broker CSV.">
              <span className="inline-flex px-1.5 py-0.5 text-[10px] font-semibold rounded-full bg-teal-100 text-teal-800 border border-teal-300">
                Community
              </span>
            </Tooltip>
          )}
        </div>
      </td>
    </>
  )
})

export function TransactionTableRows({ rows }: { rows: TransactionRow[] }) {
  const [hovered, setHovered] = useState<string | null>(null)
  return rows.map(row => {
    const { tx, status, isRelevant } = row
    const { background } = rowColours[status]
    const isHighlighted = hovered !== null && Boolean(tx.match_groups?.includes(hovered))
    const rowClassName = background
      ? `${background}${status === 'ignored' ? ' opacity-40' : ''}`
      : isHighlighted ? 'bg-brand-100 ring-2 ring-brand-400'
      : hovered ? 'opacity-30'
      : isRelevant ? '' : 'opacity-50'

    return (
      <tr
        key={tx.id}
        className={`transition-all duration-150 ${rowClassName}`}
        onMouseEnter={() => setHovered(tx.match_groups?.[0] ?? null)}
        onMouseLeave={() => setHovered(null)}
      >
        <TransactionCells row={row} isHighlighted={isHighlighted} />
      </tr>
    )
  })
}
