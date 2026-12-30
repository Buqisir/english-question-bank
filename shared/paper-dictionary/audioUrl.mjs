const UPSTREAM_HOSTS = new Set(['upload.wikimedia.org', 'commons.wikimedia.org'])
// 本站随代码发布、Owner 验收过的高考词表合成发音；只认这两个正式目录。
const OWN_AUDIO_PATH = /^\/vocabulary-assets\/gaokao-frequency-v1\/audio\/google-neural2-(?:us-c|gb-d)-v1\/[a-z0-9-]+\.mp3$/
// Wikimedia Commons 真人录音的本站转码副本；upload.wikimedia.org 在中国内地通常打不开，
// 所以网站只播放本站副本，浏览器不直连 Wikimedia。
const MIRROR_AUDIO_PATH = /^\/dictionary-audio\/wikimedia-v1\/[0-9a-f]{16}\.mp3$/

// 新录的单词和短语读音（BUB-785）：文件名是内容 SHA-256 的前 32 位，内容不会变。不用登录就能听，公开分享的页面也要用。
export const WORD_AUDIO_ID_LENGTH = 32
export const WORD_AUDIO_PATH = /^\/api\/word-audio\/([0-9a-f]{32})\.mp3$/
export const wordAudioUrl = id => (id ? `/api/word-audio/${id}.mp3` : null)

export function allowedAudioUrl(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048) return null
  if (WORD_AUDIO_PATH.test(value) || OWN_AUDIO_PATH.test(value) || MIRROR_AUDIO_PATH.test(value)) return value
  return null
}

// 只用于构建期从 Wiktionary 抽取、下载录音，不得用来判断网站可播放的地址。
export function allowedUpstreamAudioUrl(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048) return null
  let url
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.protocol !== 'https:') return null
  if (url.username || url.password) return null
  if (!UPSTREAM_HOSTS.has(url.hostname)) return null
  return url.toString()
}

// 词条页「听真题里怎么读」放的整卷听力录音：只认本站发布目录（latest 或 versions/vN），不认 . / .. 段。
const PAPER_LISTENING_AUDIO = /^\/paper-assets\/(?!\.\.?\/)[A-Za-z0-9._:-]+\/(?:latest|versions\/v\d+)\/listening\/playback\.mp3$/
export function allowedClipUrl(value) {
  return typeof value === 'string' && value.length <= 512 && PAPER_LISTENING_AUDIO.test(value) ? value : null
}

// 只要其中一句（BUB-669）：服务器按 clip=起,止（秒）只发这几秒的 MP3（server/paper-import/mp3Clip.mjs），放完就停。
export function sentenceClipUrl(value, start, end) {
  const url = allowedClipUrl(value)
  return url && start >= 0 && end > start ? `${url}?clip=${start.toFixed(3)},${end.toFixed(3)}` : null
}
