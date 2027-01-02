import { GenericTransaction, TransactionType } from '../../types/transaction'
import { RawCSVRow, BrokerType } from '../../types/broker'
import { SkippedRow } from '../../types/brokerDefinition'
import { CSVPreprocessor } from './fileUtils'
import { parseISODate, parseNumber } from './parsingUtils'
import { OCC_SYMBOL } from '../assetIdentity'
import { parseTradeNumber } from './tradeAmounts'

/**
 * Raw-file preprocessor for Interactive Brokers' multi-section CSV format.
 * Registered in `csvParser.ts`.
 */
export const ibCSVPreprocessor: CSVPreprocessor = {
  matches(content: string): boolean {
    const text = content.slice(0, 2000)
    const hasStatement = text.includes('Statement,Header,') || text.includes('Statement,Data,')
    const hasTransactionHistory =
      text.includes('Transaction History,Header,') || text.includes('Transaction History,Data,')
    return hasStatement && hasTransactionHistory
  },
  apply: preprocessInteractiveBrokersCSV,
}

/**
 * Preprocess Interactive Brokers CSV to handle its multi-section format
 *
 * IB CSVs have multiple sections with different column counts:
 * - Statement: 4 columns (Statement,Header/Data,Field Name,Field Value)
 * - Summary: 4 columns (Summary,Header/Data,Field Name,Field Value)
 * - Transaction History: 11+ columns
 *
 * We extract the Transaction History header and promote it to the CSV's single header row,
 * then include Summary data rows (padded to match the header width so base currency can be
 * extracted downstream) alongside Transaction History data rows.
 */
export function preprocessInteractiveBrokersCSV(text: string): string {
  if (!text) {
    throw new Error('Failed to read file')
  }

  const lines = text.split(/\r?\n/)
  let headerRow: string | null = null
  const summaryDataRows: Array<{ sectionName: string; rowType: string; restOfLine: string }> = []
  const transactionRows: string[] = []

  for (const line of lines) {
    if (!line.trim()) continue

    // Parse the line to extract section name and row type
    // Use a simple regex since we just need the first two columns
    const match = line.match(/^([^,]+),([^,]+),(.*)$/)
    if (!match) {
      continue
    }

    const sectionName = match[1]
    const rowType = match[2]
    const restOfLine = match[3]

    if (rowType === 'Header') {
      // Store the header for Transaction History section
      if (sectionName === 'Transaction History') {
        // Create header row with Section and RowType columns prepended
        headerRow = `Section,RowType,${restOfLine}`
      }
    } else if (rowType === 'Data') {
      // Collect data rows for Transaction History section
      if (sectionName === 'Transaction History') {
        transactionRows.push(`${sectionName},${rowType},${restOfLine}`)
      } else if (sectionName === 'Summary') {
        // Defer padding until we've seen the TH header (field count varies by IB export version)
        summaryDataRows.push({ sectionName, rowType, restOfLine })
      }
    }
  }

  if (!headerRow) {
    throw new Error('Could not find Transaction History header in Interactive Brokers CSV')
  }

  // Pad Summary rows to match the TH header width so PapaParse accepts both
  // old (10 TH fields) and new (11+ TH fields) IB export formats.
  const headerFieldCount = headerRow.split(',').length
  const summaryRows = summaryDataRows.map(({ sectionName, rowType, restOfLine }) => {
    const baseRow = `${sectionName},${rowType},${restOfLine}`
    const paddingCount = Math.max(0, headerFieldCount - baseRow.split(',').length)
    return baseRow + ','.repeat(paddingCount)
  })

  // Build the final CSV with header FIRST, then Summary rows, then Transaction History rows
  const processedRows = [headerRow, ...summaryRows, ...transactionRows]

  if (processedRows.length <= 1) {
    throw new Error('Could not find Transaction History data in Interactive Brokers CSV')
  }

  return processedRows.join('\n')
}

/**
 * Transaction types from IB that represent actual trades (capital gains relevant)
 */
const TRADE_TYPES = new Set(['Buy', 'Sell', 'Assignment'])

/**
 * Transaction types from IB for interest (credit/debit)
 */
const INTEREST_TYPES = new Set(['Credit Interest', 'Debit Interest', 'Investment Interest Paid', 'Investment Interest Received'])

/**
 * Transaction types from IB for transfers (deposits/withdrawals, FX conversions)
 */
const TRANSFER_TYPES = new Set(['Deposit', 'Withdrawal', 'Transfer', 'Forex Trade Component'])

