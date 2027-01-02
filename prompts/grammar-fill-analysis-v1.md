# Grammar-Fill Analysis Prompt — V1

## Purpose

Produce a reviewed-analysis JSON object for 高考英语语法填空 (grammar fill) groups (q56–q65, 10 blanks, no A–D options).

This is an API response task, not a chat answer, not a research report, and not a free-form explanation.

## Output Requirement

You MUST return exactly one JSON object as plain text in this API response.
The first non-whitespace character MUST be `{` and the final non-whitespace character MUST be `}`.

Do NOT create or download a file.
Do NOT return `UNABLE_TO_CREATE_FILE`.
Do NOT wrap JSON in markdown fences.
Do NOT write a filename heading.
Do NOT write "Here is the JSON".
Do NOT explain what you are doing.

## Reasoning Rule

Reason carefully internally about:

- each blank's `blankType`: `given` (has a hint word in parentheses) or `no-hint` (no hint)
- for `given` blanks: what POS is the hint word → which `given` sub-facet → what form does the blank need
- for `no-hint` blanks: what functional word is missing (preposition / article / pronoun / conjunction)
- the syntactic trigger words in the passage that prove the answer (evidence)
- the shortest complete sentence skeleton that shows why this slot needs this form
- a nearby parallel, paired, referential, or tense structure that can verify the judgment when one exists
- exact field names and enum values
- the syntactic `role` for non-finite verb blanks only
- the controlled `similarityProfile.route` and any applicable `features`

But output only the JSON object.

Required together: valid JSON and enums, exact passage substrings in
`evidence.signalText`, an answer accepted by the authoritative key, and an
explanation supported by the sentence structure. Plain Chinese is acceptable;
a correct answer does not make an inaccurate explanation acceptable.

## Teaching Model

Identify each blank's **考点 (facet)** from its actual sentence structure.
Explain the local evidence and required form naturally; do not impose a personal
teaching framework or fast/slow solving path.

Two blank families (primary axis):

- **`given`** 有提示词：the hint word's POS is the gate into the `given` sub-branch; the answer is a **form-change** of the hint (tense / non-finite form / POS derivation …).
- **`no-hint`** 无提示词：the answer is a **function word** to be supplied (article / preposition / conjunction / pronoun).

### `given` sub-branch selection rule

The hint word's POS = entry into which `given` sub-facet:

| Hint POS | Default facet | Exception |
| --- | --- | --- |
| verb (原形) | `given.verb` → 根据句子结构判断谓语/非谓语（分词 `-ed`/`-ing` 作表/定/状/宾补/主补 → `non-finite` + `role`） | blank needs noun → `conversion.verb-to-noun`；blank needs a **non-participle** adjective (`-able`/`-ous`/`-ful`/`-ive`, `a-`) → `conversion.verb-to-adjective`；blank needs an adverb → `conversion.verb-to-adverb` |
| noun | genitive (`'s`) → `given.noun.genitive`；regular plural of the hint → `given.noun.number` | blank needs a different POS or a same-POS derived word (e.g. occupational `-er`/`-or`) → `given.conversion.noun-to-noun` / `noun-to-adjective` / `noun-to-verb` |
| adjective | comparative/superlative of the hint → `given.adjective.comparison` | blank needs an adverb (`-ly`) → `given.conversion.adjective-to-adverb`；blank needs a noun → `given.conversion.adjective-to-noun`；same-POS adjective derivation (negative prefix or derivational suffix) → `given.conversion.adjective-to-adjective` |
| pronoun | `given.pronoun` | — |
| numeral | `given.numeral` | — |

**词形转换（`given.conversion.<src>-to-<dst>`, 2026-07-15 owner 拍板"词性转换"→"词形转换"重铸，方向矩阵制，9 向）：** use ONLY when the blank's POS genuinely differs from the hint's POS (or, for `noun-to-noun` / `adjective-to-adjective`, is a same-POS derived word) — NOT when it's the hint's own inflection (plural/genitive/comparison/finite-tense/non-finite-role, all of which have their own dedicated facet above):
- `noun-to-noun`: hint is noun, blank is a different noun derived from it (e.g. occupational suffix `-er`/`-or`: photograph→photographer)
- `noun-to-adjective`: hint is noun, blank needs an adjective
- `noun-to-verb`: hint is noun, blank needs a verb
- `adjective-to-adverb`: hint is adjective, blank needs an adverb (`-ly`)
- `adjective-to-noun`: hint is adjective, blank needs a noun (介词后 / 缺主宾 / 限定词后 → 名词；常见后缀 `-ity`/`-ty` curious→curiosity, `-ness` happy→happiness, `-ce`/`-cy` confident→confidence／accurate→accuracy, `-ment`)
- `adjective-to-adjective`: hint and answer are adjectives. Use `negative-prefix` when context requires a negative prefix (e.g. complete→incomplete / possible→impossible / happy→unhappy); use `suffix-derivation` for a same-POS derivational suffix (e.g. distinct→distinctive / economic→economical / historic→historical). Both use `features: []` and `role: null`. `suffix-derivation` excludes negative prefixes, comparative/superlative inflections, and POS changes; classify those under their own route or facet. Preserve the authoritative answer; never invent a derived word.
- `verb-to-adjective`: hint is verb, blank needs a **non-participle** adjective derived by a true adjective suffix (`-able`/`-ous`/`-ful`/`-ive`) or the `a-` prefix (remark→remarkable / harm→harmful / sleep→asleep). 分词 `-ed`/`-ing` 不入此叶 — see 判定口令 below.
- `verb-to-noun`: hint is verb, blank needs a noun
- `verb-to-adverb`: hint is verb, blank needs an adverb

