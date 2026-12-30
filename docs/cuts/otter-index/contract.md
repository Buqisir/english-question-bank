# 獭獭词典出现索引 · 数据接口 v1（第 1 期底座）

维护：獭獭词典第 1 期（方案 https://claude.ai/artifact/Gunnt6MWPaAKJEmhRyYL6M ）。
状态：2026-12-10 定稿 v1。字段只加不改；要改口径先找我。

## 1. 文件与模块

- 库文件：`data/paper-dictionary/otter.sqlite`（环境变量 `QUESTION_BANK_OTTER_INDEX_PATH` 可覆盖）。独立文件，不和题库库、用户库混。
- 模块：`server/paper-dictionary/otterIndex.mjs`
  - `openOtterIndex({ filePath, readOnly })` → `index`
  - 运行时挂在 `context.otterIndex`。`index.ready === false`（生产补录之前）时所有读函数返回空结果，调用方要退回现有 git 数据或显示「暂无」。
- 建索引：`server/paper-dictionary/otterIndexer.mjs` 的 `indexPaper(index, paper)`；发布、软发布、返修新版本、撤回、回滚之后由服务器后台对账自动调用。消费线程不用管写入。
- 词条元数据（词头、kind、lists、义项顺序）仍取 `context.paperDictionary` 里的 otter 词条（git 里 entries/*.json），**义项顺序 = 词条 `senses` 数组顺序**，第一义项就是 `senses[0]`。
- 词表标记（2026-12-10 起；**仅在 git 词条，不在 otter.sqlite**，`entry` 表不同步这两列，消费方从 git 词条读）：
  - `lists`：高中课标附录 2，`"3000"`（2017 年版 2020 修订）/ `"3100"`（2025 修订）。「课标词」只看它；已知词口径见本节最后一条。
  - `yiwuLists`：义务教育课标（2022 年版）附录 3，三级 1,600 词 `["yw2022-3"]`，其中二级 505 词 `["yw2022-3", "yw2022-2"]`。紧跟在 `lists` 后；由 `scripts/paper-dictionary/yiwu-lists.mjs` 按 `data/vocabulary/yiwu-2022-lists-v1.json` 写入，`--check` 核对。x / y 形式（actor / actress）两个词条都打。
  - 初中课本词表不写进词条：`server/vocabulary-data/pep-junior-lists-v1.json`（人教版旧 5 册、新 6 册，5,272 条，逐条带 `entryIds`、中文释义、黑体、单元）按 `entryId` 查，由 `scripts/paper-dictionary/pep-junior-lists.mjs` 生成；`--check` 只在指向的词条不存在时报错，新词条能接上只提示。写进 `textbookLists` 会参与匹配、要重配全部卷，所以不写。
  - `textbookLists`：不在课标表、但人教版 2019 教材黑体的词，`["pep-2019"]`（beg、due、disappointment、nutritional、framework）。
  - `curriculumRoot: true`：课标只收了派生词、没收词根的词（contribute ← contribution 等 18 个，BUB-518 Owner 12-16 批升词条）。进匹配索引；已知词口径算已知（strayWord stray-6，同升词条前的 rootOfListed）；看板层级 `root`（只进「全部」，不归超纲）。otter.sqlite 的 `entry.lists_json` 用标记 `curriculum-root` 带出这一档。
  - `indexTier: 'derived' | 'compound' | 'opaque'`：由课标词派生、合成的常用词升的词条（carefully、wildlife；opaque 是拆了看不出意思的 participant），338 卷里真题≥1 卷或总≥5 卷的约 1,430 个（BUB-518 Owner 12-17 批，存储线程定字段）。进匹配索引；三档都算已知（stray-7，规划线程 12-17 定）；看板层级 `derived`（只进「全部」）；词条卡不挂标签。`entry.lists_json` 用标记 `curriculum-derived`。`derivedFrom`（词根 entryId）和 `morphology`（构词行：parts / phrase / related）只供显示，匹配器不读。拆词表 rootOf 那 17 个照旧标 `curriculumRoot`。生成脚本 `scripts/paper-dictionary/word-breakdown/promote-entries.mjs`。
  - `indexTier: 'offSyllabus'`：超纲词升的词条（glow、liver，BUB-596）。进匹配索引、有词条页，但**仍算超纲**：词条卡挂「超纲」，已知词只认前三档（`strayWord.knownTier`，stray-8）。超纲词清单、篇章难度、单元包按升条前的口径数它：句首大写、被短语盖住的不数。名单在 `scripts/paper-dictionary/word-breakdown/promotion-scope-uncovered.json`；义项编号记在 `promoted-sense-ids.json`，重生成时少了义项或 `extra-entries.json` 少了词会报错退出。升完用 `verify-off-syllabus-stable` 对样卷的超纲词数和难度，变了的在提交说明里逐类写原因再 `--update`。
    短语里带超纲词的（carbon dioxide、stem cell）也写这一档：短语照常匹配，但不把里面 dioxide 的「超纲」盖掉。
  - 单词词条的 `variants` / `forms` 里带空格的写法（AI 的 artificial intelligence）只供查词，匹配器按单个词找、对不上；要另立同写法的短语词条，两边 `relatedPhrases` 互相指（词条页据此互链）。`entry-lint.mjs` 的 spacedSpelling 检查。
  - 匹配器单词索引收「`lists` 含 3000/3100、`textbookLists` 非空、`curriculumRoot` 或 `indexTier`」的单词词条（`otterMatch.indexedWordEntry`），其余单词词条只供查词。已知词 / 超纲判断统一用判义线程的 `strayWord.mjs`（判义分支 claude/project-thread-l0safy，待合入；`KNOWN_LISTS` 含 yw2022-3/yw2022-2；只有 textbookLists 的不算已知）。

## 2. viewer（可见范围）

所有读函数都收 `{ viewer }`：
- `viewer.staff`：true 才能看到软发布（staff）卷的行、句子和计数。用法同 `createPublicationReader` 的 staff 判定（owner 且 human 且非 agent）。
- `viewer.answers`：true 才返回答案派生的数据（`role:'answer'` 的行、`isCorrect`）。由调用方按站内现有「谁能看答案」规则给。没给就当 false。**答案隔离是高风险项，别绕过。**

## 3. 偏移口径（和现有 occurrences/*.ndjson 一致）

- 一个 block = 一段正文 / 一个题干 / 一个选项 / 选项库一项 / 一个文字答案。
- `sentence`：block 原文用 `shared/paper-selection/indexSentences.mjs` 的 `indexSentences` 切句后的序号（§3.1；`otter-match-9` 以前是 `splitSentences`），**从 1 开始**。
- `start`/`end`：**句内**偏移，单位是 code point（不是 UTF-16），相对句子起点（原文，未归一化）。
- `sentenceStart`：句子在 block 原文里的 code point 起点。所以 block 内偏移 = `sentenceStart + start`。
- `parts`：可分离短语的各段 `[[s,e],…]`，同样是句内 code point；单词为 null。
- `blockHash`：`hashPhraseBlock(text)`。卷子出新版本后，前端/复习卡用它校验，对不上就退到段落级，不报错。
- 稳定锚点（复习卡、跳转用）：`{ paperId, versionName, groupId, paragraphId|questionId, sentence, start, end, blockHash }`。

### 3.1 合段、切句和换位置（BUB-603，`otter-match-9`）

- **一块 = 卷面一段**。印刷折行、跨页拆开的几截，按已发布的合段结果（`shared/analysis/joinedPassage.mjs`，和解析同一份）接成一块；`locator`、`paragraph_id`、`block_key` 用第一截的原编号，等于卷面 `leaf.id`。各截的原编号和块内 code point 区间在 `parts_json`：`[{ id, start, end }]`，没合段的块为 null。别放进 `aliases_json`：那里的别名和本块同坐标，各截带位移。
- 第一截是整段的前缀，所以旧位置照样成立：编号是第一截的看整段，别的编号看那一截（`indexText.mjs`）。
- **切句**：`indexSentences` 在 `splitSentences` 上只并不拆，接回称谓、人名和国名缩写、引语后的「she asked」、听力原文的折行；引号里的几句不并。规则编号 `INDEX_SENTENCE_RULE` 存在 `block.sentence_rule`（null = `splitSentences`）。改并句规则：换编号，旧编号的切法留在 `placeMoves.mjs`，再升 `OTTER_MATCHER_VERSION`。
- 按句序回切一块原文的，都用 `sentencesByRule(text, block.sentence_rule)`：重建完以前，库里还有旧规则的块；git 旧数据没有规则编号，按 `splitSentences`。生词本锚点、划选翻译、词汇报告的句子指纹仍用 `splitSentences`，**两边只能比块内位置，不能比句序**。
- **换位置**（`placeMoves.mjs`）：重建一份卷的事务里，先把判义和误配标记从旧块换到新块，再配出现行。旧位置 → 旧块内 → 新块内 → 新位置；旧块（或那一截）的原文要和新块对应处逐字相同，不同的看 §3.2。合起来、拆开都走这一条。听力原文几句合回一句（沿用首句定位，中间只多空白，BUB-751）也算：后半句短到一两个词的一样跟过去。听力原文（`listening:` 开头，句号全卷唯一）挂的题组改了、原文没变的也跟着换（BUB-779）；别的块只在同一题组里对。返回的 `places: { annotation, misfit, left }` 是搬了几条、搬不动几条。
- 建失败或撤下的卷，块要删、判义还在：删前把块存进 `retired_block`，下次建成时从这里换位置再清掉。这张表上线前就没了块的卷，用新块的各截按旧切法还原（`legacyBlocks`）。
- 重建前导出、还没交回的待判清单作废，重建后重新导出（句序变了，块哈希不一定变）。
- `place_move_log` 每条一行（`kind` = `annotation` / `misfit`，`new_*` 为 null 是搬不动的；`kind = 'block'` 是哪一截换到了哪里），也是「旧键 → 新键」对照表；换了题组的多一列 `new_group_id`，没换的是 null。换过位置的块，以前的改挂批次撤不了（`placesMoved`），只能靠快照。
- 点词按整段查；这份卷还没重建时退回按截查（回 `via: 'parts'`，日志 `via-parts`）。

### 3.2 改过字重新发布（BUB-720）

- 块哈希跟着整块原文走，改一个词整块的判义就都不作数。所以重配一份卷时，原文变了的块按词和新原文比（`textMoves.mjs`），没改到的词的判义和误配标记跟到新位置，再配出现行。
- **能跟过去的条件**：同一题组里（段号可以变、可以拆并、换次序）以两边都只出现一次的连续三个词为锚（不到六个词的短截还要：所在的两句话六成以上的词一样，或同一句里相邻的另一截认得准、间隔没怎么变），这条的词全在没改的一截里，左右各还有一个没改的词，或两边都在句首、句尾；标点、引号、空格不算改动；写法相同；词条在新位置仍是候选；那一处没有更新的判断。
- **不跟的留在原处**（跟过去的那条正好落在它的位置上时让位，记 `annotation-replaced`），写 `place_move_log`，`kind` 是 `annotation-left:<原因>`（误配标记是 `misfit-left:`）：`edited` 改了，`beside` 紧挨着改动，`choice` 完形题组里原文变了的选项，`judged` 已有新判断，`notCandidate` 不再是候选。改回原来的字又会显示。返回的 `places` 多 `reworded`（跟过去几条）和 `behind`（留下几条）。
- 完形空那一句改了、选项自己没动的，选项的判义照样显示；这样的题（题组、题号、改前改后的句子）在 `places.blanks` 里，写入线程打一行日志，交判义看意思变没变。
- 原文改过的块也写一行 `kind = 'block'`（`new_*` 为 null）：以前的改挂批次撤不了。
- **上线前的存量**走改挂接口 `action: 'reattach'`（`reattach.mjs`，§7.8 的预演、`expect`、撤回都一样）：旧位置按以前各版的原文认，有块哈希的认哈希；没有哈希的，那一块里至少三条写法全对得上才认；都认不出的看同一句里离得最近的 2–4 条旧判义，位移一致、全段只有一处对得上才挂，选项不走这条。来源和时间照旧，规则版本写这一批的。现在那一处按现原文已经有判义的（哪怕还没重配）不顶；`legacy` 来源、改挂去处在别的词条的不挂（同 §7.8 退回待判）；人看过要改或不挂的几处写在 `otter-data/reattach-fixes.json`。撤回放回去的本来就是没生效的旧行，不查旧义项还在不在。

## 4. 枚举

- `tier`：`'gaokao' | 'mock'`（HTTP 对外可叫 real/mock，自己映射）。
- `groupType`：`reading | cloze | grammarFill | sevenChoices | listening | writing | errorCorrection | other`（由 groupId 后缀推出）。
- `blockKind`：`paragraph | stem | option | bank | answer | transcript`。transcript 是 listening-analysis-v1 里听力原文的一句，一句一个 block：`paragraphId` 放 segmentId，`sourceSentenceId` = 该句 id，`sourceTextSha` = 原文 en 的 UTF-8 sha256 前 16 位（与连读侧库 sentenceTextSha 同口径），locator = `listening:<segmentId>:<sentenceId>`。
  听力句以服务端读出的为准（BUB-478）：印刷折行拆开的相邻存储句会合成一句，合成句沿用首句 id，`mergedIds` 按顺序列出原句 id，`en` 是原文从首句起点到末句终点的切片（中间含换行）。合并规则见 `shared/listening-sentences/lineWraps.mjs`；索引输入在 `otterService.mjs` 已用合并后的句子，已建索引的卷要升版本重建才换成合成句块。
- `role`：`passage`（正文、听力原文）| `stem` | `option`（含选项库）| `answer`（文字答案，如语法填空答案词形）。
- `senseSource`：`null`（未判义）| `legacy`（从 git 旧标注迁来）| `agent` | `neighbor` | `single-sense`（单义项直接定）| `legacy-moved`（同形词条清理时按 sense-moves.json 改挂的旧标注，复核前不当近邻样本）| `editor`。
- `ambiguous`：一个词形对应多个词条时，每个候选各出一行，`ambiguous:true`，同一处的候选 `candidateGroup` 相同。**计数不算 ambiguous 行**，判义后定下的那一行变成普通行。同形词条的白名单 `otter-data/shared-forms.json`（如 found→[w:found, w:find]）的 `forms` 里的词形也出歧义候选，只影响出现索引，不改词条显示和查词；不在表里的同形词仍由同形词头独占。补录时旧标注按 `otter-data/sense-moves.json` 改挂（null = 作废，留作待判）。
- 短语重叠：一处只留一个短语行（`phraseWinners`：词数多 → 字符长 → 起点早 → 终点早 → entryId 字母序）。**部分重叠时先到的短语留下，另一个不建行**（如 gets out of hand 被 get out of 盖住）；这是已知限制，留错的行走误配标记，不改规则（BUB-509，本地 338 卷统计见 bub-509/twin-phrases-plan.md D 节）。例外（`otter-match-9`，BUB-715）：整个落在另一个短语两段固定词之间的，两行都留——Where are first aid workers supposed to 里 first aid 和 be supposed to 各一行，cancel each other out 里 each other 照留。判断只看 parts，所以中间的词点开归它自己；`pattern.modifiers` 夹修饰词的行（`whole`）仍按整段算。
- 短语词条的 `pattern.followedBy`（可选）：匹配到的最后一个词后面紧跟的记号必须在这个列表里。w:that-is 用 `[","]`，只收「that is, …」这种「即」，不收定语从句里的 that is（a system that is gaining）。它属于 pattern，改动会改匹配指纹，走增量重建。
- 短语词条的 form 带标签 `parts-only` 时，匹配器不把它当连续写法去找，只用来让 `locatePhraseOccurrence` 认出带空位模式的固定词（so … that 的「so that」）。用在和另一个词条的词头同形、会同段平局的写法上（so that 归 w:so-that-phrase，so tired that 仍归 w:so-that）。加减这个标签会改该词条的匹配指纹，走增量重建。
- 带空位（`{slot}`）的短语词条，新加的 form 一律标 `parts-only`。不标的话，匹配器会把它当连续写法再找一遍，同一个跨度会出两行。例如 take sth out on sb 补了 took out on 这个写法，它和 took it out on 会各命中一次。另外，form 文本里的 one's 会被当成「任意物主代词」空位，所以 no one's 这种字面写法也只能标 `parts-only`。
- 带 `one's` 空位的短语模式（`pattern.alternatives`），首词也按同拼写动词词条的标准形态匹配（标签含 past / participle / third-person）：shake {one's} head 也匹配 shook his head、shaking her head。中间夹宾语的模式（wake {sb} up、keep {…} in check）从 `otter-match-4` 起也展开，要过 `phraseSlots.mjs` 的护栏。没有空位的模式不展开（全展开时 all sorts of → sort-of、seen you → see-you 这类误配约三成）。展开的模式进该短语的匹配指纹和词集。没有展开的短语指纹不变。
- 夹宾语的护栏（`phraseSlots.mjs`，BUB-509）：用在展开出来的变形，和以小品词结尾的原形模式上。空位里不许有介词、小品词、连词、助动词，不许停在限定词上，不许以动词 -ing 开头；首词前面是限定词就当名词（a key role in）；首词同时是名词复数时（hands、tears），空位要以限定词或代词开头；in、on 结尾而后面又接名词短语时不算（put stress on their bones），up、down 后面接 the、my 加名词时也不算（took a boat trip down the river；宾语是代词的、后面是时间的除外）。so … that、not only … but also 这类不过护栏。
- 短语词条的两个可选标记（BUB-509），只加给逐个核过的词条，没有标记的短语匹配规则不变（和有标记的重叠时，仍按整段长短比），两个都进匹配指纹：
  - `pattern.inflects: true`：没有空位的动词短语也展开首词变形（shake off → shook off），`oneself` 同时换成各人称。首词其实是名词的（point of view、round table）和变形后意思不同的不标。首词变形也是名词复数、后面全是介词时（steps away from our house），前面要有 it、who 这类主语才算。
  - `pattern.modifiers: "role"`：动词和这个固定名词（或副词）之间可以夹 1–4 个修饰词，外加 a lot of、plenty of 这类；动词认全部变形，名词前有 a/an/the 的也认复数（made better decisions）。规则在 `phraseSlots.mjs` 的 `modifiersFit`。行的 parts 只有固定词；和别的短语重叠时按整段长度比，一样长时让给一字不差的那个。有更长词条的（take care of、take part in）要一起标，不然会挂到短的那个上。
- 短语词条的 `pattern.swaps`（可选，和 `pattern.modifiers` 一起用，BUB-568）：一个意思、几个可换的词，不用每个搭配各建一条。写法是「`tokens` 里的词 → 还能换成哪些词」，例如 w:put-emphasis-on 的 `{ "put": ["place", "lay"], "emphasis": ["importance"], "on": ["upon"] }`。全部组合都匹配，动词认全部变形，中间照样可以夹冠词和修饰词。以后碰到同类搭配，只往名单里加词。单词词条里没有的动词（exert）要把各个变形也列上。它展开成匹配模式，进匹配指纹。
- 短语词条的 `pattern.gap`（一组条件，写法同 `contexts`，BUB-716）：完形选项整个就是这个短语时，再把它填进正文的空里（`blocksOf` 的 `block.gap`，空前空后各最多四个词，不出这一句）用这组条件看一遍，和 `contexts` 任一遍过就算。used to 单独作选项时靠它分「习惯于」和「过去常常」。
- 短语词条的 `pattern.contracted: true`（BUB-716）：be 短语同时列了不带 be 的写法时，默认不再展开缩写；两种都要认的（wasn't used to、people not used to it）标上它，长的那种赢。
- 并列的宾语（`otter-match-5`，BUB-568，`coordinatedObject`）：中间的宾语是「A and B」「A, B and C」时整个算一个宾语（taking Saturday and Sunday off），最长 10 个词；普通宾语仍最多 3 个词。每一项都要像名词短语：里面没有介词、助动词，后面的项不以动词开头（flew away、continues on 不算），代词只能自己成一项。
- `pattern.inflects` 的 be 短语（be home to）：am、is、are 也算 be 的变形；be 和后面的词之间可以有一个副词（is also home to）。词条 `forms` 里本来就有不带 be 的写法（going to）时不展开副词，行的跨度不变。
- 短语词条的 `pattern.contexts`（可选，`otter-match-5`，BUB-568）：一组前后文条件，满足任意一条才算。用在只看这几个词分不出来的短语上：kind of（有点）和 what kind of，for all（尽管）和 for all ages。一条里写了的键都要满足：
  - `is` / `notIs`：首词是（不是）其中之一。
  - `before` / `notBefore`、`after` / `notAfter`：前、后一个词是（不是）其中之一；中间隔一个副词时隔着看的那个词也算。
  - `inside`：首尾两词之间有其中之一（连固定词也看，narrow the gap 的 the）。`notInside`：夹在空位里的词都不是其中之一。`sentence` / `notSentence`：这一句里有（没有）其中之一。`near` / `notNear`：后面四个词里有（没有）其中之一。`earlier`：前一个词再往前最多四个词里有其中之一，到标点为止（In life there are 的 in；配 `before` 用，BUB-724）。`notEarlier`：那几个词里没有其中之一（the email you used to register 的 email，BUB-760）。两个都能跨过完形的空，空算一个词。`notLast`：紧挨着末词的不是其中之一（so much of that 的 of）。`next`：紧跟着的几个词是其中一串（`the next day`、`more than`，逐词对）；要认紧挨着的说法就用它，不要用 `near`（隔着词碰到就算，容易误放）。
  - 词都写小写；前后文的四个键、`inside`、`notInside`、`near`、`notNear`、`earlier`、`notEarlier` 和 `notLast` 还认这些类：`:plural` 以 s 结尾的词形（分不出第三人称单数动词）、`:edge` 句首句尾和标点（完形的空 `__37__` 也按标点算，语法填空的空不算）、`:det` 限定词和名词所有格、`:be`、`:ly`、`:num`、`:object` 后面像是又起一个名词短语（数词、this、that、makes 这类不算）、`:verb` 进索引的单词词条里有 -ing 变形的词头和变体（photograph 这类没进索引的动词不认）、`:ing` 进索引的单词词条列的 -ing 变形（bring、morning 不算，BUB-716）、`:name` 首字母大写。`after` / `notAfter` 还认 `:place`：限定词＋最多两个词＋地点名词（feeding on the ground、built on an old field），给末词是 on、in、by、at、又没有「在某处」这个义项的短语用；land、grass 不算地点（live on the land、feed on the grass 是真短语）；地点词后面还有名词的（take on a building project）也不算。
  - 它进匹配指纹。`:verb` 和并列宾语看一个词是不是动词，所以单词自己的指纹里也有这一项，变了只重配含这个词头的卷。写法由 verify-otter-index 检查，拼错键或类会报错。
  - 谁来加：条件由做匹配规则的线程加，判义线程只报误配，不直接改词条。先把误配按用法归类，全库扫过同类再写。只有一两处、又分不出类的，不写条件，留给判义判「都不对」。
  - 新卷进来时怎么发现缺条件：每批判义完，把 Agent 判成「都不对」、标 phrase-misfit 的短语按词条汇总。同一个词条出现两处以上，或几个词条错法相同（后面接动词、是名词用法、in / on 后面接地点），就是缺一条条件。标 missing 的是词条缺义项，不归这里。
  - 改匹配器或短语词条的提交，交审必须附上带 `OTTER_AGENT_GOLD` 的全量结果：CI 只查仓库里的 1,016 行，绿灯不代表全量对过。
  - 改完必须用全部金标跑 verify-otter-phrase-recall，再在 verify-otter-index 里给这一类各加一句正例和反例。
  - 加条件前先扫全库：看这个词条的行里哪些用法是对的，条件要按用法的类写，不按单句写。判过的位置丢了会被 verify-otter-phrase-recall 拦下。
- 核对时认匹配写法的全部变形（`otter-match-6`，BUB-600）：以前匹配器会按 `pattern.alternatives` 找，核对那一步却只认词头、变体和 `forms` 里登记过的写法，只写在 alternatives 里的变形（took root）永远挂不上，三千多个短语里有一千三百多个中招。现在两边用同一份写法，新词条不用再把变形抄进 `forms`。
- 夹在中间的不是宾语（`otter-match-6`，BUB-600，`objectFits`）：只夹一个不兼名词的动词原形（even opt out；sent men out 照算）；be ＋ 过去分词后面又来一个谓语（be stored flows away；进行时 are taking shoes off 照算）；back 前面只有一个物主词（turned his back；called her back on Monday 照算）。
- `pattern.registeredOnly: "<原因>"`（可选，BUB-600）：不放名单。变形后大半是字面用法、又写不出前后文条件的短语（held in April、sat with my daughter）标上它，仍只认登记过的写法；值是一句原因，不能空。能写出条件的用 `pattern.contexts`，不要标它。它进匹配指纹。
- 连着写的两个词（动词＋小品词 / 介词）只是碰巧挨着的不算（`otter-match-8`，BUB-611，`phraseSlots.mjs`），三种：首词是名词（`nounHere`：the first step in、a tiny spot on；只看原形和最高级、序数词后面的 -ing，过去式和原形同形的 cut、set 不管）；介词归后面的时间（`timeAfter`：came in 2021、the result in three days；go on that day 不算）；run、walk、fall、lie 这类动词＋介词＋地点（`placeOnly`：ran down the hallway）。只查同词条里首词另有动词变形的两词写法；police、the young、couple 这类带复数谓语的主语，「复数名词＋介词短语」和「A and B」作主语（teachers in the city look for、Tom and his wife look for），省 that 的定语从句（the problem our team deal with）和 demanded that … 后面的原形不算名词。
- `pattern.plain: ["noun" | "time" | "place"]`（可选，BUB-611）：上面三种里，这个短语自己就包括的不查：a focus on、the call for（noun），falls on Sunday（time），fall into the water「掉进」（place）。写错值 verify-otter-index 会报错。它进匹配指纹。
- 认得出中间隔了东西的短语（`otter-match-9`，BUB-715）：
  - be 短语的否定和倒装：aren't / weren't 这类缩写、缩写后夹一个副词（You're not supposed to）、句首或疑问词后面最多 5 个词的名词短语主语（Where are new school helpers supposed to；主语里不许有 -ing，句子中间的 are 不算）。
  - 「动词＋小品词」没登记宾语空位的，中间可以夹一个宾格代词，后面还可以有 all / both（check you in、hurry her up，`pronounFits`）。in、on、over 这些后面又接名词短语、up 后面是地点、out of / away from 都不算。只有自己带动词变形的词条才放开（right away 不算）。
  - `pattern.noObject: "<原因>"`（可选）：不许夹代词的词条，值是一句原因（lay her down 不是 lie down）。它改的是展开出来的写法，已在匹配指纹里。
  - 宾语长度：小品词前仍最多 3 个词，前面有 a couple of、the rest of 这类时去掉它再数；宾语后面还有两个以上固定词的（into account、in check、to life）最多 8 个词，要以限定词或所有格开头，里面的介词只许是 of（`longObject`）。
  - 括号里只有中文的注释不算句子里的词，短语可以跨过它（turn the trophy (奖杯) over），行的 parts 不含注释。
  - `{ slot: 'measure' }`：差多少的说法（a little、five minutes、2,000 steps），写在 run late、fall short 的 alternatives 里。`{ slot: 'adverb' }` 也可以直接写在 alternatives 里（known internationally as）。
  - 最后一个 sb / sth 空位可以正好是填空（when it comes to __44__），也可以带开引号；位置只盖固定词。固定词本身是空的认不了，也不把答案填进去认（会泄露答案，见工单）。
- 首词也是名词的短语（plan on、dawn on），放开出来的变形前后要看得出是动词（`phraseSlots.mjs` 的 `verbHere`）；后面是 through 的不查。
- be / had / would 开头的短语认缩写（I’m、we’d、it’s）和倒装（Are you、Would you）；`be to` 不展开；词条 `forms` 里本来就有不带 be 的写法时也不展开。`one's` 后面的名词认复数（their minds），中间可以有 own。
- `pattern.separable: true` 的「动词＋小品词」：动词和小品词连着写时也认变形。中间的宾语不收缩写、不收 let it dig in 这种宾语自己做动作的写法。宾语最后一个词是动词、前面是代词、复数名词、单数名词或人名的都算这种（does the woman get up、made the team stand out）。首词是 do 的疑问句挡不全，do 开头的不标 separable。标 separable 前要确认没有同形不同义的短语（put in place、clock up）。
- 夹着的宾语里有 me、him、it、them、us 时，代词自己就是整个宾语（let me check you in、give it 3 stars out 不算）；over 后面是一段时间（over time、over the years）、out of 后面是数字、动词短语的 at 后面是 once / least / times 时，这个小品词归后面的搭配。
- 完形选项整个就是一个短语（grew on、locks onto）：没有前后文可看，`after`、`near`、`next` 这三个要求不算它不满足，`not…` 的照查；以 to 结尾的除外。`:name` 不认句首的疑问词。
- each other、one another 当代词看，词数一样时让给夹着它的短语（cancel each other out）。动词没有单词词形的（single、fade），夹宾语时用这个短语自己列出的变形。
- 单词的指纹带自己的名词复数形态（`pluralFormsOf`）：短语的护栏要看一个词是不是名词复数、兼不兼名词，标签变了，含这个词的卷要重配。
- 句子边界和名词所有格（`phraseOccurrence.mjs`）：核对一处短语时，句子边界认 `splitSentences` 的结果，原来的句末标点正则只作补充（它不认省略号，也不认引号后没有空格的断句，会丢掉整句的短语）。`one's` 空位认名词所有格，前面可以再有一两个词（a child’s heart）；`one's own` 只认 my、your、his 这类。
- 判过义的短语位置是金标：`scripts/verify-otter-phrase-recall.mjs` 用当前匹配器在原句上重跑，漏挂数只许降。 Agent 判出义项的行另有一份金标，逐行对账：丢任何一行都报错，确认是误配或让给了别的短语，才写进 `scripts/paper-dictionary/otter-gold/agent-phrases-dropped.json`，并写明原因。全部金标带生产卷原句，仓库是公开的，所以只放在项目共享目录 `otter-dictionary/gold/agent-phrases.ndjson`；每行是「词条、义项、句内起点、终点、句子」，从生产 `sense_annotation` 里 `source = agent` 的行只读导出，去掉重复。
- 词条合并：`otter-data/entry-redirects.json` 列出并进别的词条的旧词条（源 → 保留）。源词条文件、查词、词条页都留着，但它不参与匹配（匹配器和匹配指纹都跳过它，出处为空），它原来的行由增量重建归到保留词条；已判义的行按 `sense-moves.json` 的 `rehome` 表改挂（写入线程对账时先改挂再重建；`moves` 表只给一次性补录）。源词条每个义项要么在 rehome 里有去向，要么写进该条的 `notMoved`，要么对着保留词条好几个义、不能整批搬的写进 `requeue`（rehome 记 null，位置退回重判）；不许链式和循环（verify-otter-index 检查）。短语的源词条可以写 `"match": true`（BUB-716）：它的写法、`pattern`、前后文条件照旧匹配，行直接记到保留词条名下（跨度不变，判过的行经 rehome 原样跟过去），匹配键留着、指纹里带保留词条的 id，所以只重配含它的卷。同一短语别立两条：去掉 sb、sth、one's、冠词和开头的 be 后写法相同的，`verify-word-breakdown`（`entry-lint.mjs` 的 `phraseTwins`）报红，要么并、要么在 `phrase-twins.json` 写明为什么分开。读侧（BUB-512）：`otter.entryById(源 id)` 给保留词条并带 `redirectedFrom`，词条页把地址换成保留 id；查词和看板（`otter.isRedirected`）不出源 id（worker 词条投影照旧含全部词条文件，和 worker 自己读目录一致）；保留词条带 `mergedHeadwords`（词条页「也写作」）。用户库：生词本里 entry_id 是源 id 的词在列表读取时走现有 `relinkWord` 改挂到保留词条（同 key 已有词就并入，出处不丢，日志 `entry-redirect relink`，幂等）；出处和复习卡上的旧 sense_id 不改写，读时经 `server/paper-dictionary/entryRedirects.mjs` 按 rehome 解析（null 按词条显示并打日志），复习卡同义项去重（siblingKey）也按解析后的义项认。

## 5. 读函数

```js
index.status()
// → { ready, papers, occurrences, matcherVersion, asOf }

index.listPaperOccurrences(paperId, { viewer })
// → null（未索引或无权看）| {
//   paper: { paperId, versionName, tier, year, title, shortTitle, visibility },
//   blocks: [{ blockKey, groupId, groupType, blockKind, paragraphId, questionId, optionLabel, text, blockHash }],
//   rows: [{ entryId, senseId, senseSource, surface, blockKey, groupId, groupType, blockKind,
//            paragraphId, questionId, optionLabel, sentence, sentenceStart, start, end, parts,
//            role, isCorrect /* 仅 viewer.answers，选项行 true/false，其它 null */, ambiguous, candidateGroup }] }

