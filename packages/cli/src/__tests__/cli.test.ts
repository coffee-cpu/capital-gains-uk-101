// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { main, CliIO } from '../cli'
import { calculate } from '../commands/calculate'
import { normalize } from '../commands/normalize'
import { CliError } from '../meta'
import { readInputFiles } from '../inputs'
import { money, CalculateReport } from '../report'
import { createFileCacheBackends } from '../fileCache'
import { importCSVText, createFileId } from '../../../../src/lib/import'
import { runPipeline } from '../../../../src/lib/pipeline'
import {
  createMemoryCacheBackends,
  setCacheBackends,
  FXRate,
  RecordCache,
} from '../../../../src/lib/cache'
import { getEnabledBrokerDefinitions } from '../../../../src/config/brokers'

const REPO_ROOT = join(__dirname, '../../../..')
const FIXTURES = join(REPO_ROOT, 'e2e/fixtures')
const fixture = (name: string) => join(FIXTURES, name)

const CONSTANT_RATE_SOURCE = 'HMRC Monthly Exchange Rates (gov.uk)'

/** FX cache that answers every lookup with the same rate, so no network is needed */
class ConstantRateCache implements RecordCache<string, FXRate> {
  async get(key: string): Promise<FXRate> {
    return { id: key, date: '', currency: '', rate: 1.25, source: CONSTANT_RATE_SOURCE }
  }
  async put(): Promise<void> {}
  async bulkPut(): Promise<void> {}
}

function useConstantRates() {
  setCacheBackends({ ...createMemoryCacheBackends(), fxRates: new ConstantRateCache() })
}

interface RunResult {
  code: number
  stdout: string
  stderr: string
}

async function run(args: string[], isTTY = false): Promise<RunResult> {
  let stdout = ''
  let stderr = ''
  const io: CliIO = {
    stdout: text => { stdout += text },
    stderr: text => { stderr += text },
    isTTY,
  }
  const code = await main(args, io)
  return { code, stdout, stderr }
}

const OFFLINE = ['--no-auto-splits', '--no-cache', '--offline']

