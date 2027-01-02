import { GenericTransaction, TransactionType, TransactionTypeValue } from '../../types/transaction'
import { RawCSVRow, BrokerType } from '../../types/broker'
import { SkippedRow } from '../../types/brokerDefinition'
import { parseRowAmounts, parseTradeNumber } from './tradeAmounts'
import { validExecutionReference } from '../executionReference'
import { isFiatCurrency } from '../currencies'

/**
 * Expected CSV columns for generic format:
 * - symbol (required)
 * - name (optional)
 * - date (required, YYYY-MM-DD format)
 * - type (required, no options or short sells)
 * - quantity (positive for BUY/SELL, otherwise optional)
 * - price (non-negative for BUY/SELL, otherwise optional)
 * - currency (required, e.g., USD, GBP, EUR; may be blank on STOCK_SPLIT rows, which have no amounts)
 * - total (optional, number)
 * - fee (optional, number)
 * - fee_currency (optional, when the fee is in a different currency from `currency`, e.g. GBP on a USD trade; GBX is read as pence)
 * - split_ratio (optional, for STOCK_SPLIT only, e.g., "10:1", "2:1")
 * - isin (optional, 12-character ISIN; matches the security across brokers)
 * - gross_dividend, withholding_tax (optional amounts in the row currency)
 * - asset_class (optional: "share" or "crypto"; determines the holding for trades and splits and the SA108 section)
 * - execution_ref (optional, broker-prefixed ID preserved on conversion)
 * - notes (optional, text)
 */

/**
 * Normalize generic CSV rows in our standard format
 * @param rows Raw CSV rows
 * @param fileId Unique identifier for this file
 * @param skippedRows If given, receives every row that was dropped and why
 */
export function normalizeGenericTransactions(
  rows: RawCSVRow[],
  fileId: string,
  skippedRows?: SkippedRow[]
): GenericTransaction[] {
  const transactions: GenericTransaction[] = []
  let rowIndex = 1

  rows.forEach((row, index) => {
    // Spreadsheets save blank rows as ",,,,": nothing was lost, so don't report them
    if (Object.values(row).every(value => !value?.trim())) return

    const normalized = normalizeGenericRow(row, fileId, rowIndex)
    if (typeof normalized === 'string') {
      // +2: spreadsheet row number (rows are 1-based and the header is row 1)
      skippedRows?.push({ row: index + 2, reason: normalized })
    } else {
      transactions.push(normalized)
      rowIndex++
    }
  })

  return transactions
}

const optionFields = ['underlying_symbol', 'option_type', 'strike_price', 'expiration_date', 'contract_size'] as const

/**
 * Normalize a single generic row
 * @returns The transaction, or the reason the row was skipped
 */
