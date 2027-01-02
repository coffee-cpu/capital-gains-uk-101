import { test, expect } from './fixtures'
import path from 'path'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

test.describe('CSV Import', () => {
  test('should import Schwab CSV successfully', async ({ page }) => {
    await page.goto('/')

    // Find the file input
    const fileInput = page.locator('input[type="file"]')
    await expect(fileInput).toBeVisible()

    // Upload the test CSV file
    const filePath = path.join(__dirname, 'fixtures', 'schwab-sample.csv')
    await fileInput.setInputFiles(filePath)

    // Wait for success message
    await expect(page.getByText(/file\(s\) imported successfully/i)).toBeVisible({ timeout: 10000 })

    // Check that the success message shows the correct number of transactions
    // 10 transactions: NRA Tax Adj is emitted as a separate TAX transaction
    await expect(page.getByText(/10 total transactions/i)).toBeVisible()

    // Verify transactions table is visible (exact match to avoid ambiguity)
    await expect(page.getByRole('heading', { name: 'Transactions', exact: true })).toBeVisible()

    // Check for some transaction data
    await expect(page.getByText('AAPL').first()).toBeVisible()
    await expect(page.getByText('MSFT').first()).toBeVisible()
    await expect(page.getByText('GOOGL').first()).toBeVisible()
  })

  test('should show error for invalid CSV', async ({ page }) => {
    await page.goto('/')

    // Create a temporary invalid CSV
    const fileInput = page.locator('input[type="file"]')

    // Upload a non-CSV file (use the index.html as a dummy)
    const invalidPath = path.join(__dirname, '..', 'index.html')
    await fileInput.setInputFiles(invalidPath)

    // Should show error
    await expect(page.getByText(/Import Error/i)).toBeVisible({ timeout: 10000 })
  })

  test('should display correct transaction details', async ({ page }) => {
    await page.goto('/')

    // Upload CSV
    const fileInput = page.locator('input[type="file"]')
    const filePath = path.join(__dirname, 'fixtures', 'schwab-sample.csv')
    await fileInput.setInputFiles(filePath)

    // Wait for import
    await expect(page.getByText(/file\(s\) imported successfully/i)).toBeVisible({ timeout: 10000 })

    // Check that transactions are displayed (use exact match to avoid ambiguity)
    await expect(page.getByText('10 total', { exact: true })).toBeVisible()

    // Check for BUY/SELL badges
    await expect(page.locator('.bg-green-100').first()).toBeVisible() // BUY badge
    await expect(page.locator('.bg-red-100').first()).toBeVisible() // SELL badge

    // Verify specific transaction symbols
    await expect(page.getByText('AAPL').first()).toBeVisible()
    await expect(page.getByText('Charles Schwab').first()).toBeVisible()
  })

  test('should import multiple CSV files successfully', async ({ page }) => {
    await page.goto('/')

    // Find the file input
    const fileInput = page.locator('input[type="file"]')
    await expect(fileInput).toBeVisible()

    // Upload multiple test CSV files
    const filePath1 = path.join(__dirname, 'fixtures', 'schwab-sample.csv')
    const filePath2 = path.join(__dirname, 'fixtures', 'generic-sample.csv')
    await fileInput.setInputFiles([filePath1, filePath2])

    // Wait for success message
    await expect(page.getByText(/file\(s\) imported successfully/i)).toBeVisible({ timeout: 15000 })

    // Check that the success message shows multiple files
    await expect(page.getByText(/2 file\(s\) imported successfully/i)).toBeVisible()

    // Verify transactions from both files are visible
    await expect(page.getByText('AAPL').first()).toBeVisible()
    await expect(page.getByText('Charles Schwab').first()).toBeVisible()
  })

  test('should import Trading 212 CSV successfully', async ({ page }) => {
    await page.goto('/')

    // Find the file input
    const fileInput = page.locator('input[type="file"]')
    await expect(fileInput).toBeVisible()

    // Upload the Trading 212 test CSV file
    const filePath = path.join(__dirname, 'fixtures', 'trading212-sample.csv')
    await fileInput.setInputFiles(filePath)

    // Wait for success message
    await expect(page.getByText(/file\(s\) imported successfully/i)).toBeVisible({ timeout: 10000 })

    // Check that the success message shows the correct number of transactions
    await expect(page.getByText(/8 total transactions/i)).toBeVisible()

    // Verify the success message mentions Trading 212
    await expect(page.getByText(/from Trading 212/i)).toBeVisible()
  })

  test('should import newer-format Trading 212 CSV and normalize GBX prices', async ({ page }) => {
    await page.goto('/')

    // Find the file input
    const fileInput = page.locator('input[type="file"]')
    await expect(fileInput).toBeVisible()

    // Upload the newer-format Trading 212 file (Time (UTC), Stamp duty reserve tax, GBX prices)
    const filePath = path.join(__dirname, 'fixtures', 'trading212-new-format.csv')
    await fileInput.setInputFiles(filePath)

    // Wait for success message
    await expect(page.getByText(/file\(s\) imported successfully/i)).toBeVisible({ timeout: 10000 })

    // The fixture has USD withholding on a GBP dividend with no conversion rate.
    await expect(page.getByText(/5 total transactions/i)).toBeVisible()
    await page.getByTestId('issues-panel-toggle').first().click()
    await expect(page.getByText(/Exchange rate is required to convert Withholding tax from USD to GBP/).first()).toBeVisible()

    // Verify the success message mentions Trading 212
    await expect(page.getByText(/from Trading 212/i)).toBeVisible()

    // Verify the GBX-quoted buy (996.20 GBX/share) is shown normalized to GBP
    await expect(page.getByText('RR').first()).toBeVisible()
    await expect(page.getByText('£9.96').first()).toBeVisible()
  })

  test('should import Freetrade CSV successfully', async ({ page }) => {
    await page.goto('/')

    // Find the file input
    const fileInput = page.locator('input[type="file"]')
    await expect(fileInput).toBeVisible()

    // Upload the Freetrade example CSV file
    const filePath = path.join(__dirname, '..', 'public', 'examples', 'freetrade-example.csv')
    await fileInput.setInputFiles(filePath)

    // Wait for success message
    await expect(page.getByText(/file\(s\) imported successfully/i)).toBeVisible({ timeout: 10000 })

    // Verify the success message mentions Freetrade
    await expect(page.getByText(/from Freetrade/i)).toBeVisible()

    // Verify transactions table is visible
    await expect(page.getByRole('heading', { name: 'Transactions', exact: true })).toBeVisible()

    // Check for some transaction data from the Freetrade example
    await expect(page.getByText('TECH').first()).toBeVisible() // TechCorp ticker
    await expect(page.getByText('RTLG').first()).toBeVisible() // RetailGroup ticker
    await expect(page.getByText('GBNK').first()).toBeVisible() // GlobalBank ticker
  })

  test('should import EquatePlus CSV successfully', async ({ page }) => {
    await page.goto('/')

    // Find the file input
    const fileInput = page.locator('input[type="file"]')
    await expect(fileInput).toBeVisible()

    // Upload the EquatePlus test CSV file
    const filePath = path.join(__dirname, 'fixtures', 'equateplus-sample.csv')
    await fileInput.setInputFiles(filePath)

    // Wait for success message
    await expect(page.getByText(/file\(s\) imported successfully/i)).toBeVisible({ timeout: 10000 })

    // Verify the success message mentions EquatePlus
    await expect(page.getByText(/from EquatePlus/i)).toBeVisible()

    // Verify transactions table is visible
    await expect(page.getByRole('heading', { name: 'Transactions', exact: true })).toBeVisible()

    // Check for some transaction data from the EquatePlus example
    await expect(page.getByText('BP').first()).toBeVisible() // BP ticker
    await expect(page.getByText('EquatePlus').first()).toBeVisible()
  })
})

