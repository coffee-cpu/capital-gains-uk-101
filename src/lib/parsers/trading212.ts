import type { GenericTransaction } from '../../types/transaction'
import { TransactionType, TransactionTypeValue } from '../../types/transaction'
import { BrokerType, type RawCSVRow } from '../../types/broker'
import { parseRowAmounts, parseTradeNumber } from './tradeAmounts'
import { parseISODate, parseNumber } from './parsingUtils'
import type { SkippedRow } from '../../types/brokerDefinition'

/**
 * Trading 212 CSV Parser
 *
 * Converts Trading 212 transaction exports to GenericTransaction format.
 *
 * Two export formats are supported. Columns are only included in an export
 * when relevant to the transactions in the selected date range.
 *
 * Expected columns (legacy format / newer format where renamed):
 * - Action: Transaction type (Market buy, Limit sell, Dividend, Deposit, etc.)
 * - Time / Time (UTC): Timestamp (YYYY-MM-DD HH:MM:SS, newer exports add a UTC offset)
 * - ISIN: Security identifier
 * - Ticker: Stock symbol
 * - Name: Company name
 * - No. of shares: Quantity
 * - Price / share: Unit price
 * - Currency (Price / share): Price currency. UK-listed securities are
 *   quoted in GBX (pence) and normalised to GBP by this parser.
 * - Exchange rate: FX rate to account currency
 * - Result: Profit/loss (for sales)
 * - Currency (Result): Result currency
 * - Total: Total value
 * - Currency (Total): Total currency
 * - Withholding tax: Tax withheld
 * - Currency (Withholding tax): Tax currency
 * - Transaction fee: Trading fee (legacy)
 * - Currency (Transaction fee): Fee currency (legacy)
 * - Stamp duty reserve tax: UK SDRT on purchases (newer format)
 * - Currency (Stamp duty reserve tax): SDRT currency (newer format)
 * - Currency conversion fee: FX fee
 * - Currency (Currency conversion fee): FX fee currency
 *   Fees are in the account currency, which can differ from the price
 *   currency: `fee_currency` records it when it does (see `rowFees`)
 * - Notes: Additional info
 * - ID: Unique transaction ID
 */

const HEADER_LOOKUPS = {
  time: ['Time', 'Time (UTC)'],
  quantity: ['No. of shares'],
  price: ['Price / share'],
  priceCurrency: ['Currency (Price / share)'],
  withholdingTax: ['Withholding tax'],
  withholdingTaxCurrency: ['Currency (Withholding tax)'],
} as const

function getRowValue(row: RawCSVRow, headers: readonly string[]): string | undefined {
  for (const header of headers) {
    const value = row[header]
    if (value !== undefined && value !== null && value !== '') {
      return value
    }
  }

  return undefined
}

/**
 * Fee columns, each with its own `Currency (...)` column. Each is an
 * allowable cost (TCGA92/S38) and an export only includes the ones relevant
 * to its date range, so every populated one is summed.
 */
const FEE_COLUMNS = ['Transaction fee', 'Stamp duty reserve tax', 'Currency conversion fee'] as const

/**
 * The row's fees and the currency they are in.
 *
 * Trading 212 charges fees in the account currency (usually GBP), which can
 * differ from the price currency of the trade (e.g. a GBP conversion fee on
 * a USD buy), so the fee's currency is kept rather than assumed. A fee
 * column without its own currency is taken to be in the `Total` currency
 * (the account currency), then `fallbackCurrency`.
 *
 * Fees in more than one currency at once haven't been seen in an export.
 * They can't be added up without converting one, so the currencies are
 * reported to the caller, which skips the row.
 */
function rowFees(row: RawCSVRow, fallbackCurrency: string, isTrade: boolean): { fee: number; currency: string } | string | null {
  const totalCurrency = row['Currency (Total)']?.trim().toUpperCase()
  const byCurrency = new Map<string, number>()
  for (const column of FEE_COLUMNS) {
    let amount = isTrade ? parseTradeNumber(row[column]) : parseNumber(row[column])
    if (isTrade && row[column]?.trim() && amount === undefined) return `invalid ${column}`
    if (!amount) continue
    let currency = row[`Currency (${column})`]?.trim().toUpperCase() || totalCurrency || fallbackCurrency
    if (currency === 'GBX') {
      amount /= 100
      currency = 'GBP'
    }
    byCurrency.set(currency, (byCurrency.get(currency) ?? 0) + amount)
  }
  if (byCurrency.size > 1) {
    return `fees in more than one currency (${[...byCurrency.keys()].join(' and ')}) aren't supported; ` +
      'add this trade to a Generic CSV with the fee converted to one currency'
  }
  const [entry] = byCurrency
  return entry ? { fee: entry[1], currency: entry[0] } : null
}

