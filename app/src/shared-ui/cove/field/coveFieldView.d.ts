import type { FieldPlant } from '../../../../../shared/keepsakes/coveField.mjs'
import type { CoveTimeOfDay, CoveWeather } from '../ecology.ts'

export type FieldPoolKind = 'stone' | 'starfish' | 'scallop' | 'clam'
/** 碰巧才有、又不长在坡上的：石头缝里的海石竹、海上的鲸。day 是最近一次。 */
export type FieldFind = { kind: 'thrift' | 'whale'; day: string }
export type FieldModel = {
  /** 今天（YYYY-MM-DD，服务端按用户时区给）。 */
  today: string
  plants: FieldPlant[]
  /** 潮池里的物件和它们来的日子。 */
  pool?: Array<{ kind: FieldPoolKind; day: string }>
  finds?: FieldFind[]
}
export type FieldFocus = { plant: FieldPlant; /** 正在看它的第几天。 */ day: number; /** 到今天是第几天。 */ age: number }
export type CoveFieldView = {
  setTimeOfDay(key: CoveTimeOfDay): void
  setWeather(weather: Pick<CoveWeather, 'state' | 'windLevel'>): void
  setStill(still: boolean): void
  /** 从 fromDay 那天长到今天放一遍；不给就停在今天。 */
  playFrom(fromDay: string | null): void
  /** 这几株是今天刚得的：种子从海上飘来落下。 */
  land(keys: readonly string[]): void
  /** 植株的 key，或 'thrift'、'whale'。 */
  open(key: string): boolean
  replay(): void
  close(): void
  destroy(): void
}
export declare function createCoveFieldView(options: {
  canvas: HTMLCanvasElement
  /** 决定画面大小的那一格。 */
  box: HTMLElement
  model: FieldModel
  /** window：个人空间页顶那一条，不能点。 */
  mode?: 'page' | 'window'
  timeOfDay?: CoveTimeOfDay
  weather?: Pick<CoveWeather, 'state' | 'windLevel'>
  onFocus?: (focus: FieldFocus | { find: FieldFind } | null) => void
}): CoveFieldView
/** 清单里的小图：海石竹、鲸。 */
export declare function drawFindFigure(canvas: HTMLCanvasElement, kind: FieldFind['kind'], size: number): void
/** 清单里的小图：把一株画进一张小画布，取景对准花头。 */
export declare function drawPlantFigure(canvas: HTMLCanvasElement, plant: FieldPlant, today: string, size: number): void
