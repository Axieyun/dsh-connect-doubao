/**
 * Read-only HTTP view of the Doubao quota, for the plugin UI card.
 *
 * Reached at `/plugins/dsh-connect-doubao-pro/quota` on the Harness web server.
 *
 * SECURITY: this response is a NUMBER VIEW, never a credential view. It
 * contains plan name, two percentage windows and their reset instants — no
 * cookie, no token, no account id, no email or phone. The handler builds its
 * payload from an explicit allow-list rather than serialising anything the
 * upstream returned, so a future field added to the quota endpoint cannot leak
 * into the browser by accident.
 *
 * @module dsh-connect-doubao/status
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { fetchQuota, findWindow, millisUntilReset, invalidateQuotaCache, type QuotaWindow } from './doubao-quota.ts'
import {
  describeProfileLocation,
  invalidateCredentialCache,
  loadDoubaoCredentials,
  saveBrowserCredentials,
} from './doubao-auth.ts'
import { browserLogin } from './doubao-auth-browser.ts'
import { doubaoCatalogEntries, type DoubaoModelInfo } from './doubao-catalog.ts'
import { invalidateDiscovery } from './doubao-discovery.ts'
import { invalidateRenewals, fetchAccountDisplayName, probeAccount } from './doubao-upstream.ts'
import type { DoubaoCatalogEntry } from './doubao-catalog.ts'
import type { DoubaoStatsView } from './doubao-stats.ts'
import {
  currentAccount,
  setActiveAccount,
  setManualOrder,
  currentManualOrder,
  nextCandidate,
  forgetAccount,
} from './doubao-pool-runtime.ts'
import { applyManualOrder } from './doubao-order.ts'
import { readPoolProbes, writePoolProbes } from './doubao-pool-store.ts'
import { deviceFor, deviceStatus, setDeviceOverride, type DoubaoDeviceSaltState } from './doubao-device.ts'
import { doubaoCheckinViaDesktop } from './doubao-checkin.ts'
import type { DoubaoPoolProbe } from './doubao-pool.ts'
import {
  readAccountRoster,
  upsertAccount,
  removeAccount,
  newAccountId,
  DEFAULT_ACCOUNT_ID,
} from './doubao-accounts.ts'

/** Route path, relative to the plugin mount point. */
export const DOUBAO_QUOTA_PATH = '/plugins/dsh-connect-doubao-pro/quota'

/** Route serving the model checklist's catalog. */
export const DOUBAO_CATALOG_PATH = '/plugins/dsh-connect-doubao-pro/catalog'

/** Route serving live runtime session & token usage statistics. */
export const DOUBAO_STATS_PATH = '/plugins/dsh-connect-doubao-pro/stats'

/** Route serving the account pool (list / select / add / remove / failover). */
export const DOUBAO_POOL_PATH = '/plugins/dsh-connect-doubao-pro/pool'

/**
 * Route serving per-account credit balances for the composer readout panel.
 *
 * 与 `DOUBAO_QUOTA_PATH` 的区别：那个读「当前账号」的 5 分钟缓存；这个按账号
 * 逐个读，供输入框读数面板的表格用。刻意**只在面板打开时**被调用 ——
 * 每账号一次上游请求，没人看着的表格不该付这个钱（workbuddy 的原始设计）。
 */
export const DOUBAO_CREDITS_PATH = '/plugins/dsh-connect-doubao-pro/credits'

/** Hostnames an inbound browser request may come from. */
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

/**
 * A browser-sent Origin must be loopback. A page on an attacker origin that
 * can reach the Harness server must not be able to read the user's quota.
 */
function loopbackOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin
  // Absent Origin is the NORMAL case for this card: it fetches its own host
  // same-origin, and a same-origin request carries no Origin header. Trusting
  // that absence is why the other two checks below exist — a remote page can
  // open a same-origin-looking request only if the Host lies (DNS rebinding),
  // and a browser always labels that attempt cross-site.
  if (origin === undefined || origin.trim() === '') return true
  try {
    const { hostname } = new URL(origin)
    return LOOPBACK_HOSTS.has(hostname) || hostname === '::1'
  } catch {
    return false
  }
}

/**
 * Header every write must carry.
 *
 * Not a secret — a marker whose only job is to make the request non-simple.
 * A cross-origin page cannot attach a custom header without a CORS preflight,
 * and these routes never approve one, so a hostile tab can no longer flip
 * the model switches or start a sign-in window even though it can reach the port.
 */
export const WRITE_HEADER = 'x-dsh-doubao-write'

/** Host header must be loopback: a rebound name still sends its own Host. */
function loopbackHostHeader(req: IncomingMessage): boolean {
  const host = req.headers.host
  if (host === undefined || host.trim() === '') return false
  try {
    const { hostname } = new URL(`http://${host}`)
    return LOOPBACK_HOSTS.has(hostname) || hostname === '::1'
  } catch {
    return false
  }
}

/**
 * One gate for all four routes.
 *
 * Order matters: cheap header checks first, so a rejected request never reaches
 * the filesystem or the credential store.
 */