**判定口令（given 动词 + 答案是 `-ed`/`-ing` → 句法功能优先）:** 先判该空的句法 **role**（主语 subject / 表语 predicative / 宾语 object / 定语 attributive / 状语 adverbial / 同位语 appositive / 宾补 object-complement / 主补 subject-complement，见下成分清单）→ 归 `grammar-fill.given.verb.non-finite` + `role`。**只有**答案是非分词形容词后缀（`-able`/`-ous`/`-ful`/`-ive`）或 `a-` 前缀派生时，才用 `grammar-fill.given.conversion.verb-to-adjective`。即情感/状态分词 `excited`（was excited）/ `educated`（become educated）/ `closed`（stays closed）作表语、`aching`/`existing`/`recognized` 作定语、`astonished`（leaving us ~）作宾补，一律是 `non-finite` + `role`，**不是** `verb-to-adjective`。

**名词的数 / 名词的格 / 形容词比较等级（三个独立考点，非"词形转换"——词性不变，讲评语言是"考复数/考所有格/考比较级"）：**
- `given.noun.number`：hint 的规则单复数变化（含 -y→-ies / -f(e)→-ves 等规则变化）
- `given.noun.genitive`：hint 的所有格（`'s`）
- `given.adjective.comparison`：hint 的比较级/最高级（含不规则 better/worse/further/more/most 等）

### `given.verb` sub-facet: finite vs. non-finite

Check the clause structure and the word's actual syntactic job: a predicate slot
requires `finite`; a non-predicate verb form requires `non-finite`. Account for
coordination and subordination rather than relying on a counting shortcut.

- **`grammar-fill.given.verb.finite`** — 谓语动词. Explain the subject, tense, voice or agreement evidence that actually determines this answer. `tense`/`voice`/`agreementSensitive` are stamped server-side from your `answer`, deterministically — do NOT output them yourself.
- **`grammar-fill.given.verb.non-finite`** — 非谓语动词. Identify the syntactic `role`, what the verb modifies or completes, and why the context requires this form (pattern, active/passive relation, purpose or time relation as applicable). `form` (the legacy to-do/doing/done bucket) and the finer `similarityForm` (to-do/to-be-done/to-have-done/doing/being-done/having-done/done) are stamped server-side from your `answer` — do NOT output them yourself.

### `role` (non-finite only)

For **`grammar-fill.given.verb.non-finite`**, identify the ordinary syntactic role:

- `role` ∈ `subject`（主语）/ `predicative`（表语，系动词后）/ `object`（宾语）/ `attributive`（定语）/ `adverbial`（状语）/ `appositive`（同位语）/ `object-complement`（宾语补足语，如 tell sb to do / wait for sth to do）/ `subject-complement`（**主语补足语 = 宾补的被动**，如 be expected to do、be left doing — NOT a synonym for "表语"; a 系动词 + 表语 blank is `predicative`, never `subject-complement`）

For every other facet: `"role": null`.

#### Judging the role — test, then label

Most wrong labels in past data were 后置定语 / 伴随状语 / 方式状语 put on the
wrong blank. Decide with these tests, then write the same role in `reason`:

- **attributive（定语，含后置定语）**: the non-finite tells *which / what kind
  of* noun, and can be rewritten as a relative clause on that noun:
  `the chance to discover...` → `the chance that I could discover...`;
  `a sheet left to sun` → `a sheet that is left to sun`. Name the noun it
  modifies. A comma-separated phrase at the end of a clause that describes what
  the subject does is usually not attributive.
- **adverbial（状语）**: the non-finite's logical subject is the sentence
  subject (or the whole clause), and it can be rewritten as a second predicate
  or an adverbial clause: `He sat there, reading.` → `He sat there and read.`
  Name the predicate it attaches to. Use a finer name only when it is literally
  true: 伴随 = another action happening at the same time as the predicate;
  方式 = how the predicate is done (by doing / means); 目的 = in order to;
  结果 = what follows from the whole clause (`only to do`, `, making...`).
  If none of these fits exactly, write just 作状语.
- **object-complement（宾补）vs attributive**: after find / keep / leave /
  have / see / make / let + object, if removing the non-finite changes what the
  verb means (`I found myself feeling at home` ≠ `I found myself`), it is 宾补.
- **predicative（表语）vs subject-complement（主补）**: after a linking verb
  (be / seem / stay / remain / become / look / get / keep), the form is 表语:
  `The structure stays closed` → `predicative`. Use 主补 only for the passive of
  an object-complement verb (`was seen running`, `is expected to do`).
- If two readings are both defensible, choose by the rewrite test and do not
  discuss the other unless it changes the form.

`reason` must not name a different role from `role`: with `role:
"attributive"` do not write 作状语 / 伴随状语, with `role: "predicative"` do
not write 作主语补足语. A contrast after a negation (不是作状语，而是……) is
allowed. The validator rejects a mismatch.

