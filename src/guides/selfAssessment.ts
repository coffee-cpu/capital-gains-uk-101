import { GuidePage, gbp } from './html'
import { OVERVIEW_TAX, SA108_EXAMPLE, WORKED_EXAMPLES, longDate } from './examples'
import { getAnnualExemptAmount } from '../lib/cgt/allowances'
import { getReportingProceedsLimit } from '../lib/cgt/reporting'
import { FOREIGN_CURRENCY_PATH, OVERVIEW_PATH, SAME_DAY_PATH, SELF_ASSESSMENT_PATH } from './rules'
import { DIVIDENDS_PATH } from './dividends'
import { GILTS_PATH } from './gilts'

/**
 * Guide to reporting gains on shares in a Self Assessment return (SA108).
 * When the pages are needed and the box numbers come from the engine's own
 * checked sources (lib/cgt/reporting.ts and lib/cgt/sa108.ts); the example's
 * figures are checked against sa108Rows in the tests.
 *
 * Checked against GOV.UK in December 2026:
 * - SA108 notes 2023-24 to 2025-26, page CGN 1 (when to fill in the pages)
 * - SA108 2024, 2025 and 2026: listed shares boxes 23 to 27, cryptoassets
 *   boxes 13.1 to 13.5 from 2024-25 ("Other property, assets and gains" before)
 * - "Self Assessment tax returns: deadlines" (5 October, 31 October, 31 January)
 * - "Capital Gains Tax: report and pay" (real time service: 31 December, pay by 31 January)
 * - "Capital losses": claim within 4 years of the end of the tax year
 */

const SA108_NOTES = 'https://www.gov.uk/government/publications/self-assessment-capital-gains-summary-sa108'
const HS284 = 'https://www.gov.uk/government/publications/shares-and-capital-gains-tax-hs284-self-assessment-helpsheet'
const DEADLINES = 'https://www.gov.uk/self-assessment-tax-returns/deadlines'
const REPORT_OTHER_GAINS = 'https://www.gov.uk/report-and-pay-your-capital-gains-tax/if-you-have-other-capital-gains-to-report'
const CAPITAL_LOSSES = 'https://www.gov.uk/capital-gains-tax/losses'

const title = 'Capital gains on your Self Assessment tax return: how to fill in SA108 for shares'
const description = 'Which SA108 boxes to fill in for shares sold in 2025/26, when you must report gains even with no tax due, and the 31 January deadline. With a worked example.'

/** When the guide's content last changed: shown on the page, and its lastmod and dateModified */
const UPDATED = '2026-12-15'

const example = WORKED_EXAMPLES.overview
const proceedsLimit = getReportingProceedsLimit(SA108_EXAMPLE.taxYear)
const exemptAmount = getAnnualExemptAmount(SA108_EXAMPLE.taxYear)
/** Whole pounds, e.g. £50,000 */
const pounds = (value: number) => `£${value.toLocaleString('en-GB')}`

function exampleBoxesTable(): string {
  const { boxes } = SA108_EXAMPLE
  const rows: Array<[string, string, string]> = [
    [boxes.number, 'Number of disposals', String(SA108_EXAMPLE.numberOfDisposals)],
    [boxes.proceeds, 'Disposal proceeds', gbp(SA108_EXAMPLE.proceedsGbp)],
    [boxes.costs, 'Allowable costs (including purchase price)', gbp(SA108_EXAMPLE.costsGbp)],
    [boxes.gains, 'Gains in the year, before losses', gbp(SA108_EXAMPLE.gainsGbp)],
    [boxes.losses, 'Losses in the year', gbp(SA108_EXAMPLE.lossesGbp)],
  ]
  return `<table><thead><tr><th>Box</th><th>Listed shares and securities</th><th class="num">Example</th></tr></thead><tbody>${
    rows.map(([box, label, value]) => `<tr><td>${box}</td><td>${label}</td><td class="num">${value}</td></tr>`).join('')
  }</tbody></table>`
}