/**
 * Transaction types from IB for fees (subscriptions, withdrawal fees, FX adjustments)
 */
const FEE_TYPES = new Set(['Other Fee', 'Adjustment'])

/**
 * Transaction types from IB for taxes (VAT on subscriptions)
 */
const TAX_TYPES = new Set(['Sales Tax'])

/**
 * Parsed options symbol components
 */
interface ParsedIBOptionsSymbol {
  underlying: string
  expirationDate: string // YYYY-MM-DD
  strikePrice: number
  optionType: 'CALL' | 'PUT'
}

/**
 * OCC symbols encode YYMMDD, call/put and the strike in thousandths.
 * Distinguish an ordinary share from an unreadable contract so a broken
 * option cannot silently enter the share pool.
 */
function parseIBOptionsSymbol(symbol: string): ParsedIBOptionsSymbol | SkippedRow | null {
  const match = OCC_SYMBOL.exec(symbol)
  if (!match) {
    if (/\d{6}[CP][A-Z0-9]{8}$/i.test(symbol) || /\s+\d{6}(?:[CP]\d+|[A-Z]\d{8})$/i.test(symbol)) {
      return { reason: 'invalid or unsupported option symbol' }
    }
    return null
  }

  const [, underlying, terms] = match
  const expirationDate = parseISODate(`20${terms.slice(0, 2)}-${terms.slice(2, 4)}-${terms.slice(4, 6)}`)
  if (!expirationDate) return { reason: 'invalid option expiry' }
  const strikePrice = Number(terms.slice(7)) / 1000
  if (!strikePrice) return { reason: 'invalid option strike' }
  return { underlying, expirationDate, strikePrice, optionType: terms[6] === 'C' ? 'CALL' : 'PUT' }
}

/**
 * Parse gross amount from IB row (handles column name with trailing space)
 */
function parseGrossAmount(row: RawCSVRow, read: typeof parseTradeNumber = parseNumber): number | null {
  return read(row['Gross Amount '] || row['Gross Amount']) ?? null
}

/**
 * Create base transaction object with common fields
 */
function createBaseTransaction(
  fileId: string,
  rowIndex: number,
  baseCurrency: string,
  date: string,
  description: string | undefined
): Omit<GenericTransaction, 'type' | 'symbol' | 'quantity' | 'price' | 'total' | 'fee' | 'notes'> {
  return {
    id: `${fileId}-${rowIndex}`,
    source: BrokerType.INTERACTIVE_BROKERS,
    name: description || null,
    date,
    currency: baseCurrency,
    ratio: null,
    incomplete: false,
    ignored: false,
  }
}

/**
 * Normalize Interactive Brokers CSV rows to GenericTransaction format
 *
 * IB Transaction History CSV has a multi-section format:
 * - First column: Section name (e.g., "Transaction History", "Statement", "Summary")
 * - Second column: Row type ("Header" or "Data")
 * - Variable columns per section
 *
 * We focus on the "Transaction History" section for buy/sell transactions
 *
 * @param rows Raw CSV rows
 * @param fileId Unique identifier for this file
 * @param skippedRows If given, receives excluded bond trades and invalid trades
 */
export function normalizeInteractiveBrokersTransactions(
  rows: RawCSVRow[],
  fileId: string,
  skippedRows?: SkippedRow[]
): GenericTransaction[] {
  const transactions: GenericTransaction[] = []
  let rowIndex = 1

  // Extract base currency from Summary section if available
  const baseCurrency = extractBaseCurrency(rows)

  // Collect Transaction History data rows and sort by date (IB CSVs are reverse chronological)
  const dataRows = rows.filter(
    row => row['Section'] === 'Transaction History' && row['RowType'] === 'Data'
  )
  dataRows.sort((a, b) => (a['Date'] || '').localeCompare(b['Date'] || ''))

  for (const row of dataRows) {
    const bondTrade = describeBondTrade(row)
    if (bondTrade) {
      skippedRows?.push(bondTrade)
      continue
    }
    const normalized = normalizeIBTransactionHistoryRow(row, fileId, rowIndex, baseCurrency)
    if (!normalized) continue
    if ('reason' in normalized) {
      // Preprocessing removes sections and sorts trades, so identify the row by its contents.
      skippedRows?.push(normalized)
    } else {
      transactions.push(normalized)
      rowIndex++
    }
  }

  return transactions
}

/**
 * Extract base currency from Summary section
 * Works with both preprocessed and raw formats
 */
