// 哪些点不是句末（Mr.、a.m. 后面接小写、Pearl S. Buck、No. 5）。导题切句（listening-sentence-align.mjs）
// 和读旧卷时的合并（lineWraps.mjs）用同一份（BUB-751）。

// 名和姓之间的单个字母。「Plan B. Let’s go」「with Barry Z. Can you…」两边也都是大写，
// 所以给字母编号的词（Plan、Gate）和句子开头常见的词不算。
const NAME_INITIAL = new RegExp(String.raw`(?<=\b(?!(?:Plan|Gate|Class|Room|Grade|Group|Team|Type|Vitamin|Section|Part|Platform|Line|Building|Hall|Theat(?:er|re)|Exit|Zone|Block|Level|Unit|Text|Question|Option|Hepatitis)\b)(?:[A-Z][a-z]+|[A-Z]\.)[ \t])[A-HJ-Z]\.`
  + String.raw`(?=[ \t]+(?!(?:I|A|An|The|This|That|These|Those|It|Its|He|She|We|You|They|My|Your|His|Her|Our|Their|There|Here|What|When|Where|Which|Who|Why|How|Do|Does|Did|Is|Are|Was|Were|Have|Has|Had|Can|Could|Will|Would|Shall|Should|May|Might|Must|Let|And|But|Or|So|If|As|At|In|On|For|From|To|With|By|Of|After|Before|Because|Although|While|Since|Then|Now|Today|Yes|No|Not|Oh|Well|OK|Okay|Please|Just|Maybe|All|Both|Some|Many|Next|First|Also|Sorry|Thanks|Thank|Great|Good|Sure|Really)\b)(?:[A-Z][a-z]+|[A-Z]\.))|\b[A-HJ-Z]\.(?=[ \t]+[A-Z]\.[ \t]+[A-Z][a-z])`, 'gu')

/** 一轮话里不是句末的点的位置。 */
export function periodsInsideSentence(turn) {
  const inside = new Set()
  for (const abbreviation of turn.matchAll(/\b(?:(?:Mr|Mrs|Ms|Dr|Prof|St|Mt|vs)\.|(?:[A-Za-z]\.){2,})/gu)) {
    const following = turn.slice(abbreviation.index + abbreviation[0].length)
    const continues = /^(?:[’'][a-z]|[ \t]*[,:;]|[ \t]+[a-z])/u.test(following)
    const title = /^(?:Mr|Mrs|Ms|Dr|Prof|St|Mt|vs)\.$/u.test(abbreviation[0])
    const acronymBeforeName = /^(?:[A-Z]\.){2,}$/u.test(abbreviation[0]) && /^[ \t]+[A-Z]/u.test(following)
    for (const period of abbreviation[0].matchAll(/\./gu)) {
      if (period.index < abbreviation[0].length - 1 || continues || title || acronymBeforeName) inside.add(abbreviation.index + period.index)
    }
  }
  for (const { index, 0: { length } } of turn.matchAll(NAME_INITIAL)) inside.add(index + length - 1)
  for (const { index } of turn.matchAll(/(?<=[A-Za-z][ \t])No\.(?=[ \t]+\d)/gu)) inside.add(index + 2)
  return inside
}
