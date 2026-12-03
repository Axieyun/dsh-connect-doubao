/**
 * 回归测试：每个都是真实踩过的坑，钉住「不许再犯」。
 *
 * 每个 `describe` 块对应一个用户实际报告过的问题。测试名写的是**规则**，
 * 不是实现细节 —— 实现可以重写，规则必须继续成立。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p: string): string => readFileSync(join(root, p), 'utf8')

describe('规则：与旧版 dsh-connect-doubao 并存时，任何运行时标识符都不得冲突', () => {
  /**
   * 反例（2026-12-03 用户报告）：「两个豆包同名！！！！」
   *
   * 根因：DOUBAO_PROVIDER_DISPLAY_NAME 原样继承自上游 `豆包（Doubao）`，
   * 与旧版完全相同，模型选择器里出现两个同名条目。
   */
  it('provider 显示名必须与旧版不同', () => {
    const catalog = read('src/doubao-catalog.ts')
    const match = /DOUBAO_PROVIDER_DISPLAY_NAME\s*=\s*'([^']+)'/.exec(catalog)
    expect(match).not.toBeNull()
    const displayName = match![1]!
    expect(displayName).toContain('Pro')
    // 旧版是精确的 `豆包（Doubao）`，相等即冲突
    expect(displayName).not.toBe('豆包（Doubao）')
  })

  /**
   * 反例（2026-12-03 用户报告）：「设置页有两个豆包，而且 ui 一模一样」
   *
   * 根因：locale namespace 同为 `settings.doubao`。第二个插件注册时抛错，
   * 而 client 的 apply() 最外层 try/catch 静默吞掉异常 —— 后续
   * settings.section 卡片注册全部没执行，于是「卡片存在但内容和旧版一样」。
   */
  it('locale namespace 必须与旧版不同（同名会让后注册者整段 apply 静默失败）', () => {
    const locales = read('src/client/locales.ts')
    const match = /export const NAMESPACE\s*=\s*'([^']+)'/.exec(locales)
    expect(match).not.toBeNull()
    expect(match![1]).toBe('settings.doubao-pro')
    expect(match![1]).not.toBe('settings.doubao')
  })

  /** 同一坑的另一面：类型声明必须跟着改名，否则 bind() 拿不到类型。 */
  it('LocaleNamespaceMap 声明与 NAMESPACE 常量必须一致', () => {
    const index = read('src/client/index.ts')
    const locales = read('src/client/locales.ts')
    const ns = /export const NAMESPACE\s*=\s*'([^']+)'/.exec(locales)![1]!
    expect(index).toContain(`'${ns}': DoubaoCardKey`)
  })

  /**
   * 反例（2026-12-03）：两个卡片的 settings.section order 都是 40，
   * 导航里紧挨着排，视觉上就是「两个豆包」。
   */
  it('settings.section order 必须与旧版 40 不同', () => {
    const index = read('src/client/index.ts')
    const sectionBlock = index.slice(index.indexOf("name: 'settings.section'"))
    const order = /order:\s*(\d+)/.exec(sectionBlock)
    expect(order).not.toBeNull()
    expect(Number(order![1])).not.toBe(40)
  })

  /** 路由前缀必须隔离：同名路径会被后注册者覆盖，旧版卡片就打到新版主机上。 */
  it('所有 HTTP 路由都带 -pro 前缀', () => {
    const contract = read('src/client/contract.ts')
    const paths = [...contract.matchAll(/=\s*'(\/plugins\/[^']+)'/g)].map(m => m[1]!)
    expect(paths.length).toBeGreaterThan(0)
    for (const p of paths) expect(p.startsWith('/plugins/dsh-connect-doubao-pro/')).toBe(true)
  })

  /** 数据目录必须隔离，否则两个插件互相踩对方账号与登录态。 */
  it('数据目录名带 -pro 后缀', () => {
    const paths = read('src/doubao-paths.ts')
    const match = /DOUBAO_DATA_SUBDIR\s*=\s*'([^']+)'/.exec(paths)
    expect(match![1]).toBe('doubao-pro')
  })
})