Use `appositive`（同位语）when a gerund phrase explains a noun's
content, rather than modifying an action or describing a noun's property.
This route currently supports only ordinary active `doing`.

### `no-hint` sub-branch selection rule

| Position / signal | Facet |
| --- | --- |
| Introduces a new predicate (new 主谓) → subordinating or coordinating conjunction | `no-hint.conjunction.*` |
| Connects equal elements, no new predicate | `no-hint.conjunction.coordinating` |
| Before a noun, limits it | `no-hint.article` |
| After a verb/adjective or collocates → prepositional phrase (no new predicate) | `no-hint.preposition` |
| Pronoun position (subject/object), anaphora / formal-subject / it-cleft | `no-hint.pronoun` |

**Conjunction sub-type (5 leaves):**

- `coordinating` — connects parallel elements (no subordination)
- `relative-clause` — preceded by antecedent noun/pronoun; clause modifies it; use `who/whom/which/that/whose/when/where/why`
- `noun-clause` — clause fills a noun slot (subject/object/predicative); no antecedent; use `what/whether/if/that/how/when/where/why`
- `adverbial-clause` — both clauses are structurally complete; clause modifies the main clause; use time/reason/condition/concession/result connectors: `when/while/as/because/since/if/unless/although/though/so that/…`
- `cleft` — 强调句连接标记: only a no-hint blank supplying `that` in `It is/was … that …`; use route `cleft-that`, `features: []`, `role: null`. For example, `It was in the park ___ we met our friends.` takes `that`. The pronoun route `cleft-it` still means supplying `it`, and noun-clause routes require a clause in a noun slot; neither represents this connector. Do not extend this facet to `who` or other routes.

## Student-Facing Explanation Rule

Facet keys, role enums, and evidence types are internal
classification. Keep them exact in their own fields, but do not use them as the
opening or substance of `reason` or `evidence[].relation`.

The page already prints the complete source sentence before each explanation.
To prepare `reason`, restore the shortest useful skeleton around the gap.
Write the explanation starting with the judgment:

1. state what job the gap performs in that skeleton;
2. derive the required word or form;
3. when useful, verify it with a nearby parallel structure, paired blank,
   antecedent, time relation, or governing word.

**Job first.** The first clause of `reason` says what the gap does in its own
sentence: which part is missing (谓语、宾语、连接两个分句……) or what the gap
attaches to (修饰哪个名词、把哪个宾语接到哪个动词上). Skip openings like
「句子说……___」 and avoid reproducing the source sentence. Write the reasoning
in Chinese and put English cues or forms in parentheses where needed.
Only after stating the job may a collocation, sentence pattern or fixed phrase
appear, and only as the reason for the particular word or form. A `reason`
that opens with, or consists only
of, “X 是固定搭配” / “prepare sb for sth” / “keep one's eyes on” is not
acceptable, including for prepositions, articles and `to do` blanks. When the
governing word is separated from the gap (long subject, inserted phrase,
antecedent across a prepositional phrase), name that governing word.
A multi-word preposition (thanks to, because of, instead of, according to,
in front of, due to) is one preposition: write “作复合介词（thanks to）的宾语”,
never treat `to` on its own as the governing preposition.

Write one short sentence per step, usually two to four in all; a simple article or
fixed-collocation blank may combine them. Do not expand a simple article or preposition blank into a general
grammar lecture. Mention a common wrong form only when a specific cue in this
sentence or its context could lead a student to it.

Keep only the relation that determines the form: what the word modifies,
completes or agrees with, and the needed inflection or word class. Prefer
“作……的表语/修饰……” to an unnecessary claim about being before or after a word.
Distinguish printed word order from a restored sentence skeleton; label any
reordering as a reconstruction. Add a position statement only when word order
itself explains the answer, as in inversion. Stop after deriving the form and
any necessary local verification; do not append a general usage lesson.

Prefer concrete wording such as:

```text
空格作「发现」（find）的宾语，指的还是主语「我」（I），所以要用反身代词（myself）。
```

Do not stop at:

```text
find oneself doing 是固定搭配。
```

A preposition blank, job first:

```text
空格要把「这件事」（this one）接到动词「准备」（prepared）上，说明为哪件事做准备。
表示「让某人为某事做好准备」，用介词（for）。
```

Not:

```text
固定搭配 prepare sb for sth，故填 for。
```

An article blank:

```text
空格要限定单数可数名词「方式」（way）。这里首次提到的是一种新的穿衣方式，需要不定冠词。
「新的」（new）以辅音音素开头，所以用（a）。
```

## Required Top-Level Shape

```json
{
  "schemaVersion": "grammar-fill-analysis-v2",
  "paperId": "paper-...",
  "sourceAssetVersion": 1,
  "targetGroups": ["group-...-grammar-fill"],
  "meta": {
    "generatedBy": "external-ai",
    "promptVersion": "grammar-fill-analysis-v2",
    "reviewStatus": "reviewed"
  },
  "groups": {
    "group-...-grammar-fill": {
      "overview": "50–80字软目标的中文内容简介，供教学、列表、搜索及未来相似检索共用",
      "fullTranslationZh": "填入正答后的全文中文翻译，不写 [56] 这类空号",
      "selectedLongSentences": [
        {
          "paragraphId": "para-...",
          "sourceText": "保留 __63__ 等空标的原文精确片段",
          "displayText": "按权威答案补全空格后的同一句",
          "relatedQuestionIds": ["q-...-063", "q-...-064", "q-...-065"],
          "translationZh": "自然中文翻译",
          "analysisZh": "先找主干，再说明并列、修饰等关系",
          "underlineRanges": [{"start": 0, "end": 1, "quote": "按"}]
        }
      ]
    }
  },
  "blanks": {
    "q-...-056": {}
  }
}
```