function extractBaseCurrency(rows: RawCSVRow[]): string {
  for (const row of rows) {
    // Preprocessed format: Section, RowType columns
    const sectionName = row['Section']
    const rowType = row['RowType']

    // In preprocessed format, Summary rows have Date column containing "Base Currency"
    // because the columns are: Section, RowType, Date (which maps to Field Name for Summary rows)
    if (sectionName === 'Summary' && rowType === 'Data') {
      const fieldName = row['Date'] // Field Name is in the Date column position
      const fieldValue = row['Account'] // Field Value is in the Account column position
      if (fieldName === 'Base Currency') {
        return fieldValue || 'USD'
      }
    }
  }
  return 'USD'
}

/**
 * Normalize a single IB Transaction History row
 */
function normalizeIBTransactionHistoryRow(
  row: RawCSVRow,
  fileId: string,
  rowIndex: number,
  baseCurrency: string
): GenericTransaction | SkippedRow | null {
  const transactionType = row['Transaction Type']?.trim()
  if (!transactionType) {
    return null
  }

  // Extract common fields
  const dateStr = row['Date']?.trim()
  const description = row['Description']?.trim()

  // Parse date (format: YYYY-MM-DD)
  const date = parseISODate(dateStr)
  if (!date) {
    if (TRADE_TYPES.has(transactionType)) {
      return { reason: `${transactionType} ${row['Symbol'] || ''} has an invalid date "${dateStr ?? ''}"` }
    }
    return null
  }

  // Handle trade transactions (Buy, Sell, Assignment)
  if (TRADE_TYPES.has(transactionType)) {
    return normalizeTradeRow(row, fileId, rowIndex, baseCurrency, transactionType, date, description)
  }

  // Handle dividend transactions
  if (transactionType === 'Dividend') {
    return normalizeDividendRow(row, fileId, rowIndex, baseCurrency, date, description)
  }

  // Handle interest transactions
  if (INTEREST_TYPES.has(transactionType)) {
    return normalizeInterestRow(row, fileId, rowIndex, baseCurrency, transactionType, date, description)
  }

  // Handle foreign tax withholding (tax on dividends)
  if (transactionType === 'Foreign Tax Withholding') {
    const symbol = row['Symbol']?.trim()
    return {
      ...createBaseTransaction(fileId, rowIndex, baseCurrency, date, description),
      symbol: (symbol && symbol !== '-') ? symbol : 'CASH',
      type: TransactionType.TAX_ON_DIVIDEND,
      quantity: null,
      price: null,
      total: parseGrossAmount(row),
      fee: null,
      notes: 'Foreign Tax Withholding',
    }
  }

  // Handle fee transactions (subscription fees, withdrawal fees, FX adjustments)
  if (FEE_TYPES.has(transactionType)) {
    const symbol = row['Symbol']?.trim()
    return {
      ...createBaseTransaction(fileId, rowIndex, baseCurrency, date, description),
      symbol: (symbol && symbol !== '-') ? symbol : 'CASH',
      type: TransactionType.FEE,
      quantity: null,
      price: null,
      total: parseGrossAmount(row),
      fee: null,
      notes: transactionType,
    }
  }

  // Handle tax transactions (VAT on subscriptions)
  if (TAX_TYPES.has(transactionType)) {
    return {
      ...createBaseTransaction(fileId, rowIndex, baseCurrency, date, description),
      symbol: 'CASH',
      type: TransactionType.TAX,
      quantity: null,
      price: null,
      total: parseGrossAmount(row),
      fee: null,
      notes: transactionType,
    }
  }

  // Handle transfer transactions (deposits, withdrawals, FX conversions)
  if (TRANSFER_TYPES.has(transactionType)) {
    const symbol = row['Symbol']?.trim()
    return {
      ...createBaseTransaction(fileId, rowIndex, baseCurrency, date, description),
      symbol: (symbol && symbol !== '-') ? symbol : 'CASH',
      type: TransactionType.TRANSFER,
      quantity: null,
      price: null,
      total: parseGrossAmount(row),
      fee: null,
      notes: transactionType,
    }
  }

  // Return UNKNOWN for unrecognized transaction types
  console.warn(`Unknown Interactive Brokers transaction type: "${transactionType}", marking as UNKNOWN`)
  const symbol = row['Symbol']?.trim() || ''
  return {
    ...createBaseTransaction(fileId, rowIndex, baseCurrency, date, description),
    symbol,
    type: TransactionType.UNKNOWN,
    quantity: null,
    price: null,
    total: parseGrossAmount(row),
    fee: null,
    notes: `Unrecognized transaction type: ${transactionType}`,
  }
}