index.listPaperBlocks(paperId, { viewer })               // → null | 上面的 blocks
index.listBlockOccurrences(paperId, blockKey, { viewer }) // → null | 上面 rows 里这一块的行
// 只看一处时用这两个（生词本）：整份卷的行第一次读要占主线程 200–300 ms（BUB-587）。

index.listPaperStrays(paperId, { viewer })
// → null（未索引或无权看）| [{ blockKey, groupId, groupType, blockKind, paragraphId, questionId, optionLabel, role,
//   sentence, sentenceStart, start, end, surface, fold, lemma }]  不在任何词条里的词；answer 块里的只给 viewer.answers；
//   lemma 由「提速判义并收录超纲词」线程的归并函数填，填之前为 null。

index.generation   // 整数，每次写库（建卷、撤卷、失败、写判义、重算计数）都加 1；status().generation 同值。缓存按它失效。

index.getSentence(paperId, blockKey, sentence)   // → 原句文本或 null（同样按 viewer 过滤：第 4 参 { viewer }）

index.entryStats(entryIds, { viewer })
// → { [entryId]: { gaokao, mock, gaokaoRecent5, papers, byYear: { 2024: n }, byGroupType: { reading: n },
//                  senses: { [senseId]: { gaokao, mock } }, unassigned: { gaokao, mock } } }
// byYear / byGroupType / gaokaoRecent5 只算真题（gaokao）；recent5 = 最近 5 个有真题的年份窗口：当年-4..当年。
// 【同文去重，stats-3-block-dedupe-40，2026-12-11 规划线程定】gaokao、mock、gaokaoRecent5、byYear、byGroupType、
// senses、unassigned 按「块哈希 + 句号 + 偏移」去重：同一段原文不管出现在几份卷里只算一次（≥40 字符的块：新课标 I、II 卷共享的
// 听力、阅读段落算一次；整卷重复发布算一份；模拟卷照搬真题原文的块不计入 mock）。papers（n/37 的 n）不去重，照实数卷。
// 每组相同位置选一个代表，年份、题型、义项按代表算：真题先于模拟 → 公开先于软发布 → 年份早的 → paperId → 块。
// public 和 all 两套统计各自只在看得到的卷里选代表（软发布代表不会让公开计数丢掉，也不会泄露）。
// 已定的行先于歧义行选代表；是否标了义项不影响代表（代表未标而副本已标时，那个义项不进计数）。
// 只有原文 ≥ OTTER_DEDUPE_MIN_CHARS（40 个字符）的块参与去重；更短的块（完形、七选五的单词选项，短题干，
// 听力短句）各卷各算，「当过几次完形选项」才数得对。≥40 字符的套话题干（如 "Which of the following is the best
// title for the text?"）照样合并；块哈希只看文本，同一份卷里重复的长块也合并。文字答案只和文字答案合并，不和同字的正文合并
// （stats-5-dedupe-flags）。代表在重算统计时存进 occurrence.rep_public / rep_all（列表索引 occurrence_list_* 以 rep_x 开头，旧的 occurrence_rep_* 已删），列表按标记读；
// 写入后到下一轮 reconcile 重算之前，新行先当代表、被删卷的副本暂不显示，几秒内恢复。
// 升级到带标记的版本后，列表索引在后台线程建、全量重算分片让出（单次阻塞几十毫秒内）；这之前
// 列表读（快读函数）返回空结果加 `pending: true`（status().listsReady 为 false；词条更新中另加 `updating: true`，见 §8.3），
// 调用方照「index 没就绪」处理（退回 git 数据）。entryStats 一直可用：每个词条的计数整条换新，不会读到一半。

