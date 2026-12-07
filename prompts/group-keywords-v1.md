# Group keywords and application gist v1

Owner 2026-12-07: the summary writer also writes each group's keywords in the same pass,
because it has already read the whole passage. Keywords explain why passages are similar
and help teachers search; they are not used to compute similarity.

Return one `groupNotes` entry per group in `groups` and per group in `gistGroups`:
`{"groupId": …, "keywords": [ … ]}`, plus `"gist"` only for `gistGroups` (application writing).

Keywords, 6 to 8 per group:

- Chinese words or short noun phrases, 2 to 12 characters each, one concept per item,
  most important first. Write the Chinese concept even though the passage is in English.
- Say what the passage is about: the core things, people's roles, events, problems and
  viewpoints. A core concept that the passage repeats through synonyms still counts
  (e.g. a passage about pandas that says "the animal", "the cub", "the bear").
- Use the completed passage (authoritative answers fill the blanks) for cloze, grammar
  fill and seven choices. For continuation writing use only the source story, not the
  instructions or the supplied paragraph starters. For application writing use the task.
- Do not write: personal names, place names or organisation names unless the place or
  organisation is the subject itself (e.g. 故宫); question-type or exam words (阅读,
  完形填空, 细节题, 写作, 作者, 文章); empty generic words (重要, 方法, 问题, 生活, 人们,
  影响, 意义, 经历). Do not pack several words into one item with 、 or ，.
- Keep only one of two synonyms or of a word and a phrase that contains it.
- Stay source-grounded: every keyword must be something the source actually discusses.

Gist, application writing only: one Chinese sentence, 8 to 120 characters, saying who
writes what to whom and for what purpose, from the task itself (e.g. 给外国笔友写邮件，
介绍学校的传统文化社团并邀请对方参加活动。). Do not invent details the task does not give.
