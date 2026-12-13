import type { TaxYearSummary, DisposalRecord, Section104Pool, DataNotices } from '../../types/cgt'
import type { EnrichedTransaction } from '../../types/transaction'
import { renderAllFeaturePDFSections } from '../cgt/taxYearFeatures/pdfRenderers'
import { formatGbp } from '../../utils/currency'
import { getSa100ForeignDividendsLimit } from '../cgt/reporting'
import { createStyles, TEXT, LOSS, type ReportSection } from './reportStyles'
import { quantityWithUnit, renderDisposalDetails } from './disposalDetails'
import { renderTransactionAppendix } from './transactionAppendix'
import { REPORT_FONTS } from './fonts'
import {
  dividendLines,
  findReportDataIssues,
  importWarnings,
  fxSourcesUsed,
  poolBalancesAt,
  sa108Rows,
} from './reportData'
import {
  type TransactionHistoryScope,
  formatReportDate,
  formatQuantity,
} from './transactionHistory'

/**
 * CGT report PDF document, shared by the web app's "Export PDF" button and the
 * CLI's `--format pdf`, so both produce the same report.
 *
 * The @react-pdf/renderer module is passed in rather than imported, so the web
 * app can keep lazy-loading it while the CLI bundles it.
 */
type PdfLibrary = typeof import('@react-pdf/renderer')

/**
 * The SA100 box 6 alternative for small foreign dividends, as a sentence
 * (empty when the limit hasn't been checked for the year)
 */
function foreignDividendsBoxSixNote(taxYear: string): string {
  const limit = getSa100ForeignDividendsLimit(taxYear)
  if (limit === null) return ''
  return `If all your dividends come to £${limit.toLocaleString('en-GB')} or less and your only other foreign income ` +
    'is untaxed interest of up to £2,000, foreign dividends can go in box 6 of SA100 instead, as the amount ' +
    'received, with the tax withheld in box 7. '
}

export type ReactPdfLibrary = Pick<PdfLibrary, 'Document' | 'Page' | 'Text' | 'View' | 'StyleSheet'>

export interface PDFDocumentProps {
  taxYearSummary: TaxYearSummary
  disposals: DisposalRecord[]
  transactions: EnrichedTransaction[]
  dataNotices?: DataNotices
  /** Which transactions to list in the transaction history appendix (default: none) */
  transactionHistory?: TransactionHistoryScope
  /** Section 104 pools from the CGT result, for the year-end holdings table */
  section104Pools?: Map<string, Section104Pool>
  /** What made the report, shown after the date in the footer, e.g. "cgt-visualiser 0.7.0" (the CLI) */
  generatedBy?: string
}

/** Dividend boxes with more holdings than this may split across pages rather than overflow one */
const MAX_UNBROKEN_DIVIDEND_LINES = 30

export const REPORT_DISCLAIMER =
  'This report is an estimate produced by Capital Gains Tax Visualiser from the transactions you imported, ' +
  "using HMRC's same-day, 30-day and Section 104 matching rules. It is not tax advice and may be wrong or " +
  'incomplete: it only knows about the transactions you imported, and it does not apply losses brought ' +
  'forward from earlier years or any other reliefs. Check the figures against your broker statements and ' +
  'HMRC helpsheet HS284, or ask a qualified adviser, before filing.'

