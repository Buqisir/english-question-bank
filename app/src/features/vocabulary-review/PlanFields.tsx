import { ChipToggle } from '../../shared-ui/Chip.tsx'
import { SelectField } from '../../shared-ui/Field.tsx'
import { WordCountField } from '../vocabulary-dictation-workbench/WordCountField.tsx'
import { PLAN_MAX_DAYS, START_WEEKDAY_OPTIONS, defaultDayKinds, planDayName, toggleReviewDay, type PlanChoice } from './weekPlan.ts'

type PlanFieldsProps = { choice: PlanChoice; onChange: (choice: PlanChoice) => void; disabled?: boolean }

/** 背几天、从周几开始、每天几个。过词前定计划和过完分词单用的是同一份（BUB-793）。 */
export function PlanFields({ choice, onChange, disabled }: PlanFieldsProps) {
  return (
    <>
      <WordCountField className="vocabulary-week-count" label="背几天" size="md" value={choice.kinds.length} max={PLAN_MAX_DAYS} disabled={disabled}
        onValueChange={(count) => { if (count !== choice.kinds.length) onChange({ ...choice, kinds: defaultDayKinds(count) }) }} />
      {choice.kinds.length <= START_WEEKDAY_OPTIONS.length && (
        <SelectField label="从哪天开始" size="md" value={String(choice.startWeekday)} disabled={disabled}
          onChange={(event) => onChange({ ...choice, startWeekday: Number(event.target.value) })} options={START_WEEKDAY_OPTIONS} />
      )}
      <WordCountField className="vocabulary-week-count" label="每天新背" size="md" value={choice.perDay} max={100} disabled={disabled}
        onValueChange={(perDay) => onChange({ ...choice, perDay })} />
    </>
  )
}

/** 一排日子，点一下就在新背和复习之间换；第一天总是新背。 */
export function PlanReviewDays({ choice, onChange, disabled }: PlanFieldsProps) {
  return (
    <fieldset className="vocabulary-plan-days" disabled={disabled}>
      <legend>哪天复习</legend>
      {choice.kinds.map((kind, index) => {
        const name = planDayName(index, choice.kinds.length, choice.startWeekday)
        return (
          <ChipToggle key={index} pressed={kind === 'review'} disabled={index === 0} aria-label={`${name}复习`} onClick={() => onChange(toggleReviewDay(choice, index))}>
            {name}
          </ChipToggle>
        )
      })}
    </fieldset>
  )
}
