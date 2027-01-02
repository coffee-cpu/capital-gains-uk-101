import type { SkippedRow } from '../../types/brokerDefinition'
import { parseRowAmounts, parseTradeNumber } from './tradeAmounts'
import { GenericTransaction, parseRatioMultiplier, TransactionType } from '../../types/transaction'
import { RawCSVRow, BrokerType } from '../../types/broker'
import { parseISODate, parseNumber } from './parsingUtils'

/**
 * Normalize Freetrade CSV rows to GenericTransaction format
 * @param rows Raw CSV rows
 * @param fileId Unique identifier for this file (e.g. 'freetrade-abc123')
 */
export function normalizeFreetradeTransactions(rows: RawCSVRow[], fileId: string, skippedRows?: SkippedRow[]): GenericTransaction[] {
  const transactions: GenericTransaction[] = []
  let rowIndex = 1

  for (const [index, row] of rows.entries()) {
    const normalized = normalizeFreetradeRow(row, fileId, rowIndex)
    if (typeof normalized === 'string') {
      skippedRows?.push({ row: index + 2, reason: normalized })
    } else if (normalized) {
      transactions.push(normalized)
      rowIndex++
    }
  }

  return transactions
}

/**
 * Normalize a single Freetrade row
 */
function normalizeFreetradeRow(row: RawCSVRow, fileId: string, rowIndex: number): GenericTransaction | string | null {
  const type = row['Type']?.trim()
  const title = row['Title']?.trim()
  const timestamp = row['Timestamp']?.trim()
  const ticker = row['Ticker']?.trim()
  const isin = row['ISIN']?.trim().toUpperCase()

  if (type === 'MONTHLY_STATEMENT' || type === 'TAX_CERTIFICATE') return null

  // Parse date from timestamp (ISO format: 2025-11-01T00:00:00.000Z)
  const date = parseFreetradeDate(timestamp)
  if (!date) {
    return `invalid date "${timestamp ?? ''}"`
  }

  // Handle different transaction types
  if (type === 'ORDER' || type === 'FREESHARE_ORDER') {
    return parseOrderTransaction(row, fileId, rowIndex, date, title, ticker, isin, type === 'FREESHARE_ORDER')
  } else if (type === 'DIVIDEND') {
    return parseDividendTransaction(row, fileId, rowIndex, date, title, ticker, isin)
  } else if (type === 'INTEREST_FROM_CASH') {
    return parseInterestTransaction(row, fileId, rowIndex, date)
  } else if (type === 'TOP_UP' || type === 'WITHDRAWAL') {
    return parseTransferTransaction(row, fileId, rowIndex, date, type)
  } else if (type === 'STOCK_SPLIT') {
    return parseStockSplitTransaction(row, fileId, rowIndex, date, title, ticker, isin)
  }

  // Return UNKNOWN for unrecognized transaction types
  console.warn(`Unknown Freetrade type: "${type}", marking as UNKNOWN`)
  return {
    id: `${fileId}-${rowIndex}`,
    source: BrokerType.FREETRADE,
    symbol: ticker || '',
    isin: isin || null,
    name: title || null,
    date,
    type: TransactionType.UNKNOWN,
    quantity: null,
    price: null,
    currency: row['Account Currency']?.trim() || 'GBP',
    total: parseNumber(row['Total Amount']) ?? null,
    fee: null,
    ratio: null,
    notes: `Unrecognized transaction type: ${type}`,
    incomplete: false,
    ignored: false,
  }
}

/**
 * Parse ORDER transaction (BUY or SELL) or FREESHARE_ORDER
 */
