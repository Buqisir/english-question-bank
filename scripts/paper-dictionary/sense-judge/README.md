# 獭獭词典判义（第 4 期）

近邻先判，剩下的交导题 Agent，判完经导题接口写回 otter.sqlite。不提交 git，不用部署。

- 何时跑：每份卷软发布并走查后跑一次 `run <paperId>`（失败只告警，不挡发布）；云端定时任务每天加州时间凌晨跑 `daily` 兜底（Owner 定的上限：每轮最多 20 卷、写回 5000 处，串行，5xx 或单次接口超过 30 秒就停；Agent 题包用 `apply --max-rows <daily 输出的 rowsLeft>` 写回），再跑一次 `review` 复核 50 处。批量软发布时一次一份。
- 依赖：`pip install torch==2.15.0 --index-url https://download.pytorch.org/whl/cpu && pip install -r requirements.txt`，首次会下 bert-base-uncased（约 440 MB，huggingface.co）。
- 样本库：`OTTER_SENSE_LIBRARY`，默认 `/mnt/project-files/otter-dictionary/sense-library`（云端会话缓存；权威副本以后放 R2）。没有样本库时近邻跳过、全交 Agent（本地 Mac 就是这样）。样本库只收 agent、editor、legacy 的标注，近邻、单义项、legacy-moved 不回灌。
- 规则（2026-12-10 盲测，规划线程验收）：10 近邻，判成该词最常见义项要 10 票全同，其余义项 ≥9 票，都要与义项中心一致；模拟卷单义项词直接定（来源 single-sense），真题不走这条捷径。
- 短语里的单词（2026-12-11）：落在待判短语范围内的单词行先挂起，不交近邻、单义项和 Agent，等短语行判完；Agent 题包里短语行排在前面。短语积压期间 `daily --max-auto 3000`：近邻和单义项合计最多 3000 处，其余 2000 处额度留给 Agent。
- 复核（review-2，2026-12-11 规划线程定）：`review --count 50` 只抽近邻判过的处出题包（不给答案；`--minority N` 保证少数义项至少 N 处，`--since` 限定时间）。作答 `pick` 填义项、`UNSURE`，或 `MATCH`（挂错词条，如 drawing room 挂到 draw）。`review-apply` 把和近邻一致的直接算对，不一致的出盲裁题包 `adjudicate.ndjson`（两个义项随机排成 A / B，看不出哪边是近邻），由另起的一次独立判断填 `A`/`B`/`both`（两说都通，算可接受）/`match`；`review-settle` 只把裁定近邻错的算错，匹配问题单列计数不计对错。停用看 7 天滚动合计：一致率 < 95%，或少数义项（至少 10 处）< 90%；单日低于 85% 立即停。停用后补抽达标（一致率 ≥95%、少数义项 ≥90%）用 `review-settle <dir> --reenable` 重新启用。每天的近邻抽查不少于 50 处。
- 预算沿用 dict-update：真题和短语全判，模拟卷每词每卷最多 2 处；`otter-data/sense-priority.json` 的词不限。预算外的待判处留着，以后放宽预算或近邻样本多了再判。
- Agent 答题格式同 dict-update：`answers.ndjson` 每行 `{"idx":0,"pick":"w:address#s2"}`；各义项都不适用填 `NONE`（可附 `newSense`），拿不准填 `UNSURE`。题包和复核包给全部义项，常见义在前；带 `folded: true` 的是词典里有、卷里还没见过的义项，同样可以选，全部都不适用才填 `NONE`。模拟卷单义项直判也把折叠义算进义项数，有两个以上义项且含折叠义的词条不走直判，只有一个义项（哪怕已折叠）的照常直判（BUB-509）。NONE 进 `new-senses.ndjson` 交 Medium 复核。
- 短语题包 `phrases`（2026-12-14）：默认每天 5 份卷（`--max` 最多 10，放回 10 要规划线程确认），单卷读取每天共 12 次，其余留给 `daily` 读真题卷。短语题包判成误配（NONE）或拿不准（UNSURE）的处记在样本库目录 `phrase-skip.ndjson`；`run`/`daily` 也跳过这些短语处，范围内的单词行照常判。
