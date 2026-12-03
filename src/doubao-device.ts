/**
 * 每账号一台「虚拟设备」：本机盐 + 纯派生 + 手工覆盖。
 *
 * 参考：dsh-connect-workbuddy 的 `device-salt.ts` / `device-id.ts` /
 * `device-profile.ts` 三件套 —— 盐的状态机（absent 与 unreadable 必须分开）、
 * 纯计算与 IO 分离、命名空间带版本号、每账号覆盖值的落点，均沿用其设计。
 * 改动：豆包的设备标识是 16 位十进制数字（不是 36 位 hex），且它没有官方 SDK
 * 签发的「真实设备」档位，所以只保留「派生 + 覆盖」两种来源，不做 real/virtual 模式。
 *
 * ## 解决什么
 *
 * 在本模块之前，所有账号共用 `CLIENT_PARAMS.device_id = '2697515174213273'`。
 * 对豆包风控层来说，这等于「同一台设备登录了 N 个账号」—— 多账号最容易被识别、
 * 最容易触发 710022004 的特征。
 *
 * 现在：同账号 + 同盐 → 恒同值（重启、升级都不变）；异账号 → 互异值；
 * 异机器 → 互异值（同一账号在两台机器上是两台不同的虚拟设备，这才是「设备」）。
 *
 * ## 两个必须守住的边界（初版都踩了）
 *
 * 1. **盐读不懂时绝不重新生成。** 「文件不存在」和「文件存在但读不懂」是两件事：
 *    前者可以写一个新盐，后者必须停下 —— 否则一次文件损坏就静默换了设备，
 *    而 device hopping 正是风控最想抓的信号。
 * 2. **盐写不进盘时绝不降级为内存随机值。** 不落盘的盐每次进程启动都不同，
 *    比没有盐更糟。此时退回 {@link CLIENT_PARAMS} 的冻结常量（行为回到本功能
 *    之前的样子，可预测），并把状态暴露给界面。
 *
 * @module dsh-connect-doubao/pro-device
 */
import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { doubaoDataPath } from './doubao-paths.ts'

/* ------------------------------------------------------------------ *
 * 盐
 * ------------------------------------------------------------------ */

/** 本 build 能读的盐文件版本。读到别的版本一律判不可读（见模块注释）。 */
export const DEVICE_SALT_VERSION = 1

/** 盐文件名。与 `doubao-pool.json` 等同一层（都在插件数据目录）。 */
const SALT_FILENAME = 'doubao-device-salt.json'

/** 盐的字符数：32 字节随机 → 64 个小写 hex。 */
export const DEVICE_SALT_LENGTH = 64

const DEVICE_SALT_PATTERN = /^[0-9a-f]{64}$/u

/**
 * 盐的四种状态。
 *
 * `absent` 与 `unreadable` 必须分开：前者是「还没生成」（可以写），
 * 后者是「有一个我们读不懂的文件」（**不可以**写）。合并会让第二种情况
 * 静默重新生成盐，也就是静默换设备。
 */
export type DoubaoDeviceSaltState = 'ok' | 'absent' | 'unreadable' | 'unwritable'

/** 一次读取（或确保）的结果。只有 `ok` 携带盐，调用方必须先窄化。 */
export type DoubaoDeviceSaltReadout =
  | { path: string, state: 'ok', salt: string }
  | { path: string, state: 'absent' }
  | { path: string, state: 'unreadable' | 'unwritable', reason: string }

/** 盐文件路径。 */
export function deviceSaltPath(): string {
  return doubaoDataPath(SALT_FILENAME)
}

/** Whether `value` is exactly a device salt (64 lowercase hex). */
export function isDeviceSalt(value: string): boolean {
  return DEVICE_SALT_PATTERN.test(value)
}

interface SaltDocument {
  version: number
  salt: string
  createdAt: string
}

/** 解析一个盐文档，或给出不可用的原因。 */
function parseSalt(raw: unknown): { salt: string } | { reason: string } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { reason: 'not a JSON object' }
  const document = raw as Record<string, unknown>
  const version = document['version']
  if (version !== DEVICE_SALT_VERSION) {
    return { reason: `version ${typeof version === 'number' ? version : '(absent)'} is not readable by this build` }
  }
  const salt = document['salt']
  if (typeof salt !== 'string' || !isDeviceSalt(salt)) {
    return { reason: 'salt field is not 64 lowercase hex characters' }
  }
  return { salt }
}

