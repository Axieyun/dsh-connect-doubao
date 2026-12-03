/**
 * The account-pool block inside the Doubao card.
 *
 * Lists the accounts this machine knows about, shows which is active and why
 * any other is excluded, and offers the pool controls: switch to an account,
 * go back to automatic, add an account slot (which starts a QR login in a fresh
 * browser profile), and remove one.
 *
 * SECURITY: this component renders only the allow-listed fields of
 * `DoubaoPoolView` — account id (opaque local string), display name, and a
 * truncated probe message. Never a cookie, token, email or phone.
 *
 * @module dsh-connect-doubao/client-pool
 */
import { useCallback, useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import { DOUBAO_POOL_PATH, type DoubaoPoolView } from './contract.ts'

/** Header every write carries — see the host route. */
const WRITE_HEADERS = { 'x-dsh-doubao-write': '1' } as const

async function fetchPool(signal?: AbortSignal): Promise<DoubaoPoolView | null> {
  try {
    const response = await fetch(DOUBAO_POOL_PATH, {
      method: 'GET',
      credentials: 'same-origin',
      ...(signal === undefined ? {} : { signal }),
      headers: { accept: 'application/json' },
    })
    if (!response.ok) return null
    return (await response.json()) as DoubaoPoolView
  } catch {
    return null
  }
}

async function postPool(action: unknown, extra: Record<string, unknown> = {}): Promise<DoubaoPoolView | null> {
  try {
    const response = await fetch(DOUBAO_POOL_PATH, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { accept: 'application/json', 'content-type': 'application/json', ...WRITE_HEADERS },
      body: JSON.stringify({ action, ...extra }),
    })
    if (!response.ok) return null
    return (await response.json()) as DoubaoPoolView
  } catch {
    return null
  }
}

/** Format a recovery countdown as a compact label. */
function formatRecovery(ms: number): string {
  if (ms <= 0) return '即将恢复'
  const minutes = Math.ceil(ms / 60_000)
  if (minutes < 60) return `${minutes} 分钟`
  const hours = Math.round(minutes / 60)
  return `${hours} 小时`
}

/** Human label for an exclusion reason. */
function exclusionLabel(reason: string): string {
  switch (reason) {
    case 'rate-limited': return '风控滑块'
    case 'quota-exhausted': return '额度用尽'
    case 'session-dead': return '登录失效'
    case 'network': return '网络异常'
    case 'upstream': return '上游错误'
    default: return reason
  }
}

export function DoubaoPoolCard(): ReactElement | null {
  const [view, setView] = useState<DoubaoPoolView | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const reload = useCallback(async (signal?: AbortSignal): Promise<void> => {
    const next = await fetchPool(signal)
    if (next !== null) setView(next)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void reload(controller.signal)
    const timer = setInterval(() => { void reload() }, 15_000)
    return () => { controller.abort(); clearInterval(timer) }
  }, [reload])

  const act = useCallback(async (fn: () => Promise<DoubaoPoolView | null>): Promise<void> => {
    setBusy(true)
    setError(null)
    const next = await fn()
    setBusy(false)
    if (next !== null) setView(next)
    else setError('账户池操作失败（可能是写请求被拒）')
  }, [])

  if (view === null) {
    return <div className="dbq-pool dbq-pool-empty">账户池加载中…</div>
  }

  return (
    <div className="dbq-pool">
      <div className="dbq-pool-head">
        <span className="dbq-pool-title">账户池</span>
        <span className="dbq-pool-count">{view.accounts.length} 个账号</span>
      </div>

      {view.accounts.length === 0 ? (
        <div className="dbq-pool-empty">
          还没有账号。点「添加账号」扫码登录第一个豆包账号。
        </div>
      ) : (
        <ul className="dbq-pool-list">
          {view.accounts.map(account => (
            <li
              key={account.id}
              className={`dbq-pool-row${account.active ? ' dbq-pool-row-active' : ''}`}
            >
              <div className="dbq-pool-row-main">
                <span className="dbq-pool-name">
                  {account.accountName}
                  {account.default ? '（默认）' : ''}
                  {account.active ? ' ●' : ''}
                </span>
                <span className="dbq-pool-status">
                  {account.excludedBy !== null
                    ? `${exclusionLabel(account.excludedBy)}${account.recoversInMs !== null ? ` · ${formatRecovery(account.recoversInMs)}` : ''}`
                    : account.outcome === 'ok' ? '可用' : '未测试'}
                </span>
              </div>
              <div className="dbq-pool-row-actions">
                {!account.active && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => { void act(() => postPool('select', { accountId: account.id })) }}
                  >
                    选用
                  </button>
                )}
                {!account.default && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => { void act(() => postPool('remove', { accountId: account.id })) }}
                  >
                    移除
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      <div className="dbq-pool-controls">
        <button
          type="button"
          disabled={busy}
          onClick={() => { void act(() => postPool('add')) }}
        >
          + 添加账号（扫码登录新号）
        </button>
        <button
          type="button"
          disabled={busy || view.activeAccountId === null}
          onClick={() => { void act(() => postPool('auto')) }}
        >
          自动选号
        </button>
      </div>

      {error !== null && <div className="dbq-pool-error">{error}</div>}
      {busy && <div className="dbq-pool-busy">处理中…</div>}
    </div>
  )
}
