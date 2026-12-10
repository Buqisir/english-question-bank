/**
 * 小海湾里点生物出的中英文名和一句英文（预制文案，运行时不调模型）。上线前要 Owner 或人工过一遍。
 * 花的四种在 shared/keepsakes/cove.mjs 的 FLOWER_SPECIES（K1 的清单也要用）。
 */
import type { CoveVisitor, CoveWeatherState } from './ecology.ts'

export type CoveLifeKey = CoveVisitor | 'anemone' | 'urchin' | 'kelp'
export type CoveLifeCopy = { zh: string; en: string; sentence: string }

export const COVE_LIFE: Record<CoveLifeKey, CoveLifeCopy> = {
  fish: { zh: '小鱼群', en: 'a school of fish', sentence: 'Small fish swim in a school to stay safe.' },
  gull: { zh: '海鸥', en: 'gull', sentence: 'Gulls can drink salt water.' },
  crab: { zh: '寄居蟹', en: 'hermit crab', sentence: 'A hermit crab moves into a bigger shell as it grows.' },
  anemone: { zh: '海葵', en: 'sea anemone', sentence: 'A sea anemone looks like a flower, but it is an animal.' },
  urchin: { zh: '海胆', en: 'sea urchin', sentence: 'Sea otters eat sea urchins and help kelp forests grow.' },
  kelp: { zh: '巨藻', en: 'giant kelp', sentence: 'Giant kelp can grow half a metre in a day.' },
  glow: { zh: '夜光藻', en: 'sea sparkle', sentence: 'On some nights the waves glow blue.' },
}

export const COVE_WEATHER_COPY: Record<CoveWeatherState, { zh: string; en: string }> = {
  clear: { zh: '晴', en: 'It is sunny.' },
  cloudy: { zh: '多云', en: 'It is cloudy.' },
  fog: { zh: '有雾', en: 'It is foggy.' },
  rain: { zh: '在下雨', en: 'It is raining.' },
  wind: { zh: '风有点大', en: 'It is windy.' },
  snow: { zh: '在下雪', en: 'It is snowing.' },
}

/** 「今天海湾里有」那句的文字版（画面 aria-hidden，清单区要有这句给读屏）。 */
export function coveTodayText(weather: CoveWeatherState, visitors: readonly CoveVisitor[]) {
  const who = visitors.map((v) => COVE_LIFE[v].zh)
  return `海湾今天${COVE_WEATHER_COPY[weather].zh}。${who.length ? `海湾里有：${who.join('、')}。` : '海湾很安静。'}`
}
