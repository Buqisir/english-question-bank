// 词条、短语、背词卡用的单词录音（BUB-785）。挂接表 word-audio.json 随代码发布，音频在 data/word-audio/<哈希>.mp3，
// 不在发布包里。表由 scripts/word-audio/build-word-audio.mjs 生成，生成时已核过录音的音标和词典一致，这里只查表。
import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { WORD_AUDIO_PATH, wordAudioUrl } from '../../shared/paper-dictionary/audioUrl.mjs'
import { sendListeningAudioFile } from '../paper-import/paperAssetStatic.mjs'

let table = null
/** 键（读音编号、短语的词条编号、<义项编号>@form）→ { uk, us } 地址；一侧都没有返回 null。 */
export function wordAudioOf(key) {
  table ??= new Map(Object.entries(JSON.parse(readFileSync(new URL('./word-audio.json', import.meta.url), 'utf8'))))
  const ids = table.get(key)
  return ids ? { uk: wordAudioUrl(ids[0]), us: wordAudioUrl(ids[1]) } : null
}

// 没有录音也给 { uk, us } 两个 null，和词条文件里一样：部署前打开、没刷新的页面直接读 audio.uk，给 null 会崩。
const NONE = Object.freeze({ uk: null, us: null })
/** 新录音按口音盖过词条里原来写的。 */
const merged = (audio, own) => {
  const uk = audio?.uk ?? own?.uk ?? null
  const us = audio?.us ?? own?.us ?? null
  return uk || us ? { uk, us } : NONE
}

/** 给一个词条的每条读音挂上录音。词条自己的 audio：短语的录音，或只有一种读音的词那条读音的录音；有几种读音的是空的。 */
export function withWordAudio(entry) {
  const pronunciations = (entry.pronunciations ?? []).map(item => ({ ...item, audio: merged(wordAudioOf(item.pronunciationId), item.audio) }))
  const audio = pronunciations.length ? (pronunciations.length === 1 ? pronunciations[0].audio : NONE)
    : merged(entry.kind === 'phrase' ? wordAudioOf(entry.entryId) : null, entry.audio)
  return { ...entry, pronunciations, audio }
}

/** GET、HEAD /api/word-audio/<哈希>.mp3。不用登录：公开分享的页面也要放。文件内容不会变，浏览器可以一直留着。
 * 不支持截取（?clip=）：整条就一秒左右，不登录就不给解码的活。 */
export function handleWordAudio(request, response, pathname, dir) {
  if (!pathname.startsWith('/api/word-audio/')) return false
  const id = WORD_AUDIO_PATH.exec(pathname)?.[1]
  const file = id && ['GET', 'HEAD'].includes(request.method) ? path.join(dir, `${id}.mp3`) : null
  const stat = file && !/[?&]clip=/u.test(request.url) ? statSync(file, { throwIfNoEntry: false }) : null
  if (!stat?.isFile() || !stat.size) {
    response.writeHead(404, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    response.end(JSON.stringify({ error: 'word_audio_not_found' }))
    return true
  }
  sendListeningAudioFile(request, response, file, { cacheControl: 'public, max-age=31536000, immutable' })
  return true
}
