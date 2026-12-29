// 归属表: which page of a loose-leaf paper owns each field of a review bundle (BUB-756).
//
// This file is data only. It imports nothing, so BUB-743 step 3 can carry it into main alone and the
// repair tools can read the same table. `scripts/loose-leaf/pages.mjs` holds the code that obeys it.
//
// Pages (owner names used below):
//   group      题组页    one per 题组: text, questions, answers, lecture, essays, figures, its corrections
//   listening  听力页    recording transcript, questions, cuts, listening lecture, cut evidence
//   cover      卷面页    paper name, instructions, headings, 题组 order, writing role declarations
//   source     原卷页    scans, recording, OCR evidence and confirmation; bytes are only referenced
//   layout     排版页    pagination plan and PDFs; may lag behind the text
//   catalog    目录      who reviewed and when, tool and file format versions
//
// Field notation, one string per file: `key`, `key{children}`, `key[]`, `key[]{children}`.
// `*` is any key. A field takes its parent's owner unless it names one. After the key:
//   :owner    the page that owns this field and everything below it
//   :%        an object whose children have different owners
//   :by-x     a list whose elements go to different pages, by SPLIT_RULES['by-x']
//   =recipe   computed when the paper is bound (RECIPES); never stored
//   !recipe   stored on the layout page as it was at typesetting, and compared when the paper is bound. A PDF must
//             always be the stored one; the text it was typeset from may differ only if the catalog says so
//   ~recipe   what a review says of its evidence file: stored and compared with the file, unless the file itself
//             holds digests that are computed again; then this one is computed too
//   #         stored digest of content that the page itself holds or references (scan, picture, audio), or of
//             the source page as it was when somebody reviewed it. A changed scan or confirmation must not turn
//             an older review into a review of the new one
//   ^         stored digest that records what a past run read; it never follows the paper
// Any other field that holds a digest is refused, so a new digest has to be classified here first.
// A field that is not listed is refused.

export const OWNERSHIP_TABLE_VERSION = 'loose-leaf-ownership-v1'

export const PAGE_KINDS = Object.freeze({
  group: '题组页', listening: '听力页', cover: '卷面页', source: '原卷页', layout: '排版页', catalog: '目录',
})

// How a shared list is dealt out, and how the binder orders it again. No positions are stored.
export const SPLIT_RULES = Object.freeze({
  'by-group': { owner: 'the page of element.groupId', order: '题组 order of the cover page' },
  'by-question': { owner: 'the group that has element.questionId, else the listening page', order: 'question order' },
  'by-media': { owner: 'the group whose blocks show element.mediaId', order: '题组 order, then the page' },
  'by-visual-target': { owner: 'the group that has element.targetId', order: '题组 order, then the page' },
  'by-spelling-pointer': { owner: 'the page that owns the text at element.jsonPointer', order: 'groups, answers, listening; then the page' },
  'by-ocr-pointer': { owner: 'the page that owns the text at element.materializationTarget.jsonPointer', order: 'OCR item order of the confirmation, then pointer order in the materialization' },
  'by-join': { owner: 'the page of element.groupId', order: 'joinId, compared by UTF-16 code unit, never by locale; where a file has another order, the one the cover page lists' },
  'by-essay-paragraph': { owner: 'the group whose captured essays have element.paragraphId', order: 'paragraph order of the captured essays' },
})

// Every dealt-out list is counted in the catalog, because no other rule notices a record that is simply gone.
// These lists stay whole on one page and need the same.
export const COUNTED_LISTS = Object.freeze({
  'listening-recording-check-v1.json': ['/segments'],
  'source-references-v1.json': ['/writingRoleDeclarations'],
})

