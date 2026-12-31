import assert from 'node:assert/strict'
import test from 'node:test'
import { createWordGuess } from './wordGuess.mjs'

const entries = {
  team: { senses: [{ pos: 'n.', glossZh: '团队' }] },
  super: { senses: [{ pos: 'adj.', glossZh: '极好的' }] },
  well: { senses: [{ pos: 'adv.', glossZh: '好' }] },
  dress: { senses: [{ pos: 'n.', glossZh: '连衣裙' }, { pos: 'v.', glossZh: '穿衣' }], forms: [{ form: 'dressed', tags: ['past', 'participle'] }] },
  found: { senses: [{ pos: 'v.', glossZh: '创立' }] },
  book: { senses: [{ pos: 'n.', glossZh: '书' }] },
  stand: { senses: [{ pos: 'v.', glossZh: '站立' }] },
  up: { senses: [{ pos: 'adv.', glossZh: '向上' }] },
  to: { senses: [{ pos: 'prep.', glossZh: '到' }] },
  perceive: { senses: [{ pos: 'v.', glossZh: '察觉' }] },
  quantity: { senses: [{ pos: 'n.', glossZh: '数量' }] },
  decide: { senses: [{ pos: 'v.', glossZh: '决定' }] },
  date: { senses: [{ pos: 'n.', glossZh: '日期' }] },
  'up to date': { kind: 'phrase', senses: [{ pos: '短语', glossZh: '最新的' }] },
}
const find = form => {
  const key = form === 'dressed' ? 'dress' : form
  const entry = entries[key]
  return entry ? { entryId: `w:${key.replaceAll(' ', '-')}`, headword: key, kind: 'word', ...entry } : null
}
const guess = createWordGuess({ find })
const show = result => result && result.parts.map(part => `${part.text}:${part.kind}:${part.zh ?? ''}`).join(' ')

test('不带连字符：前缀 + 词、两词拼合', () => {
  assert.equal(show(guess('superteam')), 'super:prefix:超级；在……上面 team:base:团队')
  assert.equal(guess('bookstand').kind, 'compound')
  assert.equal(show(guess('bookstand')), 'book:part:书 stand:part:站立')
  assert.equal(guess('xyzzyq'), null)
})

test('带连字符：每段都要查得到，动词变形取动词义，前缀段按前缀讲，连起来是短语就挂上', () => {
  assert.equal(show(guess('well-dressed')), 'well:part:好 dressed:part:穿衣')
  assert.equal(show(guess('co-founder')), 'co:prefix:共同；一起 found:base:创立 er:suffix:构成名词，表示做某事的人或物')
  assert.equal(guess('up-to-date').phrase.headword, 'up to date')
  // 有一段查不到：查得到的给链接，查不到的照原样写；一段都查不到才没有（BUB-595）。
  assert.deepEqual(guess('well-xyzzy').parts.map(part => [part.text, part.entryId ?? null]), [['well', guess('well-dressed').parts[0].entryId], ['xyzzy', null]])
  assert.deepEqual(guess('10-book').parts.map(part => [part.text, Boolean(part.entryId)]), [['10', false], ['book', true]])
  assert.equal(guess('xyzzy-qwrt'), null)
  assert.equal(guess('10-12'), null)
  // 一段没有正式词条时退到 findPart 给的超纲词条。
  const wide = createWordGuess({ find, findPart: form => find(form) ?? (form === 'xyzzy' ? { entryId: 'x:xyzzy', headword: 'xyzzy', kind: 'word', senses: [] } : null) })
  assert.deepEqual(wide('well-xyzzy').parts.map(part => part.entryId), [guess('well-dressed').parts[0].entryId, 'x:xyzzy'])
})

test('词干变了拼法的派生词倒推词头（misperception、decision）', () => {
  assert.equal(show(guess('misperception')), 'mis:prefix:错误地；不好地 perceive:base:察觉 ion:suffix:加在动词后，构成名词，表示行为或结果')
  assert.equal(guess('decision').base.headword, 'decide')
  assert.equal(show(guess('quantitative')), 'quantity:base:数量 ive:suffix:' + guess('quantitative').parts[1].zh)
})

