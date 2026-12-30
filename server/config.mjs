// 接口服务用到的路径和开关：都从环境变量或仓库位置算出来，加载时定下。
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { listeningTopicEngine as listeningTopicEngineSetting } from './listening-rec/routes.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const rootDir = path.resolve(__dirname, '..')
export const DEPLOYED_RELEASE = /\/releases\/([0-9a-f]{40})(?:\/|$)/u.exec(rootDir)?.[1] || null
export const exportDir = path.join(rootDir, 'exports')
export const paperAssetsDir = process.env.QUESTION_BANK_PAPER_ASSET_ROOT || path.join(rootDir, 'app/public/paper-assets')
export const userSpaceFilesDir = process.env.QUESTION_BANK_USER_SPACE_ROOT || path.join(rootDir, 'data/user-space/files')
export const importReviewFilesRoot = process.env.QUESTION_BANK_IMPORT_OPS_ROOT || path.join(rootDir, 'data/import-ops/files')
export const promptsDir = path.join(__dirname, 'prompts')
// Similar passages v3: uploaded vectors and the feedback log live under data/,
// which every release links to the host's shared data (deploy controller
// sealRelease: release/data → /opt/eqb/shared/data). Not derived from the
// import-ops root: on the host that root is configured elsewhere and its
// grandparent is not writable (2026-12-07: EACCES mkdir /srv/similar-vectors).
export const similarVectorsDir = process.env.QUESTION_BANK_SIMILAR_VECTORS_ROOT
  || path.join(rootDir, 'data/similar-vectors')
// 导题时写的「可能的搜法」（BUB-382）：默认放在相似向量目录的子目录里，
// scripts/backup-to-r2.sh 已整目录备份 similar-vectors（D5），不用另改备份脚本。
// QUESTION_BANK_SEARCH_PHRASES_ROOT 可改位置；改到相似向量目录之外时，备份脚本不会带上它。
export const searchPhrasesDir = process.env.QUESTION_BANK_SEARCH_PHRASES_ROOT
  || path.join(similarVectorsDir, 'search-phrases')
export const similarFeedbackLogDir = process.env.QUESTION_BANK_SIMILAR_FEEDBACK_ROOT
  || path.join(rootDir, 'data/logs/similar-feedback')
// 找题页每次搜索的记录（BUB-631）。含老师输入的原文，只留 180 天：不进 scripts/backup-to-r2.sh，免得备份里留得更久。
export const searchQueryLogDir = process.env.QUESTION_BANK_SEARCH_QUERY_LOG_ROOT
  || path.join(rootDir, 'data/logs/search-queries')
// 改进日志（BUB-639）：查词结果、草稿卷删篇、页面报错和卡顿。同样只留 180 天、不进备份。
export const improvementLogDir = process.env.QUESTION_BANK_IMPROVEMENT_LOG_ROOT
  || path.join(rootDir, 'data/logs/improvement')
// BUB-384 daily vector health state (last check time, how long groups have been pending).
export const vectorHealthStateFile = process.env.QUESTION_BANK_VECTOR_HEALTH_STATE
  || path.join(rootDir, 'data/logs/vector-health-state.json')
// 听力「再练同类」的离线标签（按卷上传），放 release/data（线上链到 /opt/eqb/shared/data）。
export const listeningRecLabelsDir = process.env.QUESTION_BANK_LISTENING_REC_ROOT || path.join(rootDir, 'data/listening-rec')
// 听力连读标注（导题时离线算，送审后按卷上传）放在推荐标签目录的子目录里：
// scripts/backup-to-r2.sh 已整目录备份 listening-rec（D5），不用另改备份脚本。
export const connectedSpeechDir = path.join(listeningRecLabelsDir, 'connected-speech')
// 阅读小卡（BUB-647）：离线写好按卷上传，含考题词句，不进 git。同在 listening-rec 下，随整目录备份。
export const readingCardsDir = process.env.QUESTION_BANK_READING_CARDS_ROOT || path.join(listeningRecLabelsDir, 'reading-cards')
// 预制的长难句分析（BUB-723）：同上，离线写好按卷上传，含考题原句，不进 git。
export const longSentencesDir = process.env.QUESTION_BANK_LONG_SENTENCES_ROOT || path.join(listeningRecLabelsDir, 'long-sentences')
// 教材单元包（BUB-385）：预制好的只读文件，导题账号按单元上传；含真题原句和译文，不进 git（仓库公开）。
// 默认放在听力推荐标签目录的子目录里，scripts/backup-to-r2.sh 整目录 rclone copy listening-rec，已覆盖。
export const unitPackDir = process.env.QUESTION_BANK_UNIT_PACK_ROOT || path.join(listeningRecLabelsDir, 'unit-pack')
// 听力省流量 Opus 音轨（F2）：同在 listening-rec 下，随整目录备份。开关默认关，打开要 Owner 点头。
export const listeningRenditionsDir = path.join(listeningRecLabelsDir, 'renditions')
export const listeningOpusEnabled = process.env.QUESTION_BANK_LISTENING_OPUS === 'on'
// 听句填词听写单（BUB-483）：开关默认关；剪好的紧凑音频落盘缓存，可删可重建，不在 R2 备份范围里。
export const listeningDictationCacheDir = process.env.QUESTION_BANK_LISTENING_DICTATION_CACHE
  || path.join(rootDir, 'data/cache/listening-dictation')
// 语法单空题库：题目从发布文件切进内存索引，这里只放预制质检结果 qc-v1.json（原子写入）。放在听力推荐标签目录的子目录里，
// scripts/backup-to-r2.sh 已整目录备份 listening-rec（D5），和连读标注同一种放法，不用另改备份脚本。
export const grammarSingleBlankDir = process.env.QUESTION_BANK_GRAMMAR_SINGLE_BLANK_ROOT || path.join(listeningRecLabelsDir, 'grammar-single-blank')
// 单词和短语录音（BUB-785）：<哈希>.mp3，只加不改不删，scripts/backup-to-r2.sh 按不变的文件备份（files/word-audio）。
export const wordAudioDir = process.env.QUESTION_BANK_WORD_AUDIO_ROOT || path.join(rootDir, 'data/word-audio')
export const similarPassagesEngine = process.env.QUESTION_BANK_SIMILAR_PASSAGES_ENGINE || 'shadow'
// BUB-475: listening 「再练同类」 topic term — rules | shadow (default) | vector.
export const listeningTopicEngine = listeningTopicEngineSetting(process.env.QUESTION_BANK_LISTENING_TOPIC_ENGINE)
export const vocabularyAppOrigin = process.env.QUESTION_BANK_PUBLIC_ORIGIN || 'https://eqbank.cc'