const faq = [
  {
    q: 'Do I need to report capital gains on shares if no tax is due?',
    a: `Sometimes. You fill in SA108 if you sold more than ${pounds(proceedsLimit)} of shares and other chargeable assets in the tax year, even if your gains are under the annual exempt amount or you made a loss. You also fill it in if your gains before losses were over the annual exempt amount (${pounds(exemptAmount)} for ${SA108_EXAMPLE.taxYear}), or to claim a loss.`,
  },
  {
    q: 'When is the deadline for reporting capital gains on Self Assessment?',
    a: 'Online returns are due by 31 January after the end of the tax year, and so is any tax owed: 31 January 2027 for 2025/26. A paper return is due by 31 October. If you’ve never filed one, register for Self Assessment by 5 October.',
  },
  {
    q: 'Which SA108 boxes are for shares?',
    a: 'Shares and funds listed on a stock exchange, including US shares, go in the “Listed shares and securities” section: boxes 23 to 27 on the 2023/24, 2024/25 and 2025/26 forms. Cryptoassets have their own section from 2024/25 (boxes 13.1 to 13.5).',
  },
  {
    q: 'Do I need to report gains on an ISA or pension?',
    a: 'No. Gains inside an ISA or pension are free of Capital Gains Tax, and sales inside them don’t count towards the reporting limits.',
  },
]

