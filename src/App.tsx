import { lazy, Suspense, useEffect, useState } from 'react'
import { ExampleReport } from './components/ExampleReport'
import { CSVImporter } from './components/CSVImporter'
import { TransactionList } from './components/TransactionList'
import { TaxYearSummary } from './components/TaxYearSummary'
import { Dashboard } from './components/Dashboard'
import { Footer } from './components/Footer'
import { Sidebar } from './components/Sidebar'
import { FlowGuide } from './components/FlowGuide'
import { SessionResumeDialog } from './components/SessionResumeDialog'
import { IssuesPanel } from './components/IssuesPanel'
import { MobileHeader } from './components/MobileHeader'
import { useTransactionStore } from './stores/transactionStore'
import { useHelpPanelStore } from './stores/helpPanelStore'
import { useSettingsStore } from './stores/settingsStore'
import { db, clearAllData, removeSampleData } from './lib/db'

// Retry once before React.lazy caches the unavailable component. Never
// reload automatically while someone is working with their transactions.
async function loadOptionalView(load: () => Promise<React.ComponentType>, fallback: React.ComponentType) {
  try {
    return { default: await load() }
  } catch (error) {
    console.error('Could not load view, retrying', error)
  }
  await new Promise(resolve => setTimeout(resolve, 500))
  try {
    return { default: await load() }
  } catch (error) {
    console.error('Could not load view after retry', error)
    return { default: fallback }
  }
}

const About = lazy(() => loadOptionalView(async () => (await import('./components/About')).About, AboutUnavailable))
const HelpPanel = lazy(() => loadOptionalView(async () => (await import('./components/HelpPanel')).HelpPanel, HelpUnavailable))

function AboutUnavailable() {
  return (
    <main role="alert" className="p-8">
      Could not load the About page. Reload to try again.{' '}
      <a className="underline" href="#">Back to calculator</a>
    </main>
  )
}

function HelpUnavailable() {
  const isOpen = useHelpPanelStore((state) => state.isOpen)
  const setOpen = useHelpPanelStore((state) => state.setOpen)
  useEffect(() => {
    if (!isOpen) return
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', dismiss)
    return () => window.removeEventListener('keydown', dismiss)
  }, [isOpen, setOpen])
  if (!isOpen) return null
  return (
    <div role="alert" className="fixed right-4 top-4 z-40 rounded bg-white p-4 shadow-lg">
      Could not load help. Reload to try again.{' '}
      <button className="underline" onClick={() => setOpen(false)}>Dismiss</button>
    </div>
  )
}

function OnDemandHelp() {
  const isOpen = useHelpPanelStore((state) => state.isOpen)
  // Keep the panel mounted after first use so reopening the same topic keeps its tab.
  const [hasOpened, setHasOpened] = useState(isOpen)
  if (!hasOpened && !isOpen) return null
  if (!hasOpened) setHasOpened(true)

  return (
    <Suspense fallback={isOpen && <p role="status" className="fixed right-4 top-4 z-40 bg-white p-4">Loading help…</p>}>
      <HelpPanel />
    </Suspense>
  )
}