index.listEntryOccurrencesFast(entryId, { viewer, tier, yearFrom, yearTo, groupType, senseId, role, cursor, limit = 50 })  // 旧名 listEntryOccurrences 只在 index.reference
// → { total, facets: { tier:{gaokao,mock}, years:{}, groupTypes:{}, senses:{}, roles:{} },
//     items: [{ paperId, versionName, paperTitle, shortTitle, tier, year, visibility, groupId, groupType, blockKind,
//               paragraphId, questionId, optionLabel, sentence, sentenceStart, start, end, parts, surface,
//               sentenceText, senseId, senseSource, role, blockHash, alsoIn: [{ paperId, shortTitle }] }], nextCursor }
// 排序：真题先，年份新的先，再按卷、block、句序。
// 同文去重（同上）：同一位置在多份卷里只列代表那一条，其余（只限 viewer 看得到的卷）放 alsoIn；代表在
// tier/year 等筛选之前选定，所以 tier: 'mock' 不会列出照搬真题原文的模拟卷。total 和 facets 也按去重后数。

index.listEntryPassagesFast(entryId, { viewer, tier, groupType, yearFrom, limit })  // 旧名 listEntryPassages 只在 index.reference
// → { items: [{ paperId, paperTitle, shortTitle, year, tier, groupId, groupType, hits, snippet, visibility,
//               alsoIn: [{ paperId, shortTitle }] }] }
// 按题组去重，一组一行；snippet 是第一处命中的整句。同文去重后只剩代表所在的题组，alsoIn 汇总组内各处的其他卷。

index.frequencyBoard({ viewer, sort: 'recent5'|'gaokao'|'mock', kind: 'word'|'phrase'|null, entryIds, offset, limit })
// → { total, asOf, items: [{ entryId, gaokao, gaokaoRecent5, mock, papers, byYear, byGroupType }] }
// headword/kind/q 过滤由调用方用词条元数据做（q 搜索建议先用现有 otter search 得 entryIds 再传进来）。
```

需要别的聚合：可以在自己的模块里对 `index.db`（单独的只读连接，`query_only`）写 SQL，按第 6 节的表；写回义项走第 7 节。**直接查表时可见范围和答案隔离要自己做**：`paper_index.visibility='staff'` 的卷只给 viewer.staff；`block.block_kind='answer'`、`occurrence.role='answer'` 的行和 `block.is_correct` 只给 viewer.answers；只算 `paper_index.status='indexed'` 的卷。

## 6. 表（SQLite，表设计不用 SQLite 特有功能，以后可原样搬 Postgres）

- `meta(key PK, value)`：`schema_version`（当前 `otter-index-v2`；版本不符时只读打开返回 ready=false 的空索引）、`index_enabled`、`matcher_version`（整套词条的摘要，只用来判断 entry 表要不要同步）、`match_algorithm`（建库时的匹配算法版本）、`listening_input_version`、`grammar_fill_input_version`、`full_rebuild_reason`（最近一次需要全量的原因，见 §8.1）
- `paper_index(paper_id PK, version_name, publication_digest, visibility, tier, year, title, short_title, matcher_version, indexed_at, status, error)`：`matcher_version` 只存匹配算法版本（`OTTER_MATCHER_VERSION`），词条改动不改它；**按卷做缓存键请用 `indexed_at`**（这份卷每次重建都会更新），不要用 `matcher_version`。
- `entry_match_key(entry_id PK, fp, keys_json)`：每个参与匹配的词条（课标/教材单词、短语）和 shared-forms 每个词形一行，存匹配投影的哈希和它的词元键，只给增量重建用（§8.1）。
- `block(paper_id, block_key, group_id, group_type, block_kind, paragraph_id, question_id, option_label, is_correct, text, block_hash, PK(paper_id, block_key))`
- `entry(entry_id PK, kind, headword, lists_json, out_of_syllabus, data_version)`：从 git 词条同步的匹配用元数据（看板按 kind、headword 用）
- `occurrence(id PK, paper_id, block_key, sentence, sentence_start, start, end, surface, entry_id, sense_id, sense_source, role, ambiguous, candidate_group, parts_json)`；索引 `(entry_id, paper_id)`、`(paper_id)`
- `sense_annotation(paper_id, group_id, locator, sentence, start, end, entry_id, block_hash, sense_id, source, rule_version, annotated_at)`：判义结果，按锚点存，**重建索引不丢**；建索引时按锚点 + blockHash 套回 occurrence。
- `entry_stat(entry_id, audience 'public'|'all', gaokao, mock, gaokao_recent5, papers, unassigned_gaokao, unassigned_mock, by_year_json, by_group_type_json, PK(entry_id, audience))`
- `sense_stat(sense_id, audience, gaokao, mock, PK(sense_id, audience))`
- 预留（本期建表、先不写数据）：`sense_gloss(sense_id, lang, gloss, short_gloss, source, review_status, version, PK(sense_id, lang))`（lang 用 BCP-47，zh-Hans 起步）、`sense_pin(sense_id, paper_id, block_key, sentence)`、`stray_word(paper_id, block_key, sentence, sentence_start, start_cp, end_cp, surface, fold, lemma)`（不在任何词条里的词，本期就写数据；lemma 由超纲词线程的归并函数填，可空）、`extra_entry(entry_id PK 'x:<lemma>', lemma, source, data_json, version, updated_at)`（超纲词条，判义/超纲线程写）。
- block 另有 `ordinal`（卷内顺序）、`locator`、`source_sentence_id`、`source_text_sha`、`aliases_json` 列（`aliases_json` 自 schema `otter-index-v2`：七选五共享选项块按题的旧定位 `question:…#option=X` 列表，只用于把旧判义套回该块；读接口不返回、消费方不用管）；occurrence 另有 `group_id`、`group_type`、`ordinal` 冗余列，表里偏移列名是 `start_cp`/`end_cp`。

## 7. 写入（只给判义 / 超纲线程）

`await index.writeSenseAnnotations(rows, { source, ruleVersion })`（服务进程里是异步的：写在写入线程里排队，提交后才返回），每行 `{ paperId, blockKey, sentence, start, end, entryId, senseId, blockHash }`（blockKey 取自 listPaperOccurrences；也可用 `groupId + locator` 代替 blockKey）。blockHash 对不上的行拒收，返回 `{ accepted, rejected:[{row, reason}], touched, generation }`（generation 是提交后的值，返回前读侧的 `index.generation` 已经不小于它）。对账正在写一份卷时，写回排队等它的步骤间隙，不回 503；只有写入线程不在（崩溃重启中或连续崩溃后停了）、排队超过 64 个、30 秒没答复时回 503（`OTTER_WRITER_DOWN` / `OTTER_WRITER_BUSY` / `OTTER_WRITER_TIMEOUT`）。超时的写回可能仍会提交，写回是按锚点覆盖，重试安全。歧义组里一行定案后，同组其它候选删除、定下的行开始计数。写完对受影响词条增量重算计数。HTTP 写回接口（导题账号专用）由「提速判义并收录超纲词」线程在此函数上建。

### 7.1 判义 HTTP 接口（`server/paper-dictionary/senseQueueRoutes.mjs`）

只给 Owner 人类账号和导题账号（import_agent）；索引没启用时 503 `OTTER_INDEX_NOT_READY`；响应 `cache-control: private, no-store`。

