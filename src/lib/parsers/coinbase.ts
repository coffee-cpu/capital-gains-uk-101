import type { GenericTransaction } from '../../types/transaction'
import { TransactionType, TransactionTypeValue } from '../../types/transaction'
import { BrokerType, type RawCSVRow } from '../../types/broker'
import { parseCurrency, parseISODate } from './parsingUtils'
import type { SkippedRow } from '../../types/brokerDefinition'
import { parseTradeNumber } from './tradeAmounts'
import { CSVPreprocessor } from './fileUtils'

/**
 * Raw-file preprocessor for Coinbase exports (strips metadata rows above the header).
 * Registered in `csvParser.ts`.
 */
export const coinbaseCSVPreprocessor: CSVPreprocessor = {
  matches: isCoinbaseCSV,
  apply: stripCoinbaseMetadataRows,
}

/**
 * Check if file content is a Coinbase CSV by inspecting the first few lines
 * Coinbase CSVs have a distinctive structure:
 * - Optional blank line(s) at the start
 * - "Transactions" row (may have trailing commas)
 * - "User,<name>,<uuid>,..." row
 */
export function isCoinbaseCSV(content: string): boolean {
  const text = content.slice(0, 500)
  if (!text) return false

  const lines = text.split(/\r?\n/).filter(line => line.trim())
  return lines.length >= 2 && lines[0].startsWith('Transactions') && lines[1].startsWith('User')
}

/**
 * Strip the metadata rows from Coinbase CSV content and return the remaining CSV text
 * Coinbase CSVs have:
 * - Optional blank line(s) at the start
 * - "Transactions" row
 * - "User,<name>,<uuid>,..." row
 * - Actual headers row
 * - Data rows
 *
 * We need to remove everything before the actual headers row (which starts with "ID")
 */
export function stripCoinbaseMetadataRows(text: string): string {
  if (!text) {
    throw new Error('Failed to read file')
  }

  // Split by lines and find where the actual headers start
  const lines = text.split(/\r?\n/)

  // Find the index of the header row (starts with "ID")
  let headerRowIndex = -1
  for (let i = 0; i < Math.min(10, lines.length); i++) {
    const trimmedLine = lines[i].trim()
    if (trimmedLine.startsWith('ID,') || trimmedLine.startsWith('ID\t')) {
      headerRowIndex = i
      break
    }
  }

  if (headerRowIndex === -1) {
    throw new Error('Could not find Coinbase CSV headers')
  }

  // Rejoin from the header row onwards
  return lines.slice(headerRowIndex).join('\n')
}


/**
 * Coinbase CSV Parser
 *
 * Converts Coinbase transaction exports to GenericTransaction format
 *
 * Note: The first 2 metadata rows are skipped by parseCoinbaseCSV() in csvParser.ts
 * before this function is called. So the rows we receive already have proper headers.
 *
 * Expected columns:
 * - ID: Unique transaction ID
 * - Timestamp: Transaction timestamp (YYYY-MM-DD HH:MM:SS UTC)
 * - Transaction Type: Type of transaction (Buy, Sell, Send, Receive, Staking Income, etc.)
 * - Asset: Crypto symbol (BTC, ETH, XTZ, etc.)
 * - Quantity Transacted: Amount of crypto
 * - Price Currency: Currency code (GBP, USD, EUR)
 * - Price at Transaction: Price per unit with currency symbol
 * - Subtotal: Subtotal before fees
 * - Total (inclusive of fees and/or spread): Total including fees
 * - Fees and/or Spread: Fee amount
 * - Notes: Additional info
 */

/**
 * Map Coinbase transaction type to GenericTransaction type
 * Note: 'convert' and 'reward income' transactions are handled specially in normalizeCoinbaseTransactions
 * to generate multiple transactions.
 */
function mapTransactionType(transactionType: string): TransactionTypeValue | null {
  const typeLower = transactionType.toLowerCase()

  // Buy transactions (including Advanced Trade Buy)
  if (typeLower === 'buy' || typeLower === 'advanced trade buy') return TransactionType.BUY

  // Sell transactions (including Advanced Trade Sell)
  if (typeLower === 'sell' || typeLower === 'advanced trade sell') return TransactionType.SELL

  // Reward Income and Staking Income - return null to signal special handling
  // Both generate two transactions: INTEREST (taxable income) + BUY (cost basis for CGT)
  if (typeLower === 'reward income' || typeLower === 'staking income') return null

  // Transfers - Send, Receive, Deposit, Withdrawal, Pro Deposit, Pro Withdrawal
  if (
    typeLower === 'send' ||
    typeLower === 'receive' ||
    typeLower === 'deposit' ||
    typeLower === 'withdrawal' ||
    typeLower === 'pro deposit' ||
    typeLower === 'pro withdrawal'
  )
    return TransactionType.TRANSFER

  // Convert transactions (crypto to crypto) - return null to signal special handling
  if (typeLower === 'convert') return null

  // Retail staking/unstaking transfers - internal movements, treat as TRANSFER
  if (
    typeLower === 'retail staking transfer' ||
    typeLower === 'retail unstaking transfer' ||
    typeLower === 'retail eth2 deprecation'
  )
    return TransactionType.TRANSFER

  // Unknown types
  console.warn(`Unknown Coinbase transaction type: "${transactionType}", marking as UNKNOWN`)
  return TransactionType.UNKNOWN
}

