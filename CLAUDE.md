# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

**Capital Gains Tax Visualiser** is a privacy-focused, browser-only web application that helps UK taxpayers calculate capital gains tax on share transactions. All data processing happens client-side - no backend, no data uploads.

The app imports CSV files from various brokers, normalizes them to a unified format, enriches transactions with GBP conversions, and applies HMRC matching rules (same-day, 30-day bed-and-breakfast, Section 104 pooling) for CGT calculations.

## Common Commands

### Development
```bash
npm run dev              # Start dev server on http://localhost:3000
npm run build            # TypeScript compile + Vite build
npm run preview          # Preview production build
npm run build:cli        # Typecheck and bundle the CLI (packages/cli) to packages/cli/dist/cli.js
npm run build:example-report  # Rebuild the example PDF report and its preview image (after changing the PDF layout)
```

**IMPORTANT - Auto-start Dev Server**: When starting work on this project (especially in a new session), **automatically start the dev server in the background** using the Bash tool with `run_in_background: true`:
```
Bash tool: npm run dev (with run_in_background: true)
```
This allows:
- Real-time verification of changes in the browser
- Immediate detection of compilation errors via Vite HMR
- Running E2E debug tests (`npx playwright test e2e/debug.spec.ts --headed`) without manual setup
- User to verify changes at http://localhost:3000 (or 3001 if 3000 is taken)

The dev server will run in the background and hot-reload on file changes. You can check its output anytime by reading the background task's output file. Only skip auto-starting if the user explicitly says they don't need it running.

### Testing
```bash
npm test                 # Run unit tests (Vitest)
npm run test:watch       # Run tests in watch mode
npm run test:ui          # Open Vitest UI
npm run test:coverage    # Generate coverage report
npm run test:e2e         # Run E2E tests (Playwright)
npm run test:e2e:ui      # Open Playwright UI
npm run test:all         # Run both unit and E2E tests
```

### Single Test Examples
```bash
npx vitest run src/lib/__tests__/brokerDetector.test.ts
npx playwright test e2e/csv-import.spec.ts
```

## Architecture

### Tech Stack
- **React 19** with TypeScript (strict mode enabled)
- **Vite** as build tool
- **TailwindCSS v4** for styling
- **Zustand** for runtime state management
- **Dexie** for IndexedDB persistence (local storage)
- **Zod** for schema validation
- **PapaParse** for CSV parsing
- **Vitest** for unit tests (node environment by default; files that need a DOM start with `// @vitest-environment jsdom`)
- **Playwright** for E2E tests

### Core Data Flow

```
CSV Import → Broker Detection → Parsing (to GenericTransaction) → Deduplication → Auto-fetched Splits → ISIN Symbol Matching → Ticker Changes → Missing Split Ratios → Enrichment (3 passes) → CGT Engine → Visualization → PDF Export
```

`runPipeline` (`src/lib/pipeline.ts`) runs every step after parsing, for both the web app and the CLI:
- **Deduplication** (`src/utils/deduplication.ts`): drops rows repeated across overlapping imports from the same broker, and Schwab Stock Plan Activity superseded by Equity Awards
- **Auto-fetched splits** (`src/lib/splits/`): community split data for held shares, added each run (not stored) when the setting is on
- **ISIN symbol matching** (`src/lib/symbolMatching.ts`): one symbol per security when brokers use different tickers
- **Corporate actions** (`src/lib/corporateActions/`): ticker changes, option splits and adjusted option contracts (MOD1) give earlier rows a computed `holding_symbol`, which matching and pooling use. The row's own `symbol` never changes: group by `holdingKey`, and show `nowCalled` next to the symbol
- **Missing split ratios** (`src/lib/splits/inferSplitRatios.ts`): worked out from the shares a Schwab split added, only when no other record covers it

**Terminology**:
- **Parsing/Normalization**: Converting broker-specific CSV formats to `GenericTransaction` (unified structure, raw data only)
- **Enrichment**: Adding computed fields to create `EnrichedTransaction` (split adjustments → FX conversion → tax year)

All processing is client-side. The app uses IndexedDB to persist imported
transactions (GenericTransaction format with raw data), cached FX rates,
imported-file metadata, user settings, and auto-fetched stock split data.

### Key Concepts

#### 1. Transaction Schema & Separation of Concerns (`src/types/transaction.ts`)

**IMPORTANT**: Maintain strict separation between raw data and computed fields.