describe('规则：「添加账号」必须真的完成一次扫码登录', () => {
  /**
   * 反例（2026-12-03 用户报告）：「我想登录多账户都不行！！！」
   *
   * 根因：pool 路由的 add 分支只 `upsertAccount` 建了个空壳就返回，
   * 从未调用 browserLogin —— 列表里出现一个永远「未测试」、实际没有任何
   * 登录态的账号。多账号在功能上根本不成立。
   */
  it('add 分支必须调用 browserLogin', () => {
    const status = read('src/doubao-status.ts')
    const addStart = status.indexOf("case 'add':")
    expect(addStart).toBeGreaterThan(-1)
    // 取 add 分支到下一个 case 之间的代码
    const nextCase = status.indexOf("case 'remove':", addStart)
    const addBlock = status.slice(addStart, nextCase === -1 ? undefined : nextCase)
    expect(addBlock).toContain('browserLogin')
  })

  /** 登录成功后必须按该账号的 id 存登录态，否则多账号共用一份 dpapi。 */
  it('add 分支必须把登录态按 accountId 保存', () => {
    const status = read('src/doubao-status.ts')
    const addStart = status.indexOf("case 'add':")
    const nextCase = status.indexOf("case 'remove':", addStart)
    const addBlock = status.slice(addStart, nextCase === -1 ? undefined : nextCase)
    expect(addBlock).toMatch(/saveBrowserCredentials\([^)]*,\s*id\s*\)/)
  })

  /** 登录失败时不得写入账号清单：否则列表里会长出一个没有登录态的幽灵账号。 */
  it('add 分支在登录失败时必须提前返回、不写清单', () => {
    const status = read('src/doubao-status.ts')
    const addStart = status.indexOf("case 'add':")
    const nextCase = status.indexOf("case 'remove':", addStart)
    const addBlock = status.slice(addStart, nextCase === -1 ? undefined : nextCase)
    // 失败分支必须先 return
    const failureReturn = /if\s*\([^)]*ok\s*!==\s*true[\s\S]{0,200}?return/.test(addBlock)
      || /if\s*\([^)]*loginResult[\s\S]{0,300}?return/.test(addBlock)
    expect(failureReturn).toBe(true)
  })
})

