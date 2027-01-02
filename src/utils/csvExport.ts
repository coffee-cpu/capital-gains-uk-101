import { BrokerType } from '../types/broker'
import { GenericTransaction } from '../types/transaction'
import { executionReference } from '../lib/executionReference'
import { isCryptoSource } from '../lib/assetIdentity'

// Generic CSV has no contract terms or short direction. Refuse a partial
// export even if the other rows in the file could be converted safely.
export function genericCSVExportProblem(transactions: GenericTransaction[]): string | null {
  const unsupported = transactions.filter(tx => !tx.ignored && (
    tx.is_short_sell || tx.type.startsWith('OPTIONS_') || tx.option_type ||
    tx.underlying_symbol || tx.contract_size != null || tx.strike_price != null || tx.expiration_date
  ))
  if (!unsupported.length) return null
  return `${unsupported.length} transaction(s) are options or short sells (including ${unsupported[0].symbol}). ` +
    'Generic CSV cannot preserve the contract terms or short direction. Use the original broker files to keep the calculated gains accurate.'
}

/**
 * Export transactions to Generic CSV format and trigger a browser download
 * @param transactions Array of transactions to export
 * @param filename Optional filename (defaults to csvExportFileName)
 */
export function exportTransactionsToCSV(
  transactions: GenericTransaction[],
  filename: string = csvExportFileName(transactions)
): void {
  const csvContent = transactionsToGenericCSV(transactions)

  // Create blob and trigger download
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' })
  const link = document.createElement('a')
  const url = URL.createObjectURL(blob)

  link.setAttribute('href', url)
  link.setAttribute('download', filename)
  link.style.visibility = 'hidden'
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

/**
 * File name for a Generic CSV export, from the first and last transaction dates,
 * e.g. cgt-visualiser-transactions-2020-06-15-to-2025-08-12.csv
 */
export function csvExportFileName(transactions: GenericTransaction[]): string {
  const dates = transactions.map(tx => tx.date).sort()
  if (dates.length === 0) return 'cgt-visualiser-transactions.csv'
  const first = dates[0]
  const last = dates[dates.length - 1]
  const range = first === last ? first : `${first}-to-${last}`
  return `cgt-visualiser-transactions-${range}.csv`
}

/**
 * Serialise transactions as Generic CSV text (oldest first)
 */
export function transactionsToGenericCSV(transactions: GenericTransaction[]): string {
  const problem = genericCSVExportProblem(transactions)
  if (problem) throw new Error(problem)

  // Define CSV headers matching Generic CSV format
  const headers = [
    'date',
    'type',
    'symbol',
    'currency',
    'name',
    'quantity',
    'price',
    'total',
    'fee',
    'fee_currency',
    'notes',
    'split_ratio',
    'isin',
    'asset_class',
    'gross_dividend',
    'withholding_tax',
    'execution_ref'
  ]

  // Sort transactions by date (oldest first)
  const sortedTransactions = transactions.filter(tx => !tx.ignored).sort((a, b) => {
    return new Date(a.date).getTime() - new Date(b.date).getTime()
  })

  // Convert transactions to CSV rows
  const rows = sortedTransactions.map(tx => {
    // IB signs separate tax rows as cash movements. Keep refunds negative
    // in the withholding column when the original broker identity is lost.
    const withholding = tx.source === BrokerType.INTERACTIVE_BROKERS &&
      (tx.type === 'TAX_ON_DIVIDEND' || tx.type === 'TAX_ON_INTEREST') && tx.total != null
      ? -tx.total : tx.withholdingTax
    return [
      tx.date,
      tx.type,
      tx.symbol,
      tx.currency,
      tx.name || '',
      tx.quantity !== null ? tx.quantity.toString() : '',
      tx.price !== null ? tx.price.toString() : '',
      tx.total !== null ? tx.total.toString() : '',
      tx.fee !== null ? tx.fee.toString() : '',
      tx.fee_currency ?? '',
      tx.notes || '',
      tx.ratio || '',
      tx.isin || '',
      // Write only what the source said: the crypto exchange is lost once
      // the source becomes "Generic CSV". A cryptocurrency price is still in
      // the file, so that rule still applies on re-import; writing it out
      // would freeze a guess (e.g. an unlisted fiat code) as a stated value
      tx.asset_class ?? (isCryptoSource(tx.source) ? 'crypto' : ''),
      tx.grossDividend?.toString() ?? '',
      withholding?.toString() ?? '',
      executionReference(tx) ?? ''
    ]
  })

  // Combine headers and rows
  return [
    headers.join(','),
    ...rows.map(row => row.map(escapeCSVField).join(','))
  ].join('\n')
}

/**
 * Escape CSV field value
 * - Wrap in quotes if contains comma, newline, or quote
 * - Double any quotes inside the value
 */
function escapeCSVField(value: string): string {
  if (value.includes(',') || value.includes('\n') || value.includes('"')) {
    return `"${value.replace(/"/g, '""')}"`
  }
  return value
}
