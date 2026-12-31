// 个人空间子页（草稿卷列表、已保存的 PDF、听力题本）页题上方的「‹ 个人空间」：回个人空间首页。
// 用共享 ButtonLink 的安静样式（Fable 规划线程 2026-12-10 定，不新建构件）；真链接，中键 / 修饰键照浏览器的来。
import type { MouseEvent } from 'react'
import { ChevronLeft } from '../../icons'
import { ButtonLink } from '../../shared-ui/Button.tsx'
import { mySpaceCopy as copy } from './mySpaceCopy.ts'
import './mySpaceBackLink.css'

export function MySpaceBackLink({ onOpenHome }: { onOpenHome: () => void }) {
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    onOpenHome()
  }
  return (
    <ButtonLink className="my-space-back-link" tone="quiet" href="?view=my-space" icon={<ChevronLeft size={16} />} onClick={onClick}>
      {copy.pageTitle}
    </ButtonLink>
  )
}
