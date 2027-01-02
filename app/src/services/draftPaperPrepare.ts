/**
 * 先备好一套卷（BUB-326）：程序更新后每套卷第一次加进草稿卷，服务器要重新核对约 3 秒。
 * 眼前开着一套能加的卷（首页展开、整卷页）就先请服务器备着，点「加入」时就不用等。
 * 只认眼前这一套：停够 400ms 才问，换了一套就不再问上一套；服务器正忙时过一会儿再问，问几次不成就算了。
 * 这是抢跑，成不成都不出声：没备好时加入照常能用，只是慢一点。
 */
import { useEffect } from 'react'
import { apiFetch, apiPath } from './httpClient.ts'

const SETTLE_MS = 400
const BUSY_RETRY_MS = 1_500
const MAX_TRIES = 6
/** 服务器开着的卷只留最近一批在内存里；隔久了再问一次，已经备好的几乎不花时间。 */
const FRESH_MS = 10 * 60_000

type Ask = (paperId: string) => Promise<'started' | 'busy'>

async function askServer(paperId: string): Promise<'started' | 'busy'> {
  const response = await apiFetch(apiPath('/api/draft-papers/prepare-paper'), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ paperId }),
  })
  if (!response.ok) throw new Error(`prepare-paper ${response.status}`)
  return ((await response.json()) as { status: 'started' | 'busy' }).status
}

export class DraftPaperPrepare {
  private wanted: { paperId: string; tries: number } | null = null
  private timer: ReturnType<typeof setTimeout> | undefined
  private asked = new Map<string, number>()
  private ask: Ask

  constructor(ask: Ask = askServer) { this.ask = ask }

  /** 眼前是这套卷；离开时调返回的函数。 */
  want(paperId: string): () => void {
    const entry = { paperId, tries: 0 }
    this.wanted = entry
    clearTimeout(this.timer)
    if (Date.now() - (this.asked.get(paperId) ?? -Infinity) >= FRESH_MS) this.later(entry, SETTLE_MS)
    return () => {
      if (this.wanted !== entry) return
      this.wanted = null
      clearTimeout(this.timer)
    }
  }

  private later(entry: { paperId: string; tries: number }, ms: number) {
    this.timer = setTimeout(() => void this.run(entry), ms)
  }

  private async run(entry: { paperId: string; tries: number }) {
    entry.tries += 1
    let status: 'started' | 'busy' | 'failed'
    try { status = await this.ask(entry.paperId) } catch { status = 'failed' }
    if (status === 'started') this.asked.set(entry.paperId, Date.now())
    else if (status === 'busy' && this.wanted === entry && entry.tries < MAX_TRIES) this.later(entry, BUSY_RETRY_MS)
  }
}

const prepare = new DraftPaperPrepare()

/** 眼前这套卷能整卷加入时给卷号，否则给 null。 */
export function usePrepareDraftPaper(paperId: string | null): void {
  useEffect(() => paperId ? prepare.want(paperId) : undefined, [paperId])
}
