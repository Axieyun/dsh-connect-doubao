/**
 * 规则：每账号一台虚拟设备 —— 稳定、按号隔离、可覆盖、坏盐不换设备。
 *
 * 反例（本功能存在的原因）：在本模块之前，所有账号共用
 * `CLIENT_PARAMS.device_id = '2697515174213273'`。对豆包风控层来说，这等于
 * 「同一台设备登录了 N 个账号」—— 多账号最容易被识别、最容易触发 710022004。
 *
 * 参考实现：dsh-connect-workbuddy 的 device-salt / device-id / device-profile。
 * 它的注释直接点出了下面「坏盐不重新生成」「写不进盘不降级」两条，初版都踩了。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let dir = ''
let savedEnv: string | undefined

beforeEach(() => {
  savedEnv = process.env.DSH_DOUBAO_DATA_DIR
  dir = mkdtempSync(join(tmpdir(), 'dbq-device-'))
  process.env.DSH_DOUBAO_DATA_DIR = dir
})

afterEach(async () => {
  const { resetDeviceSaltCache } = await import('../src/doubao-device.ts')
  resetDeviceSaltCache()
  if (savedEnv === undefined) delete process.env.DSH_DOUBAO_DATA_DIR
  else process.env.DSH_DOUBAO_DATA_DIR = savedEnv
  rmSync(dir, { recursive: true, force: true })
})

/** 每次拿到干净的模块实例（缓存与数据目录都已重置）。 */
async function fresh() {
  const mod = await import('../src/doubao-device.ts')
  mod.resetDeviceSaltCache()
  return mod
}

describe('规则：派生值稳定且按账号隔离', () => {
  it('同账号重算得到同一个 device_id（重启/升级不变）', async () => {
    const d = await fresh()
    const first = d.deviceFor('acct-a')
    d.resetDeviceSaltCache()
    const second = d.deviceFor('acct-a')
    expect(second.deviceId).toBe(first.deviceId)
    expect(second.webId).toBe(first.webId)
  })

  it('不同账号得到不同 device_id 与 web_id', async () => {
    const d = await fresh()
    const a = d.deviceFor('acct-a')
    const b = d.deviceFor('acct-b')
    expect(a.deviceId).not.toBe(b.deviceId)
    expect(a.webId).not.toBe(b.webId)
  })

  /** 反例：换台机器必须换设备 —— 否则同一账号在所有机器上是同一个指纹。 */
  it('换盐等同于换机器：设备 id 改变', async () => {
    const d = await fresh()
    const before = d.deviceFor('acct-a')
    // 模拟另一台机器：换一个盐文件
    rmSync(join(dir, 'doubao-device-salt.json'))
    d.resetDeviceSaltCache()
    const after = d.deviceFor('acct-a')
    expect(after.deviceId).not.toBe(before.deviceId)
  })

  it('形状与豆包一致：device_id 16 位数字、web_id 19 位、fp 是 verify_ 前缀', async () => {
    const d = await fresh()
    const identity = d.deviceFor('acct-a')
    expect(identity.deviceId).toMatch(/^[1-9]\d{15}$/)
    expect(identity.webId).toMatch(/^[1-9]\d{18}$/)
    expect(identity.fingerprint).toBe(`verify_${identity.deviceId}`)
    expect(identity.teaUuid).toBe(identity.deviceId)
  })

  /** 纯函数层可独立验算（不落盘也能验证）：workbuddy 把 IO 与计算分开的理由。 */
  it('deriveDeviceId 是纯函数：同输入同输出、异用途异输出', async () => {
    const d = await fresh()
    const salt = 'a'.repeat(64)
    expect(d.deriveDeviceId('x', 'device', salt)).toBe(d.deriveDeviceId('x', 'device', salt))
    expect(d.deriveDeviceId('x', 'device', salt)).not.toBe(d.deriveDeviceId('x', 'web', salt))
    expect(d.deriveDeviceId('x', 'device', salt)).not.toBe(d.deriveDeviceId('y', 'device', salt))
  })

  it('非法盐或空 uid 直接抛错（豆包的 device_id 是必填，不存在「不发」）', async () => {
    const d = await fresh()
    expect(() => d.deriveDeviceId('x', 'device', 'short')).toThrow()
    expect(() => d.deriveDeviceId('', 'device', 'a'.repeat(64))).toThrow()
  })
})

