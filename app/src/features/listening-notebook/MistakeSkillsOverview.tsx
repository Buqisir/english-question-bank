import { useEffect, useId, useState } from 'react'
import { Button } from '../../shared-ui/Button'
import { InfoButton } from '../../shared-ui/InfoButton'
import { SkillBar, SkillBarList } from '../../shared-ui/SkillBar'
import { ArrowRight, ChevronDown } from '../../icons'
import { readListeningSkills } from './api'
import type { SkillCell } from './mistakeSkills'
import { SKILLS_MIN_SEEN, skillRows, stemLabel, weakestRow } from './mistakeSkills'

/**
 * 我的错题顶上的弱点概览（听力题本规划 D 第二批；Fable 规划线程 2026-12-10 07:31 PT 定）：
 * - 读数据底座的技能格 GET /api/listening-skills 的「设问类型」一组，用共享技能条（SkillBarList / SkillBar）。
 * - 默认收起，展开状态只记在本机（和个人空间「我的进展」一样不进服务器）。
 * - 做过 ≥ 3 道的类型才列（和底座 weakestStem 的 minSeen=3 一致），按底座的分数从低到高排。
 * - 只有最弱的一条带下一步「只看这类错题」，而且只在列表里真有这类错题时给（不然点了是空的）。
 * - 读不到（未登录、接口出错）或没有一类做够 3 道：整块不出现，错题列表照常。
 */

const OPEN_KEY = 'eqb.listening.mistake-skills-open.v1'

function readOpen() {
  try { return window.localStorage.getItem(OPEN_KEY) === '1' } catch { return false }
}

function writeOpen(open: boolean) {
  try {
    if (open) window.localStorage.setItem(OPEN_KEY, '1')
    else window.localStorage.removeItem(OPEN_KEY)
  } catch { /* 存不了就只在这次打开里记着 */ }
}

export function MistakeSkillsOverview({ mistakesByStem, onOnly }: {
  /** 现在列表里每个设问类型有几道错题（决定「只看这类错题」给不给）。 */
  mistakesByStem: ReadonlyMap<string, number>
  /** 「只看这类错题」：按设问类型筛列表。 */
  onOnly: (stemType: string) => void
}) {
  const headingId = useId()
  const bodyId = useId()
  const [stem, setStem] = useState<SkillCell[] | null>(null)
  const [open, setOpen] = useState(readOpen)

  useEffect(() => {
    const controller = new AbortController()
    readListeningSkills(controller.signal)
      .then(result => { if (!controller.signal.aborted) setStem(Array.isArray(result?.stem) ? result.stem : []) })
      .catch(() => { if (!controller.signal.aborted) setStem([]) })
    return () => controller.abort()
  }, [])

  const rows = skillRows(stem ?? [])
  if (!rows.length) return null
  const weakest = weakestRow(rows, mistakesByStem)

  return <section className="mistake-skills" aria-labelledby={headingId}>
    <div className="mistake-skills-head">
      <h2 id={headingId}>按设问类型看</h2>
      <InfoButton question="怎么算的？" topic="按设问类型看">
        <p>按你每次在网站上核对的作答算，同一道题重做也算一次。最近的作答分量更重，排在前面的是最近错得多的。做过不满 {SKILLS_MIN_SEEN} 次的类型先不列。</p>
      </InfoButton>
      <Button tone="subtle" size="sm" className="mistake-skills-toggle" data-open={open ? 'true' : 'false'}
        aria-expanded={open} aria-controls={bodyId} icon={<ChevronDown size={16} />}
        onClick={() => { writeOpen(!open); setOpen(!open) }}>
        {open ? '收起' : '展开'}
      </Button>
    </div>
    <div id={bodyId} hidden={!open}>
      <SkillBarList aria-labelledby={headingId}>
        {rows.map(cell => <SkillBar key={cell.key} label={stemLabel(cell.key)!} correct={cell.seen - cell.wrong} attempted={cell.seen}
          minAttempts={SKILLS_MIN_SEEN}
          action={cell === weakest ? <Button tone="strong" size="md" icon={<ArrowRight size={16} />}
            aria-label={`只看${stemLabel(cell.key)}这类错题`} onClick={() => onOnly(cell.key)}>只看这类错题</Button> : undefined} />)}
      </SkillBarList>
    </div>
  </section>
}
