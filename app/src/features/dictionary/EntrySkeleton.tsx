/**
 * 词条还没来时的灰块（BUB-820，Owner 2027-01-02：查词别从「正在查词」几个字一下闪成内容，用横条占位）。
 *
 * 照真词条的几何画：词头、两个读音键、考频、释义（整页和侧栏再加例句）。能垫同款控件的都用 SkeletonOver，不另抄高度。
 * 一挂上就占好位置，过了 300ms 门槛才看得见（和 EntryOccurrences 的出处灰块同一个做法）：板和小卡不会先矮后高。
 * 整张词条页、点词小卡、手机抽屉、查词框、拆词卡共用。
 */
import { type ReactNode } from 'react'
import { Button } from '../../shared-ui/Button'
import { FrequencyBadge } from '../../shared-ui/FrequencyBadge'
import { PronunciationButton } from '../../shared-ui/PronunciationButton'
import { Skeleton, SkeletonOver } from '../../shared-ui/Skeleton'
import { Surface } from '../../shared-ui/Surface'
import './dictionaryEntry.css'

// 各行宽度错开，看着像一条条长短不一的释义和例句。
const SENSES = [
  { gloss: '34%', example: '92%', source: 150 },
  { gloss: '46%', example: '78%', source: 170 },
  { gloss: '28%', example: '86%', source: 140 },
]
const PHRASES = [110, 132, 88, 120]
const noop = () => {}
const line = (width: number | string) => <Skeleton inline width={width} height={12} />

/** 词头的位置：词还不知道写成什么（只有词条 id）时用。字号、行高照真词头。 */
export function EntryTitleSkeleton() {
  return <p className="otter-skeleton-word" aria-hidden="true"><Skeleton inline width={120} height={22} /></p>
}

/** 词头下面的部分。reserved：还没过门槛，只占位置。label 只给读屏，一挂上就念。 */
export function EntryBodySkeleton({ density, reserved, label = '正在查词典', actions }: {
  density: 'quick' | 'full'
  reserved: boolean
  label?: string
  /** 小卡底下一排键里这时就有的（加入生词本）：「完整词条」的位置先占着，词条来了它不挪。 */
  actions?: ReactNode
}) {
  return <div className="eqb-skeleton-region otter-skeleton" role="status" aria-busy="true" data-reserved={reserved ? '' : undefined}>
    <span className="visually-hidden">{label}</span>
    <div className="otter-pronunciations" aria-hidden="true">
      {['英', '美'].map(accent => <SkeletonOver key={accent} className="otter-skeleton-fit">
        <PronunciationButton label={accent} ipa="/prəˈtekt/" playback={{ label: accent, state: 'idle', play: noop }} />
      </SkeletonOver>)}
    </div>
    <SkeletonOver className="otter-skeleton-fit">
      <FrequencyBadge gaokao={10} mock={100} papers={10} realPapers={30} />
    </SkeletonOver>
    {density === 'quick' ? <>
      <p className="otter-gloss" aria-hidden="true">{line('62%')}</p>
      <div className="otter-actions">
        <SkeletonOver className="otter-skeleton-fit"><Button size="sm" tone="strong">完整词条</Button></SkeletonOver>
        {actions}
      </div>
    </> : <div className="otter-entry-body" aria-hidden="true">
      <div className="otter-entry-main"><div className="otter-senses">
        <p className="otter-skeleton-heading">{line(96)}</p>
        {SENSES.map(({ gloss, example, source }) => <div key={gloss} className="otter-skeleton-sense">
          <p className="otter-gloss">{line(gloss)}</p>
          <p>{line(example)}</p>
          <p>{line(source)}</p>
        </div>)}
      </div></div>
      <div className="otter-entry-rail"><div className="otter-senses">
        <p className="otter-skeleton-heading">{line(64)}</p>
        {PHRASES.map(width => <p key={width}>{line(width)}</p>)}
      </div></div>
    </div>}
  </div>
}

/** 查词框在等时画的整块板：和词条页同一块板、同一套位置，换成词条页自己的灰块时看不出换过。 */
export function EntryBoardSkeleton({ label }: { label: string }) {
  return <Surface variant="board" padding="md">
    <div className="otter-entry otter-entry--full">
      <div className="otter-entry-heading"><EntryTitleSkeleton /></div>
      <EntryBodySkeleton density="full" reserved={false} label={label} />
      <div className="otter-entry-body" />
    </div>
  </Surface>
}
