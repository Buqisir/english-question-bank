// 新增、修改、删除题组，保存老师的难度评分。
import { randomUUID } from 'node:crypto'
import { safeTruncate } from '../ai-providers/jsonExtraction.mjs'
import { openDatabase } from '../user-data/bankDatabase.mjs'
import {
  requiredString, optionalString, requiredEnum, nullableIntegerInRange, mapAiDifficultyScoreToFive,
  normalizeAiDifficultyScore,
} from './payload.mjs'
import { selectQuestionGroupCards } from './questionGroupCards.mjs'
import { getQuestionDetailById } from './questionGroupDetail.mjs'

export function saveQuestionDifficultyRating(questionId, input) {
  // Paper-local listening IDs repeat across papers; only a paper-scoped bank ID names one row.
  if (String(questionId).startsWith('question:listening:')) {
    throw new Error('Listening questions need the paper-scoped bank question ID')
  }
  const db = openDatabase({ readOnly: false })
  try {
    const question = db
      .prepare(
        `
        SELECT id, ai_difficulty_score
        FROM questions
        WHERE id = ?
        `,
      )
      .get(questionId)
    if (!question) return null

    const inputAiDifficultyScore = normalizeAiDifficultyScore(input?.aiDifficultyScore || input?.ai_difficulty_score)
    const validationQuestion = {
      ...question,
      ai_difficulty_score: question.ai_difficulty_score ?? inputAiDifficultyScore,
    }
    const payload = normalizeTeacherDifficultyPayload(input, validationQuestion)
    db.prepare(
      `
      UPDATE questions
      SET
        ai_difficulty_score = COALESCE(ai_difficulty_score, ?),
        teacher_difficulty = ?,
        difficulty_override_reason = ?,
        difficulty_override_note = ?,
        difficulty_tagged_at = CASE WHEN ? IS NULL THEN NULL ELSE datetime('now') END
      WHERE id = ?
      `,
    ).run(
      inputAiDifficultyScore,
      payload.teacherDifficulty,
      payload.difficultyOverrideReason,
      payload.difficultyOverrideNote,
      payload.teacherDifficulty,
      questionId,
    )

    return getQuestionDetailById(db, questionId)
  } finally {
    db.close()
  }
}

const TEACHER_DIFFICULTY_REASONS = new Set([
  'vocab',
  'syntax',
  'location',
  'abstractness',
  'distractor',
  'topic',
  'other',
])

function normalizeTeacherDifficultyPayload(input, question) {
  const teacherDifficulty = nullableIntegerInRange(input?.teacherDifficulty, 1, 5, 'teacherDifficulty')
  const rawReason = optionalString(input?.difficultyOverrideReason || input?.reason)
  const difficultyOverrideReason = rawReason && TEACHER_DIFFICULTY_REASONS.has(rawReason) ? rawReason : ''
  const difficultyOverrideNote = safeTruncate(optionalString(input?.difficultyOverrideNote || input?.note), 500)

  if (rawReason && !difficultyOverrideReason) {
    throw new Error('difficultyOverrideReason is invalid')
  }

  if (teacherDifficulty === null) {
    return {
      teacherDifficulty: null,
      difficultyOverrideReason: '',
      difficultyOverrideNote: '',
    }
  }

  const aiBucket = mapAiDifficultyScoreToFive(question?.ai_difficulty_score)
  if (aiBucket !== null && aiBucket !== teacherDifficulty && !difficultyOverrideReason) {
    throw new Error('老师确认难度偏离 AI 建议档位时，需要选择偏差原因。')
  }

  return {
    teacherDifficulty,
    difficultyOverrideReason,
    difficultyOverrideNote,
  }
}

function normalizeTags(value) {
  const rawTags = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[,，、\n]/)
      : []

  return Array.from(new Set(rawTags.map((tag) => String(tag).trim()).filter(Boolean))).slice(0, 12)
}

function normalizeOptions(value) {
  const rawOptions = Array.isArray(value) ? value : []

  return rawOptions
    .map((option, index) => {
      const optionInput = option && typeof option === 'object' ? option : {}
      return {
        label: optionalString(optionInput.label) || String.fromCharCode(65 + index),
        content: optionalString(optionInput.content),
      }
    })
    .filter((option) => option.content)
    .slice(0, 12)
}

function normalizeQuestions(input, fallbackDifficulty, fallbackScore) {
  const rawQuestions = Array.isArray(input.questions) ? input.questions : []
  const questions = rawQuestions
    .map((question, index) => {
      const questionInput = question && typeof question === 'object' ? question : {}

      return {
        questionNo: optionalString(questionInput.questionNo) || String(index + 1),
        questionType: optionalString(questionInput.questionType) || optionalString(input.questionType) || '待分类',
        stem: optionalString(questionInput.stem),
        answer: optionalString(questionInput.answer),
        explanation: optionalString(questionInput.explanation),
        difficulty: requiredEnum(questionInput.difficulty || fallbackDifficulty, ['low', 'medium', 'high'], 'question difficulty'),
        score: Math.max(0, Number.isFinite(Number(questionInput.score)) ? Number(questionInput.score) : fallbackScore),
        note: optionalString(questionInput.note),
        options: normalizeOptions(questionInput.options),
      }
    })
    .filter((question) => question.stem)
    .slice(0, 99)

  if (questions.length > 0) return questions

  return [
    {
      questionNo: '1',
      questionType: optionalString(input.questionType) || '待分类',
      stem: requiredString(input.questionStem, 'questionStem'),
      answer: optionalString(input.answer),
      explanation: optionalString(input.explanation),
      difficulty: fallbackDifficulty,
      score: fallbackScore,
      note: '',
      options: normalizeOptions(input.options),
    },
  ]
}