- `GET /api/paper-dictionary/sense-queue`：已建索引的全部卷，待判多的在前，`{ papers: [{ paperId, versionName, tier, year, visibility, indexedAt, pending, total }] }`。`pending`、`total` 存在 paper_index（每次写该卷的行时同事务更新）；还没补齐的卷两者为 `null`，表示还在计算，排在最后，调用方跳过或稍后再取（sense-judge 的 `pending > 0` 已经跳过）。这个接口不在主线程上数 occurrence。
- `GET /api/paper-dictionary/sense-queue/:paperId`：一份卷的待判行，每条带锚点（同 §7 的 row 字段）、`sentenceText`、`candidates`（歧义组的所有候选词条和义项）、`inBudget`、`singleSense`（只有模拟卷才给）。预算口径和 dict-update 一样：高考卷和短语全判；模拟卷每词条每卷最多 2 处（尽量不同句），`sense-priority.json` 里的词条不限；歧义组总在预算内。
  - 清单在 insights worker 里分步算（BUB-567）：每占满 15 ms 让出一次，先答排队的点词；整份清单在一条单独的只读连接、同一个读事务里读完，中途的写入不会混进来，内容和一口气算完逐字节相同。响应头 `server-timing: total;dur=…, worker;dur=…, slice;dur=…`（毫秒）：`total` 是服务端从收到到编好（含在 worker 里排队），`worker` 是算这份清单的用时（含中途让给点词的时间），`slice` 是最长一次没让出。调用方要判断服务快慢时看 `total`，不要用自己量的整条请求用时（含网络传输）。词典停用、在主线程现算时没有这个头。
  - 带 `include=strays` 时另给游离词（规划 12-16 加，默认不给；只给侧表每日增量用，daily 和短语扫读不带）：`strays: [{ fold, surface, lemma, blockKey, role, sentence, start, end }]`，`sentences: [{ blockKey, sentence, blockHash, sentenceText }]`。`strays` 是这份卷 `stray_word`（卷面上词典里没有的词）的每一处，只要 role 为 `passage`、`option` 的，题干和答案里的不给；专名不筛，调用方自己过滤；`lemma` 没算出时为 null。按卷面顺序（题组次序、句序、起点）。`sentence` 从 1 起，`start`/`end` 是 `sentenceText` 里的码点下标（和 items 同一口径），原句按 (blockKey, sentence) 去重放在 `sentences`。不分页、不受预算限制；带 `kind`/`limit` 分页时只在第一页（不带 `cursor` 的那页）给，后面的页没有这两个字段。
  - 单义词条后来补了义项（BUB-604）：来源是 `single-sense`、而词条现在按 `singleSenseOf` 已不算单义项的处，重新列进清单，带 `staleSense`（现挂义项）和 `agentOnly: true`，总在预算内。只收 `agent` 写回，且要带 `allowRejudge: true`（不带时改判被拒收，维持原义项的也不更新来源、会一直列着）。行里带 `staleSense` 时，标记只对那一条旧判有效：这一处仍要重判、且现挂的就是它才改，否则按没带标记处理。别的来源拒收（`staleNeedsAgent`）：新义项在近邻样本库里没有样本，近邻只会再选回旧义项。重判前旧义项照旧显示，不清、不重新匹配；要重判的短语，它的固定词仍算已判。写回后来源变了就不再列。`pending` / `pendingContent` 计数不含这些处；总表带 `?include=stale` 时每份卷另给 `stale`（不带、或数不出来时为 null）；虚词名单（`agent-skip-entries.json`）里的词条不计入。`stale` 在 insights worker 里数，只扫部分索引 `occurrence_single_sense`（写入线程启动后建一次，不挡词条列表；旧代码不认它，回滚无影响）。不加表、不加列。
  - 重建增量文件（2026-12-22）：全卷重配后，存储线程把新增的待判处导成文件给判义用，判义不必再逐卷读这个接口。每份卷一个 JSON，形状同本接口的整份返回，只含重配前没有、现在还没判的处；另有顶层 `delta: "rebuild"`，每处多一个 `newCandidates`（这次新增的候选词条 id）。`entries` 取自已部署提交的词条，`inBudget` 按重配后的整份卷算。同目录 `gone.ndjson` 是重配后消失的行：`senseId` 不为空表示原来判过，`takenBy` 是接手的更长短语，没有为 null。
  - 短语里的单词（规划 12-17 定）：短语判成义项后，它的固定词不再单独判义，不进清单，也不算进 `pending` / `pendingContent`；空位里的词（set the alarm off 的 alarm、make her way 的 her）照常判。固定词的位置取短语行的 `parts_json`（有空位时每段固定词的起止，连着的并成一段），没有就是整个范围（连写短语）。口径在 `phraseCover.mjs`，队列和 paper_index 计数共用；计数口径记在 meta `pending_rule`（现为 `phrase-fixed-1`），变了写入线程整列重算（fill-paper-counts，一卷一个事务）。短语行没了（重建后不再匹配、以后标误配删行）它的固定词回到待判。短语还没判时，它的固定词挂起（`kind=word` 的 `inPhrase`；短语处另带 `parts`，连写短语为 null），空位里的词不挂。旧数据里已经给这类固定词写了义项的 6,884 处（12-17 生产，其中 legacy 6,244）不清理，读侧照常显示。无迁移（不加表、不加列）。
- `POST /api/paper-dictionary/sense-annotations`：`{ source, ruleVersion, rows }`，source 只收 `agent` / `neighbor` / `single-sense`，ruleVersion 形如 `neighbor-d-v1`，一次 1–5000 行。逐行检查义项属于该词条、该词条是这个位置的候选、blockHash 对得上；不过的行带 reason（`incomplete` / `unknownSense` / `notACandidate` / `blockHashMismatch`）退回，其余照写。
  - 不悄悄改判（BUB-604，2026-12-22）：这一处已经有判断、义项又不同，默认退回 `alreadyJudged`（带现有的 `senseId`）；请求顶层带 `allowRejudge: true` 才改。义项相同的重发算接受，不带标记时原行（来源、规则版本、时间）不动，带标记时更新来源和规则版本。段落文字变过、已经失效的旧判断不算「已有判断」。歧义组定下一个词条后，组里别的候选就不在了，再发退回 `notACandidate`，带标记也一样。
  - 返回 `{ accepted, added, rejudged, same, rejected, touched, generation }`：新写、改判、相同三个数相加等于 `accepted`。
  - `dryRun: true` 只读预演，按同一套规则返回同样的数（`touched` 为 0，没有 `generation`），不写库。改判的包写前先预演，实际改判数和预演差超过 5% 就停。
  - 进程内的 `index.writeSenseAnnotations` 默认 `allowRejudge: true`（回填、检查用），HTTP 接口默认 `false`。

### 7.2 同形词和义项改挂

- `otter-data/shared-forms.json`：`forms` 是白名单，列出的词形（found、left、rose…）在每个列出的词条下都算候选，成一个歧义组；`exclusive` 列出只归本词头的词形（better、could、people…）。`sole` 列出只归某一个词条、但不是它词头的词形（ads → w:ad、sunburnt → sunburned）；`contested` 列出不是任何词头、却被两个词条都认的词形（lives、leaves、bathing → bath / bathe），两边都作候选，登记表示看过、不是误标。它和 `excludedForms` 不同：excludedForms 是词条自己不认某个词形，这里是两个词条都认、要判义来分。新增两个词条共用的词形而两张表都没写，`verify-otter-sense-queue` 会报错。
- `shared-forms.json` 的 `pointed`（`otter-match-7`，BUB-608）：同样的字母，写法或紧挨着的字不同就是另一个词（LED 和 led、No. 5 和 no、Sun 11.00 和 sun、a saw 和 he saw）。一行 `{ entry, surfaces, when? }`：`surfaces` 区分大小写；`when` 是一串正则，看原文里这个词前后各 24 个字符、词本身换成 `¶`，满足任意一条才算，不写就只看写法。对上了就只归 `entry`，不再看另外四张表。句子会在「Jan. 」后面断开，所以看的是原文不是句内的词。人名（Jan Engelmann、Gao Jun）没有数字挨着，不会认成月份。每行一个匹配指纹（`pointed-form:<entry>`），改了只重配含这个写法的卷。
- 缩写的出现行（BUB-620，`abbreviations.mjs` 的 `occurrenceWord`）：1–2 位钟点数字（可带 :mm）后面的 am / AM / pm / PM 归 w:a.m. / w:p.m.；缩写表里标 `apart` 的（IT、WHO、SAT、ER、AIDS）大小写一字不差、旁边不是全大写的词时，哪个词条都不归，也不记成没收词，短语里的 it、who 也不拿它配。US、AD、STEM 不标：同形的词条里有「美国」「公元」「理工科」义项，靠判义分开。新加的缩写和已有词形同形时，标 `apart` 和补义项二选一（abbreviations.test.mjs 会查）。
- 查词：全大写缩写和别的词的变形只差大小写时（LED / led），小写给那个词，LED 照原写法查。`sole` 里归原形、又另有词头的（saw、felt），词条页先列原形的义项（form-bases.json 的 `sole: true`）。
- `otter-data/sense-moves.json`：旧义项的去处，值是新义项 id，`null` 表示没有对应义项。两张表：`moves` 是从同形词条里撤下的义项，写入线程不自动执行，走 §7.8 的接口（补录脚本 backfill 仍按它写 `legacy-moved`）；`rehome` 是词条合并用的，写入线程每次对账先看文件内容摘要（meta `sense_moves_digest`），变了才跑，只处理新加的键（处理过的记在 meta `sense_moves_rehomed`）：标注按同一位置换到新义项所在词条，来源、规则版本、判义时间照抄，旧行删掉；该位置新词条已有标注的只删旧行；`null` 的不动。然后才做同一轮的增量重建，所以词条合并后保留词条的新行直接是已判。12-21 以前是复制一份（source=`legacy-moved`、旧行还留着）：以前的库没有这份记录时，`REHOMED_BEFORE_RECORD`（senseMoves.mjs，当时的 28 个键）都算处理过，那些行不动，去处的判义后来被清掉的也不补回。每处写一行日志（actor `auto:rehome`，规则版本 `rehome-<摘要>`），可按 §7.8 撤回。文件读坏时告警（`ALERT sense-moves.json unreadable`）并跳过这一步，对账照常。
- 读的一侧：用户库里存的旧义项 id 不改写，读时用 `otter.judgedSense(entryId, senseId)` 或 `entryRedirects().sense(senseId)`（`{ senseId, entryId, moved }`）解析到去处；去处为 `null` 时按词条显示、没有本文义，不拿第一个义项顶上。

### 7.3 超纲词

- 分类：`shared/paper-dictionary/strayWord.mjs` 的 `createStrayClassifier({ known, lemmas })`，`classify(fold)` → `{ kind, lemma, base, entryId }`。kind：`contraction`（can't、author's）、`inflection`、`derivation`、`rootOfListed`（课标只列了派生词的词根，arrange ← arrangement；词根须是 ECDICT 动词、5 个字母以上）、`compound`（这五种 entryId 指向课标词条，都算已知，和派生分开统计）、`offList`（entryId `x:<lemma>`）。课标表就是词条的 lists 3000/3100 标记（和附录 2 只差几个拼写变体，变体已在词条里），不另存一份；说明 6 规定构词法能得出的词不单列，所以派生和合成不算超纲。分类器不管专名，出词表时按 stray_word 的大写比例另滤。
- 词条：`otter-data/extra-entries.json` 由 ECDICT（MIT）离线生成，收分类为 offList、有中文释义、且是考试词或卷子里出现过的词，`data_json` 是 `{ headword, phonetic?, glosses:[{pos, zh}], tags?, rank?, name? }`。释义默认取 ECDICT；`scripts/paper-dictionary/extra-entries/gloss-overrides.json` 里有的词用那里的（按卷子里的真实用法改写，人名地名写明是人名地名）。同一文件的 `added` 是另外补的词：ECDICT 收不进来、卷子里又有的口语词、常用缩写、国名地名和语言名、被当成别的词变形的专名（Mars），原词优先于还原后的词形；已有 w: 词条或词形的自动让位。`name: true` 标专名（国名地名、民族语言、人物、机构网站、缩写、月份），不算超纲词：界面不标「超纲」，单元包照旧算专名。有没有 x: 词条不说明一个词是不是超纲，判断只看分类器和大写。服务对账时按文件 version 整批替换 `source='ecdict'` 的行，别的来源不动。读：`getExtraEntry(index, 'x:<lemma>')`（`server/paper-dictionary/extraEntries.mjs`）。
- 查词：点词、听力原文、查词框、词条页和生词本查不到 `w:` 词条时退到这里（`otter.findFallbackId`、`server/paper-dictionary/extraEntryCards.mjs`，BUB-595），直接读部署里的 JSON，不查侧库。词性、音标换成词典写法；没有例句、频次和本文义。以这个词开头的短语优先于靠去尾猜出的超纲词（according 不给 accord）。`x:` 撤掉、词升成 `w:` 后，旧 id 给正式词条，生词本下次列表时改挂。
- 查词：点词、听力原文、查词框、词条页和生词本查不到 `w:` 词条时退到这里（`otter.findFallbackId`、`server/paper-dictionary/extraEntryCards.mjs`，BUB-595），直接读部署里的 JSON，不查侧库。词性、音标换成词典写法；没有例句、频次和本文义。`name: true` 的不标「超纲」；带重音的写法去掉重音找 `x:`（Galápagos）；短语连写成的一个词给那个短语（anymore → any more）。以这个词开头的短语优先于靠去尾猜出的超纲词（according 不给 accord）。`x:` 撤掉、词升成 `w:` 后，旧 id 给正式词条，生词本下次列表时改挂。
- 连字符词（BUB-595）：双击只选中一段时查整个词（`wordToken.mjs` 的 `wordAtSelection`，数字开头的 10-minute 也算词）；整词没有词条时逐段给，查得到的（含超纲）给链接，查不到的照原样写，一段都查不到才说「暂未加入」（前缀词 anti- 这类例外：前缀本身有解释，照出）；句中大写又查不到的（James、Beijing）说「可能是人名或地名」，句首大写和全大写缩写照旧。
- 缩写（BUB-595）：`shared/paper-dictionary/contractions.mjs`（数据 `data/contractions.json`）拆成几个词逐个给链接，一种以上的读法都列；不立缩写词条。名词所有格仍归名词。
- 字母缩写和序数词：`shared/paper-dictionary/abbreviations.mjs`（封闭的表 `data/abbreviations.json`）认 a.m.、U. S.、D.C.、10 am 的 am、No. 9、CO₂、LED，点其中任何一段都算点了整个缩写；有词条的给词条，没有的、词条和普通词同形的（U.S. 和 us）只出释义卡。数字后面的单位连数字一起认（2.5 m、£520m）；这类和 20th 只有释义，不给「加入生词本」。这一处的出现行挂在别的词条上时查词和生词本都不用它。20th、1980s 由 `numberCompound.mjs` 的 `numeralSenses` 现算。
- 两个词条共用的词形（lives、leaves、ad、ads、bases、lain，BUB-595）：`otter.sharedForm` 先给一个，另一个写「也可能是」；lives、leaves 按前后的词分名词动词（`sharedForms.mjs`）。w:bee 的 been、w:ski 的 skies 是标错的词形，查词不认（`WRONG_FORMS`）；匹配器还认，下一次全卷重建时从词条里删。
- `stray_word.lemma`：服务每轮对账给 lemma 为空的游离词补原形（每轮最多 5000 个词形），新卷在下一轮补上。

