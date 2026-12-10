# 獭獭词典判义（第 4 期）

近邻先判，剩下的交导题 Agent，判完经导题接口写回 otter.sqlite。不提交 git，不用部署。

- 何时跑：每份卷软发布并走查后跑一次 `run <paperId>`（失败只告警，不挡发布）；云端定时任务每天加州时间凌晨跑 `daily` 兜底（Owner 定的上限：每轮最多 20 卷、写回 5000 处，串行，5xx 或单次接口超过 30 秒就停；Agent 题包用 `apply --max-rows <daily 输出的 rowsLeft>` 写回），再跑一次 `review` 复核 50 处。批量软发布时一次一份。
- 依赖：`pip install torch==2.15.0 --index-url https://download.pytorch.org/whl/cpu && pip install -r requirements.txt`，首次会下 bert-base-uncased（约 440 MB，huggingface.co）。
- 样本库：`OTTER_SENSE_LIBRARY`，默认 `/mnt/project-files/otter-dictionary/sense-library`（云端会话缓存；权威副本以后放 R2）。没有样本库时近邻跳过、全交 Agent（本地 Mac 就是这样）。样本库只收 agent、editor、legacy 的标注，近邻、单义项、legacy-moved 不回灌。
- 规则（2026-12-10 盲测，规划线程验收）：10 近邻，判成该词最常见义项要 10 票全同，其余义项 ≥9 票，都要与义项中心一致；模拟卷单义项词直接定（来源 single-sense），真题不走这条捷径。
- 复核：`review` 抽 50 处近邻和单义项结果出题包（不给答案），Agent 答完 `review-apply`。总一致率 < 95%，或「真值为少数义项」的一致率 < 90%（至少 10 处），自动在样本库 manifest 写 disabled，近邻停用，报规划线程。
- 预算沿用 dict-update：真题和短语全判，模拟卷每词每卷最多 2 处；`otter-data/sense-priority.json` 的词不限。预算外的待判处留着，以后放宽预算或近邻样本多了再判。
- Agent 答题格式同 dict-update：`answers.ndjson` 每行 `{"idx":0,"pick":"w:address#s2"}`；各义项都不适用填 `NONE`（可附 `newSense`），拿不准填 `UNSURE`。NONE 进 `new-senses.ndjson` 交 Medium 复核。