**GenericTransaction** = Raw parsed data from CSV (NO calculations)
- Represents the original broker statement exactly as imported
- Required fields: `id`, `source`, `date`, `type`, `symbol`, `currency`, `quantity`, `price`, `total`, `fee`
- Transaction types: `BUY`, `SELL`, `DIVIDEND`, `FEE`, `INTEREST`, `TRANSFER`, `TAX`, `TAX_ON_DIVIDEND`, `TAX_ON_INTEREST`, `STOCK_SPLIT`, `UNKNOWN`, plus options types (`OPTIONS_BUY_TO_OPEN`, `OPTIONS_SELL_TO_OPEN`, etc.)
- This is what parsers (`src/lib/parsers/`) output after converting broker-specific formats to a unified structure

**EnrichedTransaction** = GenericTransaction + All computed fields
- Extends GenericTransaction with calculations performed during enrichment
- Three enrichment passes (see `src/lib/enrichment/index.ts`):
  1. **Stock split adjustments**: `split_adjusted_quantity`, `split_adjusted_price`, `split_multiplier`, `applied_splits`
  2. **FX conversion**: `fx_rate`, `price_gbp`, `value_gbp`, `fee_gbp`, `fx_source`
  3. **Tax year & CGT**: `tax_year`, `match_groups`

**Why This Matters**:
- ✅ **Audit trail**: Original quantities match broker statements exactly
- ✅ **Transparency**: UI shows both original and computed values
- ✅ **Correctness**: CGT calculations use split-adjusted quantities, but users can verify original data
- ❌ **DON'T**: Put computed fields in GenericTransaction
- ❌ **DON'T**: Call split adjustments "normalization" - that term is for converting broker formats to GenericTransaction

#### 2. Broker Detection & Parsing (`src/lib/brokerDetector.ts`, `src/lib/parsers/`)
The `detectBroker()` function inspects CSV headers to identify the source format. Each broker has a parser in `src/lib/parsers/` that converts raw CSV rows to GenericTransaction format.

**Detection uses a priority-based system** (lower number = higher priority) defined in `src/config/brokers/`:
- Priority 5: Interactive Brokers (unique multi-section format)
- Priority 10: Schwab Equity Awards (before regular Schwab)
- Priority 15: Generic CSV (explicit required headers)
- Priority 20: Charles Schwab
- Priority 50: Trading 212, Freetrade, EquatePlus, Revolut
- Priority 55: Coinbase Pro (before regular Coinbase)
- Priority 60: Coinbase

Each broker definition in `src/config/brokers/*.ts` specifies required headers, optional custom detector function, and parser function.

Each parser must:
- Generate unique IDs (pattern: `${fileId}-${rowIndex}`, see Transaction ID Generation)
- Convert dates to ISO format (YYYY-MM-DD)
- Parse currency amounts (handle $, commas, etc.)
- Map broker-specific actions to standard TransactionType

#### 3. Enrichment Pipeline (`src/lib/enrichment/`)

The `enrichTransactions()` function (in `index.ts`) runs three sequential passes via enricher classes in `enrichers/`:
1. **Stock splits** (sync) - quantities must be in comparable units first
2. **FX conversion** (async) - fetches GBP rates from the user-selected FX source (see `src/lib/fx/`)
3. **Tax year calculation** (sync) - assigns UK tax years

#### 4. State Management
- **Runtime state**: Zustand stores in `src/stores/`:
  - `transactionStore.ts` holds the latest `cgtResults` (read transactions with the `selectTransactions`
    selector) and the selected tax year. Anything that changes the inputs (an import, the FX source,
    the auto-splits toggle) calls `recalculate()`, which re-runs the pipeline on IndexedDB with the current
    settings; when runs overlap only the latest is applied. Don't call `processTransactionsFromDB` from components
  - `settingsStore.ts` holds the FX source, auto-splits toggle and PDF transaction history option. IndexedDB (`settings` table) is their only
    persisted copy (older versions also kept one in localStorage, which is no longer read). A database reset
    after a schema upgrade error keeps settings as well as transactions
  - `helpPanelStore.ts` holds the help panel's open state and topic
  - `transactionFilterStore.ts` holds the transaction list's filters, so the Issues panel can show the flagged rows