// Digests and copies that follow the whole paper or the rules.
export const RECIPES = Object.freeze({
  paperId: 'the paperId of the catalog',
  paperName: 'provenance.paperName on the cover page',
  examDate: 'year and month of provenance on the cover page',
  provenance: 'provenance on the cover page',
  documents: 'documents on the source page, without path',
  sourceDigest: 'candidate.source.sha256',
  candidateDigest: 'the Candidate compiled under the authority named in the catalog',
  materializationDigest: 'digest of the materialization as loaded, corrections applied',
  materializationSha256: 'sha256 of the materialization file',
  transcriptDigest: 'digest of the transcript as loaded, corrections applied',
  rawTranscriptDigest: 'digest of the transcript in the materialization file',
  fileSha256: 'sha256 of the file named by the sibling `path`',
  fileByteLength: 'byte length of the file named by the sibling `path`',
  printInputDigest: 'digest of the files the PDFs are typeset from',
  analysisDigest: 'digest of the lecture projection',
  visibleStructureDigest: 'digest of the visible paper structure',
  paragraphSummariesDigest: 'sha256 of the paragraph summaries file',
  publicSearchMetadataDigest: 'sha256 of the search metadata file',
  ocrCorrectionReportVersion: 'schemaVersion of the OCR correction report',
  ocrCorrectionReportDigest: 'digest of the OCR correction report',
  importProfile: 'importProfile of config.json',
  files: 'path, role, type, digest and size of every bundle file, in manifest order',
  bundleDigest: 'digest of the manifest',
})

const AREA = 'region{x y width height}'
const PLACE = `kind documentId page ${AREA}`
const SOURCE = `source{${PLACE}}`
const LOCATOR = `{documentSha256# locator{${PLACE}}}`
const ESSAY_PARAGRAPH = `{paragraphId role source${LOCATOR} text continuationSources[]${LOCATOR}}`

const LECTURE_HEAD = 'schemaVersion:catalog paperId=paperId sourceAssetVersion:catalog targetGroups[] meta:catalog{generatedBy promptVersion reviewStatus}'
const RANGES = '[]{textId paragraphId quote start end}'
const LECTURE_GROUP = `overview fullTranslationZh
  selectedLongSentences[]{sentenceId paragraphId sourceText displayText translationZh analysisZh underlineRanges[]{quote start end} relatedQuestionIds[]}
  teachingContent{schemaVersion sourceTextId sourceAssetVersion
    translation{textId legacyField paragraphs[]{paragraphId sourceParagraphIds[] start end quote}}
    completedSourceTexts[]{textId paragraphId text}
    annotations[]{annotationId kind questionIds[] sourceRanges${RANGES} translationRanges${RANGES} blankId selectedSentenceId}}`
const READING_LECTURE = `{${LECTURE_HEAD}
  groups{*{${LECTURE_GROUP} discourseStructure{summary paragraphs[]{paragraphId summary function}}}}
  questions{*{skill{primary secondary} questionFocus stemTranslationZh
    optionAnalysis[]{label optionTranslationZh status
      trap{primaryType claim explanation sourceQuote sourceEntity optionText optionEntity sourceText matchType relationNote subtype sourceHighlight optionHighlight}
      evidence[]{role paragraphId quote anchor} trapEvidence[]{paragraphId quote anchor}}
    locationParaphrases[]{sourceText sourceRole targetText targetParagraphId relationType note answerText bridgeZh targetCue sourceZh targetCueZh}
    similarityProfile{family subtype detailScope technique} locateBy locateFindZh}}}`

const EVIDENCE = 'evidence[]{source excerpt}'
const CLAIM = `{statement ${EVIDENCE}}`
const NAMED_CLAIMS = `[]{id statement ${EVIDENCE}}`
const ESSAY_NOTES = 'notes[]{paragraph role items[]{quote explain}} expressions[]{expression function}'

const EDITION = `{allowSplitOptionBank breakSlotIds[] coverGapsPt includeListening
  layout{answerBoxHeightsMm{application continuation} figureLayout fontSizePt profile} omitCover targetPages}`

