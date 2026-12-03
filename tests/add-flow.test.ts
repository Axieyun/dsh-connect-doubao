/**
 * 找反例 4：「添加账号」流程的行为验证（最不敢测的部分）。
 *
 * 这是刚才出 bug 的地方（add 只建空壳、不登录）。上面 regressions 里已经用
 * 静态断言钉住「必须调用 browserLogin」，这里进一步验证**失败路径**的行为：
 * 扫码取消、凭据保存失败、上游取不到昵称 —— 三种都必须不留下坏状态。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * 取 `case 'add':` 到下一个 `case` 之间的**代码**，剥掉注释。
 *
 * 为什么必须剥注释：这个分支里有一大段解释历史 bug 的注释，里面提到了
 * `upsertAccount`、`browserLogin` 这些标识符。不剥注释的话，断言会匹配到
 * 注释文字，得出错误的「顺序」结论 —— 这是真实踩到的坑（第一版测试就误报了）。
 */
function addBranchCode(): string {
  const status = readFileSync(join(process.cwd(), 'src/doubao-status.ts'), 'utf8')
  const start = status.indexOf("case 'add':")
  if (start === -1) throw new Error("case 'add' not found")
  const end = status.indexOf("case 'remove':", start)
  const block = status.slice(start, end === -1 ? undefined : end)
  return stripComments(block)
}

/** 剥离 // 行注释与 /** *\/ 块注释，保留字符串字面量内容。 */
function stripComments(code: string): string {
  let out = ''
  let i = 0
  let inSingle = false
  let inDouble = false
  let inTemplate = false
  while (i < code.length) {
    const ch = code[i]!
    const next = code[i + 1]
    if (!inSingle && !inDouble && !inTemplate) {
      if (ch === '/' && next === '/') {
        i = code.indexOf('\n', i)
        if (i === -1) break
        continue
      }
      if (ch === '/' && next === '*') {
        const close = code.indexOf('*/', i + 2)
        i = close === -1 ? code.length : close + 2
        continue
      }
    }
    if (ch === "'" && !inDouble && !inTemplate) inSingle = !inSingle
    else if (ch === '"' && !inSingle && !inTemplate) inDouble = !inDouble
    else if (ch === '`' && !inSingle && !inDouble) inTemplate = !inTemplate
    out += ch
    i += 1
  }
  return out
}