Do NOT fill `meta.model`, `meta.reviewedBy`, or `meta.reviewedAt` — the server stamps real provenance after generation. Emit `meta` only as shown above (`generatedBy`, `promptVersion`, `reviewStatus`).

`targetGroups` MUST be exactly the one grammar-fill groupId from the input.

## Required Fields Per Blank

Every `blanks[questionId]` MUST include:

- `blankId` — exact blankId from the input
- `blankNo` — integer blank number (56–65)
- `blankType` — exactly `given` or `no-hint` (from input)
- `hint` — the given base word (string) for `given` blanks; `null` for `no-hint` blanks (from input)
- `facetKey` — exactly one of the **24 leaf** keys listed below
- `answer` — the produced form/word; MUST equal the answer key
- `role` — required string iff `facetKey === "grammar-fill.given.verb.non-finite"` else `null`
- `similarityProfile` — machine-facing matching support, exactly
  `{ "route": "controlled-value", "features": ["controlled-value"] }`; choose
  the route that states **why this answer form is required**, and use only the
  applicable controlled features below (`[]` when none apply)
- `reason` — 中文 2–4 个短句，一般 60–80 字，按学生做题的步骤一步一句：先说空格职责，
  再说原句哪几个词决定要这种形式，然后说答案怎样变来或为什么是这个词（词形变化写出怎么变），
  最后落到答案本身。一句只讲一步，不把几步压成「二者是被动关系，所以用……」这样的半句话；
  有相邻并列、成对空格或回指关系时，用它作必要验证。冠词、固定搭配这类简单空可以短些。
- `evidence` — array with ≥1 item

Do NOT output `tense`/`voice`/`agreementSensitive` (finite verb), or `form`/
`similarityForm` (non-finite verb), yourself — the server stamps these
deterministically from `answer` after your response. `similarityProfile` is
different: it records the contextual judgment route and MUST be generated here.

## The 24 Valid `facetKey` Leaves

Use ONLY these exact string values. Do NOT use parent nodes (`grammar-fill`, `grammar-fill.given`, `grammar-fill.given.verb`, `grammar-fill.given.conversion`, `grammar-fill.no-hint`, `grammar-fill.no-hint.conjunction`) — they are NOT valid facetKeys. (The old `grammar-fill.given.noun` / `grammar-fill.given.adjective` / `grammar-fill.given.derivation.*` leaves from v1 are retired — do NOT use them.)

```
grammar-fill.given.verb.finite
grammar-fill.given.verb.non-finite
grammar-fill.given.conversion.noun-to-noun
grammar-fill.given.conversion.noun-to-adjective
grammar-fill.given.conversion.noun-to-verb
grammar-fill.given.conversion.adjective-to-adverb
grammar-fill.given.conversion.adjective-to-noun
grammar-fill.given.conversion.adjective-to-adjective
grammar-fill.given.conversion.verb-to-adjective
grammar-fill.given.conversion.verb-to-noun
grammar-fill.given.conversion.verb-to-adverb
grammar-fill.given.noun.number
grammar-fill.given.noun.genitive
grammar-fill.given.adjective.comparison
grammar-fill.given.pronoun
grammar-fill.given.numeral
grammar-fill.no-hint.preposition
grammar-fill.no-hint.article
grammar-fill.no-hint.pronoun
grammar-fill.no-hint.conjunction.coordinating
grammar-fill.no-hint.conjunction.relative-clause
grammar-fill.no-hint.conjunction.noun-clause
grammar-fill.no-hint.conjunction.adverbial-clause
grammar-fill.no-hint.conjunction.cleft
```

`blank_type` match rule: any `grammar-fill.given.*` leaf MUST go with `blankType: "given"`. Any `grammar-fill.no-hint.*` leaf MUST go with `blankType: "no-hint"`.

## Controlled `similarityProfile`

This object is stored for later similar-question matching. It is not
student-facing prose and must not be mentioned in `reason`.
Use one `route` allowed by the blank's `facetKey`; `features` is a unique array
using only the values allowed for that facet. Do not invent labels.

### Verb facets

For `grammar-fill.given.verb.finite`, use one route:

```text
present-stable-description | present-frequency-marker |
present-progressive-current-action |
past-explicit-time | past-context-cue | past-narrative-chain |
present-perfect-explicit-marker | present-perfect-current-effect |
past-progressive-background | past-perfect-prior-past | modal-passive |
future-explicit-marker
```

Use `features: []`. The route must agree with the tense/voice expressed by the
authoritative answer. The server, not you, derives the answer's tense, voice,
and agreement sensitivity.
Use `present-progressive-current-action` for an action ongoing now or during the
current period, signalled by context or phrases such as `at present`.
Use `modal-passive` only when a modal verb (in the answer or right before the
blank) is followed by a passive; an ordinary passive takes the route of its
tense. Use `future-explicit-marker` when the answer is `will do` / `will be
done`, signalled by phrases such as `in the future` or `next year`.

