// 管理台「能力表」页（Owner 专用；方案「老师与学生账号类型和能力表规划」·管理台的能力表页，2026-12-10）。
// 四块：看（能力 × 能力包矩阵）、调（点格子改开关或额度，立即生效，有改动记录、能恢复默认）、
// 预览（按某一档看网站，只影响 Owner 自己）、查（按用户名看一个账号的能力和每项来源）。
// 调研和取舍见 docs/cuts/capability-table/spec.md。
import { Fragment, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Lock, RotateCcw } from '../../icons'
import { Button } from '../../shared-ui/Button.tsx'
import { ChipToggle } from '../../shared-ui/Chip.tsx'
import { Dialog } from '../../shared-ui/Dialog.tsx'
import { TextField } from '../../shared-ui/Field.tsx'
import { Menu } from '../../shared-ui/Menu.tsx'
import { Notice } from '../../shared-ui/Notice.tsx'
import { SegmentedField } from '../../shared-ui/OptionField.tsx'
import { Popover } from '../../shared-ui/Popover.tsx'
import { Table, TableCellButton } from '../../shared-ui/Table.tsx'
import {
  capabilityTableApi, cellText,
  type AccountLookup, type CapabilityCell, type CapabilityRow, type CapabilityTableState,
} from './capabilityTableApi'
import type { ApiError } from '../../services/httpClient'
import './capabilityTable.css'

type Editing = { pack: string; capability: string; anchor: HTMLButtonElement }

// 时间按浏览器本地时区显示（Owner 在加州）。
const timeFormat = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
const dateFormat = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'numeric', day: 'numeric' })

