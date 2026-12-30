# 同形异读词复听（27 条）

`items.csv` 里的 27 条录音，机器打分更像 `suspected_ipa`，不像要念的 `target_ipa`。没有人耳确认，可能有误判。

- 原录音：`source_branch` 的 `source_commit` 里的 `audio_file`，`sha256` 是文件哈希。
- 逐条听：念的是 `target_ipa` 就标 `pass`；不是就按 `target_ipa` 重录，英音 George、美音 Jessica，规格和原批次一致。
- 结果放新分支 `audio/heteronym-relisten` 的同一目录：重录的音频放 `audio/`，文件名 `<item>-<accent>.mp3`；`manifest.csv` 每条一行，27 条都要有，列为 `item,word,accent,pronunciation_id,ipa,qa_status,file,bytes,sha256,notes`。`qa_status` 写 `pass`（原录音没错，`file` 和 `sha256` 写原来的）或 `rerecorded`。
- 不改原来两个分支里的文件。
