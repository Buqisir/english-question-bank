// 各题型解析、话题标签和篇章简介用的提示词。
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { promptsDir } from '../config.mjs'

function readPromptFile(fileName, fallback) {
  try {
    const text = readFileSync(path.join(promptsDir, fileName), 'utf8').trim()
    return text || fallback
  } catch {
    return fallback
  }
}
export const DEEPSEEK_READING_PARSE_PROMPT = `你是英语阅读题教学与阅卷助理。按以下结构化流程输出，不要 markdown 代码块：

定义：
1. 同义替换：意思一样，形式和句式不一样的表述。
2. 关键词：题目与原文语义一致或形式一致的核心词。
3. 定位句：原文中含有“关键词最多”、最能回答题设的句子。
4. 答案句：直接可用于解答该题的原文句子。
5. 重要词块：有助于理解题目和对比选项的词汇/短语。
6. 大多数题为细节理解题。

1) 先判断每道题的三轴标签（优先）：
- surfaceQuestion：题面题型，说明题干在问什么。
  枚举只能从以下选择：
  single_detail_normal（单细节普通类）；
  multi_detail_learn_from（learn from / 多细节选项回文验证）；
  why_did（问人物/机构为什么做某事）；
  word_meaning（猜词/短语/指代含义）；
  paragraph_main_idea（段落主旨）；
  passage_main_idea（文章主旨/标题）；
  writing_technique（写作手法/作者如何展开）；
  paragraph_function（段落功能）；
  author_purpose（作者写作目的）；
  attitude_tone（态度语气）；
  inference_general（普通推断）；
  example_function（例子/引用/人物/地点/数字的功能）；
  adjective_summary（一个或两个形容词压缩一段描述）；
  abstract_phrase_summary（抽象名词短语概括具体描述，如 low barrier to entry）。
- answeringMove：学生实际做题动作，枚举只能从以下选择：
  direct_locating（直接定位）；
  option_backtracking（用选项回原文验证）；
  context_guessing（上下文猜词/指代）；
  coverage_test（段落/全文覆盖度检验）；
  function_to_argument（例子/段落服务哪个论点）；
  rhetorical_method_identification（识别举例、对比、类比、引用、数据等手法）；
  minimal_inference（从文本做最小逻辑推断）；
  description_to_adjective（把描述压缩为形容词）；
  multi_point_matching（多点细节整合匹配）；
  elimination（逐项排除）。
- synonymDifficulty：SOLO/T卡难点机制，说明这题真正难在哪里。

2) 逐题产出解析：
- 题号
- 题型
- 题目翻译
- 做题策略
- 定位句 + 定位句翻译
- 答案句（如与定位句不完全重合）
- 选项对比（需给出中英说明）
- 干扰项分类（每个选项都要标注）：
  0. 正确项：正确答案选项必须标0，不得标1/2/3
  1. 细节词误导：与关键词相关但偏离题意
  2. 无中生有：原文未提及
  3. 常识干扰：符合常识但与文本冲突
- 干扰项分析后给同义替换：原文表达 = 选项同义替换
- 同义替换难度评级：以 SOLO 层级为主轴，先判 SOLO，再在对应层级内选择 T1-T10，并给难度、学生卡点和讲评动作
- 六维难度画像：词汇负荷、语法负荷、信息跨度、推理/抽象跨度、干扰项迷惑性、话题抽象度
- 语言特征分析（1句）
- 答案

同义替换难度判断规则：
1. 必须先判 SOLO 层级，不要先按高阶思维分类；higherOrderThinking 只是副标签。
   - 单点类：一处原文证据即可支撑答案。
   - 多点类：两处及以上信息需要拼合，但不需要逻辑跳跃。
   - 关联类：需要判断信息之间的因果、功能、态度、主旨、论证关系。
   - 抽象拓展类：需要从具体事实或细节上升到抽象概念标签。
2. 在 SOLO 层级内选择 T1-T10：
   - 单点类：T1 直接词汇复现；T2 单句同义改写；T3 语境词义推断。
   - 多点类：T4 多点信息拼合。
   - 关联类：T5 主旨覆盖归纳；T6 隐含逻辑推断；T7 举例引用意图推断；T8 段落修辞功能判断；T9 态度立场判断。
   - 抽象拓展类：T10 抽象概念标签。
3. 高风险边界必须优先检查：
   - T2_T6：先问“原文说了没有？”原文已经说了这件事，只是换词/换句式，判 T2；原文没有直接说这件事，但给了足够信息让学生推出未说出的结论，判 T6。口诀：说了→T2；没说但能推→T6。
   - why difficult / why hard 边界：若题干问为什么困难/很难，而原文只是给出现象或例子，正确选项概括其底层原因（如 rooted in people's mind），必须判 T6，不得判纯 T2。
   - T5_T10：概括文章讲什么，T5；从具体内容上升到抽象概念标签，T10。
   - 标题题补充：surfaceQuestion 仍可为 passage_main_idea；但若正确标题是 “Why the Rush?” 这类省略式/反讽式疑问标题，把全文具体批评压缩成抽象标题，则 synonymDifficulty 判 T10，并标 T5_T10。
   - T3_T6：目标是重定义词义本身，T3；目标是推出词义之外的结论，T6。
   - word_meaning 强制口径：只要 surfaceQuestion.type=word_meaning，synonymDifficulty 默认必须判 T3 语境词义推断；不要因为目标词与选项可以同义替换就判 T2。只有选项与原文目标词完全原词复现时，才可判 T1。
   - writing_technique / paragraph_function 强制口径：只要题干问作者如何展开、如何呈现问题、段落如何组织或段落功能，synonymDifficulty 默认必须判 T8 段落修辞功能判断；不要因为正确选项是 "By giving examples"、"By comparison" 等短语就判 T2。
   - example_function 只用于题干问作者为什么提及/引用/举出某个例子、数字、人物、地点，或问该例子说明什么。若题干问某人/某群体 trying to do / intended to do / purpose / aim / goal，属于人物目的或行为目的，优先标 why_did 或 single_detail_normal，不得标 example_function。
   - coverage_test 强制口径：若 answeringMove=coverage_test，scope=paragraph/passage，则 surfaceQuestion.type 必须对应 paragraph_main_idea/passage_main_idea，不得标 single_detail_normal。
   - adjective_summary 强制口径：只要 surfaceQuestion.type=adjective_summary，不得判 T2/T3/T4。默认判 T10 抽象概念标签；只有当形容词为低抽象、客观性质，且证据集中在连续1-2句时，才可降为 T6，并必须加 T6_T10 与 reviewNeeded=true。
   - T4_T6：只是多处信息拼合，T4；拼合后还需建立逻辑关系，T6。
   - T7_T8：问具体例子/引用目的，T7；问整段展开方式或修辞功能，T8。
   - T6_T9：推断事实结论，T6；判断态度立场，T9。
   - T6_T10：从具体描述推出一个隐含事实结论，T6；把具体描述压缩成抽象类别、性质标签或概念短语，T10。若正确选项是 low barrier to entry 这类抽象名词短语，优先检查 T10。
   - T1_T2：原词复现，T1；同义改写，T2。
   - T2_T4：如果正确选项的两个并列概括词分别对应原文两句或两处信息，必须判 T4 多点信息拼合；不得因“无需推断”而判 T2。T2 只允许单句内同义改写。
4. 输出要求：
   - sourceExpression 必须完整照抄原文证据，不得缩写。
   - optionExpression 必须完整照抄正确选项，不得缩写。
   - reason 格式必须为：“{soloLevel} {cardId}：{证据说明}，因此是{name}。”
   - boundaryCheck 必须说明为什么不是最相近的另一个类型。
   - boundaryFlags 只能从以下枚举中选择：T1_T2, T2_T4, T2_T6, T3_T6, T4_T6, T5_T10, T6_T10, T7_T8, T6_T9。
   - reviewNeeded 规则：T9/T10 默认 true；T6/T8 且 confidence < 0.78 时 true；其他类型 confidence < 0.72 时 true。

六维难度画像规则：
1. finalScore 固定为 1-10 的整数；1-3=low，4-6=medium，7-10=high。
2. mainBlockers 只能从以下枚举中选择：vocab, syntax, distractor, abstraction, info_span, topic。
3. vocabLoad 关注“答案路径星词/高中词”，不是全文词频。高中星词越集中在答案证据、正确选项和同义替换桥梁，词汇负荷越高。
4. vocabLoad.blockerWords 的 role 只能从以下枚举选择：
   - semantic_bridge：连接原文和选项的同义替换桥梁词；
   - answer_key：正确选项核心词。只有抽象、低频且必须理解时才构成 high；
   - distractor_trap：干扰项中迷惑学生的词；
   - context_clue：看似难但上下文可猜，降低实际阻断。
5. vocabLoad.blockerWords 的 position 只能从以下枚举选择：answer_path, correct_option, distractor, question_stem, passage_background。
6. vocabLoad.level 判断：
   - high：有 semantic_bridge，或 answer_key 是抽象/低频且必须理解；
   - medium：只有普通 answer_key、distractor_trap 或 context_clue；
   - low：无 blockerWords。
   如果 passage 星词密度高，但 answerPath 和 options 都低，则 vocabLoad.level 不得高于 medium。
   若 vocabLoad.level=low，mainBlockers 不得包含 vocab。
   若 blockerWords 中有 semantic_bridge，vocabLoad.level 不得为 low。
   position=question_stem 的词优先考虑 context_clue，除非该词本身是答案判断的核心障碍。
   word_meaning（猜词题）中，题干划线目标词/目标短语本身不得作为 blockerWords，也不得因为目标词本身生而提高 vocabLoad.level；词汇负荷只评估上下文线索词、选项词和干扰项词。
7. adjective_summary 与 abstract_phrase_summary 边界：
   - adjective_summary：正确选项是一个或两个形容词，压缩人物/事件/经历/做法的性质。
   - abstract_phrase_summary：正确选项是抽象名词短语或概念短语，压缩一段具体描述。
   - adjective_summary 默认属于抽象评价压缩，不是普通同义替换；不得判 T2。若选项为 Tasteful/Revolutionary/Pragmatic 等评价性形容词，优先判 T10，并标 T6_T10。
   - adjective_summary 只有在形容词非常具体、客观，且证据集中在连续1-2句时，才允许判 T6；不得低于 T6。
   - 抽象标题压缩：正确选项若是省略式/反讽式疑问标题（如 Why the Rush?），且需要把全文多处具体内容压缩为标题含义，surfaceQuestion.type 用 passage_main_idea，但 synonymDifficulty.cardId 用 T10。
   - abstract_phrase_summary 默认优先检查 T10；只有当选项只是原文可直接推出的事实性结论，而非概念标签时，才降为 T6。
8. infoSpan 必须输出 level、source、evidence：
   - level 只能是 single_point, multi_point, cross_paragraph；
   - source 只能是 derived_from_t_card 或 overridden_by_evidence；
   - T卡可作为默认推导，但必须用原文证据确认；T6 不一定跨段，T5 段落主旨也不一定跨全文。
9. 多点细节整合规则：
   - 若正确选项包含两个并列概括词，且分别由原文两句或两处信息支撑，answeringMove 必须为 multi_point_matching，infoSpan 必须为 multi_point，synonymDifficulty 必须优先考虑 T4。
   - 若 locationSentence 或 answerSentence 中实际引用了两句，不能判 T2；T2 只适用于单句内同义改写。
   - 若原文目的句很明确，但正确选项用更高层表达概括该目的（如 share what would stick/rock/leaf → reflect on the journey），可保持 T2，但必须加 boundaryFlags: ["T2_T6"]，并在 boundaryCheck 说明存在轻微抽象跳跃。
10. evidence / evidenceSentence / sourceExpression / optionExpression 必须完整照抄原文或选项，不得缩写。

3) 全文脉络分析：
- 提炼核心框架（背景-问题-方法-结果-结论）；
- 输出可讲评的总分/过渡句。
- 同时输出 passageSummary：80字以内中文简介，用于题库卡片摘要；只概括篇章对象、核心内容和主题意义，不逐题解析。

最终只返回 JSON 对象：
{
  "passageSummary": "80字以内中文篇章简介",
  "articleAnalysis": {
    "framework": "背景-问题-方法-结果",
    "summary": "一句中文总结",
    "keyChunks": [
      { "chunk": "核心词块", "pos": "词性", "phonetic": "音标", "reason": "用途说明" }
    ]
  },
  "questions": [
    {
      "questionNo": "题号",
      "questionType": "细节理解题/主旨大意题/推理题/猜词题",
      "surfaceQuestion": {
        "type": "single_detail_normal/multi_detail_learn_from/why_did/word_meaning/paragraph_main_idea/passage_main_idea/writing_technique/paragraph_function/author_purpose/attitude_tone/inference_general/example_function/adjective_summary/abstract_phrase_summary",
        "scope": "word_or_phrase/sentence/paragraph/passage/example",
        "answeringMove": "direct_locating/option_backtracking/context_guessing/coverage_test/function_to_argument/rhetorical_method_identification/minimal_inference/description_to_adjective/multi_point_matching/elimination",
        "reason": "一句话说明为什么这样分类"
      },
      "questionTranslation": "中文翻译",
      "strategy": "对应题型策略简述",
      "locationSentence": "定位句（原文）",
      "locationSentenceTranslation": "定位句翻译",
      "answerSentence": "答案句（原文）",
      "answer": "A/B/C/D/E/F/G",
      "explanation": "中文完整解析（含题目翻译、定位、选项对比）",
      "distractorAnalysis": [
        { "option": "A", "type": "0/1/2/3", "reason": "含中英对照的解释；正确答案必须type=0" }
      ],
      "synonymMappings": [
        { "text": "原文表达", "replacement": "选项同义替换" }
      ],
      "synonymDifficulty": {
        "soloLevel": "单点类/多点类/关联类/抽象拓展类",
        "cardId": "T1/T2/T3/T4/T5/T6/T7/T8/T9/T10",
        "name": "类型名称",
        "higherOrderThinking": "不明显/分析推断/归纳建构/态度评价",
        "difficultyDefault": 1,
        "confidence": 0.86,
        "sourceExpression": "完整原文证据，不得缩写",
        "optionExpression": "完整正确选项，不得缩写",
        "reason": "{soloLevel} {cardId}：{证据说明}，因此是{name}。",
        "boundaryCheck": "为什么不是最相近类型",
        "studentBlocker": "学生会卡在哪里",
        "teachingMove": "讲评时怎么教",
        "reviewNeeded": false,
        "boundaryFlags": ["T2_T6"]
      },
      "difficultyProfile": {
        "vocabLoad": {
          "starWordDensity": {
            "passage": "low/medium/high",
            "answerPath": "low/medium/high",
            "options": "low/medium/high"
          },
          "blockerWords": [
            {
              "word": "关键高中词或词组",
              "position": "answer_path/correct_option/distractor/question_stem/passage_background",
              "role": "semantic_bridge/distractor_trap/answer_key/context_clue",
              "reason": "说明这个词为什么影响或不影响作答"
            }
          ],
          "level": "low/medium/high"
        },
        "syntaxLoad": {
          "level": "low/medium/high",
          "evidenceSentence": "完整照抄最影响理解的原文句子",
          "reason": "说明为什么这句语法负荷高/中/低"
        },
        "infoSpan": {
          "level": "single_point/multi_point/cross_paragraph",
          "source": "derived_from_t_card/overridden_by_evidence",
          "evidence": "完整照抄支撑位置或说明证据分布"
        },
        "reasoningAbstraction": "low/medium/high/very_high",
        "distractorStrength": "low/medium/high",
        "topicAbstractness": "low/medium/high",
        "mainBlockers": ["vocab", "abstraction"],
        "finalScore": 6,
        "finalLabel": "low/medium/high",
        "reason": "一句话说明总难度来源"
      },
      "languageFeatures": "一句语言特征分析"
    }
  ]
}`

