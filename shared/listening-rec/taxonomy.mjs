// 听力「再练同类」用到的两套标签（Spec「听力题本 · 听后训练与相似推荐 Spec v2」第一刀，Owner 2026-12-08「开干」）。
// 设问类型：英文题干规则分类 v3（10 类，留出集 85% 一致）。陷阱：错项陷阱 v2（8 类 + other）。
// 两套都离线标好、按卷上传；服务器读时不调 AI。

export const LISTENING_REC_LABELS_SCHEMA = 'listening-rec-labels-v1'
export const LISTENING_REC_LABELS_FILE = 'listening-rec-labels-v1.json'

export const STEM_TYPES = Object.freeze({
  main_idea: '主旨话题',
  relationship: '人物关系',
  place: '地点场景',
  time_number: '时间数字',
  attitude: '观点态度',
  intention: '意图建议',
  next_action: '下一步计划',
  reason: '原因',
  implication: '言外之意',
  detail: '细节事实',
})

export const TRAP_TYPES = Object.freeze({
  ting_ci_lian_xiang: '听词联想',
  zhang_guan_li_dai: '张冠李戴',
  fou_ding_zhuan_zhe: '否定转折',
  shu_zi_ji_suan: '数字计算',
  shi_tai_wei_fa_sheng: '时态错位',
  yi_pian_gai_quan: '以偏概全',
  cai_ce_ti_wen: '猜测或提问',
  ji_hua_bei_gai: '原计划被改',
  other: '其他',
})

// 「我的错题」里每类坑的 ⓘ 说明：这类错项长什么样、下次听的时候盯什么。
export const TRAP_HINTS = Object.freeze({
  ting_ci_lian_xiang: '选项里有录音里出现过的词或近音词，意思却不对。别见词就选，要听整句在说什么。',
  zhang_guan_li_dai: '选项内容录音里有，但说的是另一个人或另一件事。听的时候记住“谁、对什么”。',
  fou_ding_zhuan_zhe: '选项被录音明确否定或被 but、actually 推翻。听到否定和转折词，答案多在后面。',
  shu_zi_ji_suan: '选项是录音里的另一个数字或时间，或要算一下才对。边听边记下所有数字。',
  shi_tai_wei_fa_sheng: '选项是过去或以后的事，题目问的却是另一个时间。注意时态和 used to、will。',
  yi_pian_gai_quan: '题目问主旨或目的，选项只是顺带提到的细节。先想整段为什么说这些。',
  cai_ce_ti_wen: '选项只是有人猜测、提问或建议，不是最后的结论。听到最后确定的说法再选。',
  ji_hua_bei_gai: '选项是原来的安排，录音后面改了或取消了。听到 change、instead、cancel 要留意。',
  other: '这道题的错项不属于常见的几类坑，回到原文找答案依据。',
})

// 设问类型的 ⓘ 说明（BUB-468）：这类题问什么，带一个题干小例子。按 stemType.mjs 的实际规则写；
// 都不中的归「细节事实」。设问类型、陷阱、听写错因三张说明表都在这一个文件，键值形式，以后整表翻译。
export const STEM_TYPE_HINTS = Object.freeze({
  main_idea: '问整段主要在谈什么、说这段话为了什么。例：What are the speakers mainly talking about?',
  relationship: '问说话人是什么关系，或者是什么身份、做什么工作。例：What is the relationship between the speakers?',
  place: '问对话在哪里发生、要去哪儿。例：Where does the conversation probably take place?',
  time_number: '问时间、日期、价格、数量、多久，有时要听完再算一下。例：How much will the woman pay?',
  attitude: '问某人怎么看、有什么感受、喜欢哪个。例：What does the man think of the film?',
  intention: '问某人想要什么、建议或请对方做什么、为什么打来电话。例：What does the woman suggest the man do?',
  next_action: '问接下来要做什么、打算或决定做什么。例：What will the man do next?',
  reason: '问为什么、是什么引起的。例：Why is the woman late?',
  implication: '问话里的意思、能推出什么，录音里不直接说。例：What does the man mean?',
  detail: '不属于上面几类的事实细节，录音里一般直接说到。例：What did the woman buy?',
})

// 听写错因的 ⓘ 说明（dictation.mjs 原样转出，老的引用不用改）。
export const DICTATION_CAUSE_HINTS = Object.freeze({
  sound: '漏的是本来认识的词，多半是连读、弱读或语速让它听不出来。看原文再听这一句，留意漏掉的地方，可以放慢再听。',
  vocabulary: '漏的词里有你不认识或超出高考词表的词。先弄懂这个词，再回来听这一句。',
  synonym: '这句你都听写对了，但题还是错了：录音和正确选项用的是不同说法。对照原句和正确选项，找出它们怎么换了说法。',
})

// 听写结果里漏词的四类各是什么（「怎么算的？」ⓘ 里用）。
export const DICTATION_WORD_KIND_HINTS = Object.freeze({
  function: 'a、the、to、of、and 这类小词，常读得又轻又短',
  number: '数字、时间、价格',
  proper: '人名、地名这类专有名词',
  content: '名词、动词、形容词等有实际意思的词',
})

// 听写两种方式（「两种听写有什么不同？」ⓘ）。挖哪几个空见 dictation.mjs dictationBlanks。
export const DICTATION_MODE_HINTS = Object.freeze({
  blanks: '只填 2 到 4 个空，挑的是数字、人名地名和长词这些最容易漏的。',
  sentence: '听到什么写什么，整句写下来。大意能听懂以后用它找漏掉的小词。',
})

// 听词联想占全部错项一半以上，同陷阱时只算半分，不然它会盖过设问类型和话题。
export const TRAP_WEIGHTS = Object.freeze({ ting_ci_lian_xiang: 0.5, other: 0 })

// weak：最弱格加分的上限（弱度 1 时），比话题小、比语速大：同类里先推弱项，不压过「同类」本身（底座 A，2026-12-10）。
export const SCORE = Object.freeze({ stemType: 3, trap: 2, topic: 1.5, rate: 0.5, weak: 1, rateTolerance: 0.15 })
