import { coinbaseProFillId, executionReference } from '../lib/executionReference'
import { feeCurrency } from '../lib/currencies'
import { holdingKey } from '../lib/assetIdentity'
import { BrokerType } from '../types/broker'
import { type GenericTransaction, TransactionType } from '../types/transaction'
import type { ImportOverlap } from '../types/cgt'

/**
 * The file a transaction was imported from, from its ID.
 *
 * Parsers build IDs as `${fileId}-${rowIndex}` (Interactive Brokers option
 * expiries use `${fileId}-exp-${rowIndex}`). Returns null for IDs that don't
 * follow the pattern, such as auto-fetched splits.
 */
export function getImportFileId(transactionId: string): string | null {
  if (transactionId.startsWith('auto-split-')) return null
  const match = /^(.+?)-(?:exp-)?\d+$/.exec(transactionId)
  return match ? match[1] : null
}

/**
 * A saved fill and a fresh import can disagree after a parser correction.
 * Deduplication keeps both versions, so warn instead of choosing one. A swap
 * can have three legitimate legs under one ID, including a fee disposal.
 */
export function conflictingCoinbaseProFills(transactions: GenericTransaction[]): Set<string> {
  const firstByLeg = new Map<string, GenericTransaction>()
  const conflicts = new Set<string>()
  for (const tx of transactions) {
    const id = coinbaseProFillId(tx)
    if (!id) continue
    const key = JSON.stringify([id, tx.symbol, tx.type])
    const first = firstByLeg.get(key)
    if (!first) {
      firstByLeg.set(key, tx)
    } else if (first.quantity !== tx.quantity || matchingPrice(first) !== matchingPrice(tx) ||
        first.total !== tx.total || first.fee !== tx.fee || first.currency !== tx.currency) {
      conflicts.add(id)
    }
  }
  return conflicts
}

// A Coinbase Pro swap without a GBP rate can record a quote token priced
// in itself with a blank price. Its Generic CSV equivalent uses one.
function matchingPrice(tx: GenericTransaction): number | null {
  if (tx.price === null && tx.symbol === tx.currency && tx.quantity != null &&
      tx.total === tx.quantity && coinbaseProFillId(tx)) return 1
  return tx.price
}

// Either copy may survive a tie. Include every field that affects the
// calculation, even when both files have the same execution reference.
function overlapKey(tx: GenericTransaction, source = tx.source): string {
  return JSON.stringify([
    source, tx.type, tx.date, holdingKey(tx), tx.currency,
    tx.quantity, matchingPrice(tx), tx.total, tx.fee, feeCurrency(tx), tx.ratio, tx.isin,
    tx.underlying_symbol, tx.option_type, tx.strike_price, tx.expiration_date, tx.contract_size,
    tx.is_short_sell ?? false, tx.ignored ?? false, tx.incomplete ?? false,
    tx.grossDividend, tx.withholdingTax,
    tx.source === BrokerType.SCHWAB && Boolean(tx.notes?.includes('Stock Plan Activity')),
  ])
}

type RowsByFile = Map<string, GenericTransaction[]>

function addRow(files: RowsByFile, fileId: string, tx: GenericTransaction): number {
  const rows = files.get(fileId)
  if (rows) return rows.push(tx)
  files.set(fileId, [tx])
  return 1
}

/**
 * Only financially identical rows reach this step. Distinct broker IDs prove
 * they are separate executions, even when they have the same price and date.
 * Older saved rows and some exports lack IDs. Match those against copies not
 * already accounted for in their own file, then compare any surplus as before.
 */
