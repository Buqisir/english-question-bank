import { migrateGroupOwnershipFixture } from '../../scripts/lib/groupOwnershipFixture.mjs'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { publishCanonicalPaperPublication } from '../../server/paper-canonical/publication.mjs'
import { makeClozeGrammarCanonicalReferenceFixture } from './clozeGrammarReferenceFixture.mjs'

export function seedBankDatabaseWithConfirmedCanonicalGroups(dbPath, paperAssetsDir) {
  const fixture = makeClozeGrammarCanonicalReferenceFixture()
  const asset = JSON.parse(new TextDecoder().decode(fixture.sourceAsset))
  const groupIds = [
    'group-2026-i-cloze',
    'group-2026-i-grammar-fill',
  ]
  const db = new DatabaseSync(dbPath)
  db.exec(readFileSync(new URL('../../data/sql/schema.sql', import.meta.url), 'utf8'))
  db.exec(`
    INSERT INTO sources (id, source_type, year, region, paper_name, section, note)
    VALUES ('src-user-scope-canonical', 'self_made', 2026, 'M0-4', 'Canonical User Scope Verify', '完形填空', 'verified Canonical fixture');
  `)
  const insertPassage = db.prepare(`
    INSERT INTO passages (id, source_id, title, material_text, summary, theme, discourse_type, difficulty)
    VALUES (?, 'src-user-scope-canonical', ?, ?, ?, '人与自我', ?, 'medium')
  `)
  const insertGroup = db.prepare(`
    INSERT INTO question_groups (id, passage_id, group_type, title, instruction, display_order, default_score, difficulty, note)
    VALUES (?, ?, ?, ?, 'Canonical fixture', ?, 1, 'medium', 'verified Canonical fixture')
  `)
  const insertQuestion = db.prepare(`
    INSERT INTO questions (id, group_id, question_no, question_type, stem, answer, explanation, difficulty, score, display_order, note)
    VALUES (?, ?, ?, 'Canonical fixture', ?, 'A', 'verified Canonical fixture', 'medium', 1, ?, '')
  `)
  const insertOption = db.prepare(`
    INSERT INTO options (id, question_id, label, content, display_order)
    VALUES (?, ?, ?, ?, ?)
  `)
  for (const [groupIndex, groupId] of groupIds.entries()) {
    const group = asset.content.groups[groupId]
    if (!group) throw new Error(`Canonical fixture group is missing: ${groupId}`)
    const passageId = `passage-user-scope-canonical-${groupIndex + 1}`
    const paragraphs = group.passage?.paragraphs ?? []
    insertPassage.run(
      passageId,
      group.title,
      paragraphs.map((paragraph) => paragraph.text).join('\n'),
      group.title,
      group.groupType,
    )
    insertGroup.run(
      groupId,
      passageId,
      group.groupType === 'grammarFill' ? 'grammar_cloze' : group.groupType,
      group.title,
      groupIndex + 1,
    )
    for (const [questionIndex, questionId] of group.questionIds.entries()) {
      const question = asset.content.questions[questionId]
      if (!question) throw new Error(`Canonical fixture question is missing: ${questionId}`)
      insertQuestion.run(
        questionId,
        groupId,
        String(question.questionNo),
        String(question.stem ?? question.questionNo),
        questionIndex + 1,
      )
      for (const [optionIndex, option] of (question.options ?? []).entries()) {
        insertOption.run(
          `${questionId}-${option.label}`,
          questionId,
          option.label,
          option.text,
          optionIndex + 1,
        )
      }
    }
  }
  const published = publishCanonicalPaperPublication({
    rootDir: paperAssetsDir,
    db,
    request: fixture.request,
    sourceAssetVersion: 1,
    sourceAsset: fixture.sourceAsset,
  })
  if (published.status !== 'published') {
    throw new Error(`Canonical fixture publication failed: ${JSON.stringify(published)}`)
  }
  writeFileSync(
    path.join(
      paperAssetsDir,
      asset.paper.paperId,
      'versions',
      published.versionName,
      'paper-asset.json',
    ),
    fixture.sourceAsset,
  )
  migrateGroupOwnershipFixture(db, paperAssetsDir)
  db.close()
  return { groupIds, sourcePublication: {
    paperId: asset.paper.paperId, versionName: published.versionName, publicationDigest: published.publicationDigest,
  } }
}
