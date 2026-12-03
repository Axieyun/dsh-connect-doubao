/**
 * 豆包每日签到（领额度）：驱动一个真实 Chromium 打开活动页并点击。
 *
 * ## 为什么不用 HTTP 直调
 *
 * 实测（2026-12-04）：
 *   `POST /alice/ug/campaign/landing/get`  body `{scene}` → `code:0` 但 `landing_cards: []`
 *   `POST /alice/ug/campaign/v3/detail/`   各种参数组合 → `710010202 common invalid param`
 *
 * 活动是由 `campaign_group_code` 驱动的，而那个值来自客户端内部（banner / skill message），
 * 不是我们能在外部推出的；查询串里还带 `a_bogus` 签名。
 * 参考实现 bluechonk/doubao-auto-checkin 的结论一致：**走 UI 点击，让客户端自己发请求**。
 *
 * ## 为什么用「我们自己的浏览器」而不是驱动豆包桌面端
 *
 * 驱动桌面端要杀掉用户正在用的豆包进程并带 `--remote-debugging-port` 重启 ——
 * 对用户是可感知的打断。而本插件的登录流程（`doubao-auth-browser.ts`）本来就会
 * 用一个**专用 Chromium profile** 打开豆包：那个 profile 已登录、cookie 有效。
 * 复用它打开活动页，页面自己的 JS 会生成 `a_bogus`，我们只负责点击 ——
 * 不需要逆向任何签名，也不碰用户的桌面端。
 *
 * ## 幂等
 *
 * 签到天然每日一次，本模块在三层保证：
 *   1. 点击前先读状态，`checked_in` 直接返回，不点。
 *   2. 点击前重新取一次按钮坐标，取不到就报「按钮已消失，状态可能刚变化」。
 *   3. 服务端本身不会重复发额度。
 *
 * 参考实现已实测：已签到状态下再点，Network 零请求、DOM 零变化、积分不变。
 *
 * @module dsh-connect-doubao/pro-checkin
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import { browserProfileDir, findBrowser, openSocket } from './doubao-auth-browser.ts'

/** 签到页（桌面端内嵌标签页的同款 URL）。 */
export const DOUBAO_CHECKIN_PAGE = 'https://www.doubao.com/pc/agent-explore'

/** 签到接口路径——用来在 Network 里认这次点击的旁证。 */
const CHECKIN_API = '/alice/ug/campaign/landing/checkin'

/** 签到状态。 */
export type DoubaoCheckinState =
  | 'checked_in'      // 已签到（按钮已被对勾替换）
  | 'pending'         // 有可点的「立即签到」
  | 'no_card'         // 页面上没有签到卡片（该账号没有活动）
  | 'desktop_only'    // 活动仅限豆包电脑版参与（网页/外部浏览器被端限制挡住）
  | 'not_logged_in'   // 未登录
  | 'unknown'

/** 读到的页面状态。 */
export interface DoubaoCheckinStatus {
  ok: boolean
  state: DoubaoCheckinState
  /** 页面上的额度数字（读不到为 null）。 */
  points: number | null
  /** 读状态失败的原因。 */
  reason?: string
}

/** 一次签到执行的结果。 */
export interface DoubaoCheckinResult extends DoubaoCheckinStatus {
  /** 本次是否真的点了签到。 */
  claimed: boolean
  pointsBefore: number | null
  pointsAfter: number | null
  /** 签到接口的旁证（Status 码 + 业务码）。 */
  api: { status: number, code: number | null, msg: string | null } | null
  /**
   * 页面快照（截断）。
   *
   * 为什么保留：`no_card` / `not_logged_in` / `unknown` 三种结论都是「页面上没有
   * 我们要的东西」，而用户最需要知道的是**页面上到底有什么** —— 未登录、活动没开、
   * 还是没渲染完。没有这段文字，这几种情况在报告里长得一模一样。
   */
  page?: { title: string, url: string, text: string }
}

export interface DoubaoCheckinOptions {
  /** 用哪个账号的浏览器 profile（默认 default）。 */
  accountId?: string
  /** true = 状态为 pending 时执行点击。false 只读状态。 */
  claim?: boolean
  /** 整个流程的超时。 */
  timeoutMs?: number
  onProgress?: (message: string) => void
}

/** 最小 socket 形状（与 auth-browser 一致，只用到这几件事）。 */
interface SocketLike {
  send(data: string): void
  close(): void
  addEventListener(type: string, listener: (event: unknown) => void): void
}

