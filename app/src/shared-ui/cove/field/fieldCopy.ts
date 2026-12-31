/** 花田的文字（BUB-574）：模板加变量，运行时不调模型。不写数量，不写「还差几次」（八条底线：记事不记分）。 */
import type { FieldPlant } from '../../../../../shared/keepsakes/coveField.mjs'
import type { FieldFind } from './coveFieldView.js'
import { SPECIES } from './species/index.js'

/** [第一次做了什么, 后来又做]，接在「你」后面。 */
const WHY: Partial<Record<FieldPlant['kind'], readonly [string, string]>> = {
  stone: ['第一次来到这里', ''],
  flower: ['第一次评价了题目', '后来你又评价过'],
  scallop: ['第一次指出了一处错', '后来你又帮着指出过错'],
  clam: ['第一次把以前做错的题做对', '后来你又啃下不少错题'],
  starfish: ['分享的题集第一次被别人用上', '后来又有人用了你的题集'],
  listen: ['第一次做听力题', '后来你又做了不少听力'],
  word: ['第一次收下一个生词', '后来你又收了不少生词'],
  notebook: ['第一次往题本里收题', '后来你常回来整理题本'],
  flatstone: ['第一次把题目做成了纸', '后来你又做过不少卷子'],
  copybook: ['第一次做了一本字帖', '后来你又做过字帖'],
}

/** 打了苞才认得出是什么花，以前只看得到叶子。 */
export const isRecognizable = (plant: FieldPlant, age: number) => age / SPECIES[plant.species].full >= 0.5

/** night：画里已经天黑了，昙花开着。 */
export function plantStage(plant: FieldPlant, age: number, night = false): string {
  if (plant.kind === 'clover') return '找到了'
  if (plant.kind === 'moonflower' && age >= SPECIES[plant.species].full) return night ? '今晚开着' : '等天黑才开'
  const t = age / SPECIES[plant.species].full
  if (t < 0.12) return '刚出土'
  if (t < 0.45) return '在长叶子'
  if (t < 0.62) return '打苞了'
  return t < 0.98 ? '正在开' : '开满了'
}

/** 碰巧开了白花的鲁冰花，名字也跟着变。 */
export const speciesName = (plant: FieldPlant) => {
  const { zh, en } = SPECIES[plant.species]
  return plant.white ? { zh: `白${zh}`, en: `white ${en}` } : { zh, en }
}

export const plantName = (plant: FieldPlant, age: number) => (isRecognizable(plant, age) ? speciesName(plant).zh : '还没认出来')

export function plantReason(plant: FieldPlant): string {
  if (plant.kind === 'moonflower') return '隔了好些天，你在一个晚上又回来了。坡上多了一株昙花。'
  if (plant.kind === 'clover') return `${plant.word ? `很久以前收的生词 ${plant.word}` : '很久以前收的一个生词'}，在另一份卷子里又碰见了。三叶草里，有一片长着四片叶。`
  if (plant.white) return '旁边那株自己撒下种子，这一株开出来是白的。'
  if (plant.parent) return '旁边那株自己撒下种子，又长出一株。'
  return `你${WHY[plant.kind]?.[0] ?? '来过'}，一颗种子落在坡上。`
}

export function plantSince(plant: FieldPlant): string {
  const more = WHY[plant.kind]?.[1]
  return !plant.parent && more && plant.feeds.length >= 3 ? `${more}，它就越长越密。` : ''
}

/** 石头缝里的海石竹、海上的鲸：点到时那张卡。 */
export const FINDS: Record<FieldFind['kind'], { zh: string; en: string; place?: string; sentence: string; gloss: string; reason: string }> = {
  thrift: {
    zh: '海石竹', en: 'sea thrift', place: '北半球的海边石崖',
    sentence: 'It grows in cracks where few other flowers can.', gloss: '别的花待不住的石头缝里，它能长。',
    reason: '很久以前做错的一道题，你做对了。石头缝里长出了海石竹。',
  },
  whale: {
    zh: '鲸', en: 'whale',
    sentence: 'Whales live in the sea, but they come up to breathe.', gloss: '鲸住在海里，可是要浮上来换气。',
    reason: '你读了一篇写海洋动物的文章，从里面收了词。海上来了一头鲸。',
  },
}

export const fieldCopy = {
  close: '回到坡上',
  place: '哪里的花',
  unknownHint: '等它打了苞，就知道是什么花',
  sprout: ['A seed has just come up.', '种子刚刚冒头。'],
  replay: '看它怎么长大的',
  dayText: (day: number) => `第 ${Math.max(1, Math.round(day))} 天`,
  still: '静止',
  moving: '继续',
} as const
