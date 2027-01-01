import type { FoliateBook } from '@/components/ereader/foliate'
import type { AudioTrack } from '@/types/api'

/** One media overlay entry: a piece of text and when it is spoken, in the time of the audio file it names */
export interface OverlayClip {
  audioHref: string
  begin: number
  end: number
  sectionIndex: number
  fragment: string
}

/** The same entry in book time, which is the time the player uses */
export interface ReadAlongClip {
  begin: number
  end: number
  sectionIndex: number
  fragment: string
}

export type ReadAlongTrack = Pick<AudioTrack, 'startOffset' | 'duration' | 'chapters'> & { metadata: Pick<AudioTrack['metadata'], 'filename'> }

/** How far an embedded audio file may differ from the audio it is matched with, in seconds */
const LENGTH_TOLERANCE = 1

/** How much audio without text there may be at the end of the book, in seconds */
const CLOSING_TOLERANCE = 10

/** The names Storyteller v2 gives to pieces of audio: `<file number>-<chapter number>` */
const PIECE_NAME = /^(\d{5})-(\d{5})$/
/** Audio without text for longer than this is treated as an unsynced part of the book, not a pause */
const UNSYNCED_GAP = 30

const CLOCK_UNITS: Record<string, number> = { h: 3600, min: 60, s: 1, ms: 0.001 }

/** Parse a SMIL clock value: `1:02:03.5`, `02:03.5`, `12.5s`, `12.5` */
export function parseClock(value: string | null | undefined): number | null {
  const text = value?.trim()
  if (!text) return null
  if (/^\d+(?::\d+){1,2}(?:\.\d+)?$/.test(text)) return text.split(':').reduce((total, part) => total * 60 + Number(part), 0)
  const match = text.match(/^(\d+(?:\.\d+)?|\.\d+)(h|min|ms|s)?$/)
  return match ? Number(match[1]) * CLOCK_UNITS[match[2] ?? 's'] : null
}

/** Resolve a link inside the EPUB the way foliate does, so the result can be compared with its section ids */
function resolveHref(href: string, relativeTo: string): string {
  const root = 'https://invalid.invalid/'
  const url = new URL(href, root + relativeTo)
  url.search = ''
  return decodeURI(url.href.replace(root, ''))
}

export function parseOverlayDocument(doc: Document, overlayHref: string, sectionIndexByHref: ReadonlyMap<string, number>): OverlayClip[] {
  const clips: OverlayClip[] = []
  for (const par of doc.getElementsByTagNameNS('*', 'par')) {
    const textSrc = par.getElementsByTagNameNS('*', 'text')[0]?.getAttribute('src')
    const audio = par.getElementsByTagNameNS('*', 'audio')[0]
    const audioSrc = audio?.getAttribute('src')
    if (!textSrc || !audioSrc) continue

    const begin = parseClock(audio.getAttribute('clipBegin')) ?? 0
    const end = parseClock(audio.getAttribute('clipEnd'))
    const [textHref, fragment] = resolveHref(textSrc, overlayHref).split('#')
    const sectionIndex = sectionIndexByHref.get(textHref)
    if (end === null || end <= begin || !fragment || sectionIndex === undefined) continue

    clips.push({ audioHref: resolveHref(audioSrc, overlayHref), begin, end, sectionIndex, fragment })
  }
  return clips
}

/** Read every media overlay in the book. Empty when it has none. */
export async function loadOverlayClips(book: FoliateBook): Promise<OverlayClip[]> {
  const sections = book.sections ?? []
  // Only used to read the sync (SMIL) files. Foliate's own overlay player would play the EPUB's copy of the audio.
  const overlay = sections.some((section) => section.mediaOverlay) ? book.getMediaOverlay?.() : undefined
  if (!overlay) return []

  const sectionIndexByHref = new Map(sections.flatMap((section, index) => (section.id ? [[section.id, index] as const] : [])))
  const hrefs = new Set(sections.flatMap((section) => (section.mediaOverlay ? [section.mediaOverlay.href] : [])))
  const clips = await Promise.all(
    [...hrefs].map(async (href) => {
      const doc = await overlay.loadXML(href)
      return doc ? parseOverlayDocument(doc, href, sectionIndexByHref) : []
    })
  )
  return clips.flat()
}

function fileStem(path: string): string {
  return path
    .split('/')
    .pop()!
    .replace(/\.[^.]+$/, '')
}

function isSameLength(a: number, b: number): boolean {
  return Math.abs(a - b) <= LENGTH_TOLERANCE
}

/**
 * Where an audio file embedded in the EPUB starts in book time, or null if it can't be matched.
 * - Storyteller v3 embeds the original files under their own names.
 * - Storyteller v2 cuts each file at its embedded chapters and names the pieces `<file number>-<chapter number>`. It leaves out
 *   pieces that match no text, so the numbers must be used: adding up the lengths of the pieces before it gives a wrong time.
 */
function getAudioFileOffset(href: string, lastClipEnd: number, tracks: ReadAlongTrack[]): number | null {
  const stem = fileStem(href)
  const sameName = tracks.filter((track) => fileStem(track.metadata.filename) === stem)
  if (sameName.length === 1) return lastClipEnd <= sameName[0].duration + LENGTH_TOLERANCE ? sameName[0].startOffset : null

  const piece = stem.match(PIECE_NAME)
  if (!piece) return null
  const track = tracks[Number(piece[1]) - 1]
  if (!track) return null

  const pieceIndex = Number(piece[2]) - 1
  // The chapters of the audio file itself. The book's chapters can be edited in Audiobookshelf.
  if (!track.chapters?.length) return pieceIndex === 0 && isSameLength(lastClipEnd, track.duration) ? track.startOffset : null
  const chapter = track.chapters[pieceIndex]
  return chapter && isSameLength(lastClipEnd, chapter.end - chapter.start) ? track.startOffset + chapter.start : null
}

