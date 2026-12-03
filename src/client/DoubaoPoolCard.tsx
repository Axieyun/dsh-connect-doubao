/**
 * The account-pool block inside the Doubao Pro card.
 *
 * 参考：dsh-connect-workbuddy 的 `client/AccountPool.tsx` 视觉语言 ——
 *   标题 +「当前服务账号」徽章、模式开关、grid 表格（账号/状态/冷却/操作）、
 *   当前账号行高亮（左侧色条 + 背景 + inset 阴影）、状态色点。
 *
 * 与 workbuddy 的差异：豆包没有「积分余额 / 签到 / 倍率」这几列，所以表格只有
 * 四列：账号 / 状态 / 冷却 / 操作。状态来自 probe outcome，冷却来自 retryAtMs。
 *
 * SECURITY: 只渲染 `DoubaoPoolView` 的 allow-list 字段 —— 账号 id（本地不透明串）、
 *   显示名、截断后的 probe 消息。绝不含 cookie / token / 邮箱 / 手机号。
 *
 * @module dsh-connect-doubao/client-pool
 */
import { useCallback, useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import { DOUBAO_POOL_PATH, type DoubaoPoolView, type DoubaoPoolAccountView } from './contract.ts'
import { BusyOverlay } from './BusyOverlay.tsx'

/** Header every write carries — see the host route. */
const WRITE_HEADERS = { 'x-dsh-doubao-write': '1' } as const

/** How often the pool is re-read while the card is on screen. */
const POLL_INTERVAL_MS = 15_000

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

/** 冷却剩余时间，紧凑格式。 */
function formatRecovery(ms: number | null): string {
  if (ms === null) return '—'
  if (ms <= 0) return '即将恢复'
  const minutes = Math.ceil(ms / 60_000)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest === 0 ? `${hours}h` : `${hours}h${rest}m`
}

/** 排除原因的短标签。 */
function exclusionLabel(reason: string): string {
  switch (reason) {
    case 'rate-limited': return '风控滑块'
    case 'frequency-limited': return '被限流'
    case 'quota-exhausted': return '额度用尽'
    case 'session-dead': return '登录失效'
    case 'network': return '网络异常'
    case 'upstream': return '上游错误'
    default: return reason
  }
}

/** 状态色点 + 文案。 */
function statusOf(account: DoubaoPoolAccountView): { tone: string; text: string } {
  if (account.excludedBy !== null) {
    return { tone: account.excludedBy === 'session-dead' ? 'err' : 'warn', text: exclusionLabel(account.excludedBy) }
  }
  if (account.outcome === null) return { tone: 'idle', text: '未测试' }
  if (account.outcome === 'ok') return { tone: 'ok', text: '可用' }
  return { tone: 'ok', text: '可用' }
}

/**
 * 每个操作场景的遮罩文案。
 *
 * 遮罩只负责「显示什么」，文案由调用方按场景给 —— 各处的场景不同，
 * 视觉与语义必须一致（这是 workbuddy 把它抽成共用组件的理由）。
 */
const BUSY_COPY: Record<string, { message: string; hint?: string }> = {
  add: { message: '正在打开扫码窗口…', hint: '在弹出的浏览器里完成豆包登录，最长 5 分钟' },
  remove: { message: '正在移除账号…', hint: '会一并清掉该账号的登录态与观测记录' },
  'test-all': { message: '正在测试全部账号…', hint: '用只读接口逐个探测，不消耗推理额度' },
  'test-one': { message: '正在测试该账号…' },
  rename: { message: '正在读取账号昵称…' },
  select: { message: '正在切换服务账号…' },
  auto: { message: '正在恢复自动选号…' },
  order: { message: '正在保存账号顺序…' },
  checkin: {
    message: '正在签到…',
    hint: '会先结束豆包、带调试端口重启，签到后恢复成普通实例（约 30 秒）',
  },
  failover: { message: '正在换号…' },
}

export function DoubaoPoolCard(): ReactElement | null {
  const [view, setView] = useState<DoubaoPoolView | null>(null)
  const [busy, setBusy] = useState(false)
  /** 当前操作名，决定遮罩显示什么文案。 */
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const reload = useCallback(async (signal?: AbortSignal): Promise<void> => {
    const next = await fetchPool(signal)
    if (next !== null) setView(next)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void reload(controller.signal)
    const timer = setInterval(() => { void reload() }, POLL_INTERVAL_MS)
    return () => { controller.abort(); clearInterval(timer) }
  }, [reload])

  const act = useCallback(async (fn: () => Promise<DoubaoPoolView | null>, action?: string): Promise<void> => {
    setBusy(true)
    if (action !== undefined) setBusyAction(action)
    setError(null)
    const next = await fn()
    setBusy(false)
    setBusyAction(null)
    if (next !== null) {
      setView(next)
      // 宿主在 payload 里回报的操作失败（例如扫码未完成）也要显示出来。
      if (next.error !== undefined && next.error !== '') setError(next.error)
    } else {
      setError('操作失败（写请求被拒或主机未响应）')
    }
  }, [])

  const current = view?.accounts.find(a => a.active)
  const autoMode = view?.activeAccountId === null

  /**
   * 模式开关的草稿。
   *
   * `null` = 还没编辑过，跟随服务端；有值 = 用户的未保存意图。
   * 这样「服务端变了」和「用户改了没存」两件事分开表达，不会互相覆盖：
   *   - 用户没动过 → 始终显示服务端真实状态
   *   - 用户动过 → 显示草稿，并发起一个 dirty 标记
   */
  const [draftManualRaw, setDraftManual] = useState<boolean | null>(null)
  const serverManual = !autoMode
  const draftManual = draftManualRaw ?? serverManual
  const modeDirty = draftManualRaw !== null && draftManualRaw !== serverManual

  /**
   * 服务端状态一变，且用户没有未保存的草稿 → 丢弃本地草稿，重新跟随服务端。
   *
   * 反例（不这么做会怎样）：用户点了「放弃」，但服务端因轮询返回了另一个
   * 值，本地草稿会一直压着它，界面从此与服务端不一致。
   */
  useEffect(() => {
    if (draftManualRaw !== null && draftManualRaw === serverManual) {
      setDraftManual(null)
    }
  }, [serverManual, draftManualRaw])

  const busyCopy = busyAction === null ? undefined : BUSY_COPY[busyAction]

  /**
   * 拖拽排序状态。
   *
   * `dragId` 是正在拖的账号；`overId` 是它悬停到哪一行（用于画插入指示线）。
   * 放下时算出新顺序，POST `order`，宿主持久化（重启仍在）。
   *
   * 为什么用 HTML5 drag 而不是指针事件：账号行里有按钮，指针事件会和
   * 点击抢事件；HTML5 drag 只在拖动手柄上触发，点击照常。
   */
  const [dragId, setDragId] = useState<string | null>(null)
  const [overId, setOverId] = useState<string | null>(null)

  /**
   * 齿轮编辑器状态。
   *
   * `deviceEditId` 决定展开哪一行；`deviceDraft` 是输入框里的值（草稿，
   * 点保存才提交 —— 边打字边发请求会让每次按键都改一次发出去的设备身份）。
   */
  const [deviceEditId, setDeviceEditId] = useState<string | null>(null)
  const [deviceDraft, setDeviceDraft] = useState('')
  const [deviceError, setDeviceError] = useState<string | null>(null)

  /**
   * 提交手工设备值。
   *
   * 本地先按同一条规则校验（16 位数字、首位非 0）：宿主也会校验，但在本地
   * 挡住能让用户在输入框旁边立刻看到原因，而不是等一个来回的 400。
   */
  const submitDevice = useCallback((accountId: string): void => {
    const value = deviceDraft.trim()
    if (!/^[1-9]\d{15}$/.test(value)) {
      setDeviceError('必须是 16 位数字，且不能以 0 开头')
      return
    }
    setDeviceError(null)
    void act(
      () => postPool('device-set', { accountId, deviceId: value }),
      'device-set',
    ).then(() => { setDeviceEditId(null) })
  }, [deviceDraft, act])

  /**
   * 签到结果。
   *
   * 单独存一份而不是复用 `error`：签到的三种结局（成功 / 今天没弹窗 / 失败）
   * 都要给用户看原文，而 `error` 只是一个红字，承载不了「豆包那边说了什么」。
   */
  const [checkinReport, setCheckinReport] = useState<{
    ok: boolean
    state: string
    reason: string | null
    text: string | null
  } | null>(null)

  /**
   * 执行签到。
   *
   * 走独立 fetch 而不是 `postPool`：签到的返回体是签到结果，不是账户池视图，
   * 塞进 `postPool` 会让它把结果当成 pool 覆盖掉界面状态。
   */
  const runCheckin = useCallback(async (): Promise<void> => {
    setBusy(true)
    setBusyAction('checkin')
    setCheckinReport(null)
    setError(null)
    try {
      const response = await fetch(DOUBAO_POOL_PATH, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { accept: 'application/json', 'content-type': 'application/json', 'x-dsh-doubao-write': '1' },
        body: JSON.stringify({ action: 'checkin', claim: true, restore: true }),
      })
      const data = await response.json() as {
        ok?: boolean
        state?: string
        reason?: string | null
        page?: { text?: string } | null
        error?: string
      }
      if (!response.ok) {
        setError(data?.error ?? `签到失败（HTTP ${String(response.status)}）`)
        return
      }
      setCheckinReport({
        ok: data.ok === true,
        state: data.state ?? 'unknown',
        reason: typeof data.reason === 'string' ? data.reason : null,
        text: typeof data.page?.text === 'string' ? data.page.text : null,
      })
    } catch (error: unknown) {
      setError(`签到请求失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy(false)
      setBusyAction(null)
      await reload()
    }
  }, [reload])
  const commitOrder = useCallback((fromId: string, toId: string): void => {
    const accounts = view?.accounts ?? []
    const ids = accounts.map(a => a.id)
    const fromIndex = ids.indexOf(fromId)
    const toIndex = ids.indexOf(toId)
    if (fromIndex === -1 || toIndex === -1 || fromIndex === toIndex) return
    // 就地重排：把 fromId 插到 toIndex 处，其余顺延。
    const next = [...ids]
    next.splice(fromIndex, 1)
    next.splice(toIndex, 0, fromId)
    void act(() => postPool('order', { accountIds: next }), 'order')
  }, [view, act])

  return (
    <div className="dbq-pool">
      {/* ---- 头部：标题 + 谁在服务 ---- */}
      <div className="dbq-pool-head">
        <h3 className="dbq-pool-title">账户池</h3>
        {current !== undefined && (
          <span className="dbq-pool-current-badge">
            当前服务：{current.accountName}
          </span>
        )}
        {autoMode && view !== null && view.accounts.length > 0 && (
          <span className="dbq-pool-current-badge dbq-pool-badge-auto">自动选号中</span>
        )}
      </div>

      {/* ---- 模式条（草稿态）---- */}
      {/*
        偏好走草稿 + 保存，运行时事实（测试结果、登录态）立即生效 ——
        这是 workbuddy 的「一种状态、两套写入」。理由：如果模式开关也立即写，
        用户在自动/手动之间来回点一下就会产生两次真实写盘，而它本该像设置项
        一样「改完确认才生效」。把这些混在一起，一次「保存」还会用旧草稿覆盖
        刚测出的结果。
      */}
      <div className="dbq-pool-modebar">
        <label className="dbq-pool-mode">
          <input
            type="checkbox"
            checked={draftManual}
            disabled={busy || view === null || view.accounts.length === 0}
            onChange={event => { setDraftManual(event.currentTarget.checked) }}
          />
          <span>手动指定账号</span>
        </label>
        <span className="dbq-pool-mode-hint">
          {draftManual
            ? '手动：固定用所选账号，不自动换号'
            : '自动：额度用尽时换下一个可用号'}
        </span>
        {modeDirty && (
          <span className="dbq-pool-dirty">
            <span className="dbq-pool-dirty-dot" />
            未保存
            <button
              type="button"
              className="dbq-pool-btn-primary"
              disabled={busy}
              onClick={() => {
                const wantManual = draftManual
                void act(
                  () => wantManual
                    ? postPool('select', { accountId: current?.id })
                    : postPool('auto'),
                  wantManual ? 'select' : 'auto',
                ).then(() => { setDraftManual(wantManual) })
              }}
            >
              保存
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => { setDraftManual(!autoMode) }}
            >
              放弃
            </button>
          </span>
        )}
      </div>

      {/* ---- 空态 ---- */}
      {view !== null && view.accounts.length === 0 && (
        <div className="dbq-pool-empty">
          还没有账号。点下方「添加账号」，扫码登录第一个豆包账号。
        </div>
      )}

      {/* ---- 表格 ---- */}
      {view !== null && view.accounts.length > 0 && (
        <div className="dbq-pool-table">
          <div className="dbq-pool-thead">
            <span className="dbq-pool-col-grip" aria-hidden="true" />
            <span className="dbq-pool-col-account">账号</span>
            <span className="dbq-pool-col-status">状态</span>
            <span className="dbq-pool-col-cool">冷却</span>
            <span className="dbq-pool-col-actions">操作</span>
          </div>
          {view.accounts.map(account => {
            const status = statusOf(account)
            const dragging = dragId === account.id
            const dropTarget = overId === account.id && dragId !== null && dragId !== account.id
            return (
              <div
                key={account.id}
                className={
                  `dbq-pool-row${account.active ? ' dbq-pool-row-current' : ''}`
                  + (dragging ? ' dbq-pool-row-dragging' : '')
                  + (dropTarget ? ' dbq-pool-row-drop' : '')
                }
                onDragOver={event => {
                  if (dragId === null) return
                  event.preventDefault()
                  if (overId !== account.id) setOverId(account.id)
                }}
                onDragLeave={() => {
                  if (overId === account.id) setOverId(null)
                }}
                onDrop={event => {
                  event.preventDefault()
                  if (dragId !== null) commitOrder(dragId, account.id)
                  setDragId(null)
                  setOverId(null)
                }}
              >
                {/* 拖拽手柄：只有这里 draggable，避免和行内按钮抢事件 */}
                <span
                  className="dbq-pool-col-grip"
                  draggable
                  title="拖动调整账号优先级（决定自动选号时的先后）"
                  onDragStart={event => {
                    setDragId(account.id)
                    event.dataTransfer.effectAllowed = 'move'
                    // Firefox 要求设置数据才会启动拖拽
                    event.dataTransfer.setData('text/plain', account.id)
                  }}
                  onDragEnd={() => { setDragId(null); setOverId(null) }}
                >
                  ⋮⋮
                </span>
                <span className="dbq-pool-col-account">
                  <span className="dbq-pool-account-name">{account.accountName}</span>
                  {account.default && <span className="dbq-pool-tag">默认</span>}
                  {account.active && <span className="dbq-pool-tag dbq-pool-tag-current">服务中</span>}
                </span>
                <span className="dbq-pool-col-status">
                  <span className={`dbq-pool-dot dbq-pool-dot-${status.tone}`} />
                  <span className="dbq-pool-status-text">{status.text}</span>
                  {account.message !== null && account.excludedBy !== null && (
                    <span className="dbq-pool-status-detail" title={account.message}>
                      {account.message.slice(0, 40)}
                    </span>
                  )}
                </span>
                <span className="dbq-pool-col-cool">{formatRecovery(account.recoversInMs)}</span>
                <span className="dbq-pool-col-actions">
                  <button
                    type="button"
                    disabled={busy}
                    title="用只读接口测一次这个账号现在能不能用（不消耗推理额度）"
                    onClick={() => { void act(() => postPool('test-one', { accountId: account.id }), 'test-one') }}
                  >
                    测试
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    title="从豆包账号信息接口拉取该账号的真实昵称"
                    onClick={() => { void act(() => postPool('rename', { accountId: account.id }), 'rename') }}
                  >
                    刷新昵称
                  </button>
                  {/*
                    齿轮：手工指定该账号的 device_id。
                    存在的理由不是「可配置性」，而是排查 —— 某个账号被风控盯上时，
                    第一件事就是把它的设备标识换成已知值；反过来怀疑两个账号被关联
                    时，把其中一个改成明显不同的值。
                  */}
                  <button
                    type="button"
                    disabled={busy}
                    className={account.deviceSource === 'manual' ? 'dbq-pool-gear dbq-pool-gear-set' : 'dbq-pool-gear'}
                    title={
                      account.deviceSource === 'manual'
                        ? `虚拟设备（手工指定）：${account.deviceId ?? ''}`
                        : `虚拟设备（本机盐派生）：${account.deviceId ?? ''}`
                    }
                    aria-expanded={deviceEditId === account.id}
                    onClick={() => {
                      if (deviceEditId === account.id) { setDeviceEditId(null); return }
                      setDeviceEditId(account.id)
                      setDeviceDraft(account.deviceId ?? '')
                      setDeviceError(null)
                    }}
                  >
                    ⚙
                  </button>
                  {!account.active && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => { void act(() => postPool('select', { accountId: account.id }), 'select') }}
                    >
                      选用
                    </button>
                  )}
                  {!account.default && (
                    <button
                      type="button"
                      className="dbq-pool-btn-danger"
                      disabled={busy}
                      onClick={() => { void act(() => postPool('remove', { accountId: account.id }), 'remove') }}
                    >
                      移除
                    </button>
                  )}
                </span>

                {/* 设备编辑器：跨满整行，作为该行 grid 的第二行出现 */}
                {deviceEditId === account.id && (
                  <div className="dbq-pool-device-editor">
                    <span className="dbq-pool-device-label">虚拟设备 ID</span>
                    <input
                      className="dbq-pool-device-input"
                      value={deviceDraft}
                      spellCheck={false}
                      inputMode="numeric"
                      maxLength={16}
                      placeholder="16 位数字，如 2697515174213273"
                      onChange={event => { setDeviceDraft(event.currentTarget.value) }}
                      onKeyDown={event => {
                        if (event.key === 'Enter') submitDevice(account.id)
                        if (event.key === 'Escape') setDeviceEditId(null)
                      }}
                    />
                    <button type="button" disabled={busy} onClick={() => submitDevice(account.id)}>保存</button>
                    <button
                      type="button"
                      disabled={busy || account.deviceSource !== 'manual'}
                      title="清除手工值，回到本机盐派生"
                      onClick={() => {
                        void act(
                          () => postPool('device-clear', { accountId: account.id }),
                          'device-clear',
                        ).then(() => { setDeviceEditId(null) })
                      }}
                    >
                      恢复派生
                    </button>
                    <span className="dbq-pool-device-note">
                      {account.deviceSource === 'manual'
                        ? '当前为手工指定值'
                        : account.deviceSource === 'fallback'
                          ? '本机盐不可用，这是本功能之前的固定值'
                          : '由本机盐 + 账号派生，重启不变'}
                    </span>
                    {deviceError !== null && <span className="dbq-pool-device-error">{deviceError}</span>}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {/* ---- 底部操作 ---- */}
      <div className="dbq-pool-actions">
        <button
          type="button"
          className="dbq-pool-btn-primary"
          disabled={busy}
          onClick={() => { void act(() => postPool('add'), 'add') }}
          title="会打开一个独立的浏览器窗口用于扫码登录，登录成功后该账号自动加入账户池"
        >
          {busy ? '扫码登录中…' : '+ 添加账号（打开扫码窗口）'}
        </button>
        <button
          type="button"
          disabled={busy || (view?.accounts.length ?? 0) === 0}
          onClick={() => { void act(() => postPool('test-all'), 'test-all') }}
          title="逐个账号打只读接口，把结果写进池（不消耗推理额度）"
        >
          测试全部
        </button>
        <button
          type="button"
          disabled={busy || autoMode}
          onClick={() => { void act(() => postPool('auto'), 'auto') }}
        >
          恢复自动选号
        </button>
        {/*
          签到：会重启豆包桌面端，所以按钮文案先把代价说清 ——
          用户点之前就知道自己的豆包会被关掉再重开。
        */}
        <button
          type="button"
          disabled={busy}
          className="dbq-pool-btn-checkin"
          title="豆包的签到只能通过它自己的桌面端完成。这一步会先结束豆包、带调试端口重启，签到后恢复成普通实例。"
          onClick={() => {
            void runCheckin()
          }}
        >
          签到（会重启豆包）
        </button>
      </div>

      {checkinReport !== null && (
        <div className={`dbq-pool-checkin ${checkinReport.ok ? 'dbq-pool-checkin-ok' : 'dbq-pool-checkin-bad'}`}>
          <span className="dbq-pool-checkin-head">
            {checkinReport.ok ? '✅ 签到完成' : '⚠️ 签到未确认'}
            <span className="dbq-pool-checkin-state">{checkinReport.state}</span>
          </span>
          {checkinReport.reason !== null && <span className="dbq-pool-checkin-reason">{checkinReport.reason}</span>}
          {checkinReport.text !== null && (
            <details className="dbq-pool-checkin-detail">
              <summary>豆包那边的回复原文</summary>
              <pre>{checkinReport.text}</pre>
            </details>
          )}
        </div>
      )}

      {error !== null && <div className="dbq-pool-error">{error}</div>}

      {/* 忙碌遮罩：文案随操作变化，覆盖整个页面直到列表刷新落地 */}
      <BusyOverlay
        visible={busy}
        message={busyCopy?.message ?? '处理中…'}
        {...(busyCopy?.hint === undefined ? {} : { hint: busyCopy.hint })}
      />
    </div>
  )
}
