/**
 * 小海湾的生态和天色（K2，2026-12-10）。全是纯函数，只看日历和钟点，和学生来不来、做了多少都无关
 * （八条底线：不预告、不可刷、不催）。
 *
 * - 早晚四段：按本地钟点，夏半年（4–9 月）晚一小时天黑。
 * - 日历天气：六种状态，按日子和月份定（冬天多雾多雨、偶尔下雪，夏天多晴）。K6 接真实天气时
 *   由调用方传 weather 覆盖，组件入参形状不变：{ state, windLevel, isDay }。雷暴、台风归「雨」，不画闪电。
 * - 来访：海鸥、寄居蟹、鱼群、夜光藻按日历来去；常住的（巨藻、草、海葵、海胆）一直在。不可收集、没有图鉴。
 */
import { calendarDayNumber, hashSeed, seededRandom } from '../../../../shared/keepsakes/cove.mjs'

export type CoveTimeOfDay = 'dawn' | 'day' | 'dusk' | 'night'
export type CoveWeatherState = 'clear' | 'cloudy' | 'fog' | 'rain' | 'wind' | 'snow'
export type CoveWeather = { state: CoveWeatherState; windLevel: 0 | 1 | 2; isDay: boolean }
export type CoveVisitor = 'gull' | 'crab' | 'fish' | 'glow'

export function coveTimeOfDay(now: Date): CoveTimeOfDay {
  const month = now.getMonth() + 1
  const shift = month >= 4 && month <= 9 ? 1 : 0
  const h = now.getHours() + now.getMinutes() / 60
  if (h >= 5 + shift * 0.5 && h < 7 + shift * 0.5) return 'dawn'
  if (h >= 7 + shift * 0.5 && h < 17 + shift) return 'day'
  if (h >= 17 + shift && h < 19 + shift) return 'dusk'
  return 'night'
}

// 每月六种天气的权重：晴、多云、雾、雨、风、雪。
const SEASON: Record<'winter' | 'spring' | 'summer' | 'autumn', readonly number[]> = {
  winter: [38, 20, 15, 17, 5, 5],
  spring: [45, 20, 15, 15, 5, 0],
  summer: [55, 15, 15, 10, 5, 0],
  autumn: [45, 20, 10, 10, 15, 0],
}
const STATES: readonly CoveWeatherState[] = ['clear', 'cloudy', 'fog', 'rain', 'wind', 'snow']

function season(month: number) {
  if (month === 12 || month <= 2) return SEASON.winter
  if (month <= 5) return SEASON.spring
  if (month <= 8) return SEASON.summer
  return SEASON.autumn
}

/** 按日历的天气：同一天所有人看到的一样（不按用户分），每天变一次。 */
export function calendarWeather(day: string, timeOfDay: CoveTimeOfDay): CoveWeather {
  const month = Number(day.slice(5, 7)) || 1
  const weights = season(month)
  const total = weights.reduce((a, b) => a + b, 0)
  const rand = seededRandom(hashSeed('cove-weather', day))
  let pick = rand() * total
  let state: CoveWeatherState = 'clear'
  for (let i = 0; i < STATES.length; i += 1) {
    pick -= weights[i]
    if (pick < 0) { state = STATES[i]; break }
  }
  const windLevel = state === 'wind' ? 2 : state === 'rain' ? 1 : 0
  return { state, windLevel, isDay: timeOfDay !== 'night' }
}

/** 今天谁来了。只看日子、早晚和天气。 */
export function coveVisitors(day: string, timeOfDay: CoveTimeOfDay, weather: CoveWeather): CoveVisitor[] {
  const d = calendarDayNumber(day)
  const out: CoveVisitor[] = []
  const calm = weather.state === 'clear' || weather.state === 'cloudy' || weather.state === 'wind'
  if (d % 2 === 0 && timeOfDay !== 'night' && calm) out.push('gull')
  if (d % 3 !== 0) out.push('crab')
  if (d % 4 !== 1) out.push('fish')
  if (timeOfDay === 'night' && d % 3 !== 0) out.push('glow')
  return out
}
