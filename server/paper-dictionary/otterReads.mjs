// 读路径切换（契约 §8.3，规划 12-14 定「先切换」）：词条徽章、真题词频看板、按词找篇章三处查询改读词典底座
// （otter.sqlite 的计数表和列表小表），只在 insights worker 里跑，主线程只 await。结果和 git 数据（frequency.mjs）
// 同一套形状，前端不用改；看不到的卷按读者分档（员工 all、其余 public），撤下的卷底座里已经没有。
// 计数口径（规划 12-14）：非歧义、去掉误配标记的全部出现，不要求已判义；答案区不算。
// 只有主线程上才有的东西（出处名、题组名、义项中文、能否打开）由 runtime 补。
import { readSenseSkipList } from './senseSkipList.mjs'
import { runStepsSync } from './steps.mjs'
import { frequencyPage, levelOf, readCurriculumLevels, readLevelTables } from './frequency.mjs'

// 看板整表按读者分档缓存：库变了（generation）也至少隔这么久才重建，重建期间先给旧表。
export const BOARD_MIN_REBUILD_MS = 60_000
// 篇章一页最多这么多组，每组最多这么多句（git 版一次给全部题组；常用词上千组，底座只给前一页）。
export const PASSAGE_GROUPS = 50
const PAPERS_KEEP_MS = 30 * 60_000
export const PASSAGE_SENTENCES = 5

const viewerOf = ({ staff = false } = {}) => ({ staff: Boolean(staff), answers: false })
const yieldNow = () => new Promise(resolve => setImmediate(resolve))
const notReady = index => !index?.ready

export function createOtterReads({ rootDir, levels = null, now = () => Date.now(), pause = yieldNow }) {
  let curriculum = levels
  const levelsNow = () => (curriculum ??= readCurriculumLevels(rootDir))
  let skipped = null
  const functionWords = () => (skipped ??= new Set(readSenseSkipList(rootDir).ids ?? []))
  const boards = new Map()

  // 一张整表：全部词条 { entryId, headword, kind, level, counts }。分片建，片间让出（worker 里其他请求照答）。
  // 每份卷进了哪些词（真题卷数）按读者留着，卷没变就接着用（见 otterIndex boardRowsSteps）；最多留 30 分钟。
  const papersKept = new Map()
  async function buildBoard(index, viewer) {
    const audience = viewer.staff ? 'all' : 'public'
    const kept = papersKept.get(audience)
    const fresh = kept && now() - kept.at < PAPERS_KEEP_MS ? kept.value : null
    const steps = index.boardRowsSteps({ viewer, gaokaoPapers: fresh })
    let step = steps.next()
    let slice = performance.now()
    while (!step.done) {
      if (performance.now() - slice > 10) {
        await pause()
        slice = performance.now()
      }
      step = steps.next()
    }
    if (step.value.gaokaoPapers.byEntry !== fresh?.byEntry) papersKept.set(audience, { value: step.value.gaokaoPapers, at: now() })
    const levelMap = levelsNow()
    const tables = readLevelTables(rootDir)
    const rows = step.value.rows.map(({ lists, ...row }) => ({ ...row, level: levelOf({ headword: row.headword, kind: row.kind, lists }, levelMap, tables) }))
    return { rows, generation: step.value.generation, dirty: step.value.dirty, builtAt: now() }
  }
  function boardFor(index, viewer) {
    const key = `${index.db ? 'db' : 'none'}:${viewer.staff ? 'all' : 'public'}`
    let slot = boards.get(key)
    if (!slot) boards.set(key, slot = { table: null, building: null })
    const start = () => {
      slot.building ??= buildBoard(index, viewer)
        .then(table => { slot.table = table; return table })
        .finally(() => { slot.building = null })
      return slot.building
    }
    if (!slot.table) return start()
    const stale = slot.table.generation !== index.generation && now() - slot.table.builtAt >= BOARD_MIN_REBUILD_MS
    if (stale) start().catch(() => { /* 下次请求再试，这次先给旧表 */ })
    return Promise.resolve(slot.table)
  }

  return {
    /** senses: true 时每条另带 senseUses（各义项已判的卷数、次数，BUB-552）；虚词不逐处判义，不带。 */
    /** 词条徽章：{ entries: { [entryId]: { counts } | { updating } }, years, realPapers, recentFrom }；底座没就绪 pending。 */
    summary(index, { entryIds = [], staff = false, senses = false } = {}) {
      if (notReady(index)) return { pending: true, entries: {} }
      const viewer = viewerOf({ staff })
      const result = index.entrySummaries(entryIds.slice(0, 50), { viewer })
      if (senses) {
        for (const [entryId, entry] of Object.entries(result.entries)) {
          const uses = entry.counts && !functionWords().has(entryId) ? index.entrySenseUses(entryId, { viewer }) : null
          if (uses) entry.senseUses = uses
        }
      }
      return { ...result, ...index.realPapers({ viewer }) }
    },

    /** 看板一页，和 git 版同一形状；底座没就绪、整表还在建时 updating。 */
    async board(index, { query = {}, staff = false } = {}) {
      const viewer = viewerOf({ staff })
      if (notReady(index) || !index.tablesReady()) {
        return { ...frequencyPage([], query), years: [], realPapers: 0, pending: true, updating: true }
      }
      const table = await boardFor(index, viewer)
      return { ...frequencyPage(table.rows, query), ...index.realPapers({ viewer }),
        ...(table.generation !== index.generation ? { asOfGeneration: table.generation } : {}) }
    },

    /** 卷面点词、划选：这几块各取一段的出现行（见 otterIndex.occurrencesAt）；底座没就绪 notReady。 */
    at(index, { paperId, spans = [], staff = false } = {}) {
      if (notReady(index)) return { state: 'notReady', spans: [] }
      return index.occurrencesAt(String(paperId), spans.slice(0, 8), { viewer: viewerOf({ staff }) })
    },

    /** 听力练习页、题本页点的词是不是专名、在不在判过的短语里（见 otterIndex.nameNear）；底座没就绪当没有。 */
    nameNear(index, { paperId, staff = false, ...place } = {}) {
      return notReady(index) ? { nameMark: null, phrase: null } : index.nameNear(paperId, place, { viewer: viewerOf({ staff }) })
    },

    /** 按词找篇章：前一页题组和每组几句，加分面、计数；出处名等由主线程补。 */
    passages: (index, args) => runStepsSync(passagesSteps(index, args)),
    passagesSteps,
  }

  function* passagesSteps(index, { entryId, source = 'all', type = null, senseId = null, staff = false } = {}) {
    const viewer = viewerOf({ staff })
    if (notReady(index)) return { pending: true, updating: true, total: 0, groups: [], facets: null }
    const tier = source === 'real' ? 'gaokao' : source === 'mock' ? 'mock' : null
    const groups = yield* index.entryPassageGroupsSteps(entryId, { viewer, tier, groupType: type, senseId,
      limit: PASSAGE_GROUPS, sentences: PASSAGE_SENTENCES })
    const summary = index.entrySummaries([entryId], { viewer }).entries?.[entryId] ?? null
    return { ...groups, counts: summary?.counts ?? null, ...index.realPapers({ viewer }) }
  }
}
