import { authorityAdmitsMultipleWritingNotices, resolveCanonicalAuthority } from '../shared/paper-canonical/authority.mjs'
import { embeddedPaperFontCss } from './paper-fonts.mjs'
import { paperSurfaceTokens } from '../shared/papersurface/tokens.mjs'
import { validateNck1SourceMaterialization } from '../shared/paper-canonical/nck1SourceMaterialization.mjs'
import { assertSourceReferences, reviewedEntry, sourceReferenceBlocks, sourceReferenceSourceView } from './paper-import/sourceReferences.mjs'
import { deriveNck1AnalyzedPackageBundle } from './paper-canonical/nck1AnalyzedPackageAdapter.mjs'
import { digestJson } from '../shared/paper-canonical/stable.mjs'
import { goldenSectionHeadingText } from '../shared/paper-canonical/sectionHeadingText.mjs'
import { sourceReferenceFigurePresentation, sourceReferenceFigureItemPresentation } from './paper-import/sourceReferencePresentation.mjs'
import { projectEffectiveAnswers } from './paper-import/answerCorrections.mjs'
import { continuationEssayDisplayText } from '../shared/writing/continuationAnalysis.mjs'

export const unofficialListeningLabel = '听力答案（非官方，据录音整理）'
const unofficialTranscriptLabel = '听力稿（非官方，据录音整理）'
const hasUnofficialListening = materialization => materialization.listening.answers?.some(answer => answer.provenance === 'unofficial')

function assertAnswerSource(materialization, sourceInput, authorityRef) {
  if (materialization.documents) {
    const issues = validateNck1SourceMaterialization(materialization, { allowMultipleApplicationNotices: authorityAdmitsMultipleWritingNotices(authorityRef) })
    if (issues.length) throw new Error(`Answer source is invalid: ${issues[0].code}`)
  } else {
    const derived = deriveNck1AnalyzedPackageBundle(sourceInput)
    if (derived.issues.length || digestJson(derived.materialization) !== digestJson(materialization)) {
      throw new Error('Answer source differs from the exact sealed analyzed package')
    }
  }
}

