# 单词和短语录音（BUB-785）

- `recordings.csv`：登记，一条录音一行，只追加。`review` 是 `held` 的不挂，原因在 `note`。
- `accepted-ipa.json`：录音用的音标和词典写法不同、但逐条认过是同一个念法的。
- 音频不在这里：服务器 `/opt/eqb/shared/data/word-audio/<SHA-256 前 32 位>.mp3`，只加不改不删。
- 网站读的是 `server/paper-dictionary/word-audio.json`；过生词两本词表（高考 3000 词、万唯）读 `server/vocabulary/program-audio.json`。都由 `build-word-audio.mjs` 生成，不手改。
- 万唯词表里一张卡两个词的（actor / actress），两条录音接成一条放在 `app/public/vocabulary-assets/word-pairs-v1/`，随代码发布，也由 `build-word-audio.mjs` 生成（取线上录音，云端要加 `--use-env-proxy`）。「a / an」两个都放弱读，在 `programs.mjs` 里指明。
- 短语没有自己的录音时，借同拼写连字符单词的（present day 借 present-day）；km 借 kilometre。

发音对不对由录音方（Gemini）检查，这边只核文件、音标和读音编号，不再用机器听（Owner 2026-12-29 定）。

## 加一批新录音

1. 取录音：只把录音分支的清单和 `audio/` 取到临时目录，不把那个分支合进来。先看清单条数、`qa_status` 和提交号。
2. 登记。它会逐个核 SHA-256，对不上读音的列出来、不挂：

   ```sh
   node scripts/word-audio/add-batch.mjs --batch otter-3 --manifest <manifest.csv> --items <items.csv> --audio <mp3 目录> --out <临时目录>
   ```

   重录补丁（清单有 `old_sha256` 和 `new_sha256`，念的内容没变、只是旧的念错）照样登记，不给 `--items`：按旧的那条找读音，新的追加在后面就会替掉旧的。旧的那条留着。
   补丁分支常叠在前几层补丁上，先对一遍中间各层登记过没有，漏的按先后一起登记（2026-12-30 起因：`1be07f2b8` 那 19 条没单独交来，差点漏掉）。

   交回的是复听结果（同形异读那 27 条）时加 `--release`，念对的会解除不挂。
3. 重算挂接表和背词词书，看清 `--list` 里每一条没挂上的原因。只是写法不同的登记进 `accepted-ipa.json`，念法真不同的留着不挂：

   ```sh
   node scripts/word-audio/build-word-audio.mjs --list
   node scripts/word-books/build-runtime-books.mjs
   ```

4. 跑 `node --test server/paper-dictionary/wordAudio.test.mjs`、`scripts/verify-paper-dictionary.mjs`、`scripts/verify-paper-vocabulary.mjs`、`scripts/verify-teaching-example-senses.mjs`。
5. 提交并推到自己的分支，记下完整提交号。
6. **先传音频，再部署。** 反过来的话，新录音放不出来，旧录音也已经被换掉。时段先问协调。在服务器上用 root 跑 `scripts/word-audio/pull-to-server.sh`，`CODE` 写第 5 步的提交，`SOURCES` 只写这一批的 `<完整提交号>:<音频目录>`。输出里「缺」和「坏」都要是 0。
7. 部署后点几个词核对：单词、有两种读音的词、短语，电脑和手机各一遍。

词典改了音标、读音编号或短语写法，测试会报挂接表过期：重跑第 3 步，不再对得上的录音会自动摘下来。

回滚：退回代码就行，音频留着不影响。
