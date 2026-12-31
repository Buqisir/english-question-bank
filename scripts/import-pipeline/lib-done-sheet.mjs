// BUB-626 (Owner 2026-12-23): one done sheet per paper. It judges what is really there, online and in
// the paper's work directory, never which step ran. Something that could not be read is 缺, with the
// reason, so a paper is never called done on a failed query. Pure functions; reading is in
// lib-done-sheet-read.mjs, the command is `fast-import.mjs done-check`.
//
// 解析 proves that every group has its analysis in the online version. Whether the page shows it is
// the walk's job (BUB-629, 2026-12-23: joined cloze paragraphs hid complete analyses).
import { NO_LISTENING_EDITIONS } from '../../server/paper-import/pdfProductSet.mjs'
import { BLOCK_PDF_EDITIONS, FROZEN_PAPER_PDF_PRODUCTS, PAPER_PDF_EDITIONS } from '../../shared/paperPdfProducts.mjs'
import { gapText } from '../../server/paper-dictionary/vocabGaps.mjs'
import { LOCAL_TABLES } from '../paper-dictionary/vocab-report/live-tables.mjs'
import { isOpen } from './lib-listening-recording-check.mjs'
import { unreadableSentence } from './lib-unreadable.mjs'
import { walkPartsNotRun, walkPartsText } from '../../shared/paper-qa/walkFindings.mjs'

export const DONE_SHEET_FILE = 'done-sheet.json'
export const DONE_SHEET_SCHEMA = 'import-done-sheet-v1'
export const DONE_DECISIONS_FILE = 'done-decisions.json'
export const DONE_DECISIONS_SCHEMA = 'import-done-decisions-v1'
export const FIGURE_DECISIONS_SCHEMA = 'figure-decisions-v1'
const MIN_FIGURE_PPI = 200

export const OK = '齐了'
export const MISSING = '缺'
export const STALE = '过期'
export const NOT_NEEDED = '本卷不需要'
export const OWNER = '等 Owner'
// These are made for many papers at once, not while importing one (2026-12-24, the first new paper:
// as 缺 they made all 50 papers of a batch read 没导完 and hid what was really missing). Only a part that
// was never made waits here; one that was made and no longer fits the version online is 过期 or 缺.
export const BATCH = '等批量补'
const BATCH_ITEMS = [['senses', '判义'], ['grammarQc', '语法单空质检'], ['pdfs', '新三款 PDF'], ['listening', '旧卷听力原文对录音'], ['readingCards', '旧卷阅读小卡'], ['vocabReport', '词汇报告判词'], ['takesApart', '旧卷按题组拆开存']]
// Papers first uploaded before the import checked transcripts against the recording (BUB-687) wait for BUB-682.
export const RECORDING_CHECK_SINCE = '2026-12-25T00:00:00.000Z'
// Papers first uploaded before the import wrote reading cards (BUB-694) get theirs in bulk.
export const READING_CARDS_SINCE = '2026-12-25T00:00:00.000Z'
// Worst first: an item is as good as its worst part.
const SEVERITY = [MISSING, STALE, OWNER, BATCH, OK, NOT_NEEDED]

const part = (name, status, reason = '', extra = {}) => ({ name, status, ...(reason ? { reason } : {}), ...extra })
const unread = (name, reason) => part(name, MISSING, `查不到：${reason}`, { unread: true })
const list = (values, limit = 6) => values.length > limit ? `${values.slice(0, limit).join('、')} 等 ${values.length} 个` : values.join('、')
const short = groupId => String(groupId).split(':').at(-1)

const GROUP_NAMES = { listening: '听力', reading: '阅读', sevenChoices: '七选五', cloze: '完形', grammarFill: '语法填空', writing: '写作', errorCorrection: '短文改错' }
const groupName = group => `${GROUP_NAMES[group.groupType] ?? group.groupType} ${short(group.groupId)}`
// groupType → analysis file and how it names what it covers.
export const ANALYSIS_FILES = {
  reading: ['reading-choice-analysis-v1.json', 'questions'],
  sevenChoices: ['seven-choices-analysis-v1.json', 'questions'],
  cloze: ['cloze-analysis-v1.json', 'blanks'],
  grammarFill: ['grammar-fill-analysis-v1.json', 'blanks'],
  writing: ['writing-analysis-v1.json', 'groups'],
  listening: ['listening-analysis-v1.json', 'materials'],
}

const hasListening = online => Boolean(online.audio) || online.groups.some(({ groupType }) => groupType === 'listening')

function versionParts({ online, ownerPromotes }) {
  const { revisionId, latestRevisionId } = online
  if (!revisionId) return [part('线上修订', MISSING, '线上这一版没有对应的送审记录')]
  if (revisionId === latestRevisionId) return [part('线上修订', OK, `${online.version}，${revisionId}`)]
  const reason = `线上是 ${revisionId}，最新送审的是 ${latestRevisionId ?? '（没有）'}`
  return [part('线上修订', ownerPromotes === latestRevisionId ? OWNER : STALE, ownerPromotes === latestRevisionId ? `${reason}，等 Owner 转正` : reason)]
}

