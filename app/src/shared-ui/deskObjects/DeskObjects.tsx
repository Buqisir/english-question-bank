/**
 * 桌上的物件（共享组件，BUB-571；Owner 2026-12-21 23:50 PT 定方向「桌面 + 微微」，12-22 00:02 PT 同意在真代码里建）。
 * 调研和取舍：https://claude.ai/artifact/M3isQ1HiprNC7GtbJU59Xv 。
 *
 * 一件东西长得像它自己：卷子是印着字的纸，题本是有书脊的本子，生词是穿了环的卡，PDF 是装订的册子，字帖是四线格。
 * 拟的是形，不是料：
 * - 表面平涂，没有纸纹、木纹、玻璃、皮（BRAND.md 第 86 条）；只有书脊那一条浅渐变说明这里有个折。
 * - 光只从上面来，影子两档（放着、拿起来），一律石板墨；边是真的 1px border，高对比模式下影子没了边还在。
 * - 露出的纸边是数量（deskLayers），不是装饰；不歪、不遮挡。
 * - 封面上的字写在白底上，≥ 12px，标题最多两行；全名由外面的文字给。
 * - 全部 aria-hidden：读屏念旁边的文字，不念画面。
 * - 抬起只动位置：外层元素加 data-desk-lift，悬停或聚焦时里面的物件抬 6px（卷子 4px），深一档的影子淡入。
 *
 * 只用在个人空间首页（一页 ≤ 8 件）。做题页、列表页不用。
 */

import type { CSSProperties, ReactNode } from 'react'
import './deskObjects.css'
import { HOLE, ringGeometry } from './ringGeometry.ts'

export type DeskText = { groupType?: string; paragraphs: string[]; stems: Array<{ no: string; stem: string }> }

type Common = {
  /** 露几层边，用 deskLayers(份数) 算。 */
  layers?: number
  /** 还没有：只留一个浅印子占着位置。 */
  empty?: boolean
}

function Frame({ kind, layers = 0, empty, children, behind, over }: Common & { kind: string; children?: ReactNode; behind?: ReactNode; over?: ReactNode }) {
  return (
    <span className="eqb-desk-object" data-object={kind} data-empty={empty ? '' : undefined} aria-hidden="true">
      {!empty && behind}
      {!empty && Array.from({ length: layers }, (_, index) => (
        <span key={index} className="eqb-desk-under" style={{ '--n': layers - index } as CSSProperties} />
      ))}
      {!empty && over}
      <span className="eqb-desk-face">{!empty && children}</span>
      {!empty && <span className="eqb-desk-lift-shadow" />}
    </span>
  )
}

function PaperText({ text }: { text: DeskText | null | undefined }) {
  if (!text) return null
  return (
    <>
      {text.paragraphs.map((paragraph, index) => <span className="eqb-desk-p" lang="en" key={index}>{paragraph}</span>)}
      {text.stems.map((stem, index) => <span className="eqb-desk-stem" lang="en" key={`s${index}`}>{stem.no ? `${stem.no}. ` : ''}{stem.stem}</span>)}
    </>
  )
}

/** 摊在桌上的一张卷子：印着这份卷自己的开头。 */
export function DeskSheet({ title, label, text, ...common }: Common & { title: string; label?: string; text?: DeskText | null }) {
  return (
    <Frame kind="sheet" {...common}>
      <span className="eqb-desk-title">{title}</span>
      {label && <span className="eqb-desk-section">{label}</span>}
      <PaperText text={text} />
    </Frame>
  )
}

/** 一叠卷子：最上面一份看得见卷名。 */
export function DeskPaperStack({ title, text, ...common }: Common & { title: string; text?: DeskText | null }) {
  return (
    <Frame kind="papers" {...common}>
      <span className="eqb-desk-title eqb-desk-two">{title}</span>
      <PaperText text={text} />
    </Frame>
  )
}

const WAVE = [5, 10, 16, 9, 20, 13, 7, 15, 21, 11, 6, 12, 8, 4]