function createCGTReportDocument(
  Document: PdfLibrary['Document'],
  Page: PdfLibrary['Page'],
  Text: PdfLibrary['Text'],
  View: PdfLibrary['View'],
  styles: ReportSection['styles']
) {
  return ({ taxYearSummary, disposals, transactions, transactionHistory = 'none', section104Pools, dataNotices, generatedBy }: PDFDocumentProps) => {
    const section = { Text, View, styles }
    const formatCurrency = formatGbp
    const formatDate = formatReportDate

    const issues = findReportDataIssues(taxYearSummary, disposals, transactions, section104Pools)
    const hasIssues = issues.missingFx.length > 0 || issues.incompleteDisposals.length > 0
    const fxSources = fxSourcesUsed(taxYearSummary, disposals, transactions)
    const warnings = importWarnings(transactions, dataNotices)
    const sa108 = sa108Rows(taxYearSummary.taxYear, disposals)
    // Same-day sales of one asset were combined into one disposal: the SA108
    // count is then lower than the number of sales listed under Disposal Details
    const sameDaySalesCombined = sa108.reduce((n, row) => n + row.numberOfDisposals, 0) < disposals.length
    const dividends = dividendLines(taxYearSummary, transactions)
    const hasInterest = taxYearSummary.totalInterest > 0
    const poolBalances = poolBalancesAt(section104Pools, taxYearSummary.endDate)

    return (
      <Document>
        <Page size="A4" style={styles.page}>
          {/* Title */}
          <Text style={styles.title}>Capital Gains Tax Report</Text>
          <Text style={{ fontSize: 12, marginBottom: 4, color: '#6b7280' }}>
            Tax Year {taxYearSummary.taxYear} ({formatDate(taxYearSummary.startDate)} to {formatDate(taxYearSummary.endDate)})
          </Text>
          <Text style={{ fontSize: 8, marginBottom: 20, color: '#6b7280' }}>
            {fxSources.length > 0
              ? `Exchange rates: ${fxSources.join(', ')}`
              : issues.missingFx.length > 0
                ? 'Exchange rates: missing (see warning below)'
                : 'Exchange rates: none needed (all amounts are in GBP)'}
          </Text>

          {warnings.length > 0 && (
            <View style={styles.warningBox} wrap={false}>
              <Text style={styles.warningTitle}>Check your imports across all tax years</Text>
              {warnings.map(warning => <Text key={warning} style={styles.warningText}>• {warning}</Text>)}
            </View>
          )}

          {/* Data problems that make the figures below wrong or incomplete */}
          {hasIssues && (
            <View style={styles.warningBox} wrap={false}>
              <Text style={styles.warningTitle}>Check before filing: this report is incomplete</Text>
              {issues.missingFx.map(({ currency, count }) => (
                <Text key={currency} style={styles.warningText}>
                  {`• No GBP exchange rate for ${count} ${currency} transaction(s) used in this report. ` +
                    'Their GBP values are counted as £0, so the gains or income that depend on them are wrong. ' +
                    'Add the missing rates and generate the report again.'}
                </Text>
              ))}
              {issues.incompleteDisposals.length > 0 && (
                <Text style={styles.warningText}>
                  {`• ${issues.incompleteDisposals.length} disposal(s) sold more than the imported history shows was acquired (` +
                    issues.incompleteDisposals
                      .map(d => `${d.disposal.symbol} on ${formatDate(d.disposal.date)}: ${quantityWithUnit(d.unmatchedQuantity ?? 0, d.disposal)} unmatched`)
                      .join('; ') +
                    '). Only the matched part of each is included: the proceeds, costs and gain of the unmatched ' +
                    'quantity are left out of every total in this report. Import earlier history, or work out their ' +
                    'gain from your own purchase records.'}
                </Text>
              )}
            </View>
          )}

          {/* Tax Year Summary */}
          <Text style={styles.subtitle}>Tax Year Summary</Text>
          <View style={styles.summaryBox}>
            <View style={styles.summaryRow}>
              <Text style={styles.summaryLabel}>Total Disposals</Text>
              <Text style={styles.summaryValue}>{taxYearSummary.totalDisposals}</Text>
            </View>
            <View style={styles.summaryRow}>
              <Text style={styles.summaryLabel}>Total Proceeds</Text>
              <Text style={styles.summaryValue}>{formatCurrency(taxYearSummary.totalProceedsGbp)}</Text>
            </View>
            <View style={styles.summaryRow}>
              <Text style={styles.summaryLabel}>Total Allowable Costs</Text>
              <Text style={styles.summaryValue}>{formatCurrency(taxYearSummary.totalAllowableCostsGbp)}</Text>
            </View>
            <View style={styles.summaryRow}>
              <Text style={styles.summaryLabel}>Total Gains</Text>
              <Text style={styles.summaryValue}>
                {formatCurrency(taxYearSummary.totalGainsGbp)}
              </Text>
            </View>
            <View style={styles.summaryRow}>
              <Text style={styles.summaryLabel}>Total Losses</Text>
              <Text style={[styles.summaryValue, taxYearSummary.totalLossesGbp < 0 ? { color: LOSS } : {}]}>
                {formatCurrency(taxYearSummary.totalLossesGbp)}
              </Text>
            </View>
            <View style={styles.totalRow}>
              <Text style={styles.totalLabel}>Net Gain/Loss</Text>
              <Text style={[styles.totalValue, { color: taxYearSummary.netGainOrLossGbp >= 0 ? TEXT : LOSS }]}>
                {formatCurrency(taxYearSummary.netGainOrLossGbp)}
              </Text>
            </View>
            <View style={[styles.summaryRow, { marginTop: 6 }]}>
              <Text style={styles.summaryLabel}>Annual Exempt Amount</Text>
              <Text style={styles.summaryValue}>{formatCurrency(taxYearSummary.annualExemptAmount)}</Text>
            </View>
            <View style={styles.totalRow}>
              <Text style={styles.totalLabel}>Taxable Gain</Text>
              <Text style={styles.totalValue}>
                {formatCurrency(taxYearSummary.taxableGainGbp)}
              </Text>
            </View>
          </View>

          {/* SA108 figures, per section of the form */}
          {sa108.length > 0 && (
            <View wrap={false}>
              <Text style={styles.subtitle}>SA108 Capital Gains Summary</Text>
              <View style={styles.summaryBox}>
                {sa108.map(row => {
                  const box = (n: string | undefined) => (n ? ` (box ${n})` : '')
                  return (
                    <View key={row.category} style={{ marginBottom: 8 }}>
                      <Text style={{ fontSize: 9, fontFamily: REPORT_FONTS.monoBold, marginBottom: 3 }}>
                        {row.section ? `${row.label}: "${row.section}" section` : row.label}
                      </Text>
                      {([
                        ['Number of disposals', row.boxes?.number, String(row.numberOfDisposals)],
                        ['Disposal proceeds', row.boxes?.proceeds, formatCurrency(row.proceedsGbp)],
                        ['Allowable costs (including purchase price)', row.boxes?.costs, formatCurrency(row.costsGbp)],
                        ['Gains in the year, before losses', row.boxes?.gains, formatCurrency(row.gainsGbp)],
                        ['Losses in the year', row.boxes?.losses, formatCurrency(row.lossesGbp)],
                      ] as const).map(([label, n, value]) => (
                        <View key={label} style={styles.summaryRow}>
                          <Text style={styles.summaryLabel}>{label + box(n)}</Text>
                          <Text style={styles.summaryValue}>{value}</Text>
                        </View>
                      ))}
                    </View>
                  )
                })}
                <Text style={styles.note}>
                  {(sameDaySalesCombined
                    ? 'Sales of the same asset on the same day are one disposal (TCGA92/S105(1)(a)), with their gains ' +
                      'and losses netted. '
                    : '') + 'Losses are shown as positive amounts, as on the form.'}
                </Text>
              </View>
            </View>
          )}

          {/* Dividend and interest income */}
          {(dividends.length > 0 || hasInterest) && (
            // Kept on one page unless it is too long to fit
            <View wrap={dividends.length > MAX_UNBROKEN_DIVIDEND_LINES}>
              <Text style={styles.subtitle} minPresenceAhead={60}>Dividend and Interest Income</Text>
              <View style={styles.summaryBox}>
                {dividends.length > 0 && (
                  <>
                    <View style={[styles.summaryRow, { borderBottomWidth: 1, borderBottomColor: '#e5e7eb', paddingBottom: 2 }]}>
                      <Text style={[styles.summaryLabel, { width: '50%', fontFamily: REPORT_FONTS.monoBold }]}>Dividends by holding</Text>
                      <Text style={[styles.summaryLabel, { width: '25%', textAlign: 'right', fontFamily: REPORT_FONTS.monoBold }]}>Gross</Text>
                      <Text style={[styles.summaryLabel, { width: '25%', textAlign: 'right', fontFamily: REPORT_FONTS.monoBold }]}>Tax withheld</Text>
                    </View>
                    {dividends.map(line => (
                      <View key={line.symbol} style={styles.summaryRow} wrap={false}>
                        <Text style={[styles.summaryLabel, { width: '50%' }]}>{line.symbol}</Text>
                        <Text style={[styles.summaryLabel, { width: '25%', textAlign: 'right' }]}>{formatCurrency(line.grossGbp)}</Text>
                        <Text style={[styles.summaryLabel, { width: '25%', textAlign: 'right' }]}>{formatCurrency(line.withheldGbp)}</Text>
                      </View>
                    ))}
                    <View style={[styles.summaryRow, { borderTopWidth: 1, borderTopColor: '#e5e7eb', paddingTop: 2 }]}>
                      <Text style={[styles.summaryValue, { width: '50%' }]}>Total dividends</Text>
                      <Text style={[styles.summaryValue, { width: '25%', textAlign: 'right' }]}>{formatCurrency(taxYearSummary.grossDividendsGbp)}</Text>
                      <Text style={[styles.summaryValue, { width: '25%', textAlign: 'right' }]}>{formatCurrency(taxYearSummary.totalWithholdingTaxGbp)}</Text>
                    </View>
                  </>
                )}
                {hasInterest && (
                  <View style={[styles.summaryRow, { marginTop: dividends.length > 0 ? 6 : 0 }]}>
                    <Text style={[styles.summaryValue, { width: '50%' }]}>Interest</Text>
                    <Text style={[styles.summaryValue, { width: '25%', textAlign: 'right' }]}>{formatCurrency(taxYearSummary.grossInterestGbp)}</Text>
                    <Text style={[styles.summaryValue, { width: '25%', textAlign: 'right' }]}>{formatCurrency(taxYearSummary.interestWithholdingTaxGbp)}</Text>
                  </View>
                )}
                <Text style={styles.note}>
                  {'This report cannot tell UK income from foreign income. Dividends from UK companies and UK funds, and ' +
                    'UK interest, go on the main tax return (SA100). Dividends and interest from abroad, including from ' +
                    'Irish-domiciled funds, go on the Foreign pages (SA106), where you may be able to claim Foreign Tax ' +
                    'Credit Relief for tax withheld. ' +
                    foreignDividendsBoxSixNote(taxYearSummary.taxYear) +
                    'Dividends and interest are income, not capital gains.'}
                </Text>
              </View>
            </View>
          )}

          {/* Tax Year Features - dynamically rendered based on registry */}
          {renderAllFeaturePDFSections(taxYearSummary.features, {
            Text,
            View,
            styles,
            formatCurrency,
          })}

          {renderDisposalDetails(section, disposals)}

          {/* Section 104 holdings at the year end */}
          {poolBalances.length > 0 && (
            <View>
              {/* The heading and column headings stay together, with at least one row after them */}
              <View wrap={false} minPresenceAhead={20}>
                <Text style={styles.subtitle}>{`Section 104 Holdings at ${formatDate(taxYearSummary.endDate)}`}</Text>
                <View style={styles.tableHeader}>
                  <Text style={[styles.tableHeaderCell, { width: '40%' }]}>Asset</Text>
                  <Text style={[styles.tableHeaderCell, { width: '20%', textAlign: 'right' }]}>Quantity</Text>
                  <Text style={[styles.tableHeaderCell, { width: '20%', textAlign: 'right' }]}>Pool cost</Text>
                  <Text style={[styles.tableHeaderCell, { width: '20%', textAlign: 'right' }]}>Average cost</Text>
                </View>
              </View>
              <View style={styles.table}>
                {poolBalances.map(pool => (
                  <View key={pool.symbol} style={styles.tableRow} wrap={false}>
                    <Text style={[styles.tableCell, { width: '40%' }]}>{pool.symbol}</Text>
                    <Text style={[styles.tableCell, { width: '20%', textAlign: 'right' }]}>{formatQuantity(pool.quantity)}</Text>
                    <Text style={[styles.tableCell, { width: '20%', textAlign: 'right' }]}>{formatCurrency(pool.costGbp)}</Text>
                    <Text style={[styles.tableCell, { width: '20%', textAlign: 'right' }]}>{formatCurrency(pool.costGbp / pool.quantity)}</Text>
                  </View>
                ))}
              </View>
              <Text style={styles.note}>
                The cost carried forward for next year's disposals. Quantities are adjusted for any later stock splits.
              </Text>
            </View>
          )}

          {renderTransactionAppendix(section, { transactions, disposals, taxYearSummary, transactionHistory })}

          {/* Disclaimer */}
          <View style={styles.disclaimer} wrap={false}>
            <Text>{REPORT_DISCLAIMER}</Text>
          </View>

          {/* Footer */}
          <View style={styles.footer} fixed>
            <View>
              <Text style={[styles.footerText, styles.footerBold]}>Capital Gains Tax Visualiser • cgtvisualiser.co.uk</Text>
              <Text style={styles.footerText}>Free, open source, privacy focused tool</Text>
            </View>
            <View>
              <Text style={[styles.footerText, { textAlign: 'right' }]}>
                {`Generated ${new Date().toLocaleDateString('en-GB')}${generatedBy ? ` by ${generatedBy}` : ''}`}
              </Text>
              {/* Space for the page number, drawn separately below */}
              <Text style={styles.footerText}> </Text>
            </View>
          </View>
          {/* Page number, on top of the footer. Its style must not set a unitless
              lineHeight: react-pdf re-applies it on every page for fixed
              render-prop text, so it compounds until rendering fails. */}
          <Text
            fixed
            style={styles.pageNumber}
            render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`}
          />
        </Page>
      </Document>
    )
  }
}

/** Build the report document for one tax year */
export function buildCGTReportDocument(
  { Document, Page, Text, View, StyleSheet }: ReactPdfLibrary,
  props: PDFDocumentProps
) {
  const styles = createStyles(StyleSheet)
  const CGTReportDocument = createCGTReportDocument(Document, Page, Text, View, styles)
  return <CGTReportDocument {...props} />
}
