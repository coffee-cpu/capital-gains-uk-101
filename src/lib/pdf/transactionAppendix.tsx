import type { DisposalRecord, TaxYearSummary } from '../../types/cgt'
import type { EnrichedTransaction } from '../../types/transaction'
import type { ReportSection } from './reportStyles'
import {
  type TransactionHistoryScope,
  transactionHistoryRows,
  formatReportDate,
  formatTransactionType,
  transactionTableCells,
} from './transactionHistory'

interface AppendixData {
  transactions: EnrichedTransaction[]
  disposals: DisposalRecord[]
  taxYearSummary: TaxYearSummary
  transactionHistory: TransactionHistoryScope
}

export function renderTransactionAppendix(
  { Text, View, styles }: ReportSection,
  { transactions, disposals, taxYearSummary, transactionHistory }: AppendixData
) {
  const rows = transactionHistoryRows(transactions, taxYearSummary, transactionHistory, disposals)
  if (rows.length === 0) return null

  // The row selector already excludes empty cash rows.
  const historyRows = rows.map(tx => ({ tx, cells: transactionTableCells(tx)! }))
  const laterMatchedRows = rows.filter(tx => tx.date > taxYearSummary.endDate).length
  const hasForeignRows = historyRows.some(({ cells }) => cells.original != null)
  // Column widths; an FX rate column is added when any row is in another currency
  const columns = hasForeignRows
    ? { date: '10%', type: '18%', symbol: '14%', quantity: '9%', price: '13%', value: '14%', fee: '11%', fxRate: '11%' }
    : { date: '11%', type: '23%', symbol: '20%', quantity: '11%', price: '12%', value: '12%', fee: '11%', fxRate: '0%' }

  // A GBP figure, with the broker's own amount under it for a row in another currency
  const amount = (width: string, gbp: string, original: string | undefined) => (
    <View style={{ width }}>
      <Text style={[styles.tableCell, { textAlign: 'right' }]}>{gbp}</Text>
      {original != null && original !== '-' && (
        <Text style={[styles.tableCell, styles.originalAmount]}>{original}</Text>
      )}
    </View>
  )

  return (
    <>
      <Text style={styles.subtitle} break>
        {transactionHistory === 'tax-year'
          ? `Transaction History (${formatReportDate(taxYearSummary.startDate)} to ${formatReportDate(taxYearSummary.endDate)})`
          : `Transaction History (all imported transactions to ${formatReportDate(taxYearSummary.endDate)})`}
      </Text>
      <View style={styles.table}>
        {/* Table Header */}
        <View style={styles.tableHeader}>
          <Text style={[styles.tableHeaderCell, { width: columns.date }]}>Date</Text>
          <Text style={[styles.tableHeaderCell, { width: columns.type }]}>Type</Text>
          <Text style={[styles.tableHeaderCell, { width: columns.symbol }]}>Symbol</Text>
          <Text style={[styles.tableHeaderCell, { width: columns.quantity, textAlign: 'right' }]}>Qty</Text>
          <Text style={[styles.tableHeaderCell, { width: columns.price, textAlign: 'right' }]}>Price</Text>
          <Text style={[styles.tableHeaderCell, { width: columns.value, textAlign: 'right' }]}>Value</Text>
          <Text style={[styles.tableHeaderCell, { width: columns.fee, textAlign: 'right' }]}>Fee</Text>
          {hasForeignRows && (
            <Text style={[styles.tableHeaderCell, { width: columns.fxRate, textAlign: 'right' }]}>FX rate</Text>
          )}
        </View>
        {/* Table Rows */}
        {historyRows.map(({ tx, cells }) => (
          <View key={tx.id} style={[styles.tableRow, styles.historyRow]} wrap={false}>
            <Text style={[styles.tableCell, { width: columns.date }]}>{formatReportDate(tx.date)}</Text>
            <Text style={[styles.tableCell, { width: columns.type }]}>{formatTransactionType(tx.type)}</Text>
            <Text style={[styles.tableCell, { width: columns.symbol }]}>{cells.symbol}</Text>
            <Text style={[styles.tableCell, { width: columns.quantity, textAlign: 'right' }]}>{cells.quantity}</Text>
            {amount(columns.price, cells.price, cells.original?.price)}
            {amount(columns.value, cells.value, cells.original?.value)}
            {amount(columns.fee, cells.fee, cells.original?.fee)}
            {hasForeignRows && (
              <Text style={[styles.tableCell, { width: columns.fxRate, textAlign: 'right' }]}>
                {cells.fxRate ?? '-'}
              </Text>
            )}
          </View>
        ))}
      </View>
      {hasForeignRows && (
        <Text style={styles.note}>
          {'Amounts are in GBP. For a transaction in another currency, the amount from your broker\'s ' +
            'statement is shown under each GBP figure, and the FX rate is the number of units of that ' +
            'currency per £1 used to convert it.'}
        </Text>
      )}
      {laterMatchedRows > 0 && (
        <Text style={styles.note}>
          {`The last ${laterMatchedRows === 1 ? 'row is a purchase' : `${laterMatchedRows} rows are purchases`} ` +
            `after ${formatReportDate(taxYearSummary.endDate)} that disposals in this tax year were matched to ` +
            `(30-day rule or a short sale's covering purchase), so ${laterMatchedRows === 1 ? 'it sets' : 'they set'} their cost.`}
        </Text>
      )}
    </>
  )
}