function figureParts({ online, local }) {
  if (!online.media.length) return [part('题图', NOT_NEEDED, '卷面没有图')]
  const { figures: decisions } = local
  if (decisions?.unread) return [unread('题图结论', decisions.unread)]
  if (!decisions) return [part('题图结论', MISSING, `${online.media.length} 张图都没有处理结论（signals/figure-decisions.json）`)]
  if (decisions.schemaVersion !== FIGURE_DECISIONS_SCHEMA) return [part('题图结论', MISSING, `格式不认识：${decisions.schemaVersion}`)]
  const byId = new Map(decisions.figures.map(figure => [figure.mediaId, figure]))
  return online.media.map(({ mediaId, sha256, shownSha256, figureBlockDigest = null }) => {
    const figure = byId.get(mediaId)
    const at = extra => part(short(mediaId), ...extra)
    if (!figure) return at([MISSING, '没有处理结论'])
    if (figure.originalSha256 !== sha256 || figure.shownSha256 !== shownSha256) return at([STALE, '线上的图和做结论时的不是同一张'])
    if (figure.status === 'waiting-owner') return at([OWNER, figure.reason])
    if (figure.status !== 'final') return at([MISSING, figure.reason || '还没处理完'])
    // Owner 2026-12-24: a cut from the page is not a finished figure, whatever an older decision says.
    if (figure.method === 'recut' && !(figure.keepCut && figure.ownerRef)) return at([MISSING, '只重截，还没做成原生或高清'])
    // Also for redraw and figure-block: made from a cut picture, they lack the same part (10 of 197
    // figures on 2026-12-23 had a frame drawn too tight, BUB-619).
    if (figure.edgesChecked !== true) return at([MISSING, '没查过框边有没有裁掉画面'])
    if (figure.method === 'redraw' && !figure.ownerRef) return at([MISSING, '模型重出的图没有 Owner 同意的出处'])
    if (figure.method === 'redraw' && figure.textChecked !== true) return at([MISSING, '模型重出的图没逐字核对过图里的字'])
    // Covering somebody's mark is allowed only picture by picture, by the Owner (2026-12-23, BUB-616).
    if (figure.markErased && !figure.ownerRef) return at([MISSING, '盖过标记的图没有 Owner 同意的出处'])
    if (figure.method === 'figure-block' && !figure.figureBlockDigest) return at([MISSING, '写了用图形块，没有图形块'])
    // The original picture stays the same under a figure block, so the block itself has to be online.
    if ((figure.figureBlockDigest ?? null) !== figureBlockDigest) return at([STALE, figureBlockDigest ? '线上的图形块和做结论时的不同' : '线上还没有这个图形块'])
    if (!['redraw', 'figure-block', 'recut'].includes(figure.method) && !(figure.shownPpi >= MIN_FIGURE_PPI)) return at([MISSING, `只有 ${figure.shownPpi ?? '未知'} ppi，不到 ${MIN_FIGURE_PPI}`])
    return at([OK, ''])
  })
}

const BLIND_SOLVE = {
  settled: [OK, '每题都和官方答案对上，或已有结论'],
  stale: [STALE, '题面或答案在做题后变过'],
  waiting_owner: [OWNER],
  missing: [MISSING, '没有做题结果'],
  unsolved: [MISSING, '还有题没做'],
  second_needed: [MISSING, '有题和官方答案不一样，还没做第二遍'],
  unclassified: [MISSING, '有题两遍都和官方答案不一样，还没归类'],
  transcription_error: [MISSING, '发现录错的题面或答案，还没改'],
}
// Print errors the readers reported (BUB-754). Papers begun before that have no list and lack nothing.
function unreadableParts(counts) {
  const name = '原文读不通的地方'
  if (!counts) return [part(name, NOT_NEEDED, '这份卷做题时还没有这份清单')]
  return [part(name, counts.unfinished ? MISSING : counts.waiting ? OWNER : OK, unreadableSentence(counts))]
}
function blindSolveParts({ local: { blindSolve } }) {
  const name = '独立做题'
  if (blindSolve.unread) return [unread(name, blindSolve.unread)]
  if (blindSolve.state === 'missing' && !blindSolve.required) return [part(name, NOT_NEEDED, '这份卷在独立做题上线前开始导')]
  const [status, reason] = BLIND_SOLVE[blindSolve.state] ?? [MISSING, `状态不认识：${blindSolve.state}`]
  return [part(name, status, status === OWNER ? `第 ${blindSolve.waitingOwner.join('、')} 题的官方答案等 Owner 定` : reason), ...unreadableParts(blindSolve.unreadable)]
}

function analysisParts({ online }) {
  return online.groups.map(group => {
    const name = groupName(group)
    if (!ANALYSIS_FILES[group.groupType]) return part(name, NOT_NEEDED, '这种题型没有讲评合同，写不了解析')
    const [file] = ANALYSIS_FILES[group.groupType]
    const covered = online.analyses[file]
    if (covered?.unread) return unread(name, covered.unread)
    if (!covered) return part(name, MISSING, '线上这一版没有解析')
    // Listening analyses are kept by recording segment, one file for every listening group.
    const wanted = group.groupType === 'listening' ? segmentsOf(online, group)
      : group.groupType === 'writing' ? [group.groupId] : group.questionIds
    const gone = wanted.filter(id => !covered.includes(id))
    if (!wanted.length) return part(name, MISSING, '查不出这组要有哪些解析')
    return gone.length ? part(name, MISSING, `缺 ${list(gone.map(short))}`) : part(name, OK)
  })
}

