import { createRoot } from 'react-dom/client'
import { AuthLeaseContext } from '../auth/AuthGate.tsx'
import { currentAuthGeneration, currentAuthGenerationNumber } from '../auth/session.ts'
import { PaperBrowsePage } from '../features/paper-browse/PaperBrowsePage.tsx'
import '../index.css'

const search = new URLSearchParams(window.location.search)
const paperId = search.get('paperId') ?? ''

createRoot(document.getElementById('root')!).render(
  <AuthLeaseContext.Provider value={{
    authMode: 'open', user: null, generation: currentAuthGeneration(), generationNumber: currentAuthGenerationNumber(),
  }}>
    <PaperBrowsePage
      paperId={paperId}
      version={search.get('version')}
      reviewRevision={search.get('reviewRevision') ?? undefined}
      focusGroupId={search.get('focusGroupId') ?? undefined}
      questionId={search.get('questionId') ?? undefined}
      lecture={search.get('lecture') === '1'}
      sevenChoicesBankHeading={
        search.get('sevenChoicesBankHeading') === 'present'
          ? 'A-G 选项'
          : search.get('sevenChoicesBankHeading') === 'rare' ? '龘' : undefined
      }
      grammarFillGeometryVariantId={
        search.get('grammarFillGeometryVariant') ?? undefined
      }
      questionGroupById={new Map()}
      onAddGroupsToBasket={async () => ({ kind: 'none' })}
      currentDraftPaperId={null}
      currentDraftGroupCount={0}
      onOpenDraftPaperWorkbench={() => {}}
      onBackToWorkbench={() => {}}
      shellNav={{ user: null, onLogout: () => {} }}
    />
  </AuthLeaseContext.Provider>,
)