/** 一个可携带事件的 CDP 连接。 */
interface CdpConnection {
  command(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>>
  /** 注册一个事件监听，返回取消函数。 */
  on(method: string, handler: (params: Record<string, unknown>) => void): () => void
  close(): void
}

/**
 * 开一个 CDP 连接。与 `cdpCommand` 的区别：这个保持长连接，既能发命令也能收事件
 * （签到要靠 `Network.responseReceived` 拿到接口旁证，一次性命令拿不到）。
 */
async function connect(wsUrl: string, timeoutMs = 15_000): Promise<CdpConnection> {
  const socket = openSocket(wsUrl) as unknown as SocketLike | undefined
  if (socket === undefined) throw new Error('这个 Node 构建没有全局 WebSocket')

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('CDP 连接超时')), timeoutMs)
    socket.addEventListener('open', () => { clearTimeout(timer); resolve() })
    socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('CDP socket 错误')) })
  })

  const listeners = new Map<string, Set<(params: Record<string, unknown>) => void>>()
  const waiting = new Map<number, { resolve: (v: Record<string, unknown>) => void, reject: (e: Error) => void }>()
  let nextId = 0
  let closed = false

  socket.addEventListener('message', (event: unknown) => {
    const data = (event as { data?: unknown }).data
    if (typeof data !== 'string') return
    let message: {
      id?: unknown
      method?: unknown
      params?: Record<string, unknown>
      result?: Record<string, unknown>
      error?: { message?: unknown }
    }
    try { message = JSON.parse(data) as typeof message } catch { return }

    if (typeof message.id === 'number') {
      const slot = waiting.get(message.id)
      if (slot === undefined) return
      waiting.delete(message.id)
      if (message.error !== undefined) slot.reject(new Error(String(message.error.message ?? 'CDP 错误')))
      else slot.resolve(message.result ?? {})
      return
    }
    if (typeof message.method === 'string') {
      const set = listeners.get(message.method)
      if (set === undefined) return
      for (const handler of set) {
        try { handler(message.params ?? {}) } catch { /* 监听器自己吞 */ }
      }
    }
  })

  return {
    command(method, params = {}, commandTimeoutMs = 15_000) {
      if (closed) return Promise.reject(new Error('CDP 已关闭'))
      const id = ++nextId
      return new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => {
          waiting.delete(id)
          reject(new Error(`CDP 命令超时：${method}`))
        }, commandTimeoutMs)
        waiting.set(id, {
          resolve: (value) => { clearTimeout(timer); resolve(value) },
          reject: (error) => { clearTimeout(timer); reject(error) },
        })
        try { socket.send(JSON.stringify({ id, method, params })) } catch (error: unknown) {
          clearTimeout(timer)
          waiting.delete(id)
          reject(error instanceof Error ? error : new Error(String(error)))
        }
      })
    },
    on(method, handler) {
      let set = listeners.get(method)
      if (set === undefined) { set = new Set(); listeners.set(method, set) }
      set.add(handler)
      return () => { set?.delete(handler) }
    },
    close() {
      closed = true
      try { socket.close() } catch { /* 已关闭 */ }
    },
  }
}

/** 找一个空闲端口给调试用。 */
async function freePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      server.close(() => { resolve(port) })
    })
  })
}