function guard(req: IncomingMessage, res: ServerResponse, options: { write?: boolean } = {}): boolean {
  if (!loopbackHostHeader(req)) {
    json(res, 403, { error: 'host-not-loopback' })
    return false
  }
  // Set by every current browser; absent for curl and for the CLI doctor, which
  // are on this machine by construction.
  if (req.headers['sec-fetch-site'] === 'cross-site') {
    json(res, 403, { error: 'origin-not-trusted' })
    return false
  }
  if (!loopbackOrigin(req)) {
    json(res, 403, { error: 'origin-not-trusted' })
    return false
  }
  if (options.write === true && req.headers[WRITE_HEADER] === undefined) {
    json(res, 403, { error: 'missing-write-header' })
    return false
  }
  return true
}

function json(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  res.end(body)
}

/**
 * Strip anything that could carry a secret or personal data out of an error.
 * Upstream messages are quoted into the payload, so they are truncated and
 * only the class is preserved.
 */
function safeMessage(error: unknown): string {
  const message = (error as Error)?.message ?? 'unknown error'
  return message.slice(0, 200)
}

/**
 * One window as the card sees it.
 *
 * `resetsAt`/`resetsInMs` are null when Doubao sent no timestamps: a made-up
 * countdown is worse than an honest "unknown", because the user plans around it.
 */
export interface QuotaWindowView {
  usedPercent: number
  remainingPercent: number
  resetsAt: number | null
  resetsInMs: number | null
  /** Server-provided group name, e.g. 「活动赠送额度」. */
  label: string | null
  /** True when the window only starts counting on first use. */
  startsOnUse: boolean
  /** Raw amounts, when the plan reports them instead of a percentage. */
  usedAmount: number | null
  totalAmount: number | null
}

export interface DoubaoQuotaView {
  ok: boolean
  profile: string
  plan: string | null
  exhausted: boolean
  windows: {
    /**
     * The main allowance: package credits (`window_type: 4`).
     *
     * Since Doubao retired the rolling 5-hour/week windows this is the
     * only window the account is actually billed against, so the card
     * leads with it. Null when the plan reports neither shape.
     */
    package: QuotaWindowView | null
    /** Retired 5-hour window; only an older payload still reports it. */
    fiveHour: QuotaWindowView | null
    /** Retired weekly window; only an older payload still reports it. */
    weekly: QuotaWindowView | null
    /** Promotional grants ("活动赠送额度"); usually zero or one. */
    incentive: QuotaWindowView[]
  }
  /**
   * Remaining credits summed over every window that reports amounts.
   *
   * This is the headline number the app shows (「可用额度 10,060」): the
   * package balance plus the bonus balance. Null when no window reports
   * amounts at all — a percentage-only plan must not be shown as "0".
   */
  available: number | null
  fetchedAt: number
  error: string | null
}

/**
 * Build the quota view.
 *
 * An allow-list on purpose: every field here is a number or a plan name chosen
 * by this function, never a passthrough of the upstream payload.
 */
/** Map one window into the card's shape; `undefined` means "not reported". */
function viewOf(window: QuotaWindow | undefined): QuotaWindowView | null {
  if (window === undefined) return null
  const unknown = window.resetUnknown === true
  return {
    usedPercent: window.usedPercent,
    remainingPercent: window.remainingPercent,
    resetsAt: unknown ? null : window.resetsAt,
    resetsInMs: unknown ? null : millisUntilReset(window),
    label: window.label ?? null,
    startsOnUse: window.startsOnUse === true,
    usedAmount: window.usedAmount ?? null,
    totalAmount: window.totalAmount ?? null,
  }
}

/**
 * Sum what is left across every window that reports BOTH amounts.
 *
 * Windows are disjoint entitlements (a package balance and a bonus
 * balance), so the ceiling is their sum. A window that reports only a
 * percentage contributes nothing rather than a guess: a made-up number
 * next to real credits is worse than a partial total.
 */
function remainingTotal(quota: { windows: QuotaWindow[] }): number | null {
  let total = 0
  let saw = false
  for (const window of quota.windows) {
    if (window.usedAmount === undefined || window.totalAmount === undefined) continue
    total += Math.max(0, window.totalAmount - window.usedAmount)
    saw = true
  }
  return saw ? total : null
}

const PROFILE_LOCATION_TTL_MS = 5 * 60 * 1000
let cachedProfile: { at: number; value: string } | undefined

function cachedProfileLocation(): string {
  const now = Date.now()
  if (cachedProfile !== undefined && now - cachedProfile.at < PROFILE_LOCATION_TTL_MS) {
    return cachedProfile.value
  }
  const value = describeProfileLocation()
  cachedProfile = { at: now, value }
  return value
}

export async function doubaoQuotaView(options: { force?: boolean } = {}): Promise<DoubaoQuotaView> {
  const quota = await fetchQuota(options.force === true ? { force: true } : {})
  const fiveHour = findWindow(quota, 'five_hour')
  const weekly = findWindow(quota, 'weekly')
  return {
    ok: quota.error === undefined,
    profile: cachedProfileLocation(),
    plan: quota.plan ?? null,
    exhausted: quota.exhausted,
    windows: {
      package: viewOf(findWindow(quota, 'package')),
      fiveHour: viewOf(fiveHour),
      weekly: viewOf(weekly),
      incentive: quota.windows
        .filter((window) => window.type === 'incentive')
        .map((window) => viewOf(window))
        .filter((window): window is QuotaWindowView => window !== null),
    },
    available: remainingTotal(quota),
    fetchedAt: quota.fetchedAt,
    error: quota.error ?? null,
  }
}