// JSON files that are taken apart. `home` names the one group page that owns every field marked `group`.
export const JSON_FILES = Object.freeze({
  // region and sourceType are on none of the 20 papers; the exporter reads them where a paper has them.
  'config.json': { fields: `{paperId=paperId format:catalog importProfile:catalog pdfProductsRequired:catalog spellingReview:catalog
    provenance:cover{paperName source year month region sourceType} universalSourceManifestPath:catalog canonicalRequestPath:catalog
    withTeachingAnalyses:catalog formatProfileBinding:catalog{profileId version sha256#} listening:cover headerTitle:cover}` },

  'universal-source-manifest.json': { fields: `{schemaVersion:catalog paperId=paperId profileId:catalog provenance=provenance
    documents:source[]{documentId role mediaType sha256# byteLength pageCount path}
    materializationPath:catalog mediaDirectory:catalog canonicalRequestPath:catalog
    attachments:source[]{attachmentId role path mediaType sha256=fileSha256 byteLength=fileByteLength}
    formatProfileBinding:catalog{profileId version sha256#}}` },

  'materialization/nck1-source-materialization-v1.json': { fields: `{schemaVersion:catalog paperId=paperId profileId:catalog documents=documents
    groups:by-group[]{slotId groupId family
      blocks[]{kind blockId role content[]{kind text blankId} ${SOURCE} columnCount
        rows[]{rowId cells[]{cellId columnStart columnSpan rowSpan role content[]{kind text}}} mediaId caption}
      questions[]{questionId sourceNumber canonicalNumber stem options[]{label text} blankId prompt ${SOURCE}}
      optionBank[]{label text}
      writingTask{taskType prompt material[] starters[] givenSkeleton[]{text role} wordCountTarget officialModelAnswer ${SOURCE} givenBlockRefs[]}}
    answers:by-question[]{questionId canonicalNumber value authority{${PLACE}}}
    media:by-media[]{mediaId usage kind mimeType sha256# pixelWidth pixelHeight extraction{${PLACE} density}
      presentation{alignment widthRatio spacingBefore spacingAfter} publication{selection sourceSha256#}
      displayVariant{path sha256# byteLength generator textCheck}
      figureBlock{schemaVersion canvas{width height} fontSize stack
        parts[]{id kind rect{x y w h} viewBox{width height} layers[]{d fill} label areas[]{id label outline[][]} crop{x y w h}
          paragraphs[]{runs[]{text marks[]}} lineHeight align size color}}}
    sourceCoverage:%{documentId:source reviewedPages:source[] visuals:by-visual-target[]{visualId page disposition targetId ${AREA}}}
    listening:listening{state questions[]{canonicalNumber stem options[]{label text} ${SOURCE}}
      answers[]{canonicalNumber value authority{${PLACE}}}
      transcript[]{segmentId questionNumbers[] text source{${PLACE} part selector}}
      timing[]{kind passes ${SOURCE}} evidence{kind documentId}}
    issues:cover[]
    sourcePresentation:%{instructions:cover[]{slotId text ${SOURCE}}
      listeningExample:listening{state stem options[]{label text} answer ${SOURCE}}
      headings:cover[]{slotId instructionId text ${SOURCE}}
      opening:cover{title notices[] transferNotice ${SOURCE}}}
    paragraphJoins:by-join[]{schemaVersion joinId groupId sourceSetDigest# evidenceDigest# confirmationSha256#
      separator sourceReview{reviewedBy sameNaturalParagraph continuationLineUnindented reason}
      fragments[]{blockId itemId observationIds[] ${SOURCE}} joiner}
    listeningSourceDecision:listening{schemaVersion documentId sourceSetDigest# evidenceDigest# confirmationSha256#
      heading{itemId text} start{itemId text} end markers[]{number itemId page text}
      roles[]{role nextTextNumber questionNumbers[] fragments[]{itemId start end text}}
      sourceReview{reviewedBy originalPagesReviewed allSpeechRetained reason}}}` },

  'agent-ocr-correction-report-v2.json': { fields: `{candidateDigest=candidateDigest
    entries:by-ocr-pointer[]{after before category materializationTarget{jsonPointer} ocrItemId reason sourceLocator{documentId page}
      standardizationProjection{changes[]{after before end start} historicalConfirmedText ocrConfirmationId ocrEvidenceDigest# ocrItemId ocrRevisionId
        offsetUnit originalSourceSetDigest# paperId=paperId ruleVersion sourceLocator{documentId page} targetPointer}}
    ocrConfirmationId:catalog ocrEvidenceDigest:source# ocrRevisionId:catalog originalSourceSetDigest:source#
    paperId=paperId schemaVersion:catalog sourceDigest=sourceDigest}` },

  'spelling-review-v1.json': { fields: `{schemaVersion:catalog materializationSha256=materializationSha256 reviewedBy:catalog reviewedAt:catalog
    targets:by-spelling-pointer[]{jsonPointer before sourceLocator{${PLACE} part selector} decision note
      corrections[]{start before after category certainty reason ownerRef}}
    listeningEdits:listening[]{segmentId start before after audioSha256# occurrence{startSeconds endSeconds} startSeconds endSeconds
      evidence{apple parakeet-v2 whisper-turbo path sha256~fileSha256} reason scope turnIndex}}` },

  'answer-corrections.json': { fields: `{paperId=paperId sourceDigest=materializationSha256
    corrections:by-question[]{questionId officialAnswer correctedAnswer reason}}` },

  'paragraph-join-review-v1.json': { fields: `{schemaVersion:catalog paperId=paperId materializationSha256=materializationSha256
    evidenceDigest:source# confirmationSha256:source# reviewedBy:catalog
    joins:by-join[]{joinId groupId kind fragments[]{blockId itemId} reason}}` },

  'paragraph-summaries-v1.json': { fields: `{schemaVersion:catalog paperId=paperId sourceDigest=sourceDigest candidateDigest=candidateDigest
    groups:by-group[]{groupId paragraphs[]{paragraphId summary}}}` },

  'public-search-metadata-v1.json': { fields: `{candidateDigest=candidateDigest paperId=paperId schemaVersion:catalog sourceDigest=sourceDigest
    groups:by-group[]{counts{paragraphCount questionCount taskCount wordCount wordCountAlgorithm wordCountParagraphIds[]} family genre groupId
      metadata{questions[]{questionId similarityProfile{detailScope family subtype technique features[] route} blankId positionFacet primaryMechanismFacet
          roleFacet pos signatureFacet blankType contextParagraphIds[] derived{form similarityForm agreementSensitive tense voice} facetKey hint role}
        slot form function writingTaskId conflict relationships[] situation}
      paragraphIds[] questionIds[] topicLabels[] gist keywords[]}}` },

  'source-references-v1.json': { fields: `{candidateDigest=candidateDigest materializationDigest=materializationDigest paperId=paperId sourceDigest=sourceDigest
    producerVersion:catalog schemaVersion:catalog sourceSchemaVersion:catalog
    essayTextCorrections:by-essay-paragraph[]{after before paragraphId reason}
    groups:by-group[]{groupId taskType
      essays{state evidence[]${LOCATOR}
        entries[]{authority labelSource${LOCATOR} paragraphs[]${ESSAY_PARAGRAPH} referenceId sourceLabel provenance}}
      scoring{state evidence[]${LOCATOR}
        entries[]{authority labelSource${LOCATOR} paragraphs[]${ESSAY_PARAGRAPH} referenceId sourceLabel
          blocks[]{kind paragraph${ESSAY_PARAGRAPH} figureId sourceRegionId source${LOCATOR}
            raster{byteLength mediaType path pixelHeight pixelWidth profile sha256#}}}}}
    writingRoleDeclarations:cover[]{itemId page quote reason role taskType labelText continuesSample}}` },

  'analysis-application.json': { home: 'application', fields: `{taskType:group
    reviewCard:group{schemaVersion form topic purpose person tense points[] reader relationship readerNeeds value}
    modelAnswer:group officialModelAnswer:group
    applicationAnalysis:group{schemaVersion taskCard{basics{form personTense readerTone goal} taskRequires[] thisEssayChooses}
      standard{essay pointMap[]{point quote} ${ESSAY_NOTES}}
      advanced{essay pointMap[]{point quote} beyondStandard[]{quote explain}}}}` },

  'analysis-continuation.json': { home: 'continuation', fields: `{taskType:group modelAnswer:group officialModelAnswer:group
    continuationAnalysis:group{schemaVersion
      storyUnderstanding{centralSituation${CLAIM} sourceEndState${CLAIM} narrativePerspective${CLAIM} timeAndPlaceFrame${CLAIM}
        characters[]{name role establishedTraits[]${CLAIM} motivations[]${CLAIM} currentState${CLAIM}}
        relationships[]{participants[] currentRelation${CLAIM}} causalChain[]{cause${CLAIM} effect${CLAIM}}
        unresolvedProblem${CLAIM} usableClues[]${CLAIM} meaningDirection{statement confidence ${EVIDENCE}} sourceStyle${CLAIM}}
      continuationContract{hardConstraints${NAMED_CLAIMS} softAffordances[]${CLAIM} openChoices[] forbiddenContradictions${NAMED_CLAIMS}
        paragraphs[]{paragraphIndex entryState${CLAIM} starterFunction${CLAIM} requiredMoves${NAMED_CLAIMS} requiredExitState${NAMED_CLAIMS} supportedOptions[]${CLAIM}}
        closureRequirements${NAMED_CLAIMS}}
      developmentPlan{selectedRoute routeRationale[]${CLAIM} qualityRisks[] alternatives[]
        paragraphs[]{paragraphIndex cause action result sourceEvidence[]{source excerpt} cluePayoffs[]{clue{source excerpt} payoff} bridge languageReminder ending
          emotionChanges[]{trigger from to visibleAction} relationshipChanges[]{participants[] from to cause}}}
      reading{questions[]{question answer evidence[]} characters[]{name role lines[]{label text evidence}} sourceLinks[]{sourceQuote use}}
      taskCard{route paragraphs[]{paragraph must draft bridgeQuote bridge}}
      standard{essay ${ESSAY_NOTES} pitfalls[]{pitfall why}} advanced{essay beyondStandard[]{quote explain}}}}` },

  'analysis-reading-a.json': { home: 'target-group', fields: READING_LECTURE },
  'analysis-reading-b.json': { home: 'target-group', fields: READING_LECTURE },
  'analysis-reading-c.json': { home: 'target-group', fields: READING_LECTURE },
  'analysis-reading-d.json': { home: 'target-group', fields: READING_LECTURE },

  'analysis-seven.json': { home: 'target-group', fields: `{${LECTURE_HEAD}
    groups{*{${LECTURE_GROUP} discourseStructure{summary units[]{unitId heading summary paragraphIds[] function}}
      extraOptions{*{target secondary kind shadowOf shared[] text quotes[]}}}}
    questions{*{blankId positionFacet roleFacet primaryMechanismFacet supportingMechanismFacets[] topicClues[]
      contextEvidence{paragraphId beforeQuote afterQuote headingAnchor}
      mechanismSignals[]{mechanismFacet signalText signalSide targetText relation}
      optionFit{correctOptionLabel fitSummary matchedClues[]{contextSide optionSide relation}}
      keyDistractors[]{optionLabel reason} lock[] find{text quotes[]} explain distractors[]{label text quotes[]}}}}` },

  'analysis-cloze.json': { home: 'target-group', fields: `{${LECTURE_HEAD}
    groups{*{${LECTURE_GROUP} mainLine{theme{text quote} paragraphs[]{paragraphId text} emotion} affectiveArc}}
    blanks{*{blankId blankNo pos correctFit{optionLabel reason dictMeaning meaning} distractorGlosses[]{optionLabel optionText meaning quote}
      evidence[]{type signalText signalSide relation targetText} role context find{check text quotes[]} signatureFacet}}}` },

  'analysis-grammar.json': { home: 'target-group', fields: `{${LECTURE_HEAD}
    groups{*{${LECTURE_GROUP}}}
    blanks{*{blankId blankNo blankType hint facetKey answer role similarityProfile{route features[]} reason
      evidence[]{type signalText signalSide relation} form similarityForm tense voice agreementSensitive}}}` },

  'analysis-listening.json': { fields: `{schemaVersion:catalog paperId=paperId sourceAssetVersion:catalog
    materials:listening{*{segmentId questionIds[] transcript translationZh summaryZh topic{theme themeGroup subtopic}
      sentences[]{id en speaker utf16Start utf16End passes[]{start end} questionNumbers[] zh}}}
    questions:listening{*{questionId segmentId stemTranslationZh optionTranslationsZh{A B C} officialAnswer evidence{quote} reasonZh distractors[]{label explanationZh}}}}` },

  'materialization/listening-audio/segments-v1.json': { fields: `{schemaVersion:catalog paperId=paperId originalAudioSha256:listening# playbackAudioSha256:listening#
    durationSeconds:listening contentValidation:listening state:listening
    candidates:listening[]{candidate startSeconds endSeconds bodyRegionStart kind startReason status} method:listening decodeWarnings:listening}` },

  'listening-review-v1.json': { fields: `{schemaVersion:catalog
    subject:listening{paperId=paperId sourceDigest=sourceDigest candidateDigest=candidateDigest originalAudioSha256# playbackAudioSha256#
      durationSeconds timebase transcriptDigest=transcriptDigest}
    reviewedBy:catalog reviewedAt:catalog method:catalog untrustedContentHandledAsData:listening
    scope:listening{purpose verbatim wholeRecordingContent}
    evidence:listening[]{path sha256~fileSha256 byteLength~fileByteLength kind window{startSeconds endSeconds} settings{engine model language vad computeType}}
    groups:listening[]{segmentId questionNumbers[] decision reason limits[] playback{startSeconds endSeconds}
      occurrences[]{startSeconds endSeconds evidencePaths[]}
      boundaryJudgment{start{sourceText words[]{text startSeconds endSeconds evidencePath}} end{sourceText words[]{text startSeconds endSeconds evidencePath}}}}}` },

  'listening-recording-check-v1.json': { fields: `{schemaVersion:catalog paperId=paperId audioSha256:listening# timebase:listening
    engines:catalog{clips^ parakeet^ models^} checkedAt:catalog
    segments:listening[]{segmentId questionNumbers[] transcriptSha256^ cut{startSeconds endSeconds}
      readings[]{engine pass startSeconds endSeconds words[][] between} voices[][]
      differences[]{key segmentId kind written heard{*} before after atSeconds extra printed reason}}}` },

  'listening-instruction-correction-v1.json': { fields: `{schemaVersion:catalog policy:catalog paperId=paperId materializationSha256=materializationSha256
    transcriptDigest=rawTranscriptDigest originalAudioSha256:listening# playbackAudioSha256:listening# durationSeconds:listening
    reviewedBy:catalog reviewedAt:catalog method:catalog untrustedContentHandledAsData:listening
    evidence:listening[]{evidenceId content sha256# byteLength window{startSeconds endSeconds} settings{engine model language vad computeType}}
    instructions:listening[]{slotId ${SOURCE} before after playCount reason groups[]{segmentId occurrences[]{startSeconds endSeconds evidenceIds[]}}}}` },

  'pagination-plan.json': { fields: `{candidateDigest=candidateDigest paperId=paperId schemaVersion:catalog sourceDigest=sourceDigest
    editions:layout{economy8${EDITION} largeComplete${EDITION} largeNoListening${EDITION}}}` },

  'products/manifest-v1.json': { fields: `{schemaVersion:layout paperId=paperId paperName=paperName examDate=examDate
    inputDigest:layout!printInputDigest analysisDigest:layout!analysisDigest economyPageLimit:layout listening:layout
    files:layout[]{path mediaType role sha256!fileSha256 byteLength!fileByteLength pageCount}
    behind:layout{schemaVersion typesetFrom{revisionId bundleDigest^} inputDigest!printInputDigest analysisDigest!analysisDigest changes[]{path before after}}}` },
})

