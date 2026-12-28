// 「想看某句的分析」接口（BUB-739）：
//   GET    /api/community/sentence-wishes               我提过的句子（不分卷，只给 key）
//   POST   /api/community/sentence-wishes               { paperId, groupId, key, label }：只收公开的卷、这一组正文里真有的句子；24 小时 20 句
//   DELETE /api/community/sentence-wishes               { key }：撤销自己的一句
//   GET    /api/community/sentence-wishes/echoes        写好了、还没看过的，给个人空间「今天」
//   POST   /api/community/sentence-wishes/echoes/seen   { keys }：看过了
//   GET    /api/import-agent-sentence-wishes[?paperId=] 写稿清单（Owner 或导题 Agent）。带 paperId 时另给 inPaper：这一句现在还在不在卷里
import { pickableSentences } from '../../shared/sentence-analysis/wishes.mjs'
import { sentenceKey, shownText } from '../../shared/sentence-analysis/premade.mjs'
import { buildSelectionSourceFromConsumption } from '../../shared/paper-selection/sourceProjection.mjs'
import { prepareBodyCanonicalTargets } from '../paper-canonical/routeCanonicalTargets.mjs'
import { livePublicVersion, route, withBank, withUserDb } from './reportRoutes.mjs'
import { memberReportError } from './reports.mjs'
import { addWish, listMyWishKeys, listWishEchoes, listWishesToWrite, markWishEchoesSeen, normalizeKey, normalizePaperId, normalizeWishInput, removeWish } from './wishes.mjs'

const words = { prefix: 'SENTENCE_WISH', login: '登录后才能提。' }
const MEMBER = { access: 'member', words }
const MEMBER_JSON = { ...MEMBER, json: true }

async function sentencesOf(context, paperId) {
  await prepareBodyCanonicalTargets(context, [{ paperId, consumerId: 'screen' }])
  return pickableSentences(buildSelectionSourceFromConsumption(context.loadCanonicalConsumption({ paperId, consumerId: 'screen' })))
}

// 出事时单独关掉：/opt/eqb/shared/.env 写 QUESTION_BANK_SENTENCE_WISHES=off，重启服务，不用重新部署。
// 页面读不到「我提过的句子」就不出入口，个人空间也没有回音；提过的都留着，去掉这一行再重启就接着用。写稿清单照常能看。
const switchedOff = () => process.env.QUESTION_BANK_SENTENCE_WISHES === 'off'
const whenOn = handle => input => {
  if (switchedOff()) throw memberReportError(503, 'SENTENCE_WISH_OFF', '这个功能暂时关着。')
  return handle(input)
}

const isPublic = (context, paperId) => withBank(context, db => livePublicVersion(db, paperId)) !== null

/** 每份卷只读一次：Map(句子 → 稿子里的编号)。 */
function written(read) {
  const known = new Map()
  return paperId => {
    if (!known.has(paperId)) known.set(paperId, new Map((read(paperId) ?? []).map(sentence => [sentenceKey(shownText(sentence)), sentence.id])))
    return known.get(paperId)
  }
}

async function add({ context, input }) {
  const wish = normalizeWishInput(input)
  if (!isPublic(context, wish.paperId)) throw memberReportError(404, 'SENTENCE_WISH_UNAVAILABLE', '这份卷还没公开。')
  let found
  try {
    found = (await sentencesOf(context, wish.paperId)).find(sentence => sentence.key === wish.key && sentence.groupId === wish.groupId)
  } catch {
    throw memberReportError(409, 'SENTENCE_WISH_UNAVAILABLE', '暂时没能核对这一句，稍后再试。')
  }
  if (!found) throw memberReportError(404, 'SENTENCE_WISH_NOT_IN_PAPER', '这一组里找不到这一句。')
  const userId = context.resolveDataUserId(context)
  return withUserDb(context, false, db => addWish(db, userId, { ...wish, sentence: found.sentence }))
}

/** 写好了、还没看过的。个人空间首页的汇总也用它。 */
export function myWishEchoes(context) {
  if (switchedOff()) return []
  const userId = context.resolveDataUserId(context)
  const writtenIn = written(paperId => (context.longSentencesStore && isPublic(context, paperId) ? context.longSentencesStore.readForPaper(paperId) : []))
  return withUserDb(context, true, db => listWishEchoes(db, userId, { writtenIn }))
}

async function toWrite({ context, url }) {
  const paperId = url.searchParams.has('paperId') ? normalizePaperId(url.searchParams.get('paperId')) : null
  const writtenIn = written(id => context.longSentencesStore?.readStored(id)?.sentences)
  const sentences = withUserDb(context, true, db => listWishesToWrite(db, { paperId, writtenIn }))
  if (paperId === null) return { sentences }
  // 返修改过字的句子在卷里找不到了，写了也对不上。整卷要读一遍，所以只在按卷问时核对。
  let present = null
  try { present = new Set((await sentencesOf(context, paperId)).map(sentence => sentence.key)) } catch { /* 卷子读不到：不知道，给 null */ }
  return { sentences: sentences.map(sentence => ({ ...sentence, inPaper: present && present.has(sentence.key) })) }
}

const forMe = (readOnly, action) => ({ context, input }) => {
  const userId = context.resolveDataUserId(context)
  return withUserDb(context, readOnly, db => action(db, userId, input))
}

export function createSentenceWishRoutes() {
  return [
    route('GET', /^\/api\/community\/sentence-wishes$/, whenOn(forMe(true, (db, userId) => ({ keys: listMyWishKeys(db, userId) }))), MEMBER),
    route('POST', /^\/api\/community\/sentence-wishes$/, whenOn(add), MEMBER_JSON),
    route('DELETE', /^\/api\/community\/sentence-wishes$/, forMe(false, (db, userId, input) => removeWish(db, userId, normalizeKey(input?.key))), MEMBER_JSON),
    route('GET', /^\/api\/community\/sentence-wishes\/echoes$/, ({ context }) => ({ echoes: myWishEchoes(context) }), MEMBER),
    route('POST', /^\/api\/community\/sentence-wishes\/echoes\/seen$/, forMe(false, (db, userId, input) => markWishEchoesSeen(db, userId, input?.keys)), MEMBER_JSON),
    route('GET', /^\/api\/import-agent-sentence-wishes$/, toWrite, { access: 'staff', words }),
  ]
}