/** 轮询 `http://127.0.0.1:<port>/json/list`，直到出现页面 target。 */
async function waitForPage(port: number, deadline: number): Promise<string> {
  let lastError = '未知'
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`)
      if (response.ok) {
        const targets = await response.json() as Array<{ type?: string, url?: string, webSocketDebuggerUrl?: string }>
        const page = targets.find(t => t.type === 'page' && typeof t.webSocketDebuggerUrl === 'string')
        if (page?.webSocketDebuggerUrl !== undefined) return page.webSocketDebuggerUrl
      }
    } catch (error: unknown) {
      lastError = error instanceof Error ? error.message : String(error)
    }
    await new Promise(r => setTimeout(r, 400))
  }
  throw new Error(`等不到浏览器页面（调试端口 ${port}）：${lastError}`)
}

/**
 * 在页面里读签到状态。
 *
 * 选择器用**文本**而不是参考项目的 hash 类名：类名带构建哈希（`rewarded-xxxx`），
 * 一次客户端更新就会失效；按钮文案「立即签到 / 已签到」是产品文案，稳定得多。
 * 两者都试，命中任一即可。
 */
const READ_STATE_SCRIPT = `(() => {
  const norm = s => (s || '').replace(/\\s+/g, '')
  const all = [...document.querySelectorAll('button, [role="button"], div, span, a')]
  // 1) 可点的「立即签到」
  const signWords = ['立即签到', '立即簽到', '签到领额度', '簽到領額度']
  for (const el of all) {
    const text = norm(el.textContent)
    if (!signWords.some(w => text === w) && !(text.length <= 12 && signWords.some(w => text.includes(w)))) continue
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) continue
    const disabled = el.disabled === true || el.getAttribute('aria-disabled') === 'true'
      || (el.closest('[disabled]') !== null)
    return {
      hasButton: true,
      disabled,
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
      points: readPoints(),
      signedWords: false,
      title: document.title || '',
      url: location.href,
      text: norm(document.body ? document.body.innerText : '').slice(0, 300),
    }
  }
  // 2) 已签到的痕迹
  const signedWords = ['已签到', '已簽到', '今日已签', '今日已簽', '明天再来', '明天再來']
  const bodyText = norm(document.body ? document.body.innerText : '')
  const signed = signedWords.some(w => bodyText.includes(w))
  const rewarded = document.querySelector('[class*="rewarded"], [class*="checked"], [data-checkedin="true"]') !== null
  const needLogin = /登录|登錄|扫码/.test(bodyText) && /登录|登錄/.test(norm(document.title))
  return {
    hasButton: false,
    disabled: false,
    x: 0, y: 0,
    points: readPoints(),
    signedWords: signed || rewarded,
    needLogin,
    title: document.title || '',
    url: location.href,
    text: norm(document.body ? document.body.innerText : '').slice(0, 300),
  }
  function readPoints() {
    const node = document.querySelector('[class*="pointsValue"], [class*="pointValue"], [class*="points-value"]')
    if (!node) return null
    const m = norm(node.textContent).match(/(\\d[\\d,]*)/)
    return m ? Number(m[1].replace(/,/g, '')) : null
  }
})()`

interface PageReadout {
  hasButton: boolean
  disabled: boolean
  x: number
  y: number
  points: number | null
  signedWords: boolean
  needLogin?: boolean
  title?: string
  url?: string
  text?: string
}

async function readPage(connection: CdpConnection): Promise<PageReadout> {
  const result = await connection.command('Runtime.evaluate', {
    expression: READ_STATE_SCRIPT,
    returnByValue: true,
    awaitPromise: false,
  }) as { result?: { value?: unknown } }
  const value = result.result?.value
  if (typeof value !== 'object' || value === null) {
    return { hasButton: false, disabled: false, x: 0, y: 0, points: null, signedWords: false }
  }
  const record = value as Record<string, unknown>
  return {
    hasButton: record['hasButton'] === true,
    disabled: record['disabled'] === true,
    x: typeof record['x'] === 'number' ? record['x'] : 0,
    y: typeof record['y'] === 'number' ? record['y'] : 0,
    points: typeof record['points'] === 'number' ? record['points'] : null,
    signedWords: record['signedWords'] === true,
    needLogin: record['needLogin'] === true,
    ...typeof record['title'] === 'string' ? { title: record['title'] as string } : {},
    ...typeof record['url'] === 'string' ? { url: record['url'] as string } : {},
    ...typeof record['text'] === 'string' ? { text: record['text'] as string } : {},
  }
}

/**
 * 页面自己声明的端限制文案。
 *
 * 实测（2026-12-04）在外部 Chromium 里打开活动页，页面正文就是
 * 「豆包该活动仅支持在豆包电脑版参与」，外加一个「去下载」按钮。
 * 这不是签名问题、也不是我们哪里写错了 —— 是上游按客户端环境做的端限制。
 *
 * 单独识别出来，是因为它和「这个账号没有活动」的处置完全不同：
 * 前者永远不可能在网页里签到（必须驱动桌面端），后者是账号/活动状态问题。
 */
export const DESKTOP_ONLY_MARKERS = ['仅支持在豆包电脑版参与', '僅支持在豆包電腦版參與', '仅支持豆包电脑版']

/** 把页面读数映射成状态（导出供单测：这是纯函数，不需要浏览器）。 */
export function checkinStateOf(readout: PageReadout): DoubaoCheckinState {
  if (readout.needLogin === true) return 'not_logged_in'
  const text = readout.text ?? ''
  if (DESKTOP_ONLY_MARKERS.some(marker => text.includes(marker))) return 'desktop_only'
  if (readout.signedWords) return 'checked_in'
  if (readout.hasButton) return readout.disabled ? 'unknown' : 'pending'
  return 'no_card'
}

/** 等页面里出现签到卡片或登录提示（页面是 SPA，`Page.navigate` 回来时还没渲染）。 */
async function waitForCard(connection: CdpConnection, deadline: number): Promise<PageReadout> {
  let last = await readPage(connection)
  while (Date.now() < deadline) {
    const state = checkinStateOf(last)
    if (state === 'pending' || state === 'checked_in' || state === 'not_logged_in' || state === 'desktop_only') return last
    await new Promise(r => setTimeout(r, 800))
    last = await readPage(connection)
  }
  return last
}

/**
 * 读签到状态，并（可选）执行签到。
 *
 * 全程自己拉起浏览器、自己关掉：不碰用户正在用的豆包桌面端。
 */
export async function doubaoCheckin(options: DoubaoCheckinOptions = {}): Promise<DoubaoCheckinResult> {
  const say = options.onProgress ?? (() => {})
  const totalMs = options.timeoutMs ?? 120_000
  const deadline = Date.now() + totalMs
  const accountId = options.accountId ?? 'default'

  const base: DoubaoCheckinResult = {
    ok: false,
    state: 'unknown',
    points: null,
    claimed: false,
    pointsBefore: null,
    pointsAfter: null,
    api: null,
  }

  const exe = findBrowser()
  if (exe === undefined) {
    return { ...base, reason: '没找到 Chrome 或 Edge。签到需要一个 Chromium 内核的浏览器。' }
  }

  const port = await freePort()
  const profile = browserProfileDir(accountId)
  say(`启动浏览器（调试端口 ${port}）…`)

  let child: ChildProcess | undefined
  let connection: CdpConnection | undefined
  try {
    child = spawn(exe, [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      // 只开一个新窗口；不复用用户自己的浏览器实例（那会拿不到调试端口）
      '--disable-features=Translate',
      DOUBAO_CHECKIN_PAGE,
    ], { detached: false, stdio: 'ignore' })

    const wsUrl = await waitForPage(port, Math.min(deadline, Date.now() + 30_000))
    connection = await connect(wsUrl)

    // Network 用来取签到接口的旁证；Page/Runtime 用来读 DOM 与点击。
    await connection.command('Network.enable', {})
    await connection.command('Page.enable', {})
    await connection.command('Runtime.enable', {})

    /**
     * 捕获到的签到接口响应（只看最后一个）。
     *
     * 放在一个持有对象里而不是裸 `let`：赋值发生在事件回调里，TypeScript 的
     * 控制流分析看不到那些赋值，会把裸变量一路窄化成 `null`，于是
     * `apiHit !== null` 之后的类型变成 `never`。属性访问不受这个窄化影响。
     */
    const apiRef: { hit: DoubaoCheckinResult['api'] } = { hit: null }
    const requestIds = new Set<string>()
    const offRequest = connection.on('Network.requestWillBeSent', (params) => {
      const request = params['request'] as { url?: unknown } | undefined
      const url = typeof request?.url === 'string' ? request.url : ''
      const id = typeof params['requestId'] === 'string' ? params.requestId : ''
      if (url.includes(CHECKIN_API) && id !== '') requestIds.add(id)
    })
    const offResponse = connection.on('Network.responseReceived', (params) => {
      const id = typeof params['requestId'] === 'string' ? params.requestId : ''
      if (!requestIds.has(id)) return
      const response = params['response'] as { status?: unknown } | undefined
      const status = typeof response?.status === 'number' ? response.status : 0
      apiRef.hit = { status, code: null, msg: null }
      // 业务码要读 body；失败不影响主结论。
      void connection?.command('Network.getResponseBody', { requestId: id }, 5_000)
        .then((body) => {
          const raw = (body as { body?: unknown }).body
          if (typeof raw !== 'string') return
          try {
            const parsed = JSON.parse(raw) as { code?: unknown, msg?: unknown }
            apiRef.hit = {
              status,
              code: typeof parsed.code === 'number' ? parsed.code : null,
              msg: typeof parsed.msg === 'string' ? parsed.msg : null,
            }
          } catch { /* body 不是 JSON，保留状态码 */ }
        })
        .catch(() => {})
    })

    try {
      say('等待活动页渲染…')
      const before = await waitForCard(connection, Math.min(deadline, Date.now() + 40_000))
      const stateBefore = checkinStateOf(before)
      base.pointsBefore = before.points
      base.points = before.points
      say(`签到前：${stateBefore}`)
      // 页面快照：「什么都没找到」的三种结论靠它区分是未登录、没活动、还是没渲染完。
      const snapshot = {
        title: before.title ?? '',
        url: before.url ?? '',
        text: before.text ?? '',
      }

      if (stateBefore === 'checked_in') {
        return { ...base, ok: true, state: 'checked_in', pointsAfter: before.points }
      }
      if (stateBefore === 'not_logged_in') {
        return {
          ...base,
          ok: false,
          state: 'not_logged_in',
          reason: '这个账号的浏览器 profile 未登录豆包。请先在账户池里点「添加账号」扫码登录一次。',
          page: snapshot,
        }
      }
      if (stateBefore === 'desktop_only') {
        return {
          ...base,
          ok: false,
          state: 'desktop_only',
          reason:
            '豆包把签到限制成「仅支持在豆包电脑版参与」，外部浏览器拿不到签到卡片。'
            + '这不是签名或登录问题 —— 服务端按客户端环境直接给了引导页。'
            + '要自动签到只能驱动豆包桌面端本身（带调试端口启动它）。',
          page: snapshot,
        }
      }
      if (stateBefore === 'no_card') {
        return {
          ...base,
          ok: true,
          state: 'no_card',
          reason: '页面上没有签到卡片：该账号当前不在活动范围内（或活动已结束）。',
          page: snapshot,
        }
      }
      if (stateBefore !== 'pending') {
        return { ...base, ok: false, state: stateBefore, reason: '签到按钮状态无法判定', page: snapshot }
      }
      if (options.claim !== true) {
        return { ...base, ok: true, state: 'pending' }
      }

      // 点击前重新取一次坐标：页面可能在等待期间变了（参考实现的同一条防护）
      const fresh = await readPage(connection)
      if (!fresh.hasButton || fresh.disabled) {
        return {
          ...base,
          ok: false,
          state: checkinStateOf(fresh),
          reason: '按钮已消失或不可点，状态可能刚变化，未执行点击',
        }
      }
      say(`点击「立即签到」（${Math.round(fresh.x)}, ${Math.round(fresh.y)}）…`)
      for (const type of ['mousePressed', 'mouseReleased'] as const) {
        await connection.command('Input.dispatchMouseEvent', {
          type,
          x: fresh.x,
          y: fresh.y,
          button: 'left',
          clickCount: 1,
        })
      }

      // 收敛判定：接口 200、或 DOM 变成已签到
      let after = fresh
      const settleDeadline = Math.min(deadline, Date.now() + 25_000)
      while (Date.now() < settleDeadline) {
        await new Promise(r => setTimeout(r, 700))
        after = await readPage(connection)
        const stateAfter = checkinStateOf(after)
        if (stateAfter === 'checked_in') break
        if (apiRef.hit !== null && apiRef.hit.status === 200 && apiRef.hit.code === 0) {
          // 接口成功但 DOM 还没刷：再等一轮，之后如实报告
          await new Promise(r => setTimeout(r, 1_200))
          after = await readPage(connection)
          break
        }
      }

      const stateAfter = checkinStateOf(after)
      const apiOk = apiRef.hit !== null && apiRef.hit.status === 200 && apiRef.hit.code === 0
      return {
        ...base,
        ok: stateAfter === 'checked_in' || apiOk,
        state: stateAfter,
        pointsAfter: after.points,
        claimed: true,
        api: apiRef.hit,
        ...(stateAfter === 'checked_in' || apiOk
          ? {}
          : { reason: '点击后既没看到「已签到」标记，也没收到成功响应，请人工确认' }),
      }
    } finally {
      offRequest()
      offResponse()
    }
  } catch (error: unknown) {
    return {
      ...base,
      ok: false,
      reason: error instanceof Error ? error.message : String(error),
    }
  } finally {
    connection?.close()
    // 只在是我们拉起的那个进程上关它 —— 绝不动用户自己的浏览器窗口。
    if (child !== undefined && child.exitCode === null) {
      try { child.kill() } catch { /* 已退出 */ }
    }
  }
}
