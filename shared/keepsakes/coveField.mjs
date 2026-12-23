// 小海湾花田（BUB-574，2026-12-22）：从纪念物清单算出坡上有哪几株花、各自哪天种下、哪几天添过肥。
//
// Owner 12-22 定的规则：
// - 每类事第一次做，坡上落一颗种子；是什么花因人而异（由 coveSeed 定），一轮里不重样。
// - 同一类事以后再做，是给那一株添肥，一天算一次；添满 3、7、15、31 天各从旁边多长一枝，不加快长高。
// - 添满 15、31 天，那株自己撒下一颗种子，旁边再长一小株。
// - 花按日历长，来不来都长；种下的位置不再变。
// 全部现算，不存；前后端共用的纯函数。清单里只有最近几件也能算（个人空间页顶那一条用），
// 所以品种和位置只看种类，不看先后。
import { addDays, daysBetween } from './keepsakes.mjs'
import { hashSeed, seededOrder, seededRandom } from './cove.mjs'

/** 会种花的种类。只能往后加：下标决定品种和位置，挪动会让老用户的花换种。 */
export const FIELD_KINDS = Object.freeze(['stone', 'flower', 'scallop', 'clam', 'starfish', 'listen', 'word', 'notebook', 'flatstone', 'copybook'])

/** 进随机名单的花。只能往后加，同上。画法在 app/src/shared-ui/cove/field/species/。 */
export const FIELD_SPECIES = Object.freeze(['lupine', 'platycodon', 'dahlia', 'jasmine', 'hibiscus', 'protea', 'sunflower', 'tulip',
  'dandelion', 'ixora', 'balsam', 'cantuta', 'daffodil', 'strelitzia', 'hydrangea', 'peony', 'daylily', 'cosmos', 'adey', 'orchid',
  'siam', 'amaranth', 'azalea', 'kpaw'])

/**
 * 碰巧才有的两株（server/my-space/luckyFinds.mjs），不进随机名单，也不添肥、不撒种。
 * lead：发现它的那天，它已经长了多少天。昙花是他不在的那三周里长好的；四叶草一直混在三叶草里，今天才看见。
 */
export const FOUND_PLANTS = Object.freeze({
  moonflower: Object.freeze({ species: 'epiphyllum', lead: 21 }),
  clover: Object.freeze({ species: 'clover', lead: 9 }),
})
/** 鲁冰花自己撒下的种子，三颗里大约一颗开白花。 */
const WHITE_ONE_IN = 3

export const FEED_BRANCH_DAYS = Object.freeze([3, 7, 15, 31])
export const FEED_SOW_DAYS = Object.freeze([15, 31])
/** 添满这么多天，土和枝都到头了，再往后不记。 */
const FEED_MAX = FEED_BRANCH_DAYS[FEED_BRANCH_DAYS.length - 1]
/** 坡上的十片地，每种花占一片。 */
export const FIELD_PLOTS = 10

/** 这个人的这类事，种的是哪种花。 */
export function fieldSpecies(coveSeed, kind) {
  const index = FIELD_KINDS.indexOf(kind)
  if (index < 0) return null
  return FIELD_SPECIES[seededOrder(hashSeed('field-species', coveSeed), FIELD_SPECIES.length)[index]]
}

/**
 * items：[{ id, kind, day, occurredAt }]，顺序不限。返回按种下先后排好的植株：
 * { key, kind, species, day（种下那天）, feeds（之后添肥的日子，已去重）, seed, form, plot, parent, white, found }。
 * white：开白花的鲁冰花。found：碰巧才有的那两株是哪天看见的，别的是 null。
 */
export function coveField(coveSeed, items) {
  const plots = seededOrder(hashSeed('field-plots', coveSeed), FIELD_PLOTS)
  const ordered = items.filter(item => FIELD_KINDS.includes(item.kind) || Object.hasOwn(FOUND_PLANTS, item.kind))
    .sort((a, b) => (a.occurredAt < b.occurredAt ? -1 : a.occurredAt > b.occurredAt ? 1 : a.id < b.id ? -1 : 1))
  const plants = []
  const byKind = new Map()
  const plant = (kind, day, key, parent = null) => {
    const random = seededRandom(hashSeed('field-plant', coveSeed, key))
    const entry = { key, kind, species: fieldSpecies(coveSeed, kind), day, feeds: [], seed: 1 + Math.floor(random() * 100_000),
      form: Math.floor(random() * 4), plot: plots[FIELD_KINDS.indexOf(kind) % FIELD_PLOTS], parent, white: false, found: null }
    if (parent && entry.species === 'lupine' && random() * WHITE_ONE_IN < 1) Object.assign(entry, { white: true, form: 0 })
    plants.push(entry)
    return entry
  }
  for (const item of ordered) {
    const own = byKind.get(item.kind)
    const lucky = FOUND_PLANTS[item.kind]
    if (lucky) {
      if (own) continue
      const random = seededRandom(hashSeed('field-plant', coveSeed, item.kind))
      const entry = { key: item.kind, kind: item.kind, species: lucky.species, day: addDays(item.day, -lucky.lead), feeds: [],
        seed: 1 + Math.floor(random() * 100_000), form: 0, plot: 0, parent: null, white: false, found: item.day }
      byKind.set(item.kind, entry)
      plants.push(entry)
      continue
    }
    if (!own) {
      byKind.set(item.kind, plant(item.kind, item.day, item.kind))
      continue
    }
    const last = own.feeds[own.feeds.length - 1] ?? own.day
    // 同一天只算一次；换时区让日子倒回去的也不算。
    if (own.feeds.length >= FEED_MAX || (daysBetween(last, item.day) ?? 0) <= 0) continue
    own.feeds.push(item.day)
    if (FEED_SOW_DAYS.includes(own.feeds.length)) plant(item.kind, item.day, `${item.kind}:${own.feeds.length}`, own.key)
  }
  return plants
}
