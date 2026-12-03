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
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { browserProfileDir, findBrowser, openSocket } from './doubao-auth-browser.ts'
import { doubaoDataPath } from './doubao-paths.ts'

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

/* ------------------------------------------------------------------ *
 * 桌面端模式的辅助（进程、target、CDP 求值/点击）
 * ------------------------------------------------------------------ */

/**
 * 跑一段 PowerShell，返回输出。
 *
 * 用 `-EncodedCommand`（UTF-16LE base64）传脚本：里面既有中文又有嵌套引号，
 * 直接 `-Command` 会被 PowerShell 的解析层搅碎（参考项目也踩过这个）。
 */
function runPowerShell(script: string, timeoutMs = 20_000): string {
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  return execFileSync('powershell', [
    '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded,
  ], { encoding: 'utf8', timeout: timeoutMs, windowsHide: true })
}

/** 一个目录里的 Doubao.exe 是不是真正的 Electron 应用（不是启动壳）。 */
function isElectronAppDir(dir: string): boolean {
  if (!existsSync(join(dir, 'Doubao.exe'))) return false
  // Electron 应用目录的两个特征文件；启动壳目录没有它们
  return existsSync(join(dir, 'resources.pak')) || existsSync(join(dir, 'icudtl.dat'))
}

/** 是否有 Doubao 进程在跑。 */
export function doubaoRunning(): boolean {
  try {
    const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq Doubao.exe', '/NH'], {
      encoding: 'utf8', timeout: 10_000, windowsHide: true,
    })
    return /Doubao\.exe/i.test(out)
  } catch {
    return false
  }
}

/** 结束所有 Doubao 进程，等到真的退出。 */
async function stopDoubao(): Promise<void> {
  try {
    execFileSync('taskkill', ['/IM', 'Doubao.exe', '/F', '/T'], { timeout: 20_000, windowsHide: true })
  } catch { /* 本来就没在跑 */ }
  // Electron 是多进程，taskkill 返回时子进程可能还在收尾
  for (let i = 0; i < 30; i++) {
    if (!doubaoRunning()) return
    await new Promise(r => setTimeout(r, 300))
  }
}

interface CdpTarget {
  type?: string
  title?: string
  url?: string
  webSocketDebuggerUrl?: string
}