function escapeHtml(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

function textHtml(value) {
  return escapeHtml(value).replaceAll('\n', '<br>')
}

function keyTable(answers, columns) {
  const rows = []
  for (let start = 0; start < answers.length; start += columns) {
    rows.push(`<tr>${answers.slice(start, start + columns).map(answer =>
      `<td><span class="answer-key"><span class="answer-number">${answer.canonicalNumber}.</span> <span class="answer-value" data-answer-number="${answer.canonicalNumber}">${textHtml(answer.value)}</span></span></td>`,
    ).join('')}</tr>`)
  }
  return `<table class="answer-keys answer-keys--${columns}"><tbody>${rows.join('')}</tbody></table>`
}

function rangeTable(groups) {
  return `<table class="answer-keys answer-ranges"><tbody><tr>${groups.map(answers => {
    const range = `${answers[0].canonicalNumber}-${answers.at(-1).canonicalNumber}`
    return `<td data-answer-range="${range}"><span class="answer-number">${range}</span> ${answers.map(answer =>
      `<span data-answer-number="${answer.canonicalNumber}" aria-label="第${answer.canonicalNumber}题 ${escapeHtml(answer.value)}">${textHtml(answer.value)}</span>`,
    ).join('')}</td>`
  }).join('')}</tr></tbody></table>`
}

function referenceNumber(number) {
  return ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'][number - 1] ?? ` ${number}`
}

function referenceFigureHtml(figure) {
  return `<figure class="reference-figure${figure.scoring ? ' reference-figure--scoring' : ''}" id="${figure.domId}" data-reference-figure="${escapeHtml(figure.figureId)}"><img alt="" src="${figure.dataUrl}" style="width:${figure.widthMm}mm;height:${figure.heightMm}mm"></figure>`
}

function referenceSection(group, kind, starters = [], labelOverride = null, namespace = null) {
  const section = group[kind]
  const continuationEssay = kind === 'essays' && group.taskType === 'continuation'
  const displayStarters = starters.map(continuationEssayDisplayText)
  const sourceEntries = section.entries.filter(entry => entry.provenance !== 'unofficial')
  const label = labelOverride ?? (kind === 'essays'
    ? group.taskType === 'application' ? '第一节（满分15分）' : '第二节（满分25分）'
    : `${group.taskType === 'application' ? '应用文' : '读后续写'}源评分参考`)
  // A source label may already contain the section heading. Split only its
  // visual lines, retaining all original characters under the source marker.
  const sectionPrefix = value => value?.match(/^(\s*第[一二]节\s*[（(][^）)]*[）)]\s*)([\s\S]+)$/u)
  const heading = kind === 'essays' && sectionPrefix(section.entries[0]?.sourceLabel)
    ? '' : `<h3 class="writing-section">${label}</h3>`
  let joinedHeading = false
  const content = section.state === 'not_supplied' && !section.entries.length
    ? '<p class="source-absent">源未提供。</p>'
    : section.entries.map((entry, index) => {
      const prefix = sectionPrefix(entry.sourceLabel)
      const sourceLabel = entry.provenance === 'unofficial' ? '非官方参考范文' : prefix
        ? `<span class="writing-section-source">${textHtml(prefix[1])}</span><span>${textHtml(prefix[2])}</span>`
        : textHtml(entry.sourceLabel ?? (kind === 'essays'
          ? `参考范文${sourceEntries.length > 1 ? referenceNumber(sourceEntries.indexOf(entry) + 1) : ''}`
          : `源参考${section.entries.length > 1 ? ` ${index + 1}` : ''}`))
      const labelHtml = `<h3 class="reference-label" data-reference-label="${escapeHtml(entry.referenceId)}">${sourceLabel}</h3>`
      const blocks = sourceReferenceBlocks(entry)
      const paragraphs = blocks.map(block => {
        if (block.kind === 'figure') return referenceFigureHtml({
          ...sourceReferenceFigureItemPresentation(entry, block, namespace), scoring: true,
        })
        if (block.kind === 'table') {
          return `<table class="reference-table" data-reference-table="${escapeHtml(block.tableId)}"><tbody>${block.rows.map(row =>
            `<tr>${row.map(cell => `<td data-reference-cell="${escapeHtml(cell.cellId)}">${textHtml(cell.text)}</td>`).join('')}</tr>`,
          ).join('')}</tbody></table>`
        }
        const { paragraph } = block
        const text = continuationEssay ? continuationEssayDisplayText(paragraph.text) : paragraph.text
        // Emphasize only a source-bound starter actually present in the essay;
        // do not prepend paragraph numbers or invent missing starter text.
        const starter = kind === 'essays' && paragraph.role === 'body'
          ? displayStarters.find(value => value && text.startsWith(value)) : null
        const prose = starter ? `<em class="continuation-starter">${textHtml(starter)}</em>${textHtml(text.slice(starter.length))}` : textHtml(text)
        const figures = kind === 'essays' ? sourceReferenceFigurePresentation(entry, paragraph.paragraphId, namespace)
          .map(referenceFigureHtml).join('') : ''
        if (continuationEssay && !text.trim()) return figures
        return `<p class="reference-paragraph reference-paragraph--${paragraph.role}" data-reference-paragraph="${escapeHtml(paragraph.paragraphId)}">${prose}</p>${figures}`
      }).filter(Boolean)
      // Keep the section, source label and first source paragraph together.
      // The rest of a long essay can still flow onto subsequent pages.
      const keepOpening = blocks[0]?.paragraph?.role === 'salutation'
        || (kind === 'essays' && blocks[0]?.kind === 'paragraph')
      const sectionHeading = keepOpening && index === 0 ? heading : ''
      if (sectionHeading) joinedHeading = true
      const opening = keepOpening
        ? `<div class="reference-opening">${sectionHeading}${labelHtml}${paragraphs.shift() ?? ''}</div>` : labelHtml
      return `<article data-source-reference="${escapeHtml(entry.referenceId)}">
${opening}
${paragraphs.join('\n')}
</article>`
    }).join('\n')
  return `<section data-answer-section="${kind}" data-group-id="${escapeHtml(group.groupId)}">${joinedHeading ? '' : heading}${content}</section>`
}

