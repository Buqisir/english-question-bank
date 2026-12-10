import { lazy, Suspense, useState } from 'react'
import { AgentReports, AgentTokens } from './AgentTokens'
import './adminWorkbench.css'
import { Notice } from '../../shared-ui/Notice.tsx'
import { SegmentedField } from '../../shared-ui/OptionField.tsx'
import { PageColumn } from '../../shared-ui/PageColumn.tsx'

const CapabilityTable = lazy(() => import('./CapabilityTable').then(module => ({ default: module.CapabilityTable })))

type AdminTab = 'data' | 'capabilities'
const TAB_KEY = 'eqb-admin-tab'

function readTab(): AdminTab {
  try { return sessionStorage.getItem(TAB_KEY) === 'capabilities' ? 'capabilities' : 'data' } catch { return 'data' }
}

export function AdminWorkbench() {
  const [tab, setTab] = useState<AdminTab>(readTab)
  return (
    <PageColumn as="main" className="admin-workbench" aria-label="管理台">
      <header className="admin-workbench-head">
        <h1>{tab === 'data' ? '数据维护' : '能力表'}</h1>
        <SegmentedField label="管理台分页" hideLabel size="sm" value={tab}
          options={[{ value: 'data', label: '数据维护' }, { value: 'capabilities', label: '能力表' }]}
          onChange={value => { setTab(value); try { sessionStorage.setItem(TAB_KEY, value) } catch { /* 存不了就不记 */ } }} />
      </header>

      {tab === 'data' ? <>
        <AgentTokens />
        <AgentReports />
      </> : <Suspense fallback={<Notice kind="waiting">正在读取能力表</Notice>}><CapabilityTable /></Suspense>}
    </PageColumn>
  )
}
