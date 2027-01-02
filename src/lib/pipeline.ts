import { ibStatementRows, replayIBOptions } from './ibOptions'
import { ambiguousAssetRows, holdingSymbol, isCryptoasset } from './assetIdentity'
import { applyAdjustedContracts } from './corporateActions/adjustedContracts'
import { resolveOptionSplits } from './corporateActions/optionSplits'
import { applyTickerChanges, findTickerChanges } from './corporateActions/tickerChanges'
import { deduplicateTransactions } from '../utils/deduplication'
import { findSplitConflicts } from './enrichment/enrichers/splitEnricher'
import { matchSymbolsByIsin } from './symbolMatching'
import { enrichTransactions } from './enrichment'
import { calculateCGT } from './cgt/engine'
import { findSplitsWithoutRatio, getAutoSplitsForTransactions, hasUsableRatio, HOLDING_TYPES } from './splits/splitLookupService'
import { inferSplitRatios, setAsideInferredRatios } from './splits/inferSplitRatios'
import { SplitDataSource, JsDelivrSplitSource } from './splits/splitDataSource'
import { withinSplitWindow } from './splits/splitWindow'
import { FXSource, DEFAULT_FX_SOURCE } from '../types/fxSource'
import { CGTCalculationResult, ImportDetails } from '../types/cgt'
import { GenericTransaction, TransactionWithHolding } from '../types/transaction'

export interface PipelineOptions {
  importedFiles?: ImportDetails[]
  /** As-of date for inferred IB option expiries (YYYY-MM-DD, defaults to today in UTC) */
  referenceDate?: string
  /** The FX source to use for currency conversion */
  fxSource?: FXSource
  /** Whether to auto-fetch stock splits from community data */
  autoSplits?: boolean
  /** Split data source override (defaults to the jsDelivr CDN) */
  splitSource?: SplitDataSource
}

/**
 * Run raw transactions through the full calculation pipeline:
 * 1. Deduplicate (rows repeated across overlapping imports, and incomplete
 *    Stock Plan Activity when Equity Awards exists)
 * 2. Inject auto-fetched stock splits (if enabled)
 * 3. Give one symbol to each security across brokers (by ISIN)
 * 4. Follow holdings through ticker changes and adjusted option contracts
 * 5. Work out missing split ratios from the shares each split added
 * 6. Enrich (split adjustments, FX rates and GBP conversions, tax year)
 * 7. Calculate CGT with HMRC matching rules
 *
 * Runtime-agnostic: shared by the web app (via `processTransactionsFromDB`)
 * and non-browser callers such as the CLI.
 *
 * @returns CGT calculation results (or null if no transactions)
 */
export async function runPipeline(
  rawTransactions: GenericTransaction[],
  options: PipelineOptions = {}
): Promise<CGTCalculationResult | null> {
  const { fxSource = DEFAULT_FX_SOURCE, autoSplits = true, splitSource } = options

  if (rawTransactions.length === 0) {
    return null
  }

  // Drop rows repeated across overlapping imports (kept for reporting), then
  // incomplete Stock Plan Activity when Equity Awards data exists
  const { transactions: unique, overlappingRows, importOverlaps } = deduplicateTransactions(ibStatementRows(rawTransactions))

  // A ratio this tool worked out before a Generic CSV export is still a guess
  const { transactions, ratios: exportedRatios } = setAsideInferredRatios(unique)

  // An IB opening and its close can be in different statements. Infer the
  // position and any expiry only after repeated broker rows are removed.
  // A position can also be closed under a ticker its company changed to, or
  // as an adjusted contract.
  const followed = applyAdjustedContracts(applyTickerChanges(transactions)).transactions
  const deduplicated = replayIBOptions(followed, options.referenceDate)

  // Inject auto-fetched stock splits (not persisted, regenerated each run).
  // Looked up under the brokers' own tickers and any they changed to, which
  // is what split data uses, before any matching by ISIN below.
  let withFetchedSplits = deduplicated
  const source = splitSource ?? new JsDelivrSplitSource()
  if (autoSplits) {
    const fetchedSplits = await getAutoSplitsForTransactions(deduplicated, source)
    if (fetchedSplits.length > 0) {
      withFetchedSplits = [...deduplicated, ...fetchedSplits]
    }
  }

  // One symbol per security across brokers (by ISIN). Fetched split rows
  // follow the same renames as the holdings they belong to.
  const {
    transactions: withSymbols,
    merges: symbolMerges,
    conflicts: tickerConflicts,
  } = matchSymbolsByIsin(withFetchedSplits)

  // Again, now the fetched splits are in and the symbols are final
  const { transactions: withHoldings, adjusted: adjustedContracts } = applyAdjustedContracts(applyTickerChanges(withSymbols))

  // Last, so that a split another record covers is never worked out
  const optionSplits = resolveOptionSplits(withHoldings)
  const { transactions: withAutoSplits, inferred: inferredSplitRatios } = inferSplitRatios(withHoldings, optionSplits.applied, exportedRatios)

  // Enrich with FX rates and GBP conversions using selected source
  const enriched = await enrichTransactions(withAutoSplits, fxSource)

  // Calculate CGT with HMRC matching rules
  const result = calculateCGT(enriched)

  // Report data choices that change the figures, so the UI and CLI can show them
  const rejectedSplitRecords = (source.rejectedRecords ?? [])
    .filter(r => mayBeMissedSplit(r, deduplicated))
    .map(({ symbol, date, reason }) => ({ symbol, date, reason }))
  result.dataNotices = {
    importedFiles: options.importedFiles,
    overlappingRows,
    importOverlaps,
    splitConflicts: findSplitConflicts(withAutoSplits),
    rejectedSplitRecords,
    symbolMerges,
    tickerConflicts,
    tickerChanges: findTickerChanges(withAutoSplits),
    ambiguousAssetRows: ambiguousAssetRows(deduplicated).map(({ id, symbol }) => ({ id, symbol })),
    inferredSplitRatios,
    splitsWithoutRatio: findSplitsWithoutRatio(withAutoSplits),
    optionSplitsNotApplied: optionSplits.unresolved,
    adjustedContracts,
    autoSplits,
    splitDataUnavailableYears: autoSplits ? [...(source.unavailableYears ?? [])].sort((a, b) => a - b) : [],
  }

  return result
}

/**
 * Whether a rejected fetched split could mean a missed split: the user holds
 * the share (same definition as the split lookup) and their own files don't
 * already record a usable split for it within a few days, which the lookup
 * would have preferred anyway.
 */
function mayBeMissedSplit(record: { symbol: string; date: string }, transactions: TransactionWithHolding[]): boolean {
  const held = transactions.some(tx => [tx.symbol, holdingSymbol(tx)].includes(record.symbol) && HOLDING_TYPES.has(tx.type) && !isCryptoasset(tx))
  if (!held) return false
  const coveredByBroker = transactions.some(tx =>
    tx.type === 'STOCK_SPLIT' && !isCryptoasset(tx) &&
    tx.symbol === record.symbol &&
    hasUsableRatio(tx.ratio) &&
    withinSplitWindow(tx.date, record.date)
  )
  return !coveredByBroker
}
