import { useState } from 'react'
import { TextField, type TextFieldProps } from '../../shared-ui/Field.tsx'

type WordCountFieldProps = Omit<TextFieldProps, 'type' | 'min' | 'max' | 'step' | 'value' | 'onChange' | 'onBlur'> & {
  value: number
  max: number
  onValueChange: (value: number) => void
}

/**
 * 词数框。打字途中可以清空、可以先超出，离开时才收进 1–max。
 * 原来每按一键就收一次：删空立刻变回 1，想改成 30 会打成 130（BUB-793）。
 */
export function WordCountField({ value, max, onValueChange, ...rest }: WordCountFieldProps) {
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <TextField
      {...rest}
      type="number"
      min="1"
      max={max}
      step="1"
      value={draft ?? String(value)}
      onChange={(event) => {
        const text = event.target.value
        setDraft(text)
        const count = Math.trunc(Number(text))
        if (count >= 1) onValueChange(Math.min(max, count))
      }}
      onBlur={() => setDraft(null)}
    />
  )
}
