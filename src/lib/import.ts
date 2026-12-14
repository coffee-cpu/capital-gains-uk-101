import { preprocessCSVText, parseCSVText } from './csvParser'
import { detectBroker } from './brokerDetector'
import { getParser } from './parsers/parserRegistry'
import { normalizeTransactionSymbols } from '../utils/symbolNormalization'
import { BrokerType } from '../types/broker'
import { GenericTransaction, GenericTransactionSchema } from '../types/transaction'
import { SkippedRow } from '../types/brokerDefinition'

/** Minimum detection confidence required to accept a file's broker format */
export const MIN_DETECTION_CONFIDENCE = 0.8

export interface CSVImportResult {
  broker: BrokerType
  confidence: number
  transactions: GenericTransaction[]
  /** Rows the parser left out in whole or in part, and why. */
  skippedRows: SkippedRow[]
}

export function skippedRowSummary(rows: SkippedRow[]): string {
  const partial = rows.filter(row => row.partial).length
  const skipped = rows.length - partial
  const count = (n: number) => `${n} row${n === 1 ? '' : 's'}`
  return [
    skipped && `${count(skipped)} skipped`,
    partial && `${count(partial)} partially imported`,
  ].filter(Boolean).join(' and ')
}

/** Short description of skipped rows for messages, e.g. 'row 3: unrecognised type "SEL"' */
export function describeSkippedRows(skippedRows: SkippedRow[], limit = 3): string {
  const describe = (s: SkippedRow) =>
    s.row !== undefined ? `row ${s.row}: ${s.reason}`
    : s.transactionId !== undefined ? `transaction ${s.transactionId}: ${s.reason}`
    : s.reason

  // Rows that change the totals come first, so a long run of exempt rows can't hide them
  const grouped = new Map<string, SkippedRow[]>()
  const listed: SkippedRow[] = []
  for (const s of skippedRows) {
    if (s.exempt && s.group) {
      const rows = grouped.get(s.group)
      if (rows) rows.push(s)
      else grouped.set(s.group, [s])
    } else {
      listed.push(s)
    }
  }
  listed.sort((a, b) => Number(a.exempt ?? false) - Number(b.exempt ?? false))
  const lines = listed.map(describe)
  for (const [group, rows] of grouped) {
    lines.push(rows.length === 1 ? describe(rows[0]) : `${rows.length} ${group}`)
  }

  const more = lines.length > limit ? `, and ${lines.length - limit} more` : ''
  return lines.slice(0, limit).join('; ') + more
}

/**
 * Use the original bytes in both clients, before decoding or BOM removal.
 * The prefix distinguishes new IDs from legacy filename-size IDs.
 */
export async function createFileId(bytes: ArrayBuffer): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new Error('File identification requires Web Crypto. Open the calculator over HTTPS or localhost.')
  }
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return 'sha256_' + Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * Turn the raw text of a broker export into GenericTransactions.
 *
 * Runs the whole import step: preprocessing (multi-section and metadata
 * formats), CSV parsing, broker detection, the broker's parser and symbol
 * normalisation. Pure and runtime-agnostic — persistence and duplicate-file
 * checks are left to the caller.
 *
 * @throws Error if the format can't be detected or no transactions are found
 */
export function importCSVText(text: string, fileId: string): CSVImportResult {
  // FileReader strips a UTF-8 BOM in the browser; Node's fs does not
  const content = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text

  const rawRows = parseCSVText(preprocessCSVText(content))

  const detection = detectBroker(rawRows)
  if (detection.confidence < MIN_DETECTION_CONFIDENCE) {
    throw new Error(`Could not detect CSV format (confidence: ${(detection.confidence * 100).toFixed(0)}%). Please check your CSV file format.`)
  }

  const parser = getParser(detection.broker)
  if (!parser) {
    throw new Error(`Unsupported broker: ${detection.broker}`)
  }

  const skippedRows: SkippedRow[] = []
  const transactions = validateTransactions(parser(rawRows, fileId, skippedRows), skippedRows)
  if (transactions.length === 0) {
    const detail = skippedRows.length > 0 ? ` (${describeSkippedRows(skippedRows)})` : ''
    throw new Error(`No valid transactions found in CSV${detail}`)
  }

  return {
    broker: detection.broker,
    confidence: detection.confidence,
    // Apply symbol normalization (e.g., FB -> META)
    transactions: normalizeTransactionSymbols(transactions),
    skippedRows,
  }
}

/**
 * Keep only transactions that match GenericTransactionSchema; report the
 * others in `skippedRows`, so a bad value (e.g. an impossible date) drops one
 * row with a reason instead of reaching the calculation or the database.
 */
export function validateTransactions(
  transactions: GenericTransaction[],
  skippedRows: SkippedRow[]
): GenericTransaction[] {
  return transactions.filter(tx => {
    const result = GenericTransactionSchema.safeParse(tx)
    if (result.success) return true
    const issue = result.error.issues[0]
    const field = issue.path.join('.') || 'transaction'
    skippedRows.push({ transactionId: tx.id, reason: `invalid ${field}: ${issue.message}` })
    return false
  })
}
