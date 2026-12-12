# Group search phrases v1

Owner 2026-12-10 (方案「检索、相似篇章与听力推荐算法完善方案」第 3 项, BUB-382). After the
summaries and the public search metadata are final, two small workers each write, independently,
for every group in the request, 8 phrases that a Chinese senior-high English teacher or student might type into the
question-bank search box and expect to find this passage. They are stored as a finished product;
nothing calls a model at search time. The search engine matches them word by word, so they must
use the words people actually type.

Input: each group's `text` is its content profile, the same text the similar-passage vectors
use: the Chinese summary, then 「话题：…」, then 「体裁：…」. You get no English passage, no
questions and no answers; write only from the profile.

Write exactly 8 short Chinese phrases per group, 2 to 12 characters each:

1. At least 3 synonyms or broader terms that do not appear in the profile. If the profile says
   环境保护, write 环保, 低碳生活 or 生态; if it says 航天员, write 太空探索 or 宇宙.
2. At least 2 concrete objects or events: a kind of person, an animal, a place, an activity, a
   thing being studied.
3. At least 1 colloquial phrase combining the kind of text and the topic (讲坚持的记叙文,
   科学实验说明文).
4. At least 1 teaching or moral-education angle (挫折教育, 亲子关系, 劳动教育, 文化自信).
5. Do not copy the summary sentence by sentence. Do not write question-type names (阅读, 完形,
   七选五, 语法填空), years or paper names. Do not invent anything the profile gives no ground for.
6. No two phrases may repeat or differ by only one or two characters.
7. Chinese only: no spaces or punctuation inside a phrase. Write English names and terms in
   Chinese or leave them out; a two-letter abbreviation such as AI is fine.

Also write 1 to 2 English keywords per group in `phrasesEn`, kept apart from the 8 Chinese
phrases: the common English words a teacher would type to search for this topic (climate change,
volunteer, artificial intelligence, mental health). Lowercase, 1 to 4 words each, letters and single
spaces only, no names.

Output, with `groupId` and `profileHash` copied unchanged from the request:
`{"promptVersion": "group-search-phrases-v1", "groups": [{"groupId": …, "profileHash": …, "phrases": [8 Chinese phrases], "phrasesEn": [1–2 English keywords]}]}`

Read the groups a few at a time and write each one yourself; do not generate them with a script
or a template.
