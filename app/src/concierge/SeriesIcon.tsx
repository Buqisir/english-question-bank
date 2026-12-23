import type { ComponentType } from 'react'
import type { EqbIconProps } from '../icons/EqbIcon'
import {
  SeriesBashu, SeriesChangjun, SeriesGuangzhou, SeriesHangzhou, SeriesHangzhou2, SeriesJiangnan10, SeriesJiaxing, SeriesJiuxiao,
  SeriesNanjing, SeriesNankai, SeriesQiangji, SeriesQingdao, SeriesShenzhen, SeriesShijiazhuang, SeriesSuxichangzhen,
  SeriesT8, SeriesWenzhou, SeriesWuhan, SeriesXiamen, SeriesYali, SeriesZ20, SeriesZhenhai,
} from '../icons'

/** 特色分类叶子的图标（BUB-570）。字形在 design/icon-system-2026-09-15/paper-series.mjs。没列的系列（康德）只放文字。 */
const ICONS: Record<string, ComponentType<EqbIconProps>> = {
  'city.wenzhou': SeriesWenzhou,
  'city.jiaxing': SeriesJiaxing,
  'city.hangzhou': SeriesHangzhou,
  'city.shenzhen': SeriesShenzhen,
  'city.guangzhou': SeriesGuangzhou,
  'city.wuhan': SeriesWuhan,
  'city.suxichangzhen': SeriesSuxichangzhen,
  'city.nanjing': SeriesNanjing,
  'city.qingdao': SeriesQingdao,
  'city.xiamen': SeriesXiamen,
  'city.shijiazhuang': SeriesShijiazhuang,
  'alliance.qiangji': SeriesQiangji,
  'alliance.z20': SeriesZ20,
  'alliance.jiuxiao': SeriesJiuxiao,
  'alliance.jiangnan10': SeriesJiangnan10,
  'alliance.t8': SeriesT8,
  'school.bashu': SeriesBashu,
  'school.nankai': SeriesNankai,
  'school.changjun': SeriesChangjun,
  'school.hangzhou2': SeriesHangzhou2,
  'school.yali': SeriesYali,
  'school.zhenhai': SeriesZhenhai,
}

export function SeriesIcon({ series }: { series: string }) {
  const Icon = ICONS[series]
  return Icon ? <Icon size={16} aria-hidden="true" /> : null
}