/**
 * Parse Convert transaction Notes field to extract acquired asset details
 * Expected format: "Converted X.XX ASSET1 to Y.YY ASSET2"
 * Returns { acquiredAsset, acquiredQuantity } or null if parsing fails
 */
function parseConvertNotes(
  notes: string | undefined
): { acquiredAsset: string; acquiredQuantity: number } | null {
  if (!notes) return null

  // Match pattern: "Converted X.XX ASSET1 to Y.YY ASSET2"
  const match = notes.trim().match(/^Converted\s+\S+\s+\S+\s+to\s+([\d.,eE+-]+)\s+(\w+(?:[.-]\w+)*)(?:\s+on Coinbase)?\.?$/i)
  if (!match) return null

  const acquiredQuantity = parseTradeNumber(match[1])
  const acquiredAsset = match[2]

  if (acquiredQuantity === undefined || acquiredQuantity <= 0 || !acquiredAsset) return null

  return { acquiredAsset, acquiredQuantity }
}

// Buy, Sell, Convert and both income types all create a trade. Validate
// before creating any entries, including the income paired with a reward.
function readAmounts(row: RawCSVRow, createsTrade: boolean) {
  const read = createsTrade ? parseTradeNumber : parseCurrency
  const quantity = read(row['Quantity Transacted']) ?? null
  const price = read(row['Price at Transaction']) ?? null
  const totalText = row['Total (inclusive of fees and/or spread)']
  const total = read(totalText) ?? null
  const subtotal = read(row['Subtotal']) ?? null
  const fee = read(row['Fees and/or Spread']) ?? null

  if (createsTrade) {
    if (!quantity) return { reason: 'Quantity Transacted must be non-zero' }
    if (price === null || price < 0) return { reason: 'Price at Transaction must be non-negative' }
    if (totalText?.trim() && total === null) return { reason: 'invalid Total' }
    if (row['Subtotal']?.trim() && subtotal === null) return { reason: 'invalid Subtotal' }
    if (row['Fees and/or Spread']?.trim() && fee === null) return { reason: 'invalid Fees and/or Spread' }
  }

  // Coinbase uses signed amounts. The transaction type gives the direction.
  const value = total ?? subtotal ?? (price !== null && quantity !== null ? price * quantity : null)
  if (createsTrade && !Number.isFinite(value)) return { reason: 'Total out of range' }
  return {
    quantity: quantity === null ? null : Math.abs(quantity),
    price: price === null ? null : Math.abs(price),
    total: value === null ? null : Math.abs(value),
    fee: fee === null ? null : Math.abs(fee),
  }
}

/**
 * Normalize Coinbase transactions to GenericTransaction format
 *
 * Note: Convert transactions (crypto-to-crypto) generate TWO transactions:
 * 1. SELL of the original asset (disposal - taxable event)
 * 2. BUY of the acquired asset (acquisition - establishes cost basis)
 *
 * Per HMRC CRYPTO22100, exchanging one cryptocurrency for another is a disposal.
 */
