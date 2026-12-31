import type { FoliateRendererRelocateDetail, FoliateViewElement } from '@/components/ereader/foliate'
import type { ReadAlongClip, ReadAlongTimeline } from '@/lib/ereader/readAlongTimeline'

export const READ_ALONG_ACTIVE_CLASS = 'abs-read-along-active'
/** Added when the highlighted element is a block, like a paragraph, which is filled as a whole instead of line by line */
export const READ_ALONG_BLOCK_CLASS = 'abs-read-along-block'

/** Foliate ignores navigation during a page turn, so try again shortly after */
const NAVIGATION_RETRY_MS = 150
const MAX_NAVIGATION_ATTEMPTS = 5
/** How long to wait for the player to reach a new position. Until then it can still report the old one. */
const SEEK_TIMEOUT_MS = 5000

/**
 * The longest a sentence stays highlighted, in seconds. The last sentence of an audio file can be timed to the end of
 * the file, including minutes of credits. This allows for very slow speech.
 */
function maxHighlightSeconds(text: string): number {
  return Math.max(15, text.length / 5)
}

/**
 * Highlights the text being spoken and keeps it on screen. It only follows the time it is given and never controls the audio.
 * When the reader moves elsewhere in the book, it stops turning pages until the spoken text is on screen again or follow() is called.
 */
export class ReadAlongController {
  readonly #view: FoliateViewElement
  readonly #timeline: ReadAlongTimeline
  readonly #onFollowingChange: (isFollowing: boolean) => void
  readonly #onSentenceDoubleClick: ((time: number) => boolean) | undefined
  readonly #clickDocs = new Set<Document>()
  #time: number | null = null
  #pendingSeek: { from: number | null; to: number; expiresAt: number } | null = null
  #isFollowing = true
  #isNavigating = false
  #isDestroyed = false
  #visibleRange: Range | null
  #highlighted: Element | null = null
  #navigationTarget: ReadAlongClip | number | null = null
  #navigationAttempts = 0
  #retryTimer: ReturnType<typeof setTimeout> | undefined

