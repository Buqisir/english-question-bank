// 过生词两本词表的词 → 新录音（BUB-785，Owner 2026-12-29：旧的全部换掉）。表由 scripts/word-audio/build-word-audio.mjs 生成。
// 和换图一样在读的时候换：库和已冻结的快照都不改，退回旧代码就是旧录音。
import { readFileSync } from 'node:fs'
import { wordAudioUrl } from '../../shared/paper-dictionary/audioUrl.mjs'

const VERSION = 'word-audio-v1'
const VOICES = { american: 'Jessica', british: 'George' }

let table = null
/** 词表编号 → { british, american } 地址，没有新录音的一侧是 null；都没有返回 null。 */
export function programAudioOf(entryId) {
  table ??= new Map(Object.entries(JSON.parse(readFileSync(new URL('./program-audio.json', import.meta.url), 'utf8'))))
  const ids = table.get(String(entryId ?? ''))
  return ids ? { british: wordAudioUrl(ids[0]), american: wordAudioUrl(ids[1]) } : null
}

/** 换掉词条的录音地址，key 不动。一侧没有新录音，那一侧还放旧的。 */
export function applyVocabularyAudio(entry) {
  const urls = entry?.audio ? programAudioOf(entry.id) : null
  if (!urls) return entry
  const renewed = (accent, old) => (urls[accent] ? { key: old.key, version: VERSION, path: urls[accent], voice: VOICES[accent] } : old)
  const american = renewed('american', entry.audioVariants?.american ?? entry.audio)
  // 万唯词表没有存英音地址（页面自己按编号拼），只有英音也换了新的才一起写上。
  const oldBritish = entry.audioVariants?.british
  const british = urls.british || oldBritish ? renewed('british', oldBritish ?? entry.audio) : null
  return { ...entry, audio: american, ...(british ? { audioVariants: { american, british } } : {}) }
}