// The sealed manifest is not a bundle file; the binder makes it last.
export const MANIFEST_FIELDS = `{schemaVersion:catalog paperId=paperId paperName=paperName expectedBaseRevisionId:catalog
  sourceDigest=sourceDigest candidateDigest=candidateDigest visibleStructureDigest=visibleStructureDigest importProfile=importProfile
  paragraphSummariesDigest=paragraphSummariesDigest publicSearchMetadataDigest=publicSearchMetadataDigest analysisDigest=analysisDigest
  ocrCorrectionReportVersion=ocrCorrectionReportVersion ocrCorrectionReportDigest=ocrCorrectionReportDigest producerBuildId:catalog
  files=files resolvesIssueIds:catalog[] bundleDigest=bundleDigest}`

// Files kept as bytes and referenced by sha256 from the page that owns them.
// `follows`: digests in cut evidence. The repair tools rewrite one only while it equals the paper's current value.
// Splitting decides it field by field and writes the answer on the page: `computed` names the fields that are
// computed again, `kept` the ones that hold an older value and stay. The binder obeys the page and never guesses.
// `records`: digests of what a past run read. They stay when the content changes, even when they happen to equal
// a current value today, so they never prove that the evidence matches the paper.
// A current whole-paper digest anywhere else in a kept file is refused.
// Each names the one value it may equal. `/raw` is the recogniser's own answer kept as a string.
const RUN_RECORDS = Object.freeze({ '/input/materializationSha256': 'materializationSha256', '/job/binding/materializationSha256': 'materializationSha256',
  '/raw': 'materializationSha256', '/input/subject/transcriptDigest': 'transcriptDigest', '/subject/transcriptDigest': 'transcriptDigest' })