/** 只读，不写。缺文件是 `absent`；读不懂是 `unreadable`（绝不是 `absent`）。 */
export function readDeviceSalt(): DoubaoDeviceSaltReadout {
  const path = deviceSaltPath()
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code
    if (code === 'ENOENT') return { path, state: 'absent' }
    return { path, state: 'unreadable', reason: code ?? String(error) }
  }
  let raw: unknown
  try {
    raw = JSON.parse(text) as unknown
  } catch {
    return { path, state: 'unreadable', reason: 'file is not valid JSON' }
  }
  const parsed = parseSalt(raw)
  if ('reason' in parsed) return { path, state: 'unreadable', reason: parsed.reason }
  return { path, state: 'ok', salt: parsed.salt }
}

/** 进程级缓存：盐在一次运行里不会变，没必要每次请求都读盘。 */
let cachedSalt: DoubaoDeviceSaltReadout | undefined

/** 清掉缓存（测试 / 用户改了盐文件后用）。 */
export function resetDeviceSaltCache(): void {
  cachedSalt = undefined
}

/**
 * 读盐，第一次需要时创建。
 *
 * 用 `flags: 'wx'` 独占创建而不是「先读再写」：两个进程同时启动会各自发现
 * 文件不存在、各自写一个新盐，后写的那份永远用不上，它派生的 id 也就静默变了。
 * 独占创建让竞争只产生一个赢家，输的那方 `EEXIST` 后重读赢家的盐。
 */
export function ensureDeviceSalt(): DoubaoDeviceSaltReadout {
  if (cachedSalt !== undefined && cachedSalt.state === 'ok') return cachedSalt
  const first = readDeviceSalt()
  if (first.state !== 'absent') {
    cachedSalt = first
    return first
  }
  const path = first.path
  const salt = randomBytes(32).toString('hex')
  const document: SaltDocument = { version: DEVICE_SALT_VERSION, salt, createdAt: new Date().toISOString() }
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    writeFileSync(path, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
    const readout: DoubaoDeviceSaltReadout = { path, state: 'ok', salt }
    cachedSalt = readout
    return readout
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code
    if (code === 'EEXIST') {
      // 竞争输了：读赢家写下的那份，绝不用自己手里这个。
      const again = readDeviceSalt()
      cachedSalt = again
      return again
    }
    // 写不进盘：不降级为内存随机值（那等于每次启动换设备）。
    const readout: DoubaoDeviceSaltReadout = { path, state: 'unwritable', reason: code ?? String(error) }
    cachedSalt = readout
    return readout
  }
}

/* ------------------------------------------------------------------ *
 * 纯派生（不读盘、不发请求）
 * ------------------------------------------------------------------ */

/** 豆包的 device_id / web_id 是十进制数字串。 */
const DEVICE_ID_DIGITS = 16
const WEB_ID_DIGITS = 19

/**
 * 命名空间，带版本号。
 *
 * 不带命名空间，本插件的派生值可能与另一个工具在同一账号上撞成同值；
 * 不带版本号，将来改一次输入格式就会让所有账号**静默换设备** —— 那正是
 * 风控最想抓的 device hopping。要改格式就改这里的 `v1`，并接受「这是一次
 * 有意的身份变更」，而不是让它悄悄发生。
 */
const DEVICE_NAMESPACE = 'dsh-connect-doubao/device/v1'

/** 用途：每个上游字段各用自己的值，绝不混用。 */
export type DoubaoDevicePurpose = 'device' | 'web'

/** 16 位数字，首位非 0（豆包真实值从不以 0 开头，0 开头像伪造）。 */
const DEVICE_ID_PATTERN = /^[1-9]\d{15}$/u

/** Whether `value` looks like a device id this plugin would send. */
export function isDeviceId(value: string): boolean {
  return DEVICE_ID_PATTERN.test(value)
}

/**
 * 把一个哈希前缀映射成固定位数的十进制数字串。
 *
 * 为什么是十进制而不是 hex：豆包自己的 `device_id` 就是 16 位数字
 * （`2697515174213273`）。形状对不上本身就是一眼可见的伪造信号 ——
 * 派生值必须看起来像上游会发的东西。
 */
function digitsFrom(hex: string, digits: number): string {
  const slice = hex.slice(0, Math.ceil(digits / 2) + 8)
  const value = BigInt(`0x${slice}`)
  const lowest = 10n ** BigInt(digits - 1)
  const span = lowest * 9n
  return (lowest + (value % span)).toString()
}

/**
 * 派生一个稳定的、按账号隔离的标识。
 *
 * `\0` 分隔每个字段：账号 id 里出现冒号或下划线都不会让两个不同账号
 * 拼出同一个输入（这是哈希拼接最常见的碰撞来源）。
 *
 * `uid` 或 `salt` 为空时抛错而不是返回空串：豆包的 `device_id` 是**必填**的
 * （不像 workbuddy 的两个头可以「不发」），所以「没有输入」是配置错误，
 * 必须在调用点就暴露出来。
 */
