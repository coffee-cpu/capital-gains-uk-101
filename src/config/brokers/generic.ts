import { BrokerType } from '../../types/broker'
import { BrokerDefinition } from '../../types/brokerDefinition'
import { normalizeGenericTransactions } from '../../lib/parsers/generic'

export const genericDefinition: BrokerDefinition = {
  type: BrokerType.GENERIC,
  displayName: 'Generic CSV',
  shortId: 'generic',
  detection: {
    requiredHeaders: ['date', 'type', 'symbol', 'currency'],
    // High priority (lower number) because it has very specific lowercase headers
    priority: 15,
  },
  parser: normalizeGenericTransactions,
  instructions: {
    steps: [],
    notes: [
      'Always required: date, type, symbol, currency (currency may be left blank on STOCK_SPLIT rows)',
      'Use the original broker export for options and short sales. Generic CSV cannot represent their contract terms or direction.',
      'Required for BUY/SELL: a positive quantity and a price of zero or more. Use a positive quantity for sales too.',
      'Provide total for INTEREST, FEE and TAX. DIVIDEND needs total or gross_dividend. Separate TAX_ON_DIVIDEND and TAX_ON_INTEREST rows need total or withholding_tax.',
      'All numeric fields must contain complete numbers or be left blank when optional.',
      'Required for STOCK_SPLIT: split_ratio (e.g., "10:1", "2:1", "1:10" for reverse splits)',
      'Optional: name, total, fee, notes',
      'Keep execution_ref unchanged on converted transactions. It identifies the broker and trade across files. Leave it blank on new rows.',
      'For dividends with non-zero withholding_tax, include gross_dividend (the amount before tax). For dividends or interest, withholding_tax records tax deducted from the payment. Use the row currency. On separate TAX_ON_DIVIDEND or TAX_ON_INTEREST rows use negative withholding_tax for refunds. Record each deduction only once.',
      'Optional: fee_currency, when the fee was charged in a different currency from the trade (e.g. GBP on a USD trade). Leave it blank when the fee is in the row\'s currency',
      'Optional: isin (12-character ISIN) to match the same security across brokers that use different tickers',
      'Optional asset_class ("share" or "crypto") determines the holding and SA108 section. Set it on every trade and STOCK_SPLIT row when a share and a token use the same ticker. For tokens priced in GBP or other fiat currencies, use "crypto"',
      'Transaction types: BUY, SELL, DIVIDEND, FEE, INTEREST, TRANSFER, TAX, TAX_ON_DIVIDEND, TAX_ON_INTEREST, STOCK_SPLIT',
    ],
    info: 'A simplified format that matches the data model used internally by this tool. Use this if your broker isn\'t supported yet, or to manually create test data. Stock Splits: Use STOCK_SPLIT to record corporate actions like 10:1 splits. The tool will automatically adjust your cost basis per HMRC TCGA92/S127 rules.',
  },
  exampleFile: '/examples/generic-example.csv',
  enabled: true,
}
