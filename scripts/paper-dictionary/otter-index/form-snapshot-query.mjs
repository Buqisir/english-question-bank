#!/usr/bin/env node
// 打印一段只读查询脚本：在生产出现索引上，把同形词（found、left、being…）按词形数一次，并挑出含这个词形的候选例句。
// 结果给 build-form-bases.mjs --snapshot 用（BUB-599）。只读一次，不改数据。
// 用法：node form-snapshot-query.mjs > q.sh，在服务器上跑；第一行是总字节数，后面是 xz + base64，每段 9000 字节，PART=2、3… 取后面几段，取完删 /tmp/otter-forms.xz。
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { formRows } from '../../../server/paper-dictionary/formBases.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const pairs = formRows(rootDir).flatMap(([form, ids]) => ids.map((id, at) => `('${form}','${id}',${at === 0 ? 1 : 0})`))
if (pairs.some(pair => !/^\('[a-z'-]+','w:[a-z0-9-]+',[01]\)$/u.test(pair))) throw new Error('词形或词条 id 不合预期')
const sql = `
CREATE TEMP TABLE want(form TEXT, entry_id TEXT, own INTEGER);
INSERT INTO want VALUES ${pairs.join(',')};
CREATE TEMP TABLE hit AS SELECT w.form, w.own, o.id, o.paper_id, o.block_key, o.sentence, o.sentence_start, o.start_cp, o.end_cp, o.entry_id,
    o.sense_id, o.role, o.rep_public, o.rep_all, o.ambiguous, o.group_id, o.group_type, p.tier, p.year
  FROM want w JOIN occurrence o ON o.entry_id = w.entry_id AND lower(o.surface) = w.form
  JOIN paper_index p ON p.paper_id = o.paper_id AND p.status = 'indexed';
SELECT json_object('k','new','form',form) FROM want WHERE own = 1 AND entry_id NOT IN (SELECT entry_id FROM entry_match_key);
SELECT json_object('k','judged','form',form,'sense',sense_id,'n',COUNT(*)) FROM hit WHERE sense_id IS NOT NULL AND ambiguous = 0 GROUP BY form, sense_id;
SELECT json_object('k','count','form',form,'entry',entry_id,'paper',paper_id,'n',COUNT(*),'groups',COUNT(DISTINCT group_id))
  FROM hit WHERE own = 0 AND rep_all = 1 AND ambiguous = 0 AND role IN ('passage','option') GROUP BY form, entry_id, paper_id;
CREATE TEMP TABLE sent AS SELECT h.*, p.title, b.paragraph_id, b.text AS block_text,
    (SELECT MIN(n.sentence_start) FROM occurrence n WHERE n.paper_id = h.paper_id AND n.block_key = h.block_key AND n.sentence > h.sentence) AS next_start
  FROM hit h JOIN block b ON b.paper_id = h.paper_id AND b.block_key = h.block_key JOIN paper_index p ON p.paper_id = h.paper_id
  WHERE h.own = 0 AND h.rep_all = 1 AND h.ambiguous = 0 AND h.role = 'passage' AND h.group_type <> 'errorCorrection' AND h.sense_id IS NOT NULL AND b.paragraph_id IS NOT NULL;
WITH t AS (SELECT *, trim(substr(block_text, sentence_start + 1, coalesce(next_start, length(block_text)) - sentence_start), char(32,10,9,160)) AS text FROM sent),
  good AS (SELECT *, ROW_NUMBER() OVER (PARTITION BY form, sense_id ORDER BY tier = 'gaokao' DESC, abs(length(text) - 60), paper_id, sentence) AS r FROM t
    WHERE length(text) BETWEEN 20 AND 220 AND instr(text, '__') = 0 AND unicode(text) NOT BETWEEN 97 AND 122
      AND substr(text, -1) IN ('.', '!', '?', '”', '"', '’') AND text NOT GLOB '*[一-龥]*')
SELECT json_object('k','example','form',form,'sense',sense_id,'paper',paper_id,'title',title,'group',group_id,'paragraph',paragraph_id,
  'before',substr(block_text, max(1, sentence_start - 29), min(30, sentence_start)),'after',coalesce(substr(block_text, next_start + 1, 10),''),'sentence',sentence,'start',start_cp,'end',end_cp,'tier',tier,'text',text) FROM good WHERE r <= 12;
`
console.log(`DB=/opt/eqb/shared/data/paper-dictionary/otter.sqlite
T=/tmp/otter-forms.xz
if [ "\${PART:-1}" = 1 ]; then sqlite3 "file:$DB?mode=ro" <<'SQL' | xz -9 > $T
${sql.trim()}
SQL
fi
stat -c %s $T
tail -c +$(( (\${PART:-1} - 1) * 9000 + 1 )) $T | head -c 9000 | base64 -w0`)