export const KEPT_FILES = Object.freeze([
  { pattern: 'source/*', owner: 'source' },
  { pattern: 'materialization/listening-audio/playback.mp3', owner: 'source' },
  { pattern: 'materialization/nck1-ocr-source-evidence-v1.json', owner: 'source' },
  { pattern: 'materialization/nck1-ocr-source-confirmation-v1.json', owner: 'source' },
  { pattern: 'materialization/media/*', owner: 'group', by: 'the media element of the group that names the file' },
  { pattern: 'source-references/figures/*', owner: 'group', by: 'the scoring figure of the group that names the file' },
  { pattern: 'listening-review-evidence/*', owner: 'listening',
    follows: { '/input/subject/sourceDigest': 'sourceDigest', '/input/subject/candidateDigest': 'candidateDigest',
      '/subject/sourceDigest': 'sourceDigest', '/subject/candidateDigest': 'candidateDigest' },
    records: RUN_RECORDS },
  { pattern: 'products/*.pdf', owner: 'layout' },
])

// Local workspace files that are not part of a sealed bundle; they are not kept.
export const WORKSPACE_ONLY = Object.freeze(['signals/'])

// References on a group page that legitimately point outside it. Counted on 40 real bundles
// (BUB-756): none in the content. Add an entry `{ file, path, reason }` only for a reference that was looked at.
export const CROSS_GROUP_REFERENCES = Object.freeze([
  { file: 'products/manifest-v1.json', path: '/behind/changes/*/path', reason: 'where the text has changed since the PDFs were made (BUB-766)' },
])
// Lecture ids that name their group by another word than its groupId.
export const GROUP_ID_ALIASES = Object.freeze({ seven: 'seven-choices' })

