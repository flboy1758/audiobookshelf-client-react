import EreaderSettingsModal from '@/components/ereader/EreaderSettingsModal'
import { DEFAULT_EREADER_SETTINGS } from '@/lib/ereader/ereaderSettings'
import { useState } from 'react'

function SettingsHarness({ isReadAlongAvailable }: { isReadAlongAvailable: boolean }) {
  const [settings, setSettings] = useState(DEFAULT_EREADER_SETTINGS)
  return (
    <>
      <EreaderSettingsModal
        isOpen
        ebookFormat="epub"
        settings={settings}
        isReadAlongAvailable={isReadAlongAvailable}
        onChange={(patch) => setSettings((prev) => ({ ...prev, ...patch }))}
        onClose={() => {}}
      />
      <output data-highlight={String(settings.readAlongHighlight)} />
    </>
  )
}

describe('<EreaderSettingsModal />', () => {
  beforeEach(() => cy.viewport(700, 900))

  it('has no highlight setting for a book without read along', () => {
    cy.mount(<SettingsHarness isReadAlongAvailable={false} />)
    cy.contains('Line spacing').should('exist')
    cy.contains('Highlight').should('not.exist')
  })

  it('turns the highlight off and on', () => {
    cy.mount(<SettingsHarness isReadAlongAvailable />)
    cy.get('output').should('have.attr', 'data-highlight', 'true')
    cy.get('[role="switch"]').click()
    cy.get('output').should('have.attr', 'data-highlight', 'false')
    cy.get('[role="switch"]').click()
    cy.get('output').should('have.attr', 'data-highlight', 'true')
  })
})
