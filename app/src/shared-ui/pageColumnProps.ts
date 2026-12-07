/**
 * 版心（PageColumn.tsx）的类名和 data-* 怎么拼，单放一个文件：PageColumn.tsx 只导出构件，快速刷新才认得出它
 * （和 surfaceProps.ts 同一个理由）。顶栏（AppTopbar 的 pageWidth）和别的构件自己画根元素时，用它把版心挂上去。
 * 样式 pageColumn.css 在这里引入。
 */

import './pageColumn.css'

/** standard 1040（默认）：单栏页；wide 1200：带侧栏或分两栏的页。纸面页不用版心。 */
export type PageWidth = 'standard' | 'wide'

export function pageColumnProps(width: PageWidth = 'standard', className?: string) {
  return {
    className: className ? `eqb-page-column ${className}` : 'eqb-page-column',
    'data-page-width': width,
  } as const
}
