// Original, fictional passages and groups authored for this evaluation.
// These names describe query dimensions, not real exam content.
const papers = {
  n25: [2025, 6, '2025 新课标Ⅰ'],
  b25: [2025, 6, '2025 新课标Ⅱ'],
  z25: [2025, 1, '2025 浙江卷'],
  z26: [2026, 1, '2026 浙江卷'],
  n23: [2023, 6, '2023 新课标Ⅱ'],
  e21: [2021, 1, '2021 八省联考'],
  n20: [2020, 7, '2020 新高考Ⅰ'],
  z20: [2020, 1, '2020 浙江卷'],
}
const relative = 'grammar-fill.no-hint.conjunction.relative-clause'
const nonFinite = 'grammar-fill.given.verb.non-finite'
const detail = 'detail'
const invite = 'writing.invitation'
const anchors = [
  ['n25-a', 'n25', 'reading.a', 'practical', 284, [], { [detail]: 2 }, '河畔骑行公益活动报名', 'Join the Riverside Ride on Sunday. Volunteers repair bicycles and provide water. A guide demonstrates safe cycling at each stop.'],
  ['n25-b', 'n25', 'reading.b', 'exposition', 317, ['科学与技术'], {}, 'AI 识别鸟鸣的工作方式', 'An AI model listens to bird calls. Machine learning can identify a species without recording a person.'],
  ['n25-c', 'n25', 'reading.c', 'exposition', 303, ['人与自然-环境保护-人与环境'], { inference: 1 }, '河流与海岸的微塑料监测', 'Scientists track microplastics along the river. Small plastic fragments travel downstream. Some particles settle in coastal sand.'],
  ['n25-seven', 'n25', 'seven-choices', 'exposition', 252, [], { 'seven-choices.position.paragraph-start': 2, 'seven-choices.role.bridge': 1 }, '整理博物馆观展路线', 'Plan your museum visit. Draw a route before entering the gallery and leave time for a sketch.'],
  ['n25-cloze', 'n25', 'cloze', 'narrative', 240, ['环境保护', '人与社会-社会服务与人际沟通-志愿服务'], { 'cloze.signature.verb.action-sequence': 2 }, '志愿者清理海滩', 'A volunteer picked up a plastic bottle. She sorted the beach litter with her classmates. They weighed each bag before returning home.'],
  ['n25-grammar', 'n25', 'grammar-fill', 'exposition', 221, [], { [relative]: 3, [nonFinite]: 1 }, '风筝制作与飞行原理', 'The kite that Mei made rises gently. Its tail is trimmed to keep it steady.'],
  ['n25-invite', 'n25', 'writing.practical', 'practical', null, [], { [invite]: 1 }, '邀请交换生参加读书会', 'Write an invitation to a visiting student for a book club. Explain when the club meets.'],
  ['n25-story', 'n25', 'writing.continuation', 'narrative', 284, [], {}, '暴雨中找回失狗', 'A storm washed away the old footbridge. Lina waited for the dog near the lantern.'],
  ['n25-short', 'n25', 'listening.short', null, null, [], {}, '', '', ['机场登机口变更', '交通出行']],
  ['n25-long', 'n25', 'listening.long', null, null, [], {}, '', '', ['博物馆讲解及导览路线', '文化习俗']],
  ['b25-c', 'b25', 'reading.c', 'exposition', 332, ['环境保护'], {}, '气候变化与城市绿荫', 'Climate change makes summers warmer. Planting shade trees can cool nearby streets.'],
  ['b25-grammar', 'b25', 'grammar-fill', 'exposition', 207, [], { [relative]: 1, [nonFinite]: 2 }, '照相机的由来', 'Having built a camera, the inventor used a mirror to focus the light.'],
  ['z25-a', 'z25', 'reading.a', 'practical', 292, [], { [detail]: 2 }, '社区图书馆预约说明', 'Reserve a study room at the public library. A room is available before noon.'],
  ['z25-grammar', 'z25', 'grammar-fill', 'narrative', 198, [], { [nonFinite]: 2 }, '学生在旧剧院排练', 'The actors, rehearsing in the yard, stopped to listen to a bell.'],
  ['z26-a', 'z26', 'reading.a', 'narrative', 305, [], {}, '面包师学徒的第一个夜班', 'A baker showed her apprentice how to shape bread. The oven glowed after midnight.'],
  ['z26-grammar', 'z26', 'grammar-fill', 'exposition', 213, [], { [nonFinite]: 3 }, '高山气象观测站', 'Located above a cloud, the station collects readings. Climbing early helps visitors avoid snow.'],
  ['z26-cont', 'z26', 'writing.continuation', 'narrative', 334, [], {}, '山间小屋互助故事', 'Two hikers reached a hut. They shared a lantern and waited for a rescue party.'],
  ['n23-c', 'n23', 'reading.c', 'argumentative', 325, ['科学与技术'], {}, '学校是否应该提供平板电脑', 'Tablets can give pupils a wider choice of books, although handwritten notes still have value.'],
  ['n23-seven', 'n23', 'seven-choices', 'exposition', 272, [], { 'seven-choices.cohesion.grammatical.referential-cohesion': 1 }, '学习计划中设置提醒', 'Write tasks on a small card. Keep it beside the desk so that each reminder remains visible.'],
  ['e21-g', 'e21', 'grammar-fill', 'narrative', 210, [], { [nonFinite]: 3, [relative]: 1 }, '乡间火车站的访客', 'Walking to the station, the visitors saw a bench made of wood. They stopped to read a sign.'],
  ['n20-c', 'n20', 'reading.c', 'news', 254, [], {}, '新建室内游泳池', 'A swimming pool opened by the station. On its first day, staff taught families to use the lockers.'],
  ['z20-long', 'z20', 'listening.long', null, null, [], {}, '', '', ['旅馆预订和房间改期', '交通出行']],
  ['z20-a', 'z20', 'reading.a', 'news', 301, [], {}, '旧灯塔修复新闻', 'The old lighthouse reopened on Monday. A group of workers repaired its narrow steps.'],
]