export function normalizeCoinbaseTransactions(
  rows: RawCSVRow[],
  fileId: string,
  skippedRows?: SkippedRow[]
): GenericTransaction[] {
  const transactions: GenericTransaction[] = []
  let transactionIndex = 1

  for (const row of rows) {
    const transactionType = row['Transaction Type']?.trim()
    const timestamp = row['Timestamp']?.trim()
    const asset = row['Asset']?.trim()

    if (!transactionType && !timestamp && !asset) continue // Metadata
    if (transactionType === 'Transaction Type') continue
    if (!transactionType || !asset) {
      skippedRows?.push({ reason: `missing ${!transactionType ? 'Transaction Type' : 'Asset'} at ${timestamp ?? 'unknown time'}` })
      continue
    }

    // Timestamps look like "2025-12-31 11:08:09 UTC". No row number: the
    // metadata lines above the header are removed before parsing.
    const date = parseISODate(timestamp)
    if (!date) {
      skippedRows?.push({ reason: `invalid date "${timestamp ?? ''}"` })
      continue
    }

    const type = mapTransactionType(transactionType)

    const amounts = readAmounts(row, type === null || type === 'BUY' || type === 'SELL')
    if (amounts.reason !== undefined) {
      skippedRows?.push({ reason: `${transactionType} ${asset} at ${timestamp}: ${amounts.reason}` })
      continue
    }
    const { quantity, price, total, fee } = amounts
    const currency = row['Price Currency'] || 'GBP'

    // Handle Reward Income and Staking Income specially - generates both INTEREST and BUY transactions
    // Per HMRC:
    // 1. INTEREST: The value received is taxable as miscellaneous income
    // 2. BUY: Establishes cost basis for CGT when the crypto is later sold
    const typeLower = transactionType.toLowerCase()
    if (type === null && (typeLower === 'reward income' || typeLower === 'staking income')) {
      const notes = row['Notes'] || ''
      const incomeType = typeLower === 'staking income' ? 'Staking Income' : 'Reward Income'

      // Create INTEREST transaction for income tax purposes
      const interestTransaction: GenericTransaction = {
        id: `${fileId}-${transactionIndex++}`,
        source: BrokerType.COINBASE,
        broker_transaction_id: row['ID']?.trim() || undefined,
        date,
        type: 'INTEREST',
        symbol: asset,
        name: null,
        quantity,
        price,
        currency,
        total,
        fee,
        notes: notes ? `[${incomeType} - Taxable] ${notes}` : `[${incomeType} - Taxable]`,
      }
      transactions.push(interestTransaction)

      // Create BUY transaction for CGT cost basis
      const buyTransaction: GenericTransaction = {
        id: `${fileId}-${transactionIndex++}`,
        source: BrokerType.COINBASE,
        broker_transaction_id: row['ID']?.trim() || undefined,
        date,
        type: TransactionType.BUY,
        symbol: asset,
        name: null,
        quantity,
        price,
        currency,
        total,
        fee: 0, // Fee already accounted for in INTEREST transaction
        notes: notes ? `[${incomeType} - Cost Basis] ${notes}` : `[${incomeType} - Cost Basis]`,
      }
      transactions.push(buyTransaction)

      continue
    }

    // Handle Convert transactions specially - they generate two transactions
    // Per HMRC CRYPTO22100: exchanging crypto for crypto is a disposal
    if (type === null && transactionType.toLowerCase() === 'convert') {
      const notes = row['Notes'] || ''
      const convertInfo = parseConvertNotes(notes)

      // Create SELL transaction for the disposed asset
      const sellTransaction: GenericTransaction = {
        id: `${fileId}-${transactionIndex++}`,
        source: BrokerType.COINBASE,
        broker_transaction_id: row['ID']?.trim() || undefined,
        date,
        type: TransactionType.SELL,
        symbol: asset,
        name: null,
        quantity,
        price,
        currency,
        total,
        fee,
        notes: notes ? `[Convert - Disposal] ${notes}` : '[Convert - Disposal]',
      }
      transactions.push(sellTransaction)

      // Preserve the documented sale even when the acquisition is unreadable.
      const acquiredPrice = convertInfo && total !== null ? total / convertInfo.acquiredQuantity : null
      if (convertInfo && acquiredPrice !== null && Number.isFinite(acquiredPrice)) {
        const buyTransaction: GenericTransaction = {
          id: `${fileId}-${transactionIndex++}`,
          source: BrokerType.COINBASE,
          broker_transaction_id: row['ID']?.trim() || undefined,
          date,
          type: TransactionType.BUY,
          symbol: convertInfo.acquiredAsset,
          name: null,
          quantity: convertInfo.acquiredQuantity,
          price: acquiredPrice,
          currency,
          total, // Same GBP value as the SELL
          fee: 0, // Fee already accounted for in the SELL transaction
          notes: notes ? `[Convert - Acquisition] ${notes}` : '[Convert - Acquisition]',
        }
        transactions.push(buyTransaction)
      } else {
        skippedRows?.push({
          partial: true,
          reason: `Convert ${asset} at ${timestamp}: sale kept, purchase omitted. Check the acquired quantity and asset in Notes`,
        })
      }

      continue
    }

    // For non-convert transactions, type should not be null
    if (type === null) {
      console.warn(`Unexpected null type for transaction type: "${transactionType}"`)
      continue
    }

    const transaction: GenericTransaction = {
      id: `${fileId}-${transactionIndex++}`,
      source: BrokerType.COINBASE,
      broker_transaction_id: row['ID']?.trim() || undefined,
      date,
      type,
      symbol: asset,
      name: null, // Coinbase doesn't provide full asset names in CSV
      quantity,
      price,
      currency,
      total,
      fee,
      notes: row['Notes'] || null,
    }

    transactions.push(transaction)
  }

  return transactions
}
