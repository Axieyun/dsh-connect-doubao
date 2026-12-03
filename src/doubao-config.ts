/**
 * Persisted settings for the Doubao plugin.
 *
 * ONE field on purpose. Doubao takes no credentials, no region, no pool and no
 * multipliers — the only thing a user can meaningfully configure is which catalog
 * entries appear in DSH's model picker.
 *
 * IMPORTANT: the schema lives in its own module so the browser half can mirror
 * the field name without importing anything Node-side. The Loader reads `Config`
 * from the plugin entry, which re-exports this.
 *
 * @module dsh-connect-doubao/config
 */
import z from '@deepseek-ai/schemastery'

/** The single settings field. Mirrored by the card as `enabledModelIds`. */
export const ENABLED_MODEL_IDS_FIELD = 'enabledModelIds'

/** Shape of this plugin's settings. */
export interface DoubaoSettings {
  /**
   * Catalog ids the user has ticked.
   *
   * Defaults to `[]` — which means "NOT YET CONFIGURED" rather than "ticked
   * nothing". The two are separated by {@link isConfigured}, which treats a
   * never-saved field the same as an empty one; schemastery 3.18.4 has no
   * `.optional()` and folds an `undefined` default into a NULLABLE field, which
   * would add a third state (`null`) for the card to disambiguate. The reference
   * connector uses the same default-plus-explicit-seeding approach.
   *
   * An empty list therefore serves the WHOLE catalog, so a first-run install
   * shows its models. Collapsing the two states would instead silently re-publish
   * every entry for a user who had deliberately ticked none — which is why
   * `enabledModelsOf` keys off {@link isConfigured} rather than off emptiness.
   */
  enabledModelIds: string[]
  /**
   * Simulate tool calling in the prompt so Doubao can drive the Harness tools.
   *
   * ON by default: Doubao ignores an OpenAI `tools` array, so the plugin carries
   * this request's DSH-declared tools in the prompt and converts a matching
   * response back to `tool_calls`. The DSH host still enforces its current-session
   * tool permissions and performs the actual workspace operation; this plugin
   * never writes files itself. The selected DSH tool list is the parser allow-list.
   *
   * Work-task models use a separate upstream local runtime and cannot safely
   * execute DSH tools through this path; requests combining them are rejected.
   * The switch can be disabled at any time.
   */
  toolEmulation: boolean
  /**
   * Absolute path to the Doubao profile, or `''` for "detect it yourself".
   *
   * Only needed when the app keeps `User Data` somewhere the four automatic
   * strategies cannot reach — an external drive that is not mounted at scan
   * time, a redirected folder, or a copy the user moved by hand. The card
   * offers a picker for it; the value is validated host-side (it must contain
   * `Default\Network\Cookies`) before it is stored.
   */
  profileDir: string
  /**
   * 允许模型自主调用 `doubao_draw_image`（豆包 Seedream 生图）。
   *
   * 默认**关**：一次调用会消耗账号额度，而额度是用户自己的资源。
   * 装了插件不等于授权模型替你花钱 —— 与 workbuddy 的 `imageToolEnabled`
   * 同一个判断（它的注释写得很清楚：absence is never consent）。
   *
   * 关掉时工具不注册，模型看不见它，也就不会去调。
   */
  imageToolEnabled: boolean
  /**
   * 自动签到开关。
   *
   * 默认**关**。参考 workbuddy 的判断（它曾明确不做自动签到，后来改成
   * opt-in）：领取每日奖励是对用户账号的真实写入，不问自取就是插件替主人
   * 做决定。所以这里只提供开关，用户点一次，它才做。
   *
   * 豆包还多一层代价：签到要重启桌面端。所以另有一个
   * {@link autoCheckinAllowRestart} 决定「能不能打断正在运行的豆包」。
   */
  autoCheckin: boolean
  /**
   * 自动签到时是否允许结束正在运行的豆包。
   *
   * 默认 **false** —— 只在豆包没运行时才自动签（启动它、签完、关掉），
   * 全程不碰用户正在用的窗口。打开后才会为了签到重启它。
   */
  autoCheckinAllowRestart: boolean
}

/** The settings field holding the tool-emulation switch. */
export const TOOL_EMULATION_FIELD = 'toolEmulation'

/** The settings field holding the image-generation tool switch. */
export const IMAGE_TOOL_ENABLED_FIELD = 'imageToolEnabled'

/** 自动签到开关的字段名。 */
export const AUTO_CHECKIN_FIELD = 'autoCheckin'

/** 「自动签到允许重启豆包」的字段名。 */
export const AUTO_CHECKIN_ALLOW_RESTART_FIELD = 'autoCheckinAllowRestart'

/** The settings field holding a manually chosen profile directory. */
export const PROFILE_DIR_FIELD = 'profileDir'