export function CapabilityTable() {
  const [state, setState] = useState<CapabilityTableState | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [onlyChanged, setOnlyChanged] = useState(false)
  const [editing, setEditing] = useState<Editing | null>(null)
  const [resetAllOpen, setResetAllOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    capabilityTableApi.load(controller.signal)
      .then(data => { setState(data); setLoadFailed(false) })
      .catch(() => { if (!controller.signal.aborted) setLoadFailed(true) })
    return () => controller.abort()
  }, [attempt])

  async function mutate(action: () => Promise<CapabilityTableState>, done: string) {
    setBusy(true); setError(''); setStatus('')
    try { setState(await action()); setStatus(done); return true }
    catch (caught) {
      // 服务器拒绝（底线能力、包含关系、连带）时说清为什么；别的失败按连接问题说。
      const apiError = caught as ApiError
      setError(apiError?.status === 409 && apiError.serverMessage ? apiError.serverMessage : '没有保存上，检查连接后重试。')
      return false
    }
    finally { setBusy(false) }
  }

  const changedCount = useMemo(() => state ? Object.values(state.cells)
    .reduce((sum, row) => sum + Object.values(row).filter(cell => cell.adjusted).length, 0) : 0, [state])

  if (loadFailed) return <Notice kind="error" action={{ label: '重试', onClick: () => { setLoadFailed(false); setAttempt(n => n + 1) } }}>能力表没有加载出来。</Notice>
  if (!state) return <Notice kind="waiting">正在读取能力表</Notice>

  const packLabel = (key: string) => state.packs.find(pack => pack.key === key)?.label ?? key
  const columnLabel = (key: string) => state.packs.find(pack => pack.key === key)?.columnLabel ?? key
  const rows = state.capabilities.filter(row => !onlyChanged || state.packs.some(pack => state.cells[pack.key]?.[row.key]?.adjusted))
  const groups = [...new Set(rows.map(row => row.group))]
  const editingRow = editing ? state.capabilities.find(row => row.key === editing.capability) : undefined
  const editingCell = editing ? state.cells[editing.pack]?.[editing.capability] : undefined

  return <div className="capability-table">
    <div className="capability-table-toolbar">
      <ChipToggle pressed={onlyChanged} onClick={() => setOnlyChanged(value => !value)}>
        只看改过的{changedCount ? ` ${changedCount}` : ''}
      </ChipToggle>
      <span className="capability-table-toolbar-spacer" />
      <PreviewMenu state={state} onChange={preview => setState(current => current && { ...current, preview })} />
      <Button tone="subtle" size="sm" icon={<RotateCcw size={16} />} disabled={!changedCount || busy}
        onClick={() => setResetAllOpen(true)}>全部恢复默认</Button>
    </div>

    {error && !editing && !resetAllOpen ? <Notice kind="error">{error}</Notice> : null}
    <p className="visually-hidden" role="status">{status}</p>

    <Table caption="能力表" hideCaption stickyHeader stickyFirstColumn density="sm" frameClassName="capability-table-frame">
      <thead>
        <tr>
          <th scope="col">能力</th>
          {state.packs.map(pack => <th scope="col" key={pack.key}>{pack.columnLabel}</th>)}
        </tr>
      </thead>
      <tbody>
        {rows.length === 0 ? <tr><td colSpan={state.packs.length + 1} className="capability-table-empty">没有改过的格子，全部是默认值。</td></tr> : null}
        {groups.map(group => <Fragment key={group}>
          <tr data-group=""><th scope="rowgroup" colSpan={state.packs.length + 1}>{group}</th></tr>
          {rows.filter(row => row.group === group).map(row => <tr key={row.key}>
            <th scope="row" className="capability-table-name">
              <span className="capability-table-label">{row.label}</span>
              <code>{row.key}</code>
            </th>
            {state.packs.map(pack => {
              const cell = state.cells[pack.key]?.[row.key]
              if (!cell) return <td key={pack.key} />
              const open = editing?.pack === pack.key && editing.capability === row.key
              const text = cellText(cell, row.limit)
              const name = `${pack.columnLabel} · ${row.label}：${text}${cell.adjusted ? '，改过' : ''}`
              return <td key={pack.key}>
                {row.locked
                  ? <span className="capability-cell capability-cell-static" data-has="" title="底线能力，不能关"><Lock size={14} aria-hidden="true" />有</span>
                  : !pack.editable
                  ? <span className="capability-cell capability-cell-static" data-has={cell.has ? '' : undefined}>{text}</span>
                  : <TableCellButton active={open} aria-label={name} aria-haspopup="dialog" aria-expanded={open}
                    onClick={event => { setError(''); setEditing(open ? null : { pack: pack.key, capability: row.key, anchor: event.currentTarget }) }}>
                    <CellContent cell={cell} text={text} />
                  </TableCellButton>}
              </td>
            })}
          </tr>)}
        </Fragment>)}
      </tbody>
    </Table>

    {editing && editingRow && editingCell ? <CellEditor
      key={`${editing.pack}:${editing.capability}`}
      anchor={editing.anchor}
      packLabel={columnLabel(editing.pack)}
      accountCount={state.packs.find(pack => pack.key === editing.pack)?.accountCount ?? null}
      affects={state.packs.find(pack => pack.key === editing.pack)?.affects ?? []}
      row={editingRow}
      cell={editingCell}
      viaLabel={editingCell.via ? packLabel(editingCell.via) : undefined}
      busy={busy}
      error={error}
      onClose={() => { setEditing(null); setError('') }}
      onSave={async value => {
        const label = `${columnLabel(editing.pack)} · ${editingRow.label}`
        if (await mutate(() => capabilityTableApi.setCell(editing.pack, editing.capability, value), `已改：${label}`)) setEditing(null)
      }}
      onReset={async () => {
        const label = `${columnLabel(editing.pack)} · ${editingRow.label}`
        if (await mutate(() => capabilityTableApi.resetCell(editing.pack, editing.capability), `已恢复默认：${label}`)) setEditing(null)
      }}
    /> : null}

    <ChangeLog state={state} packLabel={columnLabel} busy={busy}
      onRevert={(id, label) => void mutate(() => capabilityTableApi.revert(id), `已改回：${label}`)} />

    <AccountLookupPanel />

    <Dialog tone="alert" size="md" open={resetAllOpen} onClose={() => setResetAllOpen(false)} busy={busy}
      title="全部恢复默认？"
      description={`${changedCount} 个改过的格子回到仓库里的默认值，马上对所有账号生效。改动记录会留着，可以再一格格改回来。`}
      cancel={{ label: '先不改' }}
      confirm={{ label: '全部恢复默认', busy, onClick: () => {
        void mutate(() => capabilityTableApi.resetAll(), '已全部恢复默认').then(ok => { if (ok) setResetAllOpen(false) })
      } }}
    >{error ? <Notice kind="error">{error}</Notice> : null}</Dialog>
  </div>
}

function CellContent({ cell, text }: { cell: CapabilityCell; text: string }) {
  return <span className="capability-cell" data-has={cell.has ? '' : undefined}>
    {text}
    {cell.adjusted ? <span className="capability-cell-mark" aria-hidden="true" /> : null}
  </span>
}