/** 列出调试端口上的所有 target。 */
async function listTargets(port: number): Promise<CdpTarget[]> {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`)
  if (!response.ok) throw new Error(`列 target 失败：HTTP ${response.status}`)
  return await response.json() as CdpTarget[]
}

/**
 * 在页面里求值。
 *
 * 统一返回 `unknown`，调用方自己窄化 —— 表达式里返回的是 `JSON.stringify(...)`
 * 还是对象字面量由各脚本决定，这里不做猜测。
 */
async function evaluateJson(connection: CdpConnection, expression: string): Promise<unknown> {
  const result = await connection.command('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: false,
  }) as { result?: { value?: unknown } }
  return result.result?.value
}

/** 在坐标处做一次真实的鼠标点击（press + release）。 */
async function clickPoint(connection: CdpConnection, point: { x: number, y: number }): Promise<void> {
  for (const type of ['mousePressed', 'mouseReleased'] as const) {
    await connection.command('Input.dispatchMouseEvent', {
      type,
      x: point.x,
      y: point.y,
      button: 'left',
      clickCount: 1,
    })
  }
}

/**
 * 找豆包桌面端的可执行文件。
 *
 * 四级来源，从最权威到最兜底：
 *   1. `DSH_DOUBAO_EXE` 环境变量（绿色版 / 非常规安装）
 *   2. 运行中的进程（用户实际在跑的那个就是正主）
 *   3. 卸载注册表：`DisplayName` 命中「豆包 / Doubao」的项，取
 *      `InstallLocation`、`DisplayIcon`、`UninstallString` 反推安装根目录
 *   4. 常见目录扫描
 *
 * 第 3 条是这台机器的关键：豆包装在 `E:\LenovoSoftstore\Install\doubao`，
 * 完全不在标准目录里，只有注册表里那句
 * `DisplayIcon = "E:\LenovoSoftstore\Install\doubao\icon.ico"` 指向它。
 */
export function findDoubaoExe(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const override = env['DSH_DOUBAO_EXE']
  if (override !== undefined && override.trim() !== '' && existsSync(override.trim())) return override.trim()

  const fromRoot = (root: string): string | undefined => {
    const cleaned = root.replace(/^"|"$/g, '').trim()
    if (cleaned === '') return undefined
    for (const rel of ['', 'app', join('Application', 'app'), 'Application']) {
      const dir = rel === '' ? cleaned : join(cleaned, rel)
      if (isElectronAppDir(dir)) return join(dir, 'Doubao.exe')
    }
    return undefined
  }

  // 1) 运行中的进程
  try {
    const out = runPowerShell(
      "Get-CimInstance Win32_Process -Filter \"Name='Doubao.exe'\" -ErrorAction SilentlyContinue "
      + "| Select-Object -First 1 -ExpandProperty ExecutablePath",
      15_000,
    )
    const path = out.trim().split(/\r?\n/)[0]?.trim() ?? ''
    if (path !== '' && existsSync(path)) {
      const dir = path.replace(/[\\/][^\\/]+$/, '')
      if (isElectronAppDir(dir)) return join(dir, 'Doubao.exe')
      const parent = fromRoot(dir)
      if (parent !== undefined) return parent
      return path
    }
  } catch { /* 没有运行中的进程，或 PowerShell 不可用 */ }

  // 2) 卸载注册表
  try {
    const out = runPowerShell(`
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
$keys = @(
  'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
)
foreach ($key in $keys) {
  Get-ChildItem $key | ForEach-Object {
    $p = Get-ItemProperty $_.PSPath
    if ($p.DisplayName -match '\u8c46\u5305|Doubao') {
      if ($p.InstallLocation) { $p.InstallLocation }
      if ($p.DisplayIcon) { Split-Path -Parent ($p.DisplayIcon -replace '"','') }
      if ($p.UninstallString) { Split-Path -Parent ((($p.UninstallString -replace '"','') -split ' ')[0]) }
    }
  }
}
`, 25_000)
    for (const line of out.split(/\r?\n/)) {
      const found = fromRoot(line)
      if (found !== undefined) return found
    }
  } catch { /* 注册表不可读 */ }

  // 3) 常见目录
  const roots = [
    env['LOCALAPPDATA'], env['PROGRAMFILES'], env['PROGRAMFILES(X86)'], env['APPDATA'], env['PROGRAMDATA'],
  ].filter((v): v is string => typeof v === 'string' && v !== '')
  for (const root of roots) {
    for (const rel of ['Doubao', join('Doubao', 'Application'), join('Programs', 'Doubao'), join('Programs', 'Doubao', 'Application')]) {
      const found = fromRoot(join(root, rel))
      if (found !== undefined) return found
    }
  }
  return undefined
}

/* ==================================================================== *
 * 签到：照搬 bluechonk/doubao-auto-checkin 的已验证实现
 * ==================================================================== *
 *
 * 用户明确：「你就不能抄 github 上别人的项目吗？」—— 可以，而且应该。
 * 下面这一整段的选择器与状态机来自该项目
 *   https://github.com/bluechonk/doubao-auto-checkin
 * （MIT，见 THIRD_PARTY_NOTICES 说明），它在**同款 Windows 客户端**上跑通过：
 *
 *   - 签到卡片有稳定的语义属性 `[data-reward-code="daily_signin"]`，
 *     不依赖带哈希的 class 名 —— 这是整件事的关键，我之前靠文本猜才一直错。
 *   - 入口是左下角账号菜单里的「免费领额度」，签到页是内嵌标签页
 *     `pc/agent-explore`。
 *   - 签到接口 `POST /alice/ug/campaign/landing/checkin`（查询串带 a_bogus），
 *     所以不自己构造请求，只点 UI 让客户端自己发。
 *
 * ## 我在这件事上走过的一段弯路（留档，防止有人再走）
 *
 * 第一版没有抄上游，而是按文本「签到」在侧栏里找入口 —— 命中的其实是
 * **「最近」对话列表里一条标题叫「签到」的历史对话**，于是整条路变成了
 * 「打开那条对话 → 再发一条『签到』消息」。那不是签到入口，是被用户当场
 * 纠正的（「不是通过会话窗口签到的！！！」）。
 * 教训很直接：**有能跑通的参考实现就照抄它的选择器**，别用文案去猜 DOM。
 *
 * 与上游的三处差异（都是为了这台机器/这个版本）：
 *   1. 入口文案做了**候选列表**：上游写死「免费领额度」，本机实测账号菜单里
 *      显示的是「免费用豆包工作」——按候选依次试，不写死一个。
 *   2. 启动/恢复用本插件自己的进程管理（上游是独立 CLI，不关心用户是否在跑）。
 *   3. 首次成功时把签到卡片 DOM 落盘，方便以后核对选择器是否还成立。
 */

/**
 * 页面锚点。
 *
 * 优先用语义化的 `data-*` 属性，避免依赖构建后带哈希的 class 名
 * —— 这一条判断直接抄自上游，也解释了为什么我之前的文本匹配一直在错。
 */
export const CHECKIN_ANCHORS = {
  /** 每日签到卡片 */
  signinCard: '[data-reward-code="daily_signin"]',
  /** 已签到后出现的对勾标记 */
  rewardedMark: '[class*="rewarded-"]',
  /** 积分数字 */
  pointsValue: '[class*="pointsValue"]',
  /** 签到按钮文案 */
  signinButtonText: '立即签到',
  /** 签到页 URL 特征 */
  pageUrl: 'pc/agent-explore',
  /** 签到接口（只用来在 Network 里认这次点击的旁证，不自己构造请求） */
  checkinApi: '/alice/ug/campaign/landing/checkin',
  /** 活动接口前缀（含签到后的详情刷新） */
  campaignApi: '/alice/ug/campaign/',
} as const

/**
 * 账号菜单里签到页入口的候选文案。
 *
 * 上游只有一个「免费领额度」；本机实测菜单里叫「免费用豆包工作」。
 * 按顺序试，命中哪个用哪个 —— 写死一个就会在新版客户端上失效。
 */
export const CHECKIN_ENTRY_TEXTS = ['免费领额度', '免费用豆包工作', '领取额度', '去签到'] as const

/** 落盘路径：成功读到签到卡片时把它的 DOM 存下来，供以后核对选择器。 */
export function checkinPopupDumpPath(): string {
  return doubaoDataPath('doubao-checkin-card.html')
}

/** 读签到页状态（照抄上游的字段集合，多带了 url/title 便于排查）。 */
const READ_CARD_STATE_SCRIPT = `(() => {
  const card = document.querySelector(${JSON.stringify(CHECKIN_ANCHORS.signinCard)})
  const button = card ? card.querySelector('button') : null
  const rewarded = card ? !!card.querySelector(${JSON.stringify(CHECKIN_ANCHORS.rewardedMark)}) : false
  const points = [...document.querySelectorAll(${JSON.stringify(CHECKIN_ANCHORS.pointsValue)})]
    .map((el) => Number(String(el.textContent || '').replace(/[^0-9]/g, '')))
    .filter((n) => Number.isFinite(n))
  return {
    url: location.href,
    title: document.title,
    nodeCount: document.getElementsByTagName('*').length,
    frameCount: window.frames.length,
    hasCard: !!card,
    cardText: card ? card.textContent.trim() : null,
    hasButton: !!button,
    buttonText: button ? button.textContent.trim() : null,
    buttonDisabled: button ? !!button.disabled : null,
    hasRewardedMark: rewarded,
    points,
    signedWords: /已签到|今日已签到/.test(document.body.innerText || ''),
    loginWords: /扫码登录|登录后|请登录/.test(document.body.innerText || ''),
  }
})()`

/** 签到页读数。 */
export interface CheckinPageState {
  url: string
  title: string
  nodeCount: number
  frameCount: number
  hasCard: boolean
  cardText: string | null
  hasButton: boolean
  buttonText: string | null
  buttonDisabled: boolean | null
  hasRewardedMark: boolean
  points: number[]
  signedWords: boolean
  loginWords: boolean
}

/** 依据页面快照判定状态（逐个分支照抄上游）。 */
export function classifyCheckinState(state: Pick<CheckinPageState,
  'hasCard' | 'loginWords' | 'hasButton' | 'buttonText' | 'buttonDisabled' | 'hasRewardedMark' | 'signedWords'
>): DoubaoCheckinState {
  if (!state.hasCard) {
    if (state.loginWords) return 'not_logged_in'
    return 'no_card'
  }
  if (state.hasButton && state.buttonText !== null
    && state.buttonText.includes(CHECKIN_ANCHORS.signinButtonText)
    && state.buttonDisabled !== true) {
    return 'pending'
  }
  if (state.hasRewardedMark || (!state.hasButton && state.signedWords)) return 'checked_in'
  if (state.hasButton && state.buttonDisabled === true) return 'unknown'
  return 'unknown'
}

/**
 * 定位左下角账号按钮：带菜单、含头像、位于侧栏底部。
 * 不依赖昵称文案，换账号也能命中。（上游原样）
 */
const LOCATE_ACCOUNT_SCRIPT = `(() => {
  const vh = innerHeight
  const footer = [...document.querySelectorAll('button[aria-haspopup="menu"]')].filter((el) => {
    const r = el.getBoundingClientRect()
    return r.width > 100 && r.height > 24 && r.y > vh - 140 && r.y < vh - 2
  })
  if (!footer.length) return null
  const withAvatar = footer.filter((el) => el.querySelector('img'))
  const el = withAvatar[0] || footer.sort((a, b) => b.getBoundingClientRect().y - a.getBoundingClientRect().y)[0]
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  const r = el.getBoundingClientRect()
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
})()`

/** 在已打开的菜单里定位签到页入口（文案来自候选列表）。（上游原样 + 候选文案） */
function locateEntryScript(): string {
  return `(() => {
  const entries = ${JSON.stringify(CHECKIN_ENTRY_TEXTS)}
  const menus = [...document.querySelectorAll('[role="menu"]')].filter((m) => {
    const r = m.getBoundingClientRect()
    return r.width > 20 && r.height > 20
  })
  for (const wanted of entries) {
    for (const menu of menus) {
      if (!(menu.innerText || '').includes(wanted)) continue
      const nodes = [...menu.querySelectorAll('*')].filter((el) => (el.textContent || '').trim() === wanted)
      const visible = nodes.filter((el) => {
        const r = el.getBoundingClientRect()
        return r.width > 4 && r.height > 4
      })
      if (!visible.length) continue
      // 取面积最小的那个：最内层的可点节点，避免点到整片菜单容器上
      const el = visible.sort((a, b) => {
        const ra = a.getBoundingClientRect()
        const rb = b.getBoundingClientRect()
        return ra.width * ra.height - rb.width * rb.height
      })[0]
      const r = el.getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2, text: wanted }
    }
  }
  return null
})()`
}

/** 等某个 target 出现。 */
async function waitForTarget(
  port: number,
  match: (target: CdpTarget) => boolean,
  timeoutMs: number,
): Promise<CdpTarget | undefined> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const found = (await listTargets(port)).find(match)
      if (found?.webSocketDebuggerUrl !== undefined) return found
    } catch { /* 端口抖动 */ }
    await new Promise(r => setTimeout(r, 400))
  }
  return undefined
}

/** 读签到页状态（不抛错，失败返回 null）。 */
async function readCheckinState(connection: CdpConnection): Promise<CheckinPageState | null> {
  const value = await evaluateJson(connection, READ_CARD_STATE_SCRIPT).catch(() => null)
  if (value === null || typeof value !== 'object') return null
  return value as CheckinPageState
}

/** 等签到卡片出现或明确状态。 */
async function waitForSigninReady(connection: CdpConnection, timeoutMs: number): Promise<CheckinPageState | null> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const state = await readCheckinState(connection)
    if (state !== null && (state.hasCard || state.loginWords)) return state
    await new Promise(r => setTimeout(r, 400))
  }
  return null
}

export interface DoubaoDesktopCheckinOptions {
  /** true = 真的点签到；false 只读状态（仍需重启，因为要先开调试端口）。 */
  claim?: boolean
  /** 完成后是否把应用恢复成「不带调试端口」的正常实例。默认 true。 */
  restore?: boolean
  /** 点击后等状态收敛的时长。 */
  timeoutMs?: number
  /** 整个流程超时。 */
  totalTimeoutMs?: number
  onProgress?: (message: string) => void
}

/**
 * 通过驱动豆包桌面端完成签到。
 *
 * 流程（照搬上游）：
 *   结束豆包 → 带调试端口重启 → 连主界面 →
 *   点左下角账号按钮 → 点菜单里的签到入口 → 等 `pc/agent-explore` 标签页 →
 *   读签到卡片状态 → 点「立即签到」→ 等状态收敛 / 接口 200 → 报结论
 *
 * 会结束并重启用户正在用的豆包 —— 只应由用户显式触发的路由动作调用。
 */
export async function doubaoCheckinViaDesktop(
  options: DoubaoDesktopCheckinOptions = {},
): Promise<DoubaoCheckinResult> {
  const say = options.onProgress ?? (() => {})
  const settleTimeoutMs = options.timeoutMs ?? 20_000
  const totalMs = options.totalTimeoutMs ?? 180_000
  const deadline = Date.now() + totalMs
  const restore = options.restore !== false

  const base: DoubaoCheckinResult = {
    ok: false,
    state: 'unknown',
    points: null,
    claimed: false,
    pointsBefore: null,
    pointsAfter: null,
    api: null,
  }

  const exe = findDoubaoExe()
  if (exe === undefined) {
    return { ...base, reason: '没找到豆包桌面端。可以用环境变量 DSH_DOUBAO_EXE 指定 Doubao.exe 的完整路径。' }
  }

  const wasRunning = doubaoRunning()
  say(`豆包桌面端：${exe}`)
  say(`原本${wasRunning ? '在运行，将先结束它' : '未运行'}…`)

  const port = await freePort()
  let launched = false
  let chatConnection: CdpConnection | undefined
  let pageConnection: CdpConnection | undefined

  try {
    await stopDoubao()
    say(`带调试端口 ${port} 重启豆包…`)
    spawn(exe, [`--remote-debugging-port=${port}`], { detached: true, stdio: 'ignore' }).unref()
    launched = true

    /** 1) 主界面就绪 */
    const mainTarget = await waitForTarget(
      port,
      t => (t.url ?? '').includes('doubao-chat/chat') && typeof t.webSocketDebuggerUrl === 'string',
      45_000,
    )
    if (mainTarget?.webSocketDebuggerUrl === undefined) {
      throw new Error('等不到豆包主界面（应用可能没能启动，或调试端口没开）')
    }

    /**
     * 2) 确保签到页开着。
     *
     * 先看有没有现成的 `pc/agent-explore` 标签页；没有就走 UI 打开。
     * （上游 `ensureSigninPage` 同一条判断顺序）
     */
    let pageTarget = (await listTargets(port).catch(() => []))
      .find(t => (t.url ?? '').includes(CHECKIN_ANCHORS.pageUrl))
    if (pageTarget?.webSocketDebuggerUrl === undefined) {
      say('通过账号菜单打开签到页…')
      chatConnection = await connect(mainTarget.webSocketDebuggerUrl)
      await chatConnection.command('Runtime.enable', {})

      /** 菜单可能已经开着（用户或上一次操作留下的），先用现成的 */
      let opened = false
      for (let attempt = 0; attempt < 3 && !opened; attempt++) {
        let entryPoint = await evaluateJson(chatConnection, locateEntryScript())
          .catch(() => null) as { x: number, y: number, text: string } | null

        if (entryPoint === null) {
          /** 冷启动渲染慢，先等账号按钮出现 */
          let accountPoint: { x: number, y: number } | null = null
          const readyDeadline = Math.min(deadline, Date.now() + 25_000)
          while (Date.now() < readyDeadline && accountPoint === null) {
            accountPoint = await evaluateJson(chatConnection, LOCATE_ACCOUNT_SCRIPT)
              .catch(() => null) as { x: number, y: number } | null
            if (accountPoint === null) await new Promise(r => setTimeout(r, 500))
          }
          if (accountPoint === null) throw new Error('没找到左下角账号按钮（主界面可能还没渲染完）')
          await clickPoint(chatConnection, accountPoint)
          say('已点开账号菜单')

          for (let i = 0; i < 12 && entryPoint === null; i++) {
            await new Promise(r => setTimeout(r, 300))
            entryPoint = await evaluateJson(chatConnection, locateEntryScript())
              .catch(() => null) as { x: number, y: number, text: string } | null
          }
        }
        if (entryPoint !== null) {
          await clickPoint(chatConnection, entryPoint)
          say(`已点击「${entryPoint.text}」`)
          opened = true
        } else {
          say('菜单里还没看到签到入口，重试…')
          await new Promise(r => setTimeout(r, 400))
        }
      }
      if (!opened) {
        throw new Error(
          `账号菜单里没找到签到入口（试过：${CHECKIN_ENTRY_TEXTS.join(' / ')}）。`
          + '客户端版本可能改了这个入口的文案。',
        )
      }

      pageTarget = await waitForTarget(
        port,
        t => (t.url ?? '').includes(CHECKIN_ANCHORS.pageUrl),
        30_000,
      )
      if (pageTarget?.webSocketDebuggerUrl === undefined) {
        throw new Error('签到页没有打开（没等到 pc/agent-explore 标签页）')
      }
    }

    /** 3) 连签到页 */
    pageConnection = await connect(pageTarget.webSocketDebuggerUrl)
    await pageConnection.command('Runtime.enable', {})
    await pageConnection.command('Network.enable', { maxPostDataSize: 200_000 })

    /** 捕获签到接口的旁证（不构造请求，只观察客户端自己发的） */
    const apiRef: { hit: DoubaoCheckinResult['api'] } = { hit: null }
    let checkinStatus: number | null = null
    pageConnection.on('Network.responseReceived', (params) => {
      const response = params['response'] as { status?: unknown, url?: unknown } | undefined
      const url = typeof response?.url === 'string' ? response.url : ''
      if (!url.includes(CHECKIN_ANCHORS.checkinApi)) return
      checkinStatus = typeof response?.status === 'number' ? response.status : null
      apiRef.hit = { status: checkinStatus ?? 0, code: null, msg: null }
    })

    say('读签到卡片…')
    const before = await waitForSigninReady(pageConnection, Math.min(deadline, Date.now() + 20_000))
    if (before === null) {
      throw new Error('签到页没有渲染出签到卡片（页面可能加载失败）')
    }
    const stateBefore = classifyCheckinState(before)
    const pointsBefore = before.points[0] ?? null
    base.points = pointsBefore
    base.pointsBefore = pointsBefore
    say(`签到前：${stateBefore}（额度 ${pointsBefore ?? '?'}）`)

    /** 首次成功读到卡片时把 DOM 落盘，方便以后核对选择器是否仍成立 */
    try {
      const html = await evaluateJson(pageConnection, `(() => {
        const card = document.querySelector(${JSON.stringify(CHECKIN_ANCHORS.signinCard)})
        return card ? card.outerHTML.slice(0, 60000) : ''
      })()`)
      if (typeof html === 'string' && html !== '') {
        writeFileSync(
          checkinPopupDumpPath(),
          `<!-- ${new Date().toISOString()} state=${stateBefore} -->\n${html}\n`,
          'utf8',
        )
        say(`已保存签到卡片 DOM：${checkinPopupDumpPath()}`)
      }
    } catch { /* 取证失败不影响签到 */ }

    const snapshot = {
      title: before.title,
      url: before.url,
      text: before.cardText ?? '',
    }

    if (stateBefore === 'checked_in') {
      return { ...base, ok: true, state: 'checked_in', pointsAfter: pointsBefore, page: snapshot }
    }
    if (stateBefore === 'not_logged_in') {
      return { ...base, ok: false, state: 'not_logged_in', reason: '客户端未登录，请先登录豆包后再执行签到', page: snapshot }
    }
    if (stateBefore === 'no_card') {
      return {
        ...base,
        ok: false,
        state: 'no_card',
        reason: `页面上没有找到「每日签到」卡片（${CHECKIN_ANCHORS.signinCard}）：可能页面未加载完成，或活动未开放。`,
        page: snapshot,
      }
    }
    if (stateBefore !== 'pending') {
      return {
        ...base,
        ok: false,
        state: stateBefore,
        reason: `签到状态无法判定（button=${String(before.hasButton)}, rewarded=${String(before.hasRewardedMark)}）`,
        page: snapshot,
      }
    }
    if (options.claim !== true) return { ...base, ok: true, state: 'pending', page: snapshot }

    /** 4) 点「立即签到」——点之前重新取一次坐标（上游同一条防护） */
    const point = await evaluateJson(pageConnection, `(() => {
      const card = document.querySelector(${JSON.stringify(CHECKIN_ANCHORS.signinCard)})
      const button = card && card.querySelector('button')
      if (!button) return null
      button.scrollIntoView({ block: 'center', inline: 'center' })
      const r = button.getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    })()`).catch(() => null) as { x: number, y: number } | null
    if (point === null) {
      return {
        ...base,
        ok: false,
        state: 'unknown',
        reason: '「立即签到」按钮已消失，可能状态刚刚变化',
        page: snapshot,
      }
    }
    say(`点击「立即签到」（${Math.round(point.x)}, ${Math.round(point.y)}）…`)
    await clickPoint(pageConnection, point)

    /** 5) 等状态收敛 */
    const settleDeadline = Math.min(deadline, Date.now() + settleTimeoutMs)
    let after = before
    let finalState: DoubaoCheckinState = 'pending'
    while (Date.now() < settleDeadline) {
      await new Promise(r => setTimeout(r, 400))
      const next = await readCheckinState(pageConnection)
      if (next === null) continue
      after = next
      finalState = classifyCheckinState(after)
      if (finalState !== 'pending' && finalState !== 'unknown') break
    }
    // 再等一拍让接口返回体与额度刷新落地
    await new Promise(r => setTimeout(r, 600))
    const settled = await readCheckinState(pageConnection)
    if (settled !== null) after = settled
    const pointsAfter = after.points[0] ?? null

    if (finalState === 'checked_in' || classifyCheckinState(after) === 'checked_in') {
      return {
        ...base,
        ok: true,
        state: 'checked_in',
        claimed: true,
        pointsAfter,
        api: apiRef.hit,
        page: { title: after.title, url: after.url, text: after.cardText ?? '' },
      }
    }
    // 接口成功但 UI 未收敛：如实报告，不假装成功
    if (checkinStatus === 200) {
      return {
        ...base,
        ok: true,
        state: 'checked_in',
        claimed: true,
        pointsAfter,
        api: apiRef.hit,
        reason: '签到接口返回成功，但页面状态未刷新，请打开签到页确认',
        page: { title: after.title, url: after.url, text: after.cardText ?? '' },
      }
    }
    const apiText = checkinStatus !== null ? `，签到接口 HTTP ${String(checkinStatus)}` : '，未捕获到签到接口请求'
    return {
      ...base,
      ok: false,
      state: finalState,
      claimed: true,
      pointsAfter,
      api: apiRef.hit,
      reason: `点击后签到状态未变为已签到（当前判定：${finalState}${apiText}）`,
      page: { title: after.title, url: after.url, text: after.cardText ?? '' },
    }
  } catch (error: unknown) {
    return {
      ...base,
      ok: false,
      reason: error instanceof Error ? error.message : String(error),
    }
  } finally {
    pageConnection?.close()
    chatConnection?.close()
    // 恢复成「不带调试端口」的普通实例：把一个开着调试端口的登录态应用留在
    // 用户机器上不是我们该做的事。
    if (launched && restore) {
      say('恢复豆包为普通实例（不带调试端口）…')
      await stopDoubao()
      try {
        spawn(exe, [], { detached: true, stdio: 'ignore' }).unref()
      } catch { /* 起不来说明用户自己会再点开 */ }
    } else if (launched) {
      say('豆包保持带调试端口运行（restore=false）。')
    }
  }
}
