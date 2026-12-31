import { useEffect, useRef, useState } from 'react'
import { A4_SIZE, MARK_SHEET_ORIGIN } from '../../../../shared/vocabulary/flattenMarkSheet.mjs'
import { MARK_SHEET, MARK_SHEET_PAGE_SIZE, markSheetBoxes, matchMarkSheetPage } from '../../../../shared/vocabulary/markSheet.mjs'
import { AppTopbar, type AppTopbarNav } from '../../components/AppTopbar'
import {
  getVocabularyMarkSheet,
  saveVocabularyMarkSheetPage,
  type VocabularyMarkResult,
  type VocabularyMarkSheetDto,
} from '../../services/vocabulary'
import { Button } from '../../shared-ui/Button.tsx'
import { ChipToggle } from '../../shared-ui/Chip.tsx'
import { TextField } from '../../shared-ui/Field.tsx'
import { Notice } from '../../shared-ui/Notice.tsx'
import { pageColumnProps } from '../../shared-ui/pageColumnProps.ts'
import { describeError } from '../shared/errorCopy.ts'
import { cleanMarkSheet, cropWrittenWord, readMarkSheetPhoto } from './markSheetPhoto.ts'
import './vocabularyMarkSheetPage.css'

type Draft = { page: number; photo: string | null; done: boolean; results: Array<VocabularyMarkResult & { entryId: string; unsure: boolean }> }

const NO_MISTAKE: VocabularyMarkResult = { spellingWrong: false, meaningWrong: false, wrongSpelling: '', crop: null }

