# Agent API v1

Owner 登录网站，打开「管理 → 数据维护 → Agent 口令」，填写名称后新建。
明文只显示一次，请保存到 Agent 的私有环境变量，勿提交到代码库。Owner 可随时作废口令。

每次请求携带 `Authorization: Bearer <口令>`。当前权限包括 `read`（GET 查阅）、
`report:append`（GET、POST 报告）和 `drafts:write`（GET、PUT 草稿）。
口令须含对应权限。`GET /api/agent/v1/meta` 自查只需有效口令，无需 `read` 权限。报告走 `/api/agent/v1/reports`，草稿走
`/api/agent/v1/drafts/:paperId/:questionId`。下文列出 `read` 的卷和题组端点，可读取已发布卷与每套卷最新
`awaiting_review` Candidate revision 及来源答案。
同一 `paperId` 已发布时优先返回已发布卷，不重复；`changes_requested`、OCR 等其他状态不出现。
卷列表和详情的 `status` 为 `published` 或 `awaiting_review`，待审卷另带 `revisionId`。
待审卷同样支持卷详情、题组详情和筛选；不按口令区分范围。
待审卷列表优先使用 DB 摘要，冷缓存下年份、类型和 `groupCount` 可能为 `null`；按年份/类型筛选时补读轻量 JSON。
卷详情和题组详情仅加载目标卷；题组列表逐套读取轻量 JSON，不读取或校验 PDF、音频、图片。

| 接口 | 返回 |
| --- | --- |
| `GET /api/agent/v1/papers?type=real&year=2026&q=` | `{papers:[{paperId,title,year,type,status,revisionId?,groupCount}]}` |
| `GET /api/agent/v1/papers/:paperId` | 卷信息与 `groups`，各组保留原文结构、题目、选项和 `answer` |
| `GET /api/agent/v1/groups?section=&type=&year=&q=&limit=50&offset=0` | `{groups:[摘要],total,limit,offset}`，预览最多 80 字 |
| `GET /api/agent/v1/sections?type=&year=` | `{sections:[{section,count}]}`，count 为该分节的题组数 |
| `GET /api/agent/v1/groups/:groupId` | 完整题组与 `paperId/paperTitle` |

`type` 为 `real`（真题）或 `mock`（模拟）；`section` 精确匹配返回的题型/部分名。
`q` 忽略大小写、按空白分词且全部词须以子串命中；papers 搜卷名/paperId，groups 搜卷名及题组全文（含题干、选项，不受预览截断限制）。空查询不限。
待审预览缺失或不可读时，需要内容的筛选、题组列表和分节统计跳过该卷；该卷详情返回 404。无内容筛选的卷列表仍可返回 DB 摘要。
已发布卷缺少来源类型元数据时，仅用绑定同一卷资产且一致的 DB `sources.source_type` 补充；缺失或冲突仍为 `null`。
`limit` 为 1–200，默认 50；`offset` 默认为 0。
原文沿用资产的 `passage`、`content`、共享选项或 `writingTask`，不展平为字符串。
来源答案缺失时 `answer` 为 `null`；未知年份为 `null`；类型缺来源记录时按 paperId 约定补（`paper-mock-…` 为 mock，`paper-YYYY-…`/`paper-gaokao-YYYY-…` 为 real），仍无法判断为 `null`，不从卷名猜测。

```sh
export EQB_AGENT_TOKEN='在此填入刚创建的口令'
curl -H "Authorization: Bearer $EQB_AGENT_TOKEN" \
  'https://eqbank.cc/api/agent/v1/papers?type=mock&year=2026'
curl -H "Authorization: Bearer $EQB_AGENT_TOKEN" \
  'https://eqbank.cc/api/agent/v1/papers/paper-example'
curl -H "Authorization: Bearer $EQB_AGENT_TOKEN" \
  'https://eqbank.cc/api/agent/v1/groups?limit=10&offset=0'
curl -H "Authorization: Bearer $EQB_AGENT_TOKEN" \
  'https://eqbank.cc/api/agent/v1/groups/group-example'
```

每口令每进程每分钟 `read` 最多 120 次，报告和草稿各 30 次，超限返回 429 与
`Retry-After`（秒）。无效或作废口令返回 401，权限不符返回 403，端点不支持的方法返回 405。
这些接口供服务端 Agent 使用，不提供额外浏览器跨域设置。
