import type { GenericTransaction } from '../types/transaction'
import { BrokerType } from '../types/broker'
import { isFiatCurrency } from './currencies'

/** Brokers whose exports are cryptoassets. Transactions carry no asset class. */
const CRYPTO_SOURCES = new Set<string>([BrokerType.COINBASE, BrokerType.COINBASE_PRO])

/** True for transactions from a crypto exchange's own export */
export function isCryptoSource(source: string): boolean {
  return CRYPTO_SOURCES.has(source)
}

/**
 * Whether a transaction is a cryptoasset, as far as the imported data can tell:
 * - the row says so (Generic CSV asset_class "crypto"), or
 * - it comes from a crypto exchange's export, or
 * - it is priced in a cryptocurrency (a listed share can't be),
 * unless the row explicitly says it is a share. Symbols aren't used: tickers
 * such as ETH are also listed shares.
 */
export function isCryptoasset(tx: Pick<GenericTransaction, 'source' | 'currency' | 'asset_class'>): boolean {
  if (tx.asset_class === 'crypto') return true
  if (tx.asset_class === 'share') return false
  return isCryptoSource(tx.source) || !isFiatCurrency(tx.currency)
}

/**
 * Internal identity after ticker resolution. Keep ordinary stock keys
 * unchanged and reserve prefixes so even a literal "crypto:ETH" ticker
 * cannot collide with a token. Never write this key into a broker symbol.
 */
export function holdingKey(tx: GenericTransaction): string {
  if (isCryptoasset(tx)) return `crypto:${tx.symbol}`
  return /^(crypto|security):/.test(tx.symbol) ? `security:${tx.symbol}` : tx.symbol
}