/** Minimal shape of the `webServer` service this route needs. */
export interface WebServerLike {
  register(route: {
    kind: 'exact'
    path: string
    handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
  }): () => void
}

/** Route the card writes settings through. */
export const DOUBAO_SAVE_PATH = '/plugins/dsh-connect-doubao-pro/__save'

/**
 * Minimal shape of the `settings` service the presentation claim needs.
 *
 * Kept because the entry id is read from it elsewhere, but it is NOT a write
 * path for this plugin: `mutate` fails with
 * `No configurable plugin entry "dsh-connect-doubao"` because the plugin's
 * fiber never reaches ACTIVE on DSH 0.2.1, so the host never attaches
 * `runtime.Config` and `describe()` omits the namespace entirely. Every write
 * through the host has therefore always been dropped — see
 * `src/doubao-store.ts` for the file that replaced it.
 */
export interface SettingsLike {
  describe(): Array<{ ns: string; value?: unknown }>
  mutate(ns: string, ops: Array<{ op: 'set'; path: string[]; value: unknown }>, revision?: unknown): Promise<unknown>
}

/**
 * The ONLY fields this route will write.
 *
 * A closed allow-list, not a schema derivation: deriving it would let a future
 * schema addition quietly widen what the browser can write. Both entries are
 * switches the user could already set by hand in `cordis.patch.yml`.
 *
 * `profileDir` used to be here for the card's folder picker. That picker is gone
 * with the client-cookie path, and a field with no writer only invites a
 * half-applied change: it would land on disk but reach nothing until a restart.
 *
 * ⚠️ 加一个可写字段时**必须同时**加进这里 —— 2026-12-04 就漏了一次：
 * `imageToolEnabled` 加进了 Config schema 和卡片，但这个白名单没跟上，
 * 用户点开关得到 `field must be one of: enabledModelIds, toolEmulation`。
 * 这不是可以靠「记得」解决的，所以 `tests/settings-fields.test.ts` 会拿
 * Config schema 的字段逐个核对：每个字段必须在 WRITABLE_FIELDS 里，
 * 或显式列在 SCHEMA_ONLY_FIELDS 里说明为什么不给浏览器写。
 */
export const WRITABLE_FIELDS = new Set<string>([
  'enabledModelIds',
  'toolEmulation',
  'imageToolEnabled',
  'autoCheckin',
  'autoCheckinAllowRestart',
])

/** Read and parse a JSON request body, bounded. */
async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    // Same ceiling as the shim: settings payloads are a few hundred bytes, so
    // anything large is a mistake or an attack, not a real save.
    if (size > 64 * 1024) throw new Error('body too large')
    chunks.push(buffer)
  }
  if (chunks.length === 0) return undefined
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
}

/**
 * Register the settings READ/WRITE route.
 *
 * Why this exists at all: neither `settingsScope.set()` in the card nor
 * `settings.mutate` in the host can persist this plugin — its fiber never
 * reaches ACTIVE (see {@link SettingsLike}), so the host reports
 * `No configurable plugin entry "dsh-connect-doubao"` and drops the write.
 * This route writes a JSON file the plugin owns instead, which is also the
 * only copy the card can read back.
 *
 * Security posture matches the read routes: loopback Origin only, GET or POST
 * only, a closed allow-list of two switches, no credential in the response.
 */
export function registerDoubaoSaveRoute(
  ctx: { webServer: WebServerLike },
  deps: {
    /** Where the plugin keeps its own settings file. */
    write: (field: string, value: unknown) => void
    /** Read it back, so the card renders what is actually on disk. */
    read: () => unknown
    onApplied?: (field: string, value: unknown) => void
    /**
     * Where the host-settings registration got to. Reported alongside a
     * successful write because it explains WHY this route exists at all: the
     * host namespace is missing and every write through it is dropped.
     */
    diagnostics?: () => unknown
  },
): () => void {
  return ctx.webServer.register({
    kind: 'exact',
    path: DOUBAO_SAVE_PATH,
    handler: async (req, res) => {
      if (req.method !== 'POST' && req.method !== 'GET') {
        json(res, 405, { error: 'method not allowed' })
        return
      }
      if (!guard(req, res, { write: req.method === 'POST' })) return
      // GET is the READ half, and it exists because the injected settings scope
      // cannot see this plugin's file: the card would otherwise render defaults
      // no matter what was saved.
      if (req.method === 'GET') {
        try {
          json(res, 200, { ok: true, value: deps.read() })
        } catch (error: unknown) {
          json(res, 500, { ok: false, error: safeMessage(error) })
        }
        return
      }
      try {
        const body = await readJsonBody(req) as { field?: unknown; value?: unknown } | undefined
        const field = body?.field
        if (typeof field !== 'string' || !WRITABLE_FIELDS.has(field)) {
          json(res, 400, { error: `field must be one of: ${[...WRITABLE_FIELDS].join(', ')}` })
          return
        }
        // Shape-check before touching the file: a wrong type would be written
        // verbatim and then rejected by the schema on the next host start.
        const value = body?.value
        const valid = field === 'enabledModelIds'
          ? Array.isArray(value) && value.every(entry => typeof entry === 'string')
          : typeof value === 'boolean'
        if (!valid) {
          json(res, 400, { error: `invalid value for ${field}` })
          return
        }
        deps.write(field, value)
        deps.onApplied?.(field, value)
        json(res, 200, {
          ok: true,
          value: deps.read(),
          ...(deps.diagnostics === undefined ? {} : { diagnostics: deps.diagnostics() }),
        })
      } catch (error: unknown) {
        json(res, 500, {
          ok: false,
          errorName: (error as Error)?.name ?? 'unknown',
          error: safeMessage(error),
        })
      }
    },
  })
}

