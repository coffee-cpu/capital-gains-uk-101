import type { GenericTransaction, TransactionWithHolding } from '../types/transaction'
import { BrokerType } from '../types/broker'
import { FIAT_CURRENCIES } from './currencies'

/** Brokers whose exports are cryptoassets. Transactions carry no asset class. */
const CRYPTO_SOURCES = new Set<string>([BrokerType.COINBASE, BrokerType.COINBASE_PRO])

// A quote can be fiat even when our FX providers don't support it. Include
// offshore yuan and pence, which brokers quote outside the ISO currency list.
const FIAT_QUOTES = new Set([...FIAT_CURRENCIES, ...(Intl.supportedValuesOf?.('currency') ?? []), 'CNH', 'GBX'])

/** True for transactions from a crypto exchange's own export */
export function isCryptoSource(source: string): boolean {
  return CRYPTO_SOURCES.has(source)
}

/**
 * Whether a transaction is a cryptoasset, as far as the imported data can tell:
 * - the row says so (Generic CSV asset_class "crypto"), or
 * - it comes from a crypto exchange's export, or
 * - a Generic CSV row is priced in a cryptocurrency,
 * unless the row explicitly says it is a share. Symbols aren't used: tickers
 * such as ETH are also listed shares.
 */
export function isCryptoasset(tx: Pick<GenericTransaction, 'source' | 'currency' | 'asset_class'>): boolean {
  if (tx.asset_class === 'crypto') return true
  if (tx.asset_class === 'share') return false
  return isCryptoSource(tx.source) ||
    (tx.source === BrokerType.GENERIC && !FIAT_QUOTES.has(tx.currency.toUpperCase()))
}

/** Check the original tickers before ISIN matching can rename a security. */
export function ambiguousAssetRows(transactions: GenericTransaction[]): GenericTransaction[] {
  const tokens = new Set<string>()
  const securities = new Set<string>()
  const unlabelled: GenericTransaction[] = []
  for (const tx of transactions) {
    if (tx.ignored || !tx.symbol || !['BUY', 'SELL', 'STOCK_SPLIT'].includes(tx.type)) continue
    const symbols = isCryptoasset(tx) ? tokens : securities
    symbols.add(tx.symbol)
    if (tx.source === BrokerType.GENERIC && !tx.asset_class) unlabelled.push(tx)
  }
  return unlabelled.filter(tx => tokens.has(tx.symbol) && securities.has(tx.symbol))
}

/** The name of the holding a row belongs to: its own symbol, unless a corporate action changed it since */
export function holdingSymbol(tx: TransactionWithHolding): string {
  return tx.holding_symbol ?? tx.symbol
}

/** What a row's holding is called now, when a corporate action has changed it since, for display next to the symbol */
export function nowCalled(tx: TransactionWithHolding): string | null {
  return holdingSymbol(tx) === tx.symbol ? null : holdingSymbol(tx)
}

/** An OCC option symbol (Interactive Brokers): the ticker padded to six characters, so with no space after one that long */
export const OCC_SYMBOL = /^([A-Z]+\d?)\s*(\d{6}[CP]\d{8})$/

/**
 * Compare the contract after any ticker change or split. The original strike
 * on the row can predate a split. Preserve the broker's notation and digits,
 * ignoring OCC padding and insignificant zeroes in a Schwab strike.
 */
export function optionSymbolKey(symbol: string): string {
  const occ = OCC_SYMBOL.exec(symbol)
  if (occ) return occ[1] + occ[2]
  const schwab = /^([A-Z]+\d?)\s+(\d{2}\/\d{2}\/\d{4})\s+(\d+(?:\.\d+)?)\s+([CP])$/.exec(symbol)
  if (!schwab) return symbol
  const [, ticker, expiry, strike, side] = schwab
  const [whole, fraction] = strike.split('.')
  const decimals = fraction?.replace(/0+$/, '')
  const price = whole.replace(/^0+(?=\d)/, '') + (decimals ? '.' + decimals : '')
  return [ticker, expiry, price, side].join(' ')
}

/**
 * Internal identity after ticker resolution. Keep ordinary stock keys
 * unchanged and reserve prefixes so even a literal "crypto:ETH" ticker
 * cannot collide with a token. Never write this key into a broker symbol.
 */
export function holdingKey(tx: TransactionWithHolding): string {
  const symbol = holdingSymbol(tx)
  // Only parsed options qualify. An option-like ticker alone can be a share.
  // IB quotes per contract. Schwab quotes per share with a multiplier.
  if (tx.option_type) return `option:${tx.contract_size ?? 1}:${optionSymbolKey(symbol)}`
  if (isCryptoasset(tx)) return `crypto:${symbol}`
  return /^(crypto|security|option):/.test(symbol) ? `security:${symbol}` : symbol
}