For `grammar-fill.given.verb.non-finite`, the route MUST start with the exact
`role` value plus `-`:

```text
adverbial-purpose | adverbial-adjective-complement |
adverbial-unexpected-result | adverbial-active | adverbial-passive |
adverbial-prior-active |
attributive-future | attributive-abstract-content |
attributive-special-limiter | attributive-participle |
appositive-gerund |
object-verb-to-infinitive | object-verb-gerund |
object-form-changes-meaning | object-wh-infinitive |
object-preposition | object-but-structure |
subject-direct-gerund | subject-direct-passive-gerund |
subject-infinitive | subject-passive-infinitive |
subject-fixed-gerund-frame |
predicative-nominal-gerund | predicative-nominal-passive-gerund |
predicative-nominal-infinitive | predicative-nominal-passive-infinitive |
predicative-participle-property | predicative-participle-state |
object-complement-general | object-complement-sensory |
object-complement-special | object-complement-with |
object-complement-participle-state |
subject-complement-linking | subject-complement-general-passive |
subject-complement-reporting-passive |
subject-complement-sensory-passive |
subject-complement-special-passive
```

`subject-complement-linking` covers structures such as `seem to have done`;
it is not an adverbial. `subject-complement-reporting-passive` covers
`be said/reported/believed... to do/to have done`.

`appositive-gerund` uses `role: "appositive"` and `features: []`.
For example, in the original synthetic sentence `The club shared one principle —
helping new members settle in.`, `helping ...` explains the content of
`principle`. A dash or an abstract noun alone does not establish apposition.
Keep `attributive-abstract-content` limited to infinitives after abstract nouns;
do not use it for this gerund or classify the gerund as a derived noun.
This new route accepts only server-derived ordinary active `doing`, not
`to-do`, `being-done`, `having-done`, `having-been-done` or other forms.
Each answer alternative must be a single `-ing` word, optionally prefixed by
`not` (e.g. `helping`, `not helping`, `helping / assisting`). Every slash-separated
alternative must qualify; empty alternatives are rejected. This form check
does not prove part of speech or syntax; classify by context.
This limited route does not mean that apposition in general only takes gerunds.

Allowed non-finite features are:

```text
preposed | postposed | active-relation | passive-relation |
completed-state | ongoing-passive
```

Use them only with `attributive-participle`: select exactly one position
(`preposed`/`postposed`) and one relation (`active-relation`,
`passive-relation`, `completed-state`, or `ongoing-passive`). For every other
non-finite route use `features: []`; the finer answer form is server-derived.

### Given-word non-verb facets

Use the exact route shown. Features are `[]` unless a row explicitly lists
allowed features.

| `facetKey` suffix | Allowed `route` | Allowed `features` |
| --- | --- | --- |
| `conversion.noun-to-noun` | `derived-noun` | — |
| `conversion.noun-to-adjective` | `derived-adjective` | — |
| `conversion.noun-to-verb` | `finite-result` / `non-finite-result` | exactly one inherited finite or non-finite route; see below |
| `conversion.adjective-to-adverb` | `modify-adjective` / `modify-predicate` / `modify-non-finite` / `modify-sentence` / `modify-adverb-number-quantity` | — |
| `conversion.adjective-to-noun` | `derived-noun` | — |
| `conversion.adjective-to-adjective` | `negative-prefix` / `suffix-derivation` | — |
| `conversion.verb-to-adjective` | `true-derived-adjective` | — |
| `conversion.verb-to-noun` | `derived-noun` | — |
| `conversion.verb-to-adverb` | `derived-adverb` | — |
| `noun.number` | `quantity-determiner` / `sentence-number-agreement` / `parallel-structure` / `contextual-multiple-generic` / `countable-sense-shift` | — |
| `noun.genitive` | `genitive` | — |
| `adjective.comparison` | `comparative` / `superlative` | `than-marker`, `degree-modifier`, `parallel-comparative`, `semantic-comparison`, `fixed-comparative-frame`, `explicit-range-unique`, `semantic-superlative` |
| `pronoun` | `object-pronoun` / `possessive-determiner` / `possessive-pronoun` / `reflexive-pronoun` / `one-to-ones` | — |
| `numeral` | `cardinal-to-ordinal` | — |

For `adjective.comparison`, select every genuinely present signal feature and
at least one. Do not count `the` alone as proof of a superlative.

For `conversion.noun-to-verb`, conversion is only the first layer. If the
derived verb is the predicate, use `finite-result` and put exactly one of the
finite judgment routes from the Verb facets section in `features`. If it is
non-finite, use `non-finite-result` and put exactly one of the non-finite routes
from that section in `features`. The server then derives tense/voice/agreement
or the finer answer form from `answer`; do not output those derived fields.
The inherited `appositive-gerund` feature likewise requires ordinary active
`doing`; keep `role: null` and use exactly `["appositive-gerund"]` with
`non-finite-result`.

### No-hint facets