/** Register the quota route. Returns a disposer. */
export function registerDoubaoQuotaRoute(
  ctx: { webServer: WebServerLike },
  deps: { onRefresh?: () => void } = {},
): () => void {
  return ctx.webServer.register({
    kind: 'exact',
    path: DOUBAO_QUOTA_PATH,
    handler: async (req, res) => {
      if (req.method !== 'GET' && req.method !== 'POST') {
        json(res, 405, { error: 'method not allowed' })
        return
      }
      if (!guard(req, res, { write: req.method === 'POST' })) return
      // A POST is an explicit user-driven refresh; a GET reads the 5-minute cache.
      const force = req.method === 'POST'
      if (force) {
        invalidateQuotaCache()
        deps.onRefresh?.()
      }
      try {
        json(res, 200, await doubaoQuotaView(force ? { force: true } : {}))
      } catch (error: unknown) {
        json(res, 500, { error: safeMessage(error) })
      }
    },
  })
}

/** The catalog payload `GET {DOUBAO_CATALOG_PATH}` returns. */
export interface DoubaoCatalogView {
  ok: boolean
  models: DoubaoCatalogEntry[]
  error: string | null
}

/**
 * Register the read-only catalog route backing the card's model checklist.
 *
 * Same security posture as the quota route: an allow-list (the static catalog),
 * the same loopback-origin fence, no credential of any kind.
 *
 * `refresh=true` re-reads nothing on purpose — the Doubao catalog is STATIC and
 * cannot be asked upstream which models exist (see `doubao-catalog.ts`). The
 * card's Refresh button therefore re-reads this route, which is the honest
 * behaviour: it refreshes the VIEW, and the card's note tells the user that
 * selection controls picker entries rather than routing.
 */
export function registerDoubaoCatalogRoute(
  ctx: { webServer: WebServerLike },
  deps: {
    modelsProvider?: () => readonly DoubaoModelInfo[]
    refreshModels?: () => Promise<void> | void
    onRefreshed?: () => void
  } = {},
): () => void {
  return ctx.webServer.register({
    kind: 'exact',
    path: DOUBAO_CATALOG_PATH,
    handler: async (req, res) => {
      if (req.method !== 'GET' && req.method !== 'POST') {
        json(res, 405, { error: 'method not allowed' })
        return
      }
      if (!guard(req, res, { write: req.method === 'POST' })) return
      // A POST drops the discovery memo and triggers a live refresh, so the card's
      // 刷新 shows models fetched over HTTP or from updated client caches immediately.
      if (req.method === 'POST') {
        invalidateDiscovery()
        await deps.refreshModels?.()
        deps.onRefreshed?.()
      }
      const models = deps.modelsProvider === undefined ? undefined : deps.modelsProvider()
      const payload: DoubaoCatalogView = { ok: true, models: doubaoCatalogEntries(models), error: null }
      json(res, 200, payload)
    },
  })
}

/* ------------------------------------------------------------------ *
 * Login route
 * ------------------------------------------------------------------ */

/** Route the card reads the session state through, and starts a sign-in on. */
export const DOUBAO_AUTH_PATH = '/plugins/dsh-connect-doubao-pro/auth'

/**
 * The session payload.
 *
 * SECURITY: counts and instants only. No cookie, no token, no account id — the
 * card renders "signed in, expires in N days", which needs nothing else.
 *
 * There is no `mode` field: the plugin has exactly one way in, so a field
 * describing the choice could only ever be one constant for the card to
 * branch on.
 */
export interface DoubaoAuthView {
  ok: boolean
  /** True when a usable session exists. */
  signedIn: boolean
  /** Epoch ms of the server-side session expiry, parsed from `sid_guard`. */
  expiresAt: number | null
  /** Whole days until `expiresAt`, or null when unknown. */
  daysLeft: number | null
  /** Non-secret explanation when `signedIn` is false. */
  detail: string | null
}

/**
 * Read the expiry out of `sid_guard`.
 *
 * Format: `sessionid|issued_epoch|ttl_seconds|"Mon, 07 Dec 2026 ..."`. The
 * 30-day TTL is absolute, not sliding — verified 2026-11-07: hitting the
 * account endpoint leaves this cookie byte-identical, so this instant is the
 * real deadline and the card can count on it.
 */
