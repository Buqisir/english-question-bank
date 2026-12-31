# ADR-0030: 账号类型与能力表（能力 → 能力包 → 账号）

- Status: Accepted（2026-12-10，Owner 认可三层结构和三档砍法；底座实现）
- 修订：[ADR-0013](0013-owner-member-role-gate.md)（路由闸多一种 `requires`）
- 取代：体检 S10「学生先用 member 账号，不加学生角色」；个人空间方案「角色不进 users 表」一条中关于账号的一半
- 上游：ADR-0012（邀请制登录）、ADR-0014（用户数据隔离）；规划文档「老师与学生账号类型和能力表规划」

## 背景

Owner 2026-12-10 定：以后分老师和学生账号，要有收费分层（免费学生、收费学生、收费老师；学生价低、老师价高），
公益经认证发码；「先把能力梳理好，以后功能多给一些、少给一些，自动形成账号类型」。

此前账号只有 `role`（owner/member，运营权限）、`account_kind`（human/import_agent）和 `status`，
没有任何「能做什么」的概念。

## 决策

### 1. 三层，服务器只问能力

- **能力**：`shared/capabilities/capabilities.mjs` 一份文件，前后端共用，32 项。键写成「范围.动作」，
  **上线后永不改名**（改名等于换一项能力，旧授权记录会失效）；要废弃就从所有包里拿掉、键留着。
- **能力包**：同一文件。五个：`free_student`、`student_plus`、`teacher`、`teacher_plus`（公测期为空）、
  `internal`（全部能力，只经授权发放）。包可以 `includes` 别的包；包里可以给额度写数字，没写 = 不限。
- **账号**：`users.account_type` 只存一个账号类型（`student` → `free_student`，`teacher` → `teacher`）。
- **授权记录**：`account_grants`，见第 3 条。

最终能力 = 账号类型的包 ∪ 当前有效授权给的包和能力 − 当前有效的收回项，由纯函数
`computeAccountAccess` **每次请求现算**，不落库、不缓存进会话；改包、发授权、到期、改类型都在下一次请求生效，
不用重新登录。代码里永远问「有没有这项能力」，不问「是不是老师」。

细则：

- `role = 'owner'` 的真人账号得到全部能力、不限额；`account_kind = 'import_agent'` 一项都没有。
  本地开放模式等同 Owner（沿用 ADR-0013 第 2 条）。
- **底线能力** `bank.read`、`bank.answers`、`space.use`、`community.report` 标 `locked`：除导题 Agent 账号外总是给，
  收回记录和管理台的包调整都去不掉（Owner 2026-12-10：答案、数据不丢、纠错不收费）。要整个停掉一个人，仍然用
  `users.status = 'disabled'`，不受本条影响。
- `implies`：`share.listed` 包含 `share.link`。收回某项能力时，所有 implies 链里含它的能力一起去掉。
- 额度：每个额度挂在一项能力上，取所有「给了这项能力的包」里最宽的值；单项授权给的能力按不限。
  这次只算出数字并带给前端，**没有任何入口按它拦截**（检查点由各入口以后接）。
- 管理台的「能力包调整」（2026-12-10 规划线程改定，取代原来的 add/remove 语义）：Owner 的改动按格子存
  （包 × 能力 → 有、无，或有 + 额度数字；没有记录就跟随上游），存在用户库 `capability_pack_adjustments`。
  `shared/capabilities/` 的 `flattenPacks(adjustments)` 是唯一的语义：每个包先按 `includes` 展开，再把这个包
  自己的格子调整盖在展开结果上（「无」能关掉继承来的能力），下游包从改过的结果继承；输出是平的包，传给
  `computeAccountAccess({ packs })`。服务器每次请求和管理台矩阵都调这一个函数；原来的 `resolvePacks` 删掉。能力键和包名的唯一来源仍是 `shared/capabilities/`。
  没有任何调整时，与按 `includes` 现算的默认包逐组合等价（`verify-capability-table` 守着）。
  调整保存后下一次请求就按新值算：进程内缓存按调整行内容判断，写入时清掉，没有定时过期。
  关不掉的格子由写接口拒绝并说明原因：底线能力；收费老师列里老师档给的（这一档包含老师档）；被别的能力连带
  （`share.listed` 连带 `share.link`）。
- 边界：账号的最终能力仍是各来源的并集。老师列关掉某项后，另外持有学生订阅包授权的老师仍然有它；
  要让某个人确实没有，发 deny 授权。管理台「查账号」逐项列出来源，能看出是哪条授权给的。
- 时间坏掉的授权行往收紧的方向算：pack/capability 行不生效，deny 行照常生效；坏时间的 withdraw
  只撤 pack/capability 行，不撤 deny。

### 2. `users.account_type` 不加 CHECK

SQLite 改 CHECK 要重建整张表。取值在代码里对照 `ACCOUNT_TYPES` 校验；读到不认识的值按学生包算，
并在服务器日志里记一次。以后加「家长」「学校版」只加一个类型和包，不动表结构。

