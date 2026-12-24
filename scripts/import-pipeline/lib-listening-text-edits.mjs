// Chosen sentences of a stored listening explanation, changed without writing the whole again (BUB-682).
// A draft written today must also explain every wrong option built from heard words; many stored ones do
// not, so they cannot go through the draft route for one wrong word. Only the Chinese that explains the
// recording can change: translations, summaries, reasons. One bad edit refuses them all.
import { isDeepStrictEqual } from 'node:util'
import { mergeListeningSentenceAnalysis, sentencesFollowAlignment } from '../../server/paper-import-ai/analyzeListening.mjs'
import { EN_TURN, turns, ZH_TURN } from '../../shared/paper-qa/listeningAnalysis.mjs'

// Written back in the same form, so that nothing but what was edited differs in the file.
const formOf = (stored, analysis) => [2, 1, 0].flatMap(indent => ['\n', ''].map(end => value => JSON.stringify(value, null, indent) + end))
  .find(write => write(analysis) === stored)

const FIELDS = ['target', 'field', 'before', 'after', 'reason']
const text = value => typeof value === 'string' && value.trim() !== ''
const own = (value, key) => value && Object.hasOwn(value, key) ? value[key] : undefined

// Where a field lives: [holder, key]. Anything not listed here cannot be reached.
function locate(analysis, target, field) {
  const [name, key, more] = field.split('/')
  if (more !== undefined) return []
  const material = own(analysis.materials, target)
  if (material) {
    if (['translationZh', 'summaryZh'].includes(field)) return [material, field]
    if (name === 'sentences') return [material.sentences?.find(({ id }) => id === key), 'zh']
    return []
  }
  const question = own(analysis.questions, target)
  if (!question) return []
  if (['reasonZh', 'stemTranslationZh'].includes(field)) return [question, field]
  if (name === 'optionTranslationsZh') return [question.optionTranslationsZh, key]
  if (name === 'distractors') return [question.distractors?.find(({ label }) => label === key), 'explanationZh']
  return []
}

const SPEAKERS = { M: '男', W: '女', Man: '男', Woman: '女' }

const LABEL = '[男女](?:士|生|说|孩)?\\s*[\\d一二]?[:：]'
const labels = translation => String(translation).match(new RegExp(LABEL, 'gu')) ?? []

function sameTurns(material, before) {
  const chinese = turns(material.translationZh, ZH_TURN)
  const english = turns(material.transcript, EN_TURN)
  // Old translations of a dialogue may run on in one paragraph; such a one keeps its shape and its speakers.
  if (chinese.length < 2 || !english.every(({ speaker }) => speaker)) {
    return chinese.length === turns(before, ZH_TURN).length && isDeepStrictEqual(labels(material.translationZh), labels(before))
  }
  const was = turns(before, ZH_TURN)
  return english.length === chinese.length && !chinese.some(turn => labels(turn.text).length) && english.every(({ speaker }, index) =>
    // A speaker with a name keeps the label the turn had.
    SPEAKERS[speaker] ? SPEAKERS[speaker] === chinese[index].speaker.slice(0, 1) : was.length !== chinese.length || was[index].speaker === chinese[index].speaker)
}

// English as the reader sees it, with the figure before it (「50 dollars」), and whether a source says it word for word.
const quotes = value => value.match(/(?:\p{Sc}?\d[\d:.,]*[%-]?\s?)?\p{Script=Latin}(?:[^\p{Script=Han}（）“”《》，。；：、？！\n]*[\p{Script=Latin}\d])?/gu) ?? []
const says = (source, quote) => source.split(quote).some((left, index, parts) => index < parts.length - 1
  && !/(?:[\p{Script=Latin}\d]|\p{Script=Latin}['’]|\d[,.:])$/u.test(left) && !/^(?:[\p{Script=Latin}\d]|['’]\p{Script=Latin})/u.test(parts[index + 1]) && !(/\d$/u.test(quote) && /^[,.:]\d/u.test(parts[index + 1])))