function authExpiryOf(pairs: Map<string, string>): number | null {
  const raw = pairs.get('sid_guard')
  if (raw === undefined) return null
  // The value can arrive percent-encoded (`%7C` for the separators) depending on
  // who wrote it last, so both forms are normalised — otherwise the card would
  // report "expiry unknown" for a perfectly readable session.
  const guard = raw.replace(/%7C/gi, '|').replace(/%2C/gi, ',').replace(/%3A/gi, ':')
  const parts = guard.split('|')
  if (parts.length < 3) return null
  const issued = Number(parts[1])
  const ttl = Number(parts[2])
  if (!Number.isFinite(issued) || !Number.isFinite(ttl) || issued <= 0) return null
  return (issued + ttl) * 1000
}

/** Build the session view for the card. */
function authView(): DoubaoAuthView {
  const credentials = loadDoubaoCredentials()
  const expiresAt = credentials.ok ? authExpiryOf(credentials.pairs) : null
  return {
    ok: true,
    signedIn: credentials.ok,
    expiresAt,
    daysLeft: expiresAt === null ? null : Math.max(0, Math.round((expiresAt - Date.now()) / 86_400_000)),
    detail: credentials.ok ? null : (credentials.reason ?? null),
  }
}

/**
 * Register the session route.
 *
 * GET reads the state. POST accepts exactly `{"action":"login"}` and runs the
 * browser sign-in — nothing else, because a body that merely fails to parse
 * must not be read as "log in": a typo would open a sign-in window.
 *
 * POST is a WRITE (it replaces the sealed session), so it requires the same
 * `x-dsh-doubao-write` header as every other write on this plugin — a hostile
 * tab must not be able to make the user's browser open a sign-in window.
 *
 * The login is long-running on purpose: a Chromium window stays open until the
 * user finishes the scan. The request is held open rather than polled so a
 * failure has exactly one place to be reported.
 */
export function registerDoubaoAuthRoute(
  ctx: { webServer: WebServerLike },
  deps: { onSignedIn?: () => void } = {},
): () => void {
  return ctx.webServer.register({
    kind: 'exact',
    path: DOUBAO_AUTH_PATH,
    handler: async (req, res) => {
      if (req.method !== 'GET' && req.method !== 'POST') {
        json(res, 405, { error: 'method not allowed' })
        return
      }
      if (!guard(req, res, { write: req.method === 'POST' })) return

      if (req.method === 'GET') {
        try {
          json(res, 200, authView())
        } catch (error: unknown) {
          json(res, 200, {
            ok: false, signedIn: false, expiresAt: null,
            daysLeft: null, detail: safeMessage(error),
          } satisfies DoubaoAuthView)
        }
        return
      }

      let body: unknown
      try {
        body = await readJsonBody(req)
      } catch (error: unknown) {
        json(res, 400, { error: safeMessage(error) })
        return
      }
      const payload = (body ?? {}) as { action?: unknown; accountId?: unknown }
      if (payload.action !== 'login') {
        json(res, 400, { error: 'action must be "login"' })
        return
      }
      // 账户池：登录到指定账号槽位（缺省 = default，向后兼容）。
      const accountId = typeof payload.accountId === 'string' && payload.accountId.trim() !== ''
        ? payload.accountId.trim()
        : 'default'

      let result
      try {
        result = await browserLogin(accountId === 'default' ? {} : { accountId })
      } catch (error: unknown) {
        json(res, 200, { ...authView(), signedIn: false, detail: safeMessage(error) } satisfies DoubaoAuthView)
        return
      }
      if (result.ok !== true || result.pairs === undefined) {
        json(res, 200, {
          ...authView(), signedIn: false,
          detail: result.reason ?? '浏览器登录未完成',
        } satisfies DoubaoAuthView)
        return
      }
      try {
        saveBrowserCredentials(result.pairs, accountId)
        // The scan may have landed on a different account than the rejected
        // session it replaces, so every derived read is stale the moment it lands.
        invalidateCredentialCache(accountId)
        invalidateRenewals()
        invalidateQuotaCache()
        invalidateDiscovery()
        deps.onSignedIn?.()
        json(res, 200, authView())
      } catch (error: unknown) {
        json(res, 200, {
          ...authView(), signedIn: false,
          detail: `登录成功但凭据保存失败：${safeMessage(error)}`,
        } satisfies DoubaoAuthView)
      }
    },
  })
}

/**
 * Register the runtime session & token usage statistics route.
 *
 * GET returns aggregate counts, per-model breakdown, opaque session summaries,
 * and last-turn telemetry (including upstream `context_window_usage` when
 * reported). POST `{"action":"reset"}` clears accumulated counters.
 */
export function registerDoubaoStatsRoute(
  ctx: { webServer: WebServerLike },
  deps: {
    read: () => DoubaoStatsView
    reset?: () => void
  },
): () => void {
  return ctx.webServer.register({
    kind: 'exact',
    path: DOUBAO_STATS_PATH,
    handler: async (req, res) => {
      if (req.method !== 'GET' && req.method !== 'POST') {
        json(res, 405, { error: 'method not allowed' })
        return
      }
      if (!guard(req, res, { write: req.method === 'POST' })) return

      if (req.method === 'GET') {
        try {
          json(res, 200, deps.read())
        } catch (error: unknown) {
          json(res, 500, { ok: false, error: safeMessage(error) })
        }
        return
      }

      let body: unknown
      try {
        body = await readJsonBody(req)
      } catch (error: unknown) {
        json(res, 400, { error: safeMessage(error) })
        return
      }
      const payload = (body ?? {}) as { action?: unknown }
      if (payload.action !== 'reset') {
        json(res, 400, { error: 'action must be "reset"' })
        return
      }
      try {
        deps.reset?.()
        json(res, 200, deps.read())
      } catch (error: unknown) {
        json(res, 500, { ok: false, error: safeMessage(error) })
      }
    },
  })
}

