import { GenericTransaction, TransactionType } from '../../types/transaction'
import { RawCSVRow, BrokerType } from '../../types/broker'
import type { SkippedRow } from '../../types/brokerDefinition'
import { parseCurrency, parseISODate } from './parsingUtils'
import { parseRowAmounts, parseTradeNumber } from './tradeAmounts'

/**
 * Normalize EquatePlus CSV rows to GenericTransaction format
 * @param rows Raw CSV rows
 * @param fileId Unique identifier for this file (e.g. 'equateplus-abc123')
 */
export function normalizeEquatePlusTransactions(
    rows: RawCSVRow[],
    fileId: string,
    skippedRows?: SkippedRow[]
): GenericTransaction[] {
    const transactions: GenericTransaction[] = []
    let rowIndex = 1

    for (const [index, row] of rows.entries()) {
        const normalized = normalizeEquatePlusRow(row, fileId, rowIndex)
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
 * Normalize a single EquatePlus row
 */
function normalizeEquatePlusRow(row: RawCSVRow, fileId: string, rowIndex: number): GenericTransaction | string | null {
    const orderType = row['Order type']?.trim()
    const status = row['Status']?.trim()
    const productType = row['Product type']?.trim()

    // Ignore unsupported orders before validating any of their fields.
    if (status !== 'Executed') return null
    if (orderType !== 'Sell at market price' && orderType !== 'Withhold-to-cover' && orderType !== 'Dividend') {
        return null
    }

    const date = parseEquatePlusDate(row['Date']?.trim())
    if (!date) {
        return `invalid date "${row['Date'] ?? ''}"`
    }

    // Handle different transaction types based on "Order type"
    if (orderType === 'Sell at market price') {
        return parseSellTransaction(row, fileId, rowIndex, date)
    } else if (orderType === 'Withhold-to-cover') {
        return parseWithholdToCoverTransaction(row, fileId, rowIndex, date, productType)
    }
    return parseDividendTransaction(row, fileId, rowIndex, date)
}

/**
 * Parse "Sell at market price" transaction
 */
function parseSellTransaction(
    row: RawCSVRow,
    fileId: string,
    rowIndex: number,
    date: string
): GenericTransaction | string | null {
    const instrument = row['Instrument']?.trim() || ''
    const symbol = extractSymbol(instrument)
    const amounts = parseRowAmounts('SELL', symbol, {
        quantity: row['Quantity'],
        price: row['Execution price'],
        fee: row['Fees']?.trim() === '-' ? undefined : row['Fees'],
        total: row['Net proceeds']?.trim() === '-' ? undefined : row['Net proceeds'],
    })
    if (amounts.kind === 'invalid') return amounts.reason
    const { quantity, price: executionPrice, total: netProceeds } = amounts
    const fees = amounts.fee ?? 0
    if (fees < 0) return 'negative Fees on a sale'
    const orderRef = row['Order reference']?.trim()

    const notes = []
    if (orderRef) notes.push(`Order ref: ${orderRef}`)
    if (instrument) notes.push(`Instrument: ${instrument}`)
    if (fees > 0) notes.push(`Fees: £${fees.toFixed(2)}`)

    return {
        id: `${fileId}-${rowIndex}`,
        source: BrokerType.EQUATE_PLUS,
        symbol: symbol || '',
        name: instrument || null,
        date,
        type: TransactionType.SELL,
        quantity,
        price: executionPrice,
        currency: 'GBP',
        total: netProceeds !== null ? Math.abs(netProceeds) : null,
        fee: fees > 0 ? fees : null,
        ratio: null,
        notes: notes.length > 0 ? notes.join(', ') : null,
        incomplete: false,
        ignored: false,
    }
}

/**
 * Parse "Withhold-to-cover" transaction
 * This represents shares acquired (e.g., RSUs vesting) or shares withheld for taxes
 */
function parseWithholdToCoverTransaction(
    row: RawCSVRow,
    fileId: string,
    rowIndex: number,
    date: string,
    productType: string | undefined
): GenericTransaction | string | null {
    const instrument = row['Instrument']?.trim() || ''
    const symbol = extractSymbol(instrument)
    // A dash or no net shares means nothing was acquired.
    const units = row['Net units']?.trim()
    if (units === '-') return null
    const netUnits = parseTradeNumber(units)
    if (netUnits === undefined) return 'invalid Net units on a vest'
    if (netUnits <= 0) return null

    if (!symbol) return 'missing Instrument on a vest'
    const executionPrice = parseTradeNumber(row['Execution price'])
    if (executionPrice === undefined || executionPrice < 0) return 'invalid Execution price on a vest'
    const orderRef = row['Order reference']?.trim()

    const notes = []
    if (orderRef) notes.push(`Order ref: ${orderRef}`)
    if (instrument) notes.push(`Instrument: ${instrument}`)
    if (productType) notes.push(`Product type: ${productType}`)
    notes.push('RSU/RSP vest (withhold-to-cover)')

    // For RSU vesting, the acquisition price is the FMV at vest (execution price)
    // The quantity is the net shares received after withholding
    return {
        id: `${fileId}-${rowIndex}`,
        source: BrokerType.EQUATE_PLUS,
        symbol: symbol || '',
        name: instrument || null,
        date,
        type: TransactionType.BUY,
        quantity: netUnits,
        price: executionPrice,
        currency: 'GBP',
        total: executionPrice && netUnits ? executionPrice * netUnits : null,
        fee: null,
        ratio: null,
        notes: notes.length > 0 ? notes.join(', ') : null,
        incomplete: false,
        ignored: false,
    }
}

/**
 * Parse "Dividend" transaction
 */
function parseDividendTransaction(
    row: RawCSVRow,
    fileId: string,
    rowIndex: number,
    date: string
): GenericTransaction | null {
    const instrument = row['Instrument']?.trim() || ''
    const symbol = extractSymbol(instrument)
    const quantity = parseCurrency(row['Quantity'])
    const netProceeds = parseCurrency(row['Net proceeds'])
    const orderRef = row['Order reference']?.trim()

    const notes = []
    if (orderRef) notes.push(`Order ref: ${orderRef}`)
    if (instrument) notes.push(`Instrument: ${instrument}`)

    return {
        id: `${fileId}-${rowIndex}`,
        source: BrokerType.EQUATE_PLUS,
        symbol: symbol || '',
        name: instrument || null,
        date,
        type: TransactionType.DIVIDEND,
        quantity, // Number of shares eligible for dividend
        price: null,
        currency: 'GBP',
        total: netProceeds,
        fee: null,
        ratio: null,
        notes: notes.length > 0 ? notes.join(', ') : null,
        incomplete: false,
        ignored: false,
    }
}

/**
 * Extract stock symbol from instrument name
 * E.g., "BP Ordinary Shares" -> "BP"
 */
function extractSymbol(instrument: string): string {
    if (!instrument) return ''

    // Common patterns:
    // "BP Ordinary Shares" -> "BP"
    // "XXX Award" -> "XXX"
    const parts = instrument.split(' ')

    // If it ends with "Ordinary Shares", "Shares", "Award", etc., take the first part
    if (parts.length > 1) {
        const lastWord = parts[parts.length - 1].toLowerCase()
        if (lastWord === 'shares' || lastWord === 'award' || lastWord === 'stock') {
            return parts[0]
        }
    }

    // Otherwise, return the first word
    return parts[0]
}

/**
 * Parse EquatePlus date format: "6 Nov 2025" or "14 Aug 2025"
 * Returns ISO date string (YYYY-MM-DD) or null
 */
function parseEquatePlusDate(dateStr: string): string | null {
    if (!dateStr) return null

    const monthMap: Record<string, string> = {
        'Jan': '01', 'Feb': '02', 'Mar': '03', 'Apr': '04',
        'May': '05', 'Jun': '06', 'Jul': '07', 'Aug': '08',
        'Sep': '09', 'Oct': '10', 'Nov': '11', 'Dec': '12'
    }

    // Match format: "6 Nov 2025" or "14 Aug 2025"
    const match = dateStr.match(/^(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})$/)
    if (!match) return null

    const [, day, month, year] = match
    const monthNum = monthMap[month]
    if (!monthNum) return null

    const dayPadded = day.padStart(2, '0')
    return parseISODate(`${year}-${monthNum}-${dayPadded}`)
}