  constructor(
    view: FoliateViewElement,
    timeline: ReadAlongTimeline,
    onFollowingChange: (isFollowing: boolean) => void,
    /** Returns whether the time was used. If not, the double click selects a word as usual. */
    onSentenceDoubleClick?: (time: number) => boolean
  ) {
    this.#view = view
    this.#timeline = timeline
    this.#onFollowingChange = onFollowingChange
    this.#onSentenceDoubleClick = onSentenceDoubleClick
    this.#visibleRange = view.lastLocation?.range ?? null
    view.renderer.addEventListener('relocate', this.#onRelocate)
    view.addEventListener('load', this.#onLoad)
    const content = this.#getContent()
    if (content) this.#listenForDoubleClicks(content.doc)
  }

  /** Set the player's position in book time, or null when this book is not in the player */
  update(time: number | null): void {
    this.#time = this.#resolveSeek(time)
    this.#sync()
  }

  /** Go to the text being spoken and keep following it */
  follow(): void {
    this.#navigationTarget = null
    this.#setFollowing(true)
    this.#sync()
  }

  /** Go to the text at the position the player is about to move to and follow it. Call this before seeking. */
  followSeek(time: number): void {
    // Keep the first position when seeking again before the player got there
    const from = this.#pendingSeek ? this.#pendingSeek.from : this.#time
    this.#pendingSeek = { from, to: time, expiresAt: Date.now() + SEEK_TIMEOUT_MS }
    this.#time = time
    this.follow()
  }

  /** When the first sentence on the current page is spoken */
  getPageTime(): number | null {
    const content = this.#getContent()
    if (!content) return null

    const clips = this.#timeline.getSectionClips(content.index)
    if (!clips.length) return this.#timeline.getUnsyncedSectionTime(content.index)

    let partlyVisible: ReadAlongClip | null = null
    for (const clip of clips) {
      const element = content.doc.getElementById(clip.fragment)
      if (!element || !this.#isVisible(element)) continue
      // Prefer a sentence that starts on this page over one that continues from the previous page
      if (this.#visibleRange?.comparePoint(element, 0) === 0) return clip.begin
      partlyVisible ??= clip
    }
    return (partlyVisible ?? clips[0]).begin
  }

  destroy(): void {
    this.#isDestroyed = true
    clearTimeout(this.#retryTimer)
    this.#view.renderer?.removeEventListener('relocate', this.#onRelocate)
    this.#view.removeEventListener('load', this.#onLoad)
    for (const doc of this.#clickDocs) {
      doc.removeEventListener('dblclick', this.#onDoubleClick)
    }
    this.#clearHighlight()
  }

  /** The time to use for a time reported by the player, which is the target of a seek until the player gets there */
  #resolveSeek(time: number | null): number | null {
    if (!this.#pendingSeek) return time
    const { from, to, expiresAt } = this.#pendingSeek
    const hasArrived = time === null || from === null || Math.abs(time - to) <= Math.abs(time - from)
    if (!hasArrived && Date.now() < expiresAt) return to
    this.#pendingSeek = null
    return time
  }

  #onRelocate = (event: Event) => {
    const { reason, range } = (event as CustomEvent<FoliateRendererRelocateDetail>).detail
    this.#visibleRange = range ?? null
    // 'anchor' is foliate keeping its place, e.g. after a resize
    const isOwnNavigation = this.#isNavigating && reason === 'navigation'
    if (!isOwnNavigation && reason !== 'anchor') this.#setFollowing(false)
    this.#sync()
  }

  #onLoad = (event: Event) => {
    this.#listenForDoubleClicks((event as CustomEvent<{ doc: Document }>).detail.doc)
  }

  /** Clicks in a chapter do not reach the reader, because Foliate loads each chapter in its own iframe */
  #listenForDoubleClicks(doc: Document): void {
    this.#clickDocs.add(doc)
    doc.addEventListener('dblclick', this.#onDoubleClick)
  }

  #onDoubleClick = (event: MouseEvent) => {
    const doc = event.currentTarget as Document
    const target = event.target as Element
    if (event.defaultPrevented || target.closest?.('a[href], button, input, select, textarea, audio, video')) return
    // A double click selects one word. More than that was selected by dragging.
    const selection = doc.getSelection()
    if (/\s/.test(selection?.toString().trim() ?? '')) return

    const content = this.#getContent()
    if (content?.doc !== doc) return
    const clips = this.#timeline.getSectionClips(content.index)
    for (let element: Element | null = target; element; element = element.parentElement) {
      const clip = element.id && clips.find((c) => c.fragment === element!.id)
      if (clip) {
        if (this.#onSentenceDoubleClick?.(clip.begin)) selection?.removeAllRanges()
        return
      }
    }
  }

  #getContent(): { doc: Document; index: number } | null {
    const content = this.#view.renderer?.getContents?.()[0]
    return content?.doc && content.index !== undefined ? { doc: content.doc, index: content.index } : null
  }

  #isVisible(element: Element): boolean {
    return this.#visibleRange?.startContainer.ownerDocument === element.ownerDocument && this.#visibleRange.intersectsNode(element)
  }

  #setFollowing(isFollowing: boolean): void {
    if (this.#isFollowing === isFollowing) return
    this.#isFollowing = isFollowing
    this.#onFollowingChange(isFollowing)
  }

  #sync(): void {
    if (this.#isDestroyed || this.#isNavigating) return
    const time = this.#time
    const content = this.#getContent()
    if (time === null || !content) {
      this.#clearHighlight()
      return
    }

    const clip = this.#timeline.findClip(time)
    if (!clip) {
      this.#clearHighlight()
      const section = this.#timeline.findUnsyncedSection(time)
      if (this.#isFollowing && section !== null && section !== content.index) void this.#navigate(section)
      return
    }

    const element = clip.sectionIndex === content.index ? content.doc.getElementById(clip.fragment) : null
    if (element && time - clip.begin <= maxHighlightSeconds(element.textContent ?? '')) this.#highlight(element)
    else this.#clearHighlight()

    if (element && this.#isVisible(element)) this.#setFollowing(true)
    else if (this.#isFollowing) void this.#navigate(clip)
  }

  async #navigate(target: ReadAlongClip | number): Promise<void> {
    if (this.#navigationTarget !== target) {
      this.#navigationTarget = target
      this.#navigationAttempts = 0
    }
    if (this.#navigationAttempts >= MAX_NAVIGATION_ATTEMPTS) return
    this.#navigationAttempts++

    clearTimeout(this.#retryTimer)
    this.#isNavigating = true
    try {
      if (typeof target === 'number') await this.#view.renderer.goTo({ index: target })
      else await this.#view.renderer.goTo({ index: target.sectionIndex, anchor: (doc) => doc.getElementById(target.fragment) ?? 0 })
    } catch (error) {
      console.error('[ReadAlong] Failed to go to the text being spoken', error)
    } finally {
      this.#isNavigating = false
      if (!this.#isDestroyed) this.#retryTimer = setTimeout(() => this.#sync(), NAVIGATION_RETRY_MS)
    }
  }

  #highlight(element: Element): void {
    if (this.#highlighted === element) return
    this.#clearHighlight()
    const isBlock = element.ownerDocument.defaultView?.getComputedStyle(element).display !== 'inline'
    element.classList.add(READ_ALONG_ACTIVE_CLASS)
    element.classList.toggle(READ_ALONG_BLOCK_CLASS, isBlock)
    this.#highlighted = element
  }

  #clearHighlight(): void {
    this.#highlighted?.classList.remove(READ_ALONG_ACTIVE_CLASS, READ_ALONG_BLOCK_CLASS)
    this.#highlighted = null
  }
}