describe('规则：坏盐绝不重新生成（否则静默换设备）', () => {
  const saltPath = () => join(dir, 'doubao-device-salt.json')

  /** 反例（初版踩过）：读不懂就重新生成 —— 一次文件损坏就换了设备。 */
  it('盐文件是坏 JSON 时判 unreadable，且不覆盖它', async () => {
    writeFileSync(saltPath(), 'broken{', 'utf8')
    const d = await fresh()
    const readout = d.ensureDeviceSalt()
    expect(readout.state).toBe('unreadable')
    // 文件内容必须原样保留 —— 用户还能自己修
    expect(readFileSync(saltPath(), 'utf8')).toBe('broken{')
  })

  it('版本号不认识时判 unreadable', async () => {
    writeFileSync(saltPath(), JSON.stringify({ version: 99, salt: 'a'.repeat(64) }), 'utf8')
    const d = await fresh()
    expect(d.ensureDeviceSalt().state).toBe('unreadable')
  })

  it('盐长度不对时判 unreadable', async () => {
    writeFileSync(saltPath(), JSON.stringify({ version: 1, salt: 'abc' }), 'utf8')
    const d = await fresh()
    expect(d.ensureDeviceSalt().state).toBe('unreadable')
  })

  /** 反例：盐不可用时用随机值 —— 每次启动换设备，比固定值更危险。 */
  it('盐不可用时退回本功能之前的固定值，且标成 fallback', async () => {
    writeFileSync(saltPath(), 'broken{', 'utf8')
    const d = await fresh()
    const identity = d.deviceFor('acct-a')
    expect(identity.source).toBe('fallback')
    expect(identity.deviceId).toBe('2697515174213273')
    expect(identity.fingerprint).toBe('verify_2697515174213273')
  })

  it('文件不存在时可以生成，并写出可读的版本化文档', async () => {
    const d = await fresh()
    const readout = d.ensureDeviceSalt()
    expect(readout.state).toBe('ok')
    expect(existsSync(saltPath())).toBe(true)
    const document = JSON.parse(readFileSync(saltPath(), 'utf8')) as Record<string, unknown>
    expect(document['version']).toBe(1)
    expect(typeof document['salt']).toBe('string')
    expect(d.isDeviceSalt(document['salt'] as string)).toBe(true)
  })
})

describe('规则：手工覆盖（齿轮）', () => {
  it('指定后生效，并标成 manual', async () => {
    const d = await fresh()
    d.setDeviceOverride('acct-a', '1234567890123456')
    const identity = d.deviceFor('acct-a')
    expect(identity.deviceId).toBe('1234567890123456')
    expect(identity.source).toBe('manual')
    expect(identity.fingerprint).toBe('verify_1234567890123456')
  })

  /** 只覆盖一个账号，不能影响别的账号。 */
  it('覆盖只作用于指定账号', async () => {
    const d = await fresh()
    const before = d.deviceFor('acct-b').deviceId
    d.setDeviceOverride('acct-a', '1234567890123456')
    expect(d.deviceFor('acct-b').deviceId).toBe(before)
  })

  it('清除后回到派生值', async () => {
    const d = await fresh()
    const derived = d.deviceFor('acct-a').deviceId
    d.setDeviceOverride('acct-a', '1234567890123456')
    d.setDeviceOverride('acct-a', null)
    const back = d.deviceFor('acct-a')
    expect(back.deviceId).toBe(derived)
    expect(back.source).toBe('derived')
  })

  /** 反例：静默接受畸形值 → 用户以为设置了，实际请求是畸形的。 */
  it('非法值抛错（15 位、含字母、0 开头都拒）', async () => {
    const d = await fresh()
    expect(() => d.setDeviceOverride('acct-a', '123456789012345')).toThrow()
    expect(() => d.setDeviceOverride('acct-a', '123456789012345a')).toThrow()
    expect(() => d.setDeviceOverride('acct-a', '0234567890123456')).toThrow()
  })

  it('覆盖文件被手改成畸形值时被忽略，不污染识别', async () => {
    const d = await fresh()
    writeFileSync(join(dir, 'doubao-device-overrides.json'), JSON.stringify({
      version: 1,
      accounts: { 'acct-a': { deviceId: 'not-a-device' }, 'acct-b': { deviceId: '1234567890123456' } },
    }), 'utf8')
    expect(d.readDeviceOverrides()).toEqual({ 'acct-b': '1234567890123456' })
    expect(d.deviceFor('acct-a').source).toBe('derived')
  })
})