export const SELF_ASSESSMENT_GUIDE: GuidePage = {
  path: SELF_ASSESSMENT_PATH,
  title,
  navTitle: 'Self Assessment (SA108)',
  updated: UPDATED,
  description,
  h1: 'Reporting capital gains on shares in your Self Assessment tax return',
  bodyHtml: `
<p class="lead">Gains on shares go on the <strong>Capital Gains summary pages, SA108</strong>, of your Self Assessment tax return. This guide shows when you need them, what goes in each box for shares, and the deadlines. The 2025/26 return, for sales from 6 April 2025 to 5 April 2026, is due online by <strong>31 January 2027</strong>.</p>

<h2>Do you need to fill in SA108?</h2>
<p>You need the Capital Gains pages if, in the tax year (<a href="${SA108_NOTES}">SA108 notes</a>, page CGN 1):</p>
<ul>
<li>you sold shares and other chargeable assets for more than <strong>${pounds(proceedsLimit)}</strong> in total, even if you made no gain</li>
<li>your gains before taking off losses were more than the annual exempt amount (${pounds(exemptAmount)} for ${SA108_EXAMPLE.taxYear})</li>
<li>you want to claim a loss, so you can use it against gains in later years</li>
</ul>
<p>The ${pounds(proceedsLimit)} limit applies from 2023/24. Before that it was 4 times the annual exempt amount (£49,200 for 2022/23). Count what you received for the shares, not the profit. Leave out ISAs and pensions, and <a href="${GILTS_PATH}">UK gilts</a>, which are exempt.</p>
<div class="callout warn"><p><strong>Not in Self Assessment?</strong> If you don’t otherwise file a return, you can report gains with HMRC’s <a href="${REPORT_OTHER_GAINS}">real time Capital Gains Tax service</a> instead: report by 31 December after the end of the tax year and pay by 31 January. If you already file Self Assessment, or must for another reason, put the gains on your return.</p></div>

<h2>Before you start: work out each gain</h2>
<p>SA108 asks for totals, but you need the gain on each sale first. HMRC decides which shares you sold using the same-day, 30-day and Section 104 rules, in that order, and every amount must be in pounds (see <a href="${OVERVIEW_PATH}">how to calculate Capital Gains Tax on shares</a> and <a href="${FOREIGN_CURRENCY_PATH}">foreign currency shares</a>). You need your full history of each share, not just this year’s sales, to know what the shares you sold cost.</p>

<h2>The listed shares boxes</h2>
<p>Shares and funds listed on a recognised stock exchange go in the <strong>“Listed shares and securities”</strong> section. That covers shares on the London Stock Exchange, US shares on the NYSE or Nasdaq, ETFs and employee shares in a listed company. The box numbers below are from the 2023/24, 2024/25 and 2025/26 forms.</p>
<ul>
<li><strong>Box 23, number of disposals:</strong> count each sale, but sales of the same share on the same day count as one disposal (<a href="${SAME_DAY_PATH}">same-day rule</a>).</li>
<li><strong>Box 24, disposal proceeds:</strong> what you sold the shares for, before fees.</li>
<li><strong>Box 25, allowable costs:</strong> what the matched shares cost, including buying fees and stamp duty, plus the fees on the sales.</li>
<li><strong>Box 26, gains in the year, before losses:</strong> the total of the disposals that made a gain.</li>
<li><strong>Box 27, losses in the year:</strong> the total of the disposals that made a loss, as a positive number. Don’t net them off against box 26.</li>
</ul>
<p>Gains on more than one share go in the same boxes: add up every listed share you sold in the year. Cryptoassets have their own section from 2024/25 (boxes 13.1 to 13.5); before that they went in “Other property, assets and gains”.</p>
<p>You may also need to attach your computations: HMRC asks for them for the gains and losses you report. A PDF of how each gain was worked out does the job.</p>

<h2>Worked example</h2>
<p>This is the sale from the <a href="${OVERVIEW_PATH}">overview guide</a>. You sold ${example.disposal.quantity.toLocaleString('en-GB')} ${example.symbol} shares on ${longDate(example.disposal.date)}, in the ${SA108_EXAMPLE.taxYear} tax year, for ${gbp(example.disposal.proceedsGbp)}. They came from your Section 104 pool at a cost of ${gbp(example.disposal.allowableCostsGbp)}, a gain of ${gbp(example.disposal.gainOrLossGbp)}. You sold nothing else that year.</p>
${exampleBoxesTable()}
<p>The proceeds are under ${pounds(proceedsLimit)}, but the gain is over the ${pounds(exemptAmount)} annual exempt amount, so you need the pages. The summary section at the start of SA108 then takes the totals of every section, takes off the annual exempt amount and any losses from earlier years, and your return works out the tax: here, on a taxable gain of ${gbp(OVERVIEW_TAX.taxableGainGbp)}.</p>

<h2>Losses</h2>
<p>A loss reduces your other gains in the same year first, in full: it’s set against them even if that takes them below the annual exempt amount, so part of the allowance goes unused. A loss left over can be carried forward to reduce gains in later years, but only once you’ve claimed it: report it on SA108 within 4 years of the end of the tax year you made it in (<a href="${CAPITAL_LOSSES}">GOV.UK: capital losses</a>). Losses brought forward are only used to bring your gains down to the annual exempt amount, so the rest stays available for the next year.</p>

<h2>Deadlines</h2>
<table>
<thead><tr><th>What</th><th>Deadline for 2025/26</th></tr></thead>
<tbody>
<tr><td>Register for Self Assessment, if you haven’t filed before</td><td>5 October 2026</td></tr>
<tr><td>Paper return</td><td>31 October 2026</td></tr>
<tr><td>Online return</td><td>31 January 2027</td></tr>
<tr><td>Pay the tax</td><td>31 January 2027</td></tr>
</tbody>
</table>
<p>See <a href="${DEADLINES}">GOV.UK: Self Assessment deadlines</a>. Dividends aren’t capital gains: they go on the main return or the Foreign pages (see the <a href="${DIVIDENDS_PATH}">dividends guide</a>).</p>

<h2>Getting the figures from the calculator</h2>
<p>The <a href="/">calculator</a> matches every sale, converts foreign currency to pounds, and totals each tax year. Its PDF report has an “SA108 Capital Gains Summary” section with the number of disposals, proceeds, allowable costs, gains and losses for each section of the form, with the box numbers for 2023/24 to 2025/26. The tax year summary in the app tells you if your proceeds or gains mean you need the pages, and the report’s list of disposals can go with your return as your computations. Your files never leave your browser.</p>

<h2>Common questions</h2>
${faq.map(({ q, a }) => `<h3>${q}</h3>\n<p>${a}</p>`).join('\n')}

<div class="callout info"><p><strong>Read more:</strong> HMRC’s <a href="${SA108_NOTES}">SA108 form and notes</a> for each year, and helpsheet <a href="${HS284}">HS284 Shares and Capital Gains Tax</a>.</p></div>
`,
  section: 'rules',
  jsonLd: [
    {
      '@context': 'https://schema.org',
      '@type': 'Article',
      headline: title,
      description,
      url: 'https://cgtvisualiser.co.uk' + SELF_ASSESSMENT_PATH,
      inLanguage: 'en-GB',
      isAccessibleForFree: true,
      dateModified: UPDATED,
      publisher: { '@type': 'Organization', name: 'Capital Gains Tax Visualiser', url: 'https://cgtvisualiser.co.uk/' },
    },
    {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: faq.map(({ q, a }) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })),
    },
  ],
  related: [OVERVIEW_PATH, SAME_DAY_PATH, FOREIGN_CURRENCY_PATH, DIVIDENDS_PATH],
}
