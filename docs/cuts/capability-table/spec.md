# 管理台「能力表」页

状态：实现中（2026-12-10）。规划：Claude Doc「老师与学生账号类型和能力表规划」·「管理台的能力表页」一节
（https://claude.ai/artifact/ETdvRNCVt7Fg1vb1CZnRnZ）。底座（能力文件、account_type、account_grants、计算函数）
在线程「搭账号类型与能力表底座」，本页叠在它上面。

## 为什么要这一页

Owner 2026-12-10：具体哪档给哪些功能以后还会反复敲；以后砍功能、给得更多、权限更大，都要好调。
所以能力的键和默认归属留在仓库（`shared/capabilities/capabilities.mjs`），Owner 的调整存用户库、盖在默认值上，
不用改代码、不用部署。

## 四块

1. **看**：能力 × 能力包矩阵。行按线分组，列是五个包。格子写「有 / 无 / 每天 5 题组 / 不限」。
   经 `includes` 从别的包带来的格子用淡墨，Owner 改过的格子右边一个点睛色小点；底线能力画锁、不能点。
   「只看改过的」筛选。
2. **调**：点格子出浮层，选 有 / 无（带额度的是 不限 / 限量 / 无 + 数字），「保存，马上生效」。
   每次改动写一行改动记录（谁、何时、从什么改成什么），记录可「改回」；单格「恢复默认」、全表「全部恢复默认」（确认框）。
3. **预览**：「按某一档看网站」。服务器给 Owner 发一个会话级 cookie `eqb_preview_tier`；只有 Owner 角色的真人会话认它，
   认了以后 `/api/auth/me` 的能力和路由的 `requires` 检查都按那一档算。运营权限（ownerOnly）不受影响，所以退出键一直在。
4. **查**：按用户名看一个账号的类型、全部授权（生效 / 未开始 / 到期 / 撤销）、最终每项能力和来源。

## 存储

- `capability_pack_adjustments(pack, capability, has, limit_value, updated_by, updated_at)`，主键 (pack, capability)。
  只存和默认不同的格子；恢复默认 = 删行。
- `capability_pack_adjustment_log`：只追加（触发器禁改禁删）。
- 计算：调整行 → `flattenPacks(adjustments)`（shared/capabilities，唯一语义，见 ADR-0030）→ 传给
  `computeAccountAccess({..., packs})`。进程内缓存按行内容判断、写入时清掉，没有定时过期。
  底线能力由 `flattenPacks` 保证去不掉，服务端写接口也拒绝。

## 两道保险

- 底线能力 `bank.read`、`bank.answers`、`space.use`、`community.report` 锁在代码里，页面和接口都关不掉。
- 运营权限（审卷、发布、题库写入、Agent 口令）不在表里，页面怎么点都给不出。页面和接口只有 Owner 能用。

## 调研（2026-12-10，均已打开阅读）

| 项目 | 怎么做 | 借鉴 / 不选 |
| --- | --- | --- |
| [Moodle Managing roles](https://docs.moodle.org/503/en/Managing_roles) | 角色逐项编辑，「Reset」回默认；「Allow role switches」等是勾格矩阵 | 借：恢复默认、勾格矩阵；不选逐角色一页（我们只有 5 个包，一张表看全） |
| [Moodle Check permissions](https://docs.moodle.org/403/en/Permissions) | 选一个用户看能力；Capability overview 有「Show differences only」 | 借：查账号、「只看改过的」 |
| [Moodle Switch roles](https://docs.moodle.org/503/en/Switch_roles) | 用户菜单切换角色看课程，提醒仍是同一个人 | 借：按某一档预览；同样说明只是显示和请求按那一档算 |
| [Canvas 权限页](https://community.canvaslms.com/docs/DOC-15229-4214947873) + [Roles API](https://developerdocs.instructure.com/services/canvas/resources/roles) | 每格 Enable / Disable + Lock，改了自动保存；API 区分 explicit 与继承（prior_default） | 借：锁、显式 vs 继承（淡墨）；不选自动保存（一改影响所有该档账号，要点保存） |
| [Strapi RBAC](https://docs.strapi.io/cms/features/rbac) | 按内容类型勾 CRUD；有自定条件的权限带一个点；Super Admin 只读 | 借：改过的格子带点、超级角色只读 |
| [Unleash RBAC](https://docs.getunleash.io/concepts/rbac) | 用户详情「Access overview」列实例和项目权限 | 借：查账号的来源说明 |
| [Discourse 设置回滚帖](https://meta.discourse.org/t/rollback-settings-changes-right-from-admin-logs-page/22238) | 设置有「Reset Default」；有人要从日志一键回滚 | 借：改动记录每行「改回」 |
