// titleFont.mjs 的 worker：整个字体（约 12 MB）和切字体的程序都只在这个线程里，闲下来随线程一起放掉。
import { parentPort } from 'node:worker_threads'
import { paperFontFaces } from '../../shared/papersurface/paperFonts.mjs'
import { paperFaceSubset } from '../paper-fonts.mjs'
import { serveWorkerOps } from '../workers/supervisedWorker.mjs'

function cut(sha256, codepoints) {
  return renamed(paperFaceSubset(paperFontFaces.find(face => face.sha256 === sha256), codepoints))
}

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

serveWorkerOps({ port: parentPort, name: 'title-font', target: { cut, stop() {} }, ops: ['cut'] })