/**
 * Normalize a trade row (Buy, Sell, Assignment)
 */
function normalizeTradeRow(
  row: RawCSVRow,
  fileId: string,
  rowIndex: number,
  baseCurrency: string,
  transactionType: string,
  date: string,
  description: string | undefined
): GenericTransaction | SkippedRow | null {
  const symbol = row['Symbol']?.trim()
  const assignment = transactionType === 'Assignment'
  if (!symbol || symbol === '-') {
    return { reason: `${transactionType} on ${date} has no symbol` }
  }

  const trade = `${transactionType} ${symbol} on ${date}`
  const parsed = parseIBOptionsSymbol(symbol)
  if (parsed && 'reason' in parsed) return { reason: `${trade} has an ${parsed.reason}` }

  // A share leg needs a side. Assignment alone doesn't tell us whether
  // the shares were bought or sold, and the quantity may be unsigned.
  if (assignment && !parsed) {
    return { reason: `${trade} has no option contract or explicit trade side. Check the underlying share trade against the statement.` }
  }

  // Keep an assignment with an unknown count. Replay needs the row to
  // suppress a guessed expiry and report IB_OPTION_HISTORY.
  const rawQuantity = parseTradeNumber(row['Quantity'])
  const validCount = !parsed || Number.isSafeInteger(rawQuantity)
  const quantity = rawQuantity && validCount ? Math.abs(rawQuantity) : null
  if (quantity === null && !assignment) {
    return { reason: `${trade} requires a non-zero ${parsed ? 'integer ' : ''}Quantity` }
  }
  const rawGross = (row['Gross Amount '] || row['Gross Amount'])?.trim()
  const grossAmount = parseGrossAmount(row, parseTradeNumber)
  if (grossAmount === null && (!assignment || (rawGross && rawGross !== '-'))) {
    return { reason: `${trade} requires a valid Gross Amount` }
  }
  const rawCommission = row['Commission']?.trim()
  const parsedCommission = parseTradeNumber(rawCommission)
  if (rawCommission && rawCommission !== '-' && parsedCommission === undefined) {
    return { reason: `${trade} has an invalid Commission` }
  }
  const commission = Math.abs(parsedCommission ?? 0)

  // IB quantities can be negative for sells. Gross Amount is in the base currency.
  const total = grossAmount !== null ? Math.abs(grossAmount) : null
  const price = total !== null && quantity !== null && quantity > 0 ? total / quantity : null

  // The side is explicit even when a sale's quantity is unsigned. Only
  // opening vs closing depends on trades in other statements.
  const side = transactionType === 'Sell' ? TransactionType.SELL : TransactionType.BUY
  const tradeRow = {
    ...createBaseTransaction(fileId, rowIndex, baseCurrency, date, description),
    symbol,
    type: assignment ? TransactionType.OPTIONS_ASSIGNED : side,
    quantity,
    price,
    total,
    fee: commission || null,
    notes: assignment ? 'Options Assignment' : null,
  }
  if (!parsed) return tradeRow
  // IB Gross Amount already includes the multiplier, so omit contract_size.
  return {
    ...tradeRow,
    underlying_symbol: parsed.underlying,
    option_type: parsed.optionType,
    strike_price: parsed.strikePrice,
    expiration_date: parsed.expirationDate,
  }
}

/**
 * Parse net amount from IB row (handles column name with trailing space)
 */
function parseNetAmount(row: RawCSVRow): number | null {
  return parseNumber(row['Net Amount '] || row['Net Amount']) ?? null
}

/**
 * Normalize a dividend row
 *
 * IB provides:
 * - Gross Amount: dividend before withholding tax
 * - Net Amount: dividend after withholding tax
 * - Withholding = Gross - Net
 */