const segmentsOf = (online, group) => (online.audio?.segments ?? [])
  .filter(segment => segment.questionNumbers.some(number => group.questionNumbers.includes(number))).map(({ segmentId }) => segmentId)

function pdfParts({ online, paperId, local }) {
  const { pdfs, pack } = online
  const listening = hasListening(online)
  const frozen = (listening ? PAPER_PDF_EDITIONS : NO_LISTENING_EDITIONS).map(edition => {
    const name = FROZEN_PAPER_PDF_PRODUCTS[edition]
    if (pdfs.unread) return unread(name, pdfs.unread)
    return pdfs.editions.includes(edition) ? part(name, OK) : part(name, MISSING, '线上这一版没有')
  })
  if (online.groups.some(({ groupType }) => ANALYSIS_FILES[groupType])) {
    frozen.push(pdfs.unread ? unread('解析 PDF', pdfs.unread) : part('解析 PDF', ...(pdfs.analysisAvailable ? [OK] : [MISSING, '线上这一版没有'])))
  }
  // An import takes down the pack it built when the check fails; the check says why (BUB-553).
  const failed = pack.sha256 && local.packChecks.find(({ packSha256 }) => packSha256 === pack.sha256)?.problems
  const held = failed?.length ? failed : null
  const blocks = BLOCK_PDF_EDITIONS.map(edition => {
    const name = `新款${FROZEN_PAPER_PDF_PRODUCTS[edition]}`
    if (!listening && edition !== 'noListening8') return part(name, NOT_NEEDED, '本卷没有听力')
    if (pack.unread) return unread(name, pack.unread)
    if (pack.publicationDigest !== online.publicationDigest) return part(name, MISSING, '查的时候线上换了版本，重查一次', { unread: true })
    // The server only shows the pack of the version online; a check on this machine tells there was an earlier one.
    const never = !pack.pageCounts && !local.packChecks.length
    if (!pack.pageCounts?.[edition]) return part(name, MISSING, `没有按线上这一版出（运行 node scripts/import-pipeline/pdf-upgrade-pack.mjs ${paperId}）`, { fix: 'pdfPack', ...(never ? { batch: true } : {}) })
    return pack.status === 'active' ? part(name, OK) : part(name, MISSING, held ? `核查不过，已停用：${list(held)}` : `出了但没启用（${pack.status}）`)
  })
  return [...frozen, ...blocks, ...packCheckParts({ online, local })]
}

// Built is not checked: the pack mostly comes the night after the walk (BUB-627). A pack built again has
// another sha256 and is checked again.
function packCheckParts({ online: { pack, publicationDigest }, local: { packChecks, decisions } }) {
  const name = '新三款核查'
  if (pack.unread || pack.publicationDigest !== publicationDigest || pack.status !== 'active') return []
  const checked = packChecks.find(({ packSha256 }) => packSha256 === pack.sha256)
  if (!checked) return [part(name, MISSING, '出了还没核查', { fix: 'packCheck' })]
  // Checked again each time: the pack stays the same when it was the rule that was wrong.
  if (checked.problems.length) return [part(name, MISSING, `有问题：${list(checked.problems)}`, { fix: 'packCheck' })]
  if (!checked.warnings.length) return [part(name, OK)]
  // A warning is for someone to look at the pages, so it stays open until they wrote what they saw.
  const seen = decisions.packWarnings?.find(({ packSha256, reason }) => packSha256 === pack.sha256 && reason)
  return [seen ? part(name, OK, `要看过：${list(checked.warnings)}。结论：${seen.reason}`, { show: true }) : part(name, MISSING, `要看：${list(checked.warnings)}。看完把结论写进 done-decisions.json 的 packWarnings，packSha256 是 ${pack.sha256}`)]
}

