import { Fragment, useEffect, useMemo, useState } from 'react'
import { ChipToggle } from '../../shared-ui/Chip'
import { EmptyState } from '../../shared-ui/EmptyState'
import { InfoButton } from '../../shared-ui/InfoButton'
import { Notice } from '../../shared-ui/Notice'
import { Skeleton, SkeletonGate } from '../../shared-ui/Skeleton'
import { Table } from '../../shared-ui/Table'
import { fetchPaperVocabReport, type PaperVocabReport, type VocabReportStat, type VocabReportStatus } from '../../services/paperDictionary'
import { errorText } from '../shared/errorCopy.ts'
import { baseRelation } from '../paper-browse/selection/vocabMarks.ts'
import { REPORT_COLUMNS, passageLabel, reportSections } from './vocabReportModel'

/**
 * 词汇报告（BUB-634 第三步）：整卷和每篇各占一行，下面按类列词。
 * 只摆事实，不写难不难：占比、句长、超纲词、派生词由哪个词构成、熟词生义。待核太多的篇不出比例。
 * 只用共享组件（Table、ChipToggle、InfoButton、Notice、EmptyState），页面自己只排版。
 */

type Columns = typeof REPORT_COLUMNS

function StatRow({ label, status, stat, columns }: { label: string; columns: Columns; status: VocabReportStatus; stat: VocabReportStat }) {
  return (
    <tr>
      <th scope="row">{label}</th>
      {status === 'ready'
        ? columns.map(column => <td key={column.key}>{stat.pct[column.key].toFixed(1)}%</td>)
        : <td className="paper-report-waiting" colSpan={columns.length}>还有 {stat.pendingWords} 个词没核，先不出占比</td>}
      <td>{stat.avgSentence?.toFixed(1) ?? '—'}</td>
      <td>{stat.longest ?? '—'}</td>
      <td>{stat.fk?.toFixed(1) ?? '—'}</td>
    </tr>
  )
}

export function PaperVocabReportView({ paperId, version }: { paperId: string; version: string | null }) {
  const [attempt, setAttempt] = useState(0)
  const requestKey = `${paperId}|${version ?? ''}|${attempt}`
  const [result, setResult] = useState<{ key: string; data?: PaperVocabReport | null; error?: string }>({ key: '' })
  const [picked, setPicked] = useState<string | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    fetchPaperVocabReport(paperId, version, controller.signal)
      .then(data => setResult({ key: requestKey, data }))
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) setResult({ key: requestKey, error: errorText(reason, { subject: '词汇报告' }) })
      })
    return () => controller.abort()
  }, [paperId, version, requestKey])
  const current = result.key === requestKey ? result : null
  const report = current?.data
  const passages = useMemo(() => report?.passages.filter(passage => passage.status !== 'none') ?? [], [report])
  const shown = picked && passages.some(passage => passage.groupId === picked) ? picked : null
  const sections = useMemo(() => reportSections(shown ? passages.filter(passage => passage.groupId === shown) : passages), [passages, shown])

  if (current?.error) return <Notice kind="error" action={{ label: '重试', onClick: () => setAttempt(n => n + 1) }}>{current.error}</Notice>
  if (!current) return <SkeletonGate pending label="正在整理词汇报告" skeleton={<><Skeleton height={320} /><Skeleton height={64} /></>} />
  if (!report || !passages.length) return <EmptyState otter="otter-sit">这份卷还没核过词汇，稍后再来看</EmptyState>
  const pendingSenses = shown ? passages.find(passage => passage.groupId === shown)!.stat.pendingSenses : report.paper.stat.pendingSenses
  const waiting = [report.paper, ...passages].some(item => item.status === 'ready' && item.stat.pct.pending > 0)
  const columns = waiting ? REPORT_COLUMNS : REPORT_COLUMNS.filter(column => column.key !== 'pending')
  const sensesNote = pendingSenses > 0 && <p className="paper-report-note">熟词生义还有 {pendingSenses} 处没核。</p>
  return (
    <div className="paper-report">
      <Table className="paper-report-table" aria-label="每篇的词汇占比和句长" stickyFirstColumn>
        <thead><tr>
          <th scope="col">篇</th>
          {columns.map(column => <th key={column.key} scope="col">{column.label}</th>)}
          <th scope="col">平均句长</th><th scope="col">最长一句</th><th scope="col">FK 年级</th>
        </tr></thead>
        <tbody>
          <StatRow label="整卷" columns={columns} status={report.paper.status} stat={report.paper.stat} />
          {passages.map(passage => <StatRow key={passage.groupId} columns={columns} label={passageLabel(passage.groupId)} status={passage.status} stat={passage.stat} />)}
        </tbody>
      </Table>
      <p className="paper-report-note">按出现次数算，每行合计 100%。句长单位是词。
        <InfoButton question="这些数怎么算？" topic="词汇报告的算法">
          初中词按 2022 义教课标，高中词按课标 3000 和 3100。只在 3100 词表的词，还有由它们派生的词，都算在「高中」这一列，下面标黄另列。派生、合成词由课标词加词缀或拼合而成。有中文注释、文中写明意思的词单列。两版词表都没有、也不属于前面几类的，算超纲。人名、网址、缩写不算。只看正文，不算听力、题干和选项。FK 年级按句长和单词音节数估算，大约相当于英语母语学生几年级能读，只供参考。
        </InfoButton>
      </p>
      <div className="paper-vocabulary-filters" role="group" aria-label="按篇看词">
        <ChipToggle pressed={!shown} onClick={() => setPicked(null)}>整卷</ChipToggle>
        {passages.map(passage => <ChipToggle key={passage.groupId} pressed={shown === passage.groupId}
          onClick={() => setPicked(passage.groupId)}>{passageLabel(passage.groupId)}</ChipToggle>)}
      </div>
      {sections.length === 0 && <EmptyState otter="otter-sit">这一篇没有要列的词</EmptyState>}
      {sections.map(section => (
        <section key={section.key} className="paper-vocabulary-section">
          <h2>{section.label}<span>{section.items.length}</span></h2>
          {section.key === 'senses'
            ? <dl className="paper-report-senses">{section.items.map(item => <Fragment key={item.key}>
                <dt lang="en">{item.word}</dt>
                <dd>{item.here}{item.taught && <span className="paper-vocabulary-textbook">（{item.taught}）</span>}
                  {!shown && <span className="paper-report-place">{item.places.join('、')}</span>}</dd>
              </Fragment>)}</dl>
            : <ul className="paper-report-words" data-kind={section.key}>{section.items.map(item => <li key={item.key}>
                <span lang="en" className="paper-report-word">{item.word}</span>
                {item.base && (baseRelation(item.word, item.base) === 'kin'
                  ? <span className="paper-report-place">和{section.key === 'derived' ? '课标词' : ''} <span lang="en">{item.base}</span> 同族</span>
                  : <span lang="en" className="paper-report-base">{item.base}</span>)}
                {!shown && <span className="paper-report-place">{item.places.join('、')}</span>}
              </li>)}</ul>}
          {section.key === 'senses' && sensesNote}
        </section>
      ))}
      {!sections.some(section => section.key === 'senses') && sensesNote}
    </div>
  )
}