### 7.10 换词条（BUB-401，2026-12-28）
- 用在哪：一个写法两个词条都认（`meaning`、`analyses`），判到了错的那个。判义时另一个候选的出现行已经删掉，直接改判会拒 `notACandidate`；误配的 `clear` 又不许清 `agent` 来源。同一个词条里改义项照旧走判义接口。
- 写：`POST /api/paper-dictionary/sense-switches` `{ action: switch|revoke, reason, ruleVersion, rows?, dryRun?, expect? }`，权限、预演、指纹和 7.9 一样，对不上 409 `OTTER_SWITCH_PLAN_CHANGED`、什么也不写。switch 一次 1–20 行，每行 `{ paperId, blockKey, sentence, start, end, surface, blockHash, from, to }`：`from` 是现在的义项编号，来源不限；`to` 是另一个词条的义项。预演和执行都在写入线程。
- 拒收：`incomplete`、`duplicate`、`unknownBlock`、`blockHashMismatch`、`surfaceMismatch`、`notShared`（两个词条没有都登记在 shared-forms.json 的 `forms` 或 `contested` 这个写法下）、`unknownSense`、`oldMismatch`（现在的义项不是 `from`，或这一处还挂着别的单词判义；回 `now`）、`misfit`（新词条在这一处标过误配）、`sameBatch`（同一批在同一处换两次）。
- 一个事务做完：删旧判义（别名定位上的也删）、写新判义（来源 `agent`）、出现行原地换词条、日志 `sense-switch`；两边词条的统计按这几处的差额更新，generation 加 1。中途出错整批退回。不排整卷重配。重配、返修、全量重建都按判义套回，不会变回旧词条。
- `sense_annotation.switched_json`（可空）：换之前的旧判义原行和当时的位置，跟着这一行一起搬。早一版的库在写入线程打开时补这一列。
- 撤回（`revoke`）：不传行，按 ruleVersion 整批撤，旧词条、旧义项、来源、规则版本、判义时间都放回；返修搬过位置的放到现在的位置。撤不了的保持现状，列在 `notRestored`：`rejudged`、`reworded`、`senseGone`、`misfit`。后来又被别的批换掉的拒收 `switchedLater`，先撤后一批；卷不在库里的拒收 `unknownBlock`。日志 `sense-switch-undo`。
- 难度：已发布的篇用冻结档，不变。「本卷词汇」和词条页次数读出现行，跟着变。
- 回滚：旧代码照常读新判义，但不认 `switched_json`，撤不了这种批次。写过换词条以后要退回旧代码，先用新代码把各批都撤完再退。

## 8. 写入时机与上线

- 服务进程只读 otter.sqlite：写库的只有常驻写入线程（`otterWriterWorker.mjs`，代码在 `otterWriter.mjs`），对账、判义写回、WAL checkpoint 都在那里跑，读题库用它自己的只读连接，和主线程同一套模块（`otterPublications.mjs`）。主线程启动时 `forbidMainThreadOtterWrites()`，之后主线程以写方式打开 otter.sqlite 直接报错。读函数在主线程的只读连接上，签名不变。写入线程崩溃：进行中的请求回 503，按 1 s、5 s、30 s、30 s、30 s 重启并重新对账（没提交的事务 SQLite 自动丢弃，结果和干净重建一致）；第 5 次连续崩溃后不再重启，读照常、写回 503，告警看板出现 `component:otter-writer`。关停时写入线程在下一步停下、回滚未提交的卷，主线程最多等 10 s。
- 对账（`otterService.mjs` 发号、写入线程执行）：发布、软发布、返修新版本、回滚后（afterPublish）几秒内对账，另外每 5 分钟对账一次（撤回等不走 afterPublish 的变化也在 5 分钟内跟上）。新卷、换版本、换可见范围的卷整份重建；词条形态变了只重建受影响的卷，匹配算法版本变了才全部重建（§8.1）；不再是当前发布的卷删除；按受影响词条增量重算。一次只建一份卷，卷与卷之间停 300 ms。失败只记日志和 `paper_index.status='failed'`，不影响发布。
- 文件不存在或 `index_enabled` 不是 1 时什么都不做，读函数返回空（`ready=false`）。
- 命令行工具（补录脚本）直接用 `createOtterWriter` 写库，不经过服务；所有写连接 busy_timeout 5 s，和服务的写入线程抢锁时最多等 5 s，等不到报 SQLITE_BUSY 退出、重跑。
- 旧卷补录：`scripts/paper-dictionary/otter-index/backfill.mjs`，演练 `--out <临时文件>`（不启用），正式 `--enable`（生产库写入，要 Owner 单独授权）。git 里已判义的 33.4 万行迁成 `sense_annotation`（source=legacy）。
- 本地开发：`node scripts/paper-dictionary/otter-index/build-local.mjs --out <文件>` 用仓库里的样卷造库。
- 环境变量：`QUESTION_BANK_OTTER_INDEX_PATH`（库路径），`QUESTION_BANK_OTTER_INDEX_ENABLED=0`（关掉服务端对账和读，不起写入线程；写入线程出问题时的退路，改它是生产配置变更，要 Owner 点头），`QUESTION_BANK_OTTER_HOLD_FULL_REBUILD=0`（放行全量重建；不设时需要全量只告警、不跑，见 §8.1）。

### 8.1 词条改动的增量重建

**改 `otter-data` 的词条形态（headword、variants、forms、短语 pattern、单词进出 3000/3100 或教材表、shared-forms.json）会触发受影响卷的重建。** 推这类提交前先告诉「搭好獭獭词典存储和自动进词」线程，由它定上线时机。只改释义、例句、relatedPhrases、lists 里不影响收录的部分，不触发重建（entry 表照常同步）。

- 受影响的卷：写入线程启动后算出每个词条的匹配投影（`matchKeysFor`），和 `entry_match_key` 里的旧投影比。新增、删除、短语改动、单词改 headword 时，取新旧词元集合的并集；单词只增删词形时，只取增删的那几个词形。然后分片扫 `block.text`，用匹配器自己的切词和折叠：单词词形命中任一词元、短语的字面词元全在，这份卷就算受影响。结果是匹配器真实结果的超集（旧行一定有它的词元在原文里），不建倒排表。288 卷合成库全扫约 0.95 s，单片最长 4.2 ms（写入线程里）。
- 重建：受影响卷的 `paper_index.matcher_version` 置成 `stale`，和新的 `entry_match_key` 在同一个事务里写。之后照常逐卷重建，切片、卷间歇、中途 checkpoint、统计 dirty 重算全部沿用。同一段文字的其他卷、没重建的卷里别的词条（如新增 boarding school 后 school 的计数），由受影响词条的统计重算一起更新。
- 游离词原形：原形取决于整套已收录词形（进出课标表的词条会改变 accommodated 这类词的原形），所以 meta `stray_classifier_version` 存「分类规则版本:已知词表摘要」，摘要变了就把所有游离词的原形按词形分页重算一遍（只重写变了的行，断点续跑）。上线第一次会因为格式变化走一遍。
- 判义：`sense_annotation` 按锚点存，重建时按锚点和 blockHash 套回，位置没变的判义原样保留，senseSource 不变。
- **共有词形变了，旧判要重看**（BUB-401）：判义只见过当时的候选，写法后来登记成两个词条共有，旧判不会自己退回（12-28 查出 meaning、drawing 等 70 处判错词条）。改 shared-forms.json（登记、加词条、撤、并、改归别的词条）后，推前检查 `verify-shared-form-review.mjs` 会红，写明哪几个写法。做法：`shared-form-review.mjs --sql` 出一条只读查询，服务器上跑一次；`--rows` 看每个写法几行，`--todo` 导出要重看的行；判完或逐条写明原因，`--record` 记账，和那次推送一起进。判错词条的等上线后用 7.10 改。
- 扫描只对开始时那一版词条投影有效。词条文件只随部署变，部署会重启进程，所以中途新发的卷本来就用同一版词条建，不用再扫。
- 全量重建只在三种情况下发生：`OTTER_MATCHER_VERSION` 变了（匹配算法改了）；库里没有 `entry_match_key`，而且 meta 的 `matcher_version` 对不上当前词条（库是别的词条建的，不知道旧投影）；以及手动清掉 key 表。全量时把所有卷置 stale，打 `ALERT full rebuild of every paper` 日志，原因写进 meta `full_rebuild_reason`。默认只告警（告警看板 `otter-full-rebuild`），不跑，新发的卷照常建：白天不让 15–30 分钟的全量自己跑。放行办法：挑低峰在生产 .env 加 `QUESTION_BANK_OTTER_HOLD_FULL_REBUILD=0` 并重启服务（属于生产配置变更，按授权规矩办），全量跑完（对账日志结束）后去掉再重启。改 `OTTER_MATCHER_VERSION` 的提交要在上线说明里写「需要放行全量」。
- 开关的范围：它只拦上面三种全量。词条或匹配投影改动走增量，哪怕命中大部分卷（首词变形、常用词的 form）也不拦，部署后自动重建。所以估算命中超过一半卷的增量提交，上线说明必须写估算卷数和时长（12-15 生产 305 卷实测 28 分钟：建卷 950 s、词条统计重算 596 s；按「约 15–30 分钟，有导题 finalize 并发时取上限」写），报协调时加一句「窗口内不要同时跑批量软发布或导题 finalize」。推送时机（规划 12-16 定，替代原先的 PT 9:00–14:00 窗口）：避开 PT 2:30–4:30 的判义任务，不和批量软发布、导题 finalize 同时进行；一天最多一次全卷重建，同一天有两笔会触发的，合成一次推或挨着推（后一笔在前一笔部署完再放，重启会打断前一笔的重建，重启后从没建完的卷续上）；上线说明写估算卷数，估时按 15–30 分钟；推送前后 30 分钟不放别的推送，重建期间不重启服务。词条形态改动推前先过规划线程验收（词条清单 + 本地改前改后对比），再告诉本线程定时机；按批量软发布的停止线盯（主线程单次卡顿 >2 s、WAL >512 MB、memory.events 的 max/oom 不为 0 就报规划）。WAL 要按每次 checkpoint 的帧数看，不看结束时的文件大小（每次 checkpoint 后 WAL 从头写、文件缩回 64 MB）：写入线程除每 60 s 外，WAL 文件过 96 MB 也做一次 PASSIVE checkpoint（不挡读），每次日志带帧数折算的大小，过 256 MB 记 `ALERT otter WAL`，过 512 MB 记 `ALERT otter WAL stop line` 并设告警条件 `otter-wal-stop`（写明全卷重建中），对账结尾记本轮 WAL 峰值；单片超过 1 s 记 `ALERT writer slice`。每次全卷重建后报 WAL 峰值、内存（memory.current、memory.stat 的 anon 和 file、memory.events 的 high）、主线程最长卡顿。12-16 PT 12:40 按量 checkpoint 上线后的首次全卷重建（升 20 个正式词条，15929fe7）：304 卷 920 s，单片最长 310 ms，WAL 峰值 128.5 MB，cgroup 最高 2.736 GB（文件缓存 2.1 GB，匿名约 0.6 GB），high 事件 259（12-15 那次 7 万），loop-stall 0。估算用生产只读的 `papersWithTokensSteps` 同口径。
- 推前快照（Owner 2026-12-20 定）：用 `sqlite3 .backup` 打到数据盘 `/srv/eqb-paper-storage/otter-snapshots/`，文件名 `otter-pre-<事由>-<UTC 时间>.sqlite`。这个目录只留最近 2 份。每打一份新快照，先对要留的两份跑 `PRAGMA integrity_check`，都是 ok 再删掉更早的（连同 -shm/-wal）。打之前先确认数据盘剩余空间够放一份（约 1.8 GB）。
- 一次性迁移：没有 key 表、但 meta 的 `matcher_version` 正好等于当前词条摘要时，直接写 key 表，并把各卷的 matcher_version 改成算法版本，不重建，日志 `match keys written for N entries; M papers kept, no rebuild`。
- 听力原文切句的输入版本 `OTTER_LISTENING_INPUT_VERSION` 取自 `shared/listening-sentences/lineWraps.mjs` 的 `LINE_WRAP_RULE_VERSION`（服务端合并句规则，BUB-478）。改合并规则的人在那里加一，只重建有 `block_kind='transcript'` 块的卷。BUB-478 的合并在 12-11 06:10 PT 那次全量重建前已上线，生产索引已经是合并后的句子，所以首版不重建。meta 里还没有这个值的库，直接记下当前版本，不重建。
- 原文里印着的题号（`[6] Sorry…` 是 BUB-638，3 份福州卷；`…attention. (5)`、`⑥I just…` 等是 BUB-665，52 份）：页面、题本和解析 PDF 读出时去掉（`shared/listening-sentences/printedQuestionMarks.mjs`），索引仍存带题号的句子，不为它重建。按索引句子取连读标注时用 `readForPaper(paperId, { printedMarks: true })`，偏移才对得上。
- 名词所有格（`otter-match-4`，BUB-562）：先查整个词；查不到、又是名词所有格（`author's`、`students'`，直弯撇号都认）时按去尾后的词查，位置只盖名词。`it's`、`that's`、`let's` 等缩写和代词由 `shared/paper-dictionary/nounPossessive.mjs` 的封闭表挡住，不去尾；没有词条的（人名等）仍按原样进游离词。点词时整词选区（带 `'s`）按去尾后的结尾对出现行。改这张表要升 `OTTER_MATCHER_VERSION`。
- 语法填空含空句的输入版本 `OTTER_GRAMMAR_FILL_INPUT_VERSION` = otterMatch 的 `GRAMMAR_FILL_GAP_RULE`（12-19 起 `gap-tokens-1`，12-27 起 `gap-tokens-2`）。语法填空题组（groupId 含 grammar-fill）里带空的句子，空（`__56__`、`57.____`）和括号提示词（`(be)`）处断开，其余词照常匹配，短语不跨空；只有一种例外（gap-tokens-2，BUB-724）：括号里是动词、后面紧跟小品词或固定名词的（`__63__ (carry) out`、`(take) place`），按「提示词＋后面的词」认动词短语，两段分开高亮，提示词本身不另成单词行；in、at 只认带宾语位的短语（engage in sth），to 后面接动词原形的不认；不带空的句子和完形、七选五不受影响。改这条规则的人在那里改版本，只重建有 grammar-fill 题组的卷（全量重建的规矩照 §8.1：一天一次、避开 PT 2:30–4:30）。meta 里没有这个值时：库里已有 entry_match_key（生产的老库）就重建，没有（新建或直接全量建的库）直接记下当前版本。
- 测试：`scripts/verify-otter-incremental.mjs` 用仓库里的真实样卷，覆盖新增短语、改变体、删词条、短语压在单词上、同文两卷、迁移、暂停开关、算法版本和听力版本。每种情况都和按新词条全量重建的结果逐表逐行比对。

### 8.2 统计按位置差额

发卷、撤卷、改版、判义写回（含歧义候选落定）都走同一套差额，在写出现行的同一个事务里一起提交，不再把触及的词条整条重算（旧做法一份卷约重扫全库 78% 的出现行）。

**只写有变化的行（BUB-591）：** 逐卷重配（一次 ≤20 份）不再整卷删掉重写。先算出这份卷应有的 block、occurrence、stray_word，和库里的逐行比：同一处、同一组候选词条而且各列都相同的行原样留着（id 不变），只改了几列的行只更新那几列，其余才删、才插；一处的候选组合变了就整处重写。差额只算有变化的位置（词条 + 去重键 + 句 + 起止），entry_group 只写前后不同的题组。卷的层级、年份或可见范围变了，全部位置都算变了。
- 开事务之前先把同一套计划算一遍，把要动的页读进内存（只读，中间可以插进别的写入）；进了事务再算一遍，以事务里那次为准。读完时若有另一份卷的写入还开着，就等它写完，不记失败；开事务前再查一次当前发布，卷已换版或撤下就放弃这次。原因：冷文件上一份卷占写入 10 秒，其中 8 秒是删旧行时读盘。
- 整卷仍是一个事务：中途停下或出错就全部回滚，重来时从头比，不会留下半份卷。
- 一次超过 20 份也这样做（BUB-788）。只有两种情况仍整卷删掉重写、最后统一重算：新卷超过 20 份（首建），或者统计本来就要全部重算（`OTTER_STATS_VERSION` 变了、跨年）。
- 一份卷的行、层级、年份、可见范围都没变时，只写 `paper_index` 这一行和卷计数，generation 照样加 1。比对之后、写之前如果有别的写入提交过（比如撤销误配，会把 `matcher_version` 置空等重配），就在事务里重新比一遍，不沿用旧结果。
- 差额更新不会顺手改正以前算错的统计，所以超过 20 份的重建会清掉 `stat_audit_full_at`，下一次 4:00 PT 的自检就核对整库。
- 日志每份卷一行 `N rows in, N updated, N out of N stored; writer held N ms`。

