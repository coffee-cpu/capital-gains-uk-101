# cgt-visualiser

UK capital gains tax on shares, calculated from your broker's CSV exports. It applies HMRC's share matching rules: same-day, 30-day ("bed and breakfast") and Section 104 pooling. It also handles foreign-currency conversion and stock splits.

It runs on your machine and never uploads your transactions. The calculation engine is the same one used by the [Capital Gains Tax Visualiser](https://cgtvisualiser.co.uk) web app.

```bash
npx cgt-visualiser calculate schwab.csv trading212.csv --tax-year 2025/26
```

Requires Node.js 22 or later.

## Commands

| Command | What it does |
|---|---|
| `calculate <files...>` | Calculate gains and losses for every tax year, or one year with `--tax-year 2025/26` |
| `detect <files...>` | Show which broker format each file is, without calculating |
| `brokers` | List supported brokers and how to export the right file from each |
| `normalize <files...> -o out.csv` | Convert exports into one Generic CSV that you can edit (fix or add rows), then pass to `calculate`. It preserves `gross_dividend` and `withholding_tax` in the row currency and omits ignored rows. A Schwab split ratio it had to work out is marked in `notes`, and `calculate` still reports it. It warns when a Schwab Stock Plan Activity row has no price and no matching Equity Awards record. It refuses files with options or short sells, which the Generic CSV format can't represent |

Generic CSV exports include an optional `execution_ref` for Trading 212, Freetrade, Coinbase and Coinbase Pro rows with a broker ID. It contains the broker prefix and the original reference. Keep it intact when editing an existing transaction and leave it blank on new rows. Treat the CSV as private. Different references keep otherwise identical fills distinct across files. Use either the original file or its conversion. Rows without IDs, including Freetrade dividends and interest, can count twice if you import both. For older conversions without references, regenerate the CSVs from the original statements when combining overlapping periods.

Run `cgt-visualiser --help` for all options:

- `--fx hmrc-monthly|hmrc-yearly|daily-spot`: the exchange rate source. The default is HMRC monthly rates.
- `--details`: for each disposal, show the matched acquisitions, the FX rate used and the Section 104 pool before and after.
- `--format text|json|csv|pdf`: the output format. The default is `text` in a terminal and `json` when the output is piped.
- `--format pdf --tax-year 2025/26 -o report.pdf`: write one tax year's PDF report, the same as the web app's Export PDF button. Add `--include-transactions` to list every transaction up to the year end.
- `--offline`: make no network requests. HMRC rates for past months and years are bundled, so they work offline; newer rates and daily rates come from the cache only.
- `--no-auto-splits`: don't fetch stock split data. Splits recorded in the broker files still apply.
- `--strict`: exit with code 3 if there are any warnings, apart from the informational notes `NO_DISPOSALS` and `IB_INFERRED_SHORT_EXPIRY`.
- `--no-cache`: don't read or write the cache (see [Privacy](#privacy)).
- `-o, --output <file>`: write the output to a file instead of stdout.
- `--verbose`: show diagnostic logging on stderr.
- `-h, --help` and `-v, --version`: show the help or the version.

Exit codes: `0` success, `1` usage error, `2` a file couldn't be read or recognised, `3` warnings with `--strict`.

## Supported brokers

For Coinbase Pro crypto swaps, supply `gbp_value` as the GBP price of one unit of the quote token. The calculator treats `total` as the net change in quote units and shares the fee equally between the disposal and the acquisition ([HMRC CRYPTO22150](https://www.gov.uk/hmrc-internal-manuals/cryptoassets-manual/crypto22150)). If the fee comes out of the tokens received, a further sale records those tokens at market value ([HMRC CRYPTO22280](https://www.gov.uk/hmrc-internal-manuals/cryptoassets-manual/crypto22280)). For a positive price, the absolute `total` must match `size × price` plus the fee on BUY or minus the fee on SELL, allowing for rounding. Recreate any older converted CSVs from the original fills.

For Interactive Brokers, use the original Transaction History CSVs. Include the opening trades for options sold or assigned during the year. Check skipped assignments against the statement before adding any missing share trades. Dividends, interest and foreign tax withholding need a readable `Gross Amount`. If an older conversion counted a dividend reversal as income, regenerate it from the original CSV.

The supported brokers are Charles Schwab (including Equity Awards), Interactive Brokers, Trading 212, Freetrade, EquatePlus, Revolut, Coinbase and Coinbase Pro, plus a Generic CSV format for anything else. Run `cgt-visualiser brokers` for export instructions.

## Privacy

The only network requests are for public reference data: HMRC or ECB exchange rates and stock split data. They never include your transactions. Fetched data is cached in `~/.cache/cgt-visualiser`. Set `CGT_VISUALISER_CACHE_DIR` to use a different directory, or pass `--no-cache` to turn the cache off.

## JSON output (`--format json`)

The output is versioned with `schemaVersion: 1`. New fields may be added within a version. Fields are only removed, renamed or changed in meaning with a new `schemaVersion`.

| Field | Contents |
|---|---|
| `rulesCheck` | The project's own check of the CGT rules and allowances against HMRC guidance and legislation (HMRC hasn't reviewed this tool): `lastCheckedOn`, and `upToDateForTaxYearsThrough`, the last tax year the check confirms. A check confirms only tax years that had ended by its date, because a Budget can still change a year that's under way. `about` explains this in one sentence |
| `options`, `inputs` | What was calculated, including each file's detected broker and transaction count |
| `taxYears[]` | One entry per year: disposals, proceeds, allowable costs, gains, losses (as a positive number), net gain, annual exempt amount and taxable gain, plus dividend and interest totals |
| `taxYears[].sa108` | The figures the SA108 "listed shares and securities" section asks for (listed shares and funds only; proceeds are gross, with selling fees in allowable costs). Fields are named rather than numbered because box numbers change between years |
| `taxYears[].sa108Sections` | One entry per SA108 section with disposals (`listed-shares`, `crypto`, `options`), with box numbers for that year where known. Options have no section or boxes: it depends on the contract |
| `taxYears[].rateChange2024` | 2024/25 only: gains and losses before and after the 30 October 2024 rate change; `chargeableGainsAfterGbp`, the post-change gains left after the year's losses and the annual exempt amount are set against them first (TCGA92/S4B); and `adjustmentRequired`, true only when that is above zero |
| `disposals[]` | One row per disposal: date, symbol, `holdingSymbol` (only when a later ticker change or option split means the holding has another name in `section104Pools[]`), split-adjusted quantity, proceeds, cost, gain or loss, matching rules used, an `incomplete` flag, and `missingFx: true` when the gain uses a missing exchange rate. `--details` adds the full audit trail |
| `section104Pools[]` | Holdings remaining after the last imported transaction |
| `warnings[]` | Warnings and informational notes, one per kind, each with a `code`, a `message`, the affected `transactionIds` and, where it names several items, `details` (one line per item, e.g. each currency with missing rates). Codes: `FX_RATE_MISSING`, `INCOMPLETE_DISPOSAL` (sales with no recorded purchase, often because the history starts too late), `SPLIT_DATA_UNAVAILABLE` (stock split data couldn't be fetched, so unrecorded splits weren't applied), `SPLIT_DATA_REJECTED` (fetched split data for a held share failed validation and wasn't applied), `SPLIT_WITHOUT_RATIO` (a broker file records a stock split without its ratio and no split data covers it, so it wasn't applied), `SPLIT_RATIO_INFERRED` (a Schwab stock split had no ratio, so it was worked out from the shares held and added), `OPTION_SPLIT_NOT_APPLIED` (an option split couldn't be tied to the contracts it replaced), `ADJUSTED_OPTION_CONTRACT` (a position was closed under an adjusted contract such as MOD1, and matched at the original contract's cost), `SYMBOLS_MATCHED_BY_ISIN` (different tickers with the same ISIN were treated as one security), `TICKER_CHANGE_APPLIED` (trades under a company's old and new tickers were treated as one holding), `IB_OPTION_HISTORY` (missing or invalid assignment quantity), `IB_INFERRED_SHORT_EXPIRY` (one note for IB sales matched to assumed worthless expiries, with the sale IDs. Check for missing purchases or closing trades if you did not write and hold these options to expiry. `--strict` ignores this note), `AMBIGUOUS_ASSET_CLASS` (a ticker has both securities and tokens, so set `asset_class` to `share` or `crypto` on all its Generic CSV trades and splits), `TICKER_ISIN_CONFLICT` (one ticker appears with different ISINs), `SKIPPED_ROWS` (rows that couldn't be read, such as a Generic CSV row with a missing date or an unrecognised type, were left out; rows are numbered as a spreadsheet shows them, with the header as row 1. Interactive Brokers bond trades are also listed here, by date and symbol: UK gilts are exempt from CGT, other bonds have to be added in a Generic CSV file), `UNKNOWN_TRANSACTION_TYPE`, `COINBASE_PRO_LEGACY_SWAP` (an older conversion may count the swap fee twice, so regenerate it from the original fills), `COINBASE_PRO_FILL_CONFLICT` (one trade ID has conflicting amounts and may be counted twice), `OVERLAPPING_ROWS_REMOVED` (rows repeated in another file from the same broker were counted once), `SPLIT_RATIO_CONFLICT` (two records of the same stock split gave different ratios; the earliest was used), `INCOMPLETE_STOCK_PLAN` (Schwab Stock Plan Activity rows with no price; the Equity Awards export has them), `NO_DISPOSALS` (purchases but no sales; `--strict` ignores it), `DUPLICATE_FILE`, `TAX_YEAR_NOT_FOUND`. With `--tax-year`, `FX_RATE_MISSING` and `UNKNOWN_TRANSACTION_TYPE` still cover every year, because an earlier problem changes the Section 104 pool cost used later |

All amounts are in GBP and rounded to the penny.

## Disclaimer

This is not tax advice. Figures are calculated from HMRC guidance and may be wrong or incomplete. Check them, for example by loading the same files in the [web app](https://cgtvisualiser.co.uk), and consult HMRC helpsheet [HS284](https://www.gov.uk/government/publications/shares-and-capital-gains-tax-hs284-self-assessment-helpsheet) or a qualified adviser before filing.

## License

MIT