describe('cgt-visualiser CLI', () => {
  let fetchSpy: ReturnType<typeof vi.fn>
  let tmp: string

  beforeEach(() => {
    // Fail loudly if anything tries to reach the network
    fetchSpy = vi.fn(() => Promise.reject(new Error('network not allowed in tests')))
    vi.stubGlobal('fetch', fetchSpy)
    tmp = mkdtempSync(join(tmpdir(), 'cgt-cli-'))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    setCacheBackends(createMemoryCacheBackends())
    rmSync(tmp, { recursive: true, force: true })
  })

  describe('calculate', () => {
    it('warns in strict mode even when an unlabelled sale has a matching share purchase', async () => {
      const file = join(tmp, 'mixed.csv')
      writeFileSync(file, [
        'date,type,symbol,currency,quantity,price,total,fee,asset_class',
        '2024-05-01,BUY,ETH,GBP,1,10,10,0,share',
        '2024-05-02,BUY,ETH,GBP,1,2000,2000,0,crypto',
        '2024-07-01,SELL,ETH,GBP,1,15,15,0,',
      ].join('\n'))
      const { code, stdout } = await run(['calculate', file, '--strict', ...OFFLINE])
      expect(code).toBe(3)
      expect(JSON.parse(stdout).warnings).toMatchObject([
        { code: 'AMBIGUOUS_ASSET_CLASS', message: expect.stringContaining('asset_class') },
      ])
    })

    it('reproduces HMRC HS284 example 3 (net gain £629.67 in 2024/25)', async () => {
      const { code, stdout } = await run(['calculate', fixture('hmrc-hs284-example3.csv'), '--tax-year', '2024/25', ...OFFLINE])
      const report: CalculateReport = JSON.parse(stdout)

      expect(code).toBe(0)
      expect(report.schemaVersion).toBe(1)
      expect(report.taxYears).toHaveLength(1)
      expect(report.taxYears[0]).toMatchObject({
        taxYear: '2024/25',
        disposals: 2,
        netGainOrLossGbp: 629.67,
        sa108: { numberOfDisposals: 2, gainsBeforeLossesGbp: 629.67, lossesGbp: 0 },
      })
      expect(report.taxYears[0].rateChange2024).toBeDefined()
      expect(report.disposals.every(d => d.rules.includes('section-104'))).toBe(true)
      expect(report.warnings).toEqual([])
      expect(fetchSpy).not.toHaveBeenCalled()
    })

    it('reports 30-day and pool matches with --details (HS284 example 2)', async () => {
      const { stdout } = await run(['calculate', fixture('hmrc-hs284-example2.csv'), '--tax-year', '2025/26', '--details', ...OFFLINE])
      const report: CalculateReport = JSON.parse(stdout)
      const disposal = report.disposals.find(d => d.symbol === 'MESOPOTAMIA' && d.date === '2025-08-30')!

      expect(report.taxYears[0].netGainOrLossGbp).toBe(1650)
      expect(disposal.rules).toEqual(expect.arrayContaining(['30-day', 'section-104']))
      const thirtyDay = disposal.details!.matches.find(m => m.rule === '30-day')!
      expect(thirtyDay.acquisitions).toEqual([
        expect.objectContaining({ date: '2025-09-11', quantity: 500, costGbp: 850 }),
      ])
      expect(disposal.details!.matches.find(m => m.rule === 'section-104')).toMatchObject({ quantity: 3500 })
      expect(disposal.details!.section104Pool!.before.quantity - disposal.details!.section104Pool!.after.quantity).toBe(3500)
    })

    it('omits details unless --details is passed', async () => {
      const { stdout } = await run(['calculate', fixture('hmrc-hs284-example3.csv'), ...OFFLINE])
      const report: CalculateReport = JSON.parse(stdout)

      expect(report.disposals.length).toBeGreaterThan(0)
      expect(report.disposals.every(d => d.details === undefined)).toBe(true)
    })

    it('defaults to text in a terminal and supports csv', async () => {
      const text = await run(['calculate', fixture('hmrc-hs284-example3.csv'), ...OFFLINE], true)
      const csv = await run(['calculate', fixture('hmrc-hs284-example3.csv'), '--format', 'csv', ...OFFLINE])

      expect(text.stdout).toContain('Tax year 2024/25')
      expect(text.stdout).toContain('£629.67')
      expect(text.stdout).toContain('Not tax advice')
      expect(csv.stdout.split('\n')[0]).toBe('date,tax_year,symbol,quantity,proceeds_gbp,allowable_costs_gbp,gain_or_loss_gbp,rules,incomplete,transaction_id')
      expect(csv.stdout.trim().split('\n')).toHaveLength(3)
    })

    it('writes the same PDF report as the web app with --format pdf', async () => {
      const out = join(tmp, 'report.pdf')
      const args = ['calculate', fixture('hmrc-hs284-example3.csv'), '--tax-year', '2024/25', '--format', 'pdf', ...OFFLINE]

      const { code, stdout, stderr } = await run([...args, '-o', out])
      const pdf = readFileSync(out)

      expect(code).toBe(0)
      expect(stdout).toBe('')
      expect(stderr).toContain(`Wrote the 2024/25 report to ${out}`)
      expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
      expect(pdf.length).toBeGreaterThan(2000)
      expect(pdf.toString('latin1')).toContain('+IBMPlexMono-Regular')

      const withTransactions = join(tmp, 'with-transactions.pdf')
      await run([...args, '-o', withTransactions, '--include-transactions'])
      expect(readFileSync(withTransactions).length).toBeGreaterThan(pdf.length)
    })

    it('needs --tax-year and -o for --format pdf, and names the years with data', async () => {
      const file = fixture('hmrc-hs284-example3.csv')

      const missing = await run(['calculate', file, '--format', 'pdf', '-o', join(tmp, 'r.pdf'), ...OFFLINE])
      expect(missing.code).toBe(1)
      expect(missing.stderr).toContain('--format pdf needs --tax-year')

      const noData = await run(['calculate', file, '--format', 'pdf', '--tax-year', '2010/11', '-o', join(tmp, 'r.pdf'), ...OFFLINE])
      expect(noData.code).toBe(1)
      expect(noData.stderr).toContain('Tax years with data: 2016/17, 2019/20, 2024/25')
    })

    it('notes a history with no sales, which --strict does not count', async () => {
      const file = join(tmp, 'buy-only.csv')
      writeFileSync(file, 'date,type,symbol,currency,quantity,price,total,fee\n2024-06-03,BUY,VOD,GBP,100,0.70,70,0\n')

      const strict = await run(['calculate', file, '--strict', ...OFFLINE])
      const report: CalculateReport = JSON.parse(strict.stdout)

      expect(report.warnings.map(w => w.code)).toEqual(['NO_DISPOSALS'])
      expect(strict.code).toBe(0)
    })

    it('groups inferred IB expiries into one non-strict note in the year of sale', async () => {
      const file = fixture('ib-written-options.csv')
      const args = ['calculate', file, '--tax-year', '2024/25', '--strict', ...OFFLINE]
      const { code, stdout } = await run(args)
      const report: CalculateReport = JSON.parse(stdout)
      expect(code).toBe(0)
      expect(report.taxYears[0].netGainOrLossGbp).toBe(600)
      expect(report.warnings).toMatchObject([{ code: 'IB_INFERRED_SHORT_EXPIRY' }])
      expect(report.warnings[0].transactionIds).toHaveLength(2)
      expect(report.warnings[0].details).toBeUndefined()
      const text = await run([...args, '--format', 'text'])
      expect(text.stdout).toContain('Notes')
      expect(text.stdout).not.toContain('Warnings')
      expect(text.stdout).toContain('earlier purchase')
      expect((await run([...args, '--format', 'csv'])).stderr).toContain('note [IB_INFERRED_SHORT_EXPIRY]')

      // Both options expired in 2025/26, but the sales were in 2024/25.
      const later = await run(['calculate', file, '--tax-year', '2025/26', '--strict', ...OFFLINE])
      expect(later.code).toBe(0)
      expect(JSON.parse(later.stdout).warnings).toEqual([])
    })

    it('still fails strict mode for a missing IB assignment quantity alongside an expiry note', async () => {
      // An isolated assignment has no disposal to trigger INCOMPLETE_DISPOSAL.
      const file = join(tmp, 'assignment.csv')
      const history = readFileSync(fixture('ib-written-options.csv'), 'utf8')
      writeFileSync(file, history.trimEnd() + '\nTransaction History,Data,2024-06-01,U123,Call,Assignment,XYZ   241220C00580000,,2,-58000,0,-58000')
      const mixed = await run(['calculate', file, '--strict', ...OFFLINE])
      expect(mixed.code).toBe(3)
      expect(JSON.parse(mixed.stdout).warnings).toMatchObject([
        { code: 'IB_OPTION_HISTORY' }, { code: 'IB_INFERRED_SHORT_EXPIRY' },
      ])
    })

    it('warns about incomplete disposals and exits 3 with --strict', async () => {
      const file = join(tmp, 'sell-only.csv')
      writeFileSync(file, 'date,type,symbol,currency,quantity,price,total,fee\n2024-06-03,SELL,VOD,GBP,100,0.70,70,0\n')

      const lenient = await run(['calculate', file, ...OFFLINE])
      const strict = await run(['calculate', file, '--strict', ...OFFLINE])
      const report: CalculateReport = JSON.parse(lenient.stdout)

      expect(lenient.code).toBe(0)
      expect(strict.code).toBe(3)
      expect(report.disposals[0].incomplete).toBe(true)
      expect(report.warnings.map(w => w.code)).toContain('INCOMPLETE_DISPOSAL')
    })

    it('converts with the bundled HMRC rates when offline', async () => {
      const { code, stdout } = await run(['calculate', fixture('schwab-sample.csv'), ...OFFLINE])
      const report: CalculateReport = JSON.parse(stdout)

      expect(code).toBe(0)
      expect(report.warnings.map(w => w.code)).not.toContain('FX_RATE_MISSING')
      expect(report.options.fxSourceName).toBe('HMRC Monthly Exchange Rates (gov.uk)')
      expect(fetchSpy).not.toHaveBeenCalled()
    })

    it('reports missing FX rates instead of failing when offline', async () => {
      // A month after the bundled rates, which would need gov.uk
      const file = join(tmp, 'later.csv')
      writeFileSync(file, [
        'date,type,symbol,currency,quantity,price,total,fee',
        '2099-01-02,BUY,AAPL,USD,10,100,1000,0',
        '2099-02-03,SELL,AAPL,USD,10,150,1500,0',
      ].join('\n'))

      const { code, stdout } = await run(['calculate', file, ...OFFLINE])
      const report: CalculateReport = JSON.parse(stdout)
      const fxWarning = report.warnings.find(w => w.code === 'FX_RATE_MISSING')!

      expect(code).toBe(0)
      expect(fxWarning.message).toContain('Failed to fetch exchange rates for 2 transactions')
      expect(fxWarning.details).toEqual([expect.stringMatching(/^USD: 2 transactions \(first error: /)])
      expect(fxWarning.transactionIds!.length).toBe(2)
      expect(fetchSpy).not.toHaveBeenCalled()

      // Text output puts the detail lines on their own lines under the message
      const text = (await run(['calculate', file, '--format', 'text', ...OFFLINE])).stdout.split('\n')
      const at = text.findIndex(line => line.startsWith('  ! [FX_RATE_MISSING] Failed to fetch exchange rates for 2 transactions'))
      expect(text[at]).not.toContain('USD: 2 transactions')
      expect(text[at + 1]).toMatch(/^ {6}USD: 2 transactions \(first error: /)

      // So does the CSV format's warning on stderr
      const csv = (await run(['calculate', file, '--format', 'csv', ...OFFLINE])).stderr.split('\n')
      const csvAt = csv.findIndex(line => line.startsWith('warning [FX_RATE_MISSING]: Failed to fetch exchange rates'))
      expect(csv[csvAt + 1]).toMatch(/^ {4}USD: 2 transactions \(first error: /)
    })

    it('keeps same-name, same-size files with different trades and skips renamed copies', async () => {
      const paths = ['ABC', 'XYZ'].map(symbol => {
        mkdirSync(join(tmp, symbol))
        const path = join(tmp, symbol, 'trades.csv')
        writeFileSync(path, [
          'date,type,symbol,currency,quantity,price,total,fee',
          `2024-05-01,BUY,${symbol},GBP,10,10,100,0`,
          `2024-07-01,SELL,${symbol},GBP,10,15,150,0`,
        ].join('\n'))
        return path
      })
      const copy = join(tmp, 'copy.csv')
      writeFileSync(copy, readFileSync(paths[0]))
      const files = await readInputFiles([...paths, copy])
      expect(normalize(files)).toMatchObject({ transactions: 4, skippedFiles: [copy] })
      const { stdout } = await run(['calculate', ...paths, copy, ...OFFLINE])
      const report: CalculateReport = JSON.parse(stdout)
      expect(report.inputs).toHaveLength(2)
      expect(report.taxYears[0]).toMatchObject({ disposals: 2, netGainOrLossGbp: 100 })
      expect(report.warnings).toMatchObject([{ code: 'DUPLICATE_FILE', message: expect.stringContaining('copy.csv') }])
    })

    it('never reports an option premium as a single share in Generic CSV', async () => {
      const file = join(tmp, 'generic-options.csv')
      const lines = [
        'date,type,symbol,currency,quantity,price,total,fee',
        '2024-05-05,OPTIONS_BUY_TO_OPEN,GLD,GBP,1,1,100,0',
        '2024-07-05,OPTIONS_SELL_TO_CLOSE,GLD,GBP,1,3,300,0',
      ]
      writeFileSync(file, lines.join('\n'))
      const rejected = await run(['calculate', file, ...OFFLINE])
      expect(rejected.code).toBe(2)
      expect(rejected.stderr).toContain('original broker')

      writeFileSync(file, [...lines, '2024-05-01,BUY,VOD,GBP,1,10,10,0', '2024-07-01,SELL,VOD,GBP,1,15,15,0'].join('\n'))
      const { code, stdout } = await run(['calculate', file, '--strict', ...OFFLINE])
      const report: CalculateReport = JSON.parse(stdout)
      expect(code).toBe(3)
      expect(report.taxYears[0].netGainOrLossGbp).toBe(5)
      expect(report.warnings).toMatchObject([{ code: 'SKIPPED_ROWS' }])
    })

    it('skips a file passed twice, as the web app does', async () => {
      const { stdout } = await run(['calculate', fixture('hmrc-hs284-example3.csv'), fixture('hmrc-hs284-example3.csv'), ...OFFLINE])
      const report: CalculateReport = JSON.parse(stdout)

      expect(report.inputs).toHaveLength(1)
      expect(report.warnings.map(w => w.code)).toContain('DUPLICATE_FILE')
      expect(report.taxYears.find(y => y.taxYear === '2024/25')!.netGainOrLossGbp).toBe(629.67)
    })

    it('reports a missing Coinbase acquisition without discarding the sale', async () => {
      const file = join(tmp, 'coinbase.csv')
      writeFileSync(file, [
        'ID,Timestamp,Transaction Type,Asset,Quantity Transacted,Price Currency,Price at Transaction,Subtotal,Total (inclusive of fees and/or spread),Fees and/or Spread,Notes',
        '1,2024-05-11 10:30:00 UTC,Buy,ETH,10,GBP,£10,100,100,0,',
        '2,2024-08-11 10:30:00 UTC,Convert,ETH,-10,GBP,15,-150,-150,0,Converted 10 ETH to 1.2.3 BTC',
      ].join('\n'))

      const { code, stdout } = await run(['calculate', file, '--strict', ...OFFLINE])
      const report: CalculateReport = JSON.parse(stdout)
      expect(code).toBe(3)
      expect(report.taxYears[0]).toMatchObject({ disposals: 1, netGainOrLossGbp: 50 })
      expect(report.warnings).toMatchObject([{ code: 'SKIPPED_ROWS', message: expect.stringContaining('sale kept, purchase omitted') }])
      expect(report.warnings[0].message).not.toContain('was left out')

      const mixed = readFileSync(file, 'utf8') + '\n3,2024-08-12 10:30:00 UTC,Buy,ETH,10,GBP,£1O,100,100,0,'
      writeFileSync(file, mixed)
      const headline = '1 row skipped and 1 row partially imported'
      const result = await run(['calculate', file, '--strict', ...OFFLINE])
      expect(JSON.parse(result.stdout).warnings[0].message).toContain(headline)
      expect((await run(['detect', file, '--format', 'text'])).stdout).toContain(headline)
      expect((await run(['normalize', file, '-o', join(tmp, 'mixed.csv')])).stderr).toContain(headline)
    })

    it('preserves distinct fills across separate conversions and recognises the original files', async () => {
      const header = 'portfolio,trade id,product,side,created at,size,size unit,price,fee,total,price/fee/total unit\n'
      const first = join(tmp, 'first.csv')
      const second = join(tmp, 'second.csv')
      const a = join(tmp, 'a.csv')
      const b = join(tmp, 'b.csv')
      const purchase = 'default,1,LINK-GBP,BUY,2024-05-11T10:00:00Z,10,LINK,5,0,-50,GBP\n'
      writeFileSync(first, header + purchase)
      writeFileSync(second, header + purchase.replace('default,1', 'default,2') +
        'default,3,LINK-GBP,SELL,2024-09-11T10:00:00Z,20,LINK,10,0,200,GBP\n')
      expect((await run(['normalize', first, '-o', a])).code).toBe(0)
      expect((await run(['normalize', second, '-o', b])).code).toBe(0)

      for (const files of [[a, b], [b, a], [first, b], [a, b, first], [second, first, b, a]]) {
        const { code, stdout } = await run(['calculate', ...files, ...OFFLINE, '--strict'])
        const report: CalculateReport = JSON.parse(stdout)
        expect(report.taxYears[0].netGainOrLossGbp).toBe(100)
        expect(report.warnings.map(w => w.code)).toEqual(files.length > 2 ? ['OVERLAPPING_ROWS_REMOVED'] : [])
        expect(code).toBe(files.length > 2 ? 3 : 0)
      }
    })

    it('counts distinct Coinbase Pro fills at the same price in one file or several', async () => {
      const header = 'portfolio,trade id,product,side,created at,size,size unit,price,fee,total,price/fee/total unit\n'
      const first = 'default,12345,XRP-GBP,BUY,2024-05-14T10:42:20.072Z,100,XRP,1,0,-100,GBP\n'
      const second = 'default,12346,XRP-GBP,BUY,2024-05-14T10:42:20.075Z,100,XRP,1,0,-100,GBP\n'
      const sale = 'default,12347,XRP-GBP,SELL,2024-07-16T10:42:21.101Z,200,XRP,2,0,400,GBP\n'
      const a = join(tmp, 'a.csv')
      const b = join(tmp, 'b.csv')
      const all = join(tmp, 'all.csv')
      writeFileSync(a, header + first)
      writeFileSync(b, header + second + sale)
      writeFileSync(all, header + first + second + sale)

      for (const files of [[all], [a, b], [b, a]]) {
        const { code, stdout } = await run(['calculate', ...files, '--strict', ...OFFLINE])
        const report: CalculateReport = JSON.parse(stdout)
        expect(report.taxYears[0]).toMatchObject({ disposals: 1, netGainOrLossGbp: 200 })
        expect(report.warnings).toEqual([])
        expect(code).toBe(0)
      }
    })

    it.each([
      ['BUY', 'ETH', 11, -11, 'LINK', 10, 45],
      ['SELL', 'LINK', 10, 9, 'ETH', 9, 40],
    ] as const)('deducts one fee on a Coinbase Pro %s swap through final liquidation', async (side, start, units, total, end, received, gain) => {
      const file = join(tmp, 'swap.csv')
      const output = join(tmp, 'converted.csv')
      writeFileSync(file, [
        'portfolio,trade id,product,side,created at,size,size unit,price,fee,total,price/fee/total unit,gbp_value',
        `default,1,${start}-GBP,BUY,2024-05-11T11:00:00Z,${units},${start},5,0,-${units * 5},GBP,`,
        `default,2,LINK-ETH,${side},2024-07-11T11:00:00Z,10,LINK,1,1,${total},ETH,10`,
        `default,3,${end}-GBP,SELL,2024-09-11T11:00:00Z,${received},${end},10,0,${received * 10},GBP,`,
      ].join('\n'))

      expect((await run(['normalize', file, '-o', output])).code).toBe(0)
      for (const input of [file, output]) {
        const { code, stdout } = await run(['calculate', input, '--strict', ...OFFLINE])
        const report: CalculateReport = JSON.parse(stdout)
        expect(code).toBe(0)
        expect(report.warnings).toEqual([])
        // All units sold. The gain is the GBP received less the GBP paid.
        expect(report.taxYears[0].netGainOrLossGbp).toBe(gain)
      }
    })

    it('fails strict mode when overlapping Coinbase Pro fills use conflicting valuations', async () => {
      const files = ['10', '11'].map(rate => {
        const file = join(tmp, 'rate-' + rate + '.csv')
        writeFileSync(file, [
          'portfolio,trade id,product,side,created at,size,size unit,price,fee,total,price/fee/total unit,gbp_value',
          'default,17,LINK-ETH,SELL,2024-07-11T11:00:00Z,10,LINK,1,1,9,ETH,' + rate,
        ].join('\n'))
        return file
      })
      const start = join(tmp, 'holdings.csv')
      writeFileSync(start, [
        'portfolio,trade id,product,side,created at,size,size unit,price,fee,total,price/fee/total unit',
        'default,1,LINK-GBP,BUY,2024-05-01T11:00:00Z,20,LINK,5,0,-100,GBP',
      ].join('\n'))
      const { code, stdout } = await run(['calculate', start, ...files, '--strict', ...OFFLINE])
      const report: CalculateReport = JSON.parse(stdout)
      expect(code).toBe(3)
      expect(report.warnings).toMatchObject([{ code: 'COINBASE_PRO_FILL_CONFLICT', details: ['LINK-ETH:17'] }])
    })

    it('warns in strict mode for a Generic CSV converted before the Coinbase Pro fee correction', async () => {
      const file = join(tmp, 'old-conversion.csv')
      writeFileSync(file, [
        'date,type,symbol,currency,quantity,price,total,fee,notes,asset_class',
        '2024-05-11,BUY,LINK,GBP,10,5,50,0,Trade ID: 1,crypto',
        '2024-07-11,SELL,LINK,GBP,10,9,90,10,[Crypto-to-Crypto Disposal] Trade ID: 2,crypto',
        '2024-07-11,BUY,ETH,GBP,9,10,90,0,[Crypto-to-Crypto Acquisition] Trade ID: 2,crypto',
        '2024-09-11,SELL,ETH,GBP,9,10,90,0,Trade ID: 3,crypto',
      ].join('\n'))
      const { code, stdout } = await run(['calculate', file, '--strict', ...OFFLINE])
      const report: CalculateReport = JSON.parse(stdout)
      expect(code).toBe(3)
      expect(report.warnings).toMatchObject([{
        code: 'COINBASE_PRO_LEGACY_SWAP', message: expect.stringContaining('original Coinbase Pro'),
      }])
      // Do not guess the original fill or rewrite the old user data.
      expect(report.taxYears[0].netGainOrLossGbp).toBe(30)
    })

    it('warns when rows repeated across overlapping files are counted once', async () => {
      const header = 'date,type,symbol,currency,quantity,price,total,fee\n'
      const buy = '2024-05-01,BUY,VOD,GBP,100,1.00,100,0\n'
      const sell = '2024-06-03,SELL,VOD,GBP,100,1.50,150,0\n'
      const year = join(tmp, 'vod-2024.csv')
      const all = join(tmp, 'vod-all.csv')
      writeFileSync(year, header + buy)
      writeFileSync(all, header + buy + sell)

      const { stdout } = await run(['calculate', year, all, ...OFFLINE])
      const report: CalculateReport = JSON.parse(stdout)
      const warning = report.warnings.find(w => w.code === 'OVERLAPPING_ROWS_REMOVED')!

      expect(warning.transactionIds).toHaveLength(1)
      // Files are named as given on the command line, not by internal file ID
      expect(warning.details![0]).toMatch(/vod-(2024|all)\.csv overlaps \S*vod-(2024|all)\.csv: 1 row, 2024-05-01/)
      expect(warning.message).not.toContain('_csv-')
      expect(report.taxYears.find(y => y.taxYear === '2024/25')!.netGainOrLossGbp).toBe(50)
    })

    it('reports a zero split ratio without erasing earlier disposals', async () => {
      const file = join(tmp, 'zero-split.csv')
      writeFileSync(file, [
        'date,type,symbol,currency,quantity,price,total,fee,split_ratio',
        '2024-05-01,BUY,ABC,GBP,10,10,100,0,',
        '2024-07-01,SELL,ABC,GBP,10,15,150,0,',
        '2024-08-01,STOCK_SPLIT,ABC,GBP,,,,,0:1',
      ].join('\n'))

      const { code, stdout } = await run(['calculate', file, '--strict', ...OFFLINE])
      const report: CalculateReport = JSON.parse(stdout)
      expect(report.taxYears[0]).toMatchObject({ disposals: 1, netGainOrLossGbp: 50 })
      expect(report.warnings.map(w => w.code)).toContain('SPLIT_WITHOUT_RATIO')
      expect(code).toBe(3)
    })

    it('warns when stock split records disagree on the ratio', async () => {
      const file = join(tmp, 'splits.csv')
      writeFileSync(file, [
        'date,type,symbol,currency,quantity,price,total,fee,split_ratio',
        '2024-01-10,BUY,NVDA,GBP,1,500,500,0,',
        '2024-06-10,STOCK_SPLIT,NVDA,GBP,,,,,10:1',
        '2024-06-12,STOCK_SPLIT,NVDA,GBP,,,,,2:1',
      ].join('\n') + '\n')

      const { stdout } = await run(['calculate', file, ...OFFLINE])
      const warning = (JSON.parse(stdout) as CalculateReport).warnings.find(w => w.code === 'SPLIT_RATIO_CONFLICT')!

      expect(warning.message).toContain('used 10:1')
      expect(warning.transactionIds).toHaveLength(2)
    })

    it('warns when stock split data is unavailable, and exits 3 with --strict', async () => {
      const args = ['calculate', fixture('hmrc-hs284-example3.csv'), '--offline', '--no-cache']

      const { code, stdout } = await run(args)
      const strict = await run([...args, '--strict'])
      const warning = (JSON.parse(stdout) as CalculateReport).warnings.find(w => w.code === 'SPLIT_DATA_UNAVAILABLE')

      expect(code).toBe(0)
      expect(strict.code).toBe(3)
      expect(warning!.message).toContain('2016')
      expect(warning!.message).toContain('--offline')
    })

    it('warns about rows it could not read, and exits 3 with --strict', async () => {
      const file = join(tmp, 'typo.csv')
      writeFileSync(file, 'date,type,symbol,currency,quantity,price,total,fee\n2024-01-02,BUY,VOD,GBP,100,1,100,0\n2024-06-03,SEL,VOD,GBP,100,2,200,0\n')

      const { code, stdout } = await run(['calculate', file, ...OFFLINE])
      const strict = await run(['calculate', file, '--strict', ...OFFLINE])
      const warning = (JSON.parse(stdout) as CalculateReport).warnings.find(w => w.code === 'SKIPPED_ROWS')

      expect(code).toBe(0)
      expect(strict.code).toBe(3)
      expect(warning!.message).toContain('row 3: unrecognised type "SEL"')
    })

    it('fails strict mode instead of reading a numeric prefix as dividend or interest income', async () => {
      const file = join(tmp, 'income.csv')
      writeFileSync(file, [
        'date,type,symbol,currency,quantity,price,total,fee',
        '2024-05-01,BUY,XYZ,GBP,10,5,50,0',
        '2024-06-01,DIVIDEND,XYZ,GBP,,,£1O0,',
        '2024-06-01,INTEREST,XYZ,GBP,,,5x,',
        '2024-06-02,DIVIDEND,XYZ,GBP,,,10,',
        '2024-07-01,SELL,XYZ,GBP,10,7,70,0',
      ].join('\n'))
      const { code, stdout } = await run(['calculate', file, '--strict', ...OFFLINE])
      const report: CalculateReport = JSON.parse(stdout)
      expect(code).toBe(3)
      expect(report.warnings).toMatchObject([{ code: 'SKIPPED_ROWS' }])
      expect(report.taxYears[0]).toMatchObject({ dividends: { grossGbp: 10 }, interest: { grossGbp: 0 } })
    })

    it('fails strict mode for a truncated Schwab option premium', async () => {
      const file = join(tmp, 'options.csv')
      writeFileSync(file, [
        'Date,Action,Symbol,Description,Quantity,Price,Fees & Comm,Amount',
        '05/11/2024,Buy to Open,ABC 06/20/2025 100.00 C,Call,1,$1O.00,$0.65,-$1000.65',
        '07/20/2024,Sell to Close,ABC 06/20/2025 100.00 C,Call,1,$12.00,$0.65,$1199.35',
      ].join('\n'))
      const { code, stdout } = await run(['calculate', file, ...OFFLINE, '--strict'])
      const report: CalculateReport = JSON.parse(stdout)
      expect(code).toBe(3)
      expect(report.warnings.find(w => w.code === 'SKIPPED_ROWS')?.message).toMatch(/row 2:.*price/i)
    })

    it('fails strict mode for a malformed IB gross amount used to derive the price', async () => {
      const file = join(tmp, 'ib.csv')
      writeFileSync(file, [
        'Statement,Header,Field Name,Field Value',
        'Statement,Data,Title,Transaction History',
        'Summary,Header,Field Name,Field Value',
        'Summary,Data,Base Currency,GBP',
        'Transaction History,Header,Date,Account,Description,Transaction Type,Symbol,Quantity,Price,Gross Amount ,Commission,Net Amount',
        'Transaction History,Data,2024-05-16,U123,Example,Buy,ABC,10,10,-1O0,0,-100',
        'Transaction History,Data,2024-07-16,U123,Example,Sell,ABC,-10,15,150,-,150',
      ].join('\n'))

      const { code, stdout } = await run(['calculate', file, '--strict', ...OFFLINE])
      const report: CalculateReport = JSON.parse(stdout)
      expect(code).toBe(3)
      expect(report.inputs[0].transactions).toBe(1)
      expect(report.warnings.find(w => w.code === 'SKIPPED_ROWS')?.message).toContain('Gross Amount')
    })

    it('nets IB dividend reversals and reports unreadable income in strict mode', async () => {
      const file = join(tmp, 'ib-income.csv')
      writeFileSync(file, [
        'Statement,Header,Field Name,Field Value',
        'Statement,Data,Title,Transaction History',
        'Summary,Header,Field Name,Field Value',
        'Summary,Data,Base Currency,GBP',
        'Transaction History,Header,Date,Account,Description,Transaction Type,Symbol,Quantity,Price,Gross Amount ,Commission,Net Amount',
        'Transaction History,Data,2024-06-01,U123,Payment,Dividend,ABC,-,-,100,-,85',
        'Transaction History,Data,2024-06-02,U123,Reversal,Dividend,ABC,-,-,-100,-,-85',
        'Transaction History,Data,2024-06-03,U123,Correction,Dividend,ABC,-,-,50,-,45',
        'Transaction History,Data,2024-06-04,U123,Broken,Dividend,ABC,-,-,100,-,8S',
        'Transaction History,Data,2024-06-05,U123,Broken,Credit Interest,-,-,-,1O0,-,100',
      ].join('\n'))
      const { code, stdout } = await run(['calculate', file, '--strict', ...OFFLINE])
      const report: CalculateReport = JSON.parse(stdout)
      expect(code).toBe(3)
      expect(report.inputs[0].transactions).toBe(3)
      expect(report.taxYears[0].dividends).toMatchObject({ grossGbp: 50, withholdingTaxGbp: 5, netGbp: 45 })
      expect(report.taxYears[0].interest.grossGbp).toBe(0)
      const message = report.warnings.find(w => w.code === 'SKIPPED_ROWS')?.message
      expect(message).toContain('Net Amount')
      expect(message).toContain('Gross Amount')
    })

    it('fails strict mode for a Schwab price with a numeric prefix', async () => {
      const file = join(tmp, 'schwab.csv')
      writeFileSync(file, [
        'Date,Action,Symbol,Description,Quantity,Price,Fees & Comm,Amount',
        '05/01/2024,Buy,ABC,ABC,10,$1O,$0,-$100',
        '07/01/2024,Sell,ABC,ABC,10,$15,$0,$150',
      ].join('\n'))

      const { code, stdout } = await run(['calculate', file, '--strict', ...OFFLINE])
      const report: CalculateReport = JSON.parse(stdout)
      expect(code).toBe(3)
      expect(report.warnings.find(w => w.code === 'SKIPPED_ROWS')?.message).toContain('row 2: BUY requires a non-negative price')
      expect(report.taxYears[0]).toMatchObject({ incompleteDisposals: 1, netGainOrLossGbp: 0 })
    })

    it('does not turn a blank purchase price into a zero-cost acquisition', async () => {
      const file = join(tmp, 'missing-price.csv')
      writeFileSync(file, [
        'date,type,symbol,currency,quantity,price,total,fee',
        '2024-05-01,BUY,ABC,GBP,10,,100,0',
        '2024-07-01,SELL,ABC,GBP,10,15,150,0',
      ].join('\n'))

      const { code, stdout } = await run(['calculate', file, '--strict', ...OFFLINE])
      const report: CalculateReport = JSON.parse(stdout)
      expect(code).toBe(3)
      expect(report.warnings.find(w => w.code === 'SKIPPED_ROWS')?.message).toContain('row 2: BUY requires a non-negative price')
      expect(report.taxYears[0]).toMatchObject({ incompleteDisposals: 1, netGainOrLossGbp: 0 })
    })

    it('warns when the requested tax year has no transactions', async () => {
      const { stdout } = await run(['calculate', fixture('hmrc-hs284-example3.csv'), '--tax-year', '2010/11', ...OFFLINE])
      const report: CalculateReport = JSON.parse(stdout)

      expect(report.taxYears).toEqual([])
      expect(report.warnings.map(w => w.code)).toEqual(['TAX_YEAR_NOT_FOUND'])
    })
  })

  describe('parity with the web app pipeline', () => {
    // Every fixture, with a fixed FX rate so USD files need no network
    const fixtures = readdirSync(FIXTURES).filter(f => f.endsWith('.csv'))

    it.each(fixtures)('%s gives the same totals as runPipeline', async name => {
      useConstantRates()
      const [file] = await readInputFiles([fixture(name)])
      const options = { taxYear: null, fxSource: 'HMRC_MONTHLY' as const, autoSplits: false, offline: true, details: false }

      const report = await calculate([file], options)
      const { transactions } = importCSVText(file.text, file.fileId)
      const expected = await runPipeline(transactions, { autoSplits: false })

      expect(report.taxYears.map(y => [y.taxYear, y.disposals, y.proceedsGbp, y.allowableCostsGbp, y.netGainOrLossGbp, y.taxableGainGbp]))
        .toEqual([...expected!.taxYearSummaries]
          .sort((a, b) => a.startDate.localeCompare(b.startDate))
          .map(s => [s.taxYear, s.totalDisposals, money(s.totalProceedsGbp), money(s.totalAllowableCostsGbp), money(s.netGainOrLossGbp), money(s.taxableGainGbp)]))
      expect(report.disposals.map(d => d.id).sort()).toEqual(expected!.disposals.map(d => d.disposal.id).sort())
      // Every rate came from the fixed cache
      expect(fetchSpy).not.toHaveBeenCalled()
    })

    it('names the FX source the same way the transactions do', async () => {
      useConstantRates()
      const csv = [
        'date,type,symbol,currency,quantity,price,total,fee',
        '2024-01-02,BUY,AAPL,USD,10,100,1000,0',
        '2024-06-10,SELL,AAPL,USD,10,150,1500,0',
      ].join('\n')
      const options = { taxYear: null, fxSource: 'HMRC_MONTHLY' as const, autoSplits: false, offline: true, details: false }

      const report = await calculate([{ path: 'in.csv', name: 'in.csv', text: csv, fileId: 'in' }], options)

      expect(report.options.fxSourceName).toBe(CONSTANT_RATE_SOURCE)
      expect(fetchSpy).not.toHaveBeenCalled()
    })

    it('uses the same transaction IDs as the web app', async () => {
      const [file] = await readInputFiles([fixture('hmrc-hs284-example3.csv')])
      const bytes = readFileSync(fixture('hmrc-hs284-example3.csv'))

      expect(file.fileId).toBe(await createFileId(Uint8Array.from(bytes).buffer))
    })
  })

  describe('normalize', () => {
    const csvFiles = ['e2e/fixtures', 'public/examples'].flatMap(dir =>
      readdirSync(join(REPO_ROOT, dir)).filter(name => name.endsWith('.csv')).map(name => join(dir, name))
    )
    const warningCodes = (report: CalculateReport) => report.warnings.map(w => w.code).sort()
    const options = { taxYear: null, fxSource: 'HMRC_MONTHLY' as const, autoSplits: false, offline: true, details: false }

    // normalize → calculate must give the same gains as calculate on the originals,
    // or normalize must refuse to write a file
    it.each(csvFiles)('%s round-trips or is refused', async path => {
      useConstantRates()
      const files = await readInputFiles([join(REPO_ROOT, path)])
      const original = await calculate(files, options)

      let converted: ReturnType<typeof normalize>
      try {
        converted = normalize(files)
      } catch (error) {
        expect(error).toBeInstanceOf(CliError)
        expect((error as CliError).message).toContain('options or short sells')
        const { transactions } = importCSVText(files[0].text, files[0].fileId)
        expect(transactions.some(tx => tx.is_short_sell || tx.option_type)).toBe(true)
        return
      }
      const roundTrip = await calculate([{ path: 'generic.csv', name: 'generic.csv', text: converted.csv, fileId: 'generic' }], options)

      expect(roundTrip.taxYears).toEqual(original.taxYears)
      // Excluded rows are reported during conversion. A new skipped row on
      // reading the output or a lost warning on retained data is a regression.
      const warnings = warningCodes(original)
      // Each case has one input file, so there is at most one message per kind.
      const excluded = new Set(['SKIPPED_ROWS', 'INCOMPLETE_STOCK_PLAN'])
      expect(converted.skippedRowMessages).toHaveLength(warnings.filter(code => excluded.has(code)).length)
      expect(warningCodes(roundTrip)).toEqual(warnings.filter(code => !excluded.has(code)))
    })

    it('warns when omitting an unpriced vest unless Equity Awards supplies it', async () => {
      const file = join(tmp, 'schwab.csv')
      const out = join(tmp, 'generic.csv')
      writeFileSync(file, [
        'Date,Action,Symbol,Description,Quantity,Price,Fees & Comm,Amount',
        '08/15/2024,Stock Plan Activity,AAPL,APPLE INC,52,,,',
      ].join('\n'))
      const missing = await run(['normalize', file, '-o', out])
      expect(missing.code).toBe(0)
      expect(missing.stderr).toContain('Left out 1 Schwab Stock Plan Activity row for AAPL')
      expect(missing.stderr).toContain('Equity Awards')
      expect(readFileSync(out, 'utf8')).not.toContain('AAPL')

      const awards = fixture('schwab-equity-awards-buy-only.csv')
      const coveredFile = join(tmp, 'covered.csv')
      const covered = await run(['normalize', file, awards, '-o', coveredFile])
      expect(covered.code).toBe(0)
      expect(covered.stderr).not.toContain('Warning')
      expect(readFileSync(coveredFile, 'utf8')).toContain('2024-08-15,BUY,AAPL')
    })

    it('keeps broker stock split ratios', () => {
      const csv = [
        'date,type,symbol,currency,quantity,price,total,fee,split_ratio',
        '2024-01-02,BUY,NVDA,USD,10,500,5000,0,',
        '2024-06-10,STOCK_SPLIT,NVDA,USD,,,,,10:1',
      ].join('\n')

      const { csv: out } = normalize([{ path: 'in.csv', name: 'in.csv', text: csv, fileId: 'in' }])

      expect(out.split('\n')[0]).toContain('split_ratio')
      expect(out).toMatch(/STOCK_SPLIT,NVDA,.*,10:1/)
    })

    it('skips a file passed twice', async () => {
      const out = join(tmp, 'generic.csv')

      const { stderr } = await run(['normalize', fixture('hmrc-hs284-example3.csv'), fixture('hmrc-hs284-example3.csv'), '-o', out])

      expect(stderr).toContain('Skipped')
      expect(readFileSync(out, 'utf-8').trim().split('\n')).toHaveLength(5)
    })

    it('writes a Generic CSV that calculates to the same result', async () => {
      const out = join(tmp, 'generic.csv')

      const normalized = await run(['normalize', fixture('hmrc-hs284-example3.csv'), '-o', out])
      const original = JSON.parse((await run(['calculate', fixture('hmrc-hs284-example3.csv'), ...OFFLINE])).stdout)
      const roundTrip = JSON.parse((await run(['calculate', out, ...OFFLINE])).stdout)

      expect(normalized.code).toBe(0)
      expect(roundTrip.inputs[0].broker).toBe('Generic CSV')
      expect(roundTrip.taxYears).toEqual(original.taxYears)
    })

    it('warns on stderr about rows it could not read', async () => {
      const file = join(tmp, 'typo.csv')
      const out = join(tmp, 'generic.csv')
      writeFileSync(file, 'date,type,symbol,currency,quantity,price,total,fee\n2024-01-02,BUY,VOD,GBP,100,1,100,0\n2024-06-03,SEL,VOD,GBP,100,2,200,0\n')

      const { code, stderr } = await run(['normalize', file, '-o', out])

      expect(code).toBe(0)
      expect(stderr).toContain('Warning:')
      expect(stderr).toContain('row 3: unrecognised type "SEL"')
    })

    it('warns on stderr when rows repeated across overlapping files are written once', async () => {
      const header = 'date,type,symbol,currency,quantity,price,total,fee\n'
      const buy = '2024-01-02,BUY,VOD,GBP,100,1,100,0\n'
      const year = join(tmp, 'vod-2024.csv')
      const all = join(tmp, 'vod-all.csv')
      const out = join(tmp, 'generic.csv')
      writeFileSync(year, header + buy)
      writeFileSync(all, header + buy + '2024-06-03,SELL,VOD,GBP,100,2,200,0\n')

      const { code, stderr } = await run(['normalize', year, all, '-o', out])

      expect(code).toBe(0)
      expect(stderr).toContain('Warning: 1 row(s) also appeared in another input file')
      expect(stderr).toContain('Wrote 2 transactions')
    })

    it('requires an output file', async () => {
      const { code, stderr } = await run(['normalize', fixture('hmrc-hs284-example3.csv')])

      expect(code).toBe(1)
      expect(stderr).toContain('-o <file>')
    })
  })

  describe('detect and brokers', () => {
    it('detects broker formats and exits 2 for unrecognised files', async () => {
      const unknown = join(tmp, 'unknown.csv')
      writeFileSync(unknown, 'foo,bar\n1,2\n')

      const { code, stdout } = await run(['detect', fixture('schwab-sample.csv'), unknown])
      const results = JSON.parse(stdout)

      expect(code).toBe(2)
      expect(results[0]).toMatchObject({ recognised: true, broker: 'Charles Schwab', transactions: 10, skippedRows: [] })
      expect(results[1]).toMatchObject({ recognised: false, broker: 'Unknown' })
    })

    it('lists rows a file had to skip', async () => {
      const file = join(tmp, 'typo.csv')
      writeFileSync(file, 'date,type,symbol,currency,quantity,price,total,fee\n2024-01-02,BUY,VOD,GBP,100,1,100,0\n2024-06-03,SEL,VOD,GBP,100,2,200,0\n')

      const { code, stdout } = await run(['detect', file])

      expect(code).toBe(0)
      expect(JSON.parse(stdout)[0]).toMatchObject({
        transactions: 1,
        skippedRows: [{ row: 3, reason: 'unrecognised type "SEL"' }],
      })
    })

    it('lists every enabled broker with its export instructions', async () => {
      const { code, stdout } = await run(['brokers', '--format', 'json'])
      const brokers = JSON.parse(stdout)
      const schwab = brokers.find((b: { id: string }) => b.id === 'schwab')

      expect(code).toBe(0)
      expect(brokers.map((b: { name: string }) => b.name)).toEqual(getEnabledBrokerDefinitions().map(d => d.displayName))
      expect(schwab.exportSteps.length).toBeGreaterThan(0)
      expect(schwab.exampleFile).toBe('https://cgtvisualiser.co.uk/examples/schwab-transactions-example.csv')
    })
  })

  describe('usage', () => {
    it('prints help and version', async () => {
      expect((await run(['--help'])).stdout).toContain('Usage:')
      expect((await run([])).stdout).toContain('Usage:')
      expect((await run(['--version'])).stdout.trim()).toMatch(/^\d+\.\d+\.\d+/)
    })

    it.each([
      [['frobnicate'], 'Unknown command'],
      [['calculate', '--bogus'], 'Unknown option'],
      [['calculate', 'x.csv', '--tax-year', '2025/27'], 'Invalid --tax-year'],
      [['calculate', 'x.csv', '--fx', 'yahoo'], 'Unknown --fx'],
      [['calculate', 'x.csv', '--format', 'xml'], 'Unsupported --format'],
      [['calculate'], 'No input files'],
    ])('exits 1 for %j', async (args, message) => {
      const { code, stderr } = await run(args)

      expect(code).toBe(1)
      expect(stderr).toContain(message)
    })

    it('exits 2 when a file cannot be read or recognised', async () => {
      const unknown = join(tmp, 'unknown.csv')
      writeFileSync(unknown, 'foo,bar\n1,2\n')

      expect((await run(['calculate', join(tmp, 'missing.csv')])).code).toBe(2)
      expect((await run(['calculate', unknown, ...OFFLINE])).code).toBe(2)
    })

    it('keeps the engine\'s console logging off stdout', async () => {
      const log = vi.spyOn(process.stdout, 'write')
      await run(['calculate', fixture('schwab-sample.csv'), ...OFFLINE])

      expect(log).not.toHaveBeenCalled()
      log.mockRestore()
    })
  })
})

describe('JsonFileRecordCache', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'cgt-cache-')) })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('persists records across instances once flushed', async () => {
    const first = createFileCacheBackends(dir)
    await first.fxRates.bulkPut([{ id: 'HMRC_MONTHLY-2025-05-USD', date: '2025-05', currency: 'USD', rate: 1.33, source: 'test' }])
    await first.splitData.put({ year: 2024, data: '{}', fetchedAt: '2026-01-01T00:00:00Z' })
    await first.flush()

    const second = createFileCacheBackends(dir)

    expect(await second.fxRates.get('HMRC_MONTHLY-2025-05-USD')).toMatchObject({ rate: 1.33 })
    expect(await second.splitData.get(2024)).toMatchObject({ data: '{}' })
  })

  it('treats a corrupt cache file as empty', async () => {
    writeFileSync(join(dir, 'fx-rates.json'), 'not json')

    expect(await createFileCacheBackends(dir).fxRates.get('anything')).toBeUndefined()
  })
})
