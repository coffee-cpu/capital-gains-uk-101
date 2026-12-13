import { BrokerType } from '../types/broker'
import Dexie, { Table } from 'dexie'
import { GenericTransaction } from '../types/transaction'
import { FXRate, CachedSplitYear, setCacheBackends } from './cache'

export type { FXRate, CachedSplitYear }

/**
 * Imported file metadata
 */
export interface ImportedFile {
  fileId: string // Content digest for new files, filename-size for older imports
  filename: string // Original filename (e.g., 'my-transactions.csv')
  broker: string // Detected broker type (e.g., 'Charles Schwab')
  transactionCount: number // Number of transactions imported from this file
  importedAt: string // ISO timestamp when file was imported
  isSample?: boolean // The built-in sample portfolio: replaced by real imports, not kept between visits
}

/**
 * User settings
 */
export interface UserSetting {
  key: string // Setting key (e.g., 'fxStrategy')
  value: string // JSON-encoded value
  updatedAt: string // ISO timestamp
}

/**
 * IndexedDB database for local storage
 */
export class CGTDatabase extends Dexie {
  transactions!: Table<GenericTransaction, string>
  fx_rates!: Table<FXRate, string>
  imported_files!: Table<ImportedFile, string>
  settings!: Table<UserSetting, string>
  split_data_cache!: Table<CachedSplitYear, number>

  constructor() {
    super('cgt-visualizer')

    // The v1–v4 databases can have either of two primary keys for fx_rates.
    // Dexie compares even the starting version against the stored schema and
    // cannot change a primary key in place. Route all pre-v5 upgrades through
    // a schema without this disposable cache, then recreate it in v5. Both
    // steps run in one IndexedDB upgrade transaction. Existing v5 databases
    // keep their caches and new databases start directly on the latest schema.
    this.version(4.5).stores({
      transactions: 'id, source, symbol, date, type',
      imported_files: 'fileId, filename, importedAt',
      settings: 'key',
      split_data_cache: 'year',
    })

    // Version 5: Interactive Brokers debit (margin) interest was imported as
    // INTEREST, which counted it as negative interest income. It is a cost, so
    // it is now a FEE; convert rows imported before the parser change.
    this.version(5).stores({
      transactions: 'id, source, symbol, date, type',
      fx_rates: 'id, date, currency, fxSource',
      imported_files: 'fileId, filename, importedAt',
      settings: 'key',
      split_data_cache: 'year',
    }).upgrade(tx =>
      tx.table<GenericTransaction, string>('transactions')
        .where('type').equals('INTEREST')
        .modify(row => {
          if (isImportedIBDebitInterest(row)) row.type = 'FEE'
        })
    )
  }
}

/**
 * An Interactive Brokers margin interest charge stored as INTEREST by the
 * parser before database version 5. Older imports noted both margin interest
 * and bond accrued interest paid as "Debit Interest"; IB's description
 * ("USD Debit Interest for Jan-2022") tells them apart.
 */
export function isImportedIBDebitInterest(row: GenericTransaction): boolean {
  return (
    row.source === BrokerType.INTERACTIVE_BROKERS &&
    row.type === 'INTEREST' &&
    row.notes === 'Debit Interest' &&
    /debit interest/i.test(row.name ?? '')
  )
}

export const db = new CGTDatabase()

/**
 * Persist fetched FX rates and stock split data in IndexedDB.
 * Called once at app startup; without it, core code falls back to in-memory caches.
 */
export function registerIndexedDBCaches(): void {
  setCacheBackends({
    fxRates: db.fx_rates,
    splitData: db.split_data_cache,
  })
}

/**
 * Whether a file with this ID has been imported. Transaction IDs are
 * `${fileId}-${rowIndex}`, so the separator is part of the prefix: without it
 * `abc_csv-12` would match the rows of `abc_csv-123`.
 */
export async function isFileImported(fileId: string, { ignoreSample = false } = {}): Promise<boolean> {
  const file = await db.imported_files.get(fileId)
  if (file) return !(ignoreSample && file.isSample)
  return (await db.transactions.where('id').startsWith(`${fileId}-`).count()) > 0
}

/**
 * Store an imported file's record and its transactions in one transaction,
 * so a failed write leaves neither behind.
 */
export async function saveImport(file: ImportedFile, transactions: GenericTransaction[]): Promise<void> {
  await db.transaction('rw', db.imported_files, db.transactions, async () => {
    await db.imported_files.add(file)
    await db.transactions.bulkAdd(transactions)
  })
}

/**
 * Removes the sample portfolio's transactions and file record, keeping
 * everything else (other imports, settings, cached rates). Resolves to
 * whether there was a sample to remove.
 */
export async function removeSampleData(): Promise<boolean> {
  return db.transaction('rw', db.transactions, db.imported_files, async () => {
    const samples = await db.imported_files.filter(f => f.isSample === true).toArray()
    for (const file of samples) {
      await db.transactions.where('id').startsWith(`${file.fileId}-`).delete()
      await db.imported_files.delete(file.fileId)
    }
    return samples.length > 0
  })
}

/**
 * Clears all application data (database + localStorage) and reloads the page.
 * Use this for "Start Fresh" or "Clear All Data" functionality.
 */
export async function clearAllData(): Promise<void> {
  // Delete entire IndexedDB database (handles schema migration issues)
  await db.delete()

  // Clear settings saved to localStorage by versions before IndexedDB held them
  localStorage.removeItem('cgt-settings')

  // Reload page to ensure clean state
  window.location.reload()
}