const knownTypes = new Map([
  ['reading', 'reading'], ['seven-choices', 'seven-choices'], ['cloze', 'cloze'],
  ['grammar-fill', 'grammar-fill'], ['writing', 'writing'], ['listening', 'listening'],
])

export const authoredDocuments = anchors.map(([id, paperId, slot, genre, wordCount, topics, facetCounts, summary, body, audio]) => {
  const [year, month, paperName] = papers[paperId]
  return {
    id, paperId, paperName, year, month, type: knownTypes.get(slot.split('.')[0]), slot, genre, wordCount,
    topics, facetCounts, summary, body,
    questions: id === 'n25-c' ? ['What reaches the shore?', 'A. Small particles', 'B. Heavy stones'] : [],
    listening: audio ? [{ summary: audio[0], topics: audio.slice(1) }] : [],
  }
})

const subjects = ['a miller', 'a surveyor', 'a clerk', 'a gardener', 'a carpenter', 'a potter', 'a shoemaker', 'a tailor', 'a shepherd', 'an astronomer', 'a courier']
const places = ['a courtyard', 'a cellar', 'a hillside', 'a market', 'a workshop', 'an orchard', 'a passageway', 'a barn', 'a dock', 'a ridge', 'a porch', 'a tower', 'a meadow']
const tools = ['a ruler', 'a mallet', 'a brush', 'a spade', 'a compass', 'a wheel', 'a spool', 'a lens', 'a quill', 'a needle', 'a ladder', 'a funnel', 'a bucket', 'a rope', 'a key', 'a basin', 'a sheet']
const objects = ['grain', 'cloth', 'wax', 'clay', 'glass', 'leather', 'chalk', 'copper', 'wool', 'ink', 'hemp', 'slate', 'sand', 'silk', 'dye', 'salt', 'flour', 'thread', 'wood']
const templates = [
  (subject, place, tool, object) => `At ${place}, ${subject} found ${tool}. Before leaving, the worker checked whether the ${object} had dried.`,
  (subject, place, tool, object) => `The work started beside ${place}. There ${subject} prepared ${object} and kept ${tool} in reach.`,
  (subject, place, tool, object) => `Later, ${subject} visited ${place}. Handling the ${object} took patience, even with ${tool}.`,
  (subject, place, tool, object) => `The next morning, ${subject} returned to ${place} with ${tool} and a small supply of ${object}.`,
]

export function makeCorpus(size) {
  if (!Number.isInteger(size) || size < authoredDocuments.length) throw new RangeError('Corpus must include all authored groups')
  const synthetic = []
  for (let index = 0; index < size - authoredDocuments.length; index++) {
    const type = ['reading', 'cloze', 'seven-choices', 'grammar-fill', 'writing', 'listening'][index % 6]
    const slot = {
      reading: ['reading.a', 'reading.b', 'reading.c', 'reading.d'][index % 4],
      writing: 'writing.practical', listening: 'listening.long',
    }[type] ?? type
    const targetLength = 145 + (index * 37) % 246
    const sentences = Array.from({ length: Math.round(targetLength / 21) }, (_, part) => {
      const ingredients = [subjects, places, tools, objects].map((bank, bankIndex) =>
        bank[(Math.floor(index / (bankIndex + 1)) + index * (7 + bankIndex) + part * (bankIndex + 3)) % bank.length])
      return templates[(index + part) % templates.length](...ingredients)
    })
    const encoded = String(index).padStart(4, '0')
    const body = `Workshop record ${encoded}. ${sentences.join(' ')}`
    synthetic.push({
      id: `synthetic-${encoded}`, paperId: `sample-${Math.floor(index / 11)}`, paperName: '离线扩容夹具',
      year: 2010 + index % 10, month: index % 3 === 0 ? 1 : 6, type, slot,
      genre: index % 2 ? 'narrative' : 'exposition', wordCount: body.split(/\s+/u).length,
      topics: [], facetCounts: {}, summary: '合成作坊短文', body,
      questions: ['Which material did the worker prepare?', 'A. Cloth', 'B. Wax'],
    })
  }
  return [...authoredDocuments, ...synthetic]
}
