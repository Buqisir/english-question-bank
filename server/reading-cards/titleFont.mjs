// 小卡标题的汉字（BUB-728）：把一份卷所有标题用到的粗体字切成一个小字体，跟小卡一起取。
// 卷面的粗体按需分片，一片约 90 KB；标题常用生僻一点的字，一张卡要等四五片，等的时候先画成后备字体。切好的一份通常几 KB 到 50 KB。
import { createHash } from 'node:crypto'
import { paperFontFaces } from '../../shared/papersurface/paperFonts.mjs'
import { titleFontChars } from '../../shared/reading-cards/cards.mjs'
import { paperFaceSubset } from '../paper-fonts.mjs'

const FACE = paperFontFaces.find(({ family, weight }) => family === 'EQB Source Han Serif' && weight === '700')
const VERSION = 1

const codepointsOf = cards => titleFontChars(cards.map(({ title }) => title)).map(char => char.codePointAt(0))

/** 这几张卡的标题字体的编号：字一样编号就一样。没有要用它的字是 null。 */
export function titleFontId(cards) {
  const codes = codepointsOf(cards)
  return codes.length ? createHash('sha256').update(JSON.stringify([VERSION, FACE.sha256, codes])).digest('hex').slice(0, 32) : null
}

export const titleFontBytes = cards => renamed(paperFaceSubset(FACE, codepointsOf(cards)))

// 思源宋体的许可（OFL）保留了原名，改过的字体在浏览器里要换名，和 app/public/assets/paper-fonts 的分片一样。
// 新旧名字一样长，只要把改过的表的校验和重算一遍。版权说明不动。
function renamed(source) {
  const font = Buffer.from(source)
  for (const [from, to] of [['Source Han Serif', 'EQBWeb Han Serif'], ['SourceHanSerif', 'EQBWebHanSerif']]) {
    for (const encode of [text => Buffer.from(text, 'latin1'), text => Buffer.from(text, 'utf16le').swap16()]) {
      for (let at = font.indexOf(encode(from)); at !== -1; at = font.indexOf(encode(from), at + 1)) encode(to).copy(font, at)
    }
  }
  for (let index = 0; index < font.readUInt16BE(4); index += 1) {
    const entry = 12 + index * 16
    if (font.toString('latin1', entry, entry + 4) === 'head') continue
    const [start, length] = [font.readUInt32BE(entry + 8), font.readUInt32BE(entry + 12)]
    let sum = 0
    for (let at = start; at < start + length; at += 4) {
      const word = Buffer.alloc(4)
      font.copy(word, 0, at, Math.min(at + 4, start + length))
      sum = (sum + word.readUInt32BE(0)) >>> 0
    }
    font.writeUInt32BE(sum, entry + 4)
  }
  return font
}
