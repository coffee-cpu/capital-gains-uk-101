import { conflictingCoinbaseProFills } from '../../utils/deduplication'
import { legacySwapSales } from '../legacyCoinbasePro'
import { holdingKey } from '../assetIdentity'
import type { DataNotices, DisposalRecord, Section104Pool, TaxYearSummary } from '../../types/cgt'
import type { EnrichedTransaction } from '../../types/transaction'
import { isAcquisition, QUANTITY_EPSILON } from '../cgt/utils'
import { withheldAmountGbp } from '../cgt/withholding'
import { combineFxAttributions, fxAttribution } from '../fx/attribution'

/**
 * Figures for the PDF report that the CGT engine doesn't produce itself.
 * Pure functions with no React or browser dependencies, so they are shared by
 * the web app and the CLI and can be tested on their own.
 */

const INCOME_TYPES = new Set<string>(['DIVIDEND', 'INTEREST', 'TAX_ON_DIVIDEND', 'TAX_ON_INTEREST'])

/**
 * A skipped row may lack a date or affect a later pool. Flag the import as a
 * whole without putting filenames, paths or raw parser errors in a shared PDF.
 */
export function importWarnings(transactions: EnrichedTransaction[], notices?: DataNotices): string[] {
  const warnings: string[] = []
  const files = notices?.importedFiles ?? []
  if (files.some(file => file.skippedRows?.some(row => row.partial))) {
    warnings.push('Some transactions were only partially imported. Check the import warnings for missing entries.')
  }
  const skippedByFile = files
    .map(file => file.skippedRows?.filter(row => !row.exempt && !row.partial).length ?? 0)
    .filter(count => count > 0)
  if (skippedByFile.length) {
    const summary = skippedByFile.length > 1
      ? `Skipped rows in ${skippedByFile.length} input files`
      : `Skipped ${skippedByFile[0]} input row${skippedByFile[0] === 1 ? '' : 's'}`
    warnings.push(`${summary}. Check the import warnings and correct the source files.`)
  }
  if (conflictingCoinbaseProFills(transactions).size) {
    warnings.push('Conflicting amounts for the same Coinbase Pro trade ID. Trades may be counted twice. Check the original files.')
  }
  if (legacySwapSales(transactions).length) {
    warnings.push('An older Coinbase Pro import may count the same swap fee twice. Recalculate from the original fills.')
  }
  const unknown = transactions.filter(tx => tx.type === 'UNKNOWN').length
  if (unknown) warnings.push(`Excluded ${unknown} transaction${unknown === 1 ? '' : 's'} with an unrecognised type. Check for missing trades.`)
  const years = notices?.splitDataUnavailableYears
  if (years?.length) warnings.push(`Stock split data was unavailable for ${years.join(', ')}. Check for splits missing from your files.`)
  return warnings
}

export interface ReportDataIssues {
  /** Transactions with no GBP exchange rate that feed this year's figures, by currency */
  missingFx: Array<{ currency: string; count: number }>
  /** Disposals in the year that could not be fully matched to acquisitions */
  incompleteDisposals: DisposalRecord[]
}

/**
 * Walk each pool backwards from the year's sales. A buy contributes to the
 * average until the pool empties. An earlier, fully sold holding cannot
 * affect a new holding in the same security.
 */
function pooledBuyIds(pools: Map<string, Section104Pool>, sales: Set<string>): Set<string> {
  const buys = new Set<string>()
  for (const { history } of pools.values()) {
    let contributes = false
    for (let i = history.length - 1; i >= 0; i--) {
      const entry = history[i]
      if (entry.balanceQuantity === 0) contributes = false
      if (entry.type === 'SELL' && sales.has(entry.transactionId)) contributes = true
      if (contributes && entry.type === 'BUY') buys.add(entry.transactionId)
    }
  }
  return buys
}

/** Missing conversions and incomplete disposals that affect this report. */
export function findReportDataIssues(
  taxYearSummary: TaxYearSummary,
  disposals: DisposalRecord[],
  transactions: EnrichedTransaction[],
  pools?: Map<string, Section104Pool>
): ReportDataIssues {
  const affectedSales = disposals.filter(d => d.matchings.some(m => m.missingFx))
  const pooled = pools && affectedSales.length
    ? pooledBuyIds(pools, new Set(affectedSales.map(d => d.disposal.id)))
    : new Set<string>()
  // Without pool history, conservatively include earlier buys of the same asset.
  const disposedHoldings = new Set(disposals.map(d => holdingKey(d.disposal)))
  const counts = new Map<string, number>()
  const seen = new Set<string>()
  const add = (tx: EnrichedTransaction) => {
    if (seen.has(tx.id)) return
    seen.add(tx.id)
    counts.set(tx.currency, (counts.get(tx.currency) ?? 0) + 1)
  }
  for (const tx of transactions) {
    if (tx.ignored || !tx.fx_error || tx.date > taxYearSummary.endDate) continue
    const affectsGains = pools ? pooled.has(tx.id) : isAcquisition(tx) && disposedHoldings.has(holdingKey(tx))
    const affectsIncome = INCOME_TYPES.has(tx.type) && tx.date >= taxYearSummary.startDate
    if (affectsGains || affectsIncome) add(tx)
  }
  // Acquisitions matched to this year's disposals, including 30-day
  // buy-backs that fall after the year end
  for (const d of disposals) {
    if (d.disposal.fx_error) add(d.disposal)
    for (const m of d.matchings) {
      // A synthetic pool acquisition copies the sale, including its FX error.
      if (m.rule === 'SECTION_104') continue
      for (const acq of m.acquisitions) {
        if (acq.transaction.fx_error && !acq.transaction.ignored) add(acq.transaction)
      }
    }
  }
  return {
    missingFx: [...counts].map(([currency, count]) => ({ currency, count })),
    incompleteDisposals: disposals.filter(d => d.isIncomplete),
  }
}

