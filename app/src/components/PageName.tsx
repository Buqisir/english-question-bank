import { usePageName } from './documentTitle.ts'

/** 放在页面里任何一处：标签名换成这样东西的名字（BUB-803，见 documentTitle.ts）。页面前面有提前 return 时比直接用 usePageName 省事。 */
export function PageName({ name }: { name: string | null | undefined }): null {
  usePageName(name)
  return null
}
