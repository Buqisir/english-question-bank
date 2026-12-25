# 发卷时的连读标注（BUB-704）

连读标注按「原文 + 第一遍起止时间」对句。重发时改了听力原文或切点，旧标注那几句就不显示，也不报错。
命令都是 `node scripts/connected-speech/after-publish.mjs`，下面简写成 `after-publish.mjs`。

## 单份返修

`repair.mjs run` 发布后自己查。装了模型（`bash scripts/connected-speech/setup.sh`）就当场重算，约 6 分钟；没装就记进待重算名单。

## 批量发卷

1. 开发前把名单指到共享文件夹，每个发卷线程一个文件。不要共用，后写的会盖掉先写的：

   ```bash
   export EQB_CONNECTED_SPEECH_PENDING=/mnt/project-files/connected-speech-backfill/pending/<线程名>.json
   ```

   不设就写在检出里的 `imports/connected-speech-pending.json`，云端会话回收或检出删掉就没了。
2. 照常逐份发。发布前自动记进名单，发布后查过、对得上才去掉。
3. 整批发完，没有别的线程在发卷时，同一个环境变量下跑 `after-publish.mjs --pending`。它一份一份重算，结束时印出名单文件；还有没清的就以失败结束。
4. 名单上写着「标注变少，说不通」的要人看。确认没问题：`after-publish.mjs <卷号> --redo --accept-fewer "原因"`。

## 收尾清单

- 名单清空了，或每一份没清的都写明了原因。
- 本批里已公开、由 Owner 转正的卷：转正时没有命令在跑，不会自动查。转正后逐份补跑 `after-publish.mjs <卷号>`，对不上再加 `--redo`。
