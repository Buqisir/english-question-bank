# 小海湾纪念物（人文关怀 K1）

状态：实现中（2026-12-10）。规划：Fable 线程「规划全站人文关怀点」，方案
<https://claude.ai/artifact/Q1KurPMiXZt3712ZYr1v6o>。Owner 12-10 12:43 PT 看过第五版原型后整体认可
（「可以的可以的，上报协调」）；28 项待定按方案建议值做，新共享组件、色值、改 BRAND/DESIGN 仍要 Owner 在实现线程亲自点头。

成员在 EQB 里做过的好事和啃下来的难处，变成一件件有日期、有来历的纪念物，收进个人空间的「小海湾」。
一份数据两种看法：上面是画（K2 的 CoveScene），下面是按日期的清单（读屏的正身）。

## 八条底线

任何一条破了，它就滑回刷分激励。改动纪念物的数据、接口、画面、文案前先对照这八条。

1. **记事不记分。** 每件纪念物是一件有日期、有来历的事。没有总数、等级、经验值、进度条，接口不给总数字段。
2. **不预告，不可刷。** 没有灰色图鉴、没有「还差什么」。同一来源只发一次（来源键唯一）；有的种类一天最多一件；同一天同一种事只演一次完整的致谢时刻。
3. **只增不减，永不枯。** 没有删除、过期和惩罚。花按日历长（21 天开满），来不来都长，离开一个月回来看到的是开好的花。
4. **不比较，永远只有本人可见。** 只按用户编号存，不带班级字段；没有任何查看别人纪念物的接口，老师和管理台也没有。
5. **不催。** 没有通知、红点、角标、数字、限时。`freshIds` 只用于进海湾时新物件淡入一次，不得据此在任何地方提示。
6. **来源只有三类：帮了别人、啃下难处、第一次。** 不给登录、连续天数、题量、正确率、背词数、学习时长、整数关口。
7. **不能买卖。** 没有货币和商店；纪念物永远不是付费点，不接订阅和能力包，不分老师学生。
8. **安静可关。** 环境动效慢而少、可停；减少动态效果时全静；个人空间首页那一条可以收起。

## 数据（用户库 `keepsakes`）

| 字段 | 说明 |
| --- | --- |
| `id` | uuid，稳定不变（K2 用 `coveSeed + id` 算位置和花的品种） |
| `user_id` | 只按用户编号存 |
| `kind` | `stone` `flower` `scallop` `starfish` `clam` `kelp` `flatstone`；在 `shared/keepsakes/keepsakes.mjs` 校验，表上不加 CHECK（SQLite 改 CHECK 要重建表；12-09 `group_type` CHECK 卡住发布） |
| `source_key` | `UNIQUE(user_id, source_key)`，重复触发不多发 |
| `paper_id` `group_id` `question_id` | 可空，清单回到那份卷用 |
| `detail_json` | 文案变量快照，只收 `paperTitle` `label` `module`，各 ≤120 字 |
| `rule_version` | 发放规则版本（`KEEPSAKE_RULE_VERSION`） |
| `occurred_at` | UTC 时间 |
| `local_day` `time_zone` | 发放时按用户本地日算好存下；页面在请求头 `x-eqb-time-zone` 带 IANA 时区，不合法或缺失回退 `Asia/Shanghai` |
| `seen_at` | 进海湾看过（只为淡入一次） |

不存坐标、不存花的样子（由 `local_day` 和今天算，`flowerGrowth`）。

## 发放（只在服务端）

各功能在自己的事成功之后调 `grantKeepsakeSafely()`（永不抛错，失败不影响那件事），页面不能申报。只给真人账号，导题 Agent 账号不发。

| 来源 | 种类 | 来源键 | 上限 |
| --- | --- | --- | --- |
| 第一次打开个人空间（`GET /api/my-space/overview` 里判） | stone | `first-visit` | 一人一块 |
| 新开一条成员纠错（合并进已有的不算） | scallop | `scallop:<paperId>:<本地日>` | 同日同卷一枚 |
| 在更早的某一本地日在网站上做错、今天在网站上做对（一期只接听力） | clam | `clam:<paperId>:<questionId>` | 每题一只；一天最多一只 |

蛤只认服务器记过的作答（`source = 'practice'`），学生自己标的错题不算，否则「先标错、隔天做对」可以刷。
时区头用户能改，所以有每日上限的种类另按真实时间卡一道：同一种上一件发出后至少隔 12 小时；蛤的「隔天」也要求做错和做对至少隔 12 小时。
二期：评价递小花（T2）、题集首次被用递海星（T4）、学期巨藻、老师的扁石。

## 接口

- `GET /api/my-space/keepsakes` → `{ schemaVersion, coveSeed, today, items: [{ id, kind, occurredAt, day, paperId, groupId, questionId, detail, followUp, seen }] }`，按时间倒序，最多 1000 件。扇贝的 `followUp = { kind: 'fixed', at, day }` 读时现算：同日同卷的报告有 fixed 且那个版本已公开。
- `POST /api/my-space/keepsakes/seen` `{ ids }`（≤50，同源）→ `{ changed }`。
- `GET /api/my-space/overview` 多一段 `cove: { coveSeed, today, recent: [{ id, kind, occurredAt, day }]（≤24）, freshIds }`；没有纪念物就缺键。
- `POST /api/community/reports` 响应多 `keepsake: { kind } | null`，只在真的发了时有，致谢时刻据此加「收进小海湾了」。

## 上线节奏

K2 画面挂上之前，首页入口和致谢里的「收进小海湾了」只对 owner 出；发放照常写库（成员以后打开时东西都在）。直接打开 `?view=my-space&spaceSection=cove` 可进，只读本人数据。

## 待办

- 删除账号时级联删除这张表；「我的数据」导出要带上它（个人空间 N9，都还没做）。
