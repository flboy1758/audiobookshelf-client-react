'use client'

import { useSocketEvent } from '@/contexts/SocketContext'
import { fetchEbook, type FetchEbook } from '@/lib/ereader/fetchEbook'
import type { LibraryItem, LibraryItemRemovedPayload } from '@/types/api'
import { useCallback, useEffect, useRef } from 'react'

/**
 * Keeps the last opened ebook while it is open or its item is in the player, so switching between the player and the reader
 * does not download it again. A read-along EPUB can be close to 1 GB, and browsers limit the space for blobs, so only one is kept.
 */
export function useEbookCache(readingItemId: string | null, streamingItemId: string | null): FetchEbook {
  const cacheRef = useRef<{ itemId: string; url: string; blob: Blob } | null>(null)
  const readingItemIdRef = useRef(readingItemId)
  readingItemIdRef.current = readingItemId
  // Changes when an item does, so a download that was already running is not kept
  const versionRef = useRef(0)

  useEffect(() => {
    const itemId = cacheRef.current?.itemId
    if (itemId !== readingItemId && itemId !== streamingItemId) cacheRef.current = null
  }, [readingItemId, streamingItemId])

  const dropItems = useCallback((itemIds: string[]) => {
    versionRef.current++
    if (cacheRef.current && itemIds.includes(cacheRef.current.itemId)) cacheRef.current = null
  }, [])

  // The ebook file may have been replaced
  useSocketEvent<LibraryItem>('item_updated', (item) => dropItems([item.id]), [dropItems])
  useSocketEvent<LibraryItem[]>('items_updated', (items) => dropItems(items.map((item) => item.id)), [dropItems])
  useSocketEvent<LibraryItemRemovedPayload>('item_removed', (item) => dropItems([item.id]), [dropItems])

  return useCallback(async (url) => {
    if (cacheRef.current?.url === url) return cacheRef.current.blob
    cacheRef.current = null

    const itemId = readingItemIdRef.current
    const version = versionRef.current
    const blob = await fetchEbook(url)
    if (itemId && itemId === readingItemIdRef.current && version === versionRef.current) cacheRef.current = { itemId, url, blob }
    return blob
  }, [])
}