/**
 * Where each embedded audio file starts in book time when the audio of the book was made from those files, e.g. an M4B made from
 * the EPUB. Their names and numbers are lost, but they are all there in the same order and each one starts a chapter.
 * Returns null unless the files and chapters line up from start to end.
 */
function getOffsetsInOrder(lastClipEnds: Map<string, number>, tracks: ReadAlongTrack[]): Map<string, number> | null {
  const chapters = tracks.flatMap(({ startOffset, duration, chapters }) =>
    chapters?.length
      ? chapters.map(({ start, end }) => ({ start: startOffset + start, end: startOffset + end }))
      : [{ start: startOffset, end: startOffset + duration }]
  )

  // The server plays numbered pieces in the order of their numbers, which is not always the order of the text
  const files = [...lastClipEnds]
  if (files.every(([href]) => PIECE_NAME.test(fileStem(href)))) files.sort(([a], [b]) => fileStem(a).localeCompare(fileStem(b)))

  const offsets = new Map<string, number>()
  let index = 0
  for (const [href, lastClipEnd] of files) {
    const start = chapters[index]?.start
    if (start === undefined) return null
    // A file can have several chapters
    while (index < chapters.length && chapters[index].end - start < lastClipEnd - LENGTH_TOLERANCE) index++
    if (!chapters[index]) return null
    // Closing credits after the last text do not move any of the text
    const isClosing = index === chapters.length - 1 && offsets.size > 0
    const unspoken = chapters[index].end - start - lastClipEnd
    if (Math.abs(unspoken) > LENGTH_TOLERANCE && !(isClosing && unspoken > 0 && unspoken <= CLOSING_TOLERANCE)) return null
    offsets.set(href, start)
    index++
  }
  return index === chapters.length ? offsets : null
}

export class ReadAlongTimeline {
  /** In the order they are spoken */
  readonly clips: readonly ReadAlongClip[]
  readonly #clipsBySection = new Map<number, ReadAlongClip[]>()

  constructor(clips: ReadAlongClip[]) {
    this.clips = [...clips].sort((a, b) => a.begin - b.begin)
    for (const clip of this.clips) {
      const sectionClips = this.#clipsBySection.get(clip.sectionIndex)
      if (sectionClips) sectionClips.push(clip)
      else this.#clipsBySection.set(clip.sectionIndex, [clip])
    }
  }

  getSectionClips(sectionIndex: number): readonly ReadAlongClip[] {
    return this.#clipsBySection.get(sectionIndex) ?? []
  }

  /** Index of the last clip that starts at or before this time, or -1 */
  #lastStartedIndex(time: number): number {
    let low = 0
    let high = this.clips.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (this.clips[middle].begin <= time) low = middle + 1
      else high = middle
    }
    return low - 1
  }

  findClip(time: number): ReadAlongClip | null {
    const clip = this.clips[this.#lastStartedIndex(time)]
    return clip && time < clip.end ? clip : null
  }

  /** The first section being read aloud without sync data at this time, e.g. a chapter Storyteller could not align */
  findUnsyncedSection(time: number): number | null {
    const index = this.#lastStartedIndex(time)
    const previous = this.clips[index]
    const next = this.clips[index + 1]
    if (!previous || !next || time < previous.end || next.begin - previous.end < UNSYNCED_GAP) return null
    return next.sectionIndex - previous.sectionIndex > 1 ? previous.sectionIndex + 1 : null
  }

  /** When the audio reaches a section that has no clips of its own */
  getUnsyncedSectionTime(sectionIndex: number): number | null {
    const next = this.clips.find((clip) => clip.sectionIndex > sectionIndex)
    const previous = this.clips.findLast((clip) => clip.sectionIndex < sectionIndex)
    if (previous && next && next.begin - previous.end >= UNSYNCED_GAP) return previous.end
    return next?.begin ?? null
  }
}

/**
 * Convert the clips to book time. Returns null unless every embedded audio file matches the audio in Audiobookshelf,
 * because highlighting the wrong text is worse than no highlighting.
 */
export function buildReadAlongTimeline(clips: OverlayClip[], tracks: ReadAlongTrack[]): ReadAlongTimeline | null {
  if (!clips.length || !tracks.length) return null

  const lastClipEnds = new Map<string, number>()
  for (const clip of clips) lastClipEnds.set(clip.audioHref, Math.max(lastClipEnds.get(clip.audioHref) ?? 0, clip.end))

  let offsets: Map<string, number> | null = new Map<string, number>()
  for (const [href, lastClipEnd] of lastClipEnds) {
    const offset = getAudioFileOffset(href, lastClipEnd, tracks)
    if (offset === null) {
      offsets = getOffsetsInOrder(lastClipEnds, tracks)
      if (!offsets) {
        console.warn(`[ReadAlong] No matching audio for ${href} (${lastClipEnd}s)`)
        return null
      }
      break
    }
    offsets.set(href, offset)
  }

  return new ReadAlongTimeline(
    clips.map(({ audioHref, begin, end, sectionIndex, fragment }) => {
      const offset = offsets!.get(audioHref)!
      return { begin: offset + begin, end: offset + end, sectionIndex, fragment }
    })
  )
}