/**
 * Exact match mappings for Trading 212 actions
 */
const EXACT_ACTION_MAP: Record<string, TransactionTypeValue> = {
  'deposit': TransactionType.TRANSFER,
  'withdrawal': TransactionType.TRANSFER,
  'stock split': TransactionType.STOCK_SPLIT,
  'result adjustment': TransactionType.FEE,
}

/**
 * Keyword-based mappings for Trading 212 actions (checked in order)
 */
const KEYWORD_ACTION_MAP: Array<{ keyword: string; type: TransactionTypeValue }> = [
  { keyword: 'buy', type: TransactionType.BUY },
  { keyword: 'sell', type: TransactionType.SELL },
  { keyword: 'dividend', type: TransactionType.DIVIDEND },
  { keyword: 'interest', type: TransactionType.INTEREST },
  { keyword: 'tax', type: TransactionType.TAX },
  { keyword: 'withholding', type: TransactionType.TAX },
]

/**
 * Map Trading 212 action to transaction type
 */
function mapActionToType(action: string): TransactionTypeValue {
  const actionLower = action.toLowerCase()

  // Check exact matches first
  if (actionLower in EXACT_ACTION_MAP) {
    return EXACT_ACTION_MAP[actionLower]
  }

  // Check keyword matches
  for (const { keyword, type } of KEYWORD_ACTION_MAP) {
    if (actionLower.includes(keyword)) {
      return type
    }
  }

  console.warn(`Unknown Trading 212 action: "${action}", marking as UNKNOWN`)
  return TransactionType.UNKNOWN
}

/** Income totals are net. Convert withholding to the same units before
 * calculating the gross amount. An exchange rate only covers the pair
 * represented by the instrument and account currencies. */
function incomeWithholding(
  row: RawCSVRow,
  currency: string,
  priceCurrency: string | undefined,
  amounts: Pick<GenericTransaction, 'quantity' | 'price' | 'total'>
): { amount: number | null; note?: string } | string {
  const raw = getRowValue(row, HEADER_LOOKUPS.withholdingTax)?.trim()
  if (!raw) return { amount: null }
  const tax = parseTradeNumber(raw)
  if (tax === undefined) return 'invalid Withholding tax'
  if (tax === 0) return { amount: 0 }

  const taxCurrency = getRowValue(row, HEADER_LOOKUPS.withholdingTaxCurrency)?.trim().toUpperCase() ||
    row['Currency (Total)']?.trim().toUpperCase() || currency
  const unit = taxCurrency === 'GBX' ? 'GBP' : taxCurrency
  let amount = taxCurrency === 'GBX' ? tax / 100 : tax
  if (unit !== currency) {
    const rate = parseTradeNumber(row['Exchange rate'])
    if (rate === undefined || rate <= 0) {
      return `a positive Exchange rate is required to convert Withholding tax from ${taxCurrency} to ${currency}`
    }
    // The rate alone does not say which way to convert. Check that the
    // instrument's net distribution converts to the stated Total to a penny.
    const { quantity, price, total } = amounts
    if (priceCurrency !== taxCurrency || quantity === null || price === null || total === null) {
      return 'cannot check the Exchange rate without quantity and price in the withholding currency'
    }
    const net = quantity * price - tax
    const factors = rate === 1 ? [1] : [rate, 1 / rate]
    const matches = factors.filter(factor => Math.abs(net * factor - total) <= 0.01 + 1e-9)
    if (matches.length !== 1) {
      return 'cannot verify the Exchange rate direction against Total and Withholding tax'
    }
    amount = tax * matches[0]
    if (row['Currency (Total)']?.trim().toUpperCase() === 'GBX') amount /= 100
  }
  if (!Number.isFinite(amount) || amount === 0) return 'invalid converted Withholding tax'
  return { amount, note: `Tax withheld: ${tax} ${taxCurrency}` }
}

/**
 * Normalize Trading 212 transactions to GenericTransaction format
 */