// The transcript online, material by material, against the record of what the recording says (BUB-687).
function recordingPart({ audio, transcripts, recordingCheck: record, firstUploadedAt }) {
  const name = '对过录音'
  if (record?.unread) return unread(name, record.unread)
  const never = reason => firstUploadedAt?.unread ? unread(name, firstUploadedAt.unread)
    : firstUploadedAt < RECORDING_CHECK_SINCE ? part(name, MISSING, `等旧卷批量补：${reason}`, { batch: true }) : part(name, MISSING, reason)
  if (!record) return never('没有原文对过录音的记录')
  const hex = value => String(value).replace(/^sha256:/u, '')
  if (hex(record.audioSha256) !== hex(audio.sha256)) return part(name, STALE, '录音在核对以后换过')
  const checked = new Map((record.segments ?? []).map(segment => [segment.segmentId, segment]))
  const ids = (audio.segments ?? []).map(({ segmentId }) => segmentId)
  const without = ids.filter(id => !checked.has(id))
  const known = ids.filter(id => checked.has(id))
  const changed = known.filter(id => transcripts?.[id]?.textSha256 && checked.get(id).transcriptSha256 !== transcripts[id].textSha256)
  if (changed.length) return part(name, STALE, `${list(changed)} 的原文在核对以后改过`)
  const recut = (audio.segments ?? []).filter(({ segmentId, startSeconds, endSeconds }) => startSeconds !== undefined
    && checked.has(segmentId) && (checked.get(segmentId).cut.startSeconds !== startSeconds || checked.get(segmentId).cut.endSeconds !== endSeconds)).map(({ segmentId }) => segmentId)
  if (recut.length) return part(name, STALE, `${list(recut)} 的切点在核对以后动过`)
  const open = known.flatMap(id => checked.get(id).differences.filter(isOpen))
  if (open.length) return part(name, MISSING, `${open.length} 处和录音对不上，没写原因`)
  return without.length ? never(`${list(without)} 没有对过`) : part(name, OK)
}

function listeningParts({ online, local }) {
  if (!hasListening(online)) return [part('听力', NOT_NEEDED, '本卷没有听力')]
  const { audio, speech, labels, renditions } = online
  if (!audio?.url) return [part('录音', MISSING, '有听力题，没有录音')]
  const segments = audio.segments ?? []
  const cut = new Set(segments.flatMap(({ questionNumbers }) => questionNumbers))
  const uncut = online.groups.filter(({ groupType }) => groupType === 'listening').flatMap(group => group.questionNumbers).filter(number => !cut.has(number))
  const reasons = (local.decisions.noPlayback ?? []).filter(({ reason, questionNumbers }) => reason?.trim() && questionNumbers?.length)
  const unexplained = uncut.filter(number => !reasons.some(({ questionNumbers }) => questionNumbers.includes(number)))
  const parts = [part('录音', OK),
    !segments.length ? part('分段', MISSING, '没有分段') : unexplained.length ? part('分段', MISSING, `第 ${unexplained.join('、')} 题没有分段`)
      : uncut.length ? part('分段', NOT_NEEDED, reasons.map(({ questionNumbers, reason }) => `第 ${questionNumbers.join('、')} 题放不出单段，${reason}`).join('；')) : part('分段', OK)]
  // Only while the online cut is still the one that was checked: a later recut settles it differently.
  const skipped = local.playedFrom?.unread ? [] : (local.playedFrom ?? []).filter(({ segmentId, startSeconds }) => segments.some(segment => segment.segmentId === segmentId && segment.startSeconds === startSeconds))
  const still = skipped.filter(({ segmentId }) => !online.playedLater?.includes(segmentId))
  if (local.playedFrom?.unread) parts.push(unread('段开头', local.playedFrom.unread))
  else if (skipped.length) parts.push(still.length
    ? part('段开头', MISSING, `${still.map(({ segmentId, playedFrom }) => `${segmentId} 该从 ${playedFrom} 秒放起`).join('、')}，线上还从切点放，会听到别的声音（刚发布的等约十分钟再看）`)
    : part('段开头', OK, skipped.map(({ segmentId, playedFrom }) => `${segmentId} 播放时会自动从约 ${playedFrom} 秒起`).join('；'), { show: true }))
  // The transcript and the sentence times travel in the listening analysis file.
  const file = online.analyses[ANALYSIS_FILES.listening[0]]
  const heard = id => online.transcripts?.[id]
  const timed = id => heard(id)?.sentences > 0 && heard(id).timed === heard(id).sentences
  // A recording whose sentences cannot be aligned plays by segment; that needs a written reason.
  const whole = new Map((local.decisions.wholeSegments ?? []).filter(({ reason }) => reason).map(({ segmentId, reason }) => [segmentId, reason]))
  if (file?.unread) parts.push(unread('原文', file.unread), unread('逐句切点', file.unread))
  else {
    const textless = segments.filter(({ segmentId }) => !heard(segmentId)?.text).map(({ segmentId }) => segmentId)
    parts.push(textless.length ? part('原文', MISSING, `${list(textless)} 没有原文`) : part('原文', OK))
    parts.push(recordingPart(online))
    const untimed = segments.map(({ segmentId }) => segmentId).filter(id => !timed(id))
    const open = untimed.filter(id => !whole.has(id))
    parts.push(open.length ? part('逐句切点', MISSING, `${open.length}/${segments.length} 段没有：${list(open)}`)
      : untimed.length ? part('逐句切点', NOT_NEEDED, untimed.map(id => `${id} 按整段播放，${whole.get(id)}`).join('；')) : part('逐句切点', OK))
  }
  if (speech.unread) parts.push(unread('连读弱读', speech.unread))
  else {
    // Marks sit on timed sentences, so a segment without them is 逐句切点's to report.
    const markable = segments.filter(({ segmentId }) => timed(segmentId))
    const none = markable.filter(({ segmentId }) => !speech.segments.includes(segmentId))
    parts.push(speech.dropped ? part('连读弱读', STALE, `${speech.dropped} 句的原文或切点变了，标注对不上`, { fix: 'speech' })
      : none.length ? part('连读弱读', MISSING, `${none.length} 段没有标注`, { fix: 'speech' })
        : !markable.length ? part('连读弱读', ...(segments.every(({ segmentId }) => whole.has(segmentId)) ? [NOT_NEEDED, '全卷按整段播放'] : [MISSING, '没有逐句切点，标不了'])) : part('连读弱读', OK))
  }
  if (labels.unread) parts.push(unread('推荐标签', labels.unread))
  else if (!labels.questions) parts.push(part('推荐标签', MISSING, '服务器没认出这卷的听力题'))
  else parts.push(labels.missing.length ? part('推荐标签', MISSING, `缺 ${list(labels.missing.map(({ questionId }) => short(questionId)))}`, { fix: 'labels' }) : part('推荐标签', OK))
  const switchOn = Object.values(renditions).includes(true)
  for (const [id, name] of [['opus24', '省流量 Opus'], ['aac32', '省流量 AAC']]) {
    const found = renditions[id]
    // With QUESTION_BANK_LISTENING_OPUS off the server answers 404 for a track it holds, so the upload
    // record of this same recording decides. A track that does open proves the switch is on.
    const upload = local.renditionUploads?.[id]
    const uploaded = !switchOn && upload?.ok && audio.sha256 && upload.playbackSha256 === audio.sha256
    parts.push(found?.unread ? unread(name, found.unread) : found ? part(name, OK)
      : uploaded ? part(name, OK, '已上传，线上开关还没开', { show: true })
        : part(name, MISSING, switchOn ? '这条录音没有' : '线上读不到，这台机器也没有这条录音的上传记录', { fix: 'renditions' }))
  }
  return parts
}

