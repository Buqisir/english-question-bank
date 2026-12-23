import assert from 'node:assert/strict'
import test from 'node:test'
import table from './data/abbreviations.json' with { type: 'json' }
import { abbreviationAt, abbreviationOf } from './abbreviations.mjs'
import { numeralSenses } from './numberCompound.mjs'
import { classifyCompleteEnglishWord, wordAtSelection } from './wordToken.mjs'

// [句子, 选中的一段（取第一处）, 认成什么]；null：不是缩写。
const at = (text, piece, from = 0) => { const start = text.indexOf(piece, from); return [text, start, start + piece.length] }

test('缩写点其中任何一段都出整个缩写', () => {
  for (const [text, piece, surface, entryId] of [
    ['It rang at 6 a.m. The pair went', 'm', 'a.m.', 'w:a.m.'], ['The alarm rang at 6 a.m. The pair', 'a.m', 'a.m.', 'w:a.m.'],
    ['Sunday:9 a. m.-5 p. m.', 'm', 'a. m.', 'w:a.m.'], ['Sunday:9 a. m.-5 p. m.', 'p', 'p. m.', 'w:p.m.'],
    ['until 10 am, to demonstrate', 'am', 'am', 'w:a.m.'], ['from 8AM to 5 PM', 'AM', 'AM', 'w:a.m.'],
    ['in the U. S. and China', 'S', 'U. S.', undefined], ['Michigan, U.S. Capacity', 'U.S', 'U.S.', undefined], ['in the US today', 'US', 'US', undefined],
    ['Around D.C.⏎The', '.', 'D.C.', undefined], ['he wrote. A. I. is ignorant', 'I', 'A. I.', 'w:ai'],
    ['things, e.g. stamps', 'e.g', 'e.g.', undefined], ['is 32 m.p.h., half', 'p', 'm.p.h.', 'x:mph'], ['Around 256 BCE, Li', 'BCE', 'BCE', 'w:bce'], ['ran 5 km a day', 'km', '5 km', 'x:km'], ['a CD player', 'CD', 'CD', 'x:cd'], ['140 mm² surface', 'mm', '140 mm²', undefined],
    ['global CO₂ emissions', 'CO', 'CO₂', undefined], ['global CO2 emissions', 'CO2', 'CO2', undefined],
    ['Its No. 9 pier', 'No', 'No.', undefined], ['the world’s No.1 eco', 'No', 'No.', undefined], ['Luther King Jr.’s legacy', 'Jr', 'Jr.', undefined], ['include LED lights', 'LED', 'LED', 'w:led'],
    ['through LLMs (large', 'LLMs', 'LLMs', 'x:llm'], ['his own IT firm', 'IT', 'IT', undefined], ['textured 3D models', '3D', '3D', undefined]]) {
    const hit = wordAtSelection(...at(text, piece))
    assert.equal(hit?.surface, surface, `${text} | ${piece}`)
    assert.equal(hit.abbreviation?.entryId, entryId, text)
    // 服务端按扩好的位置再认一次，要一样。
    assert.deepEqual(classifyCompleteEnglishWord(text, hit.start, hit.end)?.surface, surface, text)
  }
})

test('像缩写但不是的不动', () => {
  for (const [text, piece] of [['I am ten', 'am'], ['what I am.', 'am'], ['JUST LOOK AT IT!', 'IT'], ['it led to', 'led'], ['tell us more', 'us'],
    ['A. I think so', 'I'], ['A. B. C. D.', 'C'], ['J. R. R. Tolkien', 'R'], ['No. I will not', 'No'], ['ask those who know', 'who'],
    ['In 2020 am I ten', 'am'], ['V2G charger', 'G'], ['T1m gene', 'm'], ['question 21. m and', 'm'], ['2.5 m long', '2.5'], ['a 10-m pool', 'm'], ['11 W. 53rd St.', 'W'], ['9500 g.Via', 'g'], ['I am 9 months', 'months'], ['less than 1m litres', 'litres'], ['LED-illuminated rooms', 'LED'], ['a 3D-printed house', '3D']]) {
    assert.equal(abbreviationAt(...at(text, piece)), null, text)
  }
  assert.equal(wordAtSelection(...at('I am ten', 'am')).surface, 'am')
  assert.equal(wordAtSelection(...at('a 3D-printed house', '3D')).surface, '3D-printed')
})