- **Persistence**: Dexie database (`src/lib/db.ts`, schema v5) with five tables:
  - `transactions`: Indexed by id, source, symbol, date, type
  - `fx_rates`: Primary key `id` (format `SOURCE-dateKey-currency`, e.g. `HMRC_MONTHLY-2025-05-USD`)
  - `imported_files`: Metadata for duplicate-import detection
  - `settings`: User settings (FX source, auto-splits toggle, PDF transaction history)
  - `split_data_cache`: Auto-fetched stock split data by year

#### 5. Tax Year Calculation (`src/utils/taxYear.ts`)
UK tax years run April 6 to April 5. Format: `2023/24` means 6 April 2023 to 5 April 2024.

#### 6. HMRC CGT Matching Rules (`src/lib/cgt/`)
The CGT engine applies rules in this order:
1. **Short-Sell Rule**: Match explicit short sells (`is_short_sell` flag) with subsequent covering buys
2. **Same-Day Rule**: Match buys/sells on same calendar day (TCGA92/S105(1))
3. **30-Day Rule**: Match repurchases within 30 days after disposal - "bed and breakfast" (TCGA92/S106A(5))
4. **Section 104 Pool**: Remaining holdings pooled for average cost basis (TCGA92/S104)

**Important**: CGT matching uses `split_adjusted_quantity ?? quantity` from the enrichment pipeline via `getEffectiveQuantity()` helper.

See `docs/SPECIFICATION.md` for complete HMRC rule references.

#### 7. Data Issues (`src/lib/issues.ts`)
One list of the problems the user must resolve (missing FX rates, incomplete disposals, split notices...), with one
wording for the web app's Issues panel and the CLI's `warnings[]`; only the remedy differs (settings and buttons vs CLI
flags). Add a new issue there, not in either UI

## Project Structure

Key directories:
- `src/lib/` - Core logic (parsers, CGT engine, enrichment, database)
- `src/lib/parsers/` - Broker-specific CSV parsers
- `src/lib/cgt/` - CGT matching engine
- `src/types/` - Zod schemas and TypeScript types
- `src/stores/` - Zustand state management
- `src/components/` - React components
- `e2e/` - Playwright E2E tests
- `docs/` - Technical specifications
- `packages/cli/` - `cgt-visualiser` command-line tool (npm workspace). It imports the shared
  engine from `src/lib/` and must not import browser-only code (Dexie, React, Zustand). The one
  exception is the PDF report document (`src/lib/pdf/`, React and @react-pdf/renderer), which the
  CLI loads only for `--format pdf`. Published to npm, with a GitHub Release, by pushing a `cli-v<version>` tag (see
  `.github/workflows/publish-cli.yml`)
- `public/llms.txt`, `public/agents.md` - Instructions for AI agents (keep in sync with the CLI)
- `src/guides/` - Static SEO guide pages (`/guides/...`) and `sitemap.xml`, rendered to plain HTML at
  build time by the `guide-pages` plugin in `vite.config.ts` (also served by the dev server). Broker
  guides are generated from the broker definitions; worked examples are checked against the engine
  in `src/guides/__tests__/`. Must not import browser-only code

## Development Guidelines

### Adding a New Broker Parser

Broker support is config-driven: detection, parsing, instructions, and the
example file all live on a single `BrokerDefinition`. `src/lib/brokerDetector.ts`
is a generic engine that iterates the registry — no per-broker code goes there.

1. Add a `BrokerType` enum value in `src/types/broker.ts`

2. Create parser in `src/lib/parsers/{broker}.ts`:
   - Export `normalize{Broker}Transactions(rows, fileId)` function
   - Parse broker-specific date format to ISO YYYY-MM-DD (use helpers from `parsingUtils.ts`)
   - Parse currency values with `parseCurrency`/`parseNumber` (handles symbols, commas)
   - Map broker actions to TransactionType enum
   - Generate unique IDs: `${fileId}-${rowIndex}`
   - Set source name (user-facing broker name)
   - Return GenericTransaction[]

3. Create a broker definition in `src/config/brokers/{broker}.ts`:
   - Specify `detection.requiredHeaders`, `detection.priority`, and an optional
     `customDetector` for formats header matching can't identify
   - Wire the `parser` function from step 2, user-facing `instructions`, and `exampleFile`
   - Register it in `ALL_BROKER_DEFINITIONS` in `src/config/brokers/index.ts`
   - If the raw file needs preprocessing before CSV parsing (multi-section
     exports etc.), export a `CSVPreprocessor` and add it to `PREPROCESSORS`
     in `src/lib/csvParser.ts`

