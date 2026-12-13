import { db } from './db'
import { runPipeline } from './pipeline'
import { FXSource, DEFAULT_FX_SOURCE } from '../types/fxSource'
import { CGTCalculationResult } from '../types/cgt'

/**
 * Process transactions from IndexedDB through the full pipeline
 * (deduplication, auto-splits, enrichment, CGT calculation — see `runPipeline`).
 *
 * Called only by the transaction store's `recalculate()`, which components
 * use after an import or a settings change.
 *
 * @param fxSource The FX source to use for currency conversion
 * @param autoSplitsEnabled Whether to auto-fetch stock splits from community data
 * @returns CGT calculation results (or null if no transactions)
 */
export async function processTransactionsFromDB(
  fxSource: FXSource = DEFAULT_FX_SOURCE,
  autoSplitsEnabled: boolean = true
): Promise<CGTCalculationResult | null> {
  // Read the rows and their import warnings from the same snapshot.
  const [rawTransactions, importedFiles] = await db.transaction('r', db.transactions, db.imported_files, () =>
    Promise.all([db.transactions.toArray(), db.imported_files.toArray()])
  )
  return runPipeline(rawTransactions, { fxSource, autoSplits: autoSplitsEnabled, importedFiles })
}
