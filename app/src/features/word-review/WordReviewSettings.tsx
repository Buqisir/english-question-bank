import type { StudyPrefs } from '../../services/wordReview.ts'
import { Button } from '../../shared-ui/Button.tsx'
import { Checkbox } from '../../shared-ui/Checkbox.tsx'
import { DockedSheet } from '../../shared-ui/DockedSheet.tsx'
import { Notice } from '../../shared-ui/Notice.tsx'
import { SegmentedField } from '../../shared-ui/OptionField.tsx'
import { COURSE_BOOK } from './studyText.ts'

const MINUTES = [{ value: '8', label: '8 分钟' }, { value: '12', label: '12 分钟' }, { value: '20', label: '20 分钟' }] as const
const MODES = [{ value: 'auto', label: '自动' }, { value: 'choice', label: '选择' }, { value: 'self', label: '自评' }] as const
const MODE_HINT = { auto: '还生的词给三个选项，熟了的词自己说记不记得', choice: '每个词都给三个选项', self: '每个词都先自己想，再翻看意思' } as const
const ACCENTS = [{ value: 'uk', label: '英音' }, { value: 'us', label: '美音' }] as const

/** 背词设置：改一项存一项。 */
export function WordReviewSettings({ prefs, failed, onChange, onClose }: {
  prefs: StudyPrefs
  /** 刚才那一下没存上，已经改回去了。 */
  failed: boolean
  onChange: (changes: Partial<StudyPrefs>) => void
  onClose: () => void
}) {
  return <DockedSheet label="背词设置" snap="peek" snaps={['peek']} onSnapChange={() => {}} onDismiss={onClose} className="lphone-move" peek={
    <div className="word-study-settings">
      <SegmentedField label="每天背多久" value={String(prefs.dailyMinutes)} options={[...MINUTES]} hint="先复习，还有时间再学新词，一天最多 10 个"
        onChange={value => onChange({ dailyMinutes: Number(value) as StudyPrefs['dailyMinutes'] })} />
      <SegmentedField label="怎么答" value={prefs.checkMode} options={[...MODES]} hint={MODE_HINT[prefs.checkMode]} onChange={checkMode => onChange({ checkMode })} />
      <SegmentedField label="发音" value={prefs.accent} options={[...ACCENTS]} onChange={accent => onChange({ accent })} />
      <fieldset><legend>背哪些词</legend>
        <Checkbox checked={prefs.books.includes(COURSE_BOOK)} onChange={event => onChange({ books: event.target.checked ? [COURSE_BOOK] : [] })}>高中课标词，高考考得多的先背</Checkbox>
        <Checkbox checked={prefs.autoFromNotebook} onChange={event => onChange({ autoFromNotebook: event.target.checked })}>我的生词本，收进去的词自动来复习</Checkbox>
      </fieldset>
      {failed && <Notice kind="error">没存上，联网后再改一次</Notice>}
      <Button tone="primary" size="pill" onClick={onClose}>好了</Button>
    </div>}>{null}</DockedSheet>
}
