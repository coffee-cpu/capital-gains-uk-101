import { describeSkippedRows, importCSVText, skippedRowSummary } from '../../../../src/lib/import'
import { applyTickerChanges } from '../../../../src/lib/corporateActions/tickerChanges'
import { inferSplitRatios } from '../../../../src/lib/splits/inferSplitRatios'
import { genericCSVExportProblem, transactionsToGenericCSV } from '../../../../src/utils/csvExport'
import { deduplicateTransactions } from '../../../../src/utils/deduplication'
import { BrokerType } from '../../../../src/types/broker'
import { GenericTransaction } from '../../../../src/types/transaction'
import { InputFile } from '../inputs'
import { CliError, ExitCode } from '../meta'

/**
 * Convert broker exports to one Generic CSV, the same format as the web app's
 * "Export Generic CSV". Edit it to fix or add rows, then pass it to `calculate`.
 *
 * Applies the same import rules as `calculate` (duplicate files skipped, Schwab
 * Stock Plan Activity covered by Equity Awards removed, ignored rows dropped)
 * so the Generic CSV calculates to the same capital gains. That includes missing
 * Schwab split ratios, which can only be worked out while the rows still say
 * they are Schwab's. They are marked as worked out, and `calculate` still prefers
 * split data to them.
 */
export function normalize(files: InputFile[]): {
  csv: string
  transactions: number
  skippedFiles: string[]
  /** Files with unreadable rows and any missing Schwab award prices */
  skippedRowMessages: string[]
  /** Rows dropped because an identical row from the same broker is in another input file */
  overlappingRows: number
} {
  const transactions: GenericTransaction[] = []
  const seenFileIds = new Set<string>()
  const skippedFiles: string[] = []
  const skippedRowMessages: string[] = []

  for (const file of files) {
    if (seenFileIds.has(file.fileId)) {
      skippedFiles.push(file.path)
      continue
    }
    seenFileIds.add(file.fileId)
    try {
      const imported = importCSVText(file.text, file.fileId)
      transactions.push(...imported.transactions)
      if (imported.skippedRows.length > 0) {
        skippedRowMessages.push(
          `"${file.path}": ${skippedRowSummary(imported.skippedRows)} ` +
          `(${describeSkippedRows(imported.skippedRows, 5)})`
        )
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new CliError(`"${file.path}": ${reason}`, ExitCode.INPUT)
    }
  }

  const { transactions: deduplicated, overlappingRows } = deduplicateTransactions(transactions)
  // Check after deduplication so a matching Equity Awards file resolves the gap.
  const missingAwards = deduplicated.filter(tx => tx.source === BrokerType.SCHWAB && tx.ignored && tx.incomplete)
  if (missingAwards.length) {
    const symbols = [...new Set(missingAwards.map(tx => tx.symbol))]
    const rows = missingAwards.length === 1 ? 'row' : 'rows'
    skippedRowMessages.push(
      `Left out ${missingAwards.length} Schwab Stock Plan Activity ${rows} for ${symbols.join(', ')} with no price. ` +
      'Include the matching Equity Awards export to supply the missing purchases.'
    )
  }
  const problem = genericCSVExportProblem(deduplicated)
  if (problem) throw new CliError(problem, ExitCode.INPUT)
  const { transactions: withRatios } = inferSplitRatios(applyTickerChanges(deduplicated), [])
  const kept = withRatios.filter(tx => !tx.ignored)
  return {
    csv: transactionsToGenericCSV(kept) + '\n',
    transactions: kept.length,
    skippedFiles,
    skippedRowMessages,
    overlappingRows: overlappingRows.length,
  }
}
