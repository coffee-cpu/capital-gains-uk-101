import { conflictingCoinbaseProFills } from '../utils/deduplication'
import type { CGTCalculationResult, DataNotices, DisposalRecord } from '../types/cgt'
import type { EnrichedTransaction } from '../types/transaction'
import { BrokerType } from '../types/broker'
import { describeSkippedRows, skippedRowSummary } from './import'
import { legacySwapSales } from './legacyCoinbasePro'
import { groupBy } from './cgt/utils'
import { coinbaseProFillId } from './executionReference'
import { formatQuantity } from '../utils/quantity'
import type { SplitRejectionReason } from './splits/splitDataSource'
import type { OptionSplitProblem } from './corporateActions/optionSplits'

/**
 * Problems with the imported data that change, or may change, the figures.
 *
 * One list, with one wording, for the web app's Issues panel and the CLI's
 * warnings. Only the remedy differs: the panel points to its settings and
 * buttons, the CLI to its flags.
 */

export type DataIssueSeverity = 'error' | 'warning' | 'info'

export type DataIssueCode =
  | 'FX_RATE_MISSING'
  | 'INCOMPLETE_DISPOSAL'
  | 'SKIPPED_ROWS'
  | 'SPLIT_RATIO_CONFLICT'
  | 'SPLIT_WITHOUT_RATIO'
  | 'SPLIT_RATIO_INFERRED'
  | 'OPTION_SPLIT_NOT_APPLIED'
  | 'ADJUSTED_OPTION_CONTRACT'
  | 'SPLIT_DATA_REJECTED'
  | 'SPLIT_DATA_UNAVAILABLE'
  | 'TICKER_ISIN_CONFLICT'
  | 'GENERIC_UNSUPPORTED_POSITION'
  | 'IB_OPTION_HISTORY'
  | 'IB_INFERRED_SHORT_EXPIRY'
  | 'AMBIGUOUS_ASSET_CLASS'
  | 'UNKNOWN_TRANSACTION_TYPE'
  | 'INCOMPLETE_STOCK_PLAN'
  | 'COINBASE_PRO_LEGACY_SWAP'
  | 'COINBASE_PRO_FILL_CONFLICT'
  | 'OVERLAPPING_ROWS_REMOVED'
  | 'SYMBOLS_MATCHED_BY_ISIN'
  | 'TICKER_CHANGE_APPLIED'
  | 'NO_DISPOSALS'

export interface DataIssue {
  code: DataIssueCode
  /** The Issues panel's key for this kind of issue */
  id: string
  severity: DataIssueSeverity
  title: string
  description: string
  /** Number of affected items */
  count?: number
  /** Affected symbols */
  affectedItems?: string[]
  transactionIds?: string[]
  /** One line per item worth listing, e.g. each pair of overlapping files */
  details?: string[]
  /** True when the web app's table highlights the affected rows (and "Needs attention" lists them) */
  flaggedInTable?: boolean
  /** What to do about it, in each channel's terms */
  remedy?: { web: string; cli: string }
}

export interface DataIssueInput {
  /** The calculated transactions */
  transactions: EnrichedTransaction[]
  /** The disposals to check (the CLI passes only the tax years it reports) */
  disposals: DisposalRecord[]
  dataNotices?: DataNotices
  metadata?: CGTCalculationResult['metadata']
}

/** Why fetched split data was rejected, in plain words */
const REJECTION_REASONS: Partial<Record<string, string>> = {
  'missing-symbol': 'no symbol',
  'invalid-date': 'not a valid date',
  'wrong-year': 'date outside the year it was published under',
  'future-date': 'date in the future',
  'invalid-ratio': 'ratio could not be read',
  'ratio-out-of-range': 'ratio too large or too small to be plausible',
} satisfies Record<SplitRejectionReason, string>

/** Why an option split row wasn't applied, in plain words */
const OPTION_SPLIT_PROBLEMS: Record<OptionSplitProblem, string> = {
  'no-open-position': 'no matching position was open in another strike with the same expiry',
  'ratio-mismatch': 'the contracts added don\'t fit the strike change for the position found, so some of its trades may be missing',
  ambiguous: 'more than one open contract fits',
}

