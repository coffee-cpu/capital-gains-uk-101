import { GenericTransaction, TransactionType, TransactionTypeValue } from '../../types/transaction'
import { RawCSVRow, BrokerType } from '../../types/broker'
import type { SkippedRow } from '../../types/brokerDefinition'
import { parseUSDate, parseISODate, parseNumber } from './parsingUtils'
import { parseTradeNumber } from './tradeAmounts'

/**
 * Normalize Schwab Equity Awards CSV rows to GenericTransaction format
 *
 * Each transaction row starts with a date or action. A vest can have
 * several detail rows, while cash movements can have none.
 * Rows are grouped by that rule rather than
 * read as fixed pairs, so a row without details can't shift every later pair
 * and silently drop vests.
 *
 * @param rows Raw CSV rows
 * @param fileId Unique identifier for this file
 */
export function normalizeSchwabEquityAwardsTransactions(
  rows: RawCSVRow[],
  fileId: string,
  skippedRows?: SkippedRow[]
): GenericTransaction[] {
  const transactions: GenericTransaction[] = []
  let index = 0
  while (index < rows.length) {
    const start = index
    const row = rows[index++]
    if (Object.values(row).every(value => !value?.trim())) continue
    if (!row['Date']?.trim() && !row['Action']?.trim()) {
      skippedRows?.push({ row: start + 2, reason: 'award details without a transaction' })
      continue
    }

    // An action with a missing date starts its own group. Otherwise its
    // shares could be silently added to the preceding vest.
    const details: RawCSVRow[] = []
    while (index < rows.length && !rows[index]['Date']?.trim() && !rows[index]['Action']?.trim()) {
      const detail = rows[index++]
      if (Object.values(detail).some(value => value?.trim())) details.push(detail)
    }
    const result = normalizeSchwabEquityAwardsPair(row, details, fileId, transactions.length + 1)
    if (typeof result === 'string') skippedRows?.push({ row: start + 2, reason: result })
    else if (result) transactions.push(result)
  }
  return transactions
}

/**
 * Normalize a Schwab Equity Awards transaction row with its detail rows
 */
function normalizeSchwabEquityAwardsPair(
  transactionRow: RawCSVRow,
  detailRows: RawCSVRow[],
  fileId: string,
  rowIndex: number
): GenericTransaction | string | null {
  // Transaction row has: Date, Action, Symbol, Description, Quantity
  const date = parseISODate(parseUSDate(transactionRow['Date']))
  const action = transactionRow['Action']?.trim()
  const symbol = transactionRow['Symbol']?.trim()
  const description = transactionRow['Description']?.trim()
  const quantityStr = transactionRow['Quantity']?.trim()

  if (!date) return 'invalid Equity Awards date'
  if (!action) return 'missing Equity Awards action'
  if (!symbol) return action.toLowerCase().includes('lapse') ? 'missing vest symbol' : null

  const actionLower = action.toLowerCase()
  const isVest = actionLower.includes('lapse')
  const totalQuantity = parseTradeNumber(quantityStr)
  if (isVest && quantityStr && (totalQuantity === undefined || totalQuantity <= 0)) {
    return 'invalid Quantity on a vest'
  }

  // Check all awards before counting any shares from this vest.
  let price: number | null = null
  let quantity = 0
  let sharesSoldForTaxes = 0
  let taxes = 0
  const read = isVest ? parseTradeNumber : parseNumber
  for (const detail of detailRows) {
    const fmv = read(detail['FairMarketValuePrice'])
    const net = read(detail['NetSharesDeposited'])
    const sold = read(detail['SharesSoldWithheldForTaxes'])
    const withheld = read(detail['Taxes'])
    if (isVest) {
      if (net === undefined || net < 0) return 'invalid NetSharesDeposited on a vest'
      if (fmv === undefined || fmv < 0) return 'invalid FairMarketValuePrice on a vest'
      if (price !== null && fmv !== price) return 'conflicting FairMarketValuePrice values on one vest'
      // Tax fields describe the vest in the notes. A dash means no amount.
      const soldText = detail['SharesSoldWithheldForTaxes']?.trim()
      const taxesText = detail['Taxes']?.trim()
      if (soldText && soldText !== '-' && sold === undefined) return 'invalid SharesSoldWithheldForTaxes'
      if (taxesText && taxesText !== '-' && withheld === undefined) return 'invalid Taxes on a vest'
    }
    price ??= fmv ?? null
    quantity += net ?? 0
    sharesSoldForTaxes += sold ?? 0
    taxes += withheld ?? 0
  }
  if (isVest && detailRows.length && quantity === 0) return null

  // Total value is based on net shares received (quantity), not total vested
  const total = quantity && price ? quantity * price : null

  // Type mapping
  let type: TransactionTypeValue
  if (isVest && detailRows.length === 0) {
    // The award details (fair market value, net shares) are missing, e.g. a
    // truncated export. Flag the row rather than record a 0-share purchase.
    return {
      id: `${fileId}-${rowIndex}`,
      source: BrokerType.SCHWAB_EQUITY_AWARDS,
      symbol,
      name: description,
      date,
      type: TransactionType.UNKNOWN,
      quantity: totalQuantity || null,
      price: null,
      currency: 'USD',
      total: null,
      fee: null,
      notes: 'RSU vest is missing its award detail row (fair market value and net shares), so it could not be read',
    }
  } else if (isVest) {
    type = TransactionType.BUY // RSU vest = acquiring shares
  } else if (actionLower.includes('wire') || actionLower.includes('transfer')) {
    type = TransactionType.TRANSFER // cash or shares moved out; not a disposal
  } else {
    // Return UNKNOWN for unrecognized actions
    console.warn(`Unknown Schwab Equity Awards action: "${action}", marking as UNKNOWN`)
    type = TransactionType.UNKNOWN
  }

  // Notes about tax withholding
  const notes = sharesSoldForTaxes > 0
    ? `RSU vest: ${totalQuantity ?? quantity + sharesSoldForTaxes} shares vested, ${sharesSoldForTaxes} sold for taxes ($${taxes.toFixed(2)}), ${quantity} net shares deposited`
    : null

  return {
    id: `${fileId}-${rowIndex}`,
    source: BrokerType.SCHWAB_EQUITY_AWARDS,
    symbol,
    name: description,
    date,
    type,
    quantity,
    price,
    currency: 'USD',
    total,
    fee: null,
    notes,
  }
}

