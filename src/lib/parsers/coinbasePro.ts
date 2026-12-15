import type { GenericTransaction } from '../../types/transaction'
import { TransactionType } from '../../types/transaction'
import { BrokerType, type RawCSVRow } from '../../types/broker'
import { isFiatCurrency } from '../currencies'
import { parseISODate } from './parsingUtils'
import { parseTradeNumber } from './tradeAmounts'
import type { SkippedRow } from '../../types/brokerDefinition'

/**
 * Coinbase Pro CSV Parser
 *
 * Converts Coinbase Pro (formerly GDAX) transaction exports to GenericTransaction format
 *
 * Expected columns:
 * - portfolio: Portfolio name (e.g., "default")
 * - trade id: Unique trade identifier
 * - product: Trading pair (e.g., "XRP-GBP", "LINK-ETH", "BTC-GBP")
 * - side: BUY or SELL
 * - created at: ISO 8601 timestamp (e.g., "2020-10-14T10:42:20.072Z")
 * - size: Quantity of base asset
 * - size unit: Base asset symbol (e.g., "XRP", "LINK")
 * - price: Price per unit in quote currency
 * - fee: Fee amount in quote currency
 * - total: Net change in quote units, including the fee (negative for buys)
 * - price/fee/total unit: Quote currency (e.g., "GBP", "ETH")
 * - gbp_value (optional): User-provided spot price of the quote currency in GBP
 *   For crypto-to-crypto trades (e.g., LINK-ETH), this is the GBP price per unit of ETH.
 *   Total and fee are then calculated by multiplying with this price.
 */

// Validate the whole fill before emitting either side of a crypto swap.
function readFill(row: RawCSVRow) {
  const side = row['side']?.trim().toUpperCase()
  if (side !== 'BUY' && side !== 'SELL') return { reason: 'side must be BUY or SELL' }

  const [base, quote, extra] = (row['product'] ?? '').trim().toUpperCase().split('-')
  if (!base || !quote || extra !== undefined || /\s/.test(base + quote) || base === quote) {
    return { reason: 'invalid product pair' }
  }
  const date = parseISODate(row['created at'])
  if (!date) return { reason: `invalid date "${row['created at'] ?? ''}"` }

  const size = parseTradeNumber(row['size'])
  const price = parseTradeNumber(row['price'])
  const fee = parseTradeNumber(row['fee'])
  const total = parseTradeNumber(row['total'])
  if (size === undefined || size === 0) return { reason: 'size must be non-zero' }
  if (price === undefined || price < 0) return { reason: 'price must be non-negative' }
  if (row['fee']?.trim() && fee === undefined) return { reason: 'invalid fee' }
  if (row['total']?.trim() && total === undefined) return { reason: 'invalid total' }

  return {
    side, base, quote, date, price,
    size: Math.abs(size),
    fee: fee === undefined ? null : Math.abs(fee),
    total: total === undefined ? null : Math.abs(total),
  } as const
}

/**
 * Normalize Coinbase Pro transactions to GenericTransaction format
 *
 * For fiat pairs (e.g., XRP-GBP, BTC-GBP):
 * - Creates a single BUY or SELL transaction
 *
 * For crypto-to-crypto pairs (e.g., LINK-ETH):
 * - Sell one token and buy the other. If the fee comes from the tokens
 *   received, also record the disposal of those tokens for the fee.
 * - If user provides 'gbp_value' column, uses it for GBP totals
 * - If missing, warns user to add GBP value for proper CGT calculation
 */