- 范围：这份卷改前改后的出现行，加上同文去重里和它同一处（词条、去重键、句号、起止）的其他行（`block_hash` 索引查，含本卷里同一段文字的另一份）。只在这些位置重选代表行（`rep_public`/`rep_all`），别处的代表行不动。
- 计数：`entry_stat`、`sense_stat` 加上「新代表的贡献 − 旧代表的贡献」。各字段：

| 字段 | 怎么更新 |
| --- | --- |
| gaokao、mock、unassigned_gaokao、unassigned_mock | 按代表行加减 |
| gaokao_recent5 | 按代表行加减（近五年起点变了走整库重算） |
| by_year_json、by_group_type_json | 每个键按代表行加减，减到 0 删键（年份集合随之正确） |
| papers（去重后的卷数） | 不能按行加减：按「这份卷对这个词条有没有有效行」的改前改后 ±1 |
| sense_stat.gaokao、mock | 按代表行的义项加减，两项都为 0 删行 |
| 代表标记 rep_public、rep_all | 不加减：受影响位置内重选 |

  真题卷数 n/37、首次和最近出现这类读时由出现行或 by_year 算，不存。
- 兜底：差额会把某个值减成负数时，说明存量已漂移：存 0（不写负数），这个词条记进 `stat_dirty`，下次对账整条重算；次数和最近 20 个词条记在 meta `stat_drift`，写入线程打 `ALERT stats drift` 并亮告警 `otter-stats-drift`。首次建库和统计规则变更（批量）仍然标 dirty，最后整库重算一次；新学年、`OTTER_STATS_VERSION` 变了也整库重算。
- 漂移自检：写入线程每天 4:00 PT（判义任务之后的低峰）轮转抽 200 个词条整条重算，和存量比，不一致就修正、日志点名、告警看板 `otter-stats-drift`。每周做一次整库核对。meta：`stat_audit_cursor`、`stat_audit_day`、`stat_audit_full_at`。
- 对账进行中信号：主线程 `otterIndexService.writerState()` 带 `reconciling` 和 `since`，别的重活可以等它结束。
- 测试：`scripts/verify-otter-stat-deltas.mjs`：逐卷建库、发撤改三份卷、同文两卷换代表、判义写回、随机 200 步（每 20 步）都和整库重算逐行比对；改坏一个计数，自检能找到并修好。
- 实测（289 卷 64.8 万出现行的合成库）：发一份真题卷建索引加差额共 0.41–0.43 s，写入线程最长单片 24 ms（改前建索引 0.35 s 加重算 4.5 s）；撤一份卷 0.17 s；判义写回 500 行 0.36 s。

### 8.3 词条列表小表（读侧第二步，第一笔：只建表和回填）

`listEntryOccurrences` / `listEntryPassages` 现在每次都扫这个词条的全部出现行（常用词冷读一百多 MB）。第一笔只把读它们要的东西预先存好、回填、核对，**读路径不切**（切换是下一笔，三处查询走 insights worker，主线程加防回退）。

- occurrence 加列 `tier_rank`（真题 0、模拟 1）、`year_key`（−年份，无年份 1）：卷的列表顺序抄到行上。新写的行带上；老行由写入线程按卷补（每卷看首尾两行判断，500 行一个事务）。
- 覆盖索引 `occurrence_list_public` / `occurrence_list_all`：`(entry_id, rep_x, tier_rank, year_key, paper_id, ordinal, sentence, start_cp, end_cp, role, group_type, sense_id, ambiguous)`，一页 id 只读索引。补完列后由写入线程建（单条语句，在写入线程里跑，不占主线程）。旧的 `occurrence_rep_*` 在列表表索引建好后由写入线程删掉（规划 12-13 定，从「切换那一笔」提前）：EXPLAIN 核过 560 条语句，写入和核对路径都不用它们，只有没有生产路由的旧读法（listEntryOccurrences / Passages）会用；删后例句回退仍走 occurrence_list_*，篇章回退改走 occurrence_entry（本机冷读 w:the 98→135 MB），所以快读遇到 dirty 改为返回「更新中」，旧读法只留给测试（见下）。每次 reconcile 只删一个：先分片按索引顺序读一遍（每片让出，避免冷盘一条 DROP 超过写入超时），再单条 DROP。删前打快照，按侧库迁移报备。
- `entry_facet(entry_id, audience, tier, year 0=无, group_type, sense_id ''=未判, role, ambiguous, n)`：这个词条每种分面组合的代表行数（答案行、歧义行也存，读时按 viewer 和 ambiguous 过滤）。总数 = 符合筛选的行相加，分面 = ambiguous=0 的行按列相加。
- `entry_group(entry_id, audience, paper_id, group_id, group_type, tier_rank, year_key, ordinal, ordinal_any, hits, answer_hits, stem_hits, first_id, first_any_id)`：每个题组一行，只数非歧义代表行（`stem_hits` 是 hits 里题干行的数目，`list-tables-2` 加，见 §8.4）；不带答案的 viewer 用 `ordinal/hits/first_id`（不含答案行，first_id 不会是只在答案里的句子），带答案的用 `ordinal_any/hits+answer_hits/first_any_id`。卷数仍取 `entry_stat`。
- 两张表都是 WITHOUT ROWID、只有主键一棵树（一份卷的写入少动页）；读时按 (entry_id, audience) 前缀取出后排序。
- 维护：整条重算（`writeCounts`）整条替换；发卷/撤卷/改版/判义写回在 §8.2 同一个事务里：分面按旧代表 −1、新代表 +1；题组对这份卷按新行算好、只写前后不同的（BUB-591），对同文他卷里代表变了的 (词条, 卷, 题组) 和判义写回的位置按行重算。分面减成负数：存 0、整条重算、计数记 meta `list_drift`。
- 回填（写入线程，每轮对账最多 60 s，没做完 1 秒后接着下一轮；`QUESTION_BANK_OTTER_LIST_TABLES=off` 暂停）：补列 → 建索引 → 按 entry_id 顺序逐个词条整条写（游标 meta `list_tables_cursor` 和这个词条同一事务，重启接着做；被写入打断的词条重试两次，仍不行标 dirty）。游标之前的词条差额照常维护，之后的不动。做完写 meta `list_tables_version`（`OTTER_LIST_TABLES_VERSION`）。
- 回滚保护：meta `list_tables_generation` 只在等于 generation 时跟着 bump；旧代码写过（generation 走了它没跟）再上新代码，表清空、各卷首尾行核对后重来。`paper_counts_generation` 同样改成只在相等时跟。
- 可读判断 `tablesReady()`：listsReady、版本对、列补完、索引建好、generation 一致。快读函数 `listEntryOccurrencesFast` / `listEntryPassagesFast` 已写好但不接路由。分面漂移另打 `ALERT list tables drift`。
- **更新中（规划 12-13 定）**：词条在 `stat_dirty` 里（批量写、失败卷、差额减成负数；标记和改行同事务）或题组首行已不在时，快读不再按现读法回读整条（常用词冷读几百 MB），返回空结果加 `pending: true, updating: true`（例句 `{ total: 0, facets, items: [], nextCursor: null, pending, updating }`，篇章 `{ total: 0, items: [], pending, updating }`）。dirty 不能久留：每轮对账开头、每卷之后和结尾都重算 dirty 词条；对账结束或判义写回后仍有 dirty，30 s 后再对账一次（只提前不推后：已定的更早对账照旧；连续 3 次没减少就不再加，留给每 5 分钟的对账和告警）；任何词条 dirty 超过 10 分钟告警 `ALERT dirty entries`（条件 `otter-stat-dirty`，带词条数），清掉后撤销。**切读路径那一笔的验收项**：词条页「在卷子里」一节和词频看板接住 `updating`，显示「更新中，稍后刷新」，用现有加载或空状态样式，不新增组件。
- 旧读法 `listEntryOccurrences` / `listEntryPassages`（每次读该词条全部行，没有列表索引撑着）已从对外接口拿掉，只留在 `index.reference` 给测试当对照（verify-otter-index、verify-otter-stat-deltas）；otterService 的只读门面也不再转发。server/ 下除 otterIndex.mjs 外不得引用（verify-otter-index 检查）。
- 核对：每天 4:00 PT 的自检同时比小表（只比已回填的词条），不一致修正并告警 `ALERT list tables audit`；整库核对就是这次自检的整库版。
- 测试 `scripts/verify-otter-stat-deltas.mjs`：随机 200 步每 20 步，小表和整库重算逐行一致，快读和现读法在四种 viewer（员工×答案）× 15 种筛选/翻页下逐字段一致（含同文 alsoIn、答案行）；回填分 60–90 次跑完、中间穿插发卷撤卷判义，和整库重算一致；generation 错位后重来；最坏同文卷（本库最大卷的真题公开副本）发、撤单步最长 22–29 ms（写入连接手动 checkpoint，同口径 main 12–15 ms）。
- 慢步日志：`[otter-index] slow step` 行加上这一片的读盘 KB（/proc/thread-self/io）和最后取用的 SQL。
- 写入线程上单条迁移语句不让出（生产建两个列表索引一步 5.2 s）。主线程等写入线程：写请求默认 30 s，reconcile 不限，memory() 5 s（只给健康页，排在这类步骤后会超时一次，不影响写入）。以后若有单条语句可能超过 30 s 的迁移，要给对应请求单独放宽超时。

### 8.4 切读路径（第二笔）和计数口径

**计数口径（规划 12-10 定，12-15 重申）**：词条对学生显示的一切数字（徽章「n/37 卷真题」、逐年竖条、近五年、词频看板排序、「在卷子里」篇章和每组次数）只算学生读到的地方：正文、听力原文、选项和选项库（role `passage`、`option`），每处同文只算代表行。**不算**：题干（`stem`，如 "Who is the man?"）、答案块（`answer`）、歧义行、续写题给的段首提示「Paragraph 1: / Paragraph 2:」。卷数 = 有这类地方的真题卷数，只在题干里出现的卷不算。`entry_stat` / `sense_stat` 照旧含题干（判义、核对、差额沿用），读侧不再用它们当显示数。

- 读法：`realPapers({viewer})`（看得到的真题卷数、年份范围、近五年起点）、`entrySummaries(ids, {viewer})`、`boardRowsSteps({viewer})`（生成器，分步让出）、`entryPassageGroups(id, {viewer, tier, groupType, senseId, limit 50, sentences 5})`。计数从 `entry_facet`（`ambiguous=0 AND role IN ('passage','option')`）加；卷数从 `entry_group` 的 `hits > stem_hits`；篇章组的次数 = `hits − stem_hits`，句子和「考过」（选项行）只取 passage/option。未就绪返回 `pending`，词条 dirty 返回 `updating`。
- `entry_group.stem_hits`：`OTTER_LIST_TABLES_VERSION` 升到 `list-tables-2`，上线后写入线程清空小表重新回填（生产上次约 107 s，期间读侧返回 pending，前端显示「更新中，稍后刷新」）。
- 续写段首提示：建索引时不收（`isWritingPromptHeading`：写作题组、句首、词形 paragraph、句头符合 `^\s*paragraph\s+\d+(?:\s*[:：.]|\s)`，冒号可有可无：2021 浙江 1 月卷两处没有冒号）。已建的库靠 meta `writing_prompt_rule`（现 `paragraph-heading-2`）：规则变了的那次对账，写入线程用同一判断就地删掉这些行（同一事务标 dirty、刷每卷计数、bump），不整卷重建。12-15 生产快照副本演练：563 行、282 份卷（快照 561 行 / 281 卷带冒号 + 2 行无冒号），每卷一个事务，总 3.5 s，最长一步 272 ms；句首之外没有别的词条落在这些位置。
- 例句（`senseExamples`）同样跳过题干行。
- 只在 insights worker 里读：`otterSummary` / `otterBoard` / `otterPassages`（`otterReads.mjs` 整形成 git 版同样的形状；看板每个受众一份缓存，generation 变了且距上次 ≥60 s 才重建，重建期间先给旧的）。主线程调这些读法抛 `OTTER_MAIN_THREAD_LIST_READ`。
- 回退开关：`QUESTION_BANK_OTTER_READS=git` 回到 git 聚合（留一个发布周期）。

### 7.4 近邻判义复核（review-2）
- 规则版本 `review-2`（2026-12-11，取代按单日一致率直接停用的 review-1）。只复核 `neighbor` 来源；不一致的交盲裁（A/B 随机，看不出哪边是近邻），裁定近邻错才算错，两说都通算可接受，挂错词条记为匹配问题、单列上报不计对错。
- 停用：7 天滚动合计一致率 < 95%，或少数义项合计（≥10 处）< 90%；单日 < 85% 立即停。结果逐次追加到样本库 `review-results.ndjson`（带 `rule` 和 `decision`），停用、启用写进 `manifest.json`（`disabled`、`disabledReason`、`enabledReason`）。
- 停用判断不计已停用词条（2026-12-20 规划定）：每条结果带 `byEntry`（按词条的处数、错数、少数义项处数和错数），`review-decide` 先扣掉 `manifest.heldEntries` 里词条的样本（对的、错的都扣）再算是否过线；没带 `byEntry` 的旧账按原数算。这只是为了不让已经停用的词条拖着停用线：词条从 `heldEntries` 放回时，它在窗口内的样本重新计入，放回当天的日报要报放回前后的两个数。临时整条停用的 26 个分词词条（`gaokao-first-entries.json`）同样适用。
- 短语题包 `phrases` 默认只在 PT 2:00–6:00 跑。`--any-hour` 只给集中判用：集中判期间由判义线程手动带上，每日任务的提示词里不许出现；用了哪几次要写进集中判的结束报告。读头超过 1 秒即停、每卷间隔 3 秒、每天 12 次读这些护栏不变。
- 每日任务上限：每轮 ≤20 卷、按已发出行数计 ≤5000 处写回，串行，5xx 或无响应、单次接口 >30 秒即停。