function normalizeDividendRow(
  row: RawCSVRow,
  fileId: string,
  rowIndex: number,
  baseCurrency: string,
  date: string,
  description: string | undefined
): GenericTransaction | null {
  const symbol = row['Symbol']?.trim()
  if (!symbol || symbol === '-') return null

  const grossAmount = parseGrossAmount(row)
  const netAmount = parseNetAmount(row)

  // Calculate withholding tax as difference between gross and net
  // If net is not available, withholding is null (no tax withheld or data unavailable)
  let withholdingTax: number | null = null
  if (grossAmount !== null && netAmount !== null) {
    const diff = Math.abs(grossAmount) - Math.abs(netAmount)
    // Only set withholding if there's a meaningful difference (> 0.001)
    withholdingTax = diff > 0.001 ? diff : null
  }

  // Use net amount as total if available, otherwise gross
  const total = netAmount !== null ? Math.abs(netAmount) : (grossAmount !== null ? Math.abs(grossAmount) : null)

  // Build notes
  const notes: string[] = []
  if (grossAmount !== null && withholdingTax !== null) {
    notes.push(`Gross: ${Math.abs(grossAmount).toFixed(2)} ${baseCurrency}, Tax withheld: ${withholdingTax.toFixed(2)} ${baseCurrency}`)
  }

  return {
    ...createBaseTransaction(fileId, rowIndex, baseCurrency, date, description),
    symbol,
    type: TransactionType.DIVIDEND,
    quantity: null,
    price: null,
    total,
    fee: null,
    notes: notes.length > 0 ? notes.join(', ') : null,
    // SA106 dividend withholding fields
    grossDividend: grossAmount !== null ? Math.abs(grossAmount) : null,
    withholdingTax,
  }
}

/**
 * Normalize an interest row (Credit Interest, Debit Interest, Investment Interest
 * Paid/Received).
 *
 * Debit Interest is margin interest charged to the account. It is a cost, not
 * income, and an individual can't deduct it from interest income or capital
 * gains, so it is recorded as a FEE and stays out of the interest totals.
 *
 * Investment Interest Paid (accrued interest paid when buying a bond) stays as
 * negative INTEREST: under the accrued income scheme it reduces the interest
 * later received on that bond.
 */
function normalizeInterestRow(
  row: RawCSVRow,
  fileId: string,
  rowIndex: number,
  baseCurrency: string,
  transactionType: string,
  date: string,
  description: string | undefined
): GenericTransaction | null {
  return {
    ...createBaseTransaction(fileId, rowIndex, baseCurrency, date, description),
    symbol: 'CASH', // Placeholder for interest transactions
    type: transactionType === 'Debit Interest' ? TransactionType.FEE : TransactionType.INTEREST,
    quantity: null,
    price: null,
    total: parseGrossAmount(row), // Negative for money paid out
    fee: null,
    notes: transactionType,
  }
}

const GILT_GROUP = 'UK gilt trades left out: gilts are exempt from Capital Gains Tax'

/**
 * Why a bond trade is left out, or null when the row isn't one.
 *
 * Bonds aren't supported: they're quoted per 100 of nominal and come with
 * accrued interest rows, and without real exports of their sales and
 * redemptions we can't parse them reliably. UK gilts (IB symbol UKT, or UKTI
 * for index-linked) are exempt from CGT (TCGA92/S115), so leaving them out is
 * right; other bonds may be taxable, so the user is told either way. Their
 * coupons and accrued interest are still read as interest.
 */
function describeBondTrade(row: RawCSVRow): SkippedRow | null {
  const transactionType = row['Transaction Type']?.trim()
  const symbol = row['Symbol']?.trim()
  if (!transactionType || !TRADE_TYPES.has(transactionType) || !symbol || !isBondSymbol(symbol)) {
    return null
  }
  const trade = `${transactionType.toLowerCase()} of ${symbol} on ${row['Date']?.trim()}`
  return /^UKTI?\s/.test(symbol)
    ? { reason: `UK gilt ${trade} left out: gilts are exempt from Capital Gains Tax`, exempt: true, group: GILT_GROUP }
    : { reason: `bond ${trade} left out: bonds aren't supported, so if it's taxable add it in a Generic CSV file` }
}

/**
 * Check if a symbol represents a bond
 * Bonds typically have spaces and contain fractions like "0 5/8" or maturity dates
 */
function isBondSymbol(symbol: string): boolean {
  // Bond symbols typically contain fractions (e.g., "0 5/8") or multiple spaces
  // Examples: "UKT 0 5/8 06/07/25"
  // Stock/options don't have fractions in their symbols
  if (symbol.includes('/') && symbol.includes(' ')) {
    return true
  }

  // Check for government bond patterns (e.g., "UKT 0" - government code followed by coupon rate)
  // These start with 2-3 letter government code, space, then a digit representing coupon
  // Options are different: "SQ    220916C00210000" - ticker, spaces, date+strike
  // Key difference: bonds have "UKT 0" pattern (code + single digit coupon), options have 6+ digit date codes
  if (/^[A-Z]{2,3}\s+\d\s/.test(symbol)) {
    return true
  }

  return false
}
