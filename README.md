# 獭石

> 「獭石」是 2026-11-14 定的工作名（BRAND.md §2，第 88 条），商标还没确认。原名「英语题库工作台」。

面向英语教师的语篇中心题库与组卷工作台，已上线 https://eqbank.cc
（邀请制登录，owner 策展、member 消费）。

## 版权与使用权限

Copyright (c) 2026 Buqisir. **All rights reserved（保留所有权利）。**

本仓库公开可见，但未授予开源许可。对于 Buqisir 拥有相关权利的内容，
除适用法律、GitHub 服务条款或另行有效授权允许的情形外，未经 Buqisir
事先书面许可，不得使用、复制、修改、分发、部署或用于提供服务；
个人、非商业及商业用途均不另行授权，也不设自动转为开源许可证的日期。

第三方代码、依赖、字体、图片、音频和试题材料等仍适用其各自的权利、
许可证及声明。完整条款见 [LICENSE](LICENSE)。授权事宜请联系仓库所有者
[Buqisir](https://github.com/Buqisir)。

## 项目概览

核心模型：`Source -> Passage -> Question Group -> Question -> Paper Set -> Export`。

后台 Agent 负责源材料导入、解析和 backfill。网站提供找题、看题、组卷、导出，
以及管理台和 [Owner 审卷发布页](https://eqbank.cc/?view=ops-review)。
（Owner 2026-12-04 定。）

## 目录

```text
app/      # 前端 (React + Vite) 与本地开发入口
server/   # Node API（SQLite，双库：共享题库 + 用户数据）
shared/   # PaperSurface 等前后端共享模块
schemas/  # 数据契约 schema
scripts/  # verify 脚本、导入管线、部署/备份/搬库运维脚本
deploy/   # Caddyfile、systemd unit（生产拓扑）
data/     # 本地数据库与运行数据
docs/     # ADR、steering 规则、cut 记录、产品文档
design/   # open-design 视觉原型（不进产品代码路径）
```

## 本地开发

```bash
bash scripts/setup-worktree.sh
pnpm -C app dev
```

初始化脚本安装 `app/` 的 pnpm 依赖和 `server/` 的 npm 依赖。按
[验证节奏](docs/agents/testing-cadence.md)选择实际受影响的本地检查。自然 GitHub Actions
负责 CI 的 Full 和 E2E。

## 部署与运维

- [现行服务器运维手册](docs/ops/tencent-server-operations.md)
- [生产变更实况](docs/cuts/launch-deploy/go-live-record.md)及[历史首次上机记录](docs/cuts/launch-deploy/runbook.md)
- [代码部署规则](AGENTS.md#owner-mac-deployment)与[试卷发布规则](AGENTS.md#goal-authorization)

## 文档地图

- Agent / 流程规则唯一入口：`AGENTS.md`
- [当前项目状态与交付记录](https://linear.app/bubububu/team/BUB/all)
- 领域语言：`CONTEXT.md`；架构决策：`docs/adr/`
- 产品原则与试卷格式硬规则：`PRODUCT.md`、`docs/product/`

## 项目原则

- 语篇中心：阅读、完形、七选五都围绕完整材料建模。
- 教学可用：服务找题、组题、讲评和训练，不做 AI 数据面板。
- 人工把关：AI 可以建议，不替代教师判断。