function parseOrderTransaction(
  row: RawCSVRow,
  fileId: string,
  rowIndex: number,
  date: string,
  title: string,
  ticker: string,
  isin: string,
  isFreeShare = false
): GenericTransaction | string {
  const type = isFreeShare ? TransactionType.BUY : row['Buy / Sell']?.trim()
  if (type !== 'BUY' && type !== 'SELL') return 'ORDER requires BUY or SELL'
  const accountCurrency = row['Account Currency']?.trim() || 'GBP'
  const amounts = parseRowAmounts(type, ticker, {
    quantity: row['Quantity'],
    price: isFreeShare ? '0' : row['Price per Share in Account Currency'],
    total: isFreeShare ? '0' : row['Total Amount'],
  })
  if (amounts.kind === 'invalid') return amounts.reason
  const { quantity, price: pricePerShare, total: totalAmount } = amounts
  const stampDuty = isFreeShare ? 0 : parseTradeNumber(row['Stamp Duty'])
  const fxFeeAmount = isFreeShare ? 0 : parseTradeNumber(row['FX Fee Amount'])
  if (row['Stamp Duty']?.trim() && stampDuty === undefined) return 'invalid Stamp Duty'
  if (row['FX Fee Amount']?.trim() && fxFeeAmount === undefined) return 'invalid FX Fee Amount'

  // Combine stamp duty and FX fees (both are allowable costs per HMRC CG15250)
  let totalFee: number | null = null
  const feeNotes: string[] = []

  if (stampDuty !== undefined && stampDuty > 0) {
    totalFee = stampDuty
    feeNotes.push(`Stamp Duty: ${stampDuty}`)
  }

  if (fxFeeAmount !== undefined && fxFeeAmount > 0) {
    totalFee = totalFee !== null ? totalFee + fxFeeAmount : fxFeeAmount
    feeNotes.push(`FX Fee: ${fxFeeAmount}`)
  }

  // Build notes
  const notes: string[] = []
  if (isin) notes.push(`ISIN: ${isin}`)
  if (isFreeShare) notes.push('Free share (£0 acquisition cost)')
  if (feeNotes.length > 0) notes.push(feeNotes.join(', '))

  return {
    id: `${fileId}-${rowIndex}`,
    source: BrokerType.FREETRADE,
    symbol: ticker || '',
    isin: isin || null,
    name: title || null,
    date,
    type,
    quantity,
    price: pricePerShare,
    currency: accountCurrency,
    total: totalAmount !== null ? Math.abs(totalAmount) : null,
    fee: totalFee,
    ratio: null,
    notes: notes.length > 0 ? notes.join(', ') : null,
    incomplete: false,
    ignored: false,
  }
}

/**
 * Parse DIVIDEND transaction
 *
 * Freetrade provides:
 * - Dividend Gross Distribution Amount: gross dividend before withholding
 * - Dividend Withheld Tax Amount: tax withheld at source
 * - Dividend Net Distribution Amount: net dividend (gross - withholding)
 */
function parseDividendTransaction(
  row: RawCSVRow,
  fileId: string,
  rowIndex: number,
  date: string,
  title: string,
  ticker: string,
  isin: string
): GenericTransaction | string {
  const grossAmount = parseTradeNumber(row['Dividend Gross Distribution Amount'])
  if (grossAmount === undefined) return 'DIVIDEND requires a valid Dividend Gross Distribution Amount'
  const net = parseTradeNumber(row['Dividend Net Distribution Amount'])
  const tax = parseTradeNumber(row['Dividend Withheld Tax Amount'])
  const quantity = parseTradeNumber(row['Dividend Eligible Quantity']) ?? null
  if (row['Dividend Net Distribution Amount']?.trim() && net === undefined) return 'invalid Dividend Net Distribution Amount'
  if (row['Dividend Withheld Tax Amount']?.trim() && tax === undefined) return 'invalid Dividend Withheld Tax Amount'
  if (row['Dividend Eligible Quantity']?.trim() && quantity === null) return 'invalid Dividend Eligible Quantity'

  // Prefer the stated figures. Separately rounded amounts can differ by a penny.
  const withheldTax = tax ?? (net === undefined ? null : grossAmount - net)
  const netAmount = net ?? grossAmount - (withheldTax ?? 0)
  if (Math.abs(netAmount) > Math.abs(grossAmount) ||
      (netAmount !== 0 && Math.sign(netAmount) !== Math.sign(grossAmount))) {
    return 'inconsistent dividend gross and net amounts'
  }
  if (Math.abs(grossAmount - netAmount - (withheldTax ?? 0)) > 0.01 + 1e-9) {
    return 'inconsistent dividend gross, net and withholding amounts'
  }
  const accountCurrency = row['Account Currency']?.trim() || 'GBP'

  const notes = []
  if (isin) notes.push(`ISIN: ${isin}`)
  if (grossAmount && withheldTax) {
    notes.push(`Gross: ${grossAmount} ${accountCurrency}, Tax withheld: ${withheldTax} ${accountCurrency}`)
  }

  return {
    id: `${fileId}-${rowIndex}`,
    source: BrokerType.FREETRADE,
    symbol: ticker || '',
    isin: isin || null,
    name: title || null,
    date,
    type: TransactionType.DIVIDEND,
    quantity, // Number of shares eligible for dividend
    price: null,
    currency: accountCurrency,
    total: netAmount, // Net amount (after withholding)
    fee: null, // Don't store withholding as fee - use dedicated field
    ratio: null,
    notes: notes.length > 0 ? notes.join(', ') : null,
    incomplete: false,
    ignored: false,
    // SA106 dividend withholding fields
    grossDividend: grossAmount,
    withholdingTax: withheldTax || null,
  }
}