function legacyAnswerSections({ canonicalPlan, materialization, authorityRef, sourceReferences,
  sourceDigest, candidateDigest, includeScoring }) {
  if (!canonicalPlan || canonicalPlan.paperId !== materialization.paperId
    || digestJson(canonicalPlan.authorityRef) !== digestJson(authorityRef)) {
    throw new Error('Legacy answer booklet requires the same-version Canonical Plan')
  }
  const resolved = resolveCanonicalAuthority(canonicalPlan.authorityRef)
  const profile = resolved.ok && resolved.closure.profiles.get(canonicalPlan.profileRef.profileId)
  if (!profile || profile.profileId !== materialization.profileId
    || profile.version !== canonicalPlan.profileRef.profileVersion
    || digestJson(profile) !== canonicalPlan.profileRef.profileDigest) throw new Error('Answer Plan profile is stale')
  const headings = new Map(materialization.sourcePresentation.headings.map(entry => [entry.instructionId, entry.text]))
  const title = id => textHtml(headings.get(id) ?? profile.instructions[id].text)
  const answersById = new Map([
    ...materialization.answers.map(answer => [answer.questionId, answer]),
    ...materialization.listening.answers.map(answer => [`question:listening:${answer.canonicalNumber}`, answer]),
  ])
  const groupsById = new Map(materialization.groups.map(group => [group.groupId, group]))
  const referencesById = new Map(sourceReferences.groups.map(group => [group.groupId, group]))
  const namespace = [materialization.paperId, sourceDigest, candidateDigest]
  let keys = '', references = ''
  for (const part of profile.parts) {
    if (part.partId === 'writing') {
      references += `<h2>${title(part.titleInstructionRef)}</h2>`
      const writing = part.sections.filter(section => section.slots[0].familyContractRef.id !== 'error-correction').map(section => {
        const slot = section.slots[0]
        const binding = canonicalPlan.slotBindings.find(binding => binding.slotId === slot.slotId && binding.state === 'bound')
        const group = groupsById.get(binding?.groupRef.groupId)
        const reference = referencesById.get(group?.groupId)
        if (!group || !reference) throw new Error('Answer writing reference is not bound to the Plan')
        return { section, group, reference }
      })
      for (const section of part.sections.filter(section => section.slots[0].familyContractRef.id === 'error-correction')) {
        const binding = canonicalPlan.slotBindings.find(binding => binding.slotId === section.slots[0].slotId && binding.state === 'bound')
        const group = groupsById.get(binding?.groupRef.groupId)
        if (!group || group.questions.length !== 10) throw new Error('Correction answers are not bound to the Plan')
        references += `<section data-answer-section="error-correction"><h3>${title(section.titleInstructionRef)}</h3>`
          + group.questions.map(question => {
            const answer = answersById.get(question.questionId)
            if (!answer || answer.canonicalNumber !== question.sourceNumber) throw new Error('Correction answer identity differs')
            return `<p data-correction-question-id="${escapeHtml(question.questionId)}">${question.sourceNumber === null ? '' : `${question.sourceNumber}. `}${textHtml(answer.value)}</p>`
          }).join('') + '</section>'
      }
      references += writing.map(({ section, group, reference }) => referenceSection(reference, 'essays',
        group.writingTask.starters, headings.get(section.titleInstructionRef) ?? profile.instructions[section.titleInstructionRef].text,
        namespace)).join('\n')
      if (includeScoring) references += writing.map(({ reference }) =>
        referenceSection(reference, 'scoring', [], null, namespace)).join('\n')
      continue
    }
    const sections = part.sections.map(section => {
      const ranges = []
      let grammar = false
      for (const slot of section.slots) {
        const binding = canonicalPlan.slotBindings.find(binding => binding.slotId === slot.slotId && binding.state === 'bound')
        const assignments = canonicalPlan.numberingAssignments.filter(assignment => assignment.slotId === slot.slotId)
        const cardinality = slot.questionCardinality
        const countMatches = cardinality.count !== undefined
          ? assignments.length === cardinality.count
          : cardinality.kind === 'one_of' && Array.isArray(cardinality.counts)
            && cardinality.counts.includes(assignments.length)
        if (!binding || !countMatches
          || assignments.some(assignment => assignment.groupId !== binding.groupRef.groupId)) {
          throw new Error('Answer question range is not bound to the Plan')
        }
        const selected = assignments.map(assignment => {
          const answer = answersById.get(assignment.questionId)
          if (!answer || answer.canonicalNumber !== assignment.canonicalNumber) throw new Error('Official answer identity differs from the Plan')
          return { ...answer, canonicalNumber: assignment.canonicalNumber }
        })
        grammar = slot.familyContractRef.id === 'grammar-fill'
        for (let index = 0; index < selected.length; index += 5) ranges.push(selected.slice(index, index + 5))
      }
      return `<h3 class="key-section">${title(section.titleInstructionRef)}</h3>\n`
        + (grammar ? keyTable(ranges.flat(), 5) : rangeTable(ranges))
    }).join('\n')
    keys += `<section data-answer-section="keys"><h2>${part.partId === 'listening' && hasUnofficialListening(materialization) ? unofficialListeningLabel : title(part.titleInstructionRef)}</h2>\n${sections}</section>`
  }
  return { keys, references }
}