/** Read the chosen profile directory, or `undefined` when it is not set. */
export function profileDirOf(config: unknown): string | undefined {
  const value = (config as { profileDir?: unknown } | undefined)?.profileDir
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

/** Read the switch out of an arbitrary config snapshot; default true. */
export function toolEmulationOf(config: unknown): boolean {
  const value = (config as { toolEmulation?: unknown } | undefined)?.toolEmulation
  return value !== false
}

/**
 * 生图工具的开关；默认 **false**。
 *
 * 与 {@link toolEmulationOf} 的默认值方向相反，理由是后果不同：
 * 工具模拟省的是麻烦，生图花的是用户自己的额度。默认值必须偏向「不花钱」，
 * 否则一次升级就把所有用户的额度暴露给模型。
 */
export function imageToolEnabledOf(config: unknown): boolean {
  const value = (config as { imageToolEnabled?: unknown } | undefined)?.imageToolEnabled
  return value === true
}

/** 自动签到开关；默认 **false**（见 DoubaoSettings.autoCheckin）。 */
export function autoCheckinOf(config: unknown): boolean {
  return (config as { autoCheckin?: unknown } | undefined)?.autoCheckin === true
}

/** 自动签到是否可以重启豆包；默认 **false**。 */
export function autoCheckinAllowRestartOf(config: unknown): boolean {
  return (config as { autoCheckinAllowRestart?: unknown } | undefined)?.autoCheckinAllowRestart === true
}

/** Whether the user has ever saved a selection (i.e. the field is not the default). */
export function isConfigured(config: unknown): boolean {
  return enabledIdsOf(config) !== undefined
}

/**
 * The settings SCHEMA the Loader reads.
 *
 * It MUST be a real schemastery schema: Cordis calls `.validate()` on it while
 * resolving the entry's config, so a plain object literal throws
 * `TypeError: Cannot read properties of undefined (reading 'validate')` and the
 * Loader reports `1 entry did not activate` — the plugin then contributes
 * nothing at all (no provider, no routes), with only that one warning to show
 * for it. Verified against a real DSH 0.2.0-rc.2 host (M5-B).
 *
 * schemastery is a peer dependency resolved from the Harness at runtime and is
 * never bundled (see tsdown.config.ts).
 */
/**
 * Mark one schema field as volatile.
 *
 * This is what makes the field WRITABLE from a settings form at all. The host
 * only surfaces volatile fields (`Forms expose only volatile fields from
 * active, uniquely addressed profile entries`), and its write gate rejects
 * everything else:
 *
 *   Plugin entry "<id>" has no volatile fields
 *
 * — which is exactly why `settings.describe()` listed 33 namespaces and this
 * plugin's was the one missing: the namespace is derived from the marker, not
 * from the Loader entry. The comparison plugin states the failure verbatim:
 * "the scope's `set()` still resolves — so the card would look like it saved
 * and silently revert", which is precisely the symptom that started this hunt.
 *
 * `volatile()` ships in schemastery 3.18.3+ and the peer range requires
 * >=3.18.4, so the function probe is a safety net rather than the normal path;
 * it degrades to the bare schema on an older resolution instead of throwing.
 */
function asVolatile<T>(schema: T): T {
  const candidate = schema as unknown as { volatile?: () => T }
  return typeof candidate.volatile === 'function' ? candidate.volatile() : schema
}

export const Config: z<DoubaoSettings> = z.object({
  enabledModelIds: asVolatile(z.array(z.string()).default([]))
    .description('Catalog ids enabled in the DSH model picker. Doubao routes upstream by content, so this selects which entries are offered, never which model answers. Empty means "not yet configured" and serves the whole catalog.'),
  toolEmulation: asVolatile(z.boolean().default(true))
    .description('使用提示词模拟工具调用（OpenAI tools → doubao-tool 围栏 → tool_calls），让豆包及客户端接入的第三方模型能驱动 Harness 的本地工具。默认开启。'),
  profileDir: asVolatile(z.string().default(''))
    .description('豆包客户端 User Data 目录。留空表示自动探测（%LOCALAPPDATA%、%APPDATA%、运行中客户端的 --user-data-dir、全盘扫描）。只有当豆包把数据放在自动探测找不到的位置时才需要填。'),
  imageToolEnabled: asVolatile(z.boolean().default(false))
    .description('允许模型自主调用 doubao_draw_image（豆包 Seedream 生图）。默认关闭：一次生图会消耗账号额度，装插件不等于授权模型替你消耗额度。关闭时工具根本不会注册，模型看不见它。'),
  autoCheckin: asVolatile(z.boolean().default(false))
    .description('每天自动签到。默认关闭：领取每日奖励是对账号的真实写入，插件不替你决定。开启后按退避重试直到当天签上，跨天自动重置。'),
  autoCheckinAllowRestart: asVolatile(z.boolean().default(false))
    .description('自动签到时是否允许结束正在运行的豆包桌面端。默认关闭 —— 只在豆包没运行时才自动签（启动、签到、关闭），不打断你正在用的窗口。'),
})

/**
 * The ticked ids, or `undefined` when the field is ABSENT.
 *
 * The absent case is what `enabledModelsOf` keys off to mean "never
 * configured"; a present-but-empty array is a real (empty) selection.
 */
export function enabledIdsOf(config: unknown): string[] | undefined {
  const value = (config as { enabledModelIds?: unknown } | undefined)?.enabledModelIds
  if (!Array.isArray(value)) return undefined
  return value.filter((entry): entry is string => typeof entry === 'string')
}

/**
 * The ids the adapter should filter by, or `undefined` for "serve everything".
 *
 * Normalises the schemastery default (`[]`, meaning not-yet-configured) into
 * the `undefined` that `enabledModelsOf` reads as "serve the whole catalog".
 * Without this the default would read as a user who ticked nothing, and a
 * first-run install would show an empty model picker.
 */
export function effectiveIds(config: unknown): string[] | undefined {
  const ids = enabledIdsOf(config)
  if (ids === undefined || ids.length === 0) return undefined
  return ids
}