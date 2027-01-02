import { z } from 'zod'

/**
 * Transaction type enum for easier use
 */
export const TransactionType = {
  BUY: 'BUY',
  SELL: 'SELL',
  DIVIDEND: 'DIVIDEND',
  FEE: 'FEE',
  INTEREST: 'INTEREST',
  TRANSFER: 'TRANSFER',
  TAX: 'TAX',
  TAX_ON_DIVIDEND: 'TAX_ON_DIVIDEND',
  TAX_ON_INTEREST: 'TAX_ON_INTEREST',
  STOCK_SPLIT: 'STOCK_SPLIT',
  UNKNOWN: 'UNKNOWN',
  // Options trading types
  OPTIONS_BUY_TO_OPEN: 'OPTIONS_BUY_TO_OPEN',
  OPTIONS_SELL_TO_OPEN: 'OPTIONS_SELL_TO_OPEN',
  OPTIONS_BUY_TO_CLOSE: 'OPTIONS_BUY_TO_CLOSE',
  OPTIONS_SELL_TO_CLOSE: 'OPTIONS_SELL_TO_CLOSE',
  OPTIONS_ASSIGNED: 'OPTIONS_ASSIGNED',
  OPTIONS_EXPIRED: 'OPTIONS_EXPIRED',
  OPTIONS_STOCK_SPLIT: 'OPTIONS_STOCK_SPLIT',
} as const

/** A transaction type value, e.g. 'BUY' */
export type TransactionTypeValue = typeof TransactionType[keyof typeof TransactionType]

/**
 * Generic Transaction Schema - normalized input format
 * Based on the specification in docs/SPECIFICATION.md
 */
export const GenericTransactionSchema = z.object({
  id: z.string().describe('Locally generated unique identifier'),
  source: z.string().describe('Broker or source file name'),
  broker_transaction_id: z.string().optional().describe('Stable broker reference for matching overlapping exports. Generic CSV prefixes it with the broker. Several rows can belong to one execution.'),
  symbol: z.string().describe('Stock ticker or ISIN code'),
  name: z.string().nullable().describe('Full name of the asset'),
  date: z.string().date().describe('Transaction date in YYYY-MM-DD format'),
  type: z.enum(TransactionType).describe('Transaction type'),
  quantity: z.number().nullable().describe('Quantity bought or sold'),
  price: z.number().nullable().describe('Price per unit in transaction currency'),
  currency: z.string().describe('Original transaction currency (e.g. USD, EUR, GBP)'),
  total: z.number().nullable().describe('Total value in original currency'),
  fee: z.number().nullable().describe('Fee or commission amount'),
  fee_currency: z.string().nullable().optional().describe('Currency of fee when it differs from currency (e.g. Trading 212 charges fees in the account currency on a USD trade). Absent means the fee is in currency.'),
  notes: z.string().nullable().describe('Optional broker notes'),
  ratio: z.string().nullable().optional().describe('Stock split ratio (e.g., "10:1", "2:1", "1:10"). Only used for STOCK_SPLIT transactions.'),
  isin: z.string().nullable().optional().describe('ISIN security identifier when the source gives one (e.g. Freetrade, Trading 212). Used to match the same security across brokers that use different tickers.'),
  asset_class: z.enum(['share', 'crypto']).nullable().optional().describe('Asset class when the source states it (Generic CSV asset_class column). Determines which holding trades and splits apply to and the SA108 section.'),
  incomplete: z.boolean().optional().describe('True if transaction is missing required data (e.g., Stock Plan Activity without price)'),
  ignored: z.boolean().optional().describe('True if transaction should be excluded from calculations (e.g., Stock Plan Activity which is always incomplete)'),
  is_short_sell: z.boolean().optional().describe('True if this is an explicit short sell as reported by the broker (e.g., Schwab "Sell Short" action)'),
  imported_at: z.string().optional().describe('ISO timestamp when transaction was imported (e.g., 2024-01-15T10:30:00.000Z)'),

  // Options-specific fields
  underlying_symbol: z.string().nullable().optional().describe('For options: the underlying stock symbol (e.g., GOOGL)'),
  option_type: z.enum(['CALL', 'PUT']).nullable().optional().describe('For options: CALL or PUT'),
  strike_price: z.number().nullable().optional().describe('For options: strike price'),
  expiration_date: z.string().nullable().optional().describe('For options: expiration date in YYYY-MM-DD format'),
  contract_size: z.number().nullable().optional().describe('For options: shares per contract (typically 100)'),

  // Dividend withholding tax fields (for SA106 reporting)
  grossDividend: z.number().nullable().optional().describe('Gross dividend amount before withholding tax (in original currency)'),
  withholdingTax: z.number().nullable().optional().describe('Tax withheld at source on dividends (in original currency)'),
})

export type GenericTransaction = z.infer<typeof GenericTransactionSchema>

/**
 * Enriched Transaction Schema - computed attributes added in browser
 */