// The groups that get a passage vector and search phrases.
export const PROFILED = new Set(['reading', 'sevenChoices', 'cloze', 'grammarFill'])
function searchParts({ online }) {
  const { phrases, vectors } = online
  const parts = []
  const known = !phrases.unread && !phrases.absent && Object.keys(phrases.groups).length + phrases.missing.length > 0
  // The pending lists leave out what has no summary to compute from, so an empty list is checked
  // against what this paper should have.
  const profiled = known ? new Set([...Object.keys(phrases.groups).filter(id => phrases.groups[id].status !== 'no-profile'), ...phrases.missing]) : new Set()
  const without = { passage: online.groups.filter(({ groupType }) => PROFILED.has(groupType)).map(({ groupId }) => groupId).filter(id => !profiled.has(id)),
    listening: (online.audio?.segments ?? []).map(({ segmentId }) => segmentId).filter(id => !online.transcripts?.[id]?.summary) }
  for (const [kind, name] of [['passage', '文章向量'], ['listening', '听力话题向量']]) {
    if (kind === 'listening' && !hasListening(online)) { parts.push(part(name, NOT_NEEDED, '本卷没有听力')); continue }
    const pending = vectors[kind]
    if (pending.unread) parts.push(unread(name, pending.unread))
    else if (pending.items.length) {
      const stale = pending.items.every(({ reason }) => reason === 'stale')
      parts.push(part(name, stale ? STALE : MISSING, `${list(pending.items.map(({ groupId }) => short(groupId)))}${stale ? ' 的内容变过' : ''}`, { fix: 'vectors' }))
    } else if (known && without[kind].length) {
      parts.push(part(name, MISSING, `${list(without[kind].map(short))} 没有大意或概要，算不了，待补清单也不会列`))
    // An empty pending list also comes back for a paper the server has not indexed.
    } else parts.push(known ? part(name, OK) : unread(name, '待补清单是空的，但服务器没有这卷的检索资料，证明不了已补齐'))
  }
  if (phrases.unread) return [...parts, unread('搜法', phrases.unread)]
  const stale = Object.entries(phrases.groups).filter(([, group]) => group.status === 'stale').map(([id]) => short(id))
  const other = Object.entries(phrases.groups).filter(([, group]) => !['stale', 'fresh'].includes(group.status)).map(([id]) => short(id))
  const missing = [...phrases.missing.map(short), ...other]
  return [...parts, missing.length ? part('搜法', MISSING, phrases.absent ? '一组都没有' : `缺 ${list(missing)}`, { fix: 'phrases' })
    : stale.length ? part('搜法', STALE, `${list(stale)} 的大意或话题变过`, { fix: 'phrases' })
      : known ? part('搜法', OK) : part('搜法', MISSING, '一组都没有', { fix: 'phrases' })]
}