export function normalizeTrading212Transactions(
  rows: RawCSVRow[],
  fileId: string,
  skippedRows?: SkippedRow[]
): GenericTransaction[] {
  return rows
    .map((row, index) => {
      const action = row['Action']
      const time = getRowValue(row, HEADER_LOOKUPS.time)
      const ticker = row['Ticker']
      const name = row['Name']

      // Spreadsheet rows are 1-based and include the header.
      const skip = (reason: string) => {
        skippedRows?.push({ row: index + 2, reason })
        return null
      }
      if (!action?.trim() && !time && !Object.values(row).some(value => value?.trim())) return null
      if (!action?.trim()) return skip('missing Action')
      if (!time) return skip('missing Time')

      // Times look like "2025-09-09 07:03:13"
      const date = parseISODate(time)
      if (!date) return skip(`invalid date "${time}"`)

      const type = mapActionToType(action.trim())
      const income = type === 'DIVIDEND' || type === 'INTEREST'

      const amounts = parseRowAmounts(type, ticker, {
        quantity: getRowValue(row, HEADER_LOOKUPS.quantity),
        price: getRowValue(row, HEADER_LOOKUPS.price),
        total: row['Total'],
      }, income ? 'all' : 'trades')
      if (amounts.kind === 'invalid') return skip(amounts.reason)
      if (income && amounts.total === null) return skip(`${type} requires Total`)
      const priceCurrency = getRowValue(row, HEADER_LOOKUPS.priceCurrency)?.trim().toUpperCase()
      const totalCurrency = row['Currency (Total)']?.trim().toUpperCase()
      const isPenceQuoted = priceCurrency === 'GBX'
      const divisor = isPenceQuoted ? 100 : 1
      const normalizedPrice = amounts.price === null ? null : amounts.price / divisor
      const isTrade = amounts.kind === 'trade'
      const cashCurrency = totalCurrency || priceCurrency || 'GBP'
      const total = isTrade ? (amounts.price / divisor) * amounts.quantity
        : income && cashCurrency === 'GBX' && amounts.total !== null ? amounts.total / 100 : amounts.total

      // GenericTransaction has a single `currency` field applied to price,
      // total, fee etc. alike during FX enrichment, so it must match
      // whichever figure is actually used as `total` above:
      // - Trades: `total` is computed from price × quantity, so it's in the
      //   price currency (GBX quotes normalise to GBP).
      // - Non-trades: `total` is the CSV `Total` column, which can be in a
      //   different currency than `Price / share` (e.g. a USD-quoted
      //   dividend credited as a GBP total) - so it must use `Currency (Total)`.
      const currency = isTrade
        ? (isPenceQuoted ? 'GBP' : priceCurrency || totalCurrency || 'GBP')
        : (income && cashCurrency === 'GBX' ? 'GBP' : cashCurrency)

      const fees = rowFees(row, currency, isTrade)
      if (typeof fees === 'string') return skip(fees)

      const transaction: GenericTransaction = {
        id: `${fileId}-${index + 1}`,
        source: BrokerType.TRADING212,
        broker_transaction_id: row['ID']?.trim() || undefined,
        date,
        type,
        symbol: ticker || '',
        isin: row['ISIN']?.trim().toUpperCase() || null,
        name: name || null,
        quantity: amounts.quantity,
        price: normalizedPrice,
        currency,
        total,
        fee: fees?.fee ?? null,
        ...(fees && fees.currency !== currency && { fee_currency: fees.currency }),
        notes: row['Notes'] || null,
      }

      if (income && total !== null) {
        const tax = incomeWithholding(row, currency, priceCurrency, amounts)
        if (typeof tax === 'string') return skip(tax)
        transaction.withholdingTax = tax.amount
        const gross = total + (tax.amount ?? 0)
        if (!Number.isFinite(gross)) return skip('invalid gross income')
        if (type === 'DIVIDEND') transaction.grossDividend = gross
        if (tax.note) {
          const note = `Gross: ${gross.toFixed(2)} ${currency}, ${tax.note}`
          transaction.notes = transaction.notes ? `${transaction.notes}; ${note}` : note
        }
      } else {
        const withholdingTax = parseNumber(getRowValue(row, HEADER_LOOKUPS.withholdingTax))
        if (!withholdingTax || withholdingTax <= 0) return transaction
        // For non-dividend transactions with withholding tax, just add to notes
        const taxCurrency = getRowValue(row, HEADER_LOOKUPS.withholdingTaxCurrency) || currency
        const taxNote = `Withholding tax: ${withholdingTax} ${taxCurrency}`
        transaction.notes = transaction.notes
          ? `${transaction.notes}; ${taxNote}`
          : taxNote
      }

      return transaction
    })
    .filter((t): t is GenericTransaction => t !== null)
}
