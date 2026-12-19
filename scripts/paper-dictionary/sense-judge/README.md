# 獭獭词典判义（第 4 期）

近邻先判，剩下的交导题 Agent，判完经导题接口写回 otter.sqlite。不提交 git，不用部署。

- 何时跑：每份卷软发布并走查后跑一次 `run <paperId>`（失败只告警，不挡发布）；云端定时任务每天加州时间凌晨跑 `daily` 兜底（Owner 定的上限：每轮最多 20 卷、写回 5000 处，串行，5xx 或单次接口超过 30 秒就停；Agent 题包用 `apply --max-rows <daily 输出的 rowsLeft>` 写回），再跑一次 `review` 复核 50 处。批量软发布时一次一份。
- 依赖：`pip install torch==2.15.0 --index-url https://download.pytorch.org/whl/cpu && pip install -r requirements.txt`，首次会下 bert-base-uncased（约 440 MB，huggingface.co）。
- 样本库：`OTTER_SENSE_LIBRARY`，默认 `/mnt/project-files/otter-dictionary/sense-library`（云端会话缓存；权威副本以后放 R2）。没有样本库时近邻跳过、全交 Agent（本地 Mac 就是这样）。样本库只收 agent、editor、legacy 的标注，近邻、单义项、legacy-moved 不回灌。
- 规则（2026-12-10 盲测，规划线程验收）：10 近邻，判成该词最常见义项要 10 票全同，其余义项 ≥9 票，都要与义项中心一致；模拟卷单义项词直接定（来源 single-sense），真题不走这条捷径。
- 短语里的单词（2026-12-11）：落在待判短语范围内的单词行先挂起，不交近邻、单义项和 Agent，等短语行判完；Agent 题包里短语行排在前面。短语积压期间 `daily --max-auto 3000`：近邻和单义项合计最多 3000 处，其余 2000 处额度留给 Agent。
- 复核（review-2，2026-12-11 规划线程定）：`review --count 50` 只抽近邻判过的处出题包（不给答案；`--minority N` 保证少数义项至少 N 处，`--since` 限定时间）。作答 `pick` 填义项、`UNSURE`，或 `MATCH`（挂错词条，如 drawing room 挂到 draw）。`review-apply` 把和近邻一致的直接算对，不一致的出盲裁题包 `adjudicate.ndjson`（两个义项随机排成 A / B，看不出哪边是近邻），由另起的一次独立判断填 `A`/`B`/`both`（两说都通，算可接受）/`match`；`review-settle` 只把裁定近邻错的算错，匹配问题单列计数不计对错。停用看 7 天滚动合计：一致率 < 95%，或少数义项（至少 10 处）< 90%；单日低于 85% 立即停。`review-settle` 只记账；停用判断一天只算一次（规划线程 12-19 定）：当天所有复核都结算完后跑 `review-decide`，按 PT 当日合计 + 7 天滚动判 review-2 和 agent-review-1，结果记 `review-decisions.ndjson`，同一天第二次不再判。停用后规划线程同意、当天合计达标（一致率 ≥95%、少数义项 ≥90%）用 `review-decide --reenable` 重新启用。每天的近邻抽查不少于 50 处。
- 预算沿用 dict-update：真题和短语全判，模拟卷每词每卷最多 2 处；`otter-data/sense-priority.json` 的词不限。预算外的待判处留着，以后放宽预算或近邻样本多了再判。
- Agent 答题格式同 dict-update：`answers.ndjson` 每行 `{"idx":0,"pick":"w:address#s2"}`；各义项都不适用填 `NONE`（可附 `newSense`），拿不准填 `UNSURE`。题包和复核包给全部义项，常见义在前；带 `folded: true` 的是词典里有、卷里还没见过的义项，同样可以选，全部都不适用才填 `NONE`。模拟卷单义项直判也把折叠义算进义项数，有两个以上义项且含折叠义的词条不走直判，只有一个义项（哪怕已折叠）的照常直判（BUB-509）。NONE 进 `new-senses.ndjson` 交 Medium 复核。
- 短语题包 `phrases`（2026-12-14）：默认每天 5 份卷（`--max` 最多 10，放回 10 要规划线程确认），单卷读取每天共 12 次，其余留给 `daily` 读真题卷。短语题包判成误配（NONE）或拿不准（UNSURE）的处记在样本库目录 `phrase-skip.ndjson`；`run`/`daily` 也跳过这些短语处，范围内的单词行照常判。
- 自动两路判光的卷（2026-12-16）：`daily` 读到的卷若一处近邻/单义项都没有（近邻开着），记进样本库目录 `auto-swept.ndjson`（格式同 `phrase-swept`），7 天内不再读，读取额度往后排；之后有 Agent 写回（`apply` 记 `release`）或卷重建过（列表 `indexedAt` 更晚）就提前放回。
- Agent 单词判义（2026-12-16，Owner 定「虚词不判，只判实词」）：`agent-pack <daily 工作目录...> [--max-rows 1500]` 把当天 daily 出的题包并成一包，只要真题，跳过 `agent-skip-entries.json` 里的虚词（不写任何标记，放回就从名单删掉），同组候选词条的处排在一起，`grouped.md` 里义项只列一次；照常 `apply <目录>` 写回。每天一个任务判 1,000–1,500 处，不开并行子代理。
- Agent 盲审（2026-12-16）：`agent-review --count 30 --since <当天 UTC 0 点>` 抽当天 Agent 写回的处，题包交新起的独立子代理作答（只给题），`review-apply` 后不一致的交另一个新起子代理盲裁，`review-settle` 记在 `review-results.ndjson`（rule `agent-review-1`，和近邻 review-2 分开），停不停由当天的 `review-decide` 判。7 天滚动 < 95% 或单日 < 85% 时 `manifest.agentDisabled`，`apply` 拒绝写回，报规划线程。
- 缺例句义项优先（2026-12-16）：`agent-pack ... --priority <名单>`（每行一个 entryId，或 JSON 数组 / `{ entryIds | entries | items }`），名单词条的处排最前，模拟卷读到也收，但只收正文和选项、不收题干。名单来自存储线程 `otter-dictionary/stem-only-senses/`。daily 输出另有 `pendingContentByTier`（去掉虚词名单的实词待判，服务端还在数时为 null）。
- 判不出的处跳过（2026-12-17，规划线程定）：Agent 题包 `apply` 时把 UNSURE 的处记进样本库目录的 `agent-unsure.ndjson`（锚点字段同 `phrase-skip.ndjson`，另加 `entryIds`），7 天内 `agent-pack` 不再收这些处；近邻、单义项照常判。
- 近邻停用名单（2026-12-18，规划线程定）：样本库 `manifest.json` 的 `heldEntries`（`[{e, at, reason}]`）里的词条，近邻一律不判、交 Agent，和样本数无关。移出名单由规划线程同意（如 would：s4、s8 各攒够 10 条 Agent 样本后报规划）。
- Agent 题包另外跳过（2026-12-17，规划线程定）：句子只有 1–3 个词的处（缺例句优先的词条除外）；和已判义项的短语处重叠的单词行（已判短语取自 git 的 `otter-data/occurrences` 和 `picks-ledger.ndjson` 里短语词条的写回；存储线程查清服务端为什么仍列这些单词行之前先这样挡）。数目记在 `summary.json` 的 `skippedBare`、`skippedInJudgedPhrase`。
- 游离词侧表每日增量（2026-12-17，BUB-518，规划线程定）：`run` 读队列带 `?include=strays`（契约 §7.1，只第一页有），queue.json 里多 `strays`/`sentences`，判义本身不用。daily 跑完后 `node scripts/paper-dictionary/stray-gloss/daily.mjs pack <daily 输出 json>` 出游离词包（≤300 词/天），代理作答 → `review` 抽 10%（≥20）交独立代理盲审 → `review-settle`（错 >5% 整批不进并停用，报规划线程，看过后 `enable`）→ `apply` 写进 git 的 `otter-data/stray-glosses.json`，不写生产。每周合成一笔推，`week` 出规划要的三样。
- 单义项直判跳过名单（2026-12-18，规划定）：`single-sense-skip-entries.json` 列同时是常见人名/地名的单义项词条（poppy、turner 等），这些词条不走单义项直判，交近邻/Agent；句中非句首大写的词也不直判。
- 真题单义项直判放行名单（2026-12-19，规划定，只这一批）：`single-sense-gaokao-allow.json`（BUB-518 单义项词条 808 个，减去人名名单）。服务端 `senseQueue.singleSenseOf` 读它，名单缺失或读坏等同空名单（真题一律不直判）；要停就清空 entryIds（服务端启动时只读一次，清空后要重新部署或重启 eqb 才生效；生效前当天 daily 先停，不跑）。前三天每天 `review --source single-sense --count 10` 抽这批直判写回，单独一本账（rule `single-sense-review-1`，不进 review-2 窗口，规划线程 12-19 定）、日报单列，错 1 处以上就停。
