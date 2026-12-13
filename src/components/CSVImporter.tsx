import { useState } from 'react'
import { createFileId, describeSkippedRows, importCSVText } from '../lib/import'
import { useTransactionStore, selectTransactions } from '../stores/transactionStore'
import { db, isFileImported, removeSampleData, saveImport } from '../lib/db'
import { BrokerFormatsList } from './BrokerFormatsList'
import { ImportedFilesSummary } from './ImportedFilesSummary'
import { getBrokerDefinition, getEnabledBrokerDefinitions } from '../config/brokers'
import { BrokerType } from '../types/broker'

/** The example a first-time visitor can load to see the app with data in it */
const SAMPLE_BROKER = BrokerType.SCHWAB
const SAMPLE_FILE_NAME = 'sample-portfolio.csv'

export function CSVImporter() {
  const [isProcessing, setIsProcessing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)
  const [isDragging, setIsDragging] = useState(false)
  const [showImportInfo, setShowImportInfo] = useState(false)
  const [processingStatus, setProcessingStatus] = useState<string>('')
  const recalculate = useTransactionStore((state) => state.recalculate)
  const markImportStarted = useTransactionStore((state) => state.markImportStarted)
  const hasTransactions = useTransactionStore((state) => selectTransactions(state).length > 0)
  const isLoadingResults = useTransactionStore((state) => state.isLoading)

  // Build supported brokers text for the upload area
  const enabledBrokers = getEnabledBrokerDefinitions()
  const supportedBrokers = enabledBrokers.map(def => def.displayName).join(', ')
  // Phones get a short line that doesn't grow with each new broker; the full
  // list is under "Supported formats & export guides"
  const SHORT_LIST: BrokerType[] = [BrokerType.SCHWAB, BrokerType.INTERACTIVE_BROKERS, BrokerType.TRADING212]
  const shortBrokers = enabledBrokers.filter(def => SHORT_LIST.includes(def.type)).map(def => def.displayName)
  const supportedBrokersShort = `${shortBrokers.join(', ')} and ${enabledBrokers.length - shortBrokers.length} more`

  /**
   * Import one file. `beforeWrite` runs once the file has parsed, just before
   * anything is stored (used to remove the sample only when a real file works).
   */
  const processFile = async (
    file: File,
    isSample: boolean,
    beforeWrite?: () => Promise<void>
  ): Promise<{ success: boolean; message: string; count?: number }> => {
    try {
      const bytes = await file.arrayBuffer()
      // A real upload of the sample CSV must still replace the temporary sample.
      const digest = await createFileId(bytes)
      const fileId = isSample ? `sample_${digest}` : digest

      if (await isFileImported(fileId)) {
        return {
          success: true,
          message: `"${file.name}" was already imported (skipped)`,
          count: 0
        }
      }

      // Preprocess, parse, detect broker format and normalize to GenericTransaction
      const text = new TextDecoder().decode(bytes)
      const { broker, transactions: parsed, skippedRows } = importCSVText(text, fileId)

      // A pre-digest session has no original bytes to compare. Re-parsing
      // the same export can add fields (e.g. ISIN), defeating row overlap.
      const legacyId = `${file.name.replace(/[^a-z0-9]/gi, '_')}-${file.size}`
      if (!isSample && await isFileImported(legacyId, { ignoreSample: true }) && !window.confirm(
        `A saved import matches "${file.name}" by name and size. It predates content checks, so importing it again could double count trades. Choose OK only if this is a different file.`
      )) {
        return { success: true, message: `"${file.name}" skipped to avoid a possible duplicate`, count: 0 }
      }

      // Add import timestamp
      const importedAt = new Date().toISOString()
      const transactions = parsed.map(tx => ({ ...tx, imported_at: importedAt }))

      await beforeWrite?.()

      await saveImport({
        fileId,
        filename: file.name,
        broker,
        transactionCount: transactions.length,
        importedAt,
        ...(isSample ? { isSample: true } : {}),
      }, transactions)

      return {
        success: true,
        message: `"${file.name}": ${transactions.length} transactions from ${broker}` +
          (skippedRows.length > 0
            ? ` — ${skippedRows.length} row(s) skipped (${describeSkippedRows(skippedRows)})`
            : ''),
        count: transactions.length
      }
    } catch (err) {
      return {
        success: false,
        message: `"${file.name}": ${err instanceof Error ? err.message : 'Failed to import'}`,
        count: 0
      }
    }
  }

  /**
   * Import the files; resolves to whether every file imported. Real files
   * replace the sample portfolio, so it never mixes with the user's figures.
   */
  const processFiles = async (files: File[], { isSample = false } = {}): Promise<boolean> => {
    // Before any file reaches IndexedDB, so the startup check doesn't offer
    // to resume (or clear) what is being imported now
    markImportStarted()
    setIsProcessing(true)
    setError(null)
    setSuccess(null)
    setProcessingStatus('')

    const results = []
    let totalTransactions = 0
    let successCount = 0
    let failCount = 0

    // A real file replaces the sample, but only once one has parsed, so a
    // file that fails doesn't leave the user with nothing
    let replacedSample = false
    const replaceSample = isSample ? undefined : async () => {
      if (await removeSampleData()) replacedSample = true
    }

    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i]
        setProcessingStatus(`Processing file ${i + 1} of ${files.length}: ${file.name}...`)

        const result = await processFile(file, isSample, replaceSample)
        results.push(result)

        if (result.success) {
          successCount++
          totalTransactions += result.count || 0
        } else {
          failCount++
        }
      }

      // Process all transactions from DB (deduplicate, enrich, calculate CGT)
      await recalculate()
    } finally {
      setIsProcessing(false)
      setProcessingStatus('')
    }

    // Show summary
    if (failCount > 0) {
      const errorMessages = results
        .filter(r => !r.success)
        .map(r => r.message)
        .join('\n')
      setError(`${failCount} file(s) failed:\n${errorMessages}`)
    }

    if (successCount > 0) {
      const successMessages = results
        .filter(r => r.success)
        .map(r => r.message)
        .join('\n')
      setSuccess(
        (replacedSample ? 'Removed the sample portfolio.\n' : '') +
        `${successCount} file(s) imported successfully (${totalTransactions} total transactions):\n${successMessages}`
      )
    }

    return failCount === 0
  }

  const loadSample = async () => {
    setError(null)
    setSuccess(null)
    try {
      // A returning visitor can click this before the resume-session dialog
      // appears; importing then would merge the sample into their real data.
      // A leftover sample from last time isn't real data: drop it first
      await removeSampleData()
      if (await db.transactions.count() > 0) {
        setError('You already have imported transactions. Clear all data first if you want to try the sample portfolio.')
        return
      }
      const sampleUrl = getBrokerDefinition(SAMPLE_BROKER)?.exampleFile
      if (!sampleUrl) throw new Error('no example file')
      const response = await fetch(sampleUrl)
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const blob = await response.blob()
      const imported = await processFiles([new File([blob], SAMPLE_FILE_NAME, { type: 'text/csv' })], { isSample: true })
      if (imported) setSuccess(
        'Loaded a sample Charles Schwab portfolio with shares, options and dividends. ' +
        'Your own files will replace it automatically.'
      )
    } catch (err) {
      setError(`Could not load the sample portfolio: ${err instanceof Error ? err.message : 'unknown error'}`)
    }
  }

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = event.target.files
    if (!fileList || fileList.length === 0) return

    const files = Array.from(fileList)
    await processFiles(files)

    // Reset file input
    event.target.value = ''
  }

  const handleDragOver = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setIsDragging(true)
  }

  const handleDragLeave = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setIsDragging(false)
  }

  const handleDrop = async (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setIsDragging(false)

    const fileList = event.dataTransfer.files
    if (!fileList || fileList.length === 0) return

    // Filter only CSV files
    const files = Array.from(fileList).filter(file => file.name.endsWith('.csv'))

    if (files.length === 0) {
      setError('Please upload CSV files only')
      return
    }

    if (files.length < fileList.length) {
      setError(`Skipped ${fileList.length - files.length} non-CSV file(s). Processing ${files.length} CSV file(s)...`)
      // Still process the valid CSV files
    }

    await processFiles(files)
  }

  return (
    <div id="import" className="bg-white shadow rounded-lg p-6 scroll-mt-6">
      <div className="flex flex-col items-start gap-2 sm:flex-row sm:items-center sm:justify-between mb-4">
        <div>
          <h2 className="text-2xl font-semibold text-gray-900">Import Transactions</h2>
          <p className="text-xs text-gray-500 mt-1">All processing happens locally in your browser — your data never leaves your device</p>
          <p className="hidden sm:block text-xs text-gray-500 mt-1">
            Prefer the terminal or an AI agent?{' '}
            <a
              href="https://github.com/coffee-cpu/capital-gains-uk-101/tree/main/packages/cli#readme"
              target="_blank"
              rel="noopener noreferrer"
              className="text-brand-600 underline hover:text-brand-800"
            >
              Use the command-line tool
            </a>
          </p>
        </div>
        <button
          onClick={() => setShowImportInfo(!showImportInfo)}
          className="shrink-0 text-sm text-brand-600 hover:text-brand-800 underline flex items-center gap-1"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
          What to import?
        </button>
      </div>

      {showImportInfo && (
        <div className="rounded-md bg-brand-50 border border-brand-200 p-4 mb-4">
          <div className="flex">
            <div className="flex-shrink-0">
              <svg className="h-5 w-5 text-brand-400" viewBox="0 0 20 20" fill="currentColor">
                <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z" clipRule="evenodd" />
              </svg>
            </div>
            <div className="ml-3">
              <h3 className="text-sm font-medium text-brand-800">What to import</h3>
              <div className="mt-2 text-sm text-brand-700 space-y-2">
                <p>You need to provide the transaction history for <strong>each of your taxable accounts</strong>.</p>
                <p>Leave out ISAs and pensions (SIPPs): gains in those accounts are free of Capital Gains Tax.</p>
                <p>The history should include <strong>ALL transactions</strong> since you first acquired any shares owned during the relevant tax years (even if they were acquired in previous years).</p>
                <p className="text-brand-600 bg-brand-100 p-2 rounded">
                  <strong>Why historical data?</strong> To calculate your gain/loss, we need to know the original purchase price (cost basis) of shares you sold. This requires transaction history from when you first bought them, which may be years ago.
                </p>
                <p className="italic">The calculation is possible once you've gathered all transactions from all your brokers.</p>
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="space-y-4">
        {/* Drag and Drop Area */}
        <div
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={`relative border-2 border-dashed rounded-lg ${hasTransactions ? 'px-4 py-3' : 'p-6 sm:p-8'} text-center transition-colors ${isDragging
            ? 'border-brand-500 bg-brand-50'
            : 'border-gray-300 hover:border-gray-400 bg-gray-50'
            } ${isProcessing ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
        >
          <input
            id="csv-upload"
            type="file"
            title=""
            aria-label="Upload broker CSV files"
            accept=".csv"
            multiple
            onChange={handleFileUpload}
            disabled={isProcessing}
            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer disabled:cursor-not-allowed"
          />

          <div className={hasTransactions ? 'flex items-center justify-center gap-2' : 'flex flex-col items-center'}>
            <svg
              className={`${hasTransactions ? 'w-5 h-5' : 'w-10 h-10 sm:w-12 sm:h-12 mb-2 sm:mb-3'} ${isDragging ? 'text-brand-500' : 'text-gray-400'}`}
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12"
              />
            </svg>
            <p className={`text-sm font-medium text-gray-700 ${hasTransactions ? '' : 'mb-1'}`}>
              {/* Touch screens can't drop files, and they tap rather than click */}
              <span className="pointer-coarse:hidden">
                {hasTransactions ? 'Add more CSV files: drop them here, or click to browse' : 'Drop your CSV files here, or click to browse'}
              </span>
              <span className="hidden pointer-coarse:inline">
                {hasTransactions ? 'Tap to add more CSV files' : 'Tap to choose CSV files'}
              </span>
            </p>
            {!hasTransactions && (
              <p className="text-xs text-gray-500">
                <span className="hidden sm:inline">Supports multiple files • {supportedBrokers}</span>
                <span className="sm:hidden">Several files at once • {supportedBrokersShort}</span>
              </p>
            )}
          </div>
        </div>

        <ImportedFilesSummary />

        {!hasTransactions && !isProcessing && !isLoadingResults && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-gray-600">
            <span>No export to hand?</span>
            <button
              type="button"
              onClick={loadSample}
              data-testid="load-sample"
              className="inline-flex items-center gap-1.5 rounded-md border border-brand-600 px-3 py-1.5 font-medium text-brand-700 hover:bg-brand-50 focus:outline-none focus:ring-2 focus:ring-brand-500"
            >
              Try a sample portfolio
            </button>
          </div>
        )}

        {isProcessing && (
          <div className="flex flex-col gap-2">
            <div className="flex items-center text-brand-600">
              <svg className="animate-spin h-5 w-5 mr-3" viewBox="0 0 24 24">
                <circle
                  className="opacity-25"
                  cx="12"
                  cy="12"
                  r="10"
                  stroke="currentColor"
                  strokeWidth="4"
                  fill="none"
                />
                <path
                  className="opacity-75"
                  fill="currentColor"
                  d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                />
              </svg>
              Processing CSV files...
            </div>
            {processingStatus && (
              <div className="text-sm text-gray-600 ml-8">
                {processingStatus}
              </div>
            )}
          </div>
        )}

        {error && (
          <div className="rounded-md bg-red-50 p-4">
            <div className="flex">
              <div className="flex-shrink-0">
                <svg className="h-5 w-5 text-red-400" viewBox="0 0 20 20" fill="currentColor">
                  <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" />
                </svg>
              </div>
              <div className="ml-3 flex-1 min-w-0">
                <h3 className="text-sm font-medium text-red-800">Import Error</h3>
                <div className="mt-2 text-sm text-red-700 whitespace-pre-wrap break-words">{error}</div>
              </div>
            </div>
          </div>
        )}

        {success && (
          <div className="rounded-md bg-green-50 p-4">
            <div className="flex">
              <div className="flex-shrink-0">
                <svg className="h-5 w-5 text-green-400" viewBox="0 0 20 20" fill="currentColor">
                  <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
                </svg>
              </div>
              <div className="ml-3 flex-1 min-w-0">
                <h3 className="text-sm font-medium text-green-800">Success</h3>
                <div className="mt-2 text-sm text-green-700 whitespace-pre-wrap break-words">{success}</div>
              </div>
            </div>
          </div>
        )}

        <BrokerFormatsList />
      </div>
    </div>
  )
}
