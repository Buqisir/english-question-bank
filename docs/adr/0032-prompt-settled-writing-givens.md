# ADR-0032：按题干补写作框里的题目、称呼和落款

- Status: Accepted（2026-12-21 Owner 定做法，PDF 指导线程验收清单和数据做法）
- 上游：BUB-558；覆盖层做法照 [ADR-0031](0031-paragraph-join-review-layer.md)

## 背景

11 份卷的应用文「注意」写着题目、首句、结束语已写好，或「请按如下格式作答」，写作框却是空的。封存的试题 PDF 和官方答案里都没有这些文字。6 份模拟卷的 PDF 每页是一整张图，图上那个位置就是空白，是公众号重排时已经漏掉的，不是导题渲染丢的（Owner 找到的莆田卷面截图证明原格式就印在试题页上）。5 份真题的 PDF 由 Word 转出，也没有这些文字；是转换前就缺还是只印在答题卡上，手里没有 Word 原件，定不了。导题没找到给定块，就写下「框里本来是空的」这条断言，没有读「注意」。

Owner 2026-12-21（PT）的原话：

> 还是不要显示这些。这个明显是一个告示还是什么倡议书，就直接有一个标题，剩下的接下来就可以写了，不管它了。

> 邮件的话，我们给它拟一个“亲爱的什么什么”，然后“你的什么什么”就可以。

> A Historical Figure in ChinaLearning a New Skill

（最后一条是 Owner 找到的两个题目，分别给 2023 全国甲、2023 全国乙。）

莆田 2026-03 按 Owner 给的卷面截图照印。宁波九校 2025-06 是写给校报的报道，题干没写题目，题目由我们拟：

> 拟一个吧，就拟这个这个。An English Dubbing Competition

## 决策

1. **只补题干定得下来的。** 题干写明题目（「以 X 为题」）的印题目。写信、写邮件的印「Dear 收信人,」和「Yours,」「Li Hua」。Owner 找到、给出或同意的文字（题目，或卷面截图上的整套格式）照印，出处写明是原卷截图还是我们拟的。其余留空，卷面不加任何说明。
2. **按规则判断，不写卷号。** 「注意」没有承诺、题干没要求写信、收信人不在题干里、署名不是李华，命令都直接拒绝。原卷本来就是空框的卷不拟。
3. **数据只存位置，不存手打的字。** 每一项的 `promptRef` 指向题干里的题目或名字，文字由 `applicationPromptGivens.mjs` 的固定规则得出。`source` 分两种：`prompt_derived` 是题干原文（题目），`prompt_composed` 是我们按题干拟的（称呼、结束语、署名）。Owner 定的文字没有题干位置可指，`source` 记 `owner_provided`，存原文，并在观察里记 `ownerRef`（出处）。原卷印着的给定内容没有 `source`，照旧用 `blockRef`。
4. **写进单独的覆盖层 `writing-givens-review-v1.json`。** 绑定材料的 sha256，一处不对整份拒收。套用时去掉「框里是空的」那条断言。没有覆盖层的卷逐字节不变，不新增 authority。
5. **版式不另写。** 和原卷给定内容走同一个 `givenTop` / `givenBottom`。
6. **质检 G1 逐项核对。** 补上的项算已补，另列一条「补上的，导入的原稿里没有」作记录，写明是按题干拟的还是 Owner 定的，后者带出处。仍缺的（例如首句）记 `source-as-is`，理由写明缺哪几项、查过哪些原材料。

## 为什么不用现成的写法

- `writingTask.givenBlockRefs` 要求每一项都是「注意」后面的一整段原文（`MATERIALIZATION_WRITING_GIVENS_PLACEMENT_INVALID`、`MATERIALIZATION_APPLICATION_GIVEN_UNRESOLVED`），题干里的半句话进不去。
- 返修命令绑定封存材料的 digest，不许改材料。

## 命令

- 新卷：`node scripts/import-pipeline/writing-prompt-givens.mjs <paperDir> (--title "…" | --letter-to "…" | --owner-part "role=…" --owner-ref "…") --reason "…" --write`
- 已发布的卷：`repair-from-walk.mjs`，走查项用 G1 的规则号，`detail` 写 `promptTitle`、`letterTo`，或 `ownerParts` 加 `ownerRef`，加 `reason`。

## 补充：改位置（2026-12-23，BUB-615）

导题只按文字认角色，认不出的一律当开头句放在上面，5 份卷的结束语因此贴在称呼下面。原稿里有每行的坐标：327 份卷里，同一块里的行最多隔 2.2 个行高，放错的 5 份隔 4.1 到 14.2 个行高。规则取 3 个行高，命中这 5 份，没有误报。空档不到 3 个行高的（框画得很矮），靠「Yours,」「Thank you!」这类整行文字认。

已封存的卷不改材料，用同一个覆盖层的第二种写法：`{ groupId, placed: [{ blockId, line?, role }], reason }`。它列出框里每一行的源段落和角色，按印刷顺序，不能多、不能少、不能换序，也不存文字。一段里粘了几行的（嘉兴 2025-12），用 `line` 指第几行，套用时拆成各自的段落。`givens`（补字）和 `placed`（改位置）不能同时用在一个题组上。命令是 `writing-given-places.mjs`；已发布的卷走返修，走查项用 G2 的规则号，`detail` 写 `reason`，需要时写 `roles`。

## 已知没做的事

2023 全国乙的首尾句仍然没有，数据里记着缺。以后拿到带格式的卷面，用 `--owner-part` 照原文补。已补的项会保留，只加还缺的。

拟出来的称呼、题目按题干里的字符区间存。以后返修如果改了同一段里它前面的字，区间会对不上，整份返修会停下（不会印错）；目前没有命令能改写已补的项，遇到时要先给返修命令加上重新定位。
