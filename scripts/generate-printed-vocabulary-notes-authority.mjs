import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { digestJson, stableStringify } from '../shared/paper-canonical/stable.mjs'
import { LISTENING_SOURCE_DECISION_VERSION_V2 } from '../shared/paper-canonical/listeningSourceDecision.mjs'

const read = file => JSON.parse(readFileSync(file, 'utf8'))
const closed = properties => ({
  type: 'object', additionalProperties: false, properties, required: Object.keys(properties),
})
const string = { type: 'string', minLength: 1 }
const page = { type: 'integer', minimum: 1 }
const schema = read('schemas/paper-canonical/nck1-source-materialization-v12.schema.json')
schema.$id = 'nck1-source-materialization-v16'
schema.properties.schemaVersion.const = schema.$id
schema.required = schema.required.filter(key => key !== 'paragraphJoins')
schema.required.push('listeningSourceDecision')
for (const relation of schema.properties.paragraphJoins.items.oneOf) {
  relation.properties.joiner = { const: 'ocr' }
}

const decision = schema.properties.listeningSourceDecision
decision.properties.schemaVersion.const = LISTENING_SOURCE_DECISION_VERSION_V2
decision.properties.markers = {
  type: 'array', minItems: 10, maxItems: 10,
  items: closed({ number: { type: 'integer', minimum: 1, maximum: 10 }, itemId: string, page, text: string }),
}
const roles = decision.properties.roles
const legacyRole = roles.items
const noteFragment = closed({ ...legacyRole.properties.fragments.items.properties, start: { const: 0 }, page })
const noteFragments = { type: 'array', minItems: 1, maxItems: 256, items: noteFragment }
const noteRole = closed({
  role: { const: 'vocabulary_note' },
  nextTextNumber: { anyOf: [{ type: 'integer', minimum: 2, maximum: 10 }, { type: 'null' }] },
  questionNumbers: { type: 'array', maxItems: 0 },
  fragments: noteFragments,
})
roles.items = { oneOf: [legacyRole, noteRole] }
roles.contains = noteRole

const captured = schema.properties.listening.oneOf.find(branch => branch.properties.state.const === 'captured')
captured.properties.transcript.items.properties.printedVocabularyNotes = noteFragments
schema.properties.listening = captured

const adapters = read('standards/paper-canonical/adapters/source-adapters-v33.json')
adapters.version = '37'
adapters.adapters.push({ ...adapters.adapters.find(item => item.adapterId === 'nck1-source-materialization'), version: '22' })
const manifest = read('standards/paper-canonical/manifest-v80.json')
manifest.version = '85'
Object.assign(manifest.artifacts.find(item => item.id === 'adapter'), {
  path: 'adapters/source-adapters-v37.json', sha256: digestJson(adapters),
})
manifest.schemas.push({
  id: schema.$id, path: `../../schemas/paper-canonical/${schema.$id}.schema.json`, sha256: digestJson(schema),
})
for (const [file, value] of [
  [`schemas/paper-canonical/${schema.$id}.schema.json`, schema],
  ['standards/paper-canonical/adapters/source-adapters-v37.json', adapters],
  ['standards/paper-canonical/manifest-v85.json', manifest],
]) {
  const bytes = `${stableStringify(value)}\n`
  if (process.argv.includes('--check')) assert.equal(readFileSync(file, 'utf8'), bytes, file)
  else writeFileSync(file, bytes, { flag: 'wx' })
}
