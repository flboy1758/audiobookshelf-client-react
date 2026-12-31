import type { FoliateBook, FoliateViewElement } from '@/components/ereader/foliate'
import { READ_ALONG_ACTIVE_CLASS, ReadAlongController } from '@/lib/ereader/readAlongController'
import { ReadAlongTimeline, type ReadAlongClip } from '@/lib/ereader/readAlongTimeline'

const SENTENCES = 200

function chapterUrl(name: string): string {
  const sentences = Array.from(
    { length: SENTENCES },
    (_, i) => `<p><span id="${name}-s${i}">Sentence ${i} of chapter ${name}, with some more words.</span></p>`
  )
  return URL.createObjectURL(new Blob([`<!DOCTYPE html><html><head></head><body>${sentences.join('')}</body></html>`], { type: 'text/html' }))
}

/** One sentence per second. Chapter b (100s to 200s in the audio) has no sync data. The last clip includes long credits. */
const clips: ReadAlongClip[] = [
  ...Array.from({ length: 100 }, (_, i) => ({ begin: i, end: i + 1, sectionIndex: 0, fragment: `a-s${i}` })),
  ...Array.from({ length: 100 }, (_, i) => ({ begin: 200 + i, end: i === 99 ? 700 : 201 + i, sectionIndex: 2, fragment: `c-s${i}` }))
]