function CellEditor({ anchor, packLabel, accountCount, affects, row, cell, viaLabel, busy, error, onClose, onSave, onReset }: {
  anchor: HTMLButtonElement; packLabel: string; accountCount: number | null; affects: string[]; row: CapabilityRow; cell: CapabilityCell; viaLabel?: string; busy: boolean; error: string
  onClose: () => void; onSave: (value: { has: boolean; limit: number | null }) => void; onReset: () => void
}) {
  // 编辑器按格子挂 key，换格子就重挂，所以初值就够了。
  const anchorRef = useRef<HTMLElement | null>(anchor)
  type Mode = 'off' | 'on' | 'limited'
  const initialMode: Mode = !cell.has ? 'off' : row.limit && cell.limit !== null ? 'limited' : 'on'
  const [mode, setMode] = useState<Mode>(initialMode)
  const [limitText, setLimitText] = useState(cell.limit === null ? '' : String(cell.limit))
  const limitValue = Number(limitText)
  const limitValid = mode !== 'limited' || (limitText.trim() !== '' && Number.isInteger(limitValue) && limitValue >= 0 && limitValue <= 100000)
  const next = { has: mode !== 'off', limit: mode === 'limited' ? limitValue : null }
  const unchanged = next.has === cell.has && next.limit === (cell.has ? cell.limit : null)
  const options = [
    { value: 'on' as const, label: row.limit ? '不限' : '有' },
    ...(row.limit ? [{ value: 'limited' as const, label: '限量' }] : []),
    { value: 'off' as const, label: '无' },
  ]
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!limitValid || unchanged) return
    onSave(next)
  }
  return <Popover open anchorRef={anchorRef} label={`${packLabel} · ${row.label}`} placement="bottom-start"
    onClose={() => onClose()} className="capability-editor">
    <form onSubmit={submit}>
      <h3>{packLabel} · {row.label}</h3>
      <p className="capability-editor-description">{row.description}</p>
      <SegmentedField label="这一档" hideLabel size="sm" value={mode} options={options} onChange={setMode} />
      {mode === 'limited' && row.limit ? <TextField label={`${row.limit.label}`} size="md" inputMode="numeric" autoFocus
        value={limitText} onChange={event => setLimitText(event.target.value.replace(/[^0-9]/g, ''))}
        error={limitValid ? undefined : '填 0 到 100000 的整数'} trailing={<span className="capability-editor-unit">{row.limit.unit}</span>} /> : null}
      <dl className="capability-editor-facts">
        <div><dt>默认</dt><dd>{cellText(cell.default, row.limit)}</dd></div>
        {cell.source === 'included' && viaLabel ? <div><dt>来自</dt><dd>{viaLabel}（这一档包含它）</dd></div> : null}
        {accountCount !== null || affects.length ? <div><dt>影响</dt><dd>{[
          accountCount !== null ? `这一档现在有 ${accountCount} 个账号` : '',
          affects.length ? `${affects.join('、')}也会跟着变` : '',
        ].filter(Boolean).join('；')}</dd></div> : null}
        {row.implies.length ? <div><dt>连带</dt><dd>有这一项就同时有 {row.implies.join('、')}</dd></div> : null}
      </dl>
      {/* 拒绝的原因常常一整句，浮层里不截断（Notice 是一行的），读屏立刻念。 */}
      {error ? <p className="capability-editor-error" role="alert">{error}</p> : null}
      <div className="capability-editor-actions">
        {cell.adjusted ? <Button tone="quiet" size="sm" icon={<RotateCcw size={16} />} disabled={busy} onClick={onReset}>恢复默认</Button> : null}
        <span className="capability-table-toolbar-spacer" />
        <Button tone="quiet" size="sm" onClick={onClose}>取消</Button>
        <Button tone="strong" size="sm" type="submit" busy={busy} disabled={!busy && (!limitValid || unchanged)}>保存，马上生效</Button>
      </div>
    </form>
  </Popover>
}

function ChangeLog({ state, packLabel, busy, onRevert }: {
  state: CapabilityTableState; packLabel: (key: string) => string; busy: boolean; onRevert: (id: string, label: string) => void
}) {
  const rowOf = (key: string) => state.capabilities.find(row => row.key === key)
  return <section className="capability-log" aria-labelledby="capability-log-heading">
    <h2 id="capability-log-heading">改动记录</h2>
    {state.log.length === 0 ? <p>还没改过，全部是仓库里的默认值。</p> : <ul>{state.log.map(entry => {
      if (entry.action === 'reset-all') return <li key={entry.id}>
        <div><strong>全部恢复默认</strong><small>{timeFormat.format(new Date(entry.createdAt))} · {entry.actor}</small></div>
      </li>
      const row = rowOf(entry.capability)
      const label = `${packLabel(entry.pack)} · ${row?.label ?? entry.capability}`
      const verb = entry.action === 'reset' ? '恢复默认' : entry.action === 'revert' ? '改回' : '改'
      return <li key={entry.id}>
        <div>
          <strong>{label}</strong>
          <span>{verb}：{cellText(entry.before, row?.limit ?? null)} → {cellText(entry.after, row?.limit ?? null)}</span>
          <small>{timeFormat.format(new Date(entry.createdAt))} · {entry.actor}</small>
        </div>
        <Button tone="quiet" size="sm" disabled={busy} onClick={() => onRevert(entry.id, label)}>改回 {cellText(entry.before, row?.limit ?? null)}</Button>
      </li>
    })}</ul>}
  </section>
}