describe('规则：设备字段只覆盖这四个，其余客户端常量不动', () => {
  /**
   * 反例：把 aid / version_code / channel 也「派生」一遍 —— 那些是与设备无关的
   * 客户端常量，跟着账号变只会让请求看起来更像伪造。
   */
  it('deviceQueryFor 只返回 device_id / tea_uuid / web_id / fp', async () => {
    const d = await fresh()
    expect(Object.keys(d.deviceQueryFor('acct-a')).sort()).toEqual(['device_id', 'fp', 'tea_uuid', 'web_id'])
  })
})

describe('规则：请求身份合成（composeQuery）', () => {
  it('没有浏览器指纹时用逐账号设备', async () => {
    const d = await fresh()
    const query = d.deviceQueryFor('acct-a')
    const { composeQuery } = await import('../src/doubao-upstream.ts')
    const merged = composeQuery(null, query, 'acct-a')
    expect(merged['device_id']).toBe(query['device_id'])
    // 与设备无关的常量仍在
    expect(merged['aid']).toBe('582478')
    expect(merged['channel']).toBe('win')
  })

  /** 反例：把别人的指纹套到自己账号上 —— 两个账号共享 device_id，功能白做。 */
  it('指纹属于别的账号时，设备字段换成自己的', async () => {
    const d = await fresh()
    const mine = d.deviceQueryFor('acct-b')
    const { composeQuery } = await import('../src/doubao-upstream.ts')
    const merged = composeQuery(
      { userAgent: 'UA-B', referer: 'R', accountId: 'acct-a', query: { device_id: '1111111111111111', fp: 'verify_1111111111111111', aid: '582478' } },
      mine,
      'acct-b',
    )
    expect(merged['device_id']).toBe(mine['device_id'])
    expect(merged['device_id']).not.toBe('1111111111111111')
  })

  /** 指纹属于本账号时原样使用 —— 那是这个账号真正登录过的设备。 */
  it('指纹属于本账号时用它的设备字段', async () => {
    const d = await fresh()
    const { composeQuery } = await import('../src/doubao-upstream.ts')
    const merged = composeQuery(
      { userAgent: 'UA-A', referer: 'R', accountId: 'acct-a', query: { device_id: '1111111111111111', fp: 'verify_1111111111111111' } },
      d.deviceQueryFor('acct-a'),
      'acct-a',
    )
    expect(merged['device_id']).toBe('1111111111111111')
  })

  /** 旧指纹文件没有 accountId → 认作 default 账号。 */
  it('无 accountId 的旧指纹属于 default 账号', async () => {
    const d = await fresh()
    const { composeQuery } = await import('../src/doubao-upstream.ts')
    const legacy = { userAgent: 'UA', referer: 'R', query: { device_id: '1111111111111111' } }
    expect(composeQuery(legacy, d.deviceQueryFor('default'), 'default')['device_id']).toBe('1111111111111111')
    expect(composeQuery(legacy, d.deviceQueryFor('acct-a'), 'acct-a')['device_id']).not.toBe('1111111111111111')
  })
})

describe('规则：账户池把设备身份暴露给界面（齿轮要显示当前值）', () => {
  it('poolView 返回 deviceId 与 deviceSource', async () => {
    const { readFileSync } = await import('node:fs')
    const { join: pjoin } = await import('node:path')
    const status = readFileSync(pjoin(process.cwd(), 'src/doubao-status.ts'), 'utf8')
    const start = status.indexOf('function poolView')
    const block = status.slice(start, status.indexOf('\n}', start))
    expect(block).toContain('deviceFor(')
    expect(block).toContain('deviceId')
    expect(block).toContain('deviceSource')
    expect(block).toContain('deviceSaltState')
  })

  it('路由提供 device-set 与 device-clear 两个动作', async () => {
    const { readFileSync } = await import('node:fs')
    const { join: pjoin } = await import('node:path')
    const status = readFileSync(pjoin(process.cwd(), 'src/doubao-status.ts'), 'utf8')
    expect(status).toContain("case 'device-set'")
    expect(status).toContain("case 'device-clear'")
    // 非法值翻成 400，不是静默接受
    expect(status).toMatch(/catch[\s\S]{0,200}json\(res, 400/)
  })

  it('UI 每行有齿轮，且手工值时高亮', async () => {
    const { readFileSync } = await import('node:fs')
    const { join: pjoin } = await import('node:path')
    const card = readFileSync(pjoin(process.cwd(), 'src/client/DoubaoPoolCard.tsx'), 'utf8')
    expect(card).toContain('dbq-pool-gear')
    expect(card).toContain('device-set')
    expect(card).toContain('device-clear')
    expect(card).toContain('恢复派生')
  })
})