/**
 * Parse INTEREST_FROM_CASH transaction
 */
function parseInterestTransaction(
  row: RawCSVRow,
  fileId: string,
  rowIndex: number,
  date: string
): GenericTransaction | string {
  const totalAmount = parseTradeNumber(row['Total Amount'])
  if (totalAmount === undefined) return 'INTEREST_FROM_CASH requires a valid Total Amount'
  const accountCurrency = row['Account Currency']?.trim() || 'GBP'

  return {
    id: `${fileId}-${rowIndex}`,
    source: BrokerType.FREETRADE,
    symbol: 'CASH',
    name: 'Interest from Cash',
    date,
    type: TransactionType.INTEREST,
    quantity: null,
    price: null,
    currency: accountCurrency,
    total: totalAmount,
    fee: null,
    ratio: null,
    notes: null,
    incomplete: false,
    ignored: false,
  }
}

/**
 * Parse TOP_UP or WITHDRAWAL transaction
 */
function parseTransferTransaction(
  row: RawCSVRow,
  fileId: string,
  rowIndex: number,
  date: string,
  type: string
): GenericTransaction | null {
  const totalAmount = parseNumber(row['Total Amount']) || null
  const accountCurrency = row['Account Currency']?.trim() || 'GBP'

  return {
    id: `${fileId}-${rowIndex}`,
    source: BrokerType.FREETRADE,
    symbol: 'CASH',
    name: type === 'TOP_UP' ? 'Top up' : 'Withdrawal',
    date,
    type: TransactionType.TRANSFER,
    quantity: null,
    price: null,
    currency: accountCurrency,
    total: totalAmount !== null ? Math.abs(totalAmount) : null,
    fee: null,
    ratio: null,
    notes: type === 'TOP_UP' ? 'Deposit' : 'Withdrawal',
    incomplete: false,
    ignored: false,
  }
}

/**
 * Parse STOCK_SPLIT transaction (if present in Freetrade data)
 */
function parseStockSplitTransaction(
  row: RawCSVRow,
  fileId: string,
  rowIndex: number,
  date: string,
  title: string,
  ticker: string,
  isin: string
): GenericTransaction | string {
  if (!ticker) return 'STOCK_SPLIT requires a ticker'
  const from = row['Stock Split Rate of Share Outturn From']?.trim()
  const to = row['Stock Split Rate of Share Outturn To']?.trim()

  // Keep missing ratios for automatic lookup. Never apply a numeric prefix
  // of a malformed field to earlier trades.
  let ratio: string | null = null
  if (from || to) {
    const oldShares = parseTradeNumber(from)
    const newShares = parseTradeNumber(to)
    if (oldShares === undefined || newShares === undefined) return 'invalid stock split ratio'
    ratio = `${newShares}:${oldShares}`
    try {
      parseRatioMultiplier(ratio)
    } catch {
      return 'invalid stock split ratio'
    }
  }

  const notes = []
  if (isin) notes.push(`ISIN: ${isin}`)
  if (ratio) notes.push(`Stock split: ${ratio}`)

  return {
    id: `${fileId}-${rowIndex}`,
    source: BrokerType.FREETRADE,
    symbol: ticker || '',
    isin: isin || null,
    name: title || null,
    date,
    type: TransactionType.STOCK_SPLIT,
    quantity: null,
    price: null,
    currency: 'GBP',
    total: null,
    fee: null,
    ratio,
    notes: notes.length > 0 ? notes.join(', ') : null,
    incomplete: !ratio,
    ignored: false,
  }
}

/**
 * Parse Freetrade date format: ISO 8601 (2025-11-01T00:00:00.000Z)
 * Returns ISO date string (YYYY-MM-DD) or null
 */
function parseFreetradeDate(dateStr: string): string | null {
  return parseISODate(dateStr)
}
