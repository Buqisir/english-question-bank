// 义项资产表第二版（BUB-545）每张图的标签：有没有人、场景类别、画风。
// 第 006 批起，批次文件每张图直接写 draw.people 和 draw.sceneCategory（tagSource=batch）；
// 之前的图从批次的 people 字段、画面说明、替代文字里推（tagSource=inferred，只作参考，轮换图不能用推出来的标签）。

/** 有没有人：none 无人、hands 只有手、person 一个人、people 多人。 */
export const PEOPLE = ['none', 'hands', 'person', 'people']

/** 场景类别（同一义项的几张图要互不相同，见方案 4.3）。 */
export const SCENES = {
  school: '学校、教室',
  home: '家里',
  public: '店铺、餐馆、医院、图书馆、车站等室内公共场所',
  street: '街道、城市户外',
  nature: '公园、山、海、田野等自然户外',
  sport: '运动、操场、比赛',
  work: '办公室、工地、工厂、实验室',
  travel: '交通工具上、旅途中',
  'close-up': '物件特写或只画手，看不出地点',
}

/** 画风：图集 + 批次画风版本。和资产表排序用的 styleVersion 分开，不改主图挑选。 */
export function styleOf(image) {
  if (image.set === 'koboyo-full-v1') return 'koboyo-icon'
  if (image.set === 'eqb-original-svg-v1') return 'eqb-v1'
  if (image.set === 'eqb-original-svg-v2') return image.styleVersion === 3 ? 'eqb-v3' : 'eqb-v2'
  return 'unknown'
}

const RULES = [
  // 先看明显的特写，再看地点。顺序有意义：先命中的算。
  ['close-up', /\b(close[- ]?up|close view|only (?:a |the |two )?hands?|hands? only|on a (?:desk|table)top|still life|no people)\b|特写|只画手|一只手|双手|桌面上/i],
  ['sport', /\b(football|basketball|soccer|tennis|badminton|race|runner|running track|stadium|gym|playground|match|athlete|swimming pool|sports?)\b|操场|比赛|跑道|球场|运动/i],
  ['school', /\b(class(?:room)?|school|teacher|student'?s? desk|blackboard|whiteboard|lecture|exam|campus|homework|desk)\b|教室|学校|老师|黑板|课堂|考试|作业/i],
  ['work', /\b(office|factory|lab(?:oratory)?|construction|workshop|worker|meeting room|computer screen|colleagues?|boss)\b|办公室|工厂|实验室|工地|会议/i],
  ['travel', /\b(train|bus|plane|airport|airplane|subway|car seat|boat|ship|luggage|suitcase|journey|trip|flight)\b|火车|公交|飞机|机场|地铁|行李|旅行/i],
  ['public', /\b(shop|store|supermarket|restaurant|cafe|caf[ée]|hospital|clinic|library|museum|station|counter|cinema|theater|theatre|bank|post office|market|gallery|exhibition|hall|waiting room|hotel)\b|商店|超市|餐馆|饭店|医院|图书馆|博物馆|车站|柜台|银行/i],
  ['home', /\b(home|living room|kitchen|bedroom|sofa|couch|bathroom|doorway|door|apartment|dining table|family|mother|father|parents?|grandma|grandpa|bed|window|table)\b|家里|客厅|厨房|卧室|沙发|家人/i],
  ['nature', /\b(park|mountain|hill|sea|beach|river|lake|forest|field|farm|garden|tree|sky|sun|rain|snow|plains?|horizon|island|desert)\b|公园|山|海|河|湖|森林|田野|农场|花园|树|天空|下雨|雪/i],
  ['street', /\b(street|road|city|crosswalk|sidewalk|town|traffic|highway|building|square)\b|街|马路|城市|路口|小镇|广场/i],
]

export function inferScene(text) {
  if (!text) return null
  for (const [scene, pattern] of RULES) if (pattern.test(text)) return scene
  return null
}

export function inferPeople(text) {
  if (!text) return null
  if (/\bno (?:people|person|faces)\b|\bnobody\b|\bempty\b|无人|没有人/i.test(text)) return /\bhands?\b|手/.test(text) ? 'hands' : 'none'
  if (/\bonly (?:a |the |two )?hands?\b|\bhands? only\b|只画手|一只手|双手/i.test(text)) return 'hands'
  if (/\b(two|three|four|several|group|crowd|classmates|students|people|friends|family|couple|team|they)\b|们|人群|几个|两个人|三个/i.test(text)) return 'people'
  if (/\b(a|one|the)\s+(boy|girl|man|woman|student|teacher|person|child|kid|worker|clerk|doctor)\b|\b(he|she)\b|男孩|女孩|男人|女人|学生|老师|他|她/i.test(text)) return 'person'
  return null
}

/** 批次写了就用批次的（batch），没写就推（inferred），推不出来为 null。 */
export function tagImage({ people, sceneCategory, texts }) {
  const joined = texts.filter(Boolean).join(' ')
  const fromBatch = PEOPLE.includes(people) && Object.hasOwn(SCENES, sceneCategory)
  return {
    people: PEOPLE.includes(people) ? people : inferPeople(joined),
    scene: Object.hasOwn(SCENES, sceneCategory) ? sceneCategory : inferScene(joined),
    tagSource: fromBatch ? 'batch' : 'inferred',
  }
}
