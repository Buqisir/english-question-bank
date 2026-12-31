// 短语里的主要词：冠词、介词、副词小品词、代词、be / do / have 和情态词不算。词条页的「相关短语」按它从单词指到短语；
// 不算的那些词（up、in）仍可以在词条文件的 relatedPhrases 里逐条登记。
const LIGHT_WORDS = new Set(`a an the of to in on at for by with from as and or but nor if than that this these those there here not no so such too
  up down out off over away back into onto about after before around round through under upon along across behind between beyond against without within
  sb sth oneself myself yourself himself herself itself ourselves yourselves themselves one ones i you he she it we they me him her us them
  my your his its our their be am is are was were been being do does did done doing have has had having
  can could will would shall should may might must what when where which who whom whose why how while until till because
  some any all every each other another more most`.split(/\s+/u))

export function phraseContentWords(headword) {
  const words = headword.replace(/[’']s\b/gu, '').split(/[^\p{L}’'-]+/u)
  return [...new Set(words.filter(word => /^\p{L}{2,}(?:-\p{L}+)*$/u.test(word) && !LIGHT_WORDS.has(word.toLowerCase())))]
}