/** True when the disposal or any acquisition matched against it has no GBP rate */
export function hasMissingFx(disposal: DisposalRecord): boolean {
  return (
    !!disposal.missingFx ||
    !!disposal.disposal.fx_error ||
    disposal.matchings.some(m => m.acquisitions.some(acq => !!acq.transaction.fx_error))
  )
}

// ---------------------------------------------------------------------------
// SA108 figures (shared with the CLI and the engine, see cgt/sa108.ts)
// ---------------------------------------------------------------------------

export { sa108Category, sa108Rows } from '../cgt/sa108'
export type { Sa108Category, Sa108Boxes, Sa108Row } from '../cgt/sa108'

// ---------------------------------------------------------------------------
// Dividend income
// ---------------------------------------------------------------------------

export interface DividendLine {
  symbol: string
  /** Gross dividends in GBP, before tax withheld */
  grossGbp: number
  /** Tax withheld at source in GBP */
  withheldGbp: number
}

/**
 * Dividends in the tax year per symbol, so the user can split UK from foreign
 * ones. Uses the engine's sums, so the lines add up to the summary totals.
 */
export function dividendLines(taxYearSummary: TaxYearSummary, transactions: EnrichedTransaction[]): DividendLine[] {
  const bySymbol = new Map<string, DividendLine>()
  const line = (symbol: string) => {
    let entry = bySymbol.get(symbol)
    if (!entry) {
      entry = { symbol, grossGbp: 0, withheldGbp: 0 }
      bySymbol.set(symbol, entry)
    }
    return entry
  }
  for (const tx of transactions) {
    if (tx.ignored || tx.tax_year !== taxYearSummary.taxYear) continue
    if (tx.type === 'DIVIDEND') {
      const entry = line(tx.symbol)
      entry.grossGbp += tx.grossDividend_gbp ?? tx.value_gbp ?? 0
      entry.withheldGbp += tx.withholdingTax_gbp ?? 0
    } else if (tx.type === 'TAX_ON_DIVIDEND') {
      line(tx.symbol).withheldGbp += withheldAmountGbp(tx)
    }
  }
  return [...bySymbol.values()].sort((a, b) => a.symbol.localeCompare(b.symbol))
}

// ---------------------------------------------------------------------------
// Section 104 pools at the year end
// ---------------------------------------------------------------------------

export interface PoolBalance {
  symbol: string
  quantity: number
  costGbp: number
}

/**
 * Each Section 104 pool's holding at the end of the tax year, from the pool
 * history. Quantities are in the same split-adjusted units the engine uses.
 */
export function poolBalancesAt(pools: Map<string, Section104Pool> | undefined, endDate: string): PoolBalance[] {
  if (!pools) return []
  const balances: PoolBalance[] = []
  for (const pool of pools.values()) {
    let last: Section104Pool['history'][number] | undefined
    for (const entry of pool.history) {
      if (entry.date <= endDate && (!last || entry.date >= last.date)) last = entry
    }
    if (last && last.balanceQuantity > QUANTITY_EPSILON) {
      balances.push({ symbol: pool.symbol, quantity: last.balanceQuantity, costGbp: last.balanceCost })
    }
  }
  return balances.sort((a, b) => a.symbol.localeCompare(b.symbol))
}

// ---------------------------------------------------------------------------
// Exchange rates
// ---------------------------------------------------------------------------

/**
 * Exchange-rate sources behind this year's figures: the disposals, the
 * acquisitions matched to them, and the year's income. GBP rows and failed
 * conversions are left out, and each source is listed once (see
 * combineFxAttributions).
 */
export function fxSourcesUsed(
  taxYearSummary: TaxYearSummary,
  disposals: DisposalRecord[],
  transactions: EnrichedTransaction[]
): string[] {
  const sources = new Set<string>()
  const add = (tx: EnrichedTransaction) => {
    const source = fxAttribution(tx)
    if (source) sources.add(source)
  }
  for (const d of disposals) {
    add(d.disposal)
    for (const match of d.matchings) {
      if (match.rule === 'SECTION_104') {
        for (const source of match.poolFxSources ?? []) sources.add(source)
      } else {
        for (const acq of match.acquisitions) add(acq.transaction)
      }
    }
  }
  for (const tx of transactions) {
    if (!tx.ignored && tx.tax_year === taxYearSummary.taxYear && INCOME_TYPES.has(tx.type)) add(tx)
  }
  return combineFxAttributions(sources)
}
