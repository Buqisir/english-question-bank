/**
 * 小海湾的色板（K2，2026-12-10）。
 *
 * Owner 2026-12-10 12:44 PT 在「画小海湾画面和生态」线程点卡「都同意」：小海湾算插画场景，
 * BRAND.md §1.5 的雾色和下面这组新色值只在海湾画面（CoveScene / KeepsakeFigure）里用，不进界面、不写字。
 * 来源是规划线程第五版原型（/mnt/project-files/human-care/prototype/template5.html）。
 * 品牌色（雾薄荷、深薄荷、浅雾薄荷、雾白、石板墨、石面）照 §1.5 的值；其余是海湾自己的。
 * 要加颜色先加在这里，别在组件里现写色值。
 */
export const COVE = {
  // 品牌色（BRAND.md §1.5）
  mint: '#72BFA4',
  deepMint: '#2C6E56',
  paleMint: '#DDF1E8',
  mistWhite: '#F2FAF6',
  slateInk: '#29424D',
  ink: '#1B2B33',
  stoneTop: '#8FA3AC',
  // 雾色（BRAND.md §1.5，第 67 条）
  canvas: '#F4F8FA',
  dawnYellow: '#FCF0D2',
  cyan: '#A9DFF0',
  mintMist: '#C4ECDD',
  periwinkle: '#C9D8F5',
  lavender: '#C3C9F4',
  // 海湾新色 · 水、沙、远处的巨藻
  seaTop: '#BFE6E4',
  seaMid: '#C6EBDD',
  sandLight: '#F7FCF9',
  sand: '#EEF7F2',
  kelpFar: '#A8D8C8',
  kelpFarther: '#B9E0D2',
  // 海湾新色 · 岸石和远岬的灰蓝（由浅到深）
  cloudShade: '#C9D6DC',
  headlandFar: '#C5D4DB',
  rockTop: '#C3D0D6',
  pebbleTop: '#B4C3CA',
  headlandNear: '#B3C5CD',
  rockLight: '#A9BAC2',
  rockMoss: '#93A6AF',
  rockShade: '#7F939D',
  rockDeepLight: '#7B8F99',
  rockDeep: '#62767F',
  gull: '#4E6772',
  // 海湾新色 · 花（比雾色深一档才看得出层次）
  petalWhite: '#FFFFFF',
  petalWhiteShade: '#E4EEF2',
  pollen: '#F3D58A',
  primrose: '#F8E2A8',
  primroseShade: '#EFCF86',
  lupine: '#B7CBF3',
  lupineShade: '#9DB5EA',
  lavenderShade: '#A9B0EC',
  sky: '#BFE6F2',
  skyShade: '#9FD3E6',
  mintPetalShade: '#CDE9DD',
} as const

/** 花瓣三色：正面、背面一层、花心。 */
export const PETALS: readonly (readonly [string, string, string])[] = [
  [COVE.petalWhite, COVE.petalWhiteShade, COVE.pollen],
  [COVE.primrose, COVE.primroseShade, COVE.petalWhite],
  [COVE.lupine, COVE.lupineShade, COVE.dawnYellow],
  [COVE.lavender, COVE.lavenderShade, COVE.dawnYellow],
  [COVE.sky, COVE.skyShade, COVE.petalWhite],
  [COVE.mistWhite, COVE.mintPetalShade, COVE.pollen],
]
