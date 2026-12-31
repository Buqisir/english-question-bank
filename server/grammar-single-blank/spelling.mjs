// 英美拼写变体：语法单空题判分时当同一个答案（Fable 2026-12-10 12:44 PT 定：favourites/favorites 不算歧义）。
// 只用于判对错，不进内容指纹。表按词干写，两边都换成美式再比，所以只会多认、不会把对的判错；
// 词干换法会碰到别的词（organism → organizm），但两边同样换，只影响「是否相等」，不产生错认。
// 来源：獭獭词典 variants 里过滤出的英美拼写对（-our/-or、-re/-er、-ise/-ize、-yse/-yze、-ll-/-l-、-ence/-ense 等），
// 加上词典漏的 grey/gray、fulfil/fulfill、yoghurt/yogurt。practise/practice 不收：英式里一个动词一个名词，
// 收了会把照抄提示词 (practise) 的名词空判对。
export const SPELLING_STEMS = Object.freeze([
  ['behaviour', 'behavior'], ['colour', 'color'], ['endeavour', 'endeavor'], ['favour', 'favor'], ['flavour', 'flavor'],
  ['harbour', 'harbor'], ['honour', 'honor'], ['humour', 'humor'], ['labour', 'labor'], ['neighbour', 'neighbor'],
  ['rumour', 'rumor'], ['vapour', 'vapor'], ['savour', 'savor'], ['glamour', 'glamor'], ['armour', 'armor'],
  ['centre', 'center'], ['fibre', 'fiber'], ['litre', 'liter'], ['metre', 'meter'], ['theatre', 'theater'], ['calibre', 'caliber'], ['sombre', 'somber'],
  ['analys', 'analyz'], ['paralys', 'paralyz'], ['apologis', 'apologiz'], ['criticis', 'criticiz'], ['emphasis', 'emphasiz'],
  ['memoris', 'memoriz'], ['organis', 'organiz'], ['realis', 'realiz'], ['recognis', 'recogniz'], ['summaris', 'summariz'],
  ['specialis', 'specializ'], ['symbolis', 'symboliz'], ['minimis', 'minimiz'], ['maximis', 'maximiz'], ['prioritis', 'prioritiz'],
  ['modernis', 'moderniz'], ['globalis', 'globaliz'], ['civilis', 'civiliz'], ['visualis', 'visualiz'], ['utilis', 'utiliz'],
  ['travell', 'travel'], ['cancell', 'cancel'], ['labell', 'label'], ['modell', 'model'], ['fuell', 'fuel'], ['signall', 'signal'],
  ['defence', 'defense'], ['offence', 'offense'], ['pretence', 'pretense'],
  ['programme', 'program'], ['catalogue', 'catalog'], ['jewellery', 'jewelry'], ['grey', 'gray'],
  ['fulfil', 'fulfill'], ['enrol', 'enroll'], ['skilful', 'skillful'], ['yoghurt', 'yogurt'], ['aluminium', 'aluminum'],
  ['mould', 'mold'], ['plough', 'plow'], ['ageing', 'aging'],
])

const PATTERN = new RegExp(SPELLING_STEMS.map(([uk]) => uk).sort((a, b) => b.length - a.length).join('|'), 'g')
const US = new Map(SPELLING_STEMS)

/** 已归一化（小写）的答案 → 美式拼写形式。fulfill/enroll 这类美式本身含英式词干，换完再折叠一次双写。 */
export function americanSpelling(text) {
  return String(text).replace(PATTERN, stem => US.get(stem)).replace(/fulfilll/g, 'fulfill').replace(/enrolll/g, 'enroll')
}
