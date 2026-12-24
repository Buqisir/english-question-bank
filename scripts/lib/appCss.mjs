// App.css 只有一份按次序排好的 @import 清单（BUB-670），规则在各组件旁边的文件里。
// 要查「全站样式里有 / 没有某条规则」的检查用这个函数，拿到按 @import 次序展开后的整份内容。
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const APP_CSS = fileURLToPath(new URL('../../app/src/App.css', import.meta.url))
const IMPORT = /@import\s+['"](\.[^'"]+)['"]\s*;/gu

export function appCssFiles(file = APP_CSS) {
  return [...readFileSync(file, 'utf8').matchAll(IMPORT)].map((match) => path.resolve(path.dirname(file), match[1]))
}

export function readAppCss(file = APP_CSS) {
  return readFileSync(file, 'utf8').replace(IMPORT, (_, target) => readAppCss(path.resolve(path.dirname(file), target)))
}