/**
 * The account pool view for the UI card.
 *
 * SECURITY: never a credential view — no cookie, no token, no email/phone.
 * Account ids are opaque local strings; probes carry outcome + cooldown + a
 * truncated message, nothing that could be replayed upstream.
 */
export interface DoubaoPoolView {
  accounts: Array<{
    id: string
    accountName: string
    default: boolean
    active: boolean
    excludedBy: string | null
    recoversInMs: number | null
    outcome: string | null
    message: string | null
    /** 该账号当前生效的 device_id（16 位数字）。 */
    deviceId: string
    /** 设备值从哪来：派生 / 手工指定 / 盐不可用时的兜底。 */
    deviceSource: 'derived' | 'manual' | 'fallback'
  }>
  activeAccountId: string | null
  /** 已保存的手动顺序（账号 id），前端拖拽据此算出新顺序。 */
  manualOrder?: string[]
  /** 本机盐的状态：`unreadable`/`unwritable` 时界面要说明为什么是兜底值。 */
  deviceSaltState?: DoubaoDeviceSaltState
}

function poolView(): DoubaoPoolView {
  const probes = readPoolProbes()
  const active = currentAccount()
  const now = Date.now()
  // 按用户的手动顺序排列，并把该顺序一起返回：
  //   - 与 rankPool 用同一份 manualOrder，避免「池卡一个顺序、选号另一个顺序」
  //     （workbuddy 踩过的坑：用户排完序，另一处视图仍按 Host 顺序显示）
  //   - 前端拖拽需要知道「当前已保存的顺序」才能算出新顺序
  const manualOrder = currentManualOrder()
  const ordered = applyManualOrder(readAccountRoster(), manualOrder)
  const accounts = ordered.map(account => {
    const probe = probes[account.id]
    const excludedBy = probe === undefined ? null : probe.outcome
    const recoversInMs = probe?.retryAtMs !== undefined
      ? Math.max(0, probe.retryAtMs - now)
      : null
    // 每行的 device_id 与来源一起返回：齿轮里要显示「当前值」，而
    // `fallback` 时界面必须能区别于「派生出来的正常值」。
    const device = deviceFor(account.id)
    return {
      id: account.id,
      accountName: account.accountName,
      default: account.default === true,
      active: active?.id === account.id,
      excludedBy,
      recoversInMs,
      outcome: probe?.outcome ?? null,
      message: probe?.message?.slice(0, 200) ?? null,
      deviceId: device.deviceId,
      deviceSource: device.source,
    }
  })
  return {
    accounts,
    activeAccountId: active?.id ?? null,
    manualOrder,
    deviceSaltState: deviceStatus().saltState,
  }
}

/**
 * Account-pool route: GET lists the pool, POST performs one batch action.
 *
 * POST actions (all idempotent, all require the write header):
 *   - `{ action: 'select', accountId }`   → 手动选号
 *   - `{ action: 'auto' }`                → 回到自动选号
 *   - `{ action: 'add' }`                 → 新增一个空账号槽位（返回新 id）
 *   - `{ action: 'remove', accountId }`   → 移除账号
 *   - `{ action: 'order', accountIds }`   → 设置手动顺序
 *   - `{ action: 'failover' }`            → 立即换下一个候选（诊断用）
 */