function PreviewMenu({ state, onChange }: { state: CapabilityTableState; onChange: (preview: CapabilityTableState['preview']) => void }) {
  const [failed, setFailed] = useState(false)
  const choose = async (pack: string | null) => {
    setFailed(false)
    try {
      const { preview } = await capabilityTableApi.setPreview(pack)
      onChange(preview)
      // 预览改的是 /api/auth/me 给的能力：整页重载，所有页面按新的一档重新取。
      window.location.reload()
    } catch { setFailed(true) }
  }
  return <>
    <Menu label="按某一档看网站" triggerText={state.preview ? `正在按「${state.preview.label}」看` : '按某一档看网站'}
      triggerTone="subtle" triggerSize="sm" align="end"
      items={[
        ...state.packs.filter(pack => pack.editable).map(pack => ({
          key: pack.key, label: pack.columnLabel, checked: state.preview?.pack === pack.key, onSelect: () => void choose(pack.key),
        })),
        ...(state.preview ? [{ key: 'sep', separator: true as const }, { key: 'exit', label: '退出预览', onSelect: () => void choose(null) }] : []),
      ]} />
    {failed ? <Notice kind="error">预览没有切换成功，请重试。</Notice> : null}
  </>
}

function AccountLookupPanel() {
  const [username, setUsername] = useState('')
  const [result, setResult] = useState<AccountLookup | null>(null)
  const [missing, setMissing] = useState('')
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const name = username.trim()
    if (!name) return
    setBusy(true); setFailed(false); setMissing('')
    try { setResult(await capabilityTableApi.lookup(name)) }
    catch (error) {
      setResult(null)
      if ((error as { status?: number })?.status === 404) setMissing(name); else setFailed(true)
    } finally { setBusy(false) }
  }
  const shown = result ? result.capabilities.filter(item => showAll || item.has || item.deniedBy) : []
  return <section className="capability-lookup" aria-labelledby="capability-lookup-heading">
    <h2 id="capability-lookup-heading">查一个账号</h2>
    <form onSubmit={submit}>
      <TextField label="用户名" hideLabel size="md" placeholder="用户名" value={username} onChange={event => setUsername(event.target.value)} />
      <Button tone="strong" size="md" type="submit" busy={busy} disabled={!busy && !username.trim()}>查</Button>
    </form>
    {failed ? <Notice kind="error">没有查到结果，检查连接后重试。</Notice> : null}
    {missing ? <Notice kind="info">{`没有叫「${missing}」的账号。`}</Notice> : null}
    {result ? <div className="capability-lookup-result">
      <dl className="capability-lookup-facts">
        <div><dt>账号</dt><dd>{result.user.username}{result.user.status !== 'active' ? '（已停用）' : ''}</dd></div>
        <div><dt>类型</dt><dd>{result.user.accountTypeLabel}</dd></div>
        <div><dt>授权</dt><dd>{result.grants.length === 0 ? '没有' : <ul>{result.grants.map(grant => <li key={grant.id} data-active={grant.active ? '' : undefined}>
          {grant.targetLabel}
          <small>{grant.source}{grant.endsAt ? ` · 到 ${dateFormat.format(new Date(grant.endsAt))}` : ' · 不到期'}{grant.active ? '' : ` · ${grant.inactiveReason ?? '未生效'}`}{grant.note ? ` · ${grant.note}` : ''}</small>
        </li>)}</ul>}</dd></div>
      </dl>
      <div className="capability-lookup-toolbar">
        <ChipToggle pressed={showAll} onClick={() => setShowAll(value => !value)}>也列出没有的</ChipToggle>
      </div>
      <Table caption={`${result.user.username} 的能力`} hideCaption density="sm" frameClassName="capability-lookup-table">
        <thead><tr><th scope="col">能力</th><th scope="col">有没有</th><th scope="col">从哪来</th></tr></thead>
        <tbody>{shown.map(item => <tr key={item.key} data-off={item.has ? undefined : ''}>
          <th scope="row">{item.label}</th>
          <td>{item.has ? item.limitLabel ?? '有' : '无'}</td>
          <td>{item.deniedBy ? `被收回：${item.deniedBy}` : item.sources.join('、') || '—'}</td>
        </tr>)}</tbody>
      </Table>
    </div> : null}
  </section>
}