describe('ReadAlongController', () => {
  let view: FoliateViewElement
  let controller: ReadAlongController
  let isFollowing: boolean
  let clickedTimes: number[]
  let isSeekable: boolean

  const content = () => view.renderer.getContents!()[0]
  const highlighted = () => [...content().doc!.querySelectorAll(`.${READ_ALONG_ACTIVE_CLASS}`)].map((element) => element.id)
  const expectSection = (index: number) => cy.wrap(null).should(() => expect(content().index).to.equal(index))
  const expectHighlighted = (...ids: string[]) => cy.wrap(null).should(() => expect(highlighted()).to.deep.equal(ids))
  const expectFollowing = (expected: boolean) => cy.wrap(null).should(() => expect(isFollowing).to.equal(expected))
  const update = (time: number | null) => cy.then(() => controller.update(time))
  const doubleClick = (element: Element) => element.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
  const turnPage = () =>
    cy.then(async () => {
      await view.goRight()
    })

  beforeEach(() => {
    // Raised by the foliate paginator when it lays out a page before the chapter has loaded, and harmless
    cy.on('uncaught:exception', (error) => !/ResizeObserver loop|Cannot destructure property 'style' of 'el'/.test(error.message))
    cy.mount('')
    cy.then(async () => {
      await import('foliate-js/view.js')
      const container = document.createElement('div')
      container.style.cssText = 'position:fixed;inset:0;background:white'
      document.body.append(container)
      view = document.createElement('foliate-view') as FoliateViewElement
      view.style.cssText = 'display:block;width:100%;height:100%'
      container.append(view)

      const book = {
        sections: ['a', 'b', 'c'].map((name) => ({ id: name, load: () => chapterUrl(name), unload: () => {}, size: 1000 }))
      }
      await view.open(book as unknown as FoliateBook)
      await view.renderer.goTo({ index: 0 })
      isFollowing = true
      clickedTimes = []
      isSeekable = true
      controller = new ReadAlongController(
        view,
        new ReadAlongTimeline(clips),
        (value) => (isFollowing = value),
        (time) => {
          clickedTimes.push(time)
          return isSeekable
        }
      )
    })
  })

  afterEach(() => {
    controller.destroy()
    view.close()
    view.parentElement?.remove()
  })

  it('highlights one sentence at a time and turns pages to keep it on screen', () => {
    update(0.5)
    expectHighlighted('a-s0')
    update(90.5)
    expectHighlighted('a-s90')
    cy.wrap(null).should(() => expect(controller.getPageTime()).to.be.within(50, 90))
    expectFollowing(true)
  })

  it('shows a chapter without sync data, unhighlighted, and continues after it', () => {
    update(99.5)
    expectHighlighted('a-s99')
    update(150)
    expectSection(1)
    expectHighlighted()
    cy.then(() => expect(controller.getPageTime()).to.equal(100))
    update(200.5)
    expectSection(2)
    expectHighlighted('c-s0')
    expectFollowing(true)
  })

  it('stays where the reader turned to until asked to follow again', () => {
    update(0.5)
    expectHighlighted('a-s0')
    turnPage()
    expectFollowing(false)
    update(1.5)
    cy.wait(400)
    cy.then(() => expect(controller.getPageTime()).to.be.greaterThan(2))
    cy.then(() => controller.follow())
    expectFollowing(true)
    cy.wrap(null).should(() => expect(controller.getPageTime()).to.equal(0))
  })

  it('follows again when the audio reaches the page the reader turned to', () => {
    update(0.5)
    expectHighlighted('a-s0')
    turnPage()
    expectFollowing(false)
    cy.then(() => controller.update(controller.getPageTime()! + 0.5))
    expectFollowing(true)
  })

  it('goes to the target of a seek while the player still reports the old position', () => {
    update(0.5)
    expectHighlighted('a-s0')
    cy.then(() => controller.followSeek(90.01))
    expectHighlighted('a-s90')
    update(0.6)
    cy.wait(400)
    expectHighlighted('a-s90')
    update(90.1)
    expectHighlighted('a-s90')
    // The seek is done, so the player is trusted again
    update(0.7)
    expectHighlighted('a-s0')
  })

  it('goes to the last of two seeks while the player still reports the old position', () => {
    update(0.5)
    expectHighlighted('a-s0')
    cy.then(() => {
      controller.followSeek(90.01)
      controller.followSeek(50.01)
    })
    update(0.6)
    cy.wait(400)
    expectHighlighted('a-s50')
  })

  it('goes back to the reported position when a seek never happens', () => {
    update(0.5)
    expectHighlighted('a-s0')
    cy.then(() => {
      cy.clock(Date.now(), ['Date'])
      controller.followSeek(90.01)
    })
    cy.tick(5001)
    update(0.6)
    expectHighlighted('a-s0')
  })

  it('reports the time of a double clicked sentence, also in chapters loaded later', () => {
    cy.then(() => doubleClick(content().doc!.getElementById('a-s3')!))
    update(200.5)
    expectSection(2)
    cy.then(() => doubleClick(content().doc!.getElementById('c-s2')!))
    cy.then(() => expect(clickedTimes).to.deep.equal([3, 202]))
  })

  it('ignores single clicks and double clicks on links, outside sentences and when several words are selected', () => {
    cy.then(() => {
      const doc = content().doc!
      const sentence = doc.getElementById('a-s1')!
      const link = doc.createElement('a')
      link.href = '#a-s2'
      sentence.append(link)
      sentence.click()
      doubleClick(link)
      doubleClick(doc.body)
      doc.getSelection()!.selectAllChildren(sentence)
      doubleClick(sentence)
      expect(clickedTimes).to.deep.equal([])
    })
  })

  it('clears the word a double click selects, but only when the audio moves', () => {
    cy.then(() => {
      const doc = content().doc!
      const sentence = doc.getElementById('a-s1')!
      const selectWord = () => doc.getSelection()!.setBaseAndExtent(sentence.firstChild!, 0, sentence.firstChild!, 'Sentence'.length)
      isSeekable = false
      selectWord()
      doubleClick(sentence)
      expect(doc.getSelection()!.toString()).to.equal('Sentence')
      isSeekable = true
      doubleClick(sentence)
      expect(doc.getSelection()!.toString()).to.equal('')
      expect(clickedTimes).to.deep.equal([1, 1])
    })
  })

  it('clears the highlight during credits and when the player closes', () => {
    update(299.5)
    expectHighlighted('c-s99')
    update(500)
    expectHighlighted()
    update(0.5)
    expectHighlighted('a-s0')
    update(null)
    expectHighlighted()
  })
})
