// 手机上「找想练的题」（BUB-648）：按问法 + 长短 + 话题翻全库的听力材料。
// 只读内存里的标签快照，不打开卷子。纯函数，读得到哪些卷、做过哪些段由调用处给。
import { materialKey } from './rank.mjs'

export const MATERIAL_LENGTHS = Object.freeze(['short', 'long', 'talk'])

/** 每人固定的打散顺序（FNV-1a，补零成定长十六进制，按字符串比就行）。 */
function orderOf(salt, key) {
  let hash = 0x811c9dc5
  const text = `${salt}|${key}`
  for (let index = 0; index < text.length; index += 1) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193)
  // 末位多搅一次：同一套卷相邻两段只差一个字符，不搅会挨在一起。
  hash = Math.imul(hash ^ (hash >>> 15), 0x85ebca6b)
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35)
  return `${((hash ^ (hash >>> 16)) >>> 0).toString(16).padStart(8, '0')}~${key}`
}

/**
 * @param snapshot  labelStore.getSnapshot()
 * @param options.after  上一页给的 next：排序值带着段的键，那一段中途下架了也能接着翻
 * @param options.seen  true = 只看做过的；false = 只看没做过的（同一段录音在别的卷里做过也算做过）
 * @param options.readable  paperId → 这个账号读得到、而且标签和发布版一致
 * @returns {{ total, otherTotal, next, facets: { lengths, themes }, materials }}
 *   otherTotal：同样条件下另一边（做过的 / 没做过的）还有几段，页尾要不要给「看做过的」看它
 */
export function findMaterials(snapshot, { stemType, length = null, theme = null, after = null, limit = 20, seen = false,
  attempted = new Set(), readable = () => true, salt = '' }) {
  const recordingOf = material => {
    const key = materialKey(material.paperId, material.segmentId)
    return snapshot.recordingKeys?.get(key) ?? key
  }
  const heard = new Set()
  if (attempted.size) {
    for (const material of snapshot.materials) {
      if (attempted.has(materialKey(material.paperId, material.segmentId))) heard.add(recordingOf(material))
    }
  }
  const lengths = Object.fromEntries(MATERIAL_LENGTHS.map(id => [id, 0]))
  const themes = new Map()
  const found = new Map()
  const other = new Set()
  for (const material of snapshot.materials) {
    if (!material.questions.some(question => question.stemType === stemType) || !readable(material.paperId)) continue
    const recording = recordingOf(material)
    if (heard.has(recording) !== seen) {
      if ((!length || material.length === length) && (!theme || material.topic.themeGroup === theme)) other.add(recording)
      continue
    }
    // 同一段录音几套卷都收了，只留排在最前的那一份。
    const order = orderOf(salt, materialKey(material.paperId, material.segmentId))
    const kept = found.get(recording)
    if (!kept || order < kept.order) found.set(recording, { order, material })
  }
  const matching = []
  for (const entry of found.values()) {
    const sameLength = !length || entry.material.length === length
    const sameTheme = !theme || entry.material.topic.themeGroup === theme
    if (sameTheme) lengths[entry.material.length] += 1
    if (sameLength && entry.material.topic.themeGroup) themes.set(entry.material.topic.themeGroup, (themes.get(entry.material.topic.themeGroup) ?? 0) + 1)
    if (sameLength && sameTheme) matching.push(entry)
  }
  matching.sort((a, b) => (a.order < b.order ? -1 : 1))
  const rest = after ? matching.filter(entry => entry.order > after) : matching
  const page = rest.slice(0, limit)
  return {
    total: matching.length,
    otherTotal: other.size,
    next: rest.length > limit ? page.at(-1).order : null,
    facets: { lengths, themes: [...themes].map(([id, count]) => ({ id, count })).sort((a, b) => b.count - a.count || (a.id < b.id ? -1 : 1)) },
    materials: page.map(entry => entry.material),
  }
}