test.describe('Duplicate file detection', () => {
  const header = 'date,type,symbol,currency,name,quantity,price,total,fee,notes\n'
  /** A Generic CSV of exactly `size` bytes (padded in the notes column) */
  function csvOfSize(size: number, row: string): Buffer {
    const base = header + row + ','
    return Buffer.from(base + 'x'.repeat(size - Buffer.byteLength(base) - 1) + '\n')
  }

  test('asks before reimporting a legacy file even if the parser now adds an ISIN', async ({ page }) => {
    await page.goto('/')
    const input = page.locator('input[type="file"]')
    await expect(page.getByTestId('load-sample')).toBeVisible()
    const csv = Buffer.from('date,type,symbol,currency,quantity,price,isin\n2024-06-10,BUY,ACME,GBP,10,5,US0378331005\n')
    await page.evaluate(size => new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('cgt-visualizer')
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const db = request.result
        const tx = db.transaction('transactions', 'readwrite')
        tx.objectStore('transactions').add({
          id: `acme_csv-${size}-1`, source: 'Generic CSV', symbol: 'ACME', date: '2024-06-10',
          type: 'BUY', quantity: 10, price: 5, currency: 'GBP', total: null, fee: null, notes: null, name: null,
        })
        tx.oncomplete = () => { db.close(); resolve() }
        tx.onerror = () => reject(tx.error)
      }
    }), csv.length)
    const file = { name: 'acme.csv', mimeType: 'text/csv', buffer: csv }
    page.once('dialog', dialog => dialog.dismiss())
    await input.setInputFiles(file)
    await expect(page.getByText(/skipped to avoid a possible duplicate/)).toBeVisible()
    await expect(page.getByText('1 total', { exact: true })).toBeVisible()
    page.once('dialog', dialog => dialog.accept())
    await input.setInputFiles(file)
    await expect(page.getByText('2 total', { exact: true })).toBeVisible()
  })

  test('keeps different contents with identical names and sizes, and skips a renamed copy', async ({ page }) => {
    await page.goto('/')
    const fileInput = page.locator('input[type="file"]')
    const files = ['ACME', 'BETA'].map(symbol => ({
      name: 'acme.csv', mimeType: 'text/csv',
      buffer: csvOfSize(150, `2024-06-10,BUY,${symbol},GBP,Acme plc,10,5.00,50.00,0`),
    }))
    await fileInput.setInputFiles(files)
    await expect(page.getByText(/2 total transactions/i)).toBeVisible()
    await fileInput.setInputFiles({ ...files[0], name: 'renamed.csv' })
    await expect(page.getByText(/already imported \(skipped\)/i)).toBeVisible()
  })
})
