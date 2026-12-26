// 题组能不能出卷的判断，以及一次请求共用的题组工作集。
import {
  withBankPublicationSnapshot, requestBankPublicationSnapshot, runSynchronousBankRead,
} from '../paper-canonical/visibility.mjs'
import { createGroupWorkingSet } from '../paper-canonical/groupWorkingSet.mjs'
import { paperAssetsDir } from '../config.mjs'
import { openDatabase } from '../user-data/bankDatabase.mjs'

const PRINT_READY_GROUP_TYPES = new Set([
  'listening',
  'reading',
  'cloze',
  'seven_choices',
  'grammar_cloze',
  'writing',
  'continuation',
])

export const OBJECTIVE_PRINT_GROUP_TYPES = new Set([
  'listening',
  'reading',
  'cloze',
  'seven_choices',
  'grammar_cloze',
])

const BLANK_IDENTIFIED_PRINT_GROUP_TYPES = new Set([
  'cloze',
  'seven_choices',
  'grammar_cloze',
])

export function normalizePaperAssetGroupType(groupType) {
  const value = String(groupType || '')
  if (value === 'sevenChoices') return 'seven_choices'
  if (value === 'grammarFill') return 'grammar_cloze'
  return value
}

export function paperAssetParagraphText(group) {
  const paragraphs = Array.isArray(group?.passage?.paragraphs) ? group.passage.paragraphs : []
  return paragraphs
    .map((paragraph) => String(paragraph?.text || '').trim())
    .filter(Boolean)
    .join('\n\n')
}

// A blank question is identified by its blank, falling back to its number and
// stem. When the group lists its blanks, the question's blank must be one of them.
function paperAssetBlankIdentity(group, question) {
  const blankIds = Array.isArray(group?.blankIds) ? group.blankIds.map(String) : []
  if (blankIds.length > 0) {
    const blankId = String(question.blankId ?? '').trim()
    return blankIds.includes(blankId) ? blankId : ''
  }
  return [question.blankId, question.questionNo, question.stem]
    .map((value) => String(value ?? '').trim()).find(Boolean) || ''
}

export function getPaperAssetPrintReady(asset, group) {
  const groupType = normalizePaperAssetGroupType(group?.groupType)
  const questionIds = Array.isArray(group?.questionIds) ? group.questionIds.map(String) : []
  const questions = asset?.content?.questions && typeof asset.content.questions === 'object'
    ? asset.content.questions
    : {}
  // A canonical Writing Task deliberately owns its response region rather than
  // Questions. Check its source-owned material before the objective-question
  // gate so a complete same-paper draft can reach the whole-paper validator.
  if (groupType === 'writing' || groupType === 'continuation') {
    if (!paperAssetParagraphText(group)) {
      return { ok: false, reason: '题组缺少材料或提示' }
    }
    return { ok: true, reason: null }
  }
  if (questionIds.length === 0) return { ok: false, reason: '题组没有小题' }

  for (const questionId of questionIds) {
    const question = questions[questionId]
    if (!question) return { ok: false, reason: `paper-asset 引用了不存在的小题 ${questionId}` }
    // A blank in Cloze, Grammar Fill or Seven Choices is identified by its blank:
    // its number sits in the passage and Canonical materialization leaves the
    // stem empty. Other families keep the stem-first identity.
    const identity = BLANK_IDENTIFIED_PRINT_GROUP_TYPES.has(groupType)
      ? paperAssetBlankIdentity(group, question)
      : String(question.stem ?? question.blankId ?? question.questionNo ?? '').trim()
    if (!identity) return { ok: false, reason: '存在空题干' }
    if (['listening', 'reading', 'cloze'].includes(groupType)) {
      const options = Array.isArray(question.options) ? question.options : []
      if (options.length === 0 || options.some((option) => !String(option?.label || '').trim() || !String(option?.text || '').trim())) {
        return { ok: false, reason: '存在空选项' }
      }
    }
  }

  if (groupType === 'seven_choices') {
    const optionBank = Array.isArray(group?.optionBank) ? group.optionBank : []
    if (optionBank.length === 0 || optionBank.some((option) => !String(option?.label || '').trim() || !String(option?.text || '').trim())) {
      return { ok: false, reason: '存在空选项' }
    }
  }

  if (groupType === 'reading' || groupType === 'seven_choices' || groupType === 'cloze') {
    if (!paperAssetParagraphText(group)) return { ok: false, reason: '题组缺少材料或提示' }
  }
  // Grammar Fill blanks live in its passage; older assets carry it as grammarText.
  if (groupType === 'grammar_cloze') {
    if (!paperAssetParagraphText(group) && !String(group?.grammarText || '').trim()) {
      return { ok: false, reason: '题组缺少材料或提示' }
    }
  }

  return { ok: true, reason: null }
}

