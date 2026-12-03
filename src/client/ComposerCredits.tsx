/**
 * 输入框读数：`豆包 · 12,345`，点开是账号表格。
 *
 * 参考：dsh-connect-workbuddy 的 `client/ComposerCredits.tsx`（其源头是
 *   dingminhua/dsh-connect-trae 的 `client/ComposerPoints.tsx`）——
 *   读数形态、点击弹出锚定面板、面板内是**账号表格**（点行即切换账号）、
 *   刷新按钮放在面板里而不是读数上、每账号读数**只在面板打开时抓**、
 *   失败保留上次数值。这些判断逐条沿用。
 *
 * 与 workbuddy 的差异：workbuddy 是「区域 · 积分」，豆包没有区域双栈（国际区
 * 未实现），也没有积分倍率轴，所以读数是 `豆包 Pro · <余额>`，面板表格列是
 * 「账号 / 余额 / 状态」。
 *
 * 三个刻意选择：
 *  - 行本身是**裸的可点读数**，没有刷新控件：刷新在面板里，因为这一行是与
 *    shell 自己的权限/agent/模型控件共用的，多一个控件就多占不属于我们的空间。
 *  - 每账号数额**只在面板打开时**抓。5 分钟一次的读数不能乘以账号数 ——
 *    一个健康的余额不该为一张没人看的表格付上游请求。
 *  - 读不到余额的行显示 `—`，绝不是 `0`。
 *
 * @module dsh-connect-doubao/client-composer-credits
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { createPortal } from 'react-dom'
import { useAnchoredPosition, useDismissOnOutsidePointer } from './popover.ts'
import {
  DOUBAO_CREDITS_PATH,
  DOUBAO_POOL_PATH,
  type DoubaoCreditsView,
  type DoubaoPoolView,
} from './contract.ts'

/** Header every write carries — see the host route. */
const WRITE_HEADERS = { 'x-dsh-doubao-write': '1' } as const

/** 读数的刷新周期。余额的变化尺度是「模型调用」，不是秒。 */
const READOUT_INTERVAL_MS = 5 * 60 * 1000