4. Write tests in `src/lib/parsers/__tests__/{broker}.test.ts`
   - Test date parsing edge cases
   - Test currency parsing (positive/negative, with symbols)
   - Test action mapping to transaction types

5. Add an example CSV to `public/examples/` (referenced by `exampleFile`) and,
   for E2E coverage, a fixture in `e2e/fixtures/`

6. Add the broker to the lists in `README.md`, `packages/cli/README.md` and `public/llms.txt`
   (`src/__tests__/docs.test.ts` fails until you do)

### Transaction ID Generation
IDs must be unique within a session. Pattern: `${fileId}-${rowIndex}` where:
- `fileId`: Unique identifier for the uploaded file (`createFileId` in `src/lib/import.ts`: SHA-256 of the original bytes, with legacy name-size IDs retained in saved sessions)
- `rowIndex`: Sequential number starting from 1. Most parsers use the data row's number; parsers that emit
  more than one transaction per row (Coinbase, Coinbase Pro) use a running counter instead
- Interactive Brokers option trades are stored by side. After deduplication the pipeline derives opening/closing legs and expiries. Old saved `${fileId}-exp-${rowIndex}` expiries are discarded on replay.
- A row's `source` is its broker's `BrokerType` value (e.g. `BrokerType.SCHWAB`). Code that depends on the
  broker compares against `BrokerType`, never a typed-out name

### Date Formats
Always store dates as ISO 8601: `YYYY-MM-DD`. Parsers must convert from broker-specific formats.

### Type Safety
- Parser output must validate against GenericTransactionSchema (Zod): `importCSVText` checks every
  transaction and reports failures as skipped rows. `src/lib/__tests__/exampleFilesSchema.test.ts` runs every
  example and E2E fixture file through it
- Use strict TypeScript - compiler options enforce `strict: true`, `noUnusedLocals`, `noUnusedParameters`
- Never use `any` - prefer `unknown` and type guards if needed

### Code Quality
- **Always address linter warnings** before committing code: run `npm run lint` (ESLint with typescript-eslint and react-hooks rules; CI runs it too)
- The lint config also enforces the engine boundary: `src/lib`, `src/utils`, `src/types`, `src/config`, `src/guides`
  and the CLI can't import React, Dexie, Zustand, the stores, components, hooks or `db.ts` (only
  `db.ts` and `transactionProcessor.ts` are exempt)
- Remove unused variables, imports, and parameters
- Fix TypeScript errors and warnings (e.g., TS6133 for unused declarations)
- Ensure proper JSX structure (adjacent elements must be wrapped)
- Use the IDE diagnostics to catch issues: check for warnings in modified files

### Committing Changes

**Pre-commit Checklist** - Always run these before committing:
1. ✅ **Build check**: Run `npm run build` - ensures TypeScript compilation succeeds and catches type errors
2. ✅ **Lint**: Run `npm run lint` - catches hook violations and other issues the compiler misses
3. ✅ **Unit tests**: Run `npm test` - verifies logic correctness
4. ✅ **E2E tests** (when applicable): Run `npm run test:e2e` - catches integration issues when UI changes are involved
5. ✅ **CLI** (when `packages/cli` or the shared engine changes): Run `npm run build:cli`

**Pull Request Workflow**:
- **Never commit or push directly to `main`**, and never merge PRs yourself. All changes reach
  `main` through a pull request that the user merges.
- On a feature branch, **no approval is needed** to commit, push the branch, open the PR, or
  watch it.
- Watch every PR you open: fix CI failures, respond to review comments (fix them, or reply
  explaining why not), and keep the branch mergeable with `main`.
- Only push once the checklist above passes. Running `npm run build` is **mandatory** - it catches
  TypeScript errors that unit tests alone won't detect.
- Summarise what changed and what was tested in the PR description.

### Testing Strategy
- **Unit tests**: All parsers, detector logic, utility functions
- **E2E tests**: Full import workflow with real CSV files
- Test files mirror source structure: `src/lib/foo.ts` → `src/lib/__tests__/foo.test.ts`
- E2E tests in separate `e2e/` directory with fixtures in `e2e/fixtures/`. Specs import `test` and `expect` from
  `e2e/fixtures.ts`, which stubs split data and HMRC rate files and fails a test on any other external request
- `src/__tests__/docs.test.ts` keeps docs in step with the code: the spec's schema, broker lists and CLI options

### Debugging Frontend Issues