### 7.5 误配标记（「不是这个词条」，2026-12-13 规划线程定）
- 表：`sense_misfit`（锚点同 sense_annotation：paper_id, group_id, locator, sentence, start_cp, end_cp, entry_id 为主键；surface、block_hash、status `active`/`revoked`、reason、actor、rule_version、updated_at）和只追加的 `sense_misfit_log`（每次 mark / revoke 一行）。不在 occurrence 上加列：重建索引会删掉整份卷的出现行。
- 建索引：套判义结果的同一处，先去掉 active 误配的候选（block_hash 优先，否则比 surface，含七选五 aliases）；歧义组只剩一个候选时不再算歧义。统计、出处、例句、搭配、分级都从出现行来，误配行一起退出，读侧不另加过滤。
- 写：`await index.writeSenseMisfits(rows, { action, actor, reason, ruleVersion, expect })`，rows 每行 `{ paperId, blockKey, sentence, start, end, entryId, blockHash }`。mark：每份卷 captureScope → 记表和日志 → 删这一处这个词条的出现行 → applyScopeDeltaSteps 差额 → refreshPaperCounts，同一事务；写入线程每 500 行一个事务。revoke：改 revoked、记日志，把卷的 `matcher_version` 置空，排一次对账重新匹配这份卷（5–9 s；同卷多处只重排一次），重排完以前读侧仍是误配状态，返回 `pendingRematch: true`。预演：`planSenseMisfits(db, rows, action, { sources })`（只读，主线程只读连接即可），返回 `{ rows, papers, digest, rejected }`；执行时带 `expect: { rows, digest }`，写入线程重算对不上就整批 409 `OTTER_MISFIT_PLAN_CHANGED`，什么也不写，所以执行量不会超过预演。拒收 reason：`incomplete` / `duplicate` / `unknownBlock` / `blockHashMismatch` / `alreadyMarked` / `notACandidate` / `notMarked` / `annotated`（mark 已判义的一处：自动判义先 clear 再 mark；Agent/编辑判过义说明词条没挂错）/ `notAnnotated` / `protectedSource`（clear 默认只认 neighbor、single-sense；legacy 要在 `sources` 里显式写；agent、editor 永远拒收）/ `tooManyPapers`。clear 和 annotated 按 `block.locator` 找判义，七选五 aliases 锚点下的判义 clear 暂不支持（mark 按出现行的 sense_source 也会拒收）。Agent/编辑判过义的一处 clear 拒收、mark 也拒收：这是有意的，那类判义说明词条没挂错，目前没有撤销 Agent/编辑判义的入口（2026-12-15 查过：只有 clear 会删 sense_annotation，且只删自动来源），这类误配暂时改不了；逐处的「撤销判义并标误配」（只给 Owner/编辑、有审计、不走批量）列在后续工单。
- HTTP：`POST /api/paper-dictionary/sense-misfits`（`server/paper-dictionary/senseMisfitRoutes.mjs`）`{ action, reason, ruleVersion?, rows, dryRun?, expect?, sources? }`，只给 Owner 人类账号和导题账号，一次 1–2000 行，reason 必填。`sources` 只用于 clear（2026-12-21 指导验收定，按类清理旧数据）：省略 = `['neighbor', 'single-sense']`；可选值只有这两种加 `legacy`，写了 agent、editor、空数组或别的值一律 400；带 legacy 时 ruleVersion 必填。预演回包带规范化后的 `sources`；sources 不是默认两种时指纹也跟着变（默认的指纹和以前相同），拿另一组 sources 的预演去执行会 409。legacy-moved 仍受保护。`dryRun: true` 只读、不进写入线程、不改 generation；不是预演就必须带 expect。actor 记 `owner:<userId>` / `import:<userId>`。清理流程：先预演，把行数报规划线程，确认后带 expect 执行。
- 规模（2026-12-15 存储线程审查）：revoke/clear 一批连同之前还没重新匹配完的卷（`paper_index.matcher_version = ''`）最多 15 份卷（`MISFIT_REMATCH_MAX_PAPERS`，对账超过 20 份走整库重算），超出的行预演时就拒收为 `tooManyPapers`，分批再来；mark 不重新匹配，不受这个限制。写入线程按卷分块，每个事务最多 4 份卷、500 行（`misfitChunks`），块间让出。`expect` 只在第一块前对整批核对，之后的块若被同时发卷改掉，那部分拒收，执行量仍不超过预演。全量重建等放行（held）时对账不比 matcher_version，返回 `rematchHeld: true`：这些卷要等放行后才重新匹配。15 + 5 的余量只算了同时发卷；同一轮若还有词条变化要重建的卷，三者合计超过 20 份时那一轮仍走整库重算（概率低，发生时 dirty 告警会响）。
- 超时：2000 行分散在很多卷时，后面的块可能超过接口回复超时，调用方收到 503，写入线程仍会把这一批写完；重新预演后重试是安全的（已写的行会是 alreadyMarked / notMarked / notAnnotated）。

### 7.6 Agent 单词判义：虚词不判、盲审（2026-12-16）
- Owner 12-16 03:13 PT 卡片定「虚词不判，只判实词」。名单是 `scripts/paper-dictionary/sense-judge/agent-skip-entries.json`（版本 `agent-skip-1`，89 个词条：冠词，人称/物主/反身代词，指示/不定代词，疑问词和关系词，基本介词 of/to/in/on/at/for/with/from/by/about/than，连词 and/or/but/nor/if/because/though/although/unless，be，not/yes）。have/do、情态动词、as、one/other、up/out/off 等带方向的小词照常判。
- 名单只管 Agent 题包：名单里的词条不出 Agent 题包，不写任何标记，从名单删掉就放回队列。近邻（和单义项）对这些词条有把握时照常写回，不拦；所以虚词有一部分判义是正常的，不是漏网。
- Agent 题包只出真题，同组候选词条的处排在一起、义项只列一次（`agent-pack`）；每天一个任务 1,000–1,500 处，不开并行子代理。
- Agent 写回记进 `picks-ledger.ndjson`（source `agent`），每天抽 30 处盲审（规则 `agent-review-1`）：作答交新起的子代理，不一致交另一个新起子代理盲裁；和 review-2 分开记、分开报。7 天滚动 < 95% 或单日 < 85% 时 `manifest.agentDisabled`，`apply` 拒绝写回。
- 自动两路判光的卷记进 `auto-swept.ndjson`（同 `phrase-swept` 格式），7 天内 daily 不读；之后有 Agent 写回（`release`）或卷重建（列表 `indexedAt` 更晚）提前放回。

### 7.7 真题单义项直判放行名单（2026-12-19）
- 真题默认不走单义项直判（2026-12-10 规划定，`senseQueue.singleSenseOf`）。唯一例外是放行名单 `scripts/paper-dictionary/sense-judge/single-sense-gaokao-allow.json` 里的词条：真题上该词条恰好 1 个义项（折叠义也算）、且不是歧义组时，队列给出 `singleSense`。名单来源是 BUB-518 单义项词条的两轮抽样（47/50 未过；加句中大写和人名名单两条跳过后重抽 50/50），共 808 个（819 减去同时是常见人名/地名的词条）。
- 名单缺失或读坏等同空名单（真题一律不直判）。服务端进程启动后只读一次，改名单（包括清空停用）要重新部署或重启 eqb 才生效。
- 客户端只会去掉 `singleSense`（折叠义、`single-sense-skip-entries.json` 人名名单、句中非句首大写、`thinContext`、唯一义项是小词性 `posFormMismatch`），不会自己补。12-20 名单加派生词第二批 655 个（抽样 49/50，greetings 由小词性规则拦、不放），共 1,463 个。
- 保险：放开后前三天每天 `review --source single-sense --count 10` 抽这批直判写回，计入 review-2、日报单列；错 1 处以上就清空名单、部署停用并报规划线程。

### 7.8 旧义项改挂（BUB-561，2026-12-21）
- `POST /api/paper-dictionary/sense-moves`（`senseMoveRoutes.mjs`）`{ action: move|reattach|requeue|undo, reason, ruleVersion, maxPapers?, rows?, dryRun?, expect? }`，只给 Owner 人类账号和导题账号。改哪些行由写入线程按 `moves` 表推出，调用方不传行（`requeue` 除外），多传参数 400。
- 归类（一处一类，`senseMoves.mjs`）：`merged` 同词条合并，原地改义项，来源不限；`moved` 换到去处词条，来源、规则版本、判义时间照抄；`targetKept` 去处词条在这一处已判，只删旧判义；`requeued` 退回待判，原因 `null`（没有去处）、`legacy`（旧数据抽查不合格）、`phrase`（去处是短语）、`notCandidate`（现行匹配器在这一处给不出去处词条，或已标误配）；同一处别名定位上的多余旧行计 `duplicates`。拒收：`unknownBlock`、`blockHashMismatch`、`staleTarget`。行数对不平就报错，不写；整卷都拒收的卷单列在 `rejectedOnly`，`counts` + `remaining` + `rejectedOnly` 等于表里的总行数。
- `requeue`（BUB-714）：义项不撤、只有几处判错时，只退点名的几处，来源不限（误配接口的 `clear` 不清 agent、editor）。`rows` 1–20 行，每行 `{ paperId, blockKey, sentence, start, end, senseId, blockHash }`。位置、生效的原义项、块指纹都对上才退；有一行不对，预演的 `rejected` 写明原因（`unknownBlock`、`blockHashMismatch`、`notJudged`、`senseMismatch`、`duplicate`、`tooManyPapers`）、`rows` 为 0，执行回 409 `OTTER_SENSE_REQUEUE_REJECTED`，一行也不写。整批一个事务，统计一起改，日志 `move-requeue`、原因 `named`，按 `ruleVersion` 撤回。
- 预演只读，回这一批和剩下的数。执行必须带 `expect: { rows, digest }`，对不上 409 `OTTER_SENSE_MOVE_PLAN_CHANGED`、什么也不写；写每个事务前按卷再核一次，变了的卷跳过、列在 `changed`。一批最多 15 份卷（含已在等重新匹配的），每个事务最多 4 份。
- 换词条和退回的卷 `matcher_version` 置空，下次对账重新匹配，去处词条的行和歧义候选这样才回来；重新匹配前这几处显示为未判。
- 日志写 `sense_misfit_log`：`move`、`move-requeue`、`move-undo`，`detail` 存每一行原样。撤回按 `ruleVersion` 读日志恢复；旧义项已不在词条文件里时 409 `OTTER_SENSE_MOVE_OLD_SENSE_GONE`（先回退词条那一笔），这一处后来又判过（`rejudged`）或已变（`changed`）的不撤。

### 7.9 专名标记（BUB-564，2026-12-27）
- 表 `name_mark`（`nameMarks.mjs`）：锚点同 sense_annotation，不带 entry_id（专名是这一处的事，一处挂几个词条也只有一行）；surface、block_hash（必填，对不上就不显示）、kind、whole_text（整个名字）、full_text + full_from（缩写全称，`text` 同一篇原文里有、`common` 通行缩写）、actor、reason、rule_version、marked_at；replaced_json（替换时撤掉的旧判义或旧标记的原行，跟着这一行一起搬，撤回靠它）。
- kind 十种：person、animal、place、shop、org、work、brand、dynasty、abbr、other，和前端 `NAME_KIND_LABELS` 一一对应（检查里核对）。
- 单纯标记不碰出现行、统计、难度和 generation（替换见下）。标了的几处的单词行不算待判：清单（`pendingSteps`）和每卷计数（`refreshPaperCounts`）同一口径；挂着的短语照常判。
- 读：`occurrencesAt` 每块多按主键读一次，回 `names`；`matchSideRows` 只按位置对，不看词条对没对上。lookup 回包 `nameMark: { kind, text? }`，text 和点到的词一样时不给；`full_from = 'text'` 的全称每次读时在本题组的原文、录音稿里现查，没有了只给「缩写」。判过本文义的以本文义为准，完形类选项（cloze-option）不给。
- 小卡主行（BUB-765，`quickCard.mjs`）：回包 `phrases[].lead: true` 是主行先给的短语（在这里判过，点到的词是它自己的词），单词自己判过也一样，`otterSenseId` 那个义排第二行，写「这个词在这里」。单词自己没判过时第二行照样有，写「单独用时」：`phrases[].word: { senseId, known }` 是列哪个义（`phraseWordSense.mjs`：`known` 来自 `otter-data/phrase-word-senses.json`，同一条短语里这个词在别处判过的多数，加上人工看过的高频组合，义项可以指到另一个词条，如 be left behind 的 left 指到 leave；再没有，of、to、in、take 这些常见小词按 `otter-data/phrase-word-roles.json` 的作用挑，也算 `known`；其余按词在短语里的词性挑，前端先看词形），词条也换成短语里的那个词（left behind 的 left 给 leave）。听力页走 `name-near`，单词判过的义在 `sense`，没判过的在 `word: { entryId, senseId, known }`；`blankLeaks: [{ senseId, nos }]` 和 `phrases[].leak: nos` 是释义会写出哪几个空的答案（规则是判义用的 `blankLeak.mjs`）。服务器不管讲评开没开，前端看那一空的讲评开了才列。完形类选项三样都不给。
- 没查完（BUB-765）：`lookup` 等 worker 300 ms、`name-near` 同样，过了不当成「没有」，回包带 `placePending: true`（`lookup` 出错也带；`lookupSideState` 照旧只供排查）。前端（`paperDictionary.ts` 的 `placeSettled`，卷面和录音稿同一处）这时不显示任何释义，隔 0.5 秒带 `x-eqb-retry: place` 再查一次，只这一次，服务器那次等 1.5 秒，日志 `[paper-dictionary] place retry { from, ok, waitedMs }`；换词、关卡就取消。还没查完才列平常的意思，写「单独用时」，也不去现场判本文义，结果不进页面缓存。
- worker 里点词先答：`CLICK_OPS`（`otterAt`、`nameNear`、`otterSummary`）排到别的小请求前面。`heard`、`otterPassages` 用自己的只读连接分步读，每占满 15 ms 让出一次，让出时只答点词（12-29 生产：点词自己 1 ms，排在一次 23 秒的 `heard` 后面）。
- 返修：和判义一起走 `movePlacesSteps`（日志 kind `name`、`name-left:*`、`name-replaced`）。这个词没动、但整个名字在新句子里找不到了，也留在原处不显示。
- 听力练习页、题本页（没有卷面坐标）：`GET /api/paper-dictionary/name-near?paper=&group=&w=&before=&after=` 回 `{ nameMark: { kind, text? } | null, phrase: { entryId, senseId } | null }`（phrase：BUB-765，词没标专名也没判过本文义，而它是这里判过的短语里的词；只给编号），worker 的 `nameNear` 在这个题组的录音稿里按词和前后各 40 个字母找；找到几处时每处标得都一样才给，有一处什么都没有或判过本文义就不给。只看录音稿，要登录，看不到的卷两项都是 null。
- 备份：每周的 `export-annotations.mjs` 把 name_mark 接在义项后面，行上带 `table: 'name_mark'`（义项行没有 `table`），结尾报 `rows`、`nameMarks`。
- 写：`POST /api/paper-dictionary/name-marks` `{ action: mark|replace|revoke, reason, ruleVersion, rows?, dryRun?, expect? }`，权限同 7.5，一次 1–2000 行。先预演（在写入线程上算，主线程只转发），执行带 `expect: { rows, digest }`，对不上 409 `OTTER_NAME_PLAN_CHANGED`、什么也不写；指纹含类别和名字。revoke 不传行，按 ruleVersion 整批删。拒收：`incomplete`、`duplicate`、`unknownBlock`、`blockHashMismatch`、`surfaceMismatch`、`wholeNotFound`（整名不在这一句）、`fullOutsideText`（题干、选项里的缩写不许带全称）、`fullNotFound`（写着原文里有、其实没有的全称）、`annotated`（单词已判义）、`alreadyMarked`（要改走替换）。
- 替换（`replace`，一次最多 20 行）：以前把名字判成普通意思的，撤旧判、标专名；也能改已有标记的类别和名字。每行带 `old`：现在的义项编号（`w:bill#s1`），或现在的标记 `{ kind, whole?, full? }`；和现在的不一样、这一处还挂着别的单词判义都拒收 `oldMismatch`（回 `now`）；同一处要再换，得用新的规则版本（`sameBatch`）。先标过专名、后来又判了义的一处，两样都存下，撤回时都放回。代码回滚到没有替换的版本时，别撤替换的批次：旧代码只删标记、不放回义项。来源不限，不碰短语判义。
  - 一个事务做完：删旧判义（别名定位上的也删）、清出现行的义项、写标记和日志（`sense_misfit_log` 的 `name-replace`，旧行原样在 `detail`），统计按这几处的差额更新，generation 加 1。中途出错整批退回。不排整卷重配：判义时删掉的歧义候选要等以后重配才回来，专名照样显示。难度只看命中哪个词条，不变。
  - 撤回（`revoke`）：换掉的旧判义连同来源、规则版本、判义时间放回；返修搬过位置的放到标记现在的位置。放不回去的标记照撤，列在 `notRestored`：`rejudged` 后来又判过、`reworded` 原文变了、`senseGone` 旧义项词条里没有了、`notACandidate` 这一处后来标了误配。后来又被别的批换掉的，拒收 `replacedLater`，先撤后一批。整份卷不在库里的不动，拒收 `unknownBlock`。日志 `name-undo`。
