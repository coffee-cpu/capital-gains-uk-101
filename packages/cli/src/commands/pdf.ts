import { Document, Page, Text, View, StyleSheet, renderToBuffer, Font } from '@react-pdf/renderer'
import { buildCGTReportDocument } from '../../../../src/lib/pdf/cgtReportDocument'
import { registerReportFonts } from '../../../../src/lib/pdf/fonts'
// Bundled into dist/cli.js as data URLs (see build.mjs), so the CLI stays one file
import monoRegular from '../../../../src/lib/pdf/fonts/IBMPlexMono-Regular.ttf'
import monoSemiBold from '../../../../src/lib/pdf/fonts/IBMPlexMono-SemiBold.ttf'
import { CGTCalculationResult } from '../../../../src/types/cgt'
import { CLI_NAME, CLI_VERSION, CliError } from '../meta'

/**
 * Render one tax year's PDF report with the same document the web app's
 * "Export PDF" button uses.
 */
export async function renderPdfReport(
  result: CGTCalculationResult | null,
  taxYear: string,
  includeTransactions: boolean
): Promise<Buffer> {
  const taxYearSummary = result?.taxYearSummaries.find(s => s.taxYear === taxYear)
  if (!result || !taxYearSummary) {
    const available = (result?.taxYearSummaries.map(s => s.taxYear) ?? []).sort()
    throw new CliError(
      `No disposals or income in tax year ${taxYear}, so there is no report to write.` +
        (available.length > 0 ? ` Tax years with data: ${available.join(', ')}.` : '')
    )
  }

  registerReportFonts(Font, { regular: monoRegular, semiBold: monoSemiBold })
  const doc = buildCGTReportDocument(
    { Document, Page, Text, View, StyleSheet },
    {
      taxYearSummary,
      disposals: result.disposals.filter(d => d.taxYear === taxYear),
      transactions: result.transactions,
      transactionHistory: includeTransactions ? 'all' : 'none',
      section104Pools: result.section104Pools,
      dataNotices: result.dataNotices,
      generatedBy: `${CLI_NAME} ${CLI_VERSION}`,
    }
  )
  return renderToBuffer(doc)
}