export function deriveDeviceId(uid: string, purpose: DoubaoDevicePurpose, salt: string): string {
  if (uid === '') throw new Error('deriveDeviceId: uid is empty')
  if (!isDeviceSalt(salt)) throw new Error('deriveDeviceId: salt is not 64 lowercase hex')
  const digest = createHash('sha256')
    .update(`${DEVICE_NAMESPACE}\0${salt}\0${purpose}\0${uid}`, 'utf8')
    .digest('hex')
  return digitsFrom(digest, purpose === 'web' ? WEB_ID_DIGITS : DEVICE_ID_DIGITS)
}

/** 上游 `fp` 字段的形态：`verify_<device_id>`。 */
export function fingerprintFor(deviceId: string): string {
  return `verify_${deviceId}`
}

/* ------------------------------------------------------------------ *
 * 每账号的手工覆盖
 * ------------------------------------------------------------------ */

/**
 * 覆盖值落点。
 *
 * 参考 workbuddy 的 `device-profile.ts`：盐是**派生输入**，这里是**覆盖结果**。
 * 两者不冲突 —— 没覆盖时照常派生，有覆盖时用覆盖值。
 *
 * 为什么需要它：排查某个账号为什么被判异常时，第一件事就是把它的设备标识换成
 * 一个已知值；或者反过来，怀疑两个账号被关联时，把其中一个改成明显不同的值。
 * 只放在浏览器内存里的覆盖刷新一次就没了 —— 那不叫预留入口，那叫没做。
 */
const OVERRIDES_FILENAME = 'doubao-device-overrides.json'

/** 本 build 能读的覆盖文件版本。 */
export const DEVICE_OVERRIDES_VERSION = 1

/** 覆盖文件内容。 */
interface OverridesDocument {
  version: number
  accounts: Record<string, { deviceId: string }>
}

/** 覆盖文件路径。 */
export function deviceOverridesPath(): string {
  return doubaoDataPath(OVERRIDES_FILENAME)
}

/** 读全部覆盖值。任何读不懂的情况都当成「没有覆盖」，不抛错。 */
export function readDeviceOverrides(): Record<string, string> {
  try {
    const parsed = JSON.parse(readFileSync(deviceOverridesPath(), 'utf8')) as Partial<OverridesDocument>
    if (parsed.version !== DEVICE_OVERRIDES_VERSION) return {}
    const accounts = parsed.accounts
    if (typeof accounts !== 'object' || accounts === null || Array.isArray(accounts)) return {}
    const out: Record<string, string> = {}
    for (const [key, value] of Object.entries(accounts as Record<string, unknown>)) {
      const candidate = (value as { deviceId?: unknown } | null)?.deviceId
      // 存进来时已经校验过，这里再验一次：文件可能被手改过。
      if (typeof candidate === 'string' && isDeviceId(candidate)) out[key] = candidate
    }
    return out
  } catch {
    return {}
  }
}

function writeDeviceOverrides(accounts: Record<string, { deviceId: string }>): void {
  const path = deviceOverridesPath()
  mkdirSync(dirname(path), { recursive: true })
  const document: OverridesDocument = { version: DEVICE_OVERRIDES_VERSION, accounts }
  const temp = `${path}.${process.pid.toString()}.tmp`
  writeFileSync(temp, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600 })
  renameSync(temp, path)
}

/**
 * 设置某账号的 device_id 覆盖。传 `null` 清除，回到派生值。
 *
 * 非法值抛错（由路由翻成 400）：静默存一个上游不认的形状，会让用户以为
 * 设置成功了，而实际请求是畸形的 —— 比拒绝更糟。
 */
export function setDeviceOverride(accountId: string, deviceId: string | null): void {
  const current = readDeviceOverrides()
  const accounts: Record<string, { deviceId: string }> = {}
  for (const [key, value] of Object.entries(current)) accounts[key] = { deviceId: value }
  if (deviceId === null) {
    if (accounts[accountId] === undefined) return
    delete accounts[accountId]
    writeDeviceOverrides(accounts)
    return
  }
  const trimmed = deviceId.trim()
  if (!isDeviceId(trimmed)) {
    throw new Error('device_id 必须是 16 位数字，且不能以 0 开头（例如 2697515174213273）')
  }
  accounts[accountId] = { deviceId: trimmed }
  writeDeviceOverrides(accounts)
}

