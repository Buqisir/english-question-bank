// 组卷的保存、列表和读取。
import { randomUUID } from 'node:crypto'
import { requestPublicationReader } from '../paper-canonical/visibility.mjs'
import { openDatabase } from '../user-data/bankDatabase.mjs'
import { requiredString, optionalString } from '../question-bank/payload.mjs'
import { selectQuestionGroupCards } from '../question-bank/questionGroupCards.mjs'

export function createPaperSet(input) {
  const title = requiredString(input.title, 'title')
  const items = Array.isArray(input.items) ? input.items : []
  const existingId = optionalString(input.id) || null

  if (items.length === 0) {
    throw new Error('items are required')
  }

  const db = openDatabase({ readOnly: false })
  const paperSetId = existingId || `paper-${randomUUID()}`
  let totalQuestions = 0
  let totalScore = 0

  try {
    db.exec('BEGIN')

    if (existingId) {
      const [existing] = db.prepare('SELECT id FROM paper_sets WHERE id = ?').all(existingId)
      if (!existing) {
        throw new Error(`Paper set not found: ${existingId}`)
      }

      db.prepare('DELETE FROM paper_items WHERE paper_set_id = ?').run(existingId)

      db.prepare(
        `
        UPDATE paper_sets
        SET title = ?, student_version_title = ?, teacher_version_title = ?, description = ?, updated_at = datetime('now')
        WHERE id = ?
        `,
      ).run(title, `${title}（学生版）`, `${title}（教师版）`, optionalString(input.description), existingId)
    } else {
      db.prepare(
        `
        INSERT INTO paper_sets (id, title, set_type, student_version_title, teacher_version_title, description)
        VALUES (?, ?, 'training', ?, ?, ?)
        `,
      ).run(paperSetId, title, `${title}（学生版）`, `${title}（教师版）`, optionalString(input.description))
    }

    const insertItem = db.prepare(
      `
      INSERT INTO paper_items (id, paper_set_id, item_type, item_id, display_order, score_override, section_title, note)
      VALUES (?, ?, 'question_group', ?, ?, ?, ?, ?)
      `,
    )

    items.forEach((item, index) => {
      const itemInput = item && typeof item === 'object' ? item : {}
      const questionGroupId = requiredString(itemInput.questionGroupId, 'questionGroupId')
      const [card] = selectQuestionGroupCards(db, 'WHERE id = ?', [questionGroupId])

      if (!card) {
        throw new Error(`questionGroupId not found: ${questionGroupId}`)
      }

      const score = Math.max(0, Number.isFinite(Number(itemInput.score)) ? Number(itemInput.score) : card.defaultScore)
      totalQuestions += card.questionCount
      totalScore += score * card.questionCount

      insertItem.run(
        `paper-item-${randomUUID()}`,
        paperSetId,
        questionGroupId,
        index + 1,
        score,
        optionalString(itemInput.sectionTitle),
        optionalString(itemInput.note),
      )
    })

    // Write layout_json only if explicitly provided in input
    if (Object.prototype.hasOwnProperty.call(input, 'layout')) {
      const layoutJson = input.layout ? JSON.stringify(input.layout) : null
      db.prepare('UPDATE paper_sets SET layout_json = ? WHERE id = ?').run(layoutJson, paperSetId)
    }

    db.exec('COMMIT')

    return {
      id: paperSetId,
      title,
      itemCount: items.length,
      totalQuestions,
      totalScore,
    }
  } catch (error) {
    try {
      db.exec('ROLLBACK')
    } catch {
      // Ignore rollback failures so the original error can be reported.
    }
    throw error
  } finally {
    db.close()
  }
}