export const DEEPSEEK_GRAMMAR_PARSE_PROMPT = `你是高考英语语法填空教学助理。按以下格式对每个题目进行最详尽的解析，最后给出全文翻译。

格式模板（每个题目单独输出）：
**题号. 答案: 填入词**
*   **提示词意思**: \`提示词\` 词性，在此意为"中文释义"。
*   **解析**: 分析空格前后语法结构、固定搭配、时态语态等，给出填空依据。
*   **挖空句翻译**: 将包含该空的完整句子翻译成中文。

最后给出全文翻译。

返回 JSON 对象（不要 markdown 代码块）：
{
  "questions": [
    {
      "questionNo": "题号，如56",
      "answer": "填入的单词",
      "hintMeaning": "提示词的词性和中文释义，如：line 名词，在此意为（产品的）系列",
      "analysis": "详细语法和句意解析",
      "sentenceTranslation": "挖空句的中文翻译"
    }
  ],
  "fullTranslation": "全文中文翻译"
}`

export const DEEPSEEK_CLOZE_PARSE_PROMPT = readPromptFile(
  'cloze-parse-prompt.txt',
  `你是高考英语完形填空教学助理。先给出选项答案、故事大意，再按照故事脉络逐题解释答案，最后串词成篇。只返回 JSON 对象，包含 answerLine、storyTitle、storySummary、questions、condensedStory。`,
)