export function normalizeCoinbaseProTransactions(
  rows: RawCSVRow[],
  fileId: string,
  skippedRows?: SkippedRow[]
): GenericTransaction[] {
  const transactions: GenericTransaction[] = []
  let transactionIndex = 1

  for (const [index, row] of rows.entries()) {
    if (row['side'] === 'side' && row['product'] === 'product') continue
    // Blank spreadsheet lines can contain only commas and whitespace.
    if (Object.values(row).every(value => !value?.trim())) continue
    const fill = readFill(row)
    if (fill.reason !== undefined) {
      skippedRows?.push({ row: index + 2, reason: fill.reason })
      continue
    }
    const { side, base, quote, date, size, price, total, fee } = fill
    const tradeId = row['trade id']?.trim()
    const common = {
      source: BrokerType.COINBASE_PRO,
      broker_transaction_id: tradeId ? `${base}-${quote}:${tradeId}` : undefined,
      date,
      name: null,
    }

    if (isFiatCurrency(quote)) {
      transactions.push({
        ...common,
        id: `${fileId}-${transactionIndex++}`,
        type: side,
        symbol: base,
        quantity: size,
        price,
        currency: quote,
        total,
        fee,
        notes: tradeId ? `Trade ID: ${tradeId}` : null,
      })
      continue
    }

    // For a swap, total is the number of quote units exchanged. A missing
    // GBP rate keeps both legs in the quote currency for the FX warning.
    if (!total) {
      skippedRows?.push({ row: index + 2, reason: 'a crypto swap requires a non-zero total' })
      continue
    }
    const rate = parseTradeNumber(row['gbp_value'])
    if (row['gbp_value']?.trim() && (rate === undefined || rate <= 0)) {
      skippedRows?.push({ row: index + 2, reason: 'gbp_value must be positive when supplied' })
      continue
    }
    const beforeFee = side === 'BUY' ? total - (fee ?? 0) : total + (fee ?? 0)
    if (price > 0) {
      const expected = size * price
      // Rounding to eight decimals changes the total by up to half a unit
      // in the last place. Cap that allowance at 0.1% for tiny swaps, and
      // reject differences of half the fee or more even within tolerance.
      const rounding = Math.min(5e-9, expected * 0.001)
      // Allow for floating-point error even at an exact decimal rounding tie.
      const tolerance = rounding + 4 * Number.EPSILON * expected
      const difference = Math.abs(beforeFee - expected)
      if (!Number.isFinite(expected) || difference > tolerance || (fee && difference >= fee / 2)) {
        skippedRows?.push({ row: index + 2, reason: 'swap total must match size × price including the fee (add on BUY, subtract on SELL)' })
        continue
      }
    }

    // The exported total already includes the fee. Reconstruct the amount
    // traded before the fee, then apportion its GBP cost equally between
    // disposal and acquisition (HMRC CRYPTO22150). Without a GBP rate we
    // retain the original unpriced entries and their FX warning.
    const feeUnits = rate === undefined ? 0 : fee ?? 0
    const traded = rate === undefined ? total : beforeFee
    const gross = rate === undefined ? total : traded * rate
    const basePrice = rate === undefined ? price : gross / size
    const feeValue = feeUnits * (rate ?? 0)
    const quoteUnits = side === 'BUY' ? total : traded
    const quoteValue = rate === undefined ? total : quoteUnits * rate
    if (gross <= 0 || !Number.isFinite(gross) || !Number.isFinite(basePrice) ||
        !Number.isFinite(quoteValue) || !Number.isFinite(feeValue) ||
        (rate !== undefined && basePrice === 0)) {
      skippedRows?.push({ row: index + 2, reason: 'crypto swap value out of range' })
      continue
    }

    const baseLeg = { symbol: base, quantity: size, price: basePrice, total: gross }
    const quoteLeg = { symbol: quote, quantity: quoteUnits, price: rate ?? (side === 'BUY' ? null : 1), total: quoteValue }
    const swap = { ...common, currency: rate === undefined ? quote : 'GBP' }
    const warning = rate === undefined
      ? ' [⚠️ Add gbp_value column with GBP spot price of quote currency for accurate CGT calculation]'
      : ''
    transactions.push({
      ...swap,
      ...(side === 'BUY' ? quoteLeg : baseLeg),
      id: `${fileId}-${transactionIndex++}`,
      type: TransactionType.SELL,
      fee: rate === undefined || fee === null ? fee : feeValue / 2,
      notes: `[Crypto-to-Crypto Disposal] Trade ID: ${tradeId}${warning}`,
    }, {
      ...swap,
      ...(side === 'BUY' ? baseLeg : quoteLeg),
      id: `${fileId}-${transactionIndex++}`,
      type: TransactionType.BUY,
      fee: feeValue / 2,
      notes: `[Crypto-to-Crypto Acquisition] Trade ID: ${tradeId}${warning}`,
    })

    // Paying in tokens is itself a disposal (HMRC CRYPTO22280). On a BUY
    // these units are already in the quote sale. On a SELL they come out
    // of the quote tokens just acquired, so the matcher needs a separate sale.
    if (side === 'SELL' && rate !== undefined && feeUnits > 0) {
      transactions.push({
        ...swap,
        id: `${fileId}-${transactionIndex++}`,
        type: TransactionType.SELL,
        symbol: quote,
        quantity: feeUnits,
        price: rate,
        total: feeValue,
        fee: 0,
        notes: `[Crypto-to-Crypto Fee] Trade ID: ${tradeId}`,
      })
    }
  }

  return transactions
}