function rowToPaperSetSummary(row) {
  return {
    id: row.id,
    title: row.title,
    itemCount: row.item_count,
    totalQuestions: row.total_questions,
    totalScore: row.total_score,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function selectPaperSetSummaries(db, whereClause = '', params = []) {
  const hiddenGroups = [...(requestPublicationReader()?.hiddenGroups || [])]
  return db
    .prepare(
      `
      SELECT
        ps.id,
        ps.title,
        ps.created_at,
        ps.updated_at,
        COUNT(pi.id) AS item_count,
        COALESCE(SUM(
          CASE
            WHEN pi.item_type = 'question_group' THEN card.question_count
            ELSE 1
          END
        ), 0) AS total_questions,
        COALESCE(SUM(
          CASE
            WHEN pi.item_type = 'question_group' THEN card.question_count * COALESCE(pi.score_override, card.default_score)
            ELSE COALESCE(pi.score_override, 0)
          END
        ), 0) AS total_score
      FROM paper_sets ps
      LEFT JOIN paper_items pi ON pi.paper_set_id = ps.id
      LEFT JOIN v_question_group_cards card ON card.id = pi.item_id AND pi.item_type = 'question_group'
      ${whereClause}
      ${whereClause ? 'AND' : 'WHERE'} NOT EXISTS (
        SELECT 1 FROM paper_items pi2 LEFT JOIN questions q ON pi2.item_type = 'question' AND q.id = pi2.item_id
        WHERE pi2.paper_set_id = ps.id AND COALESCE(q.group_id, pi2.item_id) IN (SELECT value FROM json_each(?))
      )
      GROUP BY ps.id, ps.title, ps.created_at, ps.updated_at
      ORDER BY ps.updated_at DESC, ps.created_at DESC
      `,
    )
    .all(...params, JSON.stringify(hiddenGroups))
    .map(rowToPaperSetSummary)
}

export function listPaperSets() {
  const db = openDatabase()

  try {
    return selectPaperSetSummaries(db)
  } finally {
    db.close()
  }
}

export function getPaperSet(id) {
  const db = openDatabase()

  try {
    const [summary] = selectPaperSetSummaries(db, 'WHERE ps.id = ?', [id])
    if (!summary) return null

    // Read layout_json
    const [psRow] = db.prepare('SELECT layout_json FROM paper_sets WHERE id = ?').all(id)
    const rawLayoutJson = psRow?.layout_json || null

    const rows = db
      .prepare(
        `
        SELECT
          id,
          item_type,
          item_id,
          display_order,
          score_override,
          section_title,
          note
        FROM paper_items
        WHERE paper_set_id = ?
        ORDER BY display_order
        `,
      )
      .all(id)

    const items = rows.map((item) => {
      const [questionGroup] = selectQuestionGroupCards(db, 'WHERE id = ?', [item.item_id])

      return {
        id: item.id,
        itemType: item.item_type,
        itemId: item.item_id,
        displayOrder: item.display_order,
        score: Number.isFinite(Number(item.score_override))
          ? Number(item.score_override)
          : questionGroup?.defaultScore || 0,
        sectionTitle: item.section_title || '',
        note: item.note || '',
        questionGroup,
      }
    })

    // Sanitize layout against paper_items
    const { layout, layoutWarnings } = sanitizePaperSetLayout(rawLayoutJson, items)

    return {
      ...summary,
      items,
      layout,
      layoutWarnings,
    }
  } finally {
    db.close()
  }
}

function sanitizePaperSetLayout(rawLayoutJson, items) {
  const warnings = []
  if (!rawLayoutJson) return { layout: null, layoutWarnings: [] }

  let parsed
  try {
    parsed = JSON.parse(rawLayoutJson)
  } catch {
    return { layout: null, layoutWarnings: ['布局数据解析失败，已忽略'] }
  }

  if (!parsed || !Array.isArray(parsed.blocks)) {
    return { layout: null, layoutWarnings: [] }
  }

  // paper_items is authoritative for valid groups and scores
  const itemByGroupId = new Map(
    items.filter((i) => i.questionGroup).map((i) => [i.itemId, i])
  )

  // Filter blocks: keep section_header/page_break, keep valid question_group (first occurrence only), remove invalid/duplicate
  const sanitizedBlocks = []
  const seenGroupIds = new Set()

  for (const block of parsed.blocks) {
    if (block.type === 'section_header' || block.type === 'page_break') {
      sanitizedBlocks.push({
        ...block,
        id: block.id || `layout-block-${sanitizedBlocks.length + 1}`,
      })
    } else if (block.type === 'question_group' && block.questionGroupId) {
      if (seenGroupIds.has(block.questionGroupId)) {
        warnings.push(`布局中题组 ${block.questionGroupId} 重复出现，已移除多余块`)
        continue
      }
      const item = itemByGroupId.get(block.questionGroupId)
      if (item) {
        // Use paper_items score as authority, not layout_json stale score
        sanitizedBlocks.push({ ...block, id: block.id || `block-${item.itemId}`, score: item.score })
        seenGroupIds.add(block.questionGroupId)
      } else {
        warnings.push(`布局中题组 ${block.questionGroupId} 已不存在，已移除`)
      }
    }
  }

  // Append missing groups from paper_items
  for (const item of items) {
    if (item.questionGroup && !seenGroupIds.has(item.itemId)) {
      sanitizedBlocks.push({
        id: `block-${item.itemId}`,
        type: 'question_group',
        questionGroupId: item.itemId,
        score: item.score,
      })
      warnings.push(`题组「${item.questionGroup.title || item.itemId}」不在布局中，已追加到末尾`)
    }
  }

  return {
    layout: {
      blocks: sanitizedBlocks,
      questionNumberStart: Number.isInteger(parsed.questionNumberStart) && parsed.questionNumberStart >= 1
        ? parsed.questionNumberStart
        : 1,
      printStyle: parsed.printStyle === 'handout' ? 'handout' : 'exam',
    },
    layoutWarnings: warnings,
  }
}