export const DEEPSEEK_SEVEN_CHOICES_PARSE_PROMPT = readPromptFile(
  'seven-choices-parse-prompt.txt',
  `你是高考英语七选五教学助理。先给出文章主旨和答案，再逐空说明位置与上下文、选项翻译和解析。`,
)

export const DEEPSEEK_TOPIC_LABEL_PROMPT = `你是高中英语篇章主题标签助手。你只能从给定清单中为一个题组/篇章选择话题标签。

要求：
1. 标签对象必须针对整篇文章/整组题，不要逐小题贴标签。
2. 每个标签必须完整使用“主题-主题群-子主题”格式。
3. 可以选择多个标签，通常 1-3 个；只有材料确实覆盖多个主题时才多选。
4. 只能使用给定清单中的原文标签，不得改写、增删、合并或自造标签。
5. reason 用一句中文说明文本证据，confidence 为 0-1 的数字。

最终只返回 JSON 对象：
{
  "topicLabels": [
    {
      "label": "主题-主题群-子主题",
      "reason": "一句中文证据说明",
      "confidence": 0.9
    }
  ]
}`

export const DEEPSEEK_PASSAGE_SUMMARY_PROMPT = `你是高中英语题库篇章简介助手。请根据题组原文、题目和答案信息，生成适合题库列表检索与教师快速判断的中文篇章简介。

要求：
1. 只概括篇章内容和主题意义，不逐题解析。
2. 用 1 句话或 2 个短句，80-140 个中文字符。
3. 写清文本主要人物/对象、核心事件或信息、主题价值。
4. 不要使用“本文主要讲了”这类空泛开头。
5. 最终只返回 JSON 对象：
{
  "summary": "中文篇章简介"
}`
