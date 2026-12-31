import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { createDraftPaperStore } from '../../server/draft-paper/draftPaperStore.mjs'
import { createCanonicalConsumerRuntime } from '../../server/paper-canonical/consumerRuntime.mjs'

export async function verifyBoundTeacherAnswers({ root, dbPath, paperId, family, expected }) {
  const previous = [process.env.QUESTION_BANK_DB, process.env.QUESTION_BANK_PAPER_ASSET_ROOT]
  process.env.QUESTION_BANK_DB = dbPath
  process.env.QUESTION_BANK_PAPER_ASSET_ROOT = root
  const openDatabase = () => new DatabaseSync(dbPath, { readOnly: true })
  const bank = openDatabase()
  try {
    const { getQuestionGroupDetail } = await import('../../server/api.mjs')
    const consumption = createCanonicalConsumerRuntime({ rootDir: root, db: bank }).load({ paperId, consumerId: 'print_pdf' })
    const groupId = consumption.selections.find(s => s.familyContractId === family).groupIds[0]
    const detail = getQuestionGroupDetail(groupId, consumption)
    const store = createDraftPaperStore({ getQuestionGroupDetail, openDatabase, paperAssetsDir: root, groupTypeLabels: {} })
    const html = store.buildDraftPrintHtml({ title: paperId, items: [{ groupId, questionGroup: detail }] },
      { versionType: 'teacher', canonicalConsumption: consumption })
    assert(detail.questions.length)
    for (const q of detail.questions) {
      assert.equal(q.answer, expected.get(q.id), q.id)
      assert(html.includes(`【答案】</strong>${q.answer}</p>`), `teacher answer missing for ${q.id}`)
    }
  } finally {
    bank.close()
    for (const [i, name] of ['QUESTION_BANK_DB', 'QUESTION_BANK_PAPER_ASSET_ROOT'].entries()) {
      if (previous[i] === undefined) delete process.env[name]
      else process.env[name] = previous[i]
    }
  }
}
