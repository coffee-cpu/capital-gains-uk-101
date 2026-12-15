/**
 * Unified Broker Definition Interface
 *
 * Single source of truth for all broker metadata including:
 * - Detection configuration (headers, priority)
 * - Parser function
 * - UI instructions
 * - Help links
 * - Example files
 */

import { BrokerType, RawCSVRow, BrokerDetectionResult } from './broker'
import { GenericTransaction } from './transaction'

/**
 * Parser function signature
 * @param rows Raw CSV rows from the file
 * @param fileId Unique identifier for the file (used for transaction IDs)
 */
export type ParserFunction = (
  rows: RawCSVRow[],
  fileId: string,
  skippedRows?: SkippedRow[]
) => GenericTransaction[]

/**
 * A data row a parser dropped because it couldn't be interpreted or holds an
 * asset the app doesn't support (Interactive Brokers bonds), reported so
 * users don't silently lose transactions. Parsers that skip rows by design
 * (summary lines, cash movements) don't report those.
 */
export interface SkippedRow {
  /**
   * Row number as shown in a spreadsheet, with the header as row 1. Completely
   * empty lines are removed before parsing, so rows after one are reported one lower.
   * Absent when a parsed transaction failed validation after parsing, which
   * no longer knows its row (`transactionId` names it instead), or when the
   * parser can't map rows back to the file (Interactive Brokers' multi-section
   * format), where the reason names the trade.
   */
  row?: number
  /** ID of a parsed transaction that failed schema validation */
  transactionId?: string
  reason: string
  /** Part of this row was imported, for example the sale side of a conversion. */
  partial?: boolean
  /** The row is an asset exempt from CGT (a UK gilt), so leaving it out doesn't change the gains */
  exempt?: boolean
  /**
   * Describes several exempt rows of the same kind after their count, e.g.
   * 'UK gilt trades left out: …' for "30 UK gilt trades left out: …". Exempt rows
   * sharing it are reported as one count instead of one by one
   */
  group?: string
}

/**
 * UI instructions for downloading CSV from a broker
 */
export interface BrokerUIInstructions {
  /** Step-by-step instructions for downloading the CSV */
  steps: string[]
  /** Additional notes/tips */
  notes?: string[]
  /** Info callout (blue) - for helpful tips */
  info?: string
  /** Warning callout (amber) - for important caveats */
  warning?: string
}

/**
 * Help link for broker documentation
 */
export interface BrokerHelpLink {
  /** Display label for the link */
  label: string
  /** URL to the help page */
  url: string
}

/**
 * Custom detection function signature
 * Used for brokers that need more than simple header matching
 */
export type CustomDetectorFunction = (
  headers: string[],
  rows: RawCSVRow[]
) => BrokerDetectionResult

/**
 * Configuration for broker detection
 */
export interface BrokerDetectionConfig {
  /** Headers that must be present for detection */
  requiredHeaders: string[]
  /** Lower number = checked first (for overlapping headers). Default: 50 */
  priority?: number
  /** Custom detection function for complex detection logic */
  customDetector?: CustomDetectorFunction
}

/**
 * Complete broker definition - single source of truth
 */
export interface BrokerDefinition {
  /** Broker type enum value */
  type: BrokerType
  /** Display name shown to users */
  displayName: string
  /** Short ID for UI state keys (e.g., 'schwab', 'ibkr') */
  shortId: string
  /** Detection configuration */
  detection: BrokerDetectionConfig
  /** Parser function to convert CSV rows to transactions */
  parser: ParserFunction
  /** UI instructions for downloading CSV */
  instructions: BrokerUIInstructions
  /** Path to example CSV file in /examples/ */
  exampleFile: string
  /** Optional help links for official documentation */
  helpLinks?: BrokerHelpLink[]
  /** Whether this broker is enabled (default: true) */
  enabled?: boolean
}