test('数字后面的单位连数字一起出', () => {
  for (const [text, piece, surface, zh] of [
    ['about 2.5 m long', 'm', '2.5 m', '米'], ['a rope, 1,600m off', '1,600m', '1,600m', '米'], ['lawns (800m² rather', 'm', '800m²', '平方米'],
    ['make £520m a year', 'm', '£520m', '百万'], ['than 500m kronor (', '500m', '500m kronor', '百万'], ['topping $21bn in', 'bn', '$21bn', '十亿'], ['saved $11K and', 'K', '$11K', '千'],
    ['20 km/h can', 'h', '20 km/h', '公里每小时'], ['130,000 km. The', 'km', '130,000 km', '公里；千米'], ['at – 30°C, this', 'C', '30°C', '摄氏度'], ['a 5V/2A power', 'V', '5V', '伏特'],
    ['1h 30m Live', 'm', '1h 30m', '小时、分钟'], ['55 mph winds', 'mph', '55 mph', '英里每小时']]) {
    const hit = wordAtSelection(...at(text, piece, Math.max(0, text.search(/\d/u))))
    assert.equal(hit?.surface, surface, text)
    assert.equal(abbreviationOf(hit.surface)?.zh, zh, text)
    assert.equal(classifyCompleteEnglishWord(text, hit.start, hit.end)?.surface, surface, text)
  }
})

test('带数字、只有释义的标 number，不收进生词本', () => {
  for (const [text, piece, number] of [['about 2.5 m long', 'm', true], ['make £520m a', '520m', true], ['20 km/h can', 'km', true], ['the 20th century', '20th', true], ['late 1980s.', '1980s', true],
    ['ran 5 km a', 'km', undefined], ['10 am, to', 'am', undefined], ['U.S. Capacity', 'U', undefined], ['LED lights', 'LED', undefined], ['3D models', '3D', undefined], ['CO₂ levels', 'CO', undefined], ['a two-week trip', 'two', undefined]]) {
    assert.equal(wordAtSelection(...at(text, piece))?.number, number, text)
  }
})

test('连着标点选进来、所有格', () => {
  for (const [text, piece, surface] of [['until 10 am, to', 'am,', 'am'], ['9:00 AM-5:00 PM', 'AM', 'AM'], ['the US’s annual', 'US’s', 'US’s'], ['the LED’s light', 'LED', 'LED’s']]) {
    const hit = wordAtSelection(...at(text, piece))
    assert.equal(hit?.surface, surface, text)
    assert.ok(hit.abbreviation, text)
  }
})

test('序数词和年代是整词，只给释义', () => {
  for (const [text, piece] of [['the 20th century', '20th'], ['the late 1980s.', '1980s'], ['in his 80s', '80s'], ['on 1st June', '1st']]) {
    assert.equal(wordAtSelection(...at(text, piece))?.surface, piece, text)
  }
  for (const [text, piece] of [['the mid-1990s', '1990s'], ['cost $1,980s', '980s'], ['at 25s', '25s']]) assert.notEqual(wordAtSelection(...at(text, piece))?.surface, piece, text)
  const zh = word => numeralSenses(word)?.map(sense => sense.zh).join(' / ') ?? null
  for (const [word, expected] of [['20th', '第二十（twentieth）'], ['1st', '第一（first）'], ['21st', '第二十一（twenty-first）'], ['12th', '第十二（twelfth）'],
    ['100th', '第一百（hundredth）'], ['150th', '第 150'], ['1980s', '20 世纪 80 年代'], ['2000s', '2000 年代（21 世纪头十年）'],
    ['80s', '80 年代 / （年龄、气温等）80 到 89'], ['0th', null], ['25s', null], ['80', null]]) assert.equal(zh(word), expected, word)
})

test('单独一个写法：认大小写，光一个 am 不算', () => {
  assert.equal(abbreviationOf('LED').zh, '发光二极管')
  assert.equal(abbreviationOf('U. K.').entryId, 'w:uk')
  for (const word of ['led', 'am', 'PM', 'who', 'us', 'constructor', '', null]) assert.equal(abbreviationOf(word), null, String(word))
})

test('缩写表：每行要么有词条，要么有中文和全称', () => {
  for (const group of ['dotted', 'exact', 'titled', 'units', 'amounts']) for (const [key, row] of Object.entries(table[group])) {
    assert.ok(row.zh ? row.full : row.entryId, key)
    assert.ok(!row.senseId || row.senseId.startsWith(`${row.entryId}#`), key)
  }
})