// Cards are judged on the paper online: the page finds each by its paragraph or its sentence (BUB-694).
function readingCardParts({ paperId, online, local: { readingCards: local } }) {
  const name = '阅读小卡'
  const { readingCards: cards, firstUploadedAt } = online
  if (cards.unread) return [unread(name, cards.unread)]
  if (!Object.keys(cards.digests).length) return [part(name, NOT_NEEDED, '本卷没有能出小卡的题型')]
  if (local?.unread) return [unread('本机小卡定稿', local.unread)]
  const waiting = local?.waitingOwner.length ? [part('等 Owner 审的小卡', OWNER, list(local.waitingOwner.map(({ anchor, ruleNo, ruleWhy, suggestDrop }) => `「${anchor}」可能违反第 ${ruleNo} 条：${ruleWhy}${suggestDrop ? `（建议删：${suggestDrop}）` : ''}`)))] : []
  const command = `node scripts/import-pipeline/fast-import.mjs cards ${paperId}`
  const fits = local && Object.entries(cards.digests).every(([groupId, digest]) => local.digests[groupId] === digest)
  // Cards written by hand elsewhere stay the ones that count; the finished file here never replaces them.
  const differs = local && !cards.elsewhere && local.content !== cards.content
  const unused = () => (local.none.length ? `不用出：${list(local.none.map(({ group, reason }) => `${group} ${reason}`))}` : `写过 ${local.written} 张，核对后都没留`)
  const judge = () => {
    // Before anything else: a rewritten passage is mended by this upload, and a card dropped here must not stay online.
    if (differs && fits) return [cards.ids.length ? STALE : MISSING, cards.ids.length ? `线上 ${cards.ids.length} 张和本机定稿 ${local.count} 张不是同一份` : `本机定稿 ${local.count} 张没传上去`, { fix: 'cards' }]
    if (cards.missing.length) return [STALE, `${cards.missing.length} 张页面不显示：${list(cards.missing)}`]
    if (cards.wrongAnswer.length) return [STALE, `题目那句和现在的答案对不上：${list(cards.wrongAnswer)}`]
    if (differs) return [STALE, '写好以后题面或答案变过，变过的篇要重写']
    if (cards.ids.length) return [OK, `${cards.ids.length} 张${cards.bySentence ? `，其中 ${cards.bySentence} 张靠原句找回` : ''}${cards.byAnchor ? `，其中 ${cards.byAnchor} 张那句话改过、靠词组接回，请看一眼说明` : ''}`, { show: true }]
    if (local) return fits ? [NOT_NEEDED, local.waitingOwner.length ? '其余的都不用出' : unused()] : [STALE, '写好以后题面或答案变过，变过的篇要重写']
    if (firstUploadedAt?.unread) return [MISSING, `查不到：${firstUploadedAt.unread}`, { unread: true }]
    return firstUploadedAt < READING_CARDS_SINCE ? [MISSING, '等旧卷批量补', { batch: true }] : [MISSING, `没有写，运行 ${command}`]
  }
  return [part(name, ...judge()), ...waiting]
}

function senseParts({ online: { senses, version } }) {
  if (senses.unread) return [unread('判义', senses.unread)]
  if (!senses.indexed) return [part('判义', MISSING, '词典还没收这份卷', { batch: true })]
  if (senses.versionName !== version) return [part('判义', STALE, `词典收的是 ${senses.versionName}，线上是 ${version}`)]
  return [senses.pending ? part('判义', MISSING, '还有没判的词', { batch: true }) : part('判义', OK)]
}

// The tables ship with the code, so this always waits for the next push, a repaired paper's too (BUB-634): it never holds the paper back.
function vocabParts({ online: { vocab } }) {
  const unchecked = reason => [part('词汇报告', MISSING, `没查，${reason}`, { batch: 'always' })]
  if (vocab.unread) return unchecked(vocab.unread)
  if (vocab.excluded) return [part('词汇报告', NOT_NEEDED, '词典不收这份卷')]
  const passages = Object.keys(vocab.texts).length
  if (!passages) return unchecked('卷面里没认出要判的正文')
  const by = vocab.local ? `（${LOCAL_TABLES}）` : ''
  return [vocab.gaps.length ? part('词汇报告', MISSING, `${vocab.gaps.map(gapText).join('；')}${by}。判完随下次推送上线，之前页面显示待核`, { batch: 'always' }) : part('词汇报告', OK, `${passages} 篇都判过${by}`)]
}

function grammarParts({ online }) {
  if (!online.groups.some(({ groupType }) => groupType === 'grammarFill')) return [part('单空质检', NOT_NEEDED, '本卷没有语法填空')]
  const { grammarQc: qc } = online
  if (qc.unread) return [unread('单空质检', qc.unread)]
  const excluded = qc.excluded ? `，另有 ${qc.excluded} 空切不成单题` : ''
  if (!qc.questions) return [part('单空质检', MISSING, `没有切出单空题${excluded}`)]
  return [qc.pending.length ? part('单空质检', MISSING, `${qc.pending.length}/${qc.questions} 空没有质检${excluded}`, { batch: true }) : part('单空质检', OK, `${qc.questions} 空${excluded}`)]
}

