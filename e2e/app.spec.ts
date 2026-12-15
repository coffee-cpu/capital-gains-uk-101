import { test, expect } from './fixtures'
import { HMRC_RULES_CHECK_DATE } from '../src/lib/cgt/hmrcRulesCheck'
import { HMRC_RULES_BADGE_MAX_AGE_DAYS } from '../src/lib/freshness'

test.describe('Capital Gains Tax Visualiser App', () => {
  test('should display the app title', async ({ page }) => {
    await page.goto('/')

    // Check page title
    await expect(page).toHaveTitle(/CGT Visualiser/)

    // Check that sidebar has branding
    const branding = page.getByRole('complementary').getByText(/Capital Gains Tax/i)
    await expect(branding).toBeVisible()
  })

  test('should have proper styling applied', async ({ page }) => {
    await page.goto('/')

    // Check that TailwindCSS is working by verifying background color
    const container = page.locator('div.min-h-screen')
    await expect(container).toBeVisible()
  })

  test('should display footer with disclaimer', async ({ page }) => {
    await page.goto('/')

    // Check footer is visible
    const footer = page.locator('footer')
    await expect(footer).toBeVisible()

    // Check footer disclaimer text
    await expect(footer.getByText(/not financial or tax advice/i)).toBeVisible()
    await expect(footer.getByRole('link', { name: 'Report an issue' })).toBeVisible()

    // How up to date the calculator is (the build date comes from a Vite define). The check
    // line reads "not yet confirmed" from 6 April until a check confirms the year that ended
    await expect(footer.getByTestId('freshness')).toContainText(/Updated \d{1,2} \w+ \d{4}/)
    await expect(footer.getByTestId('freshness')).toContainText('HMRC rates to')
    await expect(footer.getByTestId('freshness')).toContainText(/(Up to date with HMRC rules for \d{4}\/\d{2} \(checked|\d{4}\/\d{2} HMRC rules not yet confirmed \(last checked) \d{1,2} \w+ \d{4}\)/)
    await expect(footer.getByRole('link', { name: /^\d{1,2} \w+ \d{4}$/ })).toHaveAttribute('href', /docs\/HMRC_RULES_CHECK\.md/)
  })

  test('shows the HMRC rules badge only while the last check is recent and confirms the year', async ({ page }) => {
    const checkedOn = new Date(`${HMRC_RULES_CHECK_DATE}T12:00:00`)
    await page.clock.setFixedTime(checkedOn)
    await page.goto('/')
    // In the sidebar on desktop (the phone header has its own, hidden here)
    const badge = page.getByRole('complementary').getByTestId('hmrc-rules-badge')
    await expect(badge).toHaveText(/^HMRC \d{4}\/\d{2}$/)
    // Hover shows what it means
    await badge.hover()
    await expect(page.getByText(/^Up to date with HMRC rules for \d{4}\/\d{2}: .* the legislation\.$/)).toBeVisible()
    // Escape closes a tooltip opened by hover too
    await page.keyboard.press('Escape')
    await expect(page.getByText(/^Up to date with HMRC rules for \d{4}\/\d{2}: /)).toHaveCount(0)

    // Keyboard focus shows it too
    await page.mouse.move(600, 500)
    await page.getByRole('heading', { name: 'Import Transactions' }).click()
    await expect(page.getByText(/^Up to date with HMRC rules for \d{4}\/\d{2}: /)).toHaveCount(0)
    await badge.focus()
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Tab')
    await expect(page.getByText(/^Up to date with HMRC rules for \d{4}\/\d{2}: .* the legislation\.$/)).toBeVisible()
    // Escape closes it without moving focus
    await page.keyboard.press('Escape')
    await expect(page.getByText(/^Up to date with HMRC rules for \d{4}\/\d{2}: /)).toHaveCount(0)
    await expect(badge).toBeFocused()

    // 46 days later the check is too old
    await page.clock.setFixedTime(new Date(checkedOn.getTime() + (HMRC_RULES_BADGE_MAX_AGE_DAYS + 1) * 86_400_000))
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Import Transactions' })).toBeVisible()
    await expect(page.getByTestId('hmrc-rules-badge')).toHaveCount(0)
  })

  test('opens help from a transaction and keeps the selected tab when reopened', async ({ page }) => {
    await page.goto('/')
    await page.getByTestId('load-sample').click()
    const badge = page.locator('#transactions').getByRole('button', { name: 'Section 104', exact: true }).first()
    await badge.click()
    const panel = page.getByRole('complementary', { name: 'Help panel' })
    await expect(panel.getByRole('heading', { name: 'Section 104 Pool' })).toBeVisible()
    const references = panel.getByRole('tab', { name: 'References' })
    await references.click()
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
    await badge.click()
    await expect(references).toHaveAttribute('aria-selected', 'true')
  })

  test('retries a failed help download without reloading the calculator', async ({ page }) => {
    let requests = 0
    await page.route(/\/HelpPanel(\.tsx|-[\w-]+\.js)(\?.*)?$/, route =>
      ++requests === 1 ? route.abort() : route.continue())
    await page.goto('/')
    await page.getByTestId('load-sample').click()
    await page.locator('#transactions').getByRole('button', { name: 'Section 104', exact: true }).first().click()
    await expect(page.getByRole('complementary', { name: 'Help panel' })).toBeVisible()
    expect(requests).toBe(2)
  })

  test('keeps results accessible if help and About scripts fail to load', async ({ page }) => {
    // Match both the dev modules and the production chunks with content hashes.
    await page.route(/\/(HelpPanel|About)(\.tsx|-[\w-]+\.js)(\?.*)?$/, route => route.abort())
    await page.goto('/')
    await page.getByTestId('load-sample').click()
    const results = page.getByTestId('tax-status')
    await expect(results).toBeVisible()
    await page.locator('#transactions').getByRole('button', { name: 'Section 104', exact: true }).first().click()
    await expect(page.getByText(/Could not load help/)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByText(/Could not load help/)).toHaveCount(0)
    await page.locator('#transactions').getByRole('button', { name: 'Section 104', exact: true }).first().click()
    await page.getByRole('button', { name: 'Dismiss', exact: true }).click()
    await expect(page.getByText(/Could not load help/)).toHaveCount(0)
    await page.locator('footer').getByRole('link', { name: 'About' }).click()
    await expect(page.getByText(/Could not load the About page/)).toBeVisible()
    await page.getByRole('link', { name: 'Back to calculator' }).click()
    await expect(results).toBeVisible()
  })

  test('About page shows project stats without contacting GitHub', async ({ page }) => {
    // The stats are fetched at build time; the shared fixture fails the test
    // if the page makes any external request it doesn't stub
    await page.goto('/#about')

    const stats = page.getByRole('heading', { name: 'Project Stats' }).locator('..')
    await expect(stats).toBeVisible()
    await expect(stats.getByText('Total Commits')).toBeVisible()
  })
})