function App() {
  const [currentPage, setCurrentPage] = useState<'calculator' | 'about'>('calculator')
  const [isSidebarOpen, setIsSidebarOpen] = useState(false)
  const [showSessionDialog, setShowSessionDialog] = useState(false)
  const [dbState, setDbState] = useState<'opening' | 'ready' | 'failed'>('opening')
  const [storageError, setStorageError] = useState('')
  const [pendingTransactionCount, setPendingTransactionCount] = useState(0)
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null)
  const [fileSources, setFileSources] = useState<string[]>([])
  const recalculate = useTransactionStore((state) => state.recalculate)

  // Handle hash-based routing
  useEffect(() => {
    const handleHashChange = () => {
      const hash = window.location.hash.slice(1) // Remove the '#'
      setCurrentPage(hash === 'about' ? 'about' : 'calculator')
    }

    // Set initial page based on hash
    handleHashChange()

    // Listen for hash changes
    window.addEventListener('hashchange', handleHashChange)
    return () => window.removeEventListener('hashchange', handleHashChange)
  }, [])

  // Finish the upgrade and session check before mounting any import controls.
  useEffect(() => {
    let cancelled = false
    const openSession = async () => {
      await db.open()
      await useSettingsStore.getState().initializeFromDB()
      const count = await db.transactions.count()
      if (!count || cancelled) return

      const files = await db.imported_files.toArray()
      if (cancelled) return
      if (files.length > 0 && files.every(f => f.isSample)) {
        await removeSampleData()
        return
      }

      setPendingTransactionCount(count)
      const mostRecentFile = files
        .map(f => new Date(f.importedAt))
        .sort((a, b) => b.getTime() - a.getTime())[0]
      setLastUpdated(mostRecentFile || null)
      setFileSources(files.map(f => f.filename))
      setShowSessionDialog(true)
    }
    openSession().then(() => {
      if (!cancelled) setDbState('ready')
    }).catch(error => {
      if (cancelled) return
      console.error('Failed to open the saved session:', error)
      setStorageError(error instanceof Error ? error.name : 'Storage error')
      setDbState('failed')
    })
    return () => { cancelled = true }
  }, [])

  // Load and process transactions from IndexedDB
  const loadTransactions = () => recalculate()

  const handleContinueSession = async () => {
    setShowSessionDialog(false)
    await loadTransactions()
  }

  const handleStartFresh = async () => {
    setShowSessionDialog(false)
    await clearAllData()
  }

  // Render About page
  if (currentPage === 'about') {
    return (
      <div className="flex min-h-screen bg-gray-50">
        <Sidebar currentPage="about" isOpen={isSidebarOpen} onClose={() => setIsSidebarOpen(false)} />
        <div className="flex-1 overflow-auto relative">
          <MobileHeader onMenuToggle={() => setIsSidebarOpen(!isSidebarOpen)} />
          <Suspense fallback={<p role="status" className="p-8">Loading About page…</p>}>
            <About />
          </Suspense>
        </div>
      </div>
    )
  }

  if (dbState === 'failed') {
    return (
      <main role="alert" className="mx-auto max-w-xl space-y-4 p-8">
        <h1 className="text-xl font-semibold">Could not open your saved session</h1>
        <p>The calculator stopped without resetting local storage ({storageError}). Keep this site’s browser data to preserve your imports.</p>
        <p>{storageError === 'VersionError'
          ? 'Your saved session needs a newer version of the calculator. Open the latest version to continue.'
          : 'Close other calculator tabs and try again. If the problem persists, you can import your original files in another browser profile.'}</p>
        <button className="rounded bg-brand-700 px-4 py-2 text-white" onClick={() => window.location.reload()}>Try again</button>
      </main>
    )
  }

  // Render Calculator page
  return (
    <div className="flex min-h-screen bg-gray-50">
      <Sidebar currentPage="calculator" isOpen={isSidebarOpen} onClose={() => setIsSidebarOpen(false)} />

      {/* Main content area */}
      <div className="flex-1 flex flex-col overflow-auto relative">
        <MobileHeader onMenuToggle={() => setIsSidebarOpen(!isSidebarOpen)} />
        <main className="flex-grow">
          <div className="max-w-7xl mx-auto py-6 lg:py-12 px-4 sm:px-6 lg:px-8">
            <div className="space-y-8">
              <FlowGuide />
              {dbState === 'ready' ? <CSVImporter /> : <p role="status">Opening saved data…</p>}
              <ExampleReport />
              {dbState === 'ready' && <IssuesPanel />}
              <TaxYearSummary />
              <Dashboard />
              <TransactionList />
            </div>
          </div>
        </main>

        <Footer />
      </div>

      {/* Help Panel (sticky sidebar on desktop, overlay on mobile) */}
      <OnDemandHelp />

      {/* Session resume dialog */}
      {showSessionDialog && (
        <SessionResumeDialog
          transactionCount={pendingTransactionCount}
          lastUpdated={lastUpdated}
          fileSources={fileSources}
          onContinue={handleContinueSession}
          onStartFresh={handleStartFresh}
        />
      )}
    </div>
  )
}

export default App