function* executionGroups(files: RowsByFile): Generator<RowsByFile> {
  const identified = new Map<string, { files: RowsByFile; maxCopies: number }>()
  const unknown: RowsByFile = new Map()
  for (const [file, rows] of files) {
    for (const tx of rows) {
      const id = tx.broker_transaction_id
      if (!id) {
        addRow(unknown, file, tx)
        continue
      }
      let group = identified.get(id)
      if (!group) {
        group = { files: new Map(), maxCopies: 0 }
        identified.set(id, group)
      }
      const count = addRow(group.files, file, tx)
      group.maxCopies = Math.max(group.maxCopies, count)
    }
  }

  // With mixed known and missing IDs, prefer retaining the known copies.
  if (!identified.size || (identified.size === 1 && !unknown.size)) {
    yield files
    return
  }

  // For example, two different IDs and three matching legacy rows mean
  // three fills. The first two legacy rows overlap the two known fills.
  const surplus: RowsByFile = new Map()
  for (const [file, rows] of unknown) {
    let next = 0
    for (const group of identified.values()) {
      const present = group.files.get(file)?.length ?? 0
      for (let i = present; i < group.maxCopies && next < rows.length; i++) {
        addRow(group.files, file, rows[next++])
      }
      if (next === rows.length) break
    }
    if (next < rows.length) surplus.set(file, rows.slice(next))
  }
  for (const group of identified.values()) yield group.files
  if (surplus.size) yield surplus
}

/**
 * Removes rows that appear in more than one imported file.
 *
 * Users often import overlapping exports from the same broker, such as a
 * "2023" statement and a "2022-2024" statement. The duplicate-file check only
 * compares whole files, so without this every overlapping trade would
 * be counted twice: double proceeds, double cost and a doubled pool.
 *
 * Rows match on broker, holding, calculation fields and available broker IDs. Identical rows
 * within one file are kept, since separate fills at the same price are real.
 * Across files, the file with the most copies of a row is kept and the copies
 * in other files are dropped.
 *
 * Limitation: two separate accounts at the same broker, imported as separate
 * files, that make exactly the same trade on the same day can still be
 * merged when their exports lack distinct broker IDs.
 *
 * Returns kept and dropped rows with a summary per pair of overlapping files.
 */
export function findOverlappingImports(
  transactions: GenericTransaction[]
): { kept: GenericTransaction[]; removed: GenericTransaction[]; overlaps: ImportOverlap[] } {
  const groups = new Map<string, RowsByFile>()
  let hasConvertedIds = false
  let hasOriginalIds = false

  for (const tx of transactions) {
    const fileId = getImportFileId(tx.id)
    if (fileId === null) continue

    if (tx.broker_transaction_id) {
      if (tx.source === BrokerType.GENERIC) hasConvertedIds = true
      else hasOriginalIds = true
    }
    const key = overlapKey(tx)
    let byFile = groups.get(key)
    if (!byFile) {
      byFile = new Map()
      groups.set(key, byFile)
    }
    addRow(byFile, fileId, tx)
  }

  const dropped = new Set<GenericTransaction>()
  // One summary per (dropped file, kept file) pair, so the UI can name both
  const overlaps = new Map<string, ImportOverlap>()
  function removeCopies(byFile: RowsByFile): void {
    if (byFile.size < 2) return

    let keepFile: string | null = null
    let keepCount = 0
    for (const [fileId, rows] of byFile) {
      if (rows.length > keepCount) {
        keepFile = fileId
        keepCount = rows.length
      }
    }

    for (const [fileId, rows] of byFile) {
      if (fileId === keepFile || keepFile === null) continue
      const pairKey = JSON.stringify([fileId, keepFile])
      let overlap = overlaps.get(pairKey)
      if (!overlap) {
        overlap = { droppedFileId: fileId, keptFileId: keepFile, rows: 0, firstDate: rows[0].date, lastDate: rows[0].date }
        overlaps.set(pairKey, overlap)
      }
      for (const tx of rows) {
        dropped.add(tx)
        overlap.rows++
        if (tx.date < overlap.firstDate) overlap.firstDate = tx.date
        if (tx.date > overlap.lastDate) overlap.lastDate = tx.date
      }
    }
  }

  for (const files of groups.values()) {
    if (files.size < 2) continue
    for (const byFile of executionGroups(files)) removeCopies(byFile)
  }

  // Match an original export against its conversions only with positive
  // evidence. Keep the same financial checks as above. First handling each
  // format separately preserves the fallback for older CSVs without IDs.
  if (hasConvertedIds && hasOriginalIds) {
    const byReference = new Map<string, RowsByFile>()
    for (const tx of transactions) {
      if (dropped.has(tx)) continue
      const reference = executionReference(tx)
      const fileId = getImportFileId(tx.id)
      if (!reference || !fileId) continue
      const key = overlapKey(tx, reference)
      const files = byReference.get(key) ?? new Map<string, GenericTransaction[]>()
      addRow(files, fileId, tx)
      byReference.set(key, files)
    }
    for (const files of byReference.values()) removeCopies(files)
  }

  if (dropped.size === 0) return { kept: transactions, removed: [], overlaps: [] }
  return {
    kept: transactions.filter(tx => !dropped.has(tx)),
    removed: transactions.filter(tx => dropped.has(tx)),
    overlaps: [...overlaps.values()].sort((a, b) => b.rows - a.rows),
  }
}

