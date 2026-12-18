// 自编样本（不用真题原文）。结构照讲义样张：标题、正文段、知识框（面板套 3 张小卡）、例题卡、易错提醒、
// 表格、两栏容器、书写线、答案页。三个长度按「节」数控制，节数在 bench/calibrate 里校准到 4/12/20 页。
const ZH = [
  '非谓语动词在句中不能单独作谓语，它要依附在一个真正的谓语动词上，所以先找谓语，再看空格和谓语的关系。',
  '判断用 doing 还是 done，关键看逻辑主语和这个动作之间是主动关系还是被动关系，而不是看时间先后。',
  '如果动作发生在谓语动作之前，并且要强调先后，就用 having done；只强调主动关系时，doing 也可以。',
  '表示目的、将来或者一次性的具体动作，多用不定式 to do；表示经常性、抽象的动作，多用动名词。',
  '做语法填空时，先读整句，圈出谓语动词和连词；一个句子里如果已经有谓语又没有连词，空格处多半填非谓语。',
  '注意固定搭配：look forward to、be used to、devote oneself to 里的 to 都是介词，后面接动名词。',
  '感官动词和使役动词后面的宾语补足语，主动用省略 to 的不定式或 doing，被动用 done，变成被动语态时要把 to 还回来。',
  '独立主格结构有自己的逻辑主语，它和句子主语不是同一个人或物，常用来表示原因、时间或伴随。',
  '写作中适当使用非谓语动词，可以把两个简单句合成一个复杂句，让行文更紧凑，但不要为了用而用。',
  '阅读理解里遇到长难句，先把非谓语短语括起来，主干就清楚了，再回头看括号里的部分修饰谁。',
]
const EN = [
  '<en>Seen from the hill, the town looks like a sleeping cat.</en>',
  '<en>Having finished the report, she went out for a walk.</en>',
  '<en>The man standing at the gate is our new coach.</en>',
  '<en>We stopped to take a photo of the old bridge.</en>',
  '<en>Given more time, they would have done better.</en>',
  '<en>He spent the whole afternoon repairing his bike.</en>',
]
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32 } }
function para(r, n) {
  const out = []
  for (let i = 0; i < n; i += 1) {
    out.push(ZH[Math.floor(r() * ZH.length)])
    if (r() < 0.45) out.push('例如：' + EN[Math.floor(r() * EN.length)])
  }
  return out.join('').replace(/<en>(.+?)<\/en>/g, '<span lang="en">$1</span>').replace(/(doing|done|having done|to do)(?![^<]*<\/span>)/, '<b>$1</b>')
}

// 每一「节」大约 0.8 页
function section(r, i, idSeq) {
  const id = () => `b${idSeq.n++}`
  const blocks = [
    { id: id(), type: 'heading', level: 2, text: `第 ${i + 1} 节　非谓语动词的用法（${i + 1}）` },
    { id: id(), type: 'text', paras: [para(r, 3), para(r, 2)] },
    { id: id(), type: 'knowledge', title: '知识框　三种形式怎么选', cards: [
      { title: 'to do', body: '目的、将来、一次性的动作。' },
      { title: 'doing', body: '主动、同时、经常性的动作。' },
      { title: 'done', body: '被动、完成，和先后无关。' } ] },
    { id: id(), type: 'example', stem: `例 ${i + 1}　<span lang="en">The book, ______ (write) in 1990, is still popular among teenagers.</span>`,
      analysis: '解析：book 和 write 是被动关系，且句中已有谓语 is，空格处作后置定语，填 written。' },
    { id: id(), type: 'text', paras: [para(r, 2)] },
  ]
  const k = i % 4
  if (k === 0) blocks.push({ id: id(), type: 'table', head: ['形式', '主动/被动', '时间', '例子'], rows: [
    ['to do', '主动', '将来', 'to visit'], ['to be done', '被动', '将来', 'to be visited'], ['doing', '主动', '同时', 'visiting'], ['done', '被动', '完成', 'visited'] ] })
  if (k === 1) blocks.push({ id: id(), type: 'twocol', left: para(r, 2), right: para(r, 2) })
  if (k === 2) blocks.push({ id: id(), type: 'warn', text: '易错提醒　' + para(r, 1) })
  if (k === 3) blocks.push({ id: id(), type: 'lines', n: 5 })
  return blocks
}

export const SECTIONS = { 4: 4, 12: 15, 20: 21 }

export function makeSample(pages = 4) {
  const r = rng(20261218 + pages)
  const idSeq = { n: 1 }
  const n = SECTIONS[pages] ?? pages
  const blocks = [{ id: `b${idSeq.n++}`, type: 'heading', level: 1, text: `讲义台分页小试样本（约 ${pages} 页）` }]
  for (let i = 0; i < n; i += 1) {
    blocks.push(...section(r, i, idSeq))
    // 20 页样本里放 2 个超过一页的长正文块
    if (pages === 20 && (i === 5 || i === 14)) {
      blocks.push({ id: `b${idSeq.n++}`, type: 'text', long: true, paras: Array.from({ length: 14 }, () => para(r, 3)) })
    }
  }
  blocks.push({ id: `b${idSeq.n++}`, type: 'heading', level: 1, text: '答案与解析', pageBreak: true })
  for (let i = 0; i < n; i += 1) blocks.push({ id: `b${idSeq.n++}`, type: 'text', paras: [`例 ${i + 1}　written。` + para(r, 1)] })
  // 每个段落一个稳定 pid，三种做法共用，测量脚本靠它找位置
  let p = 1
  for (const b of blocks) if (b.paras) b.pids = b.paras.map(() => `p${p++}`)
  return blocks
}
