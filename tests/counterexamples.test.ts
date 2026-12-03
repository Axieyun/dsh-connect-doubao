/**
 * 找反例：每条规则先写成断言，再试图推翻它。
 *
 * 通过的测试 = 规则成立；失败的测试 = 找到真 bug。
 * 这里刻意挑「我以为没问题」的地方下手。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

describe('找反例 1：数据根解析在边界输入下是否稳定', () => {
  it('空白 DSH_HOME 不得把数据根解析到当前工作目录', async () => {
    const { resolveDoubaoDataDir } = await import('../src/doubao-paths.ts')
    // 反例尝试：给一个纯空格
    const dir = resolveDoubaoDataDir({ DSH_HOME: '   ' } as NodeJS.ProcessEnv)
    expect(dir).not.toBe(process.cwd())
    // 必须回退到 homedir 下，而不是 cwd
    expect(dir).toMatch(/\.dsh/)
  })

  it('空白 DSH_DOUBAO_DATA_DIR 不得覆盖 DSH_HOME', async () => {
    const { resolveDoubaoDataDir } = await import('../src/doubao-paths.ts')
    const dir = resolveDoubaoDataDir({
      DSH_DOUBAO_DATA_DIR: '  ',
      DSH_HOME: 'E:/fake-home',
    } as NodeJS.ProcessEnv)
    expect(dir).toContain('fake-home')
    expect(dir).toContain('doubao-pro')
  })

  it('显式 DSH_DOUBAO_DATA_DIR 优先级最高', async () => {
    const { resolveDoubaoDataDir } = await import('../src/doubao-paths.ts')
    const dir = resolveDoubaoDataDir({
      DSH_DOUBAO_DATA_DIR: 'D:/explicit',
      DSH_HOME: 'E:/fake-home',
    } as NodeJS.ProcessEnv)
    expect(dir.replace(/\\/g, '/')).toContain('explicit')
    // 显式路径不追加 doubao-pro 子目录
    expect(dir.replace(/\\/g, '/')).not.toContain('doubao-pro')
  })

  it('~ 展开必须生效', async () => {
    const { resolveDoubaoDataDir } = await import('../src/doubao-paths.ts')
    const { homedir } = await import('node:os')
    const dir = resolveDoubaoDataDir({ DSH_DOUBAO_DATA_DIR: '~/mydata' } as NodeJS.ProcessEnv)
    expect(dir.startsWith(homedir())).toBe(true)
    expect(dir).not.toContain('~')
  })
})

describe('找反例 2：账户池 store 在损坏文件下是否安全', () => {
  let tempDir: string
  let originalEnv: string | undefined

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'dbq-pool-'))
    originalEnv = process.env.DSH_DOUBAO_DATA_DIR
    process.env.DSH_DOUBAO_DATA_DIR = tempDir
  })

  afterEach(() => {
    if (originalEnv === undefined) delete process.env.DSH_DOUBAO_DATA_DIR
    else process.env.DSH_DOUBAO_DATA_DIR = originalEnv
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('文件不存在时读成空对象（不抛）', async () => {
    const { readPoolProbes } = await import('../src/doubao-pool-store.ts')
    expect(readPoolProbes()).toEqual({})
  })

  it('JSON 损坏时读成空对象（不抛）', async () => {
    writeFileSync(join(tempDir, 'doubao-pool.json'), '{ this is not json', 'utf8')
    const { readPoolProbes } = await import('../src/doubao-pool-store.ts')
    expect(readPoolProbes()).toEqual({})
  })

  it('版本号不符时拒绝读取（防止旧格式污染选号）', async () => {
    writeFileSync(join(tempDir, 'doubao-pool.json'), JSON.stringify({
      version: 999,
      probes: { 'acct-1': { outcome: 'ok', atMs: 1 } },
    }), 'utf8')
    const { readPoolProbes } = await import('../src/doubao-pool-store.ts')
    expect(readPoolProbes()).toEqual({})
  })

  it('单条 probe 结构非法时只丢那一条，不丢整个文件', async () => {
    writeFileSync(join(tempDir, 'doubao-pool.json'), JSON.stringify({
      version: 1,
      probes: {
        'good': { outcome: 'ok', atMs: 100 },
        'bad': { outcome: 'ok' }, // 缺 atMs
      },
    }), 'utf8')
    const { readPoolProbes } = await import('../src/doubao-pool-store.ts')
    const probes = readPoolProbes()
    expect(probes['good']).toBeDefined()
    expect(probes['bad']).toBeUndefined()
  })

  it('写入是原子的：不留 temp 文件', async () => {
    const { writePoolProbes } = await import('../src/doubao-pool-store.ts')
    writePoolProbes({ 'acct-1': { outcome: 'ok', atMs: Date.now() } })
    const files = readFileSync(join(tempDir, 'doubao-pool.json'), 'utf8')
    expect(files).toContain('acct-1')
    // 目录里不应残留 .tmp
    const dir = readdirSyncSafe(tempDir)
    expect(dir.filter(f => f.endsWith('.tmp'))).toEqual([])
  })

  it('合并规则：ok 结果不得继承旧的 retryAtMs（否则可用账号被误判冷却）', async () => {
    const { mergePoolProbe } = await import('../src/doubao-pool-store.ts')
    const merged = mergePoolProbe(
      { outcome: 'quota-exhausted', atMs: 100, retryAtMs: 9_999_999 },
      { outcome: 'ok', atMs: 200 },
    )
    expect(merged.outcome).toBe('ok')
    expect(merged.retryAtMs).toBeUndefined()
  })

  it('合并规则：瞬态网络失败不得把「额度用尽」这个结论性结果降级', async () => {
    const { mergePoolProbe } = await import('../src/doubao-pool-store.ts')
    const merged = mergePoolProbe(
      { outcome: 'quota-exhausted', atMs: 100 },
      { outcome: 'network', atMs: 200, retryAtMs: 300 },
    )
    expect(merged.outcome).toBe('quota-exhausted')
  })
})

describe('找反例 3：账号清单并发与损坏', () => {
  let tempDir: string
  let originalEnv: string | undefined

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'dbq-acct-'))
    originalEnv = process.env.DSH_DOUBAO_DATA_DIR
    process.env.DSH_DOUBAO_DATA_DIR = tempDir
  })

  afterEach(() => {
    if (originalEnv === undefined) delete process.env.DSH_DOUBAO_DATA_DIR
    else process.env.DSH_DOUBAO_DATA_DIR = originalEnv
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('清单损坏时读成空数组（不抛，插件仍能启动）', async () => {
    writeFileSync(join(tempDir, 'doubao-accounts.json'), 'not json at all', 'utf8')
    const { readAccountRoster } = await import('../src/doubao-accounts.ts')
    expect(readAccountRoster()).toEqual([])
  })

  it('upsert 同一个 id 是幂等的（改名字不产生重复行）', async () => {
    const { readAccountRoster, upsertAccount } = await import('../src/doubao-accounts.ts')
    upsertAccount({ id: 'a1', accountName: '旧名' })
    upsertAccount({ id: 'a1', accountName: '新名' })
    const list = readAccountRoster()
    expect(list.filter(a => a.id === 'a1')).toHaveLength(1)
    expect(list.find(a => a.id === 'a1')!.accountName).toBe('新名')
  })

  it('默认账号迁移是幂等的：重复调用不产生多个 default', async () => {
    const { ensureDefaultAccount, readAccountRoster } = await import('../src/doubao-accounts.ts')
    ensureDefaultAccount(() => true)
    ensureDefaultAccount(() => true)
    const defaults = readAccountRoster().filter(a => a.default === true)
    expect(defaults).toHaveLength(1)
  })

  it('没有旧登录态时不得凭空造一个默认账号', async () => {
    const { ensureDefaultAccount, readAccountRoster } = await import('../src/doubao-accounts.ts')
    ensureDefaultAccount(() => false)
    expect(readAccountRoster()).toEqual([])
  })
})

function readdirSyncSafe(dir: string): string[] {
  try {
    // 延迟导入，避免顶部少引入
    return require('node:fs').readdirSync(dir) as string[]
  } catch {
    return []
  }
}