/** Keep the overlap diagnostics before filtering superseded Stock Plan Activity. */
export function deduplicateTransactions(allTransactions: GenericTransaction[]): {
  transactions: GenericTransaction[]
  overlappingRows: GenericTransaction[]
  importOverlaps: ImportOverlap[]
} {
  const { kept, removed: overlappingRows, overlaps: importOverlaps } = findOverlappingImports(allTransactions)
  return { transactions: removeSupersededStockPlanActivity(kept), overlappingRows, importOverlaps }
}

/**
 * Stock Plan Activity transactions appear in the standard Schwab export, often with
 * missing price data (though users may manually add prices). When users also import
 * the Equity Awards file, we have more complete data for those same transactions.
 * This function filters out the duplicates, preferring Equity Awards data.
 *
 * Matching criteria:
 * - Same symbol
 * - Stock Plan Activity date is on same day or up to 6 days after Equity Awards date
 *   (settlement vs transaction date difference)
 * - Same quantity (if both have quantity)
 *
 * @param transactions Array of all loaded transactions
 * @returns Array with Stock Plan Activity removed when Equity Awards coverage exists
 */
function removeSupersededStockPlanActivity(transactions: GenericTransaction[]): GenericTransaction[] {
  // Helper function to check if a Stock Plan Activity transaction has Equity Awards coverage
  const hasEquityAwardsCoverage = (tx: GenericTransaction) => {
    if (!tx.symbol) return false

    const txDate = new Date(tx.date)
    return transactions.some(other => {
      // A transfer or a truncated vest marked UNKNOWN supplies no acquisition.
      if (other.source !== BrokerType.SCHWAB_EQUITY_AWARDS || other.type !== TransactionType.BUY) return false
      if (other.price == null || !other.quantity || other.ignored || other.incomplete) return false
      if (other.symbol !== tx.symbol) return false

      const otherDate = new Date(other.date)
      const daysDiff = Math.floor((txDate.getTime() - otherDate.getTime()) / (1000 * 60 * 60 * 24))

      // Check if Equity Awards transaction is on the same day or up to 6 days before
      if (daysDiff < 0 || daysDiff > 6) return false

      // If both have quantity, they should match
      if (tx.quantity !== null && other.quantity !== null && tx.quantity !== other.quantity) {
        return false
      }

      return true
    })
  }

  // Check if a transaction is Stock Plan Activity from standard Schwab export
  const isStockPlanActivity = (tx: GenericTransaction) => {
    return tx.source === BrokerType.SCHWAB &&
           tx.notes?.includes('Stock Plan Activity')
  }

  // Filter out Stock Plan Activity transactions that have Equity Awards coverage
  return transactions.filter(tx => {
    // If transaction is incomplete and has Equity Awards coverage, remove it
    if (tx.incomplete && hasEquityAwardsCoverage(tx)) {
      return false
    }
    // If transaction is Stock Plan Activity (even with price) and has Equity Awards coverage, remove it
    if (isStockPlanActivity(tx) && hasEquityAwardsCoverage(tx)) {
      return false
    }
    return true
  })
}