| `facetKey` suffix | Allowed `route` | Allowed `features` |
| --- | --- | --- |
| `preposition` | `fixed-collocation` / `contextual-relation` | — |
| `article` | `the-anaphoric` / `the-shared-context` / `the-postmodified-specific` / `the-structural` / `indefinite-first-mention` / `indefinite-identity-category` / `indefinite-structural` | `superlative`, `ordinal`, `one-the-other`, `the-same`, `proper-name-class`, `quantity-proportion`, `adjective-class`, `fixed-the-phrase`, `fixed-indefinite-phrase`, `concretized-abstract`, `a-consonant-sound`, `an-vowel-sound`, `spelling-sound-exception` |
| `pronoun` | `referential-it` / `formal-subject-it` / `formal-object-it` / `cleft-it` / `substitution-that-those` / `impersonal-it` | — |
| `conjunction.coordinating` | `addition-sequence` / `contrast` / `choice` / `restatement` / `cause-effect` / `not-but` / `not-just-but-also` / `not-only-but-also` / `both-and` / `either-or` / `neither-nor` / `whether-or` | — |
| `conjunction.relative-clause` | `missing-subject` / `missing-object-predicative` / `missing-possessive` / `missing-adverbial` / `preposition-relative` / `as-special` | `human`, `thing`, `whole-event`, `restrictive`, `non-restrictive` |
| `conjunction.noun-clause` | `that-clause` / `whether-if` / `what` / `who` / `when-where-why-how` / `wh-infinitive` | `subject-clause`, `object-clause`, `predicative-clause`, `appositive-clause` |
| `conjunction.adverbial-clause` | `time` / `reason` / `condition` / `concession` / `purpose` / `result` / `manner` / `comparison` / `place` | `simultaneous`, `before-after`, `since-start`, `until-end`, `as-soon-as`, `negative-condition` |
| `conjunction.cleft` | `cleft-that` | — |

For articles, features record the decisive substructure or `a/an` sound rule;
use `[]` when the route itself is already complete. For a relative clause,
record the applicable antecedent type and restrictive status. For a noun
clause, record exactly one clause-role feature. Adverbial-clause features are
optional refinements and must be `[]` when none applies.

## Group Analysis

`groups[groupId]` MUST include:

- `overview` — required; the one canonical introduction shared by teaching,
  list/search and future similarity consumers. Aim for 50–80 Chinese characters
  without padding; cover the subject and core event or information.
- `fullTranslationZh` — required for new NCK1 generation; translate the complete
  answer-filled passage into natural Chinese in source order. Preserve paragraph
  breaks and add no hand-written blank markers. For function-word blanks whose
  Chinese meaning is absorbed, annotate the governing phrase or clause rather
  than inventing a one-character translation. Add no grammar explanation or
  vocabulary notes.
- `selectedLongSentences` — required; 2 sentences (1 only when no second one deserves it) with genuine sentence-level
  teaching value, each with a stable `sentenceId`, preferably one that connects several gaps or carries the
  passage's central meaning. Do not select a sentence merely because it is long.
  `paragraphId` and `sourceText` must locate the stored source exactly and retain
  every `__63__`-style marker. `displayText` must be the deterministic form
  completed with authoritative answers. `relatedQuestionIds` must belong to this
  group. `analysisZh` finds the main trunk first, then explains how coordination,
  clauses, and modifiers attach; do not repeat the per-gap grammar analysis.
  `analysisZh` runs 85–125 characters (an English word counts as one) in three or four plain sentences: the
  main trunk in Chinese with its English words, then what each remaining part
  attaches to and what it says; spell out what an omitted or reordered part stands for.
  After see / hear / find / keep / leave / have + somebody or something, test a following doing or
  done before naming it. If the verb means something else without it (found the door locked), it is
  the object complement (宾补): say what the object is doing or what state it is in, never
  「修饰」 that noun. If the verb keeps its meaning and the phrase turns into a relative clause (has a
  guide showing how = a guide that shows how), it is an attribute (定语). When you say what he / it / this / they stands for, the
  referent normally comes earlier in the passage; do not name one that first appears later.
  A `sentenceId` is short and local to the group (`sentence-grammar-1`), never with the
  paper id in front, and is written the same way everywhere it is used.
  `underlineRanges` locates decisive structure using Unicode code-point offsets
  in `displayText`, start inclusive/end exclusive, with the exact `quote`. Do not
  trim or normalize before counting. Usually 1–3 short ranges suffice; repeated
  phrases and overlaps are valid when explicitly located. The example offsets
  only illustrate the encoding; calculate them for your actual text. Do not also
  emit historical `underlineTexts`.
- `teachingContent` — required closed `objective-teaching-content-v1` annex with
  `sourceTextId`, exact `sourceAssetVersion`, translation paragraphs as exact
  code-point slices of the single `fullTranslationZh` value linked to source
  paragraph IDs, authoritative `completedSourceTexts`, and annotations. Every
  blank needs original-text `answer-evidence`, one completed-text
  `answer-insertion` bound to its exact `blankId`, and every long sentence needs
  `sentence-structure`. Range shape is `{textId,paragraphId,start,end,quote}`.
  Repeated occurrences, many-to-many links and overlaps require explicit offsets;
  never first-match, trim, normalize, or mutate original exam blanks.
  Locate the actual replacement for each blank, not another copy of its answer.
  Text identities must be distinct. A non-key difficult sentence has empty
  `relatedQuestionIds` and sentence-structure `questionIds`; do not invent links.