`role` 和 `account_kind` 两列不动：现有 Owner 路由和处理函数里对 owner 的比对一行不改，运营权限不进能力表。

### 3. `account_grants` 只追加

字段：`id, user_id, kind, target, starts_at, ends_at, source, external_ref, granted_by, note, created_at`。

- `kind`：`pack`（给一个包）、`capability`（给单项）、`deny`（收回单项）、`withdraw`（撤销同一账号之前的某条
  pack/capability/deny 记录，从 `starts_at` 起生效）、`account_type`（改类型的留痕，不参与计算）。
- `source`：manual、trial、gift、subscription、school、public_good、code。表里不出现任何支付渠道专有的概念。
- 生效：`starts_at <= now < ends_at`；`ends_at` 为空 = 长期。
- 触发器拒绝 UPDATE、DELETE 和用 `INSERT OR REPLACE` 顶掉已有的行。`user_id` 外键不带 ON DELETE：
  有授权记录的账号删不掉，以后做注销要另定办法（停用仍走 `users.status`）。
- 命令行的 `--from`/`--until` 必须带时区（如 `2027-01-01T00:00-08:00`），避免按 UTC 零点或服务器时区误算。
- 续期是新的一行，退款是一行 withdraw，出了争议能完整回放。
- 现在只由 Owner 在服务器上用 `scripts/grant-account.mjs` 写；以后支付回调、兑换码写同一张表。
- 公益授权的 `source = public_good`，只记来源和备注（伙伴名），不记原因，界面上与付费授权无差别。

### 4. 迁移：现有真人账号全部归老师包

用户库 `user_version` 3 → 4。`ensureAuthDatabaseShape` 加列（默认 `student`）和授权表；
`ensureUserDatabaseShape` 在 `user_version < 4` 时、和版本号写入同一个事务里把 `account_kind = 'human'` 的行
一次性写成 `teacher`（含 Owner 和已停用账号；导题 Agent 账号不动）。之后新建的学生账号不会被改回。
上线当天所有现有账号的能力与今天一致。服务启动时原有的那次可写打开保证第一个请求读会话前表结构已到位。
版本号在写锁里重读一次，避免服务启动和 create-user 同时迁移时把刚建的学生改成老师。
已知限制：在 v4 库上运行旧代码（回滚或旧 checkout）的 create-user 建出的成员会落成 student，且不会再被回填；
部署按 migration 分类、不回滚代码，所以只在手工回滚时出现，出现时用 `--set-account-type` 改回。

### 5. 建号必须写类型

`create-user.mjs`：真人 member 账号**必须**写 `--account-type student|teacher`，避免默认值悄悄给出老师能力；
`--role owner` 不写时默认 `teacher`（Owner 角色本来就全能力）；`--account-kind import_agent` 不收这个参数。
`--set-account-type` 改类型，同时在授权表留一行 `account_type`，个人数据都按 `user_id` 存，原样保留。

### 6. 路由闸：`requires`（修订 ADR-0013）

`defineRoute(method, pattern, handle, { requires: 'share.link' })`。检查和 `ownerOnly` 在同一个
`beforeHandle` 钩子里、读请求体之前，同样只在 `authMode === 'enforced'` 时生效（开放模式 = Owner 视角）。
先查 `ownerOnly`（403 体仍然是 `{ error: 'forbidden' }`），再查 `requires`：缺能力回
`403 { error: 'capability_required', capability }`，前端据此决定显示什么。`requires` 写了不认识的键，服务启动时直接报错。
路由器本身只携带字符串，不认识任何能力（`server/router/index.mjs` 保持无策略）。

### 7. 前端

`/api/auth/me` 的 `user` 多带 `accountType`（导题 Agent 账号为 null）、`capabilities`、`limits`。页面用
`useCapability(key)` / `useCapabilityLimit(key)`（`app/src/auth/useCapability.ts`），不再自己判断身份。
开放模式、Owner、没走到 AuthGate 的 harness 一律为真（与 `useIsOwnerView` 同一规则）。
无权限的入口隐藏（沿用 ADR-0013 第 3 条）；「看得到但提示怎么开通」等收费上线再启用。
前端隐藏只是体验层，安全边界仍只在服务端。

## 不在本次范围

邀请码和兑换码、注册、收费与支付回调、班级管理（`class.manage`/`class.join` 只留键）、额度的实际拦截、
老师身份确认、把现有入口接上 `requires`/`useCapability`（下一步单独做）。跨用户读取（老师看学生数据）
仍要另立 ADR 并独立审查，账号类型是老师不带来任何跨用户读取。

## 后果

- 新增或调整一项产品功能的开放范围 = 改能力文件里的包，部署即生效；破例给某个人 = 发一条授权。
- 每次读会话多一次按 `user_id` 有索引的查询，500 人规模可以忽略。
- 授权表不能改不能删：手工发错只能追加 withdraw。
- `scripts/verify-account-capabilities.mjs` 覆盖计算、迁移、表规则、两个命令行和真实服务器的 `/api/auth/me`。
