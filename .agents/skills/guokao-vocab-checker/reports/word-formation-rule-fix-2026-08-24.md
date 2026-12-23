# 3000词构词与语境路由修补记录

日期：2026-08-24  
状态：实现完成；仅重跑历史集、红队集和已烧毁批次，未曝光新封存材料。

## 原QA为什么偏多

1. 先前人工整理的QA清单没有先消去课标精确命中和显式词族命中，因此 `contemporary`、`blanket`、`functional`、`musical`、`perceive` 等合法词被重复讨论。这不是脚本的现行误报。现在规则明确：权威命中即终止，不再重新进入QA。
2. 闭合合成旧算法只允许课标原词作成分，且默认要求每部分至少三个字母，所以漏掉了含显式词族成分的 `breathtaking`、`heartbroken`、`lawmakers`，也漏掉 `make + up`。
3. `undergraduate`、`overweight` 同时得到“前缀派生”和“闭合合成”两张等价分析，旧路由把“分析标签多于一个”误当成教师边界。
4. 语境层只识别 `means/refers to/is defined as`，不能识别“上位类别＋called X＋紧邻工作方式说明”，所以真实材料中的 `Textalyzer` 只显示为专名候选。
5. `disservice` 和大写 `ID` 的教师结论尚未写入3000专属进化记录。

## 已实施规则

- 闭合合成先还原整体屈折，再做词族感知切分；可靠显式词族成员可以作成分。
- 词族中的缩略片段、两字母噪声和跨边界假屈折禁止充当成分。保留了 `template`、`comply`、`Sherlock`、`flatter`、`gunshot` 等负例门禁。
- 两字母成分必须同时满足“已复核短成分＋整词词频证据”；当前 `up` 可支持 `makeup`，不能把 `donor` 拆成 `do + nor`。
- 本材料中文注释词元可以支持同材料闭合合成，但不扩展派生族。
- 古典构词成分只走已复核完整构式；`photobiography` 进入AI确认，不成为脚本自动放行，也不开放通用 `bio-/-graphy` 规则。
- 等价的前缀/合成双分析由AI收束，不再递给教师。
- 新增“命名设备＋紧邻工作方式”和“可理解核心的类别定义”候选；定义核心本身超纲时不生效。
- 3000进化记录新增：`disservice` 否决派生，保持未解释超纲；大写 `ID` 批准为 `identification`，不覆盖小写同形串。
- 词源相近不构成词族证据；`voice` 不放行 `vocalization`。

## 讨论词的现行路由

- 课标精确命中：`contemporary`、`blanket`、`consumption`、`perceive`、`adorable`、`premier`。
- 显式词族自动放行：`functional`、`musical`、`surviving`、`prebuilt`、`computation`、`astonishing`、`geometric`、`ranger`、`unpredictable`、`affection`、`academics`、`comforter`、`psychological`、`honorable`。
- 可靠屈折/转化：`texting ← text`。
- 连字符脚本放行：`round-trip`；`honorable mention` 两个词分别合法，不需要把空格短语伪造成单个词。
- AI构词确认且不进教师QA：`makeup`、`breathtaking`、`heartbroken`、`lawmakers`、`backcountry`、`outperform`、`undergraduate`、`overweight`、`intake`、`viewership`、`disqualification`、`photobiography`。
- AI定义确认：真实“a new device called the Textalyzer”并紧接工作方式说明的语境。
- 未解释超纲：`parrot`、`cockatoo`、`aha`、`meow`、`sniff`、`vocalization`、`disservice`。`trailhead` 只有在 `trail` 获本材料中文注释证据时才成为闭合合成候选；未知成分不能消失。

## 验证

- 单元测试：140/140。
- 固定对抗案例：120/120。
- 历史80篇：未解释OOV 1097→1050；AI确认 1165→1238；可能教师升级 38→18。
- 红队32篇：未解释OOV 129→116；AI确认 442→466；可能教师升级 14→5。
- 已烧毁 blind1 16篇：可能教师升级 9→6。
- 已烧毁 reserve 16篇：可能教师升级 8→4。
- 四组回归均未新增脚本自动词汇放行；9个依赖短缩略成分的旧自动放行（如 `co-author`、`high-tech`、`re-evaluate`）被安全降为AI确认，而不是递给教师。其余新增变化只把结构明确项送入AI，降低教师升级。
- 封存门禁仍为4条旧事件，没有新增 `expose`、`gold_freeze` 或 `pass`。

## 仍未完成的验收

此前12篇材料已被作为重点QA展示，不能再充当严格盲标金标准。正式第二轮封存验收仍需更换清洁金标准材料并先冻结教师标签；本次修补没有越过该门禁。
