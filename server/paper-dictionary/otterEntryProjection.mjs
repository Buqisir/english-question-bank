// 主线程这边：把已载好的词典（runtime.otterDictionary()）投影成 worker 要的词条元数据字节，以及 worker 方法的分类。
// 这里不载计算模块（otterInsightsEngine.mjs 只在 worker 里用）。

// 不需要词条元数据的方法（不调 metaOf）。worker 在元数据加载期间只先答这些；要元数据的方法放进来会在加载的让出点里
// 等同一次加载，转圈。给方法加上元数据依赖时，记得从这里拿掉。
// 搭配、完形同组只查预算结果（内存里，启动时读文件），也不要元数据。
// senseQueuePaper（判义队列单卷清单）、senseQueueStale（总表的重判处数）用的是另送的义项投影（'senses' 消息），也不要元数据。
// 读路径切换的三处（otterSummary、otterBoard、otterPassages）和卷面点词的 otterAt、听力原文点词的 nameNear 只读底座，也不要元数据。
export const NO_META_OPS = new Set(['heard', 'stats', 'collocations', 'coOptions', 'precomputeStatus', 'senseQueuePaper', 'senseQueueStale',
  'otterSummary', 'otterBoard', 'otterPassages', 'otterAt', 'nameNear', 'bandsCached'])
// 要跑很久的方法（全库），worker 里排在小请求后面，跑的时候让出给小请求。
export const LONG_OPS = new Set(['bands', 'precompute'])
// 点词要等的几个，每个一两毫秒：worker 里插队先答（BUB-765）。
export const CLICK_OPS = new Set(['otterAt', 'nameNear', 'otterSummary'])

// 单词词条里写成义项的短语（「短语 空调（air conditioning）」）的英文部分（和 loadEntryMetaAsync 同一条正则）。
const senseEnglish = glossZh => [...String(glossZh ?? '').matchAll(/[（(]([A-Za-z][A-Za-z '’/-]+)[）)]/gu)].map(match => match[1])

/** 派生、合成词条拆出来各部分的词条号（词缀没有词条号，不算）；不是这两类的为 null。词汇报告据此看能不能拆到基础词。 */
export function wordPartsOf({ indexTier, morphology, derivedFrom }) {
  if (indexTier !== 'derived' && indexTier !== 'compound') return null
  const parts = (morphology?.parts ?? []).filter(part => ['base', 'part'].includes(part.kind) || part.entryId).map(part => part.entryId ?? '')
  return parts.length ? parts : derivedFrom ? [derivedFrom] : null
}

/**
 * 词条投影（规划线程定 C，BUB-491 之后）：主线程已经异步载好词典，从那一份里取 worker 要的字段，编成 JSON 字节交给 worker
 * （transfer），worker 不再自己读词条目录（生产 169 MB、冷盘十几秒）。
 * 每条：[entryId, kind, headword, variants, lists, yiwuLists, forms[[form, tags]], 首义项词性, 义项里的英文短语, curriculumRoot, indexTier(, wordParts)]。
 * wordParts（拆出来各部分的词条号，词汇报告看派生合成用）只在 indexTier 为 derived / compound 时才放。
 * 分片做（每 sliceMs 让出一次），主线程不卡。真实词典 6218 条：35 ms、最长一片 9 ms、749 KB。
 */
export async function entryProjectionOf(otter, { sliceMs = 5, pause = () => new Promise(resolve => setImmediate(resolve)), stats = {} } = {}) {
  const started = performance.now()
  const senses = otter.senseEntries ?? new Map()
  const list = otter.listEntries()
  const parts = []
  let sliceStart = performance.now()
  let worstSlice = 0
  for (const entry of list) {
    const senseList = senses.get(entry.entryId)?.senses ?? []
    parts.push(JSON.stringify([entry.entryId, entry.kind ?? 'word', entry.headword, entry.variants ?? [], entry.lists ?? [], entry.yiwuLists ?? [],
      (entry.forms ?? []).map(({ form, tags }) => [form, tags ?? []]), senseList[0]?.pos ?? null, senseList.flatMap(sense => senseEnglish(sense.glossZh)), entry.curriculumRoot === true,
      entry.indexTier ?? null, ...(entry.wordParts ? [entry.wordParts] : [])]))
    if (performance.now() - sliceStart >= sliceMs) {
      worstSlice = Math.max(worstSlice, performance.now() - sliceStart)
      await pause()
      sliceStart = performance.now()
    }
  }
  const bytes = Buffer.from(`[${parts.join(',')}]`, 'utf8')
  worstSlice = Math.max(worstSlice, performance.now() - sliceStart)
  Object.assign(stats, { ms: Math.round(performance.now() - started), worstSliceMs: Math.round(worstSlice), entries: list.length, bytes: bytes.length })
  return bytes
}

/**
 * 义项投影：[entryId, kind, headword, [[senseId, pos, glossZh, folded(, form(, formAlts))], ...]] 的 JSON 字节（form、formAlts 只在有时才放）。主线程分片编（每 sliceMs 让出一次）。
 * 和 senseEntryOf 的字段一一对应（值原样放，null 还是 null），worker 里还原成同样的 Map（senseEntriesFromProjection）。
 */
export async function senseProjectionOf(senseEntries, { sliceMs = 5, pause = () => new Promise(resolve => setImmediate(resolve)), stats = {} } = {}) {
  const started = performance.now()
  const parts = []
  let sliceStart = performance.now()
  let worstSlice = 0
  for (const entry of senseEntries.values()) {
    parts.push(JSON.stringify([entry.entryId, entry.kind, entry.headword,
      entry.senses.map(sense => [sense.senseId, sense.pos, sense.glossZh, sense.folded ? 1 : 0,
        ...(sense.form ? [sense.form, ...(sense.formAlts ? [sense.formAlts] : [])] : [])])]))
    if (performance.now() - sliceStart >= sliceMs) {
      worstSlice = Math.max(worstSlice, performance.now() - sliceStart)
      await pause()
      sliceStart = performance.now()
    }
  }
  const bytes = Buffer.from(`[${parts.join(',')}]`, 'utf8')
  worstSlice = Math.max(worstSlice, performance.now() - sliceStart)
  Object.assign(stats, { entries: parts.length, bytes: bytes.length, ms: Math.round(performance.now() - started), worstSliceMs: Math.round(worstSlice) })
  return bytes
}

export function senseEntriesFromProjection(bytes) {
  const map = new Map()
  for (const [entryId, kind, headword, senses] of JSON.parse(Buffer.from(bytes).toString('utf8'))) {
    // headword 缺失时 JSON 里是 null，还原成 undefined（原来序列化时这个字段不出现）。
    map.set(entryId, { entryId, kind, headword: headword ?? undefined, senses: senses.map(([senseId, pos, glossZh, folded, form, formAlts]) =>
      ({ senseId, pos, glossZh, folded: Boolean(folded), ...(form ? { form } : {}), ...(formAlts ? { formAlts } : {}) })) })
  }
  return map
}