**IMPORTANT**: When the page fails to load, appears blank, or UI components are broken, **ALWAYS use Playwright E2E tests with console logging as your FIRST debugging step** before attempting code changes.

#### Quick Debug Test
Use the debug E2E test to capture browser console logs and errors:

```bash
npx playwright test e2e/debug.spec.ts --headed
```

This test (`e2e/debug.spec.ts`):
- Captures all browser console messages (log, error, warning, debug)
- Shows page errors with full stack traces
- Reports failed network requests
- Takes screenshots for visual inspection
- Shows exact file locations where errors occur
- Verifies main components render correctly

#### When to Use Playwright Debugging
Use Playwright debugging **immediately** when:
- Page shows a blank white screen
- Components fail to render
- User reports "page won't load"
- Vite compiles successfully but page doesn't work
- React components throw runtime errors
- State management issues are suspected

#### Common React/Zustand Issues
Based on past issues:
- **Infinite render loops**: Often caused by creating new object/array references in Zustand selectors. Use stable constant references:
  ```typescript
  // ❌ BAD - creates new array on every render
  const data = useStore((state) => state.data ?? [])

  // ✅ GOOD - stable reference
  const EMPTY_ARRAY = []
  const data = useStore((state) => state.data ?? EMPTY_ARRAY)
  ```
- **"Maximum update depth exceeded"**: Usually indicates infinite render loop in selector or effect
- **"getSnapshot should be cached"**: Zustand selector is returning different reference on each call

#### Debugging Workflow
1. **First**: Run `npx playwright test e2e/debug.spec.ts --headed` to capture browser console errors
2. **Then**: Analyze the error messages and stack traces in the terminal output
3. **Finally**: Make targeted fixes based on actual errors (not guesses)

Never attempt fixes without seeing the actual browser error first!

#### Example Usage
When debugging, you can also run the test and check the screenshot:
```bash
npx playwright test e2e/debug.spec.ts --headed
# Screenshot will be saved to: playwright-debug-screenshot.png
```

## Important Notes

### Privacy & Security
- Never add telemetry, analytics, or external data transmission
- All processing must remain client-side
- IndexedDB is the only persistence mechanism

### Data Persistence
The Dexie database (`cgt-visualizer`) persists across sessions. Users can clear data via the UI button which calls `db.delete()`.

### CSV Parsing
PapaParse configuration:
- `header: true` - First row becomes keys
- `skipEmptyLines: true` - Ignore blank rows
- Always handle parsing errors gracefully

### FX Rate Enrichment
Three user-selectable FX sources (`src/lib/fx/providers/`):
- **HMRC Monthly Rates** (default): bundled with the app up to the last bundled month, one lazily loaded file per year in `src/lib/fx/data/hmrcMonthly/` (2021 onwards from HMRC's gov.uk CSVs; 2015-2020, which gov.uk lacks, from an archive). Later months are fetched from trade-tariff.service.gov.uk (no fallback: a failure is reported). Known typos in HMRC's files are left out. `fx_source` says which
- **HMRC Yearly Average**: annual average rates from HMRC's gov.uk CSVs, bundled in `src/lib/fx/data/hmrcYearly.json`; only a year whose December file isn't bundled yet is checked on gov.uk
- The bundled rates are built by `scripts/vendor-hmrc-rates.mjs` (never edit the data by hand). `.github/workflows/update-hmrc-rates.yml` reruns it weekly and opens a PR when gov.uk has a new month or HMRC corrected a published one
- **Daily Spot**: ECB daily reference rates via the Frankfurter API

Rates are cached in the `fx_rates` IndexedDB table keyed by `SOURCE-dateKey-currency`.

### Stock Splits
Stock splits are handled per HMRC TCGA92/S127 (share reorganisations):
- Split adjustments are the first enrichment pass (`SplitEnricher` in `src/lib/enrichment/enrichers/`)
- Pre-split quantities normalized to post-split units for CGT matching
- Original quantities preserved for audit trail
- UI displays both original and split-adjusted values with purple badges

### HMRC CGT Rules
Reference official HMRC guidance:
- CG51560 - Same-day rule (TCGA92/S105(1)) and 30-day "bed and breakfast" rule (TCGA92/S106A(5))
- CG51575 - Section 104 pooled holdings (TCGA92/S104)
- CG51700 - Share reorganisations and stock splits (TCGA92/S127)

Refer to README.md for user-facing feature status.
