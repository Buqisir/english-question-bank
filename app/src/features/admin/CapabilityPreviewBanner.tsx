// 管理台「按某一档看网站」时每页顶上的一条提示（docs/cuts/capability-table/spec.md）。
// 只有 Owner 预览时出现；退出 = 清掉服务器发的预览 cookie，再整页重载按 Owner 自己的能力取。
import { useState } from 'react'
import { Notice } from '../../shared-ui/Notice.tsx'
import { apiFetchKeepingNetworkErrors } from '../../services/httpClient'
import './capabilityPreviewBanner.css'

export function CapabilityPreviewBanner({ label }: { label: string }) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const exit = async () => {
    setBusy(true); setFailed(false)
    try {
      const response = await apiFetchKeepingNetworkErrors('/api/admin/capability-table/preview', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pack: null }),
      })
      if (!response.ok) throw new Error(String(response.status))
      window.location.reload()
    } catch { setFailed(true); setBusy(false) }
  }
  return <div className="capability-preview-banner">
    <Notice kind={failed ? 'error' : 'info'} action={{ label: '退出预览', busy, onClick: () => void exit() }}>
      {failed ? '没有退出成功，请重试。' : `正在按「${label}」看网站，只影响你自己。`}
    </Notice>
  </div>
}