function seriesParts({ paperId, local: { series, hasSeries, decisions } }) {
  if (hasSeries === false) return [part('系列', NOT_NEEDED, '真题不分系列')]
  if (series?.unread) return [unread('系列', series.unread)]
  // 康德 lists its papers itself, without a second level.
  const home = (series?.series ?? []).flatMap(top => [
    ...(top.paperIds?.includes(paperId) ? [top.label] : []),
    ...(top.children ?? []).filter(child => child.paperIds.includes(paperId)).map(child => `${top.label} › ${child.label}`)])
  if (home.length) return [part('系列', OK, home.join('；'))]
  if (decisions.series?.none && decisions.series.reason) return [part('系列', NOT_NEEDED, `不属于任何系列：${decisions.series.reason}`)]
  return [part('系列', MISSING, series ? '没归系列，也没写明不属于任何系列' : '系列表还没有上线（BUB-570）')]
}

const CONCLUSIONS = { changed: '已改', kept: '保留原样' }
function doubtParts({ local: { doubts, decisions } }) {
  if (doubts.unread) return [unread('存疑字', doubts.unread)]
  if (!doubts.length) return [part('存疑字', NOT_NEEDED, '没有存疑字')]
  const byId = new Map((decisions.uncertain ?? []).map(entry => [entry.id, entry]))
  return doubts.map(({ id, text }) => {
    const name = `${id}「${String(text).slice(0, 40)}」`
    const entry = byId.get(id)
    if (!entry) return part(name, MISSING, '没有结论')
    if (entry.text !== text) return part(name, STALE, '写结论后这处的字变了')
    if (entry.conclusion === 'waiting_owner') return part(name, OWNER, entry.reason)
    return CONCLUSIONS[entry.conclusion] && entry.reason ? part(name, OK, `${CONCLUSIONS[entry.conclusion]}：${entry.reason}`)
      : part(name, MISSING, '结论要写 changed、kept 或 waiting_owner，并写 reason')
  })
}

// Site-wide layout tickets are not this paper's: only its own blockers and layout failures count.
function walkItemParts({ online, local: { walks } }) {
  if (walks.unread) return [unread('走查', walks.unread)]
  const walk = walks.find(({ revisionId }) => revisionId === online.revisionId)
  if (!walk) return [walks.length ? part('走查', STALE, `走的是 ${list(walks.map(({ revisionId }) => revisionId ?? '（没认出版本）'), 2)}，线上是 ${online.revisionId}`) : part('走查', MISSING, '没有走查')]
  const notRun = walkPartsNotRun(walk)
  if (notRun.length) return [part('走查', MISSING, `没跑成：${walkPartsText(notRun)}`)]
  if (walk.blockers) return [part('走查', MISSING, `有 ${walk.blockers} 条挡发布的问题没解决`)]
  const ownLayout = walk.layoutFailures - (walk.siteLayoutFailures ?? 0)
  return [ownLayout > 0 ? part('走查', MISSING, `有 ${ownLayout} 条本卷的排版问题没解决`) : part('走查', OK)]
}

/** Whether the paper last sent can be kept by question group; every upload judges that again (lib-takes-apart.mjs). */
function takesApartParts({ local: { takesApart: result } }) {
  const name = '按题组拆开存'
  if (result?.unread) return [unread(name, result.unread)]
  if (!result) return [part(name, NOT_NEEDED, '送审时还没有这一步，或不是在这台机器上送审的')]
  return [result.ok ? part(name, OK, `拆成 ${result.pages} 页，装回来逐字节相同`) : part(name, MISSING, result.reason, { batch: result.online ? 'always' : false })]
}

const ITEMS = [
  ['version', '软发布版本', versionParts],
  ['figures', '题图', figureParts],
  ['blindSolve', '独立做题', blindSolveParts],
  ['analyses', '解析（只查文件齐，显示由走查看）', analysisParts],
  ['pdfs', 'PDF', pdfParts],
  ['listening', '听力', listeningParts],
  ['search', '检索', searchParts],
  ['readingCards', '阅读小卡', readingCardParts],
  ['senses', '判义', senseParts],
  ['vocabReport', '词汇报告', vocabParts],
  ['grammarQc', '语法单空质检', grammarParts],
  ['series', '系列', seriesParts],
  ['doubts', '存疑字', doubtParts],
  ['walk', '走查', walkItemParts],
  ['takesApart', '按题组拆开存', takesApartParts],
]
// Read from this machine alone, so still worth judging when nothing is online.
const LOCAL_ITEMS = new Set(['blindSolve', 'series', 'doubts', 'takesApart'])

/**
 * @param facts { paperId, online, local, ownerPromotes? } from lib-done-sheet-read.mjs
 * @param previous the paper's last done sheet: something missing now that was there on an earlier
 *   version was left behind by a repair, so it is 过期, not 缺.
 */
