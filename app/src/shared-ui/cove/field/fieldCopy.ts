/** 花田的文字（BUB-574）：模板加变量，运行时不调模型。不写数量，不写「还差几次」（八条底线：记事不记分）。 */
import type { FieldPlant } from '../../../../../shared/keepsakes/coveField.mjs'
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

export function plantStage(plant: FieldPlant, age: number): string {
  const t = age / SPECIES[plant.species].full
  if (t < 0.12) return '刚出土'
  if (t < 0.45) return '在长叶子'
  if (t < 0.62) return '打苞了'
  return t < 0.98 ? '正在开' : '开满了'
}

export const plantName = (plant: FieldPlant, age: number) => (isRecognizable(plant, age) ? SPECIES[plant.species].zh : '还没认出来')

export function plantReason(plant: FieldPlant): string {
  if (plant.parent) return '旁边那株自己撒下种子，又长出一株。'
  return `你${WHY[plant.kind]?.[0] ?? '来过'}，一颗种子落在坡上。`
}

export function plantSince(plant: FieldPlant): string {
  const more = WHY[plant.kind]?.[1]
  return !plant.parent && more && plant.feeds.length >= 3 ? `${more}，它就越长越密。` : ''
}

export const fieldCopy = {
  close: '回到坡上',
  place: '哪里的花',
  unknownHint: '等它打了苞，就知道是什么花',
  sprout: ['A seed has just come up.', '种子刚刚冒头。'],
  replay: '再看它长一遍',
  scrub: '拖回以前看看',
  dayText: (day: number) => `第 ${Math.max(1, Math.round(day))} 天`,
  still: '静止',
  moving: '继续',
} as const
