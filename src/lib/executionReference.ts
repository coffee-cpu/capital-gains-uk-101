import { BrokerType } from '../types/broker'
import type { GenericTransaction } from '../types/transaction'

// A Generic CSV can combine multiple brokers. Keep their IDs in separate
// namespaces without making a converted row use broker-specific tax rules.
// The fixed prefix also preserves leading zeroes in spreadsheet editors.
const coinbaseProPrefix = 'coinbase-pro:'
// Register a prefix here when another broker starts providing stable IDs.
// Unregistered sources deliberately export a blank execution_ref.
const prefixes = new Map<string, string>([
  [BrokerType.COINBASE, 'coinbase:'],
  [BrokerType.COINBASE_PRO, coinbaseProPrefix],
  [BrokerType.FREETRADE, 'freetrade:'],
  [BrokerType.TRADING212, 'trading212:'],
])

export function validExecutionReference(value: string): boolean {
  for (const prefix of prefixes.values()) {
    if (value.startsWith(prefix) && value.slice(prefix.length).trim()) return true
  }
  return false
}

export function executionReference(tx: GenericTransaction): string | undefined {
  const id = tx.broker_transaction_id
  if (!id || tx.source === BrokerType.GENERIC) return id
  const prefix = prefixes.get(tx.source)
  return prefix && prefix + id
}

export function coinbaseProFillId(tx: GenericTransaction): string | undefined {
  if (tx.source === BrokerType.COINBASE_PRO) return tx.broker_transaction_id
  if (tx.source === BrokerType.GENERIC && tx.broker_transaction_id?.startsWith(coinbaseProPrefix)) {
    return tx.broker_transaction_id.slice(coinbaseProPrefix.length)
  }
}
