// BUB-711: saving a group's topic labels used an undefined clampConfidence, so every save with a label failed.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { normalizeTopicLabelPayload } from '../../shared/topics/topicTaxonomy.mjs'
import { getTopicLabelsForQuestionGroup, replaceQuestionGroupTopicLabels } from './savedAnalysis.mjs'

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

test('saved topic labels read back, with the confidence kept between 0 and 1', () => {
  const db = new DatabaseSync(':memory:')
  db.exec(readFileSync(path.join(repositoryRoot, 'data/sql/schema.sql'), 'utf8'))
  db.exec(`INSERT INTO sources (id, source_type, year, region, paper_name, file_ref) VALUES ('s', 'real_exam', 2026, '', '卷', 'f');
    INSERT INTO passages (id, source_id, title, material_text, difficulty) VALUES ('p', 's', 't', 'x', 'low');
    INSERT INTO question_groups (id, passage_id, group_type, title, display_order, difficulty) VALUES ('g', 'p', 'reading', 't', 1, 'low')`)
  const [label] = normalizeTopicLabelPayload(['人与自然-自然生态-不同国家地理概况'])
  assert.ok(label)
  for (const [given, saved] of [[0.8, 0.8], [1.7, 1], [-1, 0], ['0.4', 0.4], [undefined, 0]]) {
    replaceQuestionGroupTopicLabels(db, 'g', [{ ...label, confidence: given, reason: '理由' }])
    const labels = getTopicLabelsForQuestionGroup(db, 'g')
    assert.deepEqual(labels.map(entry => [entry.label, entry.confidence, entry.reason]), [[label.label, saved, '理由']])
  }
  replaceQuestionGroupTopicLabels(db, 'g', [])
  assert.deepEqual(getTopicLabelsForQuestionGroup(db, 'g'), [])
  db.close()
})
