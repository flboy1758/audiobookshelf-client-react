import { buildReadAlongTimeline, parseClock, parseOverlayDocument, type OverlayClip, type ReadAlongTrack } from '@/lib/ereader/readAlongTimeline'

const track = (filename: string, startOffset: number, duration: number, chapterLengths: number[] = []): ReadAlongTrack => {
  let start = 0
  return {
    metadata: { filename },
    startOffset,
    duration,
    chapters: chapterLengths.map((length, id) => {
      const chapter = { id, start, end: start + length, title: `${id + 1}` }
      start += length
      return chapter
    })
  }
}

const clip = (audioHref: string, begin: number, end: number, sectionIndex: number, fragment = 's0'): OverlayClip => ({
  audioHref,
  begin,
  end,
  sectionIndex,
  fragment
})

describe('readAlongTimeline', () => {
  it('parses SMIL clock values', () => {
    expect(parseClock('12.345s')).to.equal(12.345)
    expect(parseClock('12.5')).to.equal(12.5)
    expect(parseClock('1:02:03.5')).to.equal(3723.5)
    expect(parseClock('02:03')).to.equal(123)
    expect(parseClock('1.5min')).to.equal(90)
    expect(parseClock('500ms')).to.equal(0.5)
    expect(parseClock('soon')).to.equal(null)
    expect(parseClock(null)).to.equal(null)
  })

  it('reads overlays with paths relative to the overlay file', () => {
    const doc = new DOMParser().parseFromString(
      `<smil xmlns="http://www.w3.org/ns/SMIL"><body><seq>
        <par><text src="../text/one%20two.html#id1-s0"/><audio src="../Audio/My%20Book.m4b" clipBegin="1.5s" clipEnd="3s"/></par>
        <par><text src="../text/missing.html#x"/><audio src="../Audio/My%20Book.m4b" clipBegin="3s" clipEnd="4s"/></par>
      </seq></body></smil>`,
      'application/xml'
    )
    expect(parseOverlayDocument(doc, 'MediaOverlays/one.smil', new Map([['text/one two.html', 4]]))).to.deep.equal([
      clip('Audio/My Book.m4b', 1.5, 3, 4, 'id1-s0')
    ])
  })

  it('places Storyteller v2 pieces by chapter number, not by adding up the pieces before them', () => {
    // Chapters 1 (credits) and 3 matched no text, so their pieces are not in the EPUB
    const timeline = buildReadAlongTimeline(
      [clip('Audio/00001-00004.mp4', 0, 50, 5), clip('Audio/00001-00002.mp4', 0, 60, 2), clip('Audio/00001-00002.mp4', 60, 100, 2, 's1')],
      [track('Book.m4b', 0, 380, [27, 100, 200, 50])]
    )!
    expect(timeline.clips.map(({ begin, end }) => [begin, end])).to.deep.equal([
      [27, 87],
      [87, 127],
      [327, 377]
    ])
    expect(timeline.findClip(10)).to.equal(null)
    expect(timeline.findClip(87)?.fragment).to.equal('s1')
    expect(timeline.findClip(200)).to.equal(null)
    expect(timeline.findUnsyncedSection(200)).to.equal(3)
    expect(timeline.getUnsyncedSectionTime(3)).to.equal(127)
    expect(timeline.getUnsyncedSectionTime(0)).to.equal(27)
  })

  it('uses the file number and the start of each audio file for books with several files', () => {
    const tracks = [track('a.m4b', 0, 100, [40, 60]), track('b.mp3', 100, 30)]
    const timeline = buildReadAlongTimeline([clip('Audio/00001-00002.mp4', 0, 60, 0), clip('Audio/00002-00001.mp3', 0, 30, 1)], tracks)!
    expect(timeline.clips.map(({ begin }) => begin)).to.deep.equal([40, 100])
  })

  it('matches whole files by name, whatever their extension', () => {
    const tracks = [track('Part 1.m4b', 0, 100), track('Part 2.m4b', 100, 100)]
    const timeline = buildReadAlongTimeline([clip('Audio/Part 2.mp4', 5, 10, 1)], tracks)!
    expect(timeline.clips[0].begin).to.equal(105)
  })

  it('matches an M4B made from the EPUB, which has the pieces in order without their numbers', () => {
    // The first text is matched with the last audio
    const clips = [clip('Audio/00001-00005.mp4', 0, 50, 0), clip('Audio/00001-00002.mp4', 0, 99.5, 1), clip('Audio/00001-00003.mp4', 0, 200, 2)]
    // The second piece has two chapters
    const timeline = buildReadAlongTimeline(clips, [track('Book.m4b', 0, 350, [100, 80, 120, 50])])!
    expect(timeline.clips.map(({ begin }) => begin)).to.deep.equal([0, 100, 300])

    // A few seconds of closing credits
    expect(buildReadAlongTimeline(clips, [track('Book.m4b', 0, 355, [100, 80, 120, 55])])!.clips.map(({ begin }) => begin)).to.deep.equal([0, 100, 300])
    expect(buildReadAlongTimeline([clip('Audio/00001-00001.mp4', 0, 50, 0)], [track('Book.m4b', 0, 55, [55])])).to.equal(null)

    // Another length, a chapter without text, and a missing chapter
    expect(buildReadAlongTimeline(clips, [track('Book.m4b', 0, 360, [100, 80, 130, 50])])).to.equal(null)
    expect(buildReadAlongTimeline(clips, [track('Book.m4b', 0, 380, [100, 80, 120, 50, 30])])).to.equal(null)
    expect(buildReadAlongTimeline(clips, [track('Book.m4b', 0, 300, [100, 80, 120])])).to.equal(null)
  })

  it('gives up when any audio does not match', () => {
    const tracks = [track('Book.m4b', 0, 127, [27, 100])]
    expect(buildReadAlongTimeline([clip('Audio/00001-00002.mp4', 0, 80, 0)], tracks)).to.equal(null)
    expect(buildReadAlongTimeline([clip('Audio/00001-00003.mp4', 0, 100, 0)], tracks)).to.equal(null)
    expect(buildReadAlongTimeline([clip('Audio/Other.mp3', 0, 100, 0)], tracks)).to.equal(null)
    expect(buildReadAlongTimeline([], tracks)).to.equal(null)
  })
})