function normalizeGenericRow(
  row: RawCSVRow,
  fileId: string,
  rowIndex: number
): GenericTransaction | string {
  // Required fields
  const symbol = row['symbol']?.trim() || ''
  const dateStr = row['date']?.trim()
  const typeStr = row['type']?.trim()
  const currencyText = row['currency']?.trim().toUpperCase()

  if (!dateStr) {
    return 'missing date'
  }
  if (!typeStr) {
    return 'missing type'
  }
  if (!isValidISODate(dateStr)) {
    return `date "${dateStr}" is not in YYYY-MM-DD format`
  }

  // Validate transaction type
  const type = parseGenericType(typeStr)
  if (!type) {
    return `unrecognised type "${typeStr}"`
  }

  // Mirror the Generic CSV export limit. The internal options enum is also
  // used by broker parsers, which supply terms that this format cannot read.
  const optionField = optionFields.find(field => row[field]?.trim())
  if (type.startsWith('OPTIONS_') || optionField) {
    return `Generic CSV cannot represent options (${optionField ?? type}). Use the original broker export.`
  }
  const short = row['is_short_sell']?.trim()
  if (short && !/^(?:false|no|0)$/i.test(short)) {
    return `Unsupported is_short_sell "${short}". Leave blank for ordinary trades. Use the original broker export for short sells.`
  }

  // Amounts can't be converted to GBP without knowing their currency. A
  // split row has none, so it may leave it blank (GBP needs no exchange rate).
  const currency = currencyText || (type === TransactionType.STOCK_SPLIT ? 'GBP' : '')
  if (!currency) {
    return 'missing currency (e.g. GBP or USD)'
  }

  const assetClassText = row['asset_class']?.trim().toLowerCase() || ''
  const asset_class = ASSET_CLASSES[assetClassText]
  if (assetClassText && asset_class === undefined) {
    return `unrecognised asset_class "${row['asset_class']?.trim()}" (use share or crypto)`
  }

  const name = row['name']?.trim() || null
  // A Coinbase Pro quote leg in its own units (e.g. ETH in ETH) costs one
  // unit per unit. This exception applies only when the amount confirms it.
  const quoteLeg = (type === 'BUY' || type === 'SELL') && !row['price']?.trim() && asset_class === 'crypto' && symbol === currency &&
    !isFiatCurrency(currency) && parseTradeNumber(row['total']) === parseTradeNumber(row['quantity'])
  const amounts = parseRowAmounts(type, symbol, {
    quantity: row['quantity'], price: quoteLeg ? '1' : row['price'], total: row['total'], fee: row['fee'],
  }, 'all')
  if (amounts.kind === 'invalid') return amounts.reason
  const { quantity, price, total } = amounts
  let { fee } = amounts

  const grossDividend = parseTradeNumber(row['gross_dividend'])
  const withholdingTax = parseTradeNumber(row['withholding_tax'])
  if (row['gross_dividend']?.trim() && grossDividend === undefined) return 'invalid gross_dividend'
  if (row['withholding_tax']?.trim() && withholdingTax === undefined) return 'invalid withholding_tax'

  // The income summaries use these explicit values in preference to total.
  if (total === null) {
    if (type === 'DIVIDEND' && grossDividend === undefined) return 'DIVIDEND requires total or gross_dividend'
    if ((type === 'TAX_ON_DIVIDEND' || type === 'TAX_ON_INTEREST') && withholdingTax === undefined) {
      return `${type} requires total or withholding_tax`
    }
    if (type === 'INTEREST' || type === 'FEE' || type === 'TAX') return `${type} requires total`
  }

  if (type === TransactionType.DIVIDEND && withholdingTax && grossDividend === undefined) {
    return 'DIVIDEND requires gross_dividend when withholding_tax is non-zero'
  }

  let feeCurrency = row['fee_currency']?.trim().toUpperCase() || null
  // Pence, as Trading 212 reports some UK fees: normalised to GBP
  if (feeCurrency === 'GBX') {
    feeCurrency = 'GBP'
    if (fee !== null) fee /= 100
  }
  const notes = row['notes']?.trim() || null
  const ratio = row['split_ratio']?.trim() || null

  const reference = row['execution_ref']?.trim()
  if (reference && !validExecutionReference(reference)) return 'invalid execution_ref (keep the original broker prefix and ID)'

  const isin = row['isin']?.trim().toUpperCase() || null
  if (isin && !/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(isin)) {
    return `isin "${row['isin']?.trim()}" is not a 12-character ISIN`
  }

  return {
    id: `${fileId}-${rowIndex}`,
    source: BrokerType.GENERIC,
    ...(reference && { broker_transaction_id: reference }),
    symbol,
    name,
    date: dateStr,
    type,
    quantity,
    price,
    currency,
    total,
    fee,
    ...(feeCurrency && feeCurrency !== currency && { fee_currency: feeCurrency }),
    notes,
    ratio,
    ...(grossDividend !== undefined && { grossDividend }),
    ...(withholdingTax !== undefined && { withholdingTax }),
    ...(isin && { isin }),
    ...(asset_class && { asset_class }),
  }
}

/** Accepted asset_class values (lower case) */
const ASSET_CLASSES: Record<string, 'share' | 'crypto'> = {
  share: 'share',
  shares: 'share',
  fund: 'share',
  etf: 'share',
  crypto: 'crypto',
  cryptoasset: 'crypto',
  cryptocurrency: 'crypto',
}

/**
 * Validate transaction type string
 */
function parseGenericType(typeStr: string): TransactionTypeValue | null {
  const typeUpper = typeStr?.trim().toUpperCase()

  // Check if it's a valid TransactionType
  if (typeUpper && typeUpper in TransactionType) {
    return typeUpper as TransactionTypeValue
  }

  return null
}

/**
 * True for a real calendar date written as YYYY-MM-DD.
 *
 * Other formats are rejected rather than guessed: 03/04/2024 is 3 April in
 * the UK and 4 March in the US, and a wrong guess silently moves trades
 * between tax years and matching windows.
 */
function isValidISODate(date: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (!match) return false
  const [, y, m, d] = match.map(Number)
  const parsed = new Date(Date.UTC(y, m - 1, d))
  return parsed.getUTCFullYear() === y && parsed.getUTCMonth() === m - 1 && parsed.getUTCDate() === d
}
