/**
 * 勾选框（本卷词汇线程，Owner 2026-12-10 同意建为共享构件）。
 *
 * 原生 <input type="checkbox"> 包在 <label> 里：
 * - 半选：`indeterminate` 写到 DOM 属性上（HTML 没有这个特性，只能用脚本设），读屏念「部分选中」。
 *   用在「全选」这种管着一组勾的框上。
 * - 带字（children）：整块字都能点，字跟框间距 8。
 * - 不带字：必须给 aria-label；看得见的框 18×18，点击区用 label 的伪元素向外铺到 44×44（手机），不改框本身大小。
 *   伪元素挂在 label 上，不挂在 input 上：Safari、Firefox 不给原生勾选框画伪元素。
 * - 颜色只用 accent-color（--eqb-color-action），框的样子留给系统，读屏和高对比度模式照常。
 *
 * 不归这里的：开关（Menu 的可勾选项）、筛选（ChipToggle）、单选（OptionField）。
 */

import { useCallback, useLayoutEffect, useRef, type InputHTMLAttributes, type ReactNode, type Ref } from 'react'
import './checkbox.css'

type CheckboxProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'children'> & {
  /** 部分选中。 */
  indeterminate?: boolean
  /** 框后面的字；不给时要给 aria-label。className、style 落在外层 label 上。 */
  children?: ReactNode
  ref?: Ref<HTMLInputElement>
}

export function Checkbox({ indeterminate = false, children, className, style, ref, ...input }: CheckboxProps) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  // 每次渲染后都写一遍：受控框点了却没改状态时，浏览器会清掉半选，这里再按 prop 写回去。
  useLayoutEffect(() => {
    if (inputRef.current) inputRef.current.indeterminate = indeterminate
  })
  const setRef = useCallback((node: HTMLInputElement | null) => {
    inputRef.current = node
    if (typeof ref === 'function') return ref(node)
    if (ref) ref.current = node
  }, [ref])
  const bare = children === undefined || children === null || children === false
  return (
    <label className={className ? `eqb-checkbox ${className}` : 'eqb-checkbox'} style={style}
      data-bare={bare ? '' : undefined}>
      <input
        {...input}
        type="checkbox"
        ref={setRef}
      />
      {children}
    </label>
  )
}