describe('规则：账号显示名必须是豆包账号的真实昵称', () => {
  /**
   * 反例（2026-12-03 用户报告）：「账户名怎么不是登录的账户名，怎么知道每个账户是哪个？」
   *
   * 根因：add 分支写死 `账号 ${id.slice(-4)}`，从未读账号信息接口。
   * 后来发现 probeAccount 一直在调 /passport/account/info/v2 却没取 data.name。
   */
  it('必须存在读取真实昵称的导出函数', () => {
    const upstream = read('src/doubao-upstream.ts')
    expect(upstream).toMatch(/export async function fetchAccountDisplayName/)
    // 读的是账号信息接口的 data.name
    expect(upstream).toMatch(/data\?\.name/)
  })

  it('add 分支必须用真实昵称命名（拿不到才回退 id 片段）', () => {
    const status = read('src/doubao-status.ts')
    const addStart = status.indexOf("case 'add':")
    const nextCase = status.indexOf("case 'remove':", addStart)
    const addBlock = status.slice(addStart, nextCase === -1 ? undefined : nextCase)
    expect(addBlock).toContain('fetchAccountDisplayName')
    // 回退路径存在（接口拿不到名字时不至于空白）
    expect(addBlock).toMatch(/displayName\s*\?\?/)
  })

  /** 已有账号（早期用 id 片段命名的）必须能刷新昵称。 */
  it('必须提供 rename 动作刷新已有账号昵称', () => {
    const status = read('src/doubao-status.ts')
    expect(status).toContain("case 'rename':")
  })

  /** 昵称读取失败不得抛异常：账户池是增强功能，不能因上游抖动而整页失败。 */
  it('fetchAccountDisplayName 永不抛异常', () => {
    const upstream = read('src/doubao-upstream.ts')
    const fn = upstream.slice(upstream.indexOf('export async function fetchAccountDisplayName'))
    const body = fn.slice(0, fn.indexOf('\n}'))
    expect(body).toMatch(/try\s*\{/)
    expect(body).toMatch(/catch\s*\{/)
    // catch 里必须返回 undefined 而不是 throw
    expect(body).toMatch(/catch\s*\{\s*return undefined/)
  })
})

describe('规则：所有插件自有数据都在 $DSH_HOME，不得写 C 盘', () => {
  /**
   * 反例（2026-12-03 用户原话）：「把数据等内容都不要存储到 c 盘」
   *
   * 根因：13 处硬编码 `join(homedir(), '.dsh', ...)`，homedir() 在 Windows
   * 就是 C:\Users\<user>。
   */
  it('src 下不得存在 homedir()/.dsh 的路径拼接', () => {
    const sources = [
      'src/doubao-auth.ts',
      'src/doubao-auth-browser.ts',
      'src/doubao-browser-relay.ts',
      'src/doubao-shim.ts',
      'src/doubao-store.ts',
      'src/doubao-upstream.ts',
      'src/cli-doctor.ts',
    ]
    for (const file of sources) {
      if (!existsSync(join(root, file))) continue
      const text = read(file)
      // 允许 doubao-paths.ts 自己拼（那是唯一的定义处），其余文件不许
      expect(text, `${file} 不应硬编码 homedir()/.dsh`).not.toMatch(/join\(\s*homedir\(\),\s*'\.dsh'/)
    }
  })

  /**
   * 例外必须是有意的：豆包客户端自己的 skills 目录属于「客户端」而非插件数据，
   * 它必须继续保持 homedir()，因为那是客户端约定，不是我们的存储。
   */
  it('唯一允许的 homedir() 用法是豆包客户端自己的 skills 目录', () => {
    const upstream = read('src/doubao-upstream.ts')
    expect(upstream).toContain("join(homedir(), 'Doubao', 'skills')")
  })

  /** 数据根解析顺序：显式环境变量 > $DSH_HOME > ~/.dsh（最后兜底）。 */
  it('数据根解析必须支持 DSH_DOUBAO_DATA_DIR 与 DSH_HOME', () => {
    const paths = read('src/doubao-paths.ts')
    expect(paths).toContain('DSH_DOUBAO_DATA_DIR')
    expect(paths).toContain('DSH_HOME')
    // 空白环境变量不得把根解析到当前目录
    expect(paths).toMatch(/trim\(\)\.length\s*>\s*0/)
  })
})

describe('规则：UI 不得把「豆包客户端目录」误标为插件数据目录', () => {
  /**
   * 反例（2026-12-03 用户困惑）：「配置目录: C:\Users\...\Doubao\User Data」
   * 用户以为插件数据在 C 盘。实际那是豆包桌面客户端的安装目录（只读探测）。
   */
  it('account.profile 文案必须说明「非本插件数据」', () => {
    const locales = read('src/client/locales.ts')
    const match = /'account\.profile':\s*'([^']+)'/.exec(locales)
    expect(match).not.toBeNull()
    const label = match![1]!
    expect(label).not.toBe('配置目录')
    expect(label).toMatch(/非本插件数据|not this plugin/)
  })
})

describe('规则：账户池纯逻辑（不依赖网络与文件系统）', () => {
  it('session-dead 无冷却：等待不能修复失效登录态', async () => {
    const { exclusionOf } = await import('../src/doubao-pool.ts')
    const now = 1_000_000_000_000
    expect(exclusionOf({ outcome: 'session-dead', atMs: now }, now + 100 * 3600_000)).toBe('session-dead')
  })

  /** 内容审核 / 上下文超限 / 任务运行时不达 是「单条消息」问题，换号无用。 */
  it('非账号级失败不排除账号', async () => {
    const { exclusionOf } = await import('../src/doubao-pool.ts')
    const now = 1_000_000_000_000
    for (const outcome of ['content-blocked', 'context-overflow', 'task-runtime-unavailable'] as const) {
      expect(exclusionOf({ outcome, atMs: now }, now)).toBeUndefined()
    }
  })

  /** 额度用尽是账号级失败：冷却期内排除，冷却过后自动回池。 */
  it('额度用尽按冷却期排除，到期自动回池', async () => {
    const { exclusionOf, POOL_UNKNOWN_COOLDOWN_MS } = await import('../src/doubao-pool.ts')
    const now = 1_000_000_000_000
    expect(exclusionOf({ outcome: 'quota-exhausted', atMs: now }, now)).toBe('quota-exhausted')
    expect(exclusionOf({ outcome: 'quota-exhausted', atMs: now }, now + POOL_UNKNOWN_COOLDOWN_MS + 1)).toBeUndefined()
  })

  /** 排序必须是全序：同样输入永远同样顺序，否则同一池两次运行轮换不同。 */
  it('rankPool 对同样输入产生稳定顺序', async () => {
    const { rankPool } = await import('../src/doubao-pool.ts')
    const now = 1_000_000_000_000
    const members = [
      { account: { id: 'b', accountName: 'B' } },
      { account: { id: 'a', accountName: 'A' } },
    ]
    const first = rankPool(members, now).map(r => r.account.id)
    const second = rankPool([...members].reverse(), now).map(r => r.account.id)
    expect(first).toEqual(second)
  })
})
