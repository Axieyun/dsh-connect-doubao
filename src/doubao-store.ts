/**
 * The plugin's OWN settings file.
 *
 * Why this exists instead of the host settings service.
 *
 * The Loader hands `apply` a config object and the host can write it back with
 * `settings.mutate`, but on DSH 0.2.1 that whole path is closed to THIS plugin
 * for a reason we could not fix from the outside: the plugin's fiber never
 * reaches ACTIVE (it sits at state 1 = LOADING, next to `hmr`, `credentials` and
 * `skill-mcp-manager`), so `entry.fiber.runtime.Config` is never populated.
 * `ConfigEditor.entries()` keeps the row, `describe()` filters it out, and
 * `mutate()` fails with
 *
 *   No configurable plugin entry "dsh-connect-doubao"
 *
 * which the card surfaced as `保存失败：namespace … missing from describe()`.
 * The observable consequence is that EVERY settings write for this plugin has
 * always been dropped — including the ones a user made by hand — so the switch
 * could never persist, whatever the schema said.
 *
 * Rather than fight a lifecycle we do not control, the two switches live in a
 * file this plugin owns. That is strictly more reliable than the host path:
 * the write is synchronous, atomic (write-temp-then-rename), and the read does
 * not depend on any host service being up.
 *
 * Precedence: the file WINS over the config the Loader passes in, because the
 * file is the only place a write can land. A host config that disagrees is
 * ignored on purpose — trusting it would resurrect the silent-revert bug.
 *
 * @module dsh-connect-doubao/store
 */
import { readFileSync, renameSync, writeFileSync, unlinkSync } from 'node:fs'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { doubaoDataPath } from './doubao-paths.ts'
import {
  ENABLED_MODEL_IDS_FIELD,
  PROFILE_DIR_FIELD,
  TOOL_EMULATION_FIELD,
  enabledIdsOf,
  imageToolEnabledOf,
  autoCheckinOf,
  autoCheckinAllowRestartOf,
  profileDirOf,
  IMAGE_TOOL_ENABLED_FIELD,
  AUTO_CHECKIN_FIELD,
  AUTO_CHECKIN_ALLOW_RESTART_FIELD,
  type DoubaoSettings,
} from './doubao-config.ts'

/** Absolute path of the settings file. Mirrors where the credential cache lives. */
export function settingsFilePath(): string {
  return doubaoDataPath('dsh-connect-doubao.settings.json')
}

/**
 * 每个可持久化字段「读出时如何校验」的规则。
 *
 * 这是**第四份**字段清单（前三个：`WRITABLE_FIELDS` 路由白名单、
 * `APPLY_SAVED_FIELD` 活配置应用、`PERSISTABLE_FIELDS` 落盘白名单）。
 * 它必须单独存在，因为写入与读出的校验方向不同：写入要**拒绝**非法值，
 * 读出要**忽略**非法值（损坏的文件不能拖垮整个插件）。
 *
 * 但「必须同时改」不能靠记性 —— 2026-12-04 就因为漏了这里，生图开关出现
 * 「已写入磁盘，但回读的值与提交的不一致」：值写进文件了、活配置也更新了，
 * 唯独 `readStoredSettings()` 读回来时把它丢了。
 * `tests/settings-fields.test.ts` 现在会核对这张表覆盖 `PERSISTABLE_FIELDS`。
 */
const READ_COERCERS: Readonly<Record<string, (raw: unknown) => unknown>> = {
  enabledModelIds: raw => enabledIdsOf(raw),
  toolEmulation: (raw) => {
    const value = (raw as { toolEmulation?: unknown } | undefined)?.toolEmulation
    return typeof value === 'boolean' ? value : undefined
  },
  profileDir: (raw) => {
    const value = (raw as { profileDir?: unknown } | undefined)?.profileDir
    return typeof value === 'string' ? value : undefined
  },
  imageToolEnabled: (raw) => {
    const value = (raw as { imageToolEnabled?: unknown } | undefined)?.imageToolEnabled
    return typeof value === 'boolean' ? value : undefined
  },
  autoCheckin: (raw) => {
    const value = (raw as { autoCheckin?: unknown } | undefined)?.autoCheckin
    return typeof value === 'boolean' ? value : undefined
  },
  autoCheckinAllowRestart: (raw) => {
    const value = (raw as { autoCheckinAllowRestart?: unknown } | undefined)?.autoCheckinAllowRestart
    return typeof value === 'boolean' ? value : undefined
  },
}

/** The subset of a config blob this plugin can persist. */
function normalise(raw: unknown): Partial<DoubaoSettings> {
  const out: Record<string, unknown> = {}
  for (const [field, coerce] of Object.entries(READ_COERCERS)) {
    const value = coerce(raw)
    // `undefined` = 「文件里没有这个键 / 类型不对」，此时不写，让调用方回落到
    // Loader 配置或默认值 —— 与改动前的行为一致。
    if (value !== undefined) out[field] = value
  }
  return out as Partial<DoubaoSettings>
}