- 标什么：题干或选项问「某某是谁、是什么」而标上类别等于给答案的，不标。
- 回滚：旧代码不认这张表，点词退回普通释义；回滚期间写过的卷待判数会把这几处算回去，下次写这份卷时改正。

## 9. 词汇报告（BUB-634）

`GET /api/paper-dictionary/papers/:paperId/vocab-report?version=v2`，在 insights worker 里算（`server/paper-dictionary/vocabReport.mjs`）。没登录 401；软发布卷只给员工，看不到、没索引、版本对不上都是 404；词典停用或 worker 没起来 503。`shortTitle` 是卷名（没有短名给全名）：词表那份大、常常晚到，页头和打印先用这个。

- **存判断，不存结果**：`otter-data/vocab-report/` 三张表。`words.json` 词形 → 归类（和基础词；`off` 的第二格是哪一家，见下面「超纲词按家数」）；`passages.json` 每篇的专名、有注释的词、注释管到的词组（`glossed`）、写明意思的词（只存那一句的摘要）、猜词题考的词，`at` 按「那一句的摘要 + 句内第几次（从 0 起）」单独定一处；`senses.json` 判过的义项和哪些算生义，`by` 是对照来源。仓库公开，表里不放句子、定义原文、课本释义，`scripts/verify-vocab-report.mjs` 守着。由 `scripts/paper-dictionary/vocab-report/build-tables.mjs` 从项目文件夹里的判定原料生成（`at` 也写在原料里，按批次顺序传多份）。红词要过固定检查：拆得到 3000、义教、3100 词头的，改判或在 `red-reasons.json` 写理由。只差屈折或 -er、-or、-ly 的两个词形一个标红一个派生，也要改成一样或写进 `red-reasons.json` 的 `mixed`；连字符词各部分都不标色、整体却标红的，同样要写理由。
- **读什么**：`block_kind = 'paragraph'` 的正文块和 `role = 'passage'` 的单词行。阅读和七选五的选项、题干只数有几个词，不归类、不返回文字；答案不读。整份在自己那条连接的一个读事务里读完，算到一半换版不会拼两版；算完主线程换新的发布读取器再查一次可见范围。篇：阅读 A–D、七选五、完形、语法填空、读后续写。语法填空空后括号里的提示词不算。
- **返回**：`{ schema, rulesVersion, paperId, versionName, paper: { status, reviewed, stat }, passages: [{ groupId, family, status, reviewed, changed?, stat, blocks: [{ paragraphId, blockHash }], tokens, senses, questions? }], shape?, compare }`。`tokens`（不含初中词）和 `senses` 的位置是 `{ block, start, end, word, nth }`：`word` 是那一处的原词，`nth` 是这一块里第几个这样写的词（从 0 起），卷面用 `locateBlockWord` 按这两样找（空、注释、图表占位两边写法不同，偏移换不过去）；`block` 是 `blocks` 的序号，起止是**段内**码位（第 3 节的句内位置加 `sentenceStart`）。
- `tokens[].class`：`senior | derived | explained | off | pending | excluded`；`colour`：`red`（两版课标都没有）、`yellow`（只在 3100）；`why` 是理由，`base` 是派生合成的来源词（只在 3100 的词的变形不给）。`stat.pct` 是 `junior` 加前五类，合计 100，只给词汇构成的色条用；`excluded`（专名、网址、缩写、语气词、拼音、猜词题考的词）不计入。
- `status`：`ready`；`partial` = 待核的词超过计入词的 2%，不显示比例和标色；`none` = 没有正文。`reviewed: false` 是没人逐词核过的篇，里面句子中间的大写词不自动当专名，算待核；`changed: true` 是核过以后正文改了词。
- `stat.pendingSenses`：正文里课标词的位置，索引里还没判义，或判了但表里没有这个义项。虚词名单、已判短语盖住的词、专名、有注释的词、猜词题考的词不算。
- **篇幅**：每篇 `stat.words`（英文词数，人名也算）、`stat.choices`（`{ count, words, average }`，没录全或没有选项为 null）、`stat.stemWords`；`questions: [{ number, lengths }]` 是每道阅读题各选项几个词。整卷 `stat.readingLoad` = 四篇阅读的正文、题干、选项合计，缺一篇、有一篇正文没有英文词、选项没录全都是 null。`tokens`、`senses` 另带 `sentence`（从 1 起）、`sentenceStart`，跳回卷面用；`senses[].quote` 是前后几个词。
- **和真题比（`compare`，`vocabReference.mjs`）**：没有同类真题可比时为 null。参照组按规则挑：最近六年的新高考、浙江、几省联考（年数是 `REFERENCE_YEARS`），新一年进来最老一年退出；真题自己和其余的比。五项：原文词数、选项平均词数、平均句长、派生合成占比、超纲词个数（`offWords`），加整卷的四篇阅读总词数；都是偏高、偏低两头判。出界 `clear`：数量超出或低于端点 10% 以上，占比差 1 个百分点以上（含 1），超纲词差 2 个以上（含 2）。待核超过 2% 的篇不比占比；正文不到最短真题一半的篇列在 `incomplete`，只比选项；正文里一个英文词都没有、而真题这个题位有正文的篇也列进去。`incomplete` 不空时整卷的数（总词数、句长、占比、`senses`）都不和真题比，因为少了一篇就不是整卷的数。这些都不算进 `total`。`senses` 是真题平均几处熟词生义，这份卷超过一成的词还没判义时不给。`peers` 是真题互相比同样这几项通常几项在区间内。浙江两篇阅读加一篇的卷第三篇按 C 位比；题位结构不同的卷（`shape`）只和同结构的比。
- **超纲词按家数，和真题逐份比**（Owner 2026-12-28，要让超纲词特别多的模拟卷一眼看得出）：`stat.offWords` 是不同的超纲词有几个，同一家（变形、加词缀、和它拼成的连字符词）只算 1 个，出现几次也只算 1 个；`tokens[].kin` 是那一家的代表词，自成一家的不给。`compare` 里 `offWords` 那一项另带 `above`（比它少的真题占百分之几，取整；多于每一份才是 100，否则最多 99）和 `values`（每份真题各几个，从少到多，画点用）。页面只写「超纲 3 个，多于 88% 的真题」，不写最多、中位数、平均；只在 3100 的词不算超纲，另数。家在 `scripts/paper-dictionary/vocab-report/off-families.json`：`families` 是一家的，`apart` 是拼写像、意思不连着的。`build-tables.mjs` 把家写进 `words.json`；新加的红词和已有的只差一步拼写、是含它的连字符词、或只差连字符时，`verify-vocab-report.mjs` 会要求写进两边之一。
- **注释管几个词，几个词就不算超纲**（Owner 2026-12-29）：中文注释紧挨着的那个词一定算有注释。注释说的是整个词组时（default mode (默认模式)），由人判管到哪几个词，把词组照原文写进 `passages.json` 的 `glossed`，里面每个词在这一篇里都算有注释，不标红也不标黄；正文里词组后面没有那条注释了就不算。管不到的不写：cognitive neuroscientist (神经科学家) 只管后一个词。补判草稿会把「注释前三个词里还有标红标黄的」列成 `note-span`，逐处判。
- **听力单独一项（`listening`，BUB-776）**：`{ status, blocks, tokens, senses }`，没有听力的卷不给。读 `group_type` 以 `listening` 开头的 `stem`、`question`、`option`、`transcript` 四种块，一份卷两节合成一篇，按 `ordinal` 用换行接起来；判断在 `passages.json` 的 `卷号:listening`，归类和别的篇同一段代码、同一条注释规则。`blocks` 说在哪里：`{ groupId, question, option? }` 或 `{ groupId, segmentId, sentenceId }`；`tokens` 只给上色的词，这一处判过义的带 `senseId`（录音稿的词卡先给它）。没判完只给 `status`，页面不出开关。它不在 `passages` 里：整卷超纲词个数、占比、句长、和真题比的数、报告页的篇目都不算它；专名也只在听力里认，不影响别的篇。
- **只在 3100 的词也按家数**（2026-12-29）：标黄的词都带 `kin`，写让它标黄的那个 3100 词：变形归词头（scaling 是 scale），派生、合成归来源（small-scale 也是 scale）；来源里 3100 词不止一个的，自己算一个。卷面显色一篇里每家只标第一处，右侧卡片、「⋯」菜单和报告页按同一个办法数。
- **真题区间表** `otter-data/vocab-report/reference.json` 只有数。导入新真题并判完词以后跑 `node scripts/paper-dictionary/vocab-report/update-reference.mjs --index <otter.sqlite>`，看它列出的「哪一项从多少变到多少」，没有异常再加 `--write` 提交。漏跑时 `verify-vocab-report.mjs` 会提示，不红。
- **缺判会自己报出来**：判断表随代码上线，卷随时会发，新卷没判过、返修改了字的篇都显示待核。是不是待核只有一处算（`vocabReport.judgmentState`），页面、完工单、全库扫描、补判命令都问它（`vocabGaps.mjs`）。听力也报，算一篇：返修改了题干、选项或录音稿都会报；线上的听力解析没读到时，完工单这一项整个写「没查」，清单不动。
  - 软发布后的完工单（`fast-import.mjs done-check`，新卷和返修都走）写「哪一篇、没判过还是字变了、几个词没归类」，只提醒，不挡发布；没查成写「没查」。同时记进待判清单 `/mnt/project-files/otter-dictionary/vocab-report/private/pending/`（一份卷一个文件，写着发现日期；带考题正文，不进仓库），再查时不缺了就删掉。完工单和 `gaps.mjs check` 按 main 上的判断表算（线上用的那版），取不到才按本机检出的，写明「按本机检出的判断表」，清单不动。
  - 要看全库时手动跑 `scan-library.mjs --server`，末尾有「词汇报告缺判」一节，也记进清单；单查一份用 `vocab-report/gaps.mjs check <paperId>`。
  - **补判步骤**：`gaps.mjs` 看清单；`gaps.mjs draft --judgments <原料目录> --out <仓库外的文件>` 出草稿，旧的专名、注释照填，只列新句子里的人名和全库没归过类的词，另列旧判断里已经找不到的。判完和旧原料一起交给 `build-tables.mjs`；跑原料目录旁的 `scripts/dict2/cls.mjs` 和 `scripts/names-check.mjs`（只在句首或标题里出现的单个词，多半是普通词，逐个看，真名字才记进白名单），两样都没有新报的才算判完；再跑 `verify-vocab-report.mjs --judgments`。上线后对这几份卷再 `check` 一次，清单要空。
  - 「Fig. 1」这类图的编号按缩写算，不用逐处改；fig 单独出现仍是无花果。
- **「词表」的超纲词跟着报告走**（`GET …/papers/:id/vocabulary`，`paperVocabulary.mjs` 的 `reportOffSyllabus`）：`ready` 的篇，正文只列报告归成 `off` 的词；同一篇里归成别类的词（注释、定义、猜词题、派生、只在 3100），那一组的题干和选项也不列。题干、选项里另外的词，`words.json` 归在课标内的去掉，其余照旧。没判完的篇、整份没判的卷、向 worker 要不到报告时照旧口径。单元听写取新词（`listening-dictation/sources.mjs`）和难度不跟着变。`verify-vocab-report.mjs` 守着两边逐词相同。
- `senses` 不列已判短语的固定词（picked up 里的 picked）。点词和词条接口给的词条带 `offSyllabus: true` 才出「超纲」标签：`offSyllabusLabel` 先看点的写法、再看词头在 `words.json` 的归类，表里没有才看 `indexTier`。正文里点的词以这份卷报告对那一处的判断为先。难度和筛选仍读 `indexTier`。
- **看板分档**（`frequency.levelOf`）的超纲、派生两档听同一张 `words.json`：有「超纲」标签的就在 `beyond` 档；附录没标层级、只在 3100 的词在 `late`（写「3100 词」，和必修、选择性必修一起算「高中词」）；由它们派生的在 `lateDerived`（写「3100 派生词」）；在 3000 里但附录没标层级的（dad、bye 等 12 个）和课标词的另一种写法、语气词、缩写、拼音在 `other`，不写标签。附录没标、义教课标有的（perform、final）在 `words.json` 写 `["listed", "junior"]`，算初中。写「必修」「选择性必修」的，附录里必须真这么标着。`lateDerived`、`other` 和 `derived`、`root` 一样没有单独的筛选钮，靠搜词找到。
- **加单词词条之前先归类**：正式词条和 `extra-entries.json` 都一样，先在 `words.json` 给词头写一行（超纲 `["off"]`；派生合成 `["derived", "基础词"]`，基础词要在 3000、3100 或义教课标里；只在 3100 的基础词派生写 `["only-3100", "基础词"]`；另一种写法 `["variant", "原写法"]`；缩写、语气词、拼音写 `abbreviation`、`interjection`、`pinyin`），同一行也加进建表原料。没归类、只能照 `indexTier` 判成超纲的词条只许减，`verify-vocab-report.mjs` 数着。
- `senses[].taught`（学过的意思，会员和员工都给）：对照来源是人教初中旧版五册加人教高中七册。`by: 'pep-junior-old'` 按词条编号查 `server/vocabulary-data/pep-junior-lists-v1.json`（几册都有就按册序合着、去重），高中也收了的带 `headword`，接在后面；`by: 'pep-senior-2019'` 只有高中收，从服务器上的单元包读（`unitPackStore.directoryOf`），包不在时为 null。单元包本身仍按自己的 `visibility`，这里只取词头和中文释义这一行，包里别的内容不出去。`by: 'dictionary'` 是两边都没收的词，用词典里常见的义项。换对照来源只动 `senses`，不动归类和比例。