export function registerDoubaoPoolRoute(
  ctx: { webServer: WebServerLike },
  deps: { onChanged?: () => void } = {},
): () => void {
  return ctx.webServer.register({
    kind: 'exact',
    path: DOUBAO_POOL_PATH,
    handler: async (req, res) => {
      if (req.method !== 'GET' && req.method !== 'POST') {
        json(res, 405, { error: 'method not allowed' })
        return
      }
      if (!guard(req, res, { write: req.method === 'POST' })) return

      if (req.method === 'GET') {
        try {
          json(res, 200, poolView())
        } catch (error: unknown) {
          json(res, 500, { ok: false, error: safeMessage(error) })
        }
        return
      }

      let body: unknown
      try {
        body = await readJsonBody(req)
      } catch (error: unknown) {
        json(res, 400, { error: safeMessage(error) })
        return
      }
      const payload = (body ?? {}) as {
        action?: unknown
        accountId?: unknown
        accountIds?: unknown
        deviceId?: unknown
        claim?: unknown
        restore?: unknown
      }
      const accountId = typeof payload.accountId === 'string' ? payload.accountId : undefined
      try {
        switch (payload.action) {
          case 'select': {
            if (accountId === undefined) { json(res, 400, { error: 'accountId required' }); return }
            setActiveAccount(accountId)
            break
          }
          case 'auto': {
            setActiveAccount(undefined)
            break
          }
          case 'add': {
            // 添加账号 = 真的扫码登录一个新号，而不是只建一个空槽位。
            //
            // 之前的实现在这里只 `upsertAccount` 建了个空壳就返回，从未调用
            // `browserLogin`，于是界面上出现一个永远「未测试」、实际没有任何
            // 登录态的账号 —— 多账号在功能上根本不成立。这里改成完整流程：
            //   1. 在独立 browser profile 里开扫码窗口（accountId 隔离 profile）
            //   2. 扫码成功 → 保存该账号的 dpapi 登录态
            //   3. 写入账号清单 + 设为激活
            //   4. 失败 → 不写清单，如实回报原因
            const id = newAccountId()
            let loginResult
            try {
              loginResult = await browserLogin({ accountId: id })
            } catch (error: unknown) {
              json(res, 200, { ...poolView(), error: `扫码登录失败：${safeMessage(error)}` })
              return
            }
            if (loginResult.ok !== true || loginResult.pairs === undefined) {
              json(res, 200, {
                ...poolView(),
                error: loginResult.reason ?? '扫码登录未完成',
              })
              return
            }
            try {
              saveBrowserCredentials(loginResult.pairs, id)
            } catch (error: unknown) {
              json(res, 200, { ...poolView(), error: `登录成功但凭据保存失败：${safeMessage(error)}` })
              return
            }
            invalidateCredentialCache(id)
            invalidateRenewals()
            invalidateQuotaCache()
            invalidateDiscovery()
            // 用豆包账号的真实昵称命名，而不是 `账号 ab12` 这种 id 片段 ——
            // 否则用户根本分不清列表里哪个号是哪个。拿不到昵称时回退到 id 片段。
            const fresh = loadDoubaoCredentials({ accountId: id, force: true })
            const displayName = await fetchAccountDisplayName(fresh)
            upsertAccount({
              id,
              accountName: displayName ?? `账号 ${id.slice(-4)}`,
            })
            setActiveAccount(id)
            json(res, 200, { ...poolView(), addedId: id })
            deps.onChanged?.()
            return
          }
          case 'remove': {
            if (accountId === undefined || accountId === DEFAULT_ACCOUNT_ID) {
              json(res, 400, { error: 'cannot remove the default account' })
              return
            }
            removeAccount(accountId)
            forgetAccount(accountId)
            break
          }
          case 'test-all': {
            // 批量测试：逐个账号打只读的账号信息接口，把结果写进 probe store。
            //
            // 对标 workbuddy 的「测试」按钮。为什么必须有：账户池的排序与选号
            // 全靠 probe，而 probe 原本只在**真实请求失败**时才写 —— 用户装了
            // 三个号，在第一个号跑通之前，另外两个永远是「未测试」，排序等于
            // 瞎猜。
            //
            // 用 probeAccount（/passport/account/info/v2，只读、不消耗推理额度），
            // 失败也记录 —— 记的不是「账号好坏」而是「这次能不能用」。
            const startedAt = Date.now()
            const updates: Record<string, DoubaoPoolProbe> = {}
            for (const account of readAccountRoster()) {
              const cred = loadDoubaoCredentials({ accountId: account.id, force: true })
              const result = await probeAccount(cred)
              updates[account.id] = {
                outcome: result.ok ? 'ok' : (cred.ok ? 'upstream' : 'session-dead'),
                atMs: Date.now(),
                source: 'test-batch',
                accountName: account.accountName,
                ...(result.ok ? {} : { message: result.detail.slice(0, 200) }),
              }
            }
            if (Object.keys(updates).length > 0) writePoolProbes(updates)
            json(res, 200, { ...poolView(), testedAt: Date.now() - startedAt })
            deps.onChanged?.()
            return
          }
          case 'test-one': {
            if (accountId === undefined) { json(res, 400, { error: 'accountId required' }); return }
            const cred = loadDoubaoCredentials({ accountId, force: true })
            const result = await probeAccount(cred)
            writePoolProbes({
              [accountId]: {
                outcome: result.ok ? 'ok' : (cred.ok ? 'upstream' : 'session-dead'),
                atMs: Date.now(),
                source: 'test-batch',
                ...(result.ok ? {} : { message: result.detail.slice(0, 200) }),
              },
            })
            break
          }
          case 'rename': {
            // 把一个已有账号的显示名刷新成豆包账号的真实昵称。
            // 用于：早期版本用 `账号 ab12` 建的账号，或用户在豆包那边改了昵称。
            if (accountId === undefined) { json(res, 400, { error: 'accountId required' }); return }
            const cred = loadDoubaoCredentials({ accountId, force: true })
            const realName = await fetchAccountDisplayName(cred)
            if (realName === undefined) {
              json(res, 200, { ...poolView(), error: '拿不到该账号的昵称（登录态可能已失效，请重新登录）' })
              return
            }
            const existing = readAccountRoster().find(a => a.id === accountId)
            upsertAccount({
              id: accountId,
              accountName: realName,
              ...(existing?.default === true ? { default: true } : {}),
            })
            break
          }
          /**
           * 手工指定某账号的 device_id（齿轮里的编辑）。
           *
           * 只改发出去的设备身份，不碰登录态、不碰额度记录 —— 它的用途是
           * 「排查某个账号为什么被判异常」和「把两个疑似被关联的账号改成
           * 明显不同的设备」。
           */
          case 'device-set': {
            if (accountId === undefined) { json(res, 400, { error: 'accountId required' }); return }
            const value = typeof payload.deviceId === 'string' ? payload.deviceId.trim() : ''
            if (!readAccountRoster().some(a => a.id === accountId)) {
              json(res, 404, { error: 'account not found' })
              return
            }
            try {
              setDeviceOverride(accountId, value)
            } catch (error: unknown) {
              // 非法值（不是 16 位数字）由 setDeviceOverride 抛，这里翻成 400：
              // 静默接受会让用户以为设置成功了，而实际请求是畸形的。
              json(res, 400, { error: safeMessage(error) })
              return
            }
            break
          }
          /** 清除手工指定值，回到本机盐派生。 */
          case 'device-clear': {
            if (accountId === undefined) { json(res, 400, { error: 'accountId required' }); return }
            setDeviceOverride(accountId, null)
            break
          }
          case 'order': {
            if (!Array.isArray(payload.accountIds)) { json(res, 400, { error: 'accountIds must be an array' }); return }
            setManualOrder(payload.accountIds.filter((x): x is string => typeof x === 'string'))
            break
          }
          /**
           * 豆包每日签到。
           *
           * 这条路**会结束并重启豆包的桌面端**（调试端口只能启动时给），所以
           * 只由用户点按钮触发，绝不在启动或定时器里自动跑。
           *
           * 为什么要重启：签到在这个客户端里是一条发给 AI 的消息（侧栏「签到」→
           * 打开对话 → 发「签到」），不是接口。网页端被端限制挡住
           * （实测页面写着「仅支持在豆包电脑版参与」），HTTP 直调也拿不到活动。
           */
          case 'checkin': {
            const claim = payload.claim !== false
            const result = await doubaoCheckinViaDesktop({
              claim,
              restore: payload.restore !== false,
            })
            json(res, 200, {
              ok: result.ok,
              state: result.state,
              claimed: result.claimed,
              reason: result.reason ?? null,
              page: result.page ?? null,
            })
            return
          }
          case 'failover': {
            nextCandidate()
            break
          }
          default: {
            json(res, 400, { error: `unknown action "${String(payload.action)}"` })
            return
          }
        }
        json(res, 200, poolView())
        deps.onChanged?.()
      } catch (error: unknown) {
        json(res, 500, { ok: false, error: safeMessage(error) })
      }
    },
  })
}

