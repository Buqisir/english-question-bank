# 发布资产归属派生索引

工单：[BUB-335](https://linear.app/bubububu/issue/BUB-335)。Owner 于 2026-12-02 在 [BUB-334](https://linear.app/bubububu/issue/BUB-334) 批准本地开发、显式迁移/对账 CLI 和隔离数据库验证。协调人、Neon、Astra 已审设计。本规格纳入两位审查者的具体兼容和一致性修正。

生产迁移、生产回填、部署及主机修改未授权。不得在服务启动中自动迁移。不得修改部署控制器、Caddy 或主机权限。最终固定候选需 Neon+Astra 独立代码双审；不以本地通过代替生产恢复流程验收。

## 目标与权威

HTTP 整卷与草稿按目标题组查询归属，避免请求内全库资产扫描、重复详情连接及无关 options 聚合。保留当前资产冲突、可见性、历史绑定与 print-ready 语义。索引只派生现有发布记录及兼容资产，不新建 Canonical 权威，不存 ACL/current/print-ready 缓存。

两个可读目录都声明 G，或者任一可读目录资产头不符且声明 G，必须判冲突，即使 DB 的 G 来源只指向其中之一。声明来自解包后 content.groups 的真值自有键，以所属目录归并，不使用子对象 groupId 或 DB source 代替。零组也必须证明已覆盖；未知不可当作零命中或可加入。

## 精简持久化结构

- coverage：id、paper_id、source_kind、version_name、binding_key、可空 header_paper_id、disposition；绑定唯一。Canonical binding 为注册摘要，legacy 为 paperId/数值版本/source hash（含空值）的无歧义编码。不按 source_asset_version 猜 version_name。分类 parsed/absent/ignored_invalid。
- claims：(coverage_id,group_id) 主键，WITHOUT ROWID，反向覆盖索引 (group_id,coverage_id)。
- state：单行 id=1、deriver_version、source_epoch、可空 verified_epoch。缺表/行、版本不符、未覆盖或epoch不同均不可使用。
- 两个发布注册表 INSERT/UPDATE/DELETE 的六条触发器检测变更；UPDATE只对相关列实际变化递增，量实际写放大。准备好由 schema 和 publication 分别创建的两个注册表后，在显式迁移事务安装触发器；空库、旧库、重复执行均验证。
- options(question_id) 索引。不得加入 root token、重复资产/证据摘要或 inventory 摘要列。

## 单一读取与兼容

身份鉴权后开启短 bank 读事务，在该事务内创建新 reader，不能复用此前缓存 current 的 reader。目标权限401/403/404先于覆盖不可用503（PAPER_GROUP_OWNERSHIP_UNAVAILABLE），不泄露隐藏声明者。card/detail/firstGroup/准入和批量来源判断借用同一bank上下文，只有所有者关闭连接，不把PDF/网络等待包进长事务。userDb事务不等于bank快照或跨库原子提交。

先保持既有Canonical记录遮蔽legacy规则，再按唯一current与actor过滤，最后归并不同可见目录。任意Canonical记录（含仅归档/撤回/异常current/隐藏staff）都遮蔽legacy。legacy取最高published数值版本，忽略较高failed，不按目录字典序。缺visibility列和列值NULL沿原reader分别处理。人类非agent Owner才可见staff；历史显示同时验当前和目标，草稿来源仍按既有sourceHidden判定。

保留显式离线解析模式给现有无请求上下文直接调用（包括topic-driver）的latest/flat未注册目录语义，复用同一解包与冲突归并；不能把HTTP索引失效自动转为离线扫描，也不通过改fixture注册行删除旧离线反例。资产独有组可按旧行为读详情，缺DB组仍不可加草稿。

复用 computePrintReadyJudgment。只有已证明missing且旧规则允许才做DB-only聚合；按目标组限定questions，使用与原SQLite trim语义一致的 NOT EXISTS 选项判断并用索引，保留无题判断优先级。零题LEFT JOIN合成行的missing_option_count可由1变0，但必须证明所有实际读者的行为不变，不假称原计数完全相等。

资产复用要求同绑定、同一实际选中的兼容表示及本次稳定读取已验证。相同header/组键/摘要不证明可打印内容相同。历史显示与当前准入可能需不同表示，照实读和计费。公共latest按原selector，不可读或ref-only时回版本；两者可选时纳管核对声明/头/解析状态，读取selector/asset/wrapper证据需覆盖目录换代的稳定性检查。

## 写入、恢复和回填

现有两套publish、promote、rollback、recover共用提取/覆盖模块。最终受影响canonical及legacy绑定在原bank写事务中连同注册行、coverage/claims及epoch提交，即使目前被遮蔽也覆盖legacy。只有事务初始全库就绪且本事务全部变更已验证才能追平epoch，不能用本次单卷更新洗白此前失效。

同时处理导入 .latest-swap.json（含staff version_only与晋升）和独立 .canonical-latest-swap-v1.json。commit前后按既有journal核对已提交DB/索引/实际表示，清理证据前完成核实；staff恢复只读ROLLBACK回调不用于写状态。无法证明则保留journal并停止相关读取、对账，不重放UNKNOWN。回填枚举含首次发布尚无注册行目录。

显式本地迁移/幂等回填/对账CLI支持实际DB与资产根。初次回填覆盖全部已注册canonical历史与legacy published绑定，包括遮蔽/隐藏/零组/坏头。独占相关写入与文件修改，从暂存/替换前至验收后保持稳定；SQLite写锁本身不能锁文件。

纯文件补证/修复（productionCanonicalBackfill可零SQL）必须在动文件前独立事务清空verified_epoch并提交；失败或中断保持未就绪。替换DB后对最终落地库重新失效与对账，旧库标记不算。受控维护收尾才重建ready。仅检查未改输入可保留ready，发现确定漂移不能继续保留。现有pull-run-push直接start不代表已满足生产恢复门禁，本任务不修改部署/host、不宣称线上已闭环。

稳定缺件/坏JSON/不可解包可按旧扫描零声明分类；合法解析坏头必须声明其全部真值组。正确根未确认、根缺失、EACCES/EIO/EMFILE、未决journal或目录换代不能签发全库空集合；保留I/O cause，不用catch-all吞成missing。attach extras现有固定listening/figures边界已足够，不重复造allowlist。

## 成本与验证

计量目标组k、反向索引实际命中C（含历史/隐藏）、关联目录P、实际兼容表示读取U及字节/SHA、DB-only题/选项和所有连接/SQL。同卷多个历史版本不算多个目录冲突。groupIds/paperIds/DB-only子集按实际参数上限分批，扣固定参数，多列键按占位数计；跨批合并再判冲突。用EQP核对曾登记EXISTS、current、legacy最高版、options及claims，不以O(k)掩盖历史放大。

必须验证：两世界冲突/解除、坏头所有组、角色隔离和历史遮蔽、离线野目录、资产独有组、零组/稳定损坏/瞬时I/O、ref-only latest、同组不同可打印内容、未回填/失效后增量不能洗白、纯文件补证、两套journal commit前后中断与幂等、旧reader缓存后切版、参数跨批、多历史命中、实际草稿写入结果和状态码。保留原目录/消费/准入反例，源码正则可改行为断言但不可丢覆盖。

以实际Node SQLite复验查询计划与真实数据成本；重验证由协调人安排独占窗口。所有失败、未测项、基线与候选测量写入实施报告。BUB-322/327的工作集接线须协调文件边界，不复制判断权威。
