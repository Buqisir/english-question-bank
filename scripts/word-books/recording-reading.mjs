// 每个词的录音只念了一种读音。词有几种读音时，看录音念的是不是这个意思的（import 名词和动词）。
import { readFileSync } from 'node:fs'
import { houseIpa } from '../../shared/paper-dictionary/ipaNotation.mjs'

const heardIds = JSON.parse(readFileSync(new URL('./recorded-readings.json', import.meta.url), 'utf8')).words

const VOWELS = /[iɪeæaɑɒɔoʊuʌɜə]+ː?/gu
// 重音符号放在哪个辅音前面（/trænsˈpɔːt/、/trænˈspɔːt/）不算不同，只看重读的是第几个元音。
function sounds(ipa) {
  const at = ipa.indexOf('ˈ')
  const before = at < 0 ? 0 : (ipa.slice(0, at).match(VOWELS) ?? []).length
  return { text: ipa.replace(/[ˈˌ/ ]/gu, ''), stress: before }
}

function distance(a, b) {
  let row = [...Array(b.length + 1).keys()]
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i]
    for (let j = 1; j <= b.length; j += 1) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    row = next
  }
  return row[b.length]
}

/** recorded：录音稿上的音标；reading：这个意思的读音。只有一种读音的词一律算是。录音实际念的登记过的，按登记的，不看稿子。 */
export function recordingReads(entry, reading, recorded, side) {
  const all = (entry.pronunciations ?? []).filter((item) => item.ipa?.[side])
  if (all.length < 2) return true
  const heardId = heardIds[entry.headword]?.[side]
  if (heardId) {
    const heard = all.find((item) => item.pronunciationId === heardId)
    if (!heard) throw new Error(`recorded-readings.json：${entry.headword} 没有 ${heardId} 这个读音`)
    return heard.ipa[side] === reading.ipa?.[side]
  }
  if (!recorded) return true
  const said = sounds(houseIpa(recorded, side, entry.headword))
  const off = ({ ipa }) => { const other = sounds(ipa[side]); return distance(said.text, other.text) + (said.stress === other.stress ? 0 : 2) }
  return off(reading) === Math.min(...all.map(off))
}