export function buildDoneSheet(facts, previous = null, now = new Date()) {
  const { online } = facts
  const version = online.unread ? null : online.version
  const items = ITEMS.map(([key, title, judge]) => {
    const parts = (online.unread && !LOCAL_ITEMS.has(key) ? [unread(title, online.unread)] : judge(facts)).map(entry => {
      const before = previous?.items?.find(item => item.key === key)?.parts.find(({ name }) => name === entry.name)
      if ([OK, NOT_NEEDED].includes(entry.status)) return { ...entry, okVersion: version ?? before?.okVersion ?? null }
      const okVersion = before?.okVersion ?? null
      const outdated = entry.status === MISSING && !entry.unread && entry.batch !== 'always' && okVersion && version && okVersion !== version
      return { ...entry, okVersion, ...(outdated ? { status: STALE, reason: `${okVersion} 时是齐的，换成 ${version} 后：${entry.reason}` } : entry.status === MISSING && entry.batch ? { status: BATCH } : {}) }
    })
    const status = SEVERITY.find(name => parts.some(entry => entry.status === name)) ?? MISSING
    return { key, title, status, checkedVersion: version, parts }
  })
  const incomplete = items.filter(({ status }) => [MISSING, STALE].includes(status))
  // 等批量补 does not hold the paper back; it is listed by paper for whoever makes it.
  const waitingOwner = items.filter(({ parts }) => parts.some(({ status }) => status === OWNER))
  return { schemaVersion: DONE_SHEET_SCHEMA, paperId: facts.paperId, checkedAt: now.toISOString(),
    online: online.unread ? null : { version, revisionId: online.revisionId, publicationDigest: online.publicationDigest },
    complete: !incomplete.length, done: !incomplete.length && !waitingOwner.length, items }
}

// The repairs that can run by themselves for this sheet, each once.
export const doneSheetFixes = sheet => [...new Set(sheet.items.flatMap(({ parts }) => parts)
  .filter(({ status, fix }) => fix && [MISSING, STALE, BATCH].includes(status)).map(({ fix }) => fix))]

function itemNote({ parts, status }) {
  const open = parts.filter(entry => [MISSING, STALE, OWNER, BATCH].includes(entry.status))
  const mixed = new Set(open.map(entry => entry.status)).size > 1
  const notes = open.map(entry => `${mixed ? `${entry.status}·` : ''}${entry.name}：${entry.reason}`)
  // What a paper does without is always shown with its reason, so nobody takes it for forgotten.
  const without = parts.filter(entry => entry.status === NOT_NEEDED).map(entry => `${entry.name}（${NOT_NEEDED}：${entry.reason}）`)
  const fine = !open.length && status === OK ? parts.filter(entry => entry.status === OK) : []
  // A warning someone looked at stays readable once it is settled: the owner still has to hear of it.
  const settled = parts.filter(entry => entry.show && entry.status === OK && fine.length !== 1).map(entry => `${entry.name}：${entry.reason}`)
  return [...notes, ...settled, ...(fine.length === 1 && fine[0].reason ? [fine[0].reason] : fine.length > 1 ? [`${fine.length} 样都在`] : []), ...without].join('；')
}

const cell = text => String(text).replace(/\|/gu, '/').replace(/\s*\n\s*/gu, ' ')

const waitsForBatch = (sheet, key) => Boolean(sheet.items?.find(item => item.key === key)?.parts.some(({ status }) => status === BATCH))

export function doneSheetHeadline(sheet) {
  const open = sheet.items.filter(({ status }) => [MISSING, STALE].includes(status))
  if (sheet.unchecked) return `没查完：${sheet.unchecked}`
  const batch = BATCH_ITEMS.filter(([key]) => waitsForBatch(sheet, key)).map(([, name]) => name)
  const later = batch.length ? `；等批量补：${batch.join('、')}` : ''
  if (open.length) return `没导完：${open.map(({ title, status }) => `${title.replace(/（.*）/u, '')}${status}`).join('、')}${later}`
  if (!sheet.done) return `等 Owner：${sheet.items.filter(({ parts }) => parts.some(({ status }) => status === OWNER)).map(({ title }) => title).join('、')}${later}`
  return later ? `这份卷该做的都齐了${later}` : '导完了，每一项都齐'
}

export function doneSheetTable(sheet) {
  const online = sheet.online ? `线上 ${sheet.online.version}（${sheet.online.revisionId}）` : '线上版本没查到'
  return [`# ${sheet.paperId} 完工单`, '', `${doneSheetHeadline(sheet)}。${online}。`, '', '| 项 | 状态 | 说明 |', '|---|---|---|',
    ...sheet.items.map(item => `| ${item.title} | ${item.status} | ${cell(itemNote(item))} |`), ''].join('\n')
}

// Batch summary from the stored sheets: the papers that are not done, one line each, then the paper ids
// to hand to whoever makes each of the three in bulk.
export function doneSheetLines(papers) {
  const rows = papers.filter(({ sheet }) => !sheet?.done)
  const later = BATCH_ITEMS.map(([key, name]) => [name, papers.filter(({ sheet }) => sheet && !sheet.unchecked && waitsForBatch(sheet, key))])
    .filter(([, waiting]) => waiting.length)
  return [...(rows.length ? [`完工单没齐：${rows.length} 份卷`, ...rows.map(({ paperId, paperName, sheet }) =>
    `- ${paperName}（${paperId}）：${sheet ? doneSheetHeadline(sheet) : '还没有完工单'}`)] : []),
  ...(later.length ? ['等批量补（卷号交给补的线程，补完逐份重跑 done-check）',
    ...later.map(([name, waiting]) => `- ${name} ${waiting.length} 份：${waiting.map(({ paperId }) => paperId).join(',')}`)] : [])]
}
