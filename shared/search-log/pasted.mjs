// 贴来的一段英文：搜索记录只留字数、不留原文（BUB-631）。页面和服务器共用这一条判断。
// isPassageLocateQuery 数词时去掉括号里的英文提示词；这里只为不存原文，括号里的词也算上。
import { PASSAGE_LOCATE_MIN_WORDS, isPassageLocateQuery } from '../passage-locate/fingerprint.mjs'

export function isPastedEnglish(text) {
  const words = String(text).normalize('NFKC').match(/[a-z]+(?:['’-][a-z]+)*/giu) || []
  return words.length >= PASSAGE_LOCATE_MIN_WORDS || isPassageLocateQuery(text)
}
