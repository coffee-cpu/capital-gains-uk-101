import { importCSVText } from '../../../../src/lib/import'
import { runPipeline } from '../../../../src/lib/pipeline'
import { CGTCalculationResult, ImportDetails } from '../../../../src/types/cgt'
import { FXSource } from '../../../../src/types/fxSource'
import { GenericTransaction } from '../../../../src/types/transaction'
import { InputFile } from '../inputs'
import { CliError, ExitCode } from '../meta'
import { buildCalculateReport, CalculateReport, ReportInput, ReportWarning } from '../report'

export interface CalculateOptions {
  taxYear: string | null
  fxSource: FXSource
  autoSplits: boolean
  offline: boolean
  details: boolean
}

/**
 * Import every file, run the shared pipeline (same code as the web app) and
 * build the JSON report.
 */
export async function calculate(files: InputFile[], options: CalculateOptions): Promise<CalculateReport> {
  return (await calculateWithResult(files, options)).report
}

/** Like `calculate`, but also returns the engine's raw result (used for the PDF report) */
export async function calculateWithResult(
  files: InputFile[],
  options: CalculateOptions
): Promise<{ report: CalculateReport; result: CGTCalculationResult | null }> {
  const inputs: ReportInput[] = []
  const warnings: ReportWarning[] = []
  const importedFiles: ImportDetails[] = []
  const transactions: GenericTransaction[] = []
  const seen = new Set<string>()

  for (const file of files) {
    // Same rule as the web app: a file with the same contents is imported once
    if (seen.has(file.fileId)) {
      warnings.push({
        code: 'DUPLICATE_FILE',
        message: `"${file.path}" has the same contents as an earlier input and was skipped.`,
      })
      continue
    }
    seen.add(file.fileId)

    let imported
    try {
      imported = importCSVText(file.text, file.fileId)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new CliError(`"${file.path}": ${reason} Run \`cgt-visualiser brokers\` to see supported formats.`, ExitCode.INPUT)
    }
    inputs.push({ file: file.path, broker: imported.broker, transactions: imported.transactions.length })
    transactions.push(...imported.transactions)
    importedFiles.push({ fileId: file.fileId, filename: file.path, skippedRows: imported.skippedRows })
  }

  const result = await runPipeline(transactions, {
    importedFiles,
    fxSource: options.fxSource,
    autoSplits: options.autoSplits,
  })

  return { report: buildCalculateReport(result, { ...options, inputs, warnings }), result }
}
