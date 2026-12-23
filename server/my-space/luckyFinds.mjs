// 小海湾的碰巧（BUB-574，2026-12-23，Owner「天气彩蛋都做一下」）：四件少见的事，各自在真做到的时候由服务器发一件纪念物。
//
// 规矩（docs/cuts/cove-keepsakes/spec.md「碰巧」）：不预告、不标稀有、不绑某一个词、不奖励熬夜；和别的纪念物同一张表、同一套发放。
// - whale 鲸：在一篇写海洋动物的文章里收了词（服务器能确认这篇他真的在读）。每篇一次，一天最多一次。
// - clover 四叶草：收过的课标词，隔了一个月以上，在另一份卷子里他正读的这一篇又出现了；六篇里大约中一篇。一人一株。
// - moonflower 昙花：隔了三周以上没来，又在一个晚上回来。一人一株。
// - thrift 海石竹：一个多月前做错的题，今天做对了。一人一丛。
// 白鲁冰花不发：它是鲁冰花自己撒的种子里碰巧开出来的（shared/keepsakes/coveField.mjs）。
import { hashSeed } from '../../shared/keepsakes/cove.mjs'
import { daysBetween, keepsakeDay } from '../../shared/keepsakes/keepsakes.mjs'

export const AWAY_DAYS = 21
export const MET_AGAIN_DAYS = 30
export const OLD_MISTAKE_DAYS = 30
/** 晚上：19 点到 23 点。后半夜不算，不奖励熬夜。 */
const EVENING = [19, 23]
/** 六篇里大约中一篇。同一个人同一篇永远同一个结果，重复收词刷不出来。 */
const CLOVER_ONE_IN = 6

const SEA_ANIMAL = /\b(?:whales?|orcas?|humpbacks?|dolphins?|porpoises?|narwhals?|manatees?|seals|sea (?:turtles?|otters?|lions?|horses?|urchins?|stars?|snails?|creatures?|animals?|mammals?|birds)|seahorses?|jellyfish|octopus(?:es)?|squids?|cuttlefish|sharks?|stingrays?|manta rays?|corals?|starfish|penguins?|walrus(?:es)?|krill|plankton|oysters?|seabirds?|clownfish|salmon|tuna|marine (?:life|animals?|creatures?|species|mammals?)|ocean (?:life|animals?|creatures?))\b/giu
const SEA = /\b(?:seas?|oceans?|marine|reefs?|bays?|coast(?:s|al|line)?|underwater)\b/giu
const CETACEAN = /\b(?:whales?|dolphins?|porpoises?)\b/giu
/** 提到海洋动物至少四回，又提到海至少两回（通篇写鲸和海豚的不用），才算「写海洋动物」。离线核过 338 套卷：命中 18 篇，个别是动物园、化石这类沾边的。 */
const SEA_ANIMAL_MENTIONS = 4
const SEA_MENTIONS = 2

export function isSeaAnimalArticle(text) {
  return typeof text === 'string' && (text.match(SEA_ANIMAL)?.length ?? 0) >= SEA_ANIMAL_MENTIONS
    && ((text.match(SEA)?.length ?? 0) >= SEA_MENTIONS || (text.match(CETACEAN)?.length ?? 0) >= SEA_ANIMAL_MENTIONS)
}

const hourFormatters = new Map()
export function isEvening(now, timeZone) {
  if (!hourFormatters.has(timeZone)) hourFormatters.set(timeZone, new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23' }))
  const hour = Number(hourFormatters.get(timeZone).format(now))
  return hour >= EVENING[0] && hour < EVENING[1]
}

const has = (db, userId, kind) => Boolean(db.prepare('SELECT 1 FROM keepsakes WHERE user_id = ? AND kind = ? LIMIT 1').get(userId, kind))

/** 回来了：上一次记下的事在三周以前，现在是晚上。要在记下今天的事之前问。 */
export function moonflowerGrantFor(db, userId, { now = new Date(), timeZone }) {
  const last = db.prepare('SELECT MAX(local_day) AS day FROM keepsakes WHERE user_id = ? AND kind <> \'starfish\'').get(userId)?.day
  if (!last || (daysBetween(last, keepsakeDay(now, timeZone)) ?? 0) < AWAY_DAYS || !isEvening(now, timeZone)) return null
  return has(db, userId, 'moonflower') ? null : { kind: 'moonflower', sourceKey: 'moonflower' }
}

/** 很久以前的错题：clam 是 clamGrantFor 返回的那件，wrongAt 是最早做错的那次。 */
export function thriftGrantFor(db, userId, clam, { now = new Date(), timeZone }) {
  if ((daysBetween(keepsakeDay(clam.wrongAt, timeZone), keepsakeDay(now, timeZone)) ?? 0) < OLD_MISTAKE_DAYS || has(db, userId, 'thrift')) return null
  return { kind: 'thrift', sourceKey: 'thrift', paperId: clam.paperId, groupId: clam.groupId, questionId: clam.questionId, detail: clam.detail }
}

/**
 * 刚在一篇里收了词。place：{ paperId, paperTitle, groupId, text(), entryIds(), inSyllabus(entryId) }，
 * 后三个用到时才算（多数时候前面的条件就不成立）。返回要发的几件（可能是空的）。
 */
export function readingFindsFor(db, userId, place, { now = new Date() } = {}) {
  const grants = []
  const link = { paperId: place.paperId, groupId: place.groupId }
  const whaleKey = `whale:${place.paperId}:${place.groupId}`
  if (!db.prepare('SELECT 1 FROM keepsakes WHERE user_id = ? AND source_key = ?').get(userId, whaleKey) && isSeaAnimalArticle(place.text())) {
    grants.push({ kind: 'whale', sourceKey: whaleKey, ...link, detail: { paperTitle: place.paperTitle }, dailyLimit: 1 })
  }
  if (hashSeed('clover', userId, place.paperId, place.groupId) % CLOVER_ONE_IN === 0 && !has(db, userId, 'clover')) {
    const old = db.prepare(`SELECT w.entry_id AS entryId, w.headword FROM vocabulary_notebook_words w
      WHERE w.user_id = ? AND w.deleted_at IS NULL AND w.entry_id IS NOT NULL AND w.kind = 'word' AND EXISTS (
        SELECT 1 FROM vocabulary_notebook_occurrences o WHERE o.user_id = w.user_id AND o.word_id = w.id AND o.deleted_at IS NULL
          AND o.paper_id <> ? AND o.created_at <= ?)
      ORDER BY w.created_at, w.id`).all(userId, place.paperId, new Date(now.getTime() - MET_AGAIN_DAYS * 86_400_000).toISOString())
    const here = old.length ? place.entryIds() : null
    const word = here && old.find(row => here.has(row.entryId) && place.inSyllabus(row.entryId))
    if (word) grants.push({ kind: 'clover', sourceKey: 'clover', ...link, detail: { paperTitle: place.paperTitle, word: word.headword } })
  }
  return grants
}