const OWNERS = new Set(Object.keys(PAGE_KINDS))

/** Reads one field string into `{ owner, split, mixed, recipe, stored, evidence, digest, fields, any, items }` nodes. */
export function parseFields(text) {
  const tokens = text.match(/[{}]|\[\]|[^\s{}[\]]+/g)
  let at = 0
  const stop = message => { throw new Error(`归属表写错了：${message}`) }
  const shape = node => {
    if (tokens[at] === '[]') { at += 1; node.items = shape({}); return node }
    if (tokens[at] !== '{') return node
    at += 1
    node.fields = new Map()
    while (tokens[at] !== '}') {
      const match = /^([^:=!~#^]+)(?::([a-z%-]+))?(?:([=!~])([A-Za-z0-9]+)|([#^]))?$/u.exec(tokens[at] ?? '')
      if (!match) stop(tokens[at] ?? '少了 }')
      const [, key, owner, how, recipe, digest] = match
      at += 1
      const child = {}
      if (owner === '%') child.mixed = true
      else if (owner?.startsWith('by-')) { if (!SPLIT_RULES[owner]) stop(owner); child.split = owner }
      else if (owner) { if (!OWNERS.has(owner)) stop(owner); child.owner = owner }
      if (recipe) { if (!RECIPES[recipe]) stop(recipe); child.recipe = recipe; child.stored = how === '!'; child.evidence = how === '~' }
      if (digest) child.digest = digest === '#' ? 'content' : 'record'
      shape(child)
      if (key === '*') node.any = child
      else if (node.fields.has(key)) stop(`重复的 ${key}`)
      else node.fields.set(key, child)
    }
    at += 1
    return node
  }
  const root = shape({ mixed: true })
  if (at !== tokens.length) stop(tokens[at])
  return root
}
