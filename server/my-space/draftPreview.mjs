// 个人空间首页的草稿卷小样（BUB-571）：桌上那张卷子要印着这份卷自己的字，所以读第一个题组的一小段正文。
// - 只读开头几百字和前几道题干，不读整卷、不排版；一次首页最多读两份草稿卷，各看最前面几个题组。
// - 读者现在看不到的题组（原卷撤回）跳过，和草稿卷页同一口径（visibility.mjs）。
// - 听力组只给题干：听力原文印出来就是把答案摆在桌上。
import { groupHidden, paperHidden } from '../paper-canonical/visibility.mjs'

const GROUPS_TRIED = 4
const TEXT_MAX = 1100
const PARAGRAPHS_MAX = 6
const STEMS_MAX = 3
const STEM_MAX = 140

const defaultVisibility = {
  paperHidden: id => Boolean(id && paperHidden(id)),
  groupHidden: id => Boolean(groupHidden(id)),
}

/** 空号写成「__41__」存着，纸上印成空格里的号；图、表在正文里只有一个占位号（[表: fig-…]），小样里去掉。 */
function plain(text) {
  return String(text ?? '').replace(/\[[^\]\n]{0,8}[:：]?\s*fig-[^\]\n]*\]/g, '')
    .replace(/_{2,}\s*(\d+)\s*_{2,}/g, '\u00a0$1\u00a0').replace(/[ \t]+/g, ' ').trim()
}

export function readDraftPreview({ userDb, bankDb, draftPaperId, visibility = defaultVisibility }) {
  if (!bankDb || !draftPaperId) return null
  const items = userDb.prepare(`SELECT group_id AS groupId, source_paper_id AS paperId FROM draft_paper_items
    WHERE draft_paper_id = ? ORDER BY order_index ASC, created_at ASC LIMIT ?`).all(draftPaperId, GROUPS_TRIED)
  const group = bankDb.prepare(`SELECT g.group_type AS groupType, substr(p.material_text, 1, ?) AS text
    FROM question_groups g JOIN passages p ON p.id = g.passage_id WHERE g.id = ?`)
  for (const item of items) {
    if (visibility.paperHidden(item.paperId) || visibility.groupHidden(item.groupId)) continue
    const row = group.get(TEXT_MAX, item.groupId)
    if (!row) continue
    const paragraphs = row.groupType === 'listening' ? []
      : String(row.text).split(/\r?\n+/).map(plain).filter(Boolean).slice(0, PARAGRAPHS_MAX)
    const stems = bankDb.prepare(`SELECT question_no AS no, substr(stem, 1, ?) AS stem FROM questions
      WHERE group_id = ? ORDER BY display_order ASC, id ASC LIMIT ?`).all(STEM_MAX, item.groupId, STEMS_MAX)
      .map(question => ({ no: String(question.no || ''), stem: plain(question.stem) })).filter(question => question.stem)
    if (paragraphs.length || stems.length) return { groupType: row.groupType, paragraphs, stems }
  }
  return null
}
