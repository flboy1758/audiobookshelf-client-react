'use client'

import EreaderOverlay from '@/components/ereader/EreaderOverlay'
import { useMediaContext } from '@/contexts/MediaContext'
import { useUser } from '@/contexts/UserContext'
import { useEbookCache } from '@/hooks/useEbookCache'
import { createContext, ReactNode, useCallback, useContext, useMemo, useState } from 'react'

export interface OpenEreaderParams {
  libraryItemId: string
  title: string
  ebookFormat: string
  /** When set, load this specific ebook file instead of the primary ebook */
  fileId?: string
  /** When false, open without resuming saved progress (defaults to true) */
  keepProgress?: boolean
}

interface EreaderSession extends OpenEreaderParams {
  /** Snapshot at open time so progress saves do not re-trigger the reader. */
  savedEbookLocation?: string | number
  savedEbookProgress?: number
}

interface EreaderContextType {
  session: EreaderSession | null
  openEreader: (params: OpenEreaderParams) => void
  closeEreader: () => void
}

const EreaderContext = createContext<EreaderContextType | undefined>(undefined)

/** Holds which ebook is open. It is outside MediaProvider so the player can open the reader; EreaderHost shows it. */
export function EreaderProvider({ children }: { children: ReactNode }) {
  const { userMediaProgress } = useUser()
  const [session, setSession] = useState<EreaderSession | null>(null)

  const openEreader = useCallback(
    (params: OpenEreaderParams) => {
      const keepProgress = params.keepProgress !== false
      const progress = keepProgress ? userMediaProgress.getForLibraryItem(params.libraryItemId) : undefined
      setSession({
        ...params,
        keepProgress,
        savedEbookLocation: keepProgress ? progress?.ebookLocation : undefined,
        savedEbookProgress: keepProgress ? progress?.ebookProgress : undefined
      })
    },
    [userMediaProgress]
  )

  const closeEreader = useCallback(() => {
    setSession(null)
  }, [])

  const value = useMemo(
    () => ({
      session,
      openEreader,
      closeEreader
    }),
    [session, openEreader, closeEreader]
  )

  return <EreaderContext.Provider value={value}>{children}</EreaderContext.Provider>
}

/** Shows the open ebook. Must be used within MediaProvider. */
export function EreaderHost() {
  const { session, closeEreader } = useEreader()
  const { libraryItemIdStreaming } = useMediaContext()
  const fetchEbook = useEbookCache(session?.libraryItemId ?? null, libraryItemIdStreaming)
  if (!session) return null

  return (
    <EreaderOverlay
      isOpen
      libraryItemId={session.libraryItemId}
      title={session.title}
      ebookFormat={session.ebookFormat}
      fileId={session.fileId}
      keepProgress={session.keepProgress !== false}
      savedEbookLocation={session.savedEbookLocation}
      savedEbookProgress={session.savedEbookProgress}
      fetchEbook={fetchEbook}
      onClose={closeEreader}
    />
  )
}

export function useEreader() {
  const context = useContext(EreaderContext)
  if (context === undefined) {
    throw new Error('useEreader must be used within an EreaderProvider')
  }
  return context
}
