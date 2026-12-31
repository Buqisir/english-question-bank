// 听力连读/弱读等音变的自动标注（Spec「听力题本 · 听后训练与相似推荐 Spec v2」连读音频标注，Owner 2026-12-08）。
// 导题时离线跑三个音素识别模型（scripts/connected-speech/），只把 A 档（稳定且有旁证）写进文件；
// 服务器只读这份预计算文件，不常驻模型。浏览器和服务器共用本文件的常量。

export const CONNECTED_SPEECH_SCHEMA = 'listening-connected-speech-v1'
export const CONNECTED_SPEECH_FILE = 'listening-connected-speech-v1.json'

// 类型 → 页面上的中文名。顺序即显示顺序。
export const CONNECTED_SPEECH_TYPES = Object.freeze({
  link: '连读',
  weak: '弱读',
  flap: '闪音',
  glottal: '喉塞',
  elision: '吞音',
  h_drop: '弱化 h',
  assim: '同化',
})

// 读取接口每条标注的形状（GET /api/listening-connected-speech）：
//   { type, from, to, heard, at? }
//   from/to：在该句 en 里的 UTF-16 下标（连读、同化跨两个词，to 是后一个词的结尾）
//   heard：主模型听到的实际读音（IPA，如 ðæɾaɪm）
//   at：[开始秒, 结束秒]，录音 playback.mp3 里的时间（第一遍），可用来只播这一处
