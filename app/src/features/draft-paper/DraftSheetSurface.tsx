// BUB-325: the draft drawn on the paper page's sheet (same paper, type, spacing
// and numbering as 整卷页). The workbench shows this while editing; the paged
// print (A4 / A3) is only fetched when the teacher asks to see it.
import { lazy, memo, Suspense, useMemo } from 'react'
import type { AppTopbarNav } from '../../components/AppTopbar'
import type { DraftPaperItem, QuestionGroupCard } from '../../domain/questionBank'
import { paperBrowsePageForLazy } from '../paper-browse/paperBrowsePageLoader.ts'

const PaperBrowsePage = lazy(paperBrowsePageForLazy)

const noAdd = async () => ({ kind: 'none' as const })
const noop = () => {}

type DraftSheetSurfaceProps = {
  draftPaperId: string
  title: string
  items: ReadonlyArray<DraftPaperItem>
  questionGroupById: Map<string, QuestionGroupCard>
  shellNav: AppTopbarNav
  onBack: () => void
  onReady: (ready: boolean) => void
}

function sheetItemsKey(items: ReadonlyArray<DraftPaperItem>) {
  // The Canonical paper that owns the group (the stored sourcePaperId is the
  // bank's year__region__name label). Without one the sheet keeps a placeholder.
  return JSON.stringify(items.filter(item => !item.groupMissing)
    .map(item => [item.questionGroup?.canonicalPaperId ?? '', item.groupId]))
}

// The workbench re-renders on every scroll tick (rail highlight) and the sheet is
// heavy, so it only redraws when what it shows changes. The top bar and back
// action are not shown on an embedded sheet.
export const DraftSheetSurface = memo(function DraftSheetSurface({
  draftPaperId, title, items, questionGroupById, shellNav, onBack, onReady,
}: DraftSheetSurfaceProps) {
  const itemsKey = sheetItemsKey(items)
  const sheet = useMemo(() => ({
    title,
    items: (JSON.parse(itemsKey) as [string, string][]).map(([sourcePaperId, groupId]) => ({ sourcePaperId, groupId })),
  }), [title, itemsKey])
  return (
    <div className="draft-sheet-surface" data-draft-sheet="">
      <Suspense fallback={null}>
        <PaperBrowsePage
          // A stable id: the sheet is the draft, not its first source paper.
          paperId={draftPaperId}
          sheet={sheet}
          embeddedSheet
          onEmbeddedScreenReady={onReady}
          questionGroupById={questionGroupById}
          onAddGroupsToBasket={noAdd}
          currentDraftPaperId={draftPaperId}
          currentDraftGroupCount={items.length}
          onOpenDraftPaperWorkbench={noop}
          onBackToWorkbench={onBack}
          shellNav={shellNav}
        />
      </Suspense>
    </div>
  )
}, (before, after) => before.draftPaperId === after.draftPaperId && before.title === after.title
  && before.questionGroupById === after.questionGroupById && before.onReady === after.onReady
  && before.items.length === after.items.length && sheetItemsKey(before.items) === sheetItemsKey(after.items))