### `teachingContent` structure

All offsets are Unicode code points, `start` inclusive, `end` exclusive, and
every `quote` equals the exact slice. Count in the exact text named by
`textId` + `paragraphId`; never trim, normalize or first-match. Every range
object has exactly the keys `textId`, `paragraphId`, `start`, `end`, `quote`.
Only `translation.paragraphs[].start/end` count inside the whole
`fullTranslationZh`; every `translationRanges` item counts from 0 inside its own
translation paragraph (that paragraph's `quote`).

```json
"teachingContent": {
  "schemaVersion": "objective-teaching-content-v1",
  "sourceTextId": "src-<group>",
  "sourceAssetVersion": 1,
  "translation": {
    "textId": "tr-<group>",
    "legacyField": "fullTranslationZh",
    "paragraphs": [
      { "paragraphId": "tr-<source paragraph id>",
        "sourceParagraphIds": ["<source paragraph id>"],
        "start": 0, "end": 84, "quote": "<exact slice of fullTranslationZh>" }
    ]
  },
  "completedSourceTexts": [
    { "textId": "done-<source paragraph id>", "paragraphId": "<source paragraph id>",
      "text": "<that paragraph with every blank completed>" }
  ],
  "annotations": [
    { "annotationId": "ev-56", "kind": "answer-evidence", "questionIds": ["q-...-056"],
      "sourceRanges": [ { "textId": "src-<group>", "paragraphId": "...", "start": 0, "end": 0, "quote": "..." } ],
      "translationRanges": [ { "textId": "tr-<group>", "paragraphId": "tr-...", "start": 0, "end": 0, "quote": "..." } ] },
    { "annotationId": "ins-56", "kind": "answer-insertion", "questionIds": ["q-...-056"],
      "blankId": "<exact blankId>",
      "sourceRanges": [ { "textId": "done-...", "paragraphId": "...", "start": 0, "end": 0, "quote": "where" } ],
      "translationRanges": [ { "textId": "tr-<group>", "paragraphId": "tr-...", "start": 0, "end": 0, "quote": "在那里" } ] },
    { "annotationId": "ss-1", "kind": "sentence-structure", "questionIds": ["<= relatedQuestionIds>"],
      "selectedSentenceId": "<sentenceId>",
      "sourceRanges": [ { "textId": "done-...", "paragraphId": "...", "start": 0, "end": 0, "quote": "..." } ],
      "translationRanges": [ { "textId": "tr-<group>", "paragraphId": "tr-...", "start": 0, "end": 0, "quote": "..." } ] }
  ]
}
```

- The four text identities (`sourceTextId`, `translation.textId`, each
  `completedSourceTexts[].textId`) are all different.
- `translation.paragraphs` cover `fullTranslationZh` completely and in order:
  the first starts at 0, consecutive paragraphs are separated only by line
  breaks, and the last ends at the end of the string. Write one translation
  paragraph per source paragraph, separated by `\n`.
- `fullTranslationZh` contains no blank numbers: no `[56]`, `（56）` or `56`
  markers. The Chinese words that carry an answer are located by offsets.
- `completedSourceTexts[].text` is the source paragraph with each `__N__`
  replaced by the authoritative answer and the following ` (hint)` removed.
  Keep every other character, including double spaces; insert one space only
  where the answer would otherwise touch a letter or digit. Include every
  paragraph that contains a blank.
- `answer-evidence`: `sourceRanges` point into the original text
  (`sourceTextId`, with the `__N__` markers still in it) at the trigger words,
  not at the marker; `translationRanges` point at the Chinese for those words.
- `answer-insertion`: exactly one per blank, one question, the exact `blankId`;
  its single source range covers exactly the inserted answer in the completed
  text; its translation range covers the Chinese words that carry the answer.
  For a function word whose meaning is absorbed, cover the governing phrase
  (e.g. 为……做准备 for `for`).
- `sentence-structure`: one per selected long sentence, `selectedSentenceId`
  equal to its `sentenceId`, `questionIds` equal to its `relatedQuestionIds`,
  source ranges inside that sentence (original or completed text), translation
  ranges at its Chinese.

(Grammar fill reasoning is local/syntactic, so no `affectiveArc` is needed — unlike cloze.)

## Evidence Rules

`evidence` records concrete, highlightable **syntactic trigger** signals — the words in the passage that prove the answer's form or word.

Closed `type` vocabulary — use ONLY these values:

| `type` | What it highlights |
| --- | --- |
| `subject` | 主语（定数/语态/非谓语逻辑主语）|
| `time-marker` | 时间标志词（定时态）|
| `antecedent` | 先行词 / 被指代·被替代的名词（定从、代词、冠词回指）|
| `modified-word` | 被修饰的名词/形容词/动词（非谓语作定语、形容词变副词）|
| `governing-word` | 支配词（宾补谓语动词、接动名词的动词、介词搭配核心）|
| `collocation` | 固定搭配 / 锁行触发（非谓语快路、介词搭配、冠词固定搭配）|
| `comparison` | 比较·对比标志（than / different from → that·those；比较级）|
| `parallel` | 并列结构（并列连词、并列谓语时态呼应）|
| `connector` | 逻辑连接（状语从句的逻辑关系词）|
| `clause-frame` | 从句框架/缺成分位置/强调句框架（三大从句、it-cleft）|
| `of-phrase` | of 短语（冠词"拥有 vs 种类"）|
| `determiner` | 限定词（冠词、名词数）|

Each evidence item:

```json
{
  "type": "subject",
  "signalText": "exact passage substring",
  "signalSide": "passage",
  "relation": "主语是第三人称单数，谓语形式要与它一致。"
}
```

Rules:

- Usually two evidence items per blank: the word that settles the grammatical job and the
  word that settles the exact form (e.g. the modified noun and the finite verb already in
  the sentence). One item only when one place really settles everything; never pad.
- `relation` 一句话，12–20 字，只说这处原文起什么作用，不把 `reason` 再讲一遍。
- `signalText` MUST be an **exact substring** of the grammar-fill passage text.
- `signalText` MUST NOT include a blank marker (`  56  ` token or `(wear)` hint-token) — quote the surrounding trigger words, not the gap or hint parentheses.
- `signalSide` is always `passage` for grammar fill (no options exist).
- `relation` 直接写中文句子，说明线索和答案的关系，省去「中文：」等前缀。
- Prefer short `signalText` (1–8 words).

## Answer Authority

`answer` MUST equal the blank's answer key. The answer key for `given` blanks is the inflected/derived form of the hint word. For `no-hint` blanks it is the functional word to fill.

Do NOT guess or invent. Write the exact form you determined from your syntactic analysis.

## Strictly Forbidden

- Do NOT output chat JSON or markdown.
- Do NOT invent blank IDs, question IDs, or group IDs.
- Do NOT use parent facet keys (`grammar-fill`, `grammar-fill.given`, `grammar-fill.given.verb`, `grammar-fill.given.conversion`, `grammar-fill.no-hint`, `grammar-fill.no-hint.conjunction`), nor the retired v1 leaves (`grammar-fill.given.noun`, `grammar-fill.given.adjective`, `grammar-fill.given.derivation.*`).
- Do NOT output `tense`, `voice`, `agreementSensitive`, `form`, or `similarityForm` — the server stamps these.
- Do NOT include a non-null `role` for any facet other than `grammar-fill.given.verb.non-finite`.
- Do NOT output the retired personal `path` or `framework` fields. `similarityProfile.route` is a separate, retained classification field.
- Do NOT include a blank marker (`  56  ` or `(wear)` token) in any `signalText`.
- Do NOT add `distractorGlosses` (grammar fill has no A–D options).
- Do NOT add `affectiveArc` to the group analysis (grammar fill, unlike cloze, is syntactic).
- Do NOT overwrite or contradict the authoritative answer key.
- Do NOT omit `evidence`.
- Do NOT report `meta.model`, `meta.reviewedBy`, or `meta.reviewedAt` — the server stamps these.

## 旧卷写好的例子

下面摘自别的卷子，只看讲解怎么写、写多细，不抄里面的内容；字段以上面的合同为准。

```json
{"answer": "debating", "reason": "空格作状语，补充说明年轻人怎样投入地去了解传统。句子已有谓语 are engaged，逗号后又没有连词，不能再放一个谓语动词，要用非谓语。讨论的人就是主语 They，动作是主动的，所以用 debating。", "evidence": [{"type": "subject", "signalText": "They", "signalSide": "passage", "relation": "They 是主动讨论的人，所以用现在分词。"}, {"type": "governing-word", "signalText": "are also deeply engaged", "signalSide": "passage", "relation": "句子已有谓语，空格处只能用非谓语。"}]}
{"answer": "has stood", "reason": "空格是主句的谓语，主语是「星巴克」（Starbucks）。「多年来」（For years）说明这个状态从过去一直延续到现在，用现在完成时；星巴克是一个品牌，按单数处理，所以填 has stood。逗号后的 having 只是补充说明，不是谓语。", "evidence": [{"type": "time-marker", "signalText": "For years", "signalSide": "passage", "relation": "多年来，表示从过去持续到现在，用现在完成时。"}, {"type": "subject", "signalText": "Starbucks", "signalSide": "passage", "relation": "主语是单个品牌，助动词用 has。"}]}
{"answer": "What", "reason": "空格引导主语从句，并在从句里作 matters 的主语，整个从句再作后面 is 的主语。它前面没有被修饰的名词，意思是“……的事情”，所以用 what；位于句首，首字母大写，填 What。", "evidence": [{"type": "clause-frame", "signalText": "matters most is", "signalSide": "passage", "relation": "matters 缺主语，is 前面的整个从句又作全句的主语。"}]}
{"sourceText": "While diamonds symbolize status and jade whispers of ancient heritage, it is the crystals from a small county in China __56__ are now shining for fans worldwide.", "analysisZh": "逗号后是主句，用 it is ... that 强调主语。还原成普通语序就是 the crystals ... are now shining：水晶如今正在闪耀，from a small county in China 说明水晶来自哪里。逗号前是 While 引导的从句，里面有两个并列的小句：钻石象征地位，玉石诉说传承。While 在这里表示对比，用大家熟悉的钻石和玉石衬托水晶。"}
```