export const EnrichedTransactionSchema = GenericTransactionSchema.extend({
  // Corporate actions: what the holding is called now, when that isn't the row's own symbol
  holding_symbol: z.string().optional().describe('Symbol of the holding this row belongs to after later ticker changes and option splits. Matching and pooling use it. Absent when it is the same as symbol.'),

  // Stock split adjustments (computed during enrichment, Step 1)
  split_adjusted_quantity: z.number().nullable().optional().describe('Quantity adjusted for all stock splits that occurred after this transaction'),
  split_adjusted_price: z.number().nullable().optional().describe('Price adjusted for all stock splits (price decreases when shares increase)'),
  split_multiplier: z.number().optional().describe('Cumulative multiplier applied (e.g., 2.0 for 2:1 split, 10.0 for 10:1, 1.0 if no splits)'),
  applied_splits: z.array(z.string()).optional().describe('Array of stock split transaction IDs that were applied to normalize this transaction'),

  // FX conversion (computed during enrichment, Step 2)
  fx_rate: z.number().nullable().describe('FX rate used for GBP conversion (null when rate unavailable)'),
  price_gbp: z.number().nullable().describe('Price per unit in GBP'),
  split_adjusted_price_gbp: z.number().nullable().optional().describe('Split-adjusted price per unit in GBP (price_gbp adjusted for stock splits)'),
  value_gbp: z.number().nullable().describe('Total value in GBP'),
  fee_gbp: z.number().nullable().describe('Fee amount in GBP'),
  fx_source: z.string().describe('Source of FX rate: the provider attribution (e.g. HMRC Monthly Exchange Rates) or one of FX_STATUS'),
  fx_error: z.string().nullable().optional().describe('Error message if FX rate fetch failed'),

  // Dividend withholding tax in GBP (for SA106 reporting)
  grossDividend_gbp: z.number().nullable().optional().describe('Gross dividend amount in GBP'),
  withholdingTax_gbp: z.number().nullable().optional().describe('Tax withheld at source in GBP'),

  // Tax year and CGT matching (computed during enrichment, Step 3)
  tax_year: z.string().describe('UK tax year (e.g. 2023/24)'),
  match_groups: z.array(z.string()).optional().describe('Array of match group IDs this transaction belongs to. A single acquisition can match multiple disposals, so this is an array.'),
})

export type EnrichedTransaction = z.infer<typeof EnrichedTransactionSchema>

/** A row on its way through the pipeline, once its holding has been worked out but before enrichment */
export type TransactionWithHolding = GenericTransaction & Pick<EnrichedTransaction, 'holding_symbol'>

/**
 * `fx_source` values that describe the conversion's status rather than name
 * a rate provider (which gives its own attribution text)
 */
export const FX_STATUS = {
  /** Set before the FX pass runs */
  PENDING: 'Pending',
  /** GBP transaction: no conversion needed */
  NATIVE_GBP: 'Native GBP',
  /** The rate lookup failed; see fx_error */
  FAILED: 'Failed',
  /** Not a fiat currency (e.g. crypto-to-crypto trades) */
  NOT_SUPPORTED: 'Not supported',
} as const


/**
 * The HMRC matching rule that matched a disposal to its acquisitions
 */
export const MatchingRule = {
  SAME_DAY: 'SAME_DAY',
  THIRTY_DAY: '30_DAY',
  SECTION_104: 'SECTION_104',
  SHORT_SELL: 'SHORT_SELL',
} as const

/** Type alias for MatchingRule values */
export type MatchingRule = typeof MatchingRule[keyof typeof MatchingRule]

/**
 * Stock Split Event
 * Represents a stock split/reorganisation under HMRC TCGA92/S127
 */
export interface StockSplitEvent {
  id: string                      // Transaction ID of the split event
  date: string                    // ISO format: YYYY-MM-DD
  symbol: string                  // e.g., "NVDA", "AAPL"
  ratio: string                   // e.g., "2:1", "10:1", "1:10" (reverse split)
  ratioMultiplier: number         // e.g., 2.0, 10.0, 0.1
  source: string                  // e.g., "Trading 212", "Generic CSV"
  originalTransaction?: GenericTransaction  // For audit trail
}

/**
 * Parse split ratio string to multiplier
 * @example "2:1" → 2.0 (2-for-1 split, shares double)
 * @example "10:1" → 10.0 (10-for-1 split, shares 10x)
 * @example "1:10" → 0.1 (1-for-10 reverse split, shares /10)
 */
export function parseRatioMultiplier(ratio: string): number {
  const parts = ratio.split(':')
  if (parts.length !== 2) {
    throw new Error(`Invalid split ratio format: "${ratio}". Expected format: "new:old" (e.g., "2:1")`)
  }

  // A zero multiplier would erase every earlier trade. Check both complete
  // terms and the quotient, which can overflow or underflow even for finite inputs.
  const decimal = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/
  const [newShares, oldShares] = parts.map(part => decimal.test(part.trim()) ? Number(part) : NaN)
  const multiplier = newShares / oldShares
  if (![newShares, oldShares, multiplier].every(n => Number.isFinite(n) && n > 0)) {
    throw new Error(`Invalid split ratio values: "${ratio}"`)
  }

  return multiplier
}
