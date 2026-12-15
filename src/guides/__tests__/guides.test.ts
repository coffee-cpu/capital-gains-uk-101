import { describe, it, expect, beforeEach } from 'vitest'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { buildGuideSite } from '..'
import { OVERVIEW_TAX, SA108_EXAMPLE, WORKED_EXAMPLES, WorkedExample, exampleToGenericCsv, splitTaxByBand } from '../examples'
import { importCSVText } from '../../lib/import'
import { runPipeline } from '../../lib/pipeline'
import { createMemoryCacheBackends, setCacheBackends } from '../../lib/cache'
import { getEnabledBrokerDefinitions } from '../../config/brokers'
import { brokerGuidePath } from '../brokers'
import { MatchingRule } from '../../types/transaction'
import { sa108Rows } from '../../lib/cgt/sa108'

const PUBLIC_DIR = join(__dirname, '../../../public')

const RULE_IDS = {
  [MatchingRule.SAME_DAY]: 'same-day',
  [MatchingRule.THIRTY_DAY]: '30-day',
  [MatchingRule.SECTION_104]: 'section-104',
} as const

describe('guide worked examples', () => {
  beforeEach(() => setCacheBackends(createMemoryCacheBackends()))

  // The pages show these figures, so they must be what the calculator produces
  it.each(Object.entries(WORKED_EXAMPLES))('%s matches the calculation engine', async (_name, example: WorkedExample) => {
    const { transactions } = importCSVText(exampleToGenericCsv(example), 'example')
    const result = await runPipeline(transactions, { autoSplits: false })

    expect(result!.disposals).toHaveLength(1)
    const [disposal] = result!.disposals
    expect(disposal.disposal.date).toBe(example.disposal.date)
    expect(disposal.proceedsGbp).toBeCloseTo(example.disposal.proceedsGbp, 2)
    expect(disposal.allowableCostsGbp).toBeCloseTo(example.disposal.allowableCostsGbp, 2)
    expect(disposal.gainOrLossGbp).toBeCloseTo(example.disposal.gainOrLossGbp, 2)
    expect(disposal.isIncomplete).toBe(false)
    expect(disposal.matchings.map(m => ({
      rule: RULE_IDS[m.rule as keyof typeof RULE_IDS],
      quantity: m.quantityMatched,
      costGbp: Math.round(m.totalCostBasisGbp * 100) / 100,
    }))).toEqual(example.disposal.matches)

    const pool = result!.section104Pools.get(example.symbol)!
    expect(pool.quantity).toBeCloseTo(example.poolAfter.quantity, 6)
    expect(pool.totalCostGbp).toBeCloseTo(example.poolAfter.costGbp, 2)
  })
})

describe('overview guide tax example', () => {
  beforeEach(() => setCacheBackends(createMemoryCacheBackends()))

  it('uses the tax year, allowance and taxable gain the engine produces', async () => {
    const { transactions } = importCSVText(exampleToGenericCsv(WORKED_EXAMPLES.overview), 'example')
    const result = await runPipeline(transactions, { autoSplits: false })
    const summary = result!.taxYearSummaries.find(s => s.taxYear === OVERVIEW_TAX.taxYear)!

    expect(summary.annualExemptAmount).toBe(OVERVIEW_TAX.annualExemptAmountGbp)
    expect(summary.taxableGainGbp).toBeCloseTo(OVERVIEW_TAX.taxableGainGbp, 2)
  })

  // The Self Assessment guide types out this year's deadlines and the box numbers in its text:
  // update them in selfAssessment.ts when the example moves to another tax year
  it('is for the tax year the Self Assessment guide’s deadlines are written for', () => {
    expect(SA108_EXAMPLE.taxYear).toBe('2025/26')
  })

  it('fills in the SA108 boxes the way the PDF report does', async () => {
    const { transactions } = importCSVText(exampleToGenericCsv(WORKED_EXAMPLES.overview), 'example')
    const result = await runPipeline(transactions, { autoSplits: false })
    const rows = sa108Rows(SA108_EXAMPLE.taxYear, result!.disposals)

    expect(rows).toHaveLength(1)
    const [row] = rows
    expect(row.category).toBe('LISTED_SHARES')
    expect(row.boxes).toEqual(SA108_EXAMPLE.boxes)
    expect(row.numberOfDisposals).toBe(SA108_EXAMPLE.numberOfDisposals)
    expect(row.proceedsGbp).toBeCloseTo(SA108_EXAMPLE.proceedsGbp, 2)
    expect(row.costsGbp).toBeCloseTo(SA108_EXAMPLE.costsGbp, 2)
    expect(row.gainsGbp).toBeCloseTo(SA108_EXAMPLE.gainsGbp, 2)
    expect(row.lossesGbp).toBeCloseTo(SA108_EXAMPLE.lossesGbp, 2)
  })

  it('splits the tax between the basic and higher rates', () => {
    expect(splitTaxByBand(9000, 4000, 18, 24)).toEqual({ atBasicRate: 4000, atHigherRate: 5000, basicTax: 720, higherTax: 1200, total: 1920 })
    expect(splitTaxByBand(9000, 20000, 18, 24).total).toBe(1620)
    expect(splitTaxByBand(9000, 0, 18, 24).total).toBe(2160)
    // GOV.UK's example 2: £20,000 taxable income, £49,600 taxable gain, £37,700 band
    expect(splitTaxByBand(49600, 17700, 18, 24).total).toBe(10842)
  })
})

