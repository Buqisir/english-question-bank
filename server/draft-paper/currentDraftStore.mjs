// 建好的草稿卷存储，以及当前草稿里有哪些题组。
import { createDraftPaperStore } from './draftPaperStore.mjs'
import { requestPublicationActor } from '../paper-canonical/visibility.mjs'
import { readVisibleUnitPack } from '../unit-pack/routes.mjs'
import { resolveGrammarItemsForRequest } from '../grammar-single-blank/routes.mjs'
import { createDraftBlockKinds } from './draftPaperBlocks.mjs'
import { rootDir, exportDir, paperAssetsDir } from '../config.mjs'
import { openDatabase } from '../user-data/bankDatabase.mjs'
import { openUserDatabase } from '../user-data/userDatabase.mjs'
import { unitPackStore, grammarSingleBlankStore } from '../search/libraryStores.mjs'
import { withQuestionGroupWorkset, isGroupPrintReady, getPrintReadyByGroupId } from '../question-bank/printReady.mjs'
import {
  groupTypeLabels, EMPTY_DRAFT_CONTEXT, selectStoredSourceFields, selectQuestionGroupCards,
  selectBoundedQuestionGroupCards,
} from '../question-bank/questionGroupCards.mjs'
import { getQuestionGroupDetail } from '../question-bank/questionGroupDetail.mjs'
import { loadCanonicalConsumption, resolveCanonicalConsumption } from '../paper-canonical/consumptionAccess.mjs'

// 单句语法填空块按本次请求的发布可见性现取题（只出 ready；取不到的显示「这道题已下线」）。
const draftBlockKinds = createDraftBlockKinds({
  resolveGrammarItems: itemIds => resolveGrammarItemsForRequest({ grammarSingleBlankStore }, itemIds),
  // 单元包一键出纸（BUB-386）：按本次请求的读者现取包（staff 包只给 staff，句子按来源卷当前可见性滤过）；不在请求里取不到。
  readUnitPack: (unitKey, edition) => {
    const actor = requestPublicationActor()
    if (!actor) return null
    return readVisibleUnitPack({ unitPackStore, authMode: actor.authMode, session: actor.session }, unitKey, edition)
  },
})
export const draftPaperStore = createDraftPaperStore({
  exportDir,
  getPrintReadyByGroupId,
  getQuestionGroupDetail,
  groupTypeLabels,
  isGroupPrintReady,
  openDatabase,
  openUserDatabase,
  paperAssetsDir,
  resolveCanonicalConsumption,
  loadCanonicalConsumption,
  rootDir,
  selectQuestionGroupCards,
  selectBoundedQuestionGroupCards,
  selectStoredSourceFields,
  withQuestionGroupWorkset,
  draftBlockKinds,
})

// Real draftContext requires a userDb connection (draft_papers / draft_paper_items live
// there after the M0-1 user-data split). Only the find-questions card-list entry points
// (listQuestionGroups, semanticSearchQuestionGroups, questionBankStewardSearch) call this;
// every other selectQuestionGroupCards caller uses the EMPTY_DRAFT_CONTEXT default — see
// plan.md "store 连接改造清单" / decision 5.
//
// M0-4 (docs/cuts/m0-4-user-scope/plan.md decision 7 / PA MF-1): required userId — this is
// the button-state seam that leaked across users in the M0-1-era bug this plan cites; the
// inner draft_paper_items query below is intentionally NOT re-scoped by user_id (PA SW-2 —
// getCurrentDraftPaperRow already gated `current` on userId, so current.id is already
// owned by this user; draft_paper_items has no user_id column to add one to).
export function getDraftSearchContext(userId) {
  if (typeof userId !== 'string' || !userId) {
    throw new Error('getDraftSearchContext: userId is required')
  }
  const userDb = openUserDatabase({ readOnly: true })
  try {
    const current = draftPaperStore.getCurrentDraftPaperRow(userDb, userId)
    if (!current) return EMPTY_DRAFT_CONTEXT
    const rows = userDb
      .prepare('SELECT group_id FROM draft_paper_items WHERE draft_paper_id = ?')
      .all(current.id)
    return {
      currentDraftPaperId: current.id,
      groupIds: new Set(rows.map((row) => row.group_id)),
    }
  } finally {
    userDb.close()
  }
}
