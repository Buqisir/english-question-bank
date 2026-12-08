import { AgentReports, AgentTokens } from './AgentTokens'
import './adminWorkbench.css'
import { PageColumn } from '../../shared-ui/PageColumn.tsx'

export function AdminWorkbench() {
  return (
    <PageColumn as="main" className="admin-workbench" aria-label="管理台">
      <header className="admin-workbench-head">
        <h1>数据维护</h1>
      </header>

      <AgentTokens />
      <AgentReports />
    </PageColumn>
  )
}