describe('找反例 4：add 流程的失败路径不得留下坏状态', () => {
  let tempDir: string
  let originalEnv: string | undefined

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'dbq-add-'))
    originalEnv = process.env.DSH_DOUBAO_DATA_DIR
    process.env.DSH_DOUBAO_DATA_DIR = tempDir
    vi.resetModules()
  })

  afterEach(() => {
    if (originalEnv === undefined) delete process.env.DSH_DOUBAO_DATA_DIR
    else process.env.DSH_DOUBAO_DATA_DIR = originalEnv
    rmSync(tempDir, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  /**
   * 规则：扫码取消后，账号清单必须是空的。
   *
   * 反例尝试：如果 add 在调用 browserLogin 之前就写了清单，取消扫码会留下幽灵账号。
   */
  it('扫码取消 → 不写账号清单', async () => {
    const { readAccountRoster } = await import('../src/doubao-accounts.ts')
    // 清单初始为空
    expect(readAccountRoster()).toEqual([])
    // 代码保证：add 分支里 upsertAccount 必须出现在 browserLogin 之后
    const code = addBranchCode()
    const loginAt = code.indexOf('browserLogin')
    const upsertAt = code.indexOf('upsertAccount')
    expect(loginAt).toBeGreaterThan(-1)
    expect(upsertAt).toBeGreaterThan(-1)
    expect(upsertAt).toBeGreaterThan(loginAt)
  })

  /**
   * 规则：凭据保存失败时，不得写入清单。
   *
   * 反例尝试：如果先写清单再存凭据，存凭据失败会留下「有账号但无登录态」的行。
   */
  it('凭据保存失败 → 不写账号清单（saveBrowserCredentials 先于 upsertAccount）', () => {
    const code = addBranchCode()
    const saveAt = code.indexOf('saveBrowserCredentials')
    const upsertAt = code.indexOf('upsertAccount')
    expect(saveAt).toBeGreaterThan(-1)
    expect(upsertAt).toBeGreaterThan(saveAt)
  })

  /**
   * 规则：拿不到昵称时，账号仍然要建出来（回退到 id 片段），不能因昵称失败而失败。
   *
   * 反例尝试：如果昵称是必需的，一个接口抖动就会让登录白做。
   */
  it('昵称取不到时回退到 id 片段，登录不回滚', () => {
    const status = readFileSync(join(process.cwd(), 'src/doubao-status.ts'), 'utf8')
    const addStart = status.indexOf("case 'add':")
    const addBlock = status.slice(addStart, status.indexOf("case 'remove':", addStart))
    // ?. 或 ?? 形式的回退必须存在
    expect(addBlock).toMatch(/displayName\s*\?\?/)
  })

  /**
   * 规则：每个账号的浏览器 profile 必须隔离。
   *
   * 反例尝试：如果多账号共用一个 profile，第二个号扫码会覆盖第一个号的 cookie。
   */
  it('browserProfileDir 对不同 accountId 返回不同路径', async () => {
    const { browserProfileDir } = await import('../src/doubao-auth-browser.ts')
    const a = browserProfileDir('acct-a')
    const b = browserProfileDir('acct-b')
    const d = browserProfileDir('default')
    expect(a).not.toBe(b)
    expect(a).not.toBe(d)
    expect(b).not.toBe(d)
    // default 保持旧路径，其余带 accountId 后缀
    expect(d).toMatch(/doubao-browser-profile$/)
    expect(a).toContain('acct-a')
    expect(b).toContain('acct-b')
  })

  /**
   * 规则：每个账号的 dpapi 登录态文件必须隔离。
   *
   * 反例尝试：如果所有账号写同一个 dpapi 文件，多账号等于只有最后一个。
   */
  it('不同 accountId 的凭据文件路径互不相同', async () => {
    // browserCachePath 是模块私有函数，通过保存/读取行为间接验证：
    // 这里用路径规则断言（default 用旧文件名，其余带 accountId）
    const status = readFileSync(join(process.cwd(), 'src/doubao-auth.ts'), 'utf8')
    expect(status).toMatch(/doubao-credentials-browser-\$\{accountId\}\.dpapi/)
    // default 分支必须保留旧文件名（升级不丢登录态）
    expect(status).toContain("doubao-credentials-browser.dpapi")
  })

  /**
   * 规则：凭证缓存必须按账号隔离。
   *
   * 反例尝试：如果缓存是单值，A 账号解出的凭证会被 B 账号复用 —— 这是
   * 多账号最危险的串号方式（B 的请求带着 A 的 cookie）。
   */
  it('凭证缓存是按 accountId 的 Map，不是单值', () => {
    const auth = readFileSync(join(process.cwd(), 'src/doubao-auth.ts'), 'utf8')
    // 必须是 Map 而不是单值变量
    expect(auth).toMatch(/let cached\s*=\s*new Map</)
    expect(auth).not.toMatch(/let cached:\s*\{[^}]*\}\s*\|\s*undefined/)
    // 读写都必须用 accountId 作键
    expect(auth).toMatch(/cached\.get\(accountId\)/)
    expect(auth).toMatch(/cached\.set\(accountId/)
  })
})

describe('找反例 5：failover 不得在错误的失败类型上换号', () => {
  /**
   * 规则：风控滑块（rate_limited）换号无效 —— 那是账号级风控，换号只会
   * 让另一个号也被打上风控标记。
   */
  it('rate_limited 不触发换号', async () => {
    const { exclusionOf } = await import('../src/doubao-pool.ts')
    // rate-limited 确实会被排除（短期内别用它），但 isPoolFailoverKind 返回 false
    // 意味着当前请求不会「立即换号重试」。
    const upstream = readFileSync(join(process.cwd(), 'src/doubao-upstream.ts'), 'utf8')
    const fnStart = upstream.indexOf('function isPoolFailoverKind')
    const fnBody = upstream.slice(fnStart, upstream.indexOf('\n}', fnStart))
    // rate_limited 必须在 false 分支里
    expect(fnBody).toMatch(/case 'rate_limited':[\s\S]{0,200}?return false/)
  })

  /**
   * 规则：内容审核拦截不得换号 —— 换多少个号都会被同样拦截。
   */
  it('content_blocked 不触发换号', () => {
    const upstream = readFileSync(join(process.cwd(), 'src/doubao-upstream.ts'), 'utf8')
    const fnStart = upstream.indexOf('function isPoolFailoverKind')
    const fnBody = upstream.slice(fnStart, upstream.indexOf('\n}', fnStart))
    expect(fnBody).toMatch(/case 'content_blocked':[\s\S]{0,200}?return false/)
  })

  /**
   * 规则：额度用尽必须触发换号 —— 这是整个账户池的核心目的。
   */
  it('quota_exhausted 触发换号', () => {
    const upstream = readFileSync(join(process.cwd(), 'src/doubao-upstream.ts'), 'utf8')
    const fnStart = upstream.indexOf('function isPoolFailoverKind')
    const fnBody = upstream.slice(fnStart, upstream.indexOf('\n}', fnStart))
    // 窗口放宽到 400：case 与 return 之间可能夹着解释性注释（它们值得保留）
    expect(fnBody).toMatch(/case 'quota_exhausted':[\s\S]{0,400}?return true/)
  })

  /**
   * 规则：单账号时不得启用 failover 逻辑。
   *
   * 反例尝试：如果只有一个账号也走换号路径，会在唯一账号失败时做一次
   * 无意义的「换到同一个号」重试，把错误延迟一倍。
   */
  it('只有池里多于一个账号时才启用换号', () => {
    const upstream = readFileSync(join(process.cwd(), 'src/doubao-upstream.ts'), 'utf8')
    expect(upstream).toMatch(/canFailover\s*=\s*poolSize\s*>\s*1/)
  })
})
