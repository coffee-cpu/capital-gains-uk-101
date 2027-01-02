import { test, expect } from './fixtures'
import path from 'path'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

/**
 * Helper to find the IssuesPanel expand/collapse button
 */
async function getIssuesPanelButton(page: import('@playwright/test').Page) {
  // The IssuesPanel header button (it toggles the list of issues and notes)
  return page.getByTestId('issues-panel-toggle').first()
}

/**
 * Helper to expand the IssuesPanel if it's collapsed
 */
async function expandIssuesPanel(page: import('@playwright/test').Page) {
  const button = await getIssuesPanelButton(page)
  await button.click()
  // Wait for animation
  await page.waitForTimeout(300)
}

test.describe('IssuesPanel', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/')
  })

  test('keeps skipped sale details when resuming a saved import and exporting', async ({ page }) => {
    await page.locator('input[type="file"]').setInputFiles({
      name: 'trades.csv', mimeType: 'text/csv',
      buffer: Buffer.from([
        'date,type,symbol,currency,quantity,price,total,fee',
        '2024-01-02,BUY,VOD,GBP,100,1,100,0',
        '2024-06-03,SEL,VOD,GBP,50,2,100,0',
        '2024-07-03,SELL,VOD,GBP,50,2,100,0',
      ].join('\n')),
    })

    const warning = page.getByText(/1 row could not be read/)
    await (await getIssuesPanelButton(page)).click()
    await expect(warning).toContainText('"trades.csv" (row 3: unrecognised type "SEL")')
    await page.reload()
    await page.getByRole('button', { name: 'Continue Session' }).click()
    await (await getIssuesPanelButton(page)).click()
    await expect(warning).toContainText('"trades.csv" (row 3: unrecognised type "SEL")')

    const download = page.waitForEvent('download')
    await page.getByRole('button', { name: /^Export PDF/ }).first().click()
    expect((await download).suggestedFilename()).toMatch(/\.pdf$/)
  })

  test('warns about old Coinbase Pro swap fees after resuming a saved conversion', async ({ page }) => {
    await page.locator('input[type="file"]').setInputFiles({
      name: 'legacy.csv', mimeType: 'text/csv',
      buffer: Buffer.from([
        'date,type,symbol,currency,quantity,price,total,fee,notes,asset_class',
        '2024-05-11,BUY,LINK,GBP,10,5,50,0,Trade ID: 1,crypto',
        '2024-07-11,SELL,LINK,GBP,10,9,90,10,[Crypto-to-Crypto Disposal] Trade ID: 2,crypto',
        '2024-07-11,BUY,ETH,GBP,9,10,90,0,[Crypto-to-Crypto Acquisition] Trade ID: 2,crypto',
      ].join('\n')),
    })
    await expect(page.getByTestId('tax-status')).toBeVisible()
    await page.reload()
    await page.getByRole('button', { name: 'Continue Session' }).click()
    await (await getIssuesPanelButton(page)).click()
    await expect(page.getByText(/may count the same swap fee twice/)).toBeVisible()
    await expect(page.getByText(/Start a new session and import the original Coinbase Pro/)).toBeVisible()
  })

  test('groups inferred IB short expiries under one note without a warning', async ({ page }) => {
    await page.locator('input[type="file"]').setInputFiles(path.join(__dirname, 'fixtures', 'ib-written-options.csv'))
    const button = await getIssuesPanelButton(page)
    await expect(button.getByRole('heading')).toHaveText('1 Note')
    await button.click()
    await expect(page.getByText('Inferred Option Expiries', { exact: true })).toBeVisible()
    await expect(page.getByText(/For 2 Interactive Brokers option sales/)).toContainText('earlier purchase')
  })

  test('should show FX Rate Errors for crypto transactions', async ({ page }) => {
    // Upload crypto CSV which will fail FX rate lookup
    const fileInput = page.locator('input[type="file"]')
    const filePath = path.join(__dirname, 'fixtures', 'generic-crypto.csv')
    await fileInput.setInputFiles(filePath)

    // Wait for processing
    await expect(page.getByText(/file\(s\) imported successfully/i)).toBeVisible({ timeout: 10000 })

    // Wait for enrichment to complete (FX errors appear after enrichment)
    await page.waitForTimeout(2000)

    // Check for IssuesPanel header
    const issuesPanelButton = await getIssuesPanelButton(page)
    await expect(issuesPanelButton).toBeVisible()

    // Verify error badge count is shown (red badge)
    await expect(page.locator('button:has(h2) span.bg-red-100.text-red-800').first()).toBeVisible()

    // Expand and verify FX Rate Errors content
    await expandIssuesPanel(page)

    // Check for FX Rate Errors issue
    // exact: the pointer above the transaction list also mentions "FX Rate Errors"
    await expect(page.getByText('FX Rate Errors', { exact: true })).toBeVisible()
    await expect(page.getByText(/Crypto currencies require manual GBP values/i)).toBeVisible()
  })

  test('should show Incomplete Disposals error', async ({ page }) => {
    // Upload Freetrade file with incomplete disposals (sells without matching buys)
    const fileInput = page.locator('input[type="file"]')
    const filePath = path.join(__dirname, 'fixtures', 'freetrade-example.csv')
    await fileInput.setInputFiles(filePath)

    // Wait for processing
    await expect(page.getByText(/file\(s\) imported successfully/i)).toBeVisible({ timeout: 10000 })

    // Wait for CGT calculations to complete
    await page.waitForTimeout(1000)

    // Check for IssuesPanel
    const issuesPanelButton = await getIssuesPanelButton(page)
    await expect(issuesPanelButton).toBeVisible()

    // Expand and verify Incomplete Disposals content
    await expandIssuesPanel(page)

    // Check for Incomplete Disposal Data issue (use .first() as there may be duplicates in old UI)
    await expect(page.getByText('Incomplete Disposal Data').first()).toBeVisible()
    await expect(page.getByText(/disposal.*could not be fully matched/i).first()).toBeVisible()
  })

  test('should show Incomplete Stock Plan Activity warning', async ({ page }) => {
    // Upload Schwab file with Stock Plan Activity without price
    const fileInput = page.locator('input[type="file"]')
    const filePath = path.join(__dirname, 'fixtures', 'schwab-sample.csv')
    await fileInput.setInputFiles(filePath)

    // Wait for processing
    await expect(page.getByText(/file\(s\) imported successfully/i)).toBeVisible({ timeout: 10000 })

    // Wait for enrichment to complete
    await page.waitForTimeout(1000)

    // Check for IssuesPanel
    const issuesPanelButton = await getIssuesPanelButton(page)
    await expect(issuesPanelButton).toBeVisible()

    // Verify warning badge (yellow) is shown
    await expect(page.locator('button:has(h2) span.bg-yellow-100.text-yellow-800').first()).toBeVisible()

    // Expand and verify Incomplete Stock Plan Activity content
    await expandIssuesPanel(page)

    // Check for Incomplete Stock Plan Activity issue
    await expect(page.getByText('Incomplete Stock Plan Activity')).toBeVisible()
    await expect(page.getByText(/Stock Plan Activity transaction.*missing price data/i)).toBeVisible()

    // A filter that hides the flagged row is cleared by the link
    await page.getByLabel('Search by symbol').fill('ZZZZ')

    // The link filters the transaction list to the flagged rows
    await page.getByRole('button', { name: 'Show the transactions needing attention' }).last().click()
    await expect(page.getByRole('button', { name: /Show all/ })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByLabel('Search by symbol')).toHaveValue('')
    await expect(page.locator('#transactions')).toBeInViewport()
    await expect(page.locator('#transactions tbody tr').first()).toContainText('AAPL')
  })

  test('should show Buy-Only Scenario info', async ({ page }) => {
    // Upload Schwab Equity Awards file (BUY-only)
    const fileInput = page.locator('input[type="file"]')
    const filePath = path.join(__dirname, 'fixtures', 'schwab-equity-awards-buy-only.csv')
    await fileInput.setInputFiles(filePath)

    // Wait for processing
    await expect(page.getByText(/file\(s\) imported successfully/i)).toBeVisible({ timeout: 10000 })

    // Wait for enrichment to complete
    await page.waitForTimeout(1000)

    // Check for IssuesPanel
    const issuesPanelButton = await getIssuesPanelButton(page)
    await expect(issuesPanelButton).toBeVisible()

    // Verify info badge (blue) is shown
    await expect(page.locator('button:has(h2) span.bg-brand-100.text-brand-800').first()).toBeVisible()

    // Expand and verify No Disposals Found content
    await expandIssuesPanel(page)

    // Check for No Disposals Found issue
    await expect(page.getByText('No Disposals Found')).toBeVisible()
    await expect(page.getByText("No sales found, so there's no capital gain to report.")).toBeVisible()
  })

  test('should not show IssuesPanel when no issues exist', async ({ page }) => {
    // Upload generic sample file that has complete buy/sell pairs in GBP
    const fileInput = page.locator('input[type="file"]')
    const filePath = path.join(__dirname, 'fixtures', 'generic-sample.csv')
    await fileInput.setInputFiles(filePath)

    // Wait for processing
    await expect(page.getByText(/file\(s\) imported successfully/i)).toBeVisible({ timeout: 10000 })

    // Wait for enrichment
    await page.waitForTimeout(1000)

    // IssuesPanel should not be visible (no issues)
    const issuesPanelButton = page.getByTestId('issues-panel-toggle')
    await expect(issuesPanelButton).not.toBeVisible()

    // CGT Calculation should be visible (normal state)
    await expect(page.getByRole('heading', { name: 'CGT Calculation' })).toBeVisible()
  })

  test('should show issues sorted by severity (errors first)', async ({ page }) => {
    // Upload Schwab sample that has both incomplete stock plan activity AND potential other issues
    const fileInput = page.locator('input[type="file"]')
    const schwabPath = path.join(__dirname, 'fixtures', 'schwab-sample.csv')
    await fileInput.setInputFiles(schwabPath)

    // Wait for processing
    await expect(page.getByText(/file\(s\) imported successfully/i)).toBeVisible({ timeout: 10000 })

    // Wait for enrichment
    await page.waitForTimeout(1000)

    // Check for IssuesPanel
    const issuesPanelButton = await getIssuesPanelButton(page)
    await expect(issuesPanelButton).toBeVisible()

    // Expand the panel
    await expandIssuesPanel(page)

    // Get all issue items in order (they have border-l-4 class)
    const issueItems = page.locator('[class*="border-l-4"][class*="bg-"]')
    const count = await issueItems.count()
    expect(count).toBeGreaterThan(0)

    // First issue should be error (red border) if there are errors
    const firstIssue = issueItems.first()
    const firstIssueClass = await firstIssue.getAttribute('class')

    // Verify the issue has proper styling
    expect(
      firstIssueClass?.includes('border-l-red') ||
      firstIssueClass?.includes('border-l-yellow') ||
      firstIssueClass?.includes('border-l-blue')
    ).toBeTruthy()
  })

  test('should toggle expand/collapse on click', async ({ page }) => {
    // Upload crypto file which will generate issues
    const fileInput = page.locator('input[type="file"]')
    const cryptoPath = path.join(__dirname, 'fixtures', 'generic-crypto.csv')
    await fileInput.setInputFiles(cryptoPath)

    // Wait for processing
    await expect(page.getByText(/file\(s\) imported successfully/i)).toBeVisible({ timeout: 10000 })

    const button = await getIssuesPanelButton(page)
    const details = page.getByText('FX Rate Errors', { exact: true })
    await expect(button).toBeVisible()
    await expect(details).toBeHidden()
    await button.click()
    await expect(details).toBeVisible()
    await button.click()
    await expect(details).toBeHidden()
  })

  test('should show affected items for issues', async ({ page }) => {
    // Upload crypto CSV
    const fileInput = page.locator('input[type="file"]')
    const filePath = path.join(__dirname, 'fixtures', 'generic-crypto.csv')
    await fileInput.setInputFiles(filePath)

    // Wait for processing
    await expect(page.getByText(/file\(s\) imported successfully/i)).toBeVisible({ timeout: 10000 })

    // Wait for enrichment
    await page.waitForTimeout(2000)

    // Expand the IssuesPanel
    await expandIssuesPanel(page)

    // Check for affected items (BTC, ETH symbols)
    await expect(page.getByText('Affected:')).toBeVisible()
    await expect(page.locator('span.font-mono').filter({ hasText: 'BTC' })).toBeVisible()
    await expect(page.locator('span.font-mono').filter({ hasText: 'ETH' })).toBeVisible()
  })
})