/** 听力题本：雾绿封面、白标签、一道声波。 */
export function DeskNotebook({ title, note, ...common }: Common & { title: string; note?: string }) {
  return (
    <Frame kind="notebook" {...common}>
      <span className="eqb-desk-label"><span className="eqb-desk-two">{title}</span>{note && <small>{note}</small>}</span>
      <svg className="eqb-desk-wave" viewBox="0 0 73 22">
        {WAVE.map((height, index) => <rect key={index} x={index * 5.3} y={11 - height / 2} width="2.6" height={height} rx="1.3" />)}
      </svg>
    </Frame>
  )
}

/** 字帖：晨黄书名带，下面是四线三格。 */
export function DeskCopybook({ title, ...common }: Common & { title: string }) {
  return (
    <Frame kind="copybook" {...common}>
      <span className="eqb-desk-band"><span className="eqb-desk-two">{title}</span></span>
      <svg className="eqb-desk-lines" viewBox="0 0 90 72" preserveAspectRatio="none">
        {[0, 38].map(y => (
          <g key={y}>
            <path d={`M0 ${y + 1}H90M0 ${y + 25}H90`} />
            <path d={`M0 ${y + 9}H90M0 ${y + 17}H90`} data-mid="" />
          </g>
        ))}
      </svg>
    </Frame>
  )
}

/** 穿了环的单词卡：最上面是最近收的那个词。孔是真打穿的（每张卡的底色在那儿是透明的），环分前后两半，中间夹着卡片。 */
export function DeskWordCards({ word, ipa, small, layers = 0, empty }: Common & { word: string; ipa?: string | null; small?: boolean }) {
  const ring = ringGeometry(layers)
  return (
    <Frame kind={small ? 'cards-small' : 'cards'} layers={layers} empty={empty}
      behind={<svg className="eqb-desk-ring" viewBox="-16 -16 48 48"><path d={ring.back} data-part="wire" /></svg>}
      over={(
        <svg className="eqb-desk-ring" viewBox="-16 -16 48 48" data-front="">
          <circle cx={HOLE.x} cy={HOLE.y} r={HOLE.r} data-part="hole" />
          <path d={ring.front} data-part="wire" />
          <path d={ring.light} data-part="light" />
        </svg>
      )}>
      <span className="eqb-desk-word" data-long={word.length > (small ? 7 : 9) ? '' : undefined} lang="en">{word}</span>
      {ipa && !small && <span className="eqb-desk-ipa" lang="en-fonipa">{/^[/[]/.test(ipa) ? ipa : `/${ipa}/`}</span>}
    </Frame>
  )
}

/** 装订好的 PDF 册：两颗钉、一条页数带。 */
export function DeskPdfBooklet({ title, band, ...common }: Common & { title: string; band?: string }) {
  return (
    <Frame kind="booklet" {...common}>
      <span className="eqb-desk-staple" /><span className="eqb-desk-staple" />
      <span className="eqb-desk-title eqb-desk-two">{title}</span>
      {band && <span className="eqb-desk-band">{band}</span>}
    </Frame>
  )
}

/** 桌上的耳机（听力那一件）。 */
export function DeskHeadphones() {
  return (
    <svg className="eqb-desk-headphones" viewBox="0 0 78 70" aria-hidden="true">
      <ellipse cx="39" cy="65.5" rx="31" ry="3" data-part="shadow" />
      <path d="M13 42V34a26 26 0 0 1 52 0v8" data-part="band" />
      <path d="M12.1 32a27 27 0 0 1 15.5 -22.5" data-part="light" />
      <rect x="15" y="40" width="10" height="22" rx="4.5" data-part="pad" /><rect x="53" y="40" width="10" height="22" rx="4.5" data-part="pad" />
      <rect x="5" y="37.5" width="14" height="27" rx="6.5" data-part="cup" /><rect x="59" y="37.5" width="14" height="27" rx="6.5" data-part="cup" />
      <path d="M9 44.5v11M63 44.5v11" data-part="light" />
    </svg>
  )
}
