import type { TransactionTypeValue } from '../../types/transaction'
import { isFiatCurrency } from '../currencies'
import { parseNumber } from './parsingUtils'

/** Require a complete decimal, including any thousands groups. Small quantities
 * can be in scientific notation when exported by transactionsToGenericCSV. */
export function parseTradeNumber(value: string | undefined): number | undefined {
  if (!value?.trim()) return undefined
  // Accounting negatives can wrap the currency marker as well as the amount.
  const unwrap = (text: string) => text.replace(/^\(([^()]+)\)$/, '-$1')
  const text = unwrap(value.trim())
    .replace(/^([+-]?)([A-Z]{3})\s*|\s*([A-Z]{3})$/, (match, sign, prefix, suffix) => {
      const code = prefix ?? suffix
      return isFiatCurrency(code) || code === 'GBX' ? sign ?? '' : match
    })
    .trim()
    .replace(/^([+-]?)[$£€]\s*/, '$1')
    .replace(/[$£€]$/, '').trim()
  const decimalText = unwrap(text)
  // Require groups of three with a consistent separator. Broker exports may
  // use ordinary spaces, non-breaking spaces or narrow non-breaking spaces.
  const decimal = /^[+-]?(?:(?:\d+|\d{1,3}([, \u00a0\u202f])\d{3}(?:\1\d{3})*)(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/
  const match = decimal.exec(decimalText)
  if (!match) return undefined
  const separator = match[1]
  const parsed = Number(separator ? decimalText.replaceAll(separator, '') : decimalText)
  if (parsed === 0 && /[1-9]/.test(decimalText.split(/[eE]/)[0])) return undefined
  return Number.isFinite(parsed) ? parsed : undefined
}

interface RawAmounts {
  quantity?: string
  price?: string
  total?: string
  fee?: string
}

type ParsedAmounts =
  | { kind: 'trade'; quantity: number; price: number; total: number | null; fee: number | null }
  | { kind: 'other'; quantity: number | null; price: number | null; total: number | null; fee: number | null }
  | { kind: 'invalid'; reason: string }

/** For formats with a unit price and positive quantities on both sides of a trade.
 * Other events (including signed option expiries) retain their broker conventions. */
export function parseRowAmounts(
  type: TransactionTypeValue,
  symbol: string,
  raw: RawAmounts,
  validate: 'trades' | 'all' = 'trades',
): ParsedAmounts {
  const isTrade = type === 'BUY' || type === 'SELL'
  const read = isTrade || validate === 'all' ? parseTradeNumber : parseNumber
  const quantity = read(raw.quantity) ?? null
  const price = read(raw.price) ?? null
  const total = read(raw.total) ?? null
  const fee = read(raw.fee) ?? null
  if (isTrade || validate === 'all') {
    if (raw.total?.trim() && total === null) return { kind: 'invalid', reason: `invalid ${type} total` }
    if (raw.fee?.trim() && fee === null) return { kind: 'invalid', reason: `invalid ${type} fee` }
  }
  if (!isTrade) {
    if (validate === 'all') {
      if (raw.quantity?.trim() && quantity === null) return { kind: 'invalid', reason: `invalid ${type} quantity` }
      if (raw.price?.trim() && price === null) return { kind: 'invalid', reason: `invalid ${type} price` }
    }
    return { kind: 'other', quantity, price, total, fee }
  }

  if (!symbol?.trim()) return { kind: 'invalid', reason: `${type} requires a symbol` }
  if (quantity === null || quantity <= 0) return { kind: 'invalid', reason: `${type} requires a positive quantity` }
  if (price === null || price < 0) return { kind: 'invalid', reason: `${type} requires a non-negative price` }
  return { kind: 'trade', quantity, price, total, fee }
}
