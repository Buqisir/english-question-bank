// 同一个拼写、几种读音的词（record、resume、read），按意思挑读音。词卡、本卷词汇、生词本、背词都用这一处（BUB-781）。

const isVerb = sense => /^(?:v\b|aux|linking v)/u.test(sense?.pos ?? '')
const ipaKey = ({ ipa }) => `${ipa?.uk ?? ''}|${ipa?.us ?? ''}`

/**
 * senseIds：这里用到的义项，排前面的读音先给；一个都没有，就给这个词按意思分的全部读音（弱读这类没有义项的不给）。
 * surfaces：卷面上的词形。read 的过去式也写成 read，义项分不出时态，所以动词义遇到这个词形时两个读音都给。
 * 返回 1 个时不用写标注，多个时要连 label 一起写。
 */
export function pronunciationsFor(entry, senseIds = [], surfaces = []) {
  const all = entry?.pronunciations ?? []
  if (all.length < 2) return all.length ? all : entry?.ipa?.uk || entry?.ipa?.us ? [{ ipa: entry.ipa, ...(entry.audio ? { audio: entry.audio } : {}) }] : []
  const used = entry.senses ?? []
  const wanted = senseIds.flatMap(id => used.find(sense => sense.senseId === id) ?? [])
  const senses = wanted.length ? wanted : used
  const byId = new Map(all.map(item => [item.pronunciationId, item]))
  const picked = senses.flatMap(sense => byId.get(sense.pronunciationId) ?? [])
  const written = new Set(surfaces.map(surface => String(surface).toLowerCase()))
  if (senses.some(isVerb)) picked.push(...all.filter(item => item.surfaces?.some(surface => written.has(surface))))
  if (!picked.length) picked.push(all[0])
  return [...new Map(picked.map(item => [ipaKey(item), item]).reverse()).values()].reverse()
}