function upsertQuestionGroupTags(db, groupId, tags, input = {}) {
  db.prepare("DELETE FROM tag_links WHERE target_type = 'question_group' AND target_id = ?").run(groupId)

  for (const tagName of tags) {
    let tag = db.prepare('SELECT id FROM tags WHERE name = ?').get(tagName)

    if (!tag) {
      const tagId = `tag-${randomUUID()}`
      db.prepare(
        `
        INSERT INTO tags (id, name, category, description, is_active)
        VALUES (?, ?, ?, ?, 1)
        `,
      ).run(tagId, tagName, optionalString(input.tagCategory) || '教师标签', '')
      tag = { id: tagId }
    }

    db.prepare(
      `
      INSERT OR IGNORE INTO tag_links (id, tag_id, target_type, target_id)
      VALUES (?, ?, 'question_group', ?)
      `,
    ).run(`tl-${randomUUID()}`, tag.id, groupId)
  }
}

function insertQuestionRows(db, groupId, questions, requestedQuestionCount, difficulty, defaultScore) {
  const insertQuestion = db.prepare(
    `
    INSERT INTO questions (id, group_id, question_no, question_type, stem, answer, explanation, difficulty, score, display_order, note)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
  )
  const insertOption = db.prepare(
    `
    INSERT INTO options (id, question_id, label, content, display_order)
    VALUES (?, ?, ?, ?, ?)
    `,
  )

  questions.forEach((question, index) => {
    const questionId = `q-${randomUUID()}`
    insertQuestion.run(
      questionId,
      groupId,
      question.questionNo,
      question.questionType,
      question.stem,
      question.answer,
      question.explanation,
      question.difficulty,
      question.score,
      index + 1,
      question.note,
    )

    question.options.forEach((option, optionIndex) => {
      insertOption.run(`opt-${randomUUID()}`, questionId, option.label, option.content, optionIndex + 1)
    })
  })

  for (let index = questions.length + 1; index <= requestedQuestionCount; index += 1) {
    insertQuestion.run(
      `q-${randomUUID()}`,
      groupId,
      String(index),
      '待录入',
      `待录入题干 ${index}`,
      '',
      '',
      difficulty,
      defaultScore,
      index,
      '录题页自动生成的占位小题。',
    )
  }
}

function normalizeQuestionGroupPayload(input) {
  const sourceType = requiredEnum(input.sourceType, ['real_exam', 'mock_exam', 'self_made', 'other'], 'sourceType')
  const groupType = requiredEnum(
    input.groupType,
    ['reading', 'cloze', 'seven_choices', 'grammar_cloze', 'writing', 'continuation', 'listening', 'other'],
    'groupType',
  )
  const difficulty = requiredEnum(input.difficulty, ['low', 'medium', 'high'], 'difficulty')
  const year = Number(input.year)

  if (!Number.isInteger(year) || year < 1900 || year > 2100) {
    throw new Error('year is invalid')
  }

  const defaultScore = Math.max(0, Number(input.defaultScore || 0))
  const questions = normalizeQuestions(input, difficulty, defaultScore)
  const parsedQuestionCount = Number(input.questionCount)
  const requestedQuestionCount = Math.max(
    questions.length,
    Number.isFinite(parsedQuestionCount) ? Math.max(1, Math.min(99, Math.trunc(parsedQuestionCount))) : questions.length,
  )

  return {
    sourceType,
    groupType,
    difficulty,
    year,
    defaultScore,
    questions,
    requestedQuestionCount,
    tags: normalizeTags(input.tags),
  }
}

export function createQuestionGroup(input) {
  const { sourceType, groupType, difficulty, year, defaultScore, questions, requestedQuestionCount, tags } =
    normalizeQuestionGroupPayload(input)
  const sourceId = `src-${randomUUID()}`
  const passageId = `passage-${randomUUID()}`
  const groupId = `g-${randomUUID()}`
  const db = openDatabase({ readOnly: false })

  try {
    db.exec('BEGIN')

    db.prepare(
      `
      INSERT INTO sources (id, source_type, year, region, paper_name, section, note)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      `,
    ).run(
      sourceId,
      sourceType,
      year,
      requiredString(input.region, 'region'),
      requiredString(input.paperName, 'paperName'),
      requiredString(input.section, 'section'),
      optionalString(input.sourceNote),
    )

    db.prepare(
      `
      INSERT INTO passages (id, source_id, title, material_text, summary, theme, discourse_type, difficulty, note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
    ).run(
      passageId,
      sourceId,
      requiredString(input.passageTitle, 'passageTitle'),
      optionalString(input.materialText),
      requiredString(input.summary, 'summary'),
      optionalString(input.theme),
      optionalString(input.discourseType),
      difficulty,
      optionalString(input.passageNote),
    )

    db.prepare(
      `
      INSERT INTO question_groups (id, passage_id, group_type, title, instruction, display_order, default_score, difficulty, note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
    ).run(
      groupId,
      passageId,
      groupType,
      requiredString(input.groupTitle, 'groupTitle'),
      optionalString(input.instruction),
      1,
      defaultScore,
      difficulty,
      optionalString(input.groupNote),
    )

    insertQuestionRows(db, groupId, questions, requestedQuestionCount, difficulty, defaultScore)
    upsertQuestionGroupTags(db, groupId, tags, input)

    const [created] = selectQuestionGroupCards(db, 'WHERE id = ?', [groupId])
    db.exec('COMMIT')
    return created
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

export function updateQuestionGroup(id, input) {
  const { sourceType, groupType, difficulty, year, defaultScore, questions, requestedQuestionCount, tags } =
    normalizeQuestionGroupPayload(input)
  const db = openDatabase({ readOnly: false })

  try {
    const existing = db
      .prepare(
        `
        SELECT
          qg.id AS group_id,
          qg.passage_id,
          qg.note AS group_note,
          p.source_id,
          p.note AS passage_note,
          s.region AS source_region,
          s.note AS source_note
        FROM question_groups qg
        JOIN passages p ON p.id = qg.passage_id
        JOIN sources s ON s.id = p.source_id
        WHERE qg.id = ?
        `,
      )
      .get(id)

    if (!existing) return null

    db.exec('BEGIN')

    db.prepare(
      `
      UPDATE sources
      SET source_type = ?, year = ?, region = ?, paper_name = ?, section = ?, note = ?, updated_at = datetime('now')
      WHERE id = ?
      `,
    ).run(
      sourceType,
      year,
      // The editor shows the region through displayPaperRegion, so a stored
      // import note reaches it as ''. It then leaves region out, and the
      // stored value stays byte-for-byte as it was.
      input.region === undefined ? existing.source_region : requiredString(input.region, 'region'),
      requiredString(input.paperName, 'paperName'),
      requiredString(input.section, 'section'),
      input.sourceNote === undefined ? existing.source_note || '' : optionalString(input.sourceNote),
      existing.source_id,
    )

    db.prepare(
      `
      UPDATE passages
      SET title = ?, material_text = ?, summary = ?, theme = ?, discourse_type = ?, difficulty = ?, note = ?, updated_at = datetime('now')
      WHERE id = ?
      `,
    ).run(
      requiredString(input.passageTitle, 'passageTitle'),
      optionalString(input.materialText),
      requiredString(input.summary, 'summary'),
      optionalString(input.theme),
      optionalString(input.discourseType),
      difficulty,
      input.passageNote === undefined ? existing.passage_note || '' : optionalString(input.passageNote),
      existing.passage_id,
    )

    db.prepare(
      `
      UPDATE question_groups
      SET group_type = ?, title = ?, instruction = ?, default_score = ?, difficulty = ?, note = ?, updated_at = datetime('now')
      WHERE id = ?
      `,
    ).run(
      groupType,
      requiredString(input.groupTitle, 'groupTitle'),
      optionalString(input.instruction),
      defaultScore,
      difficulty,
      input.groupNote === undefined ? existing.group_note || '' : optionalString(input.groupNote),
      id,
    )

    db.prepare('DELETE FROM questions WHERE group_id = ?').run(id)
    insertQuestionRows(db, id, questions, requestedQuestionCount, difficulty, defaultScore)
    upsertQuestionGroupTags(db, id, tags, input)

    const [updated] = selectQuestionGroupCards(db, 'WHERE id = ?', [id])
    db.exec('COMMIT')
    return updated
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

export function deleteQuestionGroup(id) {
  const db = openDatabase({ readOnly: false })

  try {
    const [group] = db
      .prepare(
        `
        SELECT qg.id, p.source_id
        FROM question_groups qg
        JOIN passages p ON p.id = qg.passage_id
        WHERE qg.id = ?
        `,
      )
      .all(id)

    if (!group) return null

    db.exec('PRAGMA foreign_keys = ON')
    db.exec('BEGIN')
    db.prepare("DELETE FROM tag_links WHERE target_type = 'question_group' AND target_id = ?").run(id)
    db.prepare('DELETE FROM paper_items WHERE item_type = ? AND item_id = ?').run('question_group', id)
    db.prepare('DELETE FROM sources WHERE id = ?').run(group.source_id)
    db.exec('COMMIT')
    return { id }
  } catch (error) {
    try { db.exec('ROLLBACK') } catch { /* ignore */ }
    throw error
  } finally {
    db.close()
  }
}