/**
 * Read the persisted settings, or `{}` when the file is missing or unusable.
 *
 * Never throws: a corrupt file must not stop the provider from registering, and
 * the caller treats "no file" and "bad file" identically — fall back to what
 * the Loader supplied.
 */
export function readStoredSettings(path: string = settingsFilePath()): Partial<DoubaoSettings> {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return {}
  }
  try {
    return normalise(JSON.parse(text) as unknown)
  } catch {
    return {}
  }
}

/**
 * Merge persisted settings over the Loader-supplied config.
 *
 * Only recognised keys are carried, so a hand-edited file cannot inject an
 * unknown field into the live config object.
 */
export function withStoredSettings(config: unknown, path: string = settingsFilePath()): DoubaoSettings {
  const base: DoubaoSettings = {
    enabledModelIds: enabledIdsOf(config) ?? [],
    toolEmulation: (config as { toolEmulation?: unknown } | undefined)?.toolEmulation !== false,
    profileDir: profileDirOf(config) ?? '',
    // 生图开关默认 false —— 花的是用户额度，缺字段必须读成「未授权」。
    imageToolEnabled: imageToolEnabledOf(config),
    // 自动签到同理：它是对账号的真实写入，缺字段必须读成「未授权」。
    autoCheckin: autoCheckinOf(config),
    autoCheckinAllowRestart: autoCheckinAllowRestartOf(config),
  }
  const stored = readStoredSettings(path)
  return {
    enabledModelIds: stored.enabledModelIds ?? base.enabledModelIds,
    toolEmulation: stored.toolEmulation ?? base.toolEmulation,
    profileDir: stored.profileDir ?? base.profileDir,
    imageToolEnabled: stored.imageToolEnabled ?? base.imageToolEnabled,
    autoCheckin: stored.autoCheckin ?? base.autoCheckin,
    autoCheckinAllowRestart: stored.autoCheckinAllowRestart ?? base.autoCheckinAllowRestart,
  }
}

/**
 * 能落盘的字段。
 *
 * ⚠️ 这里是**第三道**字段清单，前两道是 `doubao-status.ts` 的
 * `WRITABLE_FIELDS`（路由层）和 `index.ts` 的 `APPLY_SAVED_FIELD`（活配置层）。
 * 2026-12-04 加 `imageToolEnabled` 时前两道都漏了，第三道也漏了 —— 修完前两处
 * 就会在这里撞上 `field imageToolEnabled is not persistable`。
 *
 * 三道清单的存在各有理由（路由收窄浏览器权限、视图层应用、存储层校验值类型），
 * 但「必须同时改」这件事不能靠记性：`tests/settings-fields.test.ts` 会核对
 * 三个集合的包含关系，漏一处就红。
 */
export const PERSISTABLE_FIELDS = new Set<string>([
  ENABLED_MODEL_IDS_FIELD,
  TOOL_EMULATION_FIELD,
  PROFILE_DIR_FIELD,
  IMAGE_TOOL_ENABLED_FIELD,
  AUTO_CHECKIN_FIELD,
  AUTO_CHECKIN_ALLOW_RESTART_FIELD,
])

/**
 * Persist one field, atomically.
 *
 * Write-temp-then-rename rather than a direct write: a crash mid-write would
 * otherwise leave a truncated JSON file, and `readStoredSettings` would then
 * silently fall back to the Loader config — the exact "my setting vanished"
 * symptom this module exists to remove.
 */
export function writeStoredSetting(
  field: string,
  value: unknown,
  path: string = settingsFilePath(),
): void {
  if (!PERSISTABLE_FIELDS.has(field)) {
    throw new Error(`field ${field} is not persistable`)
  }
  const next = { ...readStoredSettings(path) }
  if (field === ENABLED_MODEL_IDS_FIELD) {
    if (!Array.isArray(value) || !value.every(entry => typeof entry === 'string')) {
      throw new Error(`invalid value for ${field}`)
    }
    next.enabledModelIds = value.filter((entry): entry is string => typeof entry === 'string')
  } else if (field === TOOL_EMULATION_FIELD) {
    if (typeof value !== 'boolean') throw new Error(`invalid value for ${field}`)
    next.toolEmulation = value
  } else if (field === AUTO_CHECKIN_FIELD || field === AUTO_CHECKIN_ALLOW_RESTART_FIELD) {
    if (typeof value !== 'boolean') throw new Error(`invalid value for ${field}`)
    if (field === AUTO_CHECKIN_FIELD) next.autoCheckin = value
    else next.autoCheckinAllowRestart = value
  } else if (field === IMAGE_TOOL_ENABLED_FIELD) {
    if (typeof value !== 'boolean') throw new Error(`invalid value for ${field}`)
    next.imageToolEnabled = value
  } else {
    if (typeof value !== 'string') throw new Error(`invalid value for ${field}`)
    next.profileDir = value
  }
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid.toString()}.tmp`
  try {
    writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
    renameSync(temp, path)
  } catch (error: unknown) {
    // A leftover temp file would accumulate on every failed save.
    try { unlinkSync(temp) } catch { /* already gone */ }
    throw error
  }
}
