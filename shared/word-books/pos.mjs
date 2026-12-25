// 给学生看的词性写法。词典里同一种词性有几种写法（n. 和 noun，int. 和感叹词），还有「数词构式」这种只有编词典的人懂的；
// 不改词典，出词书（scripts/word-books）和出生词本的卡（server/word-review）时统一成一种（BUB-698）。
const SAME = new Map(Object.entries({
  noun: 'n.', 数词构式: 'n.', 'name.': '专名', 'abbr.': '缩写',
  'phr.': '短语', 动词短语: '短语', 名词短语: '短语', 形容词短语: '短语', 固定短语: '短语', 习语: '短语',
  'interj.': 'int.', 'intj.': 'int.', 感叹词: 'int.', 感叹语: 'int.',
  情态动词: 'modal v.', 助动词: 'aux.', 代词: 'pron.', 连词: 'conj.', 限定词: 'det.', 'ord.': 'num.',
}))

/** 「prep. / adv.」这种兼类的逐个换，换完重复的只留一个。 */
export function plainPos(pos) {
  if (!pos) return null
  return [...new Set(pos.split(/\s*\/\s*/u).map((part) => SAME.get(part) ?? part))].join(' / ')
}
