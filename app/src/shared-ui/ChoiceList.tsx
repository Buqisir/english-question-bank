/**
 * 选项行（BUB-405，Owner 2026-12-24 在背词样子卡上同意新建）：A / B / C 圆圈加一行字，手指好点的大行。
 * 从手机听力的作答页抽出来，和背词共用。
 *
 * 两种用法，看给不给 answer：
 * - 可改的单选（手机听力）：不给 answer。选了还能换，底下是真的单选框，方向键在组里走；对不对由页面另说。
 * - 点了就算（背词）：给 answer。每行是按钮，点一次就定；定了以后对的那行打勾写「对」，点错的那行写「你的选择」，
 *   别的行的字退成次要灰。做错不变红（DESIGN.md §9 关怀），行也不用 disabled，免得正确答案跟着变淡。
 *
 * 题干由页面放在外面：可改的单选要套在 fieldset 里（legend 就是题干），点了就算的给 label。
 * 字用什么字体由 text 自己带（英文选项传 lang="en" 的 span）。电脑上按 1/2/3 选由页面接。
 */
import type { ReactNode } from 'react'
import { Check, X } from '../icons'
import './choiceList.css'

export type ChoiceListItem = { id: string; letter?: string; text: ReactNode }

type Common = { items: readonly ChoiceListItem[]; picked: string | null; onPick: (id: string) => void }

export type ChoiceListProps = Common & (
  | { /** 单选框的组名。 */ name: string; answer?: undefined; label?: undefined }
  | { /** 正确的是哪一行。 */ answer: string; /** 读屏念的组名。 */ label: string; name?: undefined }
)

const letterOf = (item: ChoiceListItem, index: number) => item.letter ?? String.fromCharCode(65 + index)

export function ChoiceList({ items, picked, onPick, ...rest }: ChoiceListProps) {
  if (rest.answer === undefined) return <div className="eqb-choices">
    {items.map((item, index) => <label key={item.id} className="eqb-choice">
      <input type="radio" name={rest.name} checked={picked === item.id} onChange={() => onPick(item.id)} />
      <span className="eqb-choice-letter" aria-hidden="true">{letterOf(item, index)}</span>
      {item.text}
    </label>)}
  </div>
  const done = picked !== null
  return <div className="eqb-choices" role="group" aria-label={rest.label} data-once="" data-done={done || undefined}>
    {items.map((item, index) => {
      const right = done && item.id === rest.answer
      const mine = !right && item.id === picked
      return <button key={item.id} type="button" className="eqb-choice" aria-disabled={done || undefined}
        data-right={right || undefined} data-mine={mine || undefined} onClick={() => { if (!done) onPick(item.id) }}>
        <span className="eqb-choice-letter" aria-hidden="true">{letterOf(item, index)}</span>
        {item.text}
        {right && <span className="eqb-choice-mark"><Check size={14} aria-hidden="true" />对</span>}
        {mine && <span className="eqb-choice-mark"><X size={14} aria-hidden="true" />你的选择</span>}
      </button>
    })}
  </div>
}