/* ------------------------------------------------------------------ *
 * 请求路径视图
 * ------------------------------------------------------------------ */

/** 一个账号生效的完整设备身份。 */
export interface DoubaoDeviceIdentity {
  deviceId: string
  teaUuid: string
  webId: string
  fingerprint: string
  /** 这个值从哪来。 */
  source: 'derived' | 'manual' | 'fallback'
}

/**
 * 一个账号生效的设备身份。
 *
 * 三种来源，优先级从上到下：
 *   1. `manual`   —— 用户在该行齿轮里手工指定（最明确，永远优先）
 *   2. `derived`  —— 本机盐 + 账号 id 派生
 *   3. `fallback` —— 盐不可用（读不懂 / 写不进）时退回冻结的客户端常量，
 *                   行为回到本功能之前的样子，并把状态暴露给界面
 *
 * `fallback` 绝不用随机值：一个每次启动都变的 device_id 比固定值更危险。
 */
export function deviceFor(accountId: string | undefined): DoubaoDeviceIdentity {
  const uid = accountId ?? 'default'
  const manual = readDeviceOverrides()[uid]
  if (manual !== undefined) {
    return {
      deviceId: manual,
      teaUuid: manual,
      webId: deriveDeviceIdWithFallback(manual, 'web'),
      fingerprint: fingerprintFor(manual),
      source: 'manual',
    }
  }
  const salt = ensureDeviceSalt()
  if (salt.state !== 'ok') {
    return {
      ...FALLBACK_DEVICE,
      source: 'fallback',
    }
  }
  const deviceId = deriveDeviceId(uid, 'device', salt.salt)
  return {
    deviceId,
    teaUuid: deviceId,
    webId: deriveDeviceId(uid, 'web', salt.salt),
    fingerprint: fingerprintFor(deviceId),
    source: 'derived',
  }
}

/** web_id 派生失败时的兜底（盐坏了但用户手工指定了 device_id）。 */
function deriveDeviceIdWithFallback(deviceSeed: string, purpose: DoubaoDevicePurpose): string {
  const salt = ensureDeviceSalt()
  if (salt.state === 'ok') return deriveDeviceId(deviceSeed, purpose, salt.salt)
  // 盐不可用：用 device_id 本身当种子，至少保持「同 device_id → 同 web_id」自洽。
  return digitsFrom(
    createHash('sha256').update(`${DEVICE_NAMESPACE}\0manual\0${purpose}\0${deviceSeed}`, 'utf8').digest('hex'),
    purpose === 'web' ? WEB_ID_DIGITS : DEVICE_ID_DIGITS,
  )
}

/**
 * 盐不可用时的兜底设备身份。
 *
 * 取的是 {@link CLIENT_PARAMS} 里那组冻结常量 —— 也就是本功能之前所有账号
 * 共用的身份。它不理想（多账号会共享），但**可预测**；而随机值会让每次启动
 * 都换设备，那是更严重的问题。
 */
const FALLBACK_DEVICE: Omit<DoubaoDeviceIdentity, 'source'> = {
  deviceId: '2697515174213273',
  teaUuid: '2697515174213273',
  webId: '7677868049198630415',
  fingerprint: 'verify_2697515174213273',
}

/**
 * 只包含「设备相关」的那几个 query 字段。
 *
 * 与 `CLIENT_PARAMS` 的关系：这些字段同名但逐账号覆盖。其余字段
 * （aid / version_code / channel / …）是客户端常量，与设备无关，不该跟着变 ——
 * 把它们也「派生」一遍只会让请求看起来更像伪造。
 */
export function deviceQueryFor(accountId: string | undefined): Record<string, string> {
  const device = deviceFor(accountId)
  return {
    device_id: device.deviceId,
    tea_uuid: device.teaUuid,
    web_id: device.webId,
    fp: device.fingerprint,
  }
}

/** 界面上的设备状态摘要（不含盐本身）。 */
export interface DoubaoDeviceStatus {
  /** 盐的状态，界面据此提示「为什么值是兜底值」。 */
  saltState: DoubaoDeviceSaltState
  /** 盐不可用时的原因。 */
  saltReason?: string
  /** 盐是否已落盘。 */
  saltPresent: boolean
}

/** 读设备状态（给设置页 / 账户池展示）。 */
export function deviceStatus(): DoubaoDeviceStatus {
  const salt = ensureDeviceSalt()
  return {
    saltState: salt.state,
    ...salt.state === 'ok' || salt.state === 'absent' ? {} : { saltReason: salt.reason },
    saltPresent: salt.state === 'ok',
  }
}