/** 扫听写纸上的码进来：拍一页，读出学生打的勾，老师看过再存（BUB-793）。 */
export function VocabularyMarkSheetPage({ sheetId, onExit, shellNav }: { sheetId: string; onExit: () => void; shellNav: AppTopbarNav }) {
  const [sheet, setSheet] = useState<VocabularyMarkSheetDto | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [busy, setBusy] = useState<'photo' | 'save' | null>(null)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let cancelled = false
    getVocabularyMarkSheet(sheetId)
      .then((next) => { if (!cancelled) { setSheet(next); setError('') } })
      .catch((nextError: unknown) => { if (!cancelled) setError(describeError('打开听写纸', nextError)) })
    return () => { cancelled = true }
  }, [sheetId, reload])

  const pageCount = sheet ? Math.ceil(sheet.entries.length / MARK_SHEET_PAGE_SIZE) : 0
  const entriesOn = (page: number) => sheet?.entries.slice((page - 1) * MARK_SHEET_PAGE_SIZE, page * MARK_SHEET_PAGE_SIZE) ?? []
  const pages = Array.from({ length: pageCount }, (_, index) => index + 1)
  const pending = pages.filter((page) => entriesOn(page).some((entry) => !entry.result))
  const wrongCount = sheet?.entries.filter((entry) => entry.result?.spellingWrong || entry.result?.meaningWrong).length ?? 0

  function openPage(page: number) {
    setError('')
    setDraft({ page, photo: null, done: true, results: entriesOn(page).map((entry) => ({ entryId: entry.id, unsure: false, ...NO_MISTAKE, ...entry.result })) })
  }

  async function readPhoto(file: File) {
    setBusy('photo')
    setError('')
    try {
      const photo = await readMarkSheetPhoto(file, MARK_SHEET_PAGE_SIZE)
      if (!photo) {
        setError('没找到四边的黑方块，请把整张纸拍进去再试')
        return
      }
      const page = matchMarkSheetPage(photo.sheet.code, sheetId, pageCount)
      if (!page) {
        setError(`拍的不是这张纸，请拍「${sheet!.title}」`)
        return
      }
      const entries = entriesOn(page)
      const boxes = entries.length === MARK_SHEET_PAGE_SIZE ? photo : await readMarkSheetPhoto(file, entries.length)
      const points = markSheetBoxes(entries.length)
      const clean = cleanMarkSheet(boxes!, entries.length)
      setDraft({
        page,
        photo: clean.toDataURL('image/jpeg', 0.8),
        done: photo.sheet.done.state === 'marked',
        results: entries.map((entry, index) => {
          const { spelling, meaning } = boxes!.sheet.boxes[index]
          return {
            entryId: entry.id,
            spellingWrong: spelling.state === 'marked',
            meaningWrong: meaning.state === 'marked',
            unsure: spelling.state === 'unsure' || meaning.state === 'unsure',
            wrongSpelling: '',
            crop: cropWrittenWord(clean, points[index].spelling),
          }
        }),
      })
    } catch {
      setError('这张照片打不开，请重拍一张')
    } finally {
      setBusy(null)
    }
  }

  const change = (entryId: string, patch: Partial<VocabularyMarkResult>) => setDraft((current) => current && {
    ...current,
    results: current.results.map((result) => result.entryId === entryId ? { ...result, ...patch, unsure: false } : result),
  })

  async function save() {
    if (!draft) return
    setBusy('save')
    setError('')
    try {
      setSheet(await saveVocabularyMarkSheetPage(sheetId, draft.page, draft.results.map(({ entryId, spellingWrong, meaningWrong, wrongSpelling, crop }) => ({
        entryId, spellingWrong, meaningWrong, wrongSpelling: spellingWrong ? wrongSpelling : '', crop: spellingWrong ? crop : null,
      }))))
      setDraft(null)
      window.scrollTo({ top: 0 })
    } catch (nextError) {
      setError(describeError('保存', nextError))
    } finally {
      setBusy(null)
    }
  }

  const unsureCount = draft?.results.filter((result) => result.unsure).length ?? 0
  return (
    <div className="vocabulary-mark-page">
      <AppTopbar variant="sub" {...shellNav} pageTitle="记错词" pageWidth="standard" task={{ exitLabel: '返回过生词', onExit, title: '记错词' }} />
      <main {...pageColumnProps('standard', 'vocabulary-mark-shell')}>
        <input ref={input} type="file" accept="image/*" capture="environment" className="visually-hidden" tabIndex={-1} aria-label="拍听写纸"
          onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) void readPhoto(file)
          }} />
        {error && <Notice kind="error" action={sheet ? undefined : { label: '重试', onClick: () => setReload((value) => value + 1) }}>{error}</Notice>}
        {!sheet && !error && <Notice kind="waiting">正在打开听写纸</Notice>}
        {sheet && (
          <header className="vocabulary-mark-heading">
            <h1>{sheet.studentName} {sheet.title}</h1>
            <p>{sheet.setTitle}{draft && pageCount > 1 ? ` · 第 ${draft.page} 页，共 ${pageCount} 页` : ''}</p>
          </header>
        )}
        {sheet && !draft && (
          <>
            {pending.length === 0 && <Notice kind="success">{wrongCount ? `记好了，错 ${wrongCount} 个，下次分到一周会排在最前面` : '记好了，全对'}</Notice>}
            <Button tone="primary" size="lg" disabled={busy !== null} aria-busy={busy === 'photo'} onClick={() => input.current?.click()}>
              {busy === 'photo' ? '正在看勾' : pending.length ? pageCount > 1 ? `拍第 ${pending[0]} 页` : '拍听写纸' : '重拍'}
            </Button>
            <div className="vocabulary-mark-manual">
              {pages.map((page) => (
                <Button key={page} tone="quiet" size="md" disabled={busy !== null} onClick={() => openPage(page)}>
                  {pageCount > 1 ? `第 ${page} 页` : ''}{pending.includes(page) ? '不拍照，手动记' : '看记录'}
                </Button>
              ))}
            </div>
          </>
        )}
        {draft && (
          <>
            {!draft.done && <Notice kind="info">没看到「全部改完」的勾，请确认学生改过这一页</Notice>}
            {unsureCount > 0 && <Notice kind="info">{`有 ${unsureCount} 个词没看清，请看一下纸`}</Notice>}
            {draft.photo && (
              <figure className="vocabulary-mark-photo">
                <img src={draft.photo} alt="摆正后的听写纸，标出的是读到的勾" />
                <svg viewBox={`0 0 ${A4_SIZE.join(' ')}`} aria-hidden="true">
                  {markSheetBoxes(draft.results.length).flatMap(({ spelling, meaning }, index) => {
                    const { spellingWrong, meaningWrong, unsure } = draft.results[index]
                    return [[spelling, spellingWrong] as const, [meaning, meaningWrong] as const]
                      .filter(([, wrong]) => wrong || unsure)
                      .map(([[x, y], wrong]) => (
                        <rect key={`${x}-${y}`} className={wrong ? undefined : 'is-unsure'} rx="1.5"
                          x={MARK_SHEET_ORIGIN[0] + x - MARK_SHEET.boxSize / 2 - 1.5} y={MARK_SHEET_ORIGIN[1] + y - MARK_SHEET.boxSize / 2 - 1.5}
                          width={MARK_SHEET.boxSize + 3} height={MARK_SHEET.boxSize + 3} />
                      ))
                  })}
                </svg>
              </figure>
            )}
            <ol className="vocabulary-mark-list">
              {entriesOn(draft.page).map((entry, index) => {
                const result = draft.results[index]
                return (
                  <li key={entry.id} className={result.unsure ? 'is-unsure' : undefined}>
                    <span className="vocabulary-mark-number">{index + 1}</span>
                    <div className="vocabulary-mark-word"><strong lang="en">{entry.headword}</strong><span>{entry.meaning}</span></div>
                    <div className="vocabulary-mark-toggles">
                      <ChipToggle pressed={result.spellingWrong} aria-label={`${entry.headword} 拼写错`} onClick={() => change(entry.id, { spellingWrong: !result.spellingWrong })}>拼写错</ChipToggle>
                      <ChipToggle pressed={result.meaningWrong} aria-label={`${entry.headword} 意思错`} onClick={() => change(entry.id, { meaningWrong: !result.meaningWrong })}>意思错</ChipToggle>
                    </div>
                    {(result.spellingWrong || result.unsure) && (
                      <div className="vocabulary-mark-written">
                        {result.crop && <img src={result.crop} alt={`学生写的 ${entry.headword}`} />}
                        {result.spellingWrong && <TextField label="学生写成（可不填）" size="md" value={result.wrongSpelling} maxLength={80} lang="en"
                          autoCapitalize="off" autoCorrect="off" autoComplete="off" spellCheck={false}
                          onChange={(event) => change(entry.id, { wrongSpelling: event.target.value })} />}
                      </div>
                    )}
                  </li>
                )
              })}
            </ol>
            <div className="vocabulary-mark-actions">
              <Button tone="primary" size="lg" disabled={busy !== null} aria-busy={busy === 'save'} onClick={() => void save()}>保存这一页</Button>
              <Button tone="quiet" size="lg" disabled={busy !== null} onClick={() => draft.photo ? input.current?.click() : setDraft(null)}>{draft.photo ? '重拍' : '取消'}</Button>
            </div>
          </>
        )}
      </main>
    </div>
  )
}