/**
 * 一个账号的余额读数。
 *
 * `available` 为 null 表示「读不到」，卡片必须显示 `—` 而不是 `0` ——
 * 上游在拿不到数额时恰好会省略该字段，把它渲染成 0 就是在编造一个
 * 关于账号的错误结论（workbuddy 的原话：那一行会显示 `—`，绝不是 `0`）。
 */
export interface DoubaoAccountCreditView {
  accountId: string
  accountName: string
  active: boolean
  /** 剩余额度合计；null = 读不到。 */
  available: number | null
  /** 套餐名，读不到时 null。 */
  plan: string | null
  /** 是否已用尽。 */
  exhausted: boolean
  /** 读失败的原因（已截断），成功时 null。 */
  error: string | null
}

export interface DoubaoCreditsView {
  accounts: DoubaoAccountCreditView[]
  fetchedAt: number
}

/**
 * Per-account credit balances for the composer readout panel.
 *
 * 只在面板打开时调用：每个账号一次上游只读请求。并发发出（互不依赖），
 * 任一账号失败只让那一行显示 `—`，不影响其余行。
 */
export function registerDoubaoCreditsRoute(
  ctx: { webServer: WebServerLike },
): () => void {
  return ctx.webServer.register({
    kind: 'exact',
    path: DOUBAO_CREDITS_PATH,
    handler: async (req, res) => {
      if (req.method !== 'GET' && req.method !== 'POST') {
        json(res, 405, { error: 'method not allowed' })
        return
      }
      // POST = 强制刷新（绕过每账号缓存）；GET 读缓存。
      if (!guard(req, res, { write: req.method === 'POST' })) return
      const force = req.method === 'POST'
      try {
        const active = currentAccount()
        const roster = applyManualOrder(readAccountRoster(), currentManualOrder())
        const accounts = await Promise.all(roster.map(async (account): Promise<DoubaoAccountCreditView> => {
          const credentials = loadDoubaoCredentials({ accountId: account.id, force })
          const quota = await fetchQuota(
            credentials.ok
              ? { credentials, ...(force ? { force: true } : {}) }
              : (force ? { force: true } : {}),
          )
          let total = 0
          let anyAmount = false
          for (const window of quota.windows) {
            if (window.usedAmount === undefined || window.totalAmount === undefined) continue
            anyAmount = true
            total += Math.max(0, window.totalAmount - window.usedAmount)
          }
          return {
            accountId: account.id,
            accountName: account.accountName,
            active: active?.id === account.id,
            // 没有任何窗口报数额时给 null，不给 0。
            available: anyAmount ? total : null,
            plan: quota.plan ?? null,
            exhausted: quota.exhausted,
            error: quota.error === undefined ? null : quota.error.slice(0, 200),
          }
        }))
        json(res, 200, { accounts, fetchedAt: Date.now() } satisfies DoubaoCreditsView)
      } catch (error: unknown) {
        json(res, 500, { ok: false, error: safeMessage(error) })
      }
    },
  })
}