function computePrintReadyJudgment(group, paperAssetMatch) {
  if (!group) return { ok: false, reason: '题组不存在' }
  if (paperAssetMatch?.identityConflict) {
    return { ok: false, reason: '试卷资产身份不一致' }
  }
  if (!PRINT_READY_GROUP_TYPES.has(group.group_type)) {
    return { ok: false, reason: '题型暂不支持打印' }
  }
  if (group.group_type === 'listening' && !paperAssetMatch) {
    return { ok: false, reason: '听力题组缺少规范试卷资产' }
  }
  if (paperAssetMatch) return getPaperAssetPrintReady(paperAssetMatch.asset, paperAssetMatch.group)

  if (Number(group.question_count || 0) <= 0) return { ok: false, reason: '题组没有小题' }
  if (Number(group.missing_stem_count || 0) > 0) return { ok: false, reason: '存在空题干' }
  if (OBJECTIVE_PRINT_GROUP_TYPES.has(group.group_type) && Number(group.missing_option_count || 0) > 0) {
    return { ok: false, reason: '存在空选项' }
  }
  if ((group.group_type === 'writing' || group.group_type === 'continuation')) {
    const material = String(group.material_text || group.summary || group.instruction || '').trim()
    if (!material) return { ok: false, reason: '写作题组缺少材料或提示' }
  }

  return { ok: true, reason: null }
}

export function makeGroupWorkset(db, reader) {
  return createGroupWorkingSet({
    db, reader, root: paperAssetsDir,
    useDbOnly: row => PRINT_READY_GROUP_TYPES.has(row.group_type) && row.group_type !== 'listening',
  })
}

// A caller with a bank connection borrows it. The HTTP reader is created inside
// the snapshot, even when authorization consulted an earlier request reader.
export function withQuestionGroupWorkset(db, action) {
  const current = requestBankPublicationSnapshot()
  if (current && (!db || db === current.db)) {
    current.workset ??= makeGroupWorkset(current.db, current.reader)
    return runSynchronousBankRead(action, current.workset, current.db)
  }
  const owns = !db
  db ??= openDatabase()
  try {
    return withBankPublicationSnapshot(db, snapshot => {
      const workset = makeGroupWorkset(db, snapshot?.reader)
      if (snapshot) snapshot.workset = workset
      return runSynchronousBankRead(action, workset, db)
    })
  } finally {
    if (owns) db.close()
  }
}

export function isGroupPrintReady(db, groupId) {
  return getPrintReadyByGroupId(db, [groupId]).get(groupId)
}

export function getWorksetPrintReady(workset, groupIds) {
  const matches = workset.resolve(groupIds)
  const rows = workset.printRows(groupIds)
  return new Map([...new Set(groupIds)].map(id => [id, computePrintReadyJudgment(rows.get(id), matches.get(id))]))
}

export function getPrintReadyByGroupId(db, groupIds) {
  const ids = [...new Set(groupIds)]
  if (!ids.length) return new Map()
  return withQuestionGroupWorkset(db, workset => getWorksetPrintReady(workset, ids))
}