// Independent source-reference booklet. It never reads teacher HTML or analyses.
// Owner accepted reference-v2; source approval is a separate boundary.
export function buildAnswerOnlyHtml({
  paperName, materialization, sourceReferences, reviewedEssays = null, sourceDigest, candidateDigest,
  includeScoring = false, sourceDocuments = null, sourceInput = null, authorityRef = null,
  canonicalPlan = null, onWarning = null, skippedScoringFigures = null, answerCorrections,
}) {
  if (typeof paperName !== 'string' || !paperName.trim()) throw new Error('Owner-provided paper name is required')
  assertAnswerSource(materialization, sourceInput, authorityRef)
  assertSourceReferences({ sidecar: sourceReferences, materialization, sourceDigest, candidateDigest, sourceDocuments, sourceInput, onWarning })
  materialization = projectEffectiveAnswers(materialization, answerCorrections)
  // The sidecar keeps the essays as captured; the booklet prints them as corrected, like the site and the lecture PDFs (BUB-597).
  if (reviewedEssays) {
    sourceReferences = { ...sourceReferences, groups: sourceReferences.groups.map(group => ({
      ...group, essays: { ...group.essays, entries: group.essays.entries.map(entry => reviewedEntry(entry, reviewedEssays.paragraphs)) },
    })) }
  }
  if (includeScoring && skippedScoringFigures?.size) {
    sourceReferences = { ...sourceReferences, groups: sourceReferences.groups.map(group => ({
      ...group, scoring: { ...group.scoring, entries: group.scoring.entries.map(entry => entry.blocks ? ({
        ...entry, blocks: entry.blocks.filter(block => !skippedScoringFigures.has(block.figureId)),
      }) : entry) },
    })) }
  }
  const answers = [...materialization.answers].sort((a, b) => a.canonicalNumber - b.canonicalNumber)
  const listening = materialization.listening
  const slice = (first, last) => answers.filter(answer => answer.canonicalNumber >= first && answer.canonicalNumber <= last)
  const listeningAnswers = listening.state === 'captured'
    ? [...listening.answers].sort((a, b) => a.canonicalNumber - b.canonicalNumber) : []
  let keys = ['zhejiang-legacy', 'national-legacy'].includes(materialization.profileId) ? '' : `${listening.state === 'captured' ? `<section data-answer-section="keys">
<h2>${hasUnofficialListening(materialization) ? unofficialListeningLabel : '第一部分　听力（共两节，满分30分）'}</h2>
${rangeTable([0, 5, 10, 15].map(start => listeningAnswers.slice(start, start + 5)))}</section>` : ''}
<section data-answer-section="keys"><h2>第二部分　阅读理解（共两节，满分50分）</h2>
<h3 class="key-section">第一节（共15小题；每小题2.5分，满分37.5分）</h3>
${rangeTable([[21, 23], [24, 27], [28, 31], [32, 35]].map(([first, last]) => slice(first, last)))}
<h3 class="key-section">第二节（共5小题；每小题2.5分，满分12.5分）</h3>
${rangeTable([slice(36, 40)])}</section>
<section data-answer-section="keys"><h2>第三部分　语言运用（共两节，满分30分）</h2>
<h3 class="key-section">第一节（共15小题；每小题1分，满分15分）</h3>
${rangeTable([[41, 45], [46, 50], [51, 55]].map(([first, last]) => slice(first, last)))}
<h3 class="key-section">第二节（共10小题；每小题1.5分，满分15分）</h3>
${keyTable(slice(56, 65), 5)}</section>`
  const referencesByGroup = new Map(sourceReferences.groups.map(group => [group.groupId, group]))
  const groups = materialization.groups.filter(group => group.writingTask)
  let references = ['zhejiang-legacy', 'national-legacy'].includes(materialization.profileId) ? '' : `<h2>第四部分　写作（共两节，满分40分）</h2>`
    + groups.map(group => referenceSection(referencesByGroup.get(group.groupId), 'essays', group.writingTask.starters,
      null, [materialization.paperId, sourceDigest, candidateDigest])).join('\n')
    + (includeScoring ? groups.map(group => referenceSection(referencesByGroup.get(group.groupId), 'scoring', [], null,
      [materialization.paperId, sourceDigest, candidateDigest])).join('\n') : '')
  if (['zhejiang-legacy', 'national-legacy'].includes(materialization.profileId)) {
    ;({ keys, references } = legacyAnswerSections({ canonicalPlan, materialization, authorityRef,
      sourceReferences, sourceDigest, candidateDigest, includeScoring }))
  }
  const transcripts = listening.state === 'captured'
    ? `<section data-answer-section="transcripts" aria-label="${hasUnofficialListening(materialization) ? unofficialTranscriptLabel : '听力原文'}"><h2>${hasUnofficialListening(materialization) ? unofficialTranscriptLabel : '听力原文'}</h2>${listening.transcript.map((segment, index) =>
      `<article data-transcript-segment="${escapeHtml(segment.segmentId)}"><h3 class="transcript-label">Text ${index + 1}</h3><p class="transcript">${textHtml(segment.text)}</p></article>`,
    ).join('\n')}</section>`
    : ''
  const body = historicalHeadingSidecars.has(sourceReferenceSourceView(sourceReferences).schemaVersion)
    ? `${keys}${references}` : withGoldenSectionHeadings(`${keys}${references}`)
  return answerDocument(paperName, `${body}${transcripts}`,
    includeScoring && ['source-references-v4', 'source-references-v5'].includes(sourceReferenceSourceView(sourceReferences).schemaVersion))
}