test('没判过的词只在安全时拆：词干 ≥4 个字母、词缀在常见清单里；判过的 allow/block 优先', () => {
  const more = { ...entries, age: { senses: [{ pos: 'n.', glossZh: '年龄' }] }, plan: { senses: [{ pos: 'n.', glossZh: '计划' }] },
    bar: { senses: [{ pos: 'n.', glossZh: '酒吧' }] }, gain: { senses: [{ pos: 'v.', glossZh: '获得' }] },
    sun: { senses: [{ pos: 'n.', glossZh: '太阳' }] }, screen: { senses: [{ pos: 'n.', glossZh: '屏幕' }] },
    follow: { senses: [{ pos: 'v.', glossZh: '跟随' }] } }
  const findMore = form => more[form] ? { entryId: `w:${form}`, headword: form, kind: 'word', ...more[form] } : null
  const plain = createWordGuess({ find: findMore })
  assert.equal(plain('agent'), null, 'age + -ent：词干太短、-ent 不在安全清单')
  assert.equal(plain('bargain'), null, 'bar + gain：两段不够 4 个字母')
  assert.equal(plain('sunscreen'), null)
  assert.equal(show(plain('unfollow')), 'un:prefix:' + plain('unfollow').parts[0].zh + ' follow:base:跟随')
  const judged = createWordGuess({ find: findMore, judged: { allow: new Set(['sunscreen']), block: new Set(['unfollow']) } })
  assert.equal(judged('sunscreen').kind, 'compound')
  assert.equal(judged('unfollow'), null)
})

test('离线判定表（真表）：allow、block 不重叠、排好序、没有重复', async () => {
  const { readFile } = await import('node:fs/promises')
  const table = JSON.parse(await readFile(new URL('./otter-data/word-guess-judgments.json', import.meta.url), 'utf8'))
  for (const list of [table.allow, table.block]) {
    assert.deepEqual(list, [...new Set(list)].sort())
    assert.ok(list.every(word => /^[a-z]+(?:-[a-z]+)*$/u.test(word)))
  }
  const block = new Set(table.block)
  assert.deepEqual(table.allow.filter(word => block.has(word)), [])
})

test('固定的部件义（parts）：只套开头、结尾，带 fixed；except 不套，派生词不套（BUB-552）', async () => {
  const more = { ...entries, like: { senses: [{ pos: 'v.', glossZh: '喜欢' }] }, bird: { senses: [{ pos: 'n.', glossZh: '鸟' }] },
    run: { senses: [{ pos: 'v.', glossZh: '奔跑' }] }, student: { senses: [{ pos: 'n.', glossZh: '学生' }] } }
  const findMore = form => more[form] ? { entryId: `w:${form}`, headword: form, kind: 'word', ...more[form] } : null
  const parts = { head: { book: '书本' }, tail: { like: '像……的', run: '由……经营的', team: '……队的', haired: '……头发的' }, except: ['book-run'] }
  const fixed = createWordGuess({ find: findMore, parts })
  const marks = word => fixed(word).parts.map(part => part.fixed ?? '').join('|')
  assert.equal(show(fixed('bird-like')), 'bird:part:鸟 like:part:像……的')
  assert.equal(marks('bird-like'), '|tail')
  assert.equal(marks('book-to-book'), 'head||', '同一个词在结尾没有固定义')
  assert.equal(marks('like-bird'), '|', '位置不对不套')
  assert.equal(show(fixed('book-run')), 'book:part:书 run:part:奔跑', 'except 里的词照词条')
  assert.equal(marks('book-run'), '|')
  assert.equal(marks('bird-haired'), '|tail', '没有词条的部件也能有固定义')
  assert.equal(marks('superteam'), '|', '前缀派生不套')

  const { readFile } = await import('node:fs/promises')
  const table = JSON.parse(await readFile(new URL('./otter-data/word-guess-judgments.json', import.meta.url), 'utf8'))
  const { head, tail, except } = table.parts
  for (const zh of [...Object.values(head), ...Object.values(tail)]) assert.ok(zh.trim())
  for (const word of except) {
    assert.ok(!table.block.includes(word), `${word} 已经不拆，不用再列`)
    assert.ok(Object.keys(head).some(text => word.startsWith(text)) || Object.keys(tail).some(text => word.endsWith(text)), `${word} 里没有要套的部件`)
  }
})