/** 把余额格式化成紧凑数字。 */
function formatCredits(value: number | null): string {
  if (value === null) return '—'
  if (!Number.isFinite(value)) return '—'
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`
  if (value >= 10_000) return `${(value / 1_000).toFixed(1)}k`
  return Math.round(value).toLocaleString('en-US')
}

async function fetchCredits(force: boolean, signal?: AbortSignal): Promise<DoubaoCreditsView | null> {
  try {
    const response = await fetch(DOUBAO_CREDITS_PATH, {
      method: force ? 'POST' : 'GET',
      credentials: 'same-origin',
      ...(signal === undefined ? {} : { signal }),
      headers: {
        accept: 'application/json',
        ...(force ? WRITE_HEADERS : {}),
      },
    })
    if (!response.ok) return null
    return (await response.json()) as DoubaoCreditsView
  } catch {
    return null
  }
}

async function switchAccount(accountId: string): Promise<DoubaoPoolView | null> {
  try {
    const response = await fetch(DOUBAO_POOL_PATH, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { accept: 'application/json', 'content-type': 'application/json', ...WRITE_HEADERS },
      body: JSON.stringify({ action: 'select', accountId }),
    })
    if (!response.ok) return null
    return (await response.json()) as DoubaoPoolView
  } catch {
    return null
  }
}

/** 读数与面板的 props。 */
export interface ComposerCreditsProps {
  /** 当前会话选中的 provider 是否属于本插件；false 时整个读数不渲染。 */
  visible: boolean
}

export function DoubaoComposerCredits({ visible }: ComposerCreditsProps): ReactElement | null {
  const [open, setOpen] = useState(false)
  const [readout, setReadout] = useState<DoubaoCreditsView | null>(null)
  const [panelData, setPanelData] = useState<DoubaoCreditsView | null>(null)
  const [panelBusy, setPanelBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const anchorRef = useRef<HTMLDivElement>(null)

  // 只读的读数：5 分钟一次，只在可见时。
  useEffect(() => {
    if (!visible) return undefined
    const controller = new AbortController()
    const tick = (): void => {
      void fetchCredits(false, controller.signal).then(next => {
        if (next !== null) setReadout(next)
      })
    }
    tick()
    const timer = setInterval(tick, READOUT_INTERVAL_MS)
    return () => { controller.abort(); clearInterval(timer) }
  }, [visible])

  // 面板数据：只在打开时抓（每账号一次上游请求，没人看就不该付）。
  const loadPanel = useCallback(async (force: boolean): Promise<void> => {
    setPanelBusy(true)
    setError(null)
    const next = await fetchCredits(force)
    setPanelBusy(false)
    if (next !== null) {
      setPanelData(next)
      setReadout(next)
    } else {
      setError('读取余额失败（上游未响应）')
    }
  }, [])

  useEffect(() => {
    if (!open) {
      setPanelData(null)
      return
    }
    void loadPanel(false)
  }, [open, loadPanel])

  /**
   * 读数失败时的快速重试。
   *
   * 反例（实际遇到）：路由在宿主重启前是 404，读数一直显示 `!`，而 5 分钟
   * 的轮询周期意味着用户得等很久才可能恢复。插件刚更新、宿主还没重启时
   * 必然发生。这里在「还没成功读到过」时用较短间隔重试，成功一次后停止。
   */
  useEffect(() => {
    if (!visible || readout !== null) return undefined
    const timer = setInterval(() => {
      void fetchCredits(false).then(next => {
        if (next !== null) setReadout(next)
      })
    }, 15_000)
    return () => { clearInterval(timer) }
  }, [visible, readout])

  useDismissOnOutsidePointer(rootRef, open, setOpen, panelRef)
  const position = useAnchoredPosition({
    open,
    anchorRef,
    panelRef,
    side: 'top',
    align: 'end',
    gap: 8,
    margin: 12,
  })

  useEffect(() => {
    if (!open) return undefined
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [open])

  if (!visible) return null

  // 读数取「当前服务账号」的余额；没有 active 标记时退回第一行。
  const source = readout?.accounts ?? []
  const current = source.find(a => a.active) ?? source[0]
  // 读数三种状态，不能都显示成「—」：
  //   拿到数据 → 数字或（那一号读不到时的）`—`
  //   还没读到过 → `…`（还在加载）
  //   读失败 → `!`（配合 title 说明），否则用户以为账号真没钱
  const readoutText = current !== undefined
    ? `豆包 Pro · ${formatCredits(current.available)}`
    : readout === null
      ? '豆包 Pro · …'
      : '豆包 Pro · !'
  const readoutTitle = current !== undefined
    ? '点击查看各账号余额'
    : readout === null
      ? '正在读取余额…'
      : '读取余额失败，点开重试'

  const rows = panelData?.accounts ?? []

  return (
    <div className="dbq-credits" ref={rootRef}>
      <div className="dbq-credits-anchor" ref={anchorRef}>
        <button
          type="button"
          className="dbq-credits-readout"
          aria-haspopup="dialog"
          aria-expanded={open}
          title={readoutTitle}
          onClick={() => { setOpen(v => !v) }}
        >
          {readoutText}
        </button>
      </div>

      {open && typeof document !== 'undefined' && createPortal(
        <div
          className="dbq-credits-panel"
          ref={panelRef}
          role="dialog"
          aria-label="豆包账号余额"
          style={position === null ? { visibility: 'hidden' } : { ...position }}
        >
          <div className="dbq-credits-panel-head">
            <span className="dbq-credits-panel-title">账号余额</span>
            <button
              type="button"
              className="dbq-credits-refresh"
              disabled={panelBusy}
              onClick={() => { void loadPanel(true) }}
            >
              {panelBusy ? '刷新中…' : '刷新'}
            </button>
          </div>

          {rows.length === 0
            ? (
              <div className="dbq-credits-empty">
                {panelBusy
                  ? '正在读取各账号余额…'
                  : error !== null
                    // 反例（实际发生过）：请求失败也显示「还没有账号」，把网络
                    // 错误说成「你没账号」—— 用户看到设置页明明有账号，于是
                    // 完全无法判断是插件坏了还是自己没号。失败必须说失败。
                    ? '读取失败，无法列出账号'
                    : panelData === null
                      ? '还未读取到数据（点刷新重试）'
                      : '账户池里还没有账号，先到设置页添加'}
              </div>
            )
            : (
              <div className="dbq-credits-table">
                <div className="dbq-credits-thead">
                  <span>账号</span>
                  <span>余额</span>
                  <span />
                </div>
                {rows.map(row => (
                  <button
                    type="button"
                    key={row.accountId}
                    className={`dbq-credits-row${row.active ? ' dbq-credits-row-current' : ''}`}
                    title={row.error ?? '点击切换到该账号'}
                    disabled={row.active}
                    onClick={() => {
                      void switchAccount(row.accountId).then(() => { void loadPanel(true) })
                    }}
                  >
                    <span className="dbq-credits-name">{row.accountName}</span>
                    <span className="dbq-credits-amount">{formatCredits(row.available)}</span>
                    <span className="dbq-credits-state">
                      {row.active ? '服务中' : row.exhausted ? '已用尽' : ''}
                    </span>
                  </button>
                ))}
              </div>
            )}

          {error !== null && <div className="dbq-credits-error">{error}</div>}
        </div>,
        document.body,
      )}
    </div>
  )
}