// Section headings follow the golden spacing of the question papers (standard §4):
// 「第一节 （共 15 小题；每小题 2.5 分，满分 37.5 分）」. Booklets of the v1–v3 reference sidecars
// replay their historical bytes unchanged (verify-source-reference-scoring-v4 pins them).
const historicalHeadingSidecars = new Set(['source-references-v1', 'source-references-v2', 'source-references-v3'])
const SECTION_HEADING_HTML = /(<h3 class="(?:key-section|writing-section)">|<span class="writing-section-source">)([^<]*)(?=<\/(?:h3|span)>)/gu
function withGoldenSectionHeadings(html) {
  return html.replace(SECTION_HEADING_HTML, (match, open, text) => open + goldenSectionHeadingText(text))
}

// Assembly numbering is the question renderer's continuous item/question order.
// Source content is never synthesized into a new materialization or Writing Question.
export function buildAssembledAnswerOnlyHtml({ paperName, items, questionNumberStart = 1 }) {
  // 草稿卷内容块（单句语法填空等）以 { contentBlock, render, css } 混在题组之间，自己出那一节、接着排题号。
  const groupItems = items?.filter?.(item => !item.contentBlock) ?? []
  if (!Array.isArray(items) || !items.length || new Set(groupItems.map(item => item.detail?.id)).size !== groupItems.length) {
    throw new Error('答案版需要唯一的所选题组')
  }
  if (!Number.isSafeInteger(questionNumberStart) || questionNumberStart < 1) throw new Error('起始题号必须是正整数')
  const validated = new Set()
  const transcripts = new Map()
  let number = questionNumberStart
  const labels = { reading: '阅读理解', 'seven-choices': '七选五', cloze: '完形填空',
    'grammar-fill': '语法填空', application: '应用文', continuation: '读后续写', listening: '听力' }
  const extraCss = new Set()
  const content = items.map(({ detail, source, canonicalGroup, contentBlock, render, css }, index) => {
    if (contentBlock) {
      const rendered = render({ startNumber: number, label: `第${index + 1}题组` })
      if (!Number.isSafeInteger(rendered.nextNumber) || rendered.nextNumber < number) throw new Error('内容块题号无效')
      number = rendered.nextNumber
      if (css) extraCss.add(css)
      return rendered.html
    }
    if (!source) throw Object.assign(new Error('选中的题组没有同版本已审源参考答案；不能以教师卷替代'), { code: 'ANSWER_SOURCE_MISSING' })
    const { materialization, sourceReferences } = source
    if (detail.paperId !== materialization.paperId) throw new Error('选中的题组与答案源不属于同一卷')
    if (!validated.has(source)) {
      assertAnswerSource(materialization, source.sourceInput, source.authorityRef)
      assertSourceReferences({ ...source, sidecar: sourceReferences })
      validated.add(source)
    }
    const group = materialization.groups.find(group => group.groupId === detail.id)
    const listening = detail.groupType === 'listening'
    if (!group && !listening) throw new Error('答案源中缺少选中的题组')
    if (group?.writingTask) {
      if (!Array.isArray(detail.questions) || detail.questions.length) throw new Error('Writing Task 不能产生 Questions')
      const reference = sourceReferences.groups.find(reference => reference.groupId === group.groupId)
      return `<h2>第${index + 1}题组　${labels[group.writingTask.taskType]}</h2>`
        + referenceSection(reference, 'essays', group.writingTask.starters, '参考范文',
          [materialization.paperId, source.sourceDigest, source.candidateDigest])
    }
    if (listening && (materialization.listening.state !== 'captured' || canonicalGroup?.groupId !== detail.id
      || canonicalGroup.paperId !== materialization.paperId || canonicalGroup.groupType !== 'listening')) {
      throw new Error('听力题组需要精确 Canonical 归属')
    }
    const effective = projectEffectiveAnswers(materialization, source.answerCorrections)
    const answers = listening ? effective.listening.answers.map(answer => ({ ...answer,
      questionId: `question:listening:${answer.canonicalNumber}` })) : effective.answers
    const byId = new Map(answers.map(answer => [answer.questionId, answer]))
    const expectedIds = listening ? canonicalGroup.questions.map(question => question.questionId)
      : group.questions.map(question => question.questionId)
    if (!Array.isArray(detail.questions) || !expectedIds.length || detail.questions.length !== expectedIds.length
      || detail.questions.some((question, i) => question.id !== expectedIds[i])) throw new Error('题组问题与精确答案源不一致')
    if (group?.family === 'error-correction') {
      return `<section data-answer-section="error-correction"><h2>短文改错</h2>`
        + group.questions.map(question => {
          const answer = byId.get(question.questionId)
          if (!answer) throw new Error('Correction source answer is missing')
          return `<p>${question.sourceNumber === null ? '' : `${question.sourceNumber}. `}${textHtml(answer.value)}</p>`
        }).join('') + '</section>'
    }
    if (!Number.isSafeInteger(number + detail.questions.length - 1)) throw new Error('最终题号超出安全整数范围')
    const selected = detail.questions.map(question => {
      const answer = byId.get(question.id)
      if (!answer) throw new Error('选中的问题没有精确源答案')
      if (listening) for (const segment of materialization.listening.transcript) {
        if (segment.questionNumbers.includes(answer.canonicalNumber)) {
          transcripts.set(`${materialization.paperId}:${segment.segmentId}`, { ...segment,
            ...(answer.provenance === 'unofficial' ? { provenance: 'unofficial' } : {}) })
        }
      }
      return { ...answer, canonicalNumber: number++ }
    })
    const ranges = []
    for (let start = 0; start < selected.length; start += 5) ranges.push(selected.slice(start, start + 5))
    return `<section data-answer-section="keys" data-group-id="${escapeHtml(detail.id)}"><h2>第${index + 1}题组　${listening && selected.some(answer => answer.provenance === 'unofficial') ? unofficialListeningLabel : labels[listening ? 'listening' : group.family]}</h2>`
      + (group?.family === 'grammar-fill' ? keyTable(selected, 5) : rangeTable(ranges)) + '</section>'
  }).join('\n')
  const transcriptHtml = [...transcripts.values()].map((segment, index) =>
    `<article data-transcript-segment="${escapeHtml(segment.segmentId)}"><h3 class="transcript-label">Text ${index + 1}${segment.provenance === 'unofficial' ? ` · ${unofficialTranscriptLabel}` : ''}</h3><p class="transcript">${textHtml(segment.text)}</p></article>`,
  ).join('\n')
  return answerDocument(paperName, content + (transcriptHtml
    ? `<section data-answer-section="transcripts" aria-label="听力原文"><h2>听力原文</h2>${transcriptHtml}</section>` : ''),
  false, [...extraCss].join(''))
}