// The page shows the whole translation and one under each sentence; both must say the same.
const flat = value => String(value).replace(new RegExp(`^\\s*${LABEL}`, 'gmu'), '').replace(/\s/gu, '')
function bothCopies(before, after, edits) {
  const sentences = before.sentences ?? []
  if (!sentences.some(({ zh }) => zh)) return true
  const same = ({ sentences: list, translationZh }) => list.every(({ zh }) => zh) && flat(list.map(({ zh }) => zh).join('')) === flat(translationZh)
  if (same(after)) return true
  if (same(before)) return false
  // They already differ somewhere: then every change has to be made on both sides.
  // A sentence stored without its Chinese has no second copy to keep.
  const alone = sentences.reduce((left, { zh }) => zh ? left.replace(flat(zh), '\n') : left, flat(before.translationZh))
  // Only when every other sentence stands in the whole word for word is the rest really that sentence.
  const known = sentences.some(({ zh }) => !zh) && sentences.every(({ zh }) => !zh || flat(before.translationZh).includes(flat(zh)))
  const side = whole => edits.filter(({ field, before: old }) => (field === 'translationZh') === whole
    && !(whole && known && flat(old) && alone.includes(flat(old)))).map(edit => JSON.stringify([edit.before, edit.after])).sort()
  return isDeepStrictEqual(side(true), side(false))
}

/**
 * The stored sentences with the times the aligner gives today (BUB-700): changing the Chinese alone would keep the old ones.
 * Only the times change. A segment whose sentences are not the aligner's own stops the merge: its times cannot be checked.
 */
export function refreshSentenceTimes(bytes, aligned) {
  const stored = Buffer.from(bytes).toString('utf8')
  const analysis = JSON.parse(stored)
  const form = formOf(stored, analysis)
  const said = sentences => sentences.map(({ id, en, speaker, utf16Start, utf16End, passes }) => [id, en, speaker ?? null, utf16Start, utf16End, passes?.length])
  const changes = []
  const problems = []
  const today = mergeListeningSentenceAnalysis(analysis, aligned)
  for (const [segment, material] of Object.entries(analysis.materials)) {
    const { sentences } = material
    if (!sentences) continue
    const now = aligned.find(entry => entry.segment === segment)
    const generated = today.materials[segment].sentences
    if (!generated || !isDeepStrictEqual(said(sentences), said(generated))) {
      // An older split at the printed line ends stays while its times are today's.
      const clips = (now?.passes ?? []).map(({ former: _, shortEndSeconds: _short, ...clip }) => clip)
      if (!generated || !sentencesFollowAlignment(material, generated, clips)) {
        problems.push(`${segment}：${generated ? '存着的分句和现在的分句不一样' : `现在对不出逐句时间（${now?.reasons?.join('、') || '没有这一段'}）`}`)
      }
      continue
    }
    sentences.forEach((sentence, index) => {
      const { passes } = generated[index]
      if (isDeepStrictEqual(passes, sentence.passes)) return
      changes.push({ segment, id: sentence.id, en: sentence.en, before: sentence.passes, after: passes })
      sentence.passes = passes
    })
  }
  if (problems.length) throw new Error(`逐句时间没法更新，听力讲解一处也没改：\n${problems.join('\n')}`)
  if (changes.length && !form) throw new Error('听力讲解文件不是标准写法，改时间没法保证别处不变')
  return { bytes: changes.length ? Buffer.from(form(analysis)) : bytes, changes }
}

/**
 * Segments whose connected-speech marks no longer show: the store keeps a sentence's marks only while its text and its
 * first reading's times stay (server/listening-connected-speech/store.mjs), and drops them without a word.
 */
export function connectedSpeechToRelabel(before, after) {
  return Object.entries(after?.materials ?? {}).flatMap(([segment, { sentences = [] }]) => {
    // No sentences any more: nothing to mark, but the old marks are gone all the same.
    if (!sentences.length) return before?.materials?.[segment]?.sentences?.length ? [{ segment, sentences: [], unmarkable: true }] : []
    const was = new Map((before?.materials?.[segment]?.sentences ?? []).map(sentence => [sentence.id, sentence]))
    const moved = sentences.filter(({ id, en, passes }) => {
      const old = was.get(id)
      return !old || old.en !== en || ['start', 'end'].some(key => !(Math.abs(old.passes?.[0]?.[key] - passes?.[0]?.[key]) <= 0.005))
    })
    return moved.length ? [{ segment, sentences: moved.map(({ id }) => id) }] : []
  })
}

