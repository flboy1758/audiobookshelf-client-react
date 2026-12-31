'use client'

import { getExpandedLibraryItemAction, getPlayableLibraryItemAction } from '@/app/actions/mediaActions'
import type { FoliateViewElement } from '@/components/ereader/foliate'
import { useMediaContext } from '@/contexts/MediaContext'
import { useGlobalToast } from '@/contexts/ToastContext'
import { useTypeSafeTranslations } from '@/hooks/useTypeSafeTranslations'
import { ReadAlongController } from '@/lib/ereader/readAlongController'
import { buildReadAlongTimeline, loadOverlayClips } from '@/lib/ereader/readAlongTimeline'
import { getPlayerProgress, subscribePlayerProgress } from '@/lib/player/playerProgressStore'
import { isBookLibraryItem, isBookMetadata, PlayerState } from '@/types/api'
import { useCallback, useEffect, useRef, useState } from 'react'

/** The player's position belongs to the loaded book only in these states */
const POSITION_STATES = new Set([PlayerState.LOADED, PlayerState.PLAYING, PlayerState.PAUSED, PlayerState.FINISHED])

/** Added when seeking to a sentence, in seconds. Players can round the time down, which would be the end of the sentence before. */
const SEEK_MARGIN = 0.01

/**
 * Highlights the text the audio player is speaking, for EPUBs with media overlays that match the item's audio.
 * The player is the only clock, so opening or closing the reader never affects playback.
 */
export function useReadAlong(libraryItemId: string, view: FoliateViewElement | null) {
  const t = useTypeSafeTranslations()
  const { showToast } = useGlobalToast()
  const { isStreaming, playerControls, playerLoadState, playItem, beginPlayRequest } = useMediaContext()
  const [controller, setController] = useState<ReadAlongController | null>(null)
  const [isFollowing, setIsFollowing] = useState(true)
  const [isStarting, setIsStarting] = useState(false)
  const isActive = isStreaming(libraryItemId)
  const hasPosition = isActive && POSITION_STATES.has(playerLoadState)

  const handleMismatchRef = useRef(() => {})
  handleMismatchRef.current = () => showToast(t('ToastReadAlongAudioMismatch'), { type: 'warning' })

  const handleSentenceDoubleClickRef = useRef<(time: number) => boolean>(() => false)
  handleSentenceDoubleClickRef.current = (time) => {
    if (!hasPosition) return false
    controller?.followSeek(time + SEEK_MARGIN)
    playerControls.seek(time + SEEK_MARGIN)
    return true
  }

  useEffect(() => {
    if (!view?.book || view.isFixedLayout) return
    const { book } = view
    let created: ReadAlongController | null = null
    let cancelled = false

    void (async () => {
      try {
        const clips = await loadOverlayClips(book)
        if (cancelled || !clips.length) return

        const libraryItem = await getExpandedLibraryItemAction(libraryItemId)
        if (cancelled || !isBookLibraryItem(libraryItem) || !libraryItem.media.tracks?.length) return

        const timeline = buildReadAlongTimeline(clips, libraryItem.media.tracks)
        if (!timeline) {
          handleMismatchRef.current()
          return
        }
        created = new ReadAlongController(view, timeline, setIsFollowing, (time) => handleSentenceDoubleClickRef.current(time))
        setIsFollowing(true)
        setController(created)
      } catch (error) {
        // The book can still be read normally
        console.error('[ReadAlong] Failed to load sync data', error)
      }
    })()

    return () => {
      cancelled = true
      created?.destroy()
      setController(null)
    }
  }, [libraryItemId, view])

  useEffect(() => {
    if (!controller || !hasPosition) return
    const update = () => controller.update(getPlayerProgress().currentTime)
    update()
    return subscribePlayerProgress(update)
  }, [controller, hasPosition])

  useEffect(() => {
    if (!isActive) controller?.update(null)
  }, [controller, isActive])

  const follow = useCallback(() => controller?.follow(), [controller])

  const listenFromPage = useCallback(async () => {
    const pageTime = controller?.getPageTime()
    if (!controller || pageTime == null) return
    const time = pageTime + SEEK_MARGIN

    if (isActive) {
      controller.followSeek(time)
      playerControls.seek(time)
      if (playerLoadState !== PlayerState.PLAYING) playerControls.play()
      return
    }

    const isCurrentRequest = beginPlayRequest()
    setIsStarting(true)
    try {
      const libraryItem = await getPlayableLibraryItemAction(libraryItemId)
      if (!isCurrentRequest() || !isBookLibraryItem(libraryItem)) return
      const { metadata, duration, coverPath } = libraryItem.media
      controller.follow()
      await playItem({
        libraryItem,
        startTime: time,
        queueItems: [
          {
            libraryItemId,
            libraryId: libraryItem.libraryId,
            episodeId: null,
            title: metadata.title ?? '',
            subtitle: isBookMetadata(metadata) ? (metadata.authors ?? []).map((author) => author.name).join(', ') : '',
            caption: '',
            duration: duration ?? null,
            coverPath: coverPath ?? null
          }
        ]
      })
    } catch (error) {
      console.error('[ReadAlong] Failed to start playback', error)
      showToast(t('ToastFailedToLoadData'), { type: 'error' })
    } finally {
      setIsStarting(false)
    }
  }, [beginPlayRequest, controller, isActive, libraryItemId, playItem, playerControls, playerLoadState, showToast, t])

  return { isAvailable: controller !== null, isActive, isFollowing, isStarting, follow, listenFromPage }
}
