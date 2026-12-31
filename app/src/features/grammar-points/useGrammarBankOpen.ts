/**
 * 语法单空题库开没开（服务器开关 QUESTION_BANK_GRAMMAR_SINGLE_BLANK，默认关，关着时接口一律 404）。
 * 去「语法考点」的入口（首页筛到语法填空、讲评栏「同考点的空」）先问一次，开着、而且有题才出，
 * 免得把人带到一张打不开的页（全站界面评审 BUB-523）。active 为假时不问；问过一次整站记住，问不到就当没开、下次再问。
 */
import { useEffect, useState } from 'react'
import { fetchGrammarFacets } from '../../services/grammarSingleBlank.ts'

let known: Promise<boolean> | null = null

function ask(): Promise<boolean> {
  known ??= fetchGrammarFacets()
    .then(facets => facets.some(facet => facet.count > 0))
    .catch((error: unknown) => {
      // 404 是「没开」，记住；断网这类一时的错不记，下次再问。
      if ((error as { status?: number }).status !== 404) known = null
      return false
    })
  return known
}

export function useGrammarBankOpen(active: boolean): boolean {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!active) return
    let alive = true
    void ask().then(value => { if (alive) setOpen(value) })
    return () => { alive = false }
  }, [active])
  return active && open
}