describe('buildGuideSite', () => {
  const site = buildGuideSite()
  const paths = new Set(site.pages.map(p => p.path))

  it('builds a guide for every supported broker', () => {
    for (const definition of getEnabledBrokerDefinitions()) {
      expect(paths).toContain(brokerGuidePath(definition))
    }
  })

  it('gives every page a unique title, description and path', () => {
    const titles = site.pages.map(p => p.title)
    const descriptions = site.pages.map(p => p.description)

    expect(new Set(titles).size).toBe(titles.length)
    expect(new Set(descriptions).size).toBe(descriptions.length)
    expect(paths.size).toBe(site.pages.length)
    for (const page of site.pages) {
      expect(page.path).toMatch(/^\/guides\/([a-z0-9-]+\/)?$/)
      expect(page.description.length).toBeLessThanOrEqual(170)
    }
  })

  it('writes a complete HTML document for each page', () => {
    for (const page of site.pages) {
      const html = site.files.get(`${page.path.slice(1)}index.html`)!

      expect(html).toContain(`<link rel="canonical" href="https://cgtvisualiser.co.uk${page.path}">`)
      expect(html.match(/<h1>/g)).toHaveLength(1)
      for (const [, json] of html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)) {
        expect(() => JSON.parse(json)).not.toThrow()
      }
    }
  })

  it('only links to pages and files that exist', () => {
    const appPaths = new Set(['/', '/#about'])
    for (const [file, html] of site.files) {
      for (const [, href] of html.matchAll(/href="(\/[^"]*)"/g)) {
        const exists = paths.has(href) || appPaths.has(href) || existsSync(join(PUBLIC_DIR, href))
        expect(exists, `${file} links to ${href}`).toBe(true)
      }
    }
  })

  it('lists every page in the sitemap', () => {
    const sitemap = site.files.get('sitemap.xml')!

    for (const path of ['/', ...paths, '/agents.md', '/llms.txt']) {
      expect(sitemap).toContain(`<loc>https://cgtvisualiser.co.uk${path}</loc>`)
    }
  })

  it('gives a guide its updated date as lastmod, and other URLs none', () => {
    const sitemap = site.files.get('sitemap.xml')!
    const dated = site.pages.filter(p => p.updated)

    expect(dated.length).toBeGreaterThan(0)
    for (const page of site.pages) {
      const entry = sitemap.split('\n').find(line => line.includes(`<loc>https://cgtvisualiser.co.uk${page.path}</loc>`))!
      if (page.updated) {
        expect(page.updated).toMatch(/^\d{4}-\d{2}-\d{2}$/)
        expect(entry).toContain(`<lastmod>${page.updated}</lastmod>`)
      } else {
        expect(entry).not.toContain('<lastmod>')
      }
    }
    expect(sitemap).toContain('<loc>https://cgtvisualiser.co.uk/</loc></url>')
  })

  it('uses the same date for dateModified as for the page’s updated date', () => {
    for (const page of site.pages) {
      for (const data of page.jsonLd ?? []) {
        if ('dateModified' in data) expect(data.dateModified).toBe(page.updated)
      }
    }
  })
})