function answerDocument(paperName, content, scoringFigures = false, extraCss = '') {
  // Override the essay illustration cap only for v4 scoring charts. The
  // printable A4 height is 297 - 21 - 24mm, less the figure's 12pt margins.
  // Keep historical v1/v2/v3 HTML bytes unchanged.
  const scoringFigureCss = scoringFigures
    ? '.reference-figure--scoring img{max-height:calc(252mm - 12pt)}\n' : ''

  if (typeof paperName !== 'string' || !paperName.trim()) throw new Error('Owner-provided paper name is required')
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>${escapeHtml(paperName)} · 纯答案版</title>
<!-- Keep the full OTF bundle out of Paged.js's 24-bit CSS-tree offsets,
     as in the question print renderer. The browser still loads these faces. -->
<style data-pagedjs-ignore>
${embeddedPaperFontCss()}
</style><style>
@page{size:A4;margin:21mm 20mm 24mm;
@bottom-center{content:"英语参考答案　 第 " counter(page) " 页（共 " counter(pages) " 页）";font-family:${paperSurfaceTokens.paperFontStack};font-size:9pt}}
*{box-sizing:border-box}
body{margin:0;color:${paperSurfaceTokens.paperInk};font-family:${paperSurfaceTokens.paperFontStack};font-size:12pt;line-height:19.5pt;font-synthesis:none}
header{margin:0 0 19.5pt;break-inside:avoid;break-after:avoid}
.paper-name{font-size:18pt;line-height:27pt;font-weight:700;text-align:center;margin:0 0 8pt}
h1{font-size:20pt;line-height:27pt;font-weight:700;text-align:center;margin:0}
h2{font-size:12pt;line-height:19.5pt;font-weight:700;margin:6pt 0 0;break-after:avoid}
h3{font-size:12pt;line-height:19.5pt;font-weight:400;margin:0;break-after:avoid}
p{margin:0;orphans:2;widows:2;overflow-wrap:break-word}
.answer-keys{width:100%;border-collapse:collapse;table-layout:fixed;margin:0}
.answer-keys td{vertical-align:top;padding:0 8pt 0 0;overflow-wrap:anywhere}
.answer-keys tr{break-inside:avoid}
.answer-keys--5{table-layout:auto;--answer-content-width:170mm}
/* Override --5's auto layout only after measured overflow; 170mm is the A4
   content width after this booklet's two 20mm margins. */
.answer-keys--bounded{table-layout:fixed}
/* Separate the label from wrapping prose; 0.25em preserves the Termes space.
   break-word overrides td's anywhere so table sizing still respects whole words. */
.answer-key{display:flex;align-items:baseline;column-gap:0.25em}
.answer-key .answer-number{flex-shrink:0}
.answer-value{min-width:0;overflow-wrap:break-word}
.answer-ranges td{white-space:nowrap}
.answer-number{white-space:nowrap}
.writing-section,.writing-section-source{font-weight:400;display:block}
.writing-section,.writing-section-source,.reference-label{margin-top:6pt}
.reference-label{font-weight:700}
.reference-opening{break-inside:avoid;break-after:avoid}
.reference-paragraph--body{text-indent:2em;text-align:justify}
.reference-paragraph--title{text-align:center;font-weight:700;font-style:italic;margin:6pt 0}
.reference-paragraph--label{font-weight:700;break-after:avoid}
.reference-paragraph--salutation,.reference-paragraph--closing{break-after:avoid}
.reference-paragraph--closing,.reference-paragraph--signature{text-align:right}
.continuation-starter{text-decoration:underline;text-underline-offset:2pt}
.reference-table{width:100%;border-collapse:collapse;table-layout:auto;margin:6pt 0}
.reference-table td{border:0.35pt solid currentColor;padding:0 8pt;vertical-align:top;overflow-wrap:anywhere}
.reference-table tr{break-inside:avoid}
.reference-figure{margin:6pt 0;break-inside:avoid;page-break-inside:avoid}
.reference-figure img{display:block;max-width:100%;max-height:60mm;object-fit:contain;object-position:left center}
${scoringFigureCss}${extraCss}.source-absent{color:${paperSurfaceTokens.paperMuted}}
.transcript-label{font-weight:700;margin-top:13pt}
.transcript{white-space:normal}
</style></head><body data-pdf-edition="answerOnly" data-answer-layout="reference-v2">
<header><p class="paper-name">${escapeHtml(paperName)}</p><h1>英语学科　参考答案</h1></header>
${content}
</body></html>`
}