const SEVERITY_ORDER: Record<DataIssueSeverity, number> = { error: 0, warning: 1, info: 2 }

const s = (n: number) => (n !== 1 ? 's' : '')
const unique = (items: string[]) => [...new Set(items.filter(Boolean))]
const ADD_SPLIT_ROW_WEB = 'add a STOCK_SPLIT row with the ratio (e.g. 10:1) in a Generic CSV file.'
const ADD_SPLIT_ROW_CLI = 'add a STOCK_SPLIT row with the ratio (e.g. 10:1) in a Generic CSV.'

/**
 * The data issues in a calculation, errors first, then warnings, then
 * notices. Kinds with nothing to report are left out.
 */
export function findDataIssues(input: DataIssueInput): DataIssue[] {
  const { transactions, disposals, dataNotices: notices, metadata } = input
  const files = notices?.importedFiles ?? []
  const issues: DataIssue[] = []

  // Resuming an older session bypasses CSV parsing. Only explicit types
  // and flags survive here, so we cannot detect rows saved as ordinary trades.
  const unsupported = transactions.filter(tx => !tx.ignored && tx.source === BrokerType.GENERIC &&
    (tx.type.startsWith('OPTIONS_') || tx.is_short_sell))
  if (unsupported.length) {
    issues.push({
      code: 'GENERIC_UNSUPPORTED_POSITION',
      id: 'generic-unsupported-position',
      severity: 'warning',
      title: 'Unsupported Generic CSV Positions',
      description: 'An older Generic CSV import contains options or short sales. Missing contract terms or trade direction can change the reported gains.',
      count: unsupported.length,
      transactionIds: unsupported.map(tx => tx.id),
      affectedItems: unique(unsupported.map(tx => tx.symbol)),
      remedy: {
        web: 'Keep your files. Start a new session and replace the affected Generic CSV rows with the original broker exports.',
        cli: 'Use the original broker exports for options and short sales.',
      },
    })
  }

  const conflicts = conflictingCoinbaseProFills(transactions)
  if (conflicts.size) {
    const affected = transactions.filter(tx => {
      const id = coinbaseProFillId(tx)
      return id && conflicts.has(id)
    })
    issues.push({
      code: 'COINBASE_PRO_FILL_CONFLICT',
      id: 'coinbase-pro-fill-conflict',
      severity: 'warning',
      title: 'Conflicting Coinbase Pro Trades',
      description: 'The same Coinbase Pro trade ID appears with different amounts. Both versions were kept, so trades may be counted twice.',
      count: conflicts.size,
      details: [...conflicts].sort(),
      transactionIds: affected.map(tx => tx.id),
      remedy: {
        web: 'Keep your original files. Start a new session and import all the original files again. Check the amounts if the warning remains.',
        cli: 'Check the amounts and run again with the original fills, including only one version of each trade.',
      },
    })
  }

  const legacySales = legacySwapSales(transactions)
  if (legacySales.length) {
    issues.push({
      code: 'COINBASE_PRO_LEGACY_SWAP',
      id: 'coinbase-pro-legacy-swap',
      severity: 'warning',
      title: 'Check Older Coinbase Pro Swaps',
      description: 'An older Coinbase Pro import or converted CSV may count the same swap fee twice. This can change reported gains.',
      count: legacySales.length,
      transactionIds: legacySales.map(tx => tx.id),
      affectedItems: unique(legacySales.map(tx => tx.symbol)),
      remedy: {
        web: 'Keep a copy of all your files. Start a new session and import the original Coinbase Pro fills and your other files again.',
        cli: 'Use the original Coinbase Pro fills with gbp_value. Recreate any converted CSVs before calculating again.',
      },
    })
  }

  const fxFailures = transactions.filter(tx => tx.fx_error)
  if (fxFailures.length > 0) {
    const crypto = fxFailures.some(tx => tx.fx_error?.includes('Crypto currency'))
    const one = fxFailures.length === 1
    issues.push({
      code: 'FX_RATE_MISSING',
      id: 'fx-rate-errors',
      flaggedInTable: true,
      severity: 'error',
      title: 'FX Rate Errors',
      description: `Failed to fetch exchange rates for ${fxFailures.length} transaction${s(fxFailures.length)}, so ` +
        (one ? 'its GBP value is missing and totals that include it are wrong.' : 'their GBP values are missing and totals that include them are wrong.') +
        (crypto ? ' Crypto currencies require manual GBP values.' : ''),
      count: fxFailures.length,
      affectedItems: unique(fxFailures.map(tx => tx.symbol)),
      transactionIds: fxFailures.map(tx => tx.id),
      details: [...groupBy(fxFailures, tx => tx.currency)].map(([currency, txs]) =>
        `${currency}: ${txs.length} transaction${s(txs.length)} (first error: ${txs[0].fx_error})`),
      remedy: crypto
        ? {
            web: 'Automatic FX conversion is not supported for crypto. For crypto-to-crypto trades, add a gbp_value column to your CSV with the GBP spot price of the quote currency at the time of each trade, then re-import.',
            cli: 'Automatic FX conversion is not supported for crypto. For crypto-to-crypto trades, add a gbp_value column to your CSV with the GBP spot price of the quote currency at the time of each trade.',
          }
        : {
            web: 'Try selecting a different FX source from the dropdown in the Transactions section.',
            cli: 'Run again online (recent rates are fetched), or try another --fx source.',
          },
    })
  }

  const incomplete = disposals.filter(d => d.isIncomplete)
  if (incomplete.length > 0) {
    // Per tax year, e.g. "2024/25: 1, 2025/26: 2", since the summary shows one year at a time
    const countsByYear = new Map<string, number>()
    for (const d of incomplete) countsByYear.set(d.taxYear, (countsByYear.get(d.taxYear) ?? 0) + 1)
    const byYear = [...countsByYear].sort(([a], [b]) => a.localeCompare(b)).map(([year, n]) => `${year}: ${n}`).join(', ')
    issues.push({
      code: 'INCOMPLETE_DISPOSAL',
      id: 'incomplete-disposals',
      flaggedInTable: true,
      severity: 'error',
      title: 'Incomplete Disposal Data',
      description: `${incomplete.length} disposal${s(incomplete.length)} (${byYear}) could not be fully matched to acquisition data, usually because the shares were bought before your imported history starts. Gains/losses are only calculated for matched portions, so the year's totals leave out the unmatched shares.`,
      count: incomplete.length,
      affectedItems: unique(incomplete.map(d => d.disposal.symbol)),
      transactionIds: incomplete.map(d => d.disposal.id),
      remedy: {
        web: 'Look for the red "Incomplete" badge in the transaction list. Import earlier transaction history that includes the original purchases, or manually calculate gains using your original records.',
        cli: 'Import earlier history, or add the missing acquisitions to a Generic CSV (see the normalize command).',
      },
    })
  }

  const skippedFiles = files.filter(f => f.skippedRows?.length)
  if (skippedFiles.length > 0) {
    const rows = skippedFiles.flatMap(f => f.skippedRows ?? [])
    const exempt = rows.every(row => row.exempt)
    const one = rows.length === 1
    // Skipped rows lack stable trade IDs. Overlapping exports may report the same trade.
    const multipleFiles = skippedFiles.length > 1
    const partial = rows.some(row => row.partial)
    const subject = multipleFiles ? `Rows from ${skippedFiles.length} files` : `${rows.length} row${s(rows.length)}`
    const mixed = partial && rows.some(row => !row.partial)
    let summary = `${subject} could not be read and ${one ? 'was' : 'were'} left out`
    if (partial) {
      summary = multipleFiles
        ? `${subject} were ${mixed ? 'skipped or ' : ''}partially imported`
        : skippedRowSummary(rows)
    }
    issues.push({
      code: 'SKIPPED_ROWS',
      id: 'skipped-rows',
      severity: 'warning',
      title: mixed ? 'Skipped and Partially Imported Rows' : partial ? 'Partially Imported Rows' : 'Rows Left Out',
      description: `${summary}: ` +
        skippedFiles.map(f => `"${f.filename}" (${describeSkippedRows(f.skippedRows ?? [], 5)})`).join('; ') + '. ' +
        (exempt
          ? `${one ? 'It is' : 'They are'} exempt from Capital Gains Tax, so the totals are unaffected.`
          : `The totals will be wrong until ${one ? 'it is' : 'they are'} fixed.`),
      count: multipleFiles ? undefined : rows.length,
      ...(!exempt && {
        remedy: {
          web: 'Correct the source files. Start a new session and import all your files again to avoid counting trades twice.',
          cli: `Fix ${one ? 'it' : 'them'} and run again.`,
        },
      }),
    })
  }

  const splitConflicts = notices?.splitConflicts ?? []
  if (splitConflicts.length > 0) {
    issues.push({
      code: 'SPLIT_RATIO_CONFLICT',
      id: 'split-conflicts',
      severity: 'warning',
      title: 'Conflicting Stock Split Records',
      description: splitConflicts
        .map(c => `${c.symbol}: used ${c.used.ratio} (${c.used.source}, ${c.used.date}), ignored ${c.ignored.ratio} (${c.ignored.source}, ${c.ignored.date}).`)
        .join(' '),
      count: splitConflicts.length,
      affectedItems: unique(splitConflicts.map(c => c.symbol)),
      transactionIds: splitConflicts.flatMap(c => [c.used.id, c.ignored.id]),
      remedy: both('Check the correct split ratio with the company or your broker. Every quantity after the split depends on it.'),
    })
  }

  const splitDataUnavailableYears = notices?.splitDataUnavailableYears ?? []
  const splitsWithoutRatio = notices?.splitsWithoutRatio ?? []
  if (splitsWithoutRatio.length > 0) {
    issues.push({
      code: 'SPLIT_WITHOUT_RATIO',
      id: 'splits-without-ratio',
      severity: 'warning',
      title: 'Stock Split Without a Ratio',
      description: splitsWithoutRatio.length === 1
        ? `Your files record a stock split for ${splitList(splitsWithoutRatio)} without a usable ratio, and no split data covers it, so it could not be applied. Quantities before and after the split won't line up, which can show as incomplete disposals or wrong gains.`
        : `Your files record stock splits for ${splitList(splitsWithoutRatio)} without usable ratios, and no split data covers them, so they could not be applied. Quantities before and after the splits won't line up, which can show as incomplete disposals or wrong gains.`,
      count: splitsWithoutRatio.length,
      affectedItems: unique(splitsWithoutRatio.map(sp => sp.symbol)),
      transactionIds: splitsWithoutRatio.map(sp => sp.id),
      remedy: notices?.autoSplits === false
        ? {
            web: `Turn on "Community split data" in the Transactions section, which may have the ratio. Otherwise ${ADD_SPLIT_ROW_WEB}`,
            cli: `Run again without --no-auto-splits (community split data may have the ratio), or ${ADD_SPLIT_ROW_CLI}`,
          }
        : splitDataUnavailableYears.length > 0
          ? {
              web: `See "Stock Split Data Unavailable" below. If the ratio is still missing after retrying, ${ADD_SPLIT_ROW_WEB}`,
              cli: `Community split data couldn't be downloaded (see SPLIT_DATA_UNAVAILABLE), so it may still have this split: run again online, or ${ADD_SPLIT_ROW_CLI}`,
            }
          : {
              web: `Community split data doesn't have this split, so ${ADD_SPLIT_ROW_WEB}`,
              cli: `Community split data doesn't have this split, so ${ADD_SPLIT_ROW_CLI}`,
            },
    })
  }

  const optionSplits = notices?.optionSplitsNotApplied ?? []
  if (optionSplits.length > 0) {
    const one = optionSplits.length === 1
    issues.push({
      code: 'OPTION_SPLIT_NOT_APPLIED',
      id: 'option-splits-not-applied',
      severity: 'warning',
      title: 'Option Split Not Applied',
      description: `${optionSplits.length} option split${s(optionSplits.length)} could not be tied to the contracts ${one ? 'it' : 'they'} replaced, so trades before and after won't match up. This can show as incomplete disposals or leave out a gain or loss.`,
      count: optionSplits.length,
      affectedItems: unique(optionSplits.map(sp => sp.symbol)),
      transactionIds: optionSplits.map(sp => sp.id),
      details: optionSplits.map(sp => `${sp.symbol} (${sp.date}): ${OPTION_SPLIT_PROBLEMS[sp.reason]}.`),
      remedy: both('Import the full history for these options, including the trades that opened them before the split.'),
    })
  }

  const rejectedSplits = notices?.rejectedSplitRecords ?? []
  if (rejectedSplits.length > 0) {
    issues.push({
      code: 'SPLIT_DATA_REJECTED',
      id: 'rejected-split-data',
      severity: 'warning',
      title: 'Invalid Stock Split Data Ignored',
      description: `Auto-detected stock split data for ${rejectedSplits.map(r => `${r.symbol} (${r.date})`).join(', ')} failed validation and was not applied. ` +
        (rejectedSplits.length === 1
          ? 'If that split really happened, quantities from that date are wrong.'
          : 'If those splits really happened, quantities from those dates are wrong.'),
      count: rejectedSplits.length,
      affectedItems: unique(rejectedSplits.map(r => r.symbol)),
      details: rejectedSplits.map(r => `${r.symbol} ${r.date}: ${REJECTION_REASONS[r.reason] ?? r.reason}`),
      remedy: both(rejectedSplits.length === 1
        ? 'Check whether the share split on that date. If it did, add a STOCK_SPLIT row with the ratio in a Generic CSV file.'
        : 'Check whether the shares split on those dates. For each that did, add a STOCK_SPLIT row with the ratio in a Generic CSV file.'),
    })
  }

  if (splitDataUnavailableYears.length > 0) {
    issues.push({
      code: 'SPLIT_DATA_UNAVAILABLE',
      id: 'split-data-unavailable',
      severity: 'warning',
      title: 'Stock Split Data Unavailable',
      description: `Community stock split data for ${splitDataUnavailableYears.join(', ')} couldn't be downloaded, so splits not recorded in your broker files were not applied. Quantities and costs for any share that split may be wrong.`,
      remedy: {
        web: 'Reload the page to try again, or add STOCK_SPLIT rows in a Generic CSV file.',
        cli: 'Run once online (not with --offline) to cache the data, or add STOCK_SPLIT rows in a Generic CSV.',
      },
    })
  }

  const missingAssignments = transactions.filter(tx =>
    tx.source === BrokerType.INTERACTIVE_BROKERS && !tx.ignored &&
    tx.type === 'OPTIONS_ASSIGNED' && !tx.quantity
  )
  if (missingAssignments.length) {
    issues.push({
      code: 'IB_OPTION_HISTORY',
      id: 'ib-option-history',
      severity: 'warning',
      title: 'Check Interactive Brokers Assignment Quantity',
      description: 'The number of contracts assigned is missing or invalid in the Interactive Brokers history. The calculator could not determine the remaining position, so it skipped the inferred expiry.',
      count: missingAssignments.length,
      affectedItems: unique(missingAssignments.map(tx => tx.symbol)),
      transactionIds: missingAssignments.map(tx => tx.id),
      details: missingAssignments.map(tx => `${tx.symbol}: assignment on ${tx.date} has no valid quantity.`),
      remedy: both('Check the assigned quantities against your broker statements and import the corrected history.'),
    })
  }

  // The sale and its inferred expiry can be in different tax years. Report
  // the assumption once, against the sales included in this report.
  const inferredShorts = disposals.filter(({ disposal, matchings }) =>
    disposal.source === BrokerType.INTERACTIVE_BROKERS && disposal.type === 'OPTIONS_SELL_TO_OPEN' &&
    matchings.some(match => match.rule === 'SHORT_SELL' && match.acquisitions.some(({ transaction }) =>
      transaction.type === 'OPTIONS_EXPIRED' && transaction.id.endsWith('-expiry')
    ))
  )
  if (inferredShorts.length) {
    const n = inferredShorts.length
    issues.push({
      code: 'IB_INFERRED_SHORT_EXPIRY',
      id: 'ib-inferred-short-expiry',
      severity: 'info',
      title: 'Inferred Option Expiries',
      description: `For ${n} Interactive Brokers option sale${s(n)}, the calculator assumed the written options expired worthless. If that’s correct, no action is needed. If you sold an option you owned, import the earlier purchase. If you closed a short position, import the closing trade.`,
      count: n,
      affectedItems: unique(inferredShorts.map(d => d.disposal.symbol)),
      transactionIds: inferredShorts.map(d => d.disposal.id),
    })
  }

  const ambiguous = notices?.ambiguousAssetRows ?? []
  if (ambiguous.length > 0) {
    const symbols = unique(ambiguous.map(row => row.symbol))
    issues.push({
      code: 'AMBIGUOUS_ASSET_CLASS',
      id: 'ambiguous-asset-class',
      severity: 'warning',
      title: 'Check the Asset Class',
      description: `Cryptoassets and securities are matched separately for ${symbols.join(', ')}. Generic CSV rows without an asset class may use the wrong purchase cost or miss a split.`,
      count: ambiguous.length,
      affectedItems: symbols,
      transactionIds: ambiguous.map(row => row.id),
      remedy: both('Set asset_class to crypto or share on each Generic CSV row for these tickers, including STOCK_SPLIT rows, then import again.'),
    })
  }

  const tickerConflicts = notices?.tickerConflicts ?? []
  if (tickerConflicts.length > 0) {
    issues.push({
      code: 'TICKER_ISIN_CONFLICT',
      id: 'ticker-isin-conflicts',
      severity: 'warning',
      title: 'One Ticker, Several ISINs',
      description: tickerConflicts
        .map(c => c.pooledSeparately
          ? `${c.symbol} appears with ISINs ${c.isins.join(' and ')} at the same time, so it names different securities: rows with an ISIN are pooled separately, and rows without one, or stock split data for ${c.symbol}, can't be assigned to either.`
          : `${c.symbol} changed ISIN (${c.isins.join(' to ')}), usually after a reorganisation, so its rows stay in one pool.`)
        .join(' '),
      count: tickerConflicts.length,
      affectedItems: tickerConflicts.map(c => c.symbol),
      remedy: both('Check which security the rows without an ISIN belong to, and add the ISIN or a distinct symbol in a Generic CSV if needed.'),
    })
  }

  const unknown = transactions.filter(tx => tx.type === 'UNKNOWN')
  if (unknown.length > 0) {
    issues.push({
      code: 'UNKNOWN_TRANSACTION_TYPE',
      id: 'unknown-transaction-types',
      severity: 'warning',
      title: 'Unrecognised Transaction Types',
      description: `${unknown.length} transaction${s(unknown.length)} ${unknown.length !== 1 ? 'have' : 'has'} a type the importer did not recognise and ${unknown.length !== 1 ? 'were' : 'was'} left out of the calculation.`,
      count: unknown.length,
      affectedItems: unique(unknown.map(tx => tx.symbol)),
      transactionIds: unknown.map(tx => tx.id),
      remedy: both(unknown.length === 1
        ? 'If it is a trade, add it with a supported type in a Generic CSV file.'
        : 'If any of them is a trade, add it with a supported type in a Generic CSV file.'),
    })
  }

  // Stock Plan Activity with no price. tx.incomplete only (not !tx.ignored), to match the transaction list
  const incompleteStockPlan = transactions.filter(tx => tx.incomplete)
  if (incompleteStockPlan.length > 0) {
    const symbols = unique(incompleteStockPlan.map(tx => tx.symbol))
    const schwab = incompleteStockPlan.some(tx => tx.source === BrokerType.SCHWAB || tx.source === BrokerType.SCHWAB_EQUITY_AWARDS)
    issues.push({
      code: 'INCOMPLETE_STOCK_PLAN',
      id: 'incomplete-stock-plan',
      flaggedInTable: true,
      severity: 'warning',
      title: 'Incomplete Stock Plan Activity',
      description: `${incompleteStockPlan.length} Stock Plan Activity transaction${s(incompleteStockPlan.length)} for ${symbols.join(', ')} ${incompleteStockPlan.length !== 1 ? 'are' : 'is'} missing price data.`,
      count: incompleteStockPlan.length,
      affectedItems: symbols,
      transactionIds: incompleteStockPlan.map(tx => tx.id),
      remedy: schwab
        ? {
            web: 'Upload your Charles Schwab Equity Awards transaction history (a separate file from the regular Schwab transaction export) to get complete pricing information. See "Supported formats & export guides" in the Import section for instructions.',
            cli: 'Add your Charles Schwab Equity Awards transaction history (a separate file from the regular Schwab transaction export) as another input to get complete pricing information. Run `cgt-visualiser brokers` for export steps.',
          }
        : both(`${incompleteStockPlan.length === 1 ? 'This transaction is' : 'These transactions are'} missing price data required for CGT calculations. Check your broker export for a more complete transaction history.`),
    })
  }

  const overlappingRows = notices?.overlappingRows ?? []
  if (overlappingRows.length > 0) {
    const fileNames = new Map(files.map(f => [f.fileId, f.filename]))
    // Brokers often reuse a default export name, so add the file ID when two files share a name
    const fileName = (fileId: string) => {
      const name = fileNames.get(fileId)
      if (!name) return fileId
      const shared = [...fileNames].some(([id, other]) => other === name && id !== fileId)
      return shared ? `${name} (${fileId})` : name
    }
    const plural = overlappingRows.length !== 1
    issues.push({
      code: 'OVERLAPPING_ROWS_REMOVED',
      id: 'overlapping-imports',
      severity: 'info',
      title: 'Overlapping Imports Automatically Merged',
      description: `${overlappingRows.length} row${s(overlappingRows.length)} appeared in more than one imported file from the same broker, so ${plural ? 'each was' : 'it was'} counted once. Nothing to fix if your exports simply cover overlapping dates.`,
      count: overlappingRows.length,
      affectedItems: unique(overlappingRows.map(tx => tx.symbol)),
      transactionIds: overlappingRows.map(tx => tx.id),
      details: (notices?.importOverlaps ?? []).map(o =>
        `${fileName(o.droppedFileId)} overlaps ${fileName(o.keptFileId)}: ${o.rows} row${s(o.rows)}, ` +
        (o.firstDate === o.lastDate ? o.firstDate : `${o.firstDate} to ${o.lastDate}`)
      ),
      remedy: both(plural
        ? 'If any of these were separate trades (for example the same order placed in two accounts), add the missing trade back in a Generic CSV file.'
        : 'If it was a separate trade (for example the same order placed in two accounts), add the missing trade back in a Generic CSV file.'),
    })
  }

  const symbolMerges = notices?.symbolMerges ?? []
  if (symbolMerges.length > 0) {
    issues.push({
      code: 'SYMBOLS_MATCHED_BY_ISIN',
      id: 'symbols-matched-by-isin',
      severity: 'info',
      title: 'Same Security, Different Tickers',
      description: symbolMerges
        .map(m => `${m.mergedSymbols.join(', ')} treated as ${m.symbol} (same ISIN ${m.isin}).`)
        .join(' ') + (symbolMerges.length === 1
          ? ' Their purchases and sales share one Section 104 pool.'
          : ' Each group\'s purchases and sales share one Section 104 pool.'),
      count: symbolMerges.length,
      affectedItems: symbolMerges.map(m => m.symbol),
      remedy: both(symbolMerges.length === 1
        ? 'Check this is the same security.'
        : 'Check each of these is the same security.'),
    })
  }

  const adjustedContracts = notices?.adjustedContracts ?? []
  if (adjustedContracts.length > 0) {
    const one = adjustedContracts.length === 1
    issues.push({
      code: 'ADJUSTED_OPTION_CONTRACT',
      id: 'adjusted-option-contracts',
      severity: 'warning',
      title: 'Adjusted Option Contract',
      description: `${adjustedContracts.map(c => `${c.from} became ${c.to} after a corporate action.`).join(' ')} ` +
        `${one ? 'They are' : 'Each pair is'} treated as the same option, so the gain or loss uses the original cost and nothing is counted on the day of the change. HMRC has no specific guidance on this, so it is this tool's interpretation. ` +
        'Your files don\'t say when the contract changed, so any contracts under the old ticker bought after the change, but before the first trade under the new one, are wrongly included.',
      count: adjustedContracts.length,
      affectedItems: unique(adjustedContracts.map(c => c.to)),
      transactionIds: unique(adjustedContracts.flatMap(c => c.transactionIds)),
      remedy: both('Check the terms of the corporate action. If you were paid cash when the contract changed, that may be a disposal this tool has not counted.'),
    })
  }

  const inferredSplits = notices?.inferredSplitRatios ?? []
  if (inferredSplits.length > 0) {
    const one = inferredSplits.length === 1
    issues.push({
      code: 'SPLIT_RATIO_INFERRED',
      id: 'inferred-split-ratios',
      severity: 'info',
      title: 'Split Ratio Worked Out',
      description: `${one ? 'A stock split had' : `${inferredSplits.length} stock splits had`} no ratio, so it was worked out from the shares you held and the shares the split added.`,
      count: inferredSplits.length,
      affectedItems: unique(inferredSplits.map(sp => sp.symbol)),
      transactionIds: inferredSplits.map(sp => sp.id),
      details: inferredSplits.map(sp => `${sp.symbol} (${sp.date}): ${sp.ratio}, from ${formatQuantity(Math.abs(sp.held))} held and ${formatQuantity(Math.abs(sp.added))} added.`),
      remedy: {
        web: `Check ${one ? 'the ratio' : 'each ratio'} is right. If not, earlier trades may be missing: import them, or ${ADD_SPLIT_ROW_WEB}`,
        cli: `Check ${one ? 'the ratio' : 'each ratio'} is right. If not, earlier trades may be missing: import them, or ${ADD_SPLIT_ROW_CLI}`,
      },
    })
  }

  const tickerChanges = notices?.tickerChanges ?? []
  if (tickerChanges.length > 0) {
    issues.push({
      code: 'TICKER_CHANGE_APPLIED',
      id: 'ticker-changes',
      severity: 'info',
      title: 'Ticker Changes Followed',
      description: tickerChanges.map(c => `${c.from} became ${c.to} on ${c.effective}.`).join(' ') +
        ' Transactions before and after the change, including options, are treated as one holding.',
      count: tickerChanges.length,
      affectedItems: unique(tickerChanges.map(c => c.to)),
      transactionIds: unique(tickerChanges.flatMap(c => c.transactionIds)),
      remedy: both('Check these are the same company. If you were paid cash or given shares in a different company, that may be a disposal this tool has not counted.'),
    })
  }

  if (metadata && metadata.totalBuys > 0 && metadata.totalSells === 0) {
    const { totalBuys } = metadata
    const equityAwards = transactions.some(tx => tx.source === BrokerType.SCHWAB_EQUITY_AWARDS)
    issues.push({
      code: 'NO_DISPOSALS',
      id: 'buy-only-scenario',
      severity: 'info',
      title: 'No Disposals Found',
      description: "No sales found, so there's no capital gain to report.",
      count: totalBuys,
      remedy: equityAwards
        ? {
            web: 'If you did sell, upload your "Transactions" history from Schwab.com (as well as Equity Awards) to include the sales.',
            cli: 'If you did sell, add your "Transactions" history from Schwab.com (as well as Equity Awards) to include the sales.',
          }
        : {
            web: 'If you did sell, import the statements with those sales.',
            cli: 'If you did sell, add the statements with those sales as inputs.',
          },
    })
  }

  return issues.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])
}

/** Split rows as "ACME (2024-06-10, Broker), …" */
function splitList(splits: { symbol: string; date: string; source: string }[]): string {
  return splits.map(sp => `${sp.symbol} (${sp.date}, ${sp.source})`).join(', ')
}

/** A remedy that reads the same in both channels */
function both(text: string): DataIssue['remedy'] {
  return { web: text, cli: text }
}
