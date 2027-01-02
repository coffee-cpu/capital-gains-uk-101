import { BrokerType } from '../types/broker'
import type { GenericTransaction } from '../types/transaction'
import { getImportFileId } from '../utils/deduplication'

/**
 * Before #274 both GBP legs used the net quote amount and the entire
 * fee was charged on the sale. Saved sessions and old Generic exports
 * may have only the parser's notes to link the legs. Recognise the pair
 * for a warning only. Neither the original fill nor its rate is stored.
 */
export function legacySwapSales(transactions: GenericTransaction[]): GenericTransaction[] {
  const purchases = new Map<string, string>()
  const sales = new Map<GenericTransaction, string>()
  for (const tx of transactions) {
    if (tx.source !== BrokerType.COINBASE_PRO && tx.source !== BrokerType.GENERIC) continue
    if (tx.currency !== 'GBP' || !tx.total || tx.ignored || tx.asset_class === 'share') continue
    const match = tx.notes?.match(/^\[Crypto-to-Crypto (Disposal|Acquisition)\] Trade ID:\s*(.*)$/)
    if (!match) continue
    const key = JSON.stringify([tx.source, getImportFileId(tx.id), tx.date, tx.total, match[2]])
    if (match[1] === 'Acquisition' && tx.type === 'BUY' && (tx.fee ?? 0) === 0) purchases.set(key, tx.symbol)
    if (match[1] === 'Disposal' && tx.type === 'SELL' && (tx.fee ?? 0) > 0) sales.set(tx, key)
  }

  return [...sales].filter(([sale, key]) => purchases.has(key) && purchases.get(key) !== sale.symbol)
    .map(([sale]) => sale)
}