/** `optionTexts` is { questionId: [stem, option texts] }, from the paper itself. */
export function editListeningTexts(bytes, { paperId, edits, ...rest }, optionTexts) {
  const stored = Buffer.from(bytes).toString('utf8')
  const analysis = JSON.parse(stored)
  if (Object.keys(rest).length || paperId !== analysis.paperId || !Array.isArray(edits) || !edits.length) {
    throw new Error('听力讲解改动要写 paperId（和这份卷一致）和 edits 清单，别的不写')
  }
  const form = formOf(stored, analysis)
  if (!form) throw new Error('听力讲解文件不是标准写法，改完没法保证别处不变')
  const fixed = structuredClone(analysis)
  const problems = []
  const fields = new Map()
  edits.forEach((edit, index) => {
    const refuse = message => problems.push(`第 ${index + 1} 处（${edit?.target ?? '?'} ${edit?.field ?? '?'}）：${message}`)
    if (!isDeepStrictEqual(Object.keys(edit ?? {}).sort(), [...FIELDS].sort())
      || FIELDS.some(field => field === 'after' ? typeof edit.after !== 'string' : !text(edit[field]))) return refuse(`只能有 ${FIELDS.join('、')} 五项，除 after 可以是空的，都要写`)
    const { target, field, before, after } = edit
    const [holder, key] = locate(fixed, target, field)
    const value = own(holder, key)
    if (typeof value !== 'string') return refuse('没有这个字段，或这个字段不能改')
    const hits = value.split(before).length - 1
    if (before === after || hits !== 1) return refuse(before === after ? '改前、改后相同' : `原句要正好出现一次，现有 ${hits} 次`)
    const next = value.replace(before, () => after)
    if (!text(next)) return refuse('改完是空的')
    holder[key] = next
    fields.set(`${target} ${field}`, edit)
  })
  for (const { target, field } of fields.values()) {
    const [now, was] = [fixed, analysis].map(document => { const [holder, key] = locate(document, target, field); return holder[key] })
    const material = own(fixed.materials, target) ?? fixed.materials[fixed.questions[target].segmentId]
    const sources = [material.transcript, ...material.questionIds.flatMap(id => optionTexts[id] ?? [])].filter(text)
    for (const quote of quotes(now).filter(quote => !quotes(was).includes(quote))) {
      // 「选 B」 names an option; it is not a quotation.
      if (!/^[A-H]$/u.test(quote) && !sources.some(source => says(source, quote))) problems.push(`${target} ${field}：英文「${quote}」在这段原文、题干和选项里找不到`)
    }
  }
  // 「选 X」 says the official answer.
  for (const id of new Set(edits.map(edit => edit?.target))) {
    const [now, was] = [fixed, analysis].map(document => own(document.questions, id))
    const chosen = value => (String(value).match(/选\s*[A-H](?![\p{Script=Latin}\d])/gu) ?? []).map(hit => hit.at(-1))
    if (!now) continue
    const wrong = chosen(now.reasonZh).find(letter => letter !== now.officialAnswer && !chosen(was.reasonZh).includes(letter))
    if (wrong) problems.push(`${id}：讲解写选 ${wrong}，答案是 ${now.officialAnswer}`)
  }
  for (const [segmentId, material] of Object.entries(fixed.materials)) {
    const mine = edits.filter(edit => edit?.target === segmentId && /^(?:translationZh$|sentences\/)/u.test(edit.field))
    const before = analysis.materials[segmentId]
    if (!mine.length) continue
    if (!sameTurns(material, before.translationZh)) problems.push(`${segmentId}：译文的行数或说话人和原文对不上`)
    if (!bothCopies(before, material, mine)) problems.push(`${segmentId}：整段译文和逐句译文只改了一边，或改完两边还对不上；请一次改到两边相同`)
  }
  if (!problems.length && isDeepStrictEqual(fixed, analysis)) problems.push('几处改动互相抵消，改完和原来一样')
  if (problems.length) throw new Error(`听力讲解一处也没改：\n${problems.join('\n')}`)
  return { bytes: Buffer.from(form(fixed)), changes: edits.map(({ target, field, before, after }) => ({ target, field, before, after })) }
}
