/**
 * 教材单元包（BUB-385）的前端类型和读取。格式见 docs/cuts/unit-pack/pack-v1.md（字段只加不改），
 * 这里只写页面用到的字段。包由服务器按句子来源卷的可见性滤过，页面不再自己判。
 */
import { apiErrorFromResponse, apiFetch, readJsonResponse } from '../../services/httpClient'

export type UnitCatalogEntry = {
  unitKey: string
  bookKey: string
  book: string
  unit: string
  order: number
  title: string
  structure: string | null
  words: number
}

export type PackSource = {
  paperId: string
  versionName?: string
  title?: string
  shortTitle?: string
  year?: number
  tier?: 'gaokao' | 'mock' | string
  groupId?: string
  groupType?: string
  paragraphId?: string
  sentence?: number
}

export type PackNote = { surface: string; start: number; end: number; glossZh: string; pos?: string }
export type PackHint = { surface: string; start: number; end: number; base: string; affix: string }

export type PackSentence = {
  sid: string
  text: string
  level?: 'A' | 'B' | 'adapted' | string
  target?: { surface: string; start: number; end: number }
  senseId?: string | null
  notes?: PackNote[]
  hints?: PackHint[]
  source: PackSource
  label?: string
  original?: { text: string; sid?: string }
}

export type PackSense = { senseId: string; pos?: string; glossZh: string; gaokao: number; share: number }

export type PackBlank = Partial<PackSentence> & { sid: string; answer: string; firstLetter?: string; firstLetters?: string; phrase?: boolean }
export type PackForm = Partial<PackSentence> & { sid: string; answer: string; base: string; formTags?: string[] }
export type PackZh = PackSentence & { answer: string; firstLetter?: string; zh: string; zhMethod?: string }

export type PackWord = {
  key: string
  entryId: string | null
  headword: string
  isPhrase?: boolean
  bold?: boolean
  textbookGloss?: string | null
  freq: { gaokao: number; mock: number; polysemous?: boolean; topSenseId?: string | null; senses?: PackSense[] } | null
  corpus?: { sentences: number; papers: number; recent5: number }
  untested?: boolean
  contexts: PackSentence[]
  exercises: { blank?: PackBlank[]; form?: PackForm[]; zh?: PackZh[] }
}

export type PackListeningItem = {
  entryId?: string | null
  headword: string
  text: string
  surface?: string
  zh?: string
  link: { paper: string; seg: string; sent: string }
  year?: number
  shortTitle?: string
}

export type PackTopicItem = {
  paperId: string
  groupId: string
  groupType: string
  year?: number
  tier?: string
  shortTitle?: string
  labels?: string[]
  /** 篇章里超出本单元进度的词数。 */
  beyondWords?: number
  role?: 'main' | 'alt' | string
}
export type PackTopicPick = { status: string; items: PackTopicItem[] }

export type PackGrammarTarget = { facetKey: string; routes: string[] | null; voice?: string; tense?: string }

export type UnitPack = {
  edition: string
  visibility: 'staff' | 'public'
  unit: UnitCatalogEntry
  summary: { words?: number; untested?: number }
  words: PackWord[]
  listening?: { status: string; items: PackListeningItem[] }
  grammar?: { coverage: 'direct' | 'partial' | 'none' | string; displayAs?: string | null; targets?: PackGrammarTarget[]; why?: string; message?: string | null }
  topics?: { labels?: string[]; why?: string; picks?: { status?: string } & Record<string, PackTopicPick | string | undefined> }
}

export async function fetchUnitCatalog(signal?: AbortSignal): Promise<UnitCatalogEntry[]> {
  const response = await apiFetch('/api/unit-packs', { signal, cache: 'no-store' })
  if (!response.ok) throw await apiErrorFromResponse(response)
  return (await readJsonResponse<{ units: UnitCatalogEntry[] }>(response)).units
}

export async function fetchUnitPack(unitKey: string, signal?: AbortSignal): Promise<UnitPack> {
  const response = await apiFetch(`/api/unit-packs/${encodeURIComponent(unitKey)}`, { signal, cache: 'no-store' })
  if (!response.ok) throw await apiErrorFromResponse(response)
  return (await readJsonResponse<{ pack: UnitPack }>(response)).pack
}

