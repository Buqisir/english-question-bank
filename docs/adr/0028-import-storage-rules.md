# ADR-0028 导题大文件存储规则

状态：已采纳（Owner 2026-12-09 定，线程「设计导题大文件的存储规则」）。方案与调研见
[方案文档](https://claude.ai/artifact/Am216BRcgdeeAWYh95mgSm)。

## 起因

2026-12-09 生产只读统计（导题盘 99G，已用 42G）：每卷封存版 `canonical/source-capture-v1.json`
共 11.7 GiB，其中 11.4 GiB 是把原卷 PDF、OCR 证据等原件再以 base64 内嵌一遍；这些原件在
`source-evidence/*.bin` 和修订原文件里本来就各存了一份。旧格式听力 `*-rule.json` 103 个共 3.7 GiB
（现行 `listening-rule-evidence-v2` 只传摘要，200 个共 22 MiB）。公测从 500 人起步，以后按需扩到
对象存储或多机，规则不能绑死在本机路径上。

## 规则

- **S1 字节只存一份。**二进制和大文本只作为独立文件（blob 存储按 sha256 寻址）；JSON 只放名片
  `{sha256, byteLength, mediaType}`。已有格式（source-capture-v1）按 S6 用存储层“拆开存、读时拼回”。
- **S2 按哈希引用，不按路径或机器。**换本机盘、R2 或多机只换 blob 后端，规则不变。
- **S3 文件登记表。**送审包每类文件在 `shared/import-storage/reviewFileRegistry.mjs` 登记层级
  （publication / review / debug / derived）、保留、预算；导题送审时未登记的路径直接拒收。
- **S4 调试明细可不在场。**结论永远在场；明细在场就必须哈希一致（借 BagIt fetch.txt）。（待实现，第 2 步。）
- **S5 保留期。**最新修订、已发布和回退目标按根保留（BUB-378 每日清理）；被替换修订 14 天宽限；
  调试明细发布后 90 天可归档。
- **S6 旧格式只读、不改写。**已封存字节永不原地改；新存法必须能逐字节还原旧字节并核对哈希，写时试拼失败就整份存。
- **S7 护栏。**送审时拒收超预算文件和内嵌大段 base64 的 JSON（≥64 KiB 连续 base64，登记的旧 image-bundle 除外）；
  每日清理日志带各类占用（`storage.byCategory`），空闲低于 20 GiB 置 `lowFreeSpace`。

## 第 1 步实现（本 ADR 同批）

- `server/paper-canonical/sourceCaptureAtRest.mjs`：封存版和发布目录写 `canonical/source-capture-v1.at-rest.json`
  （去掉与旁边 `source-evidence/*.bin` 完全一致的 `encodedBytes`），读取时拼回并核对原 sha256。
  格式、摘要、Candidate、发布清单、历史权威重算和回退都不变。线上内存本步不变（仍拼回整份）。
- 读口：`restoreSealedReviewPublication`（封存版）、`validateCanonicalPublicationBundle`（所有发布目录读取都经它）。
- 旧卷不动；旧 rule.json 和旧卷 source-capture 脱水放第 2 步，需 Owner 单独授权。

## 第 2 步：旧卷原卷记录迁移（Owner 2026-12-09 同意“给卷子瘦身”）

- 生产只读实测（inv-uc7gr3g17q）：旧原卷记录 334 份在封存版里（多数与 blob 去重副本共用一个 inode，约 11.2 GiB），
  30 份在已发布版本目录（约 0.6 GiB）。
- `server/import-review/sourceCaptureMigration.mjs` + `scripts/migrate-source-capture-at-rest.mjs`：默认只读预演；
  `--apply` 持 BUB-378 清理锁，逐目录写 at-rest、从盘上拼回核对与清单 sha256 一致后，才删 blob 去重链接和整份文件。
  不改 manifest.json、数据库承诺摘要或任何摘要；异常（摘要不符、证据缺失、已有不同 at-rest、符号链接）跳过并报告。
- 封存版读取（`restoreSealedReviewPublication`）：清单列整份、盘上只有 at-rest 时读 at-rest，拼回后必须等于清单的 sha256 和长度。
- blob 去重副本只供后来相同封存复用 inode，没有读者按摘要取原卷记录，删掉不影响任何读取。
- 旧格式听力规则文件（`*-rule.json`，约 3.7 GiB，修订原文件 + 正式存储回执都引用）和 S4 另行设计。

## 借鉴

OCI 镜像 descriptor 与仓库 GC、Git LFS 指针与 clean/smudge、BagIt（RFC 8493）、Nix GC roots、
restic forget/prune、Sentry 调试文件与 GitHub Actions 产物保留期。详见方案文档。
