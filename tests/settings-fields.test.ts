/**
 * 规则：新增一个设置字段，三处必须同时改；漏一处就红。
 *
 * 反例（2026-12-04 用户报告）：
 *   「保存失败：field must be one of: enabledModelIds, toolEmulation」
 *
 * 我加了 `imageToolEnabled` 到 Config schema 和设置卡片，但漏了两处：
 *   1. `doubao-status.ts` 的 `WRITABLE_FIELDS` 白名单 → 保存直接被 400 拒掉
 *   2. `index.ts` 的 `onApplied` if/else 链 → 即使写进文件，活配置也不更新
 *      （症状：保存显示成功，但要重启才生效）
 *
 * 这类「字段名在 N 处重复」的结构靠记性解决不了，所以用测试核对三个集合：
 * Config 的字段 ⊂ (WRITABLE_FIELDS ∪ SCHEMA_ONLY_FIELDS)
 * WRITABLE_FIELDS ⊂ APPLY_SAVED_FIELD
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const read = (p: string): string => readFileSync(join(root, p), 'utf8')

/** 从 doubao-config.ts 的 Config schema 里取字段名。 */
function schemaFields(): string[] {
  const source = read('src/doubao-config.ts')
  const start = source.indexOf('export const Config: z<DoubaoSettings> = z.object({')
  expect(start).toBeGreaterThan(-1)
  const block = source.slice(start, source.indexOf('\n})', start))
  // 只取顶层的 `名字: asVolatile(`，缩进两个空格
  return [...block.matchAll(/^ {2}(\w+):\s*asVolatile\(/gm)].map(match => match[1] as string)
}

/** 从 doubao-status.ts 取 WRITABLE_FIELDS 的字面量。 */
function writableFields(): string[] {
  const source = read('src/doubao-status.ts')
  const start = source.indexOf('export const WRITABLE_FIELDS = new Set<string>([')
  expect(start).toBeGreaterThan(-1)
  const block = source.slice(start, source.indexOf('])', start))
  return [...block.matchAll(/'(\w+)'/g)].map(match => match[1] as string)
}

/** 从 index.ts 取 APPLY_SAVED_FIELD 的键。 */
function applierFields(): string[] {
  const source = read('src/index.ts')
  const start = source.indexOf('const APPLY_SAVED_FIELD')
  expect(start).toBeGreaterThan(-1)
  const block = source.slice(start, source.indexOf('\n    }', start))
  return [...block.matchAll(/^ {6}(\w+): \(/gm)].map(match => match[1] as string)
}

/**
 * 从 doubao-store.ts 取 PERSISTABLE_FIELDS。
 *
 * 这是**第三道**清单：路由层收窄浏览器权限、活配置层应用、存储层校验值类型。
 * 2026-12-04 那次三处同时漏，所以三道都要核对。
 */
function persistableFields(): string[] {
  const source = read('src/doubao-store.ts')
  const start = source.indexOf('export const PERSISTABLE_FIELDS = new Set<string>([')
  expect(start).toBeGreaterThan(-1)
  const block = source.slice(start, source.indexOf('])', start))
  // 这里写的是常量名而不是字面量，所以要把常量名映射回值
  const names: Record<string, string> = {
    ENABLED_MODEL_IDS_FIELD: 'enabledModelIds',
    TOOL_EMULATION_FIELD: 'toolEmulation',
    PROFILE_DIR_FIELD: 'profileDir',
    IMAGE_TOOL_ENABLED_FIELD: 'imageToolEnabled',
    AUTO_CHECKIN_FIELD: 'autoCheckin',
    AUTO_CHECKIN_ALLOW_RESTART_FIELD: 'autoCheckinAllowRestart',
  }
  return [...block.matchAll(/\b([A-Z][A-Z_]+_FIELD)\b/g)].map(match => names[match[1] as string] ?? `?${match[1]}`)
}

/**
 * 只在 schema 里、刻意不给浏览器写的字段。
 *
 * 加进这里必须写清理由 —— 空白名单等于「这个字段没有任何 UI 能改」，
 * 那通常意味着它只该由 Loader 配置或代码填。
 */
const SCHEMA_ONLY_FIELDS: Readonly<Record<string, string>> = {
  // 文件夹选择器随 client-cookie 路径一起去掉了；没有写者的字段只会造成
  // 「落了盘但到不了任何地方」的半生效状态。仍保留在 schema 里是因为它还能
  // 通过 Loader 配置填。
  profileDir: '没有 UI 写者，只由 Loader 配置提供',
}

describe('规则：每个 schema 字段都要有明确归属', () => {
  it('schema 字段必须落在 WRITABLE_FIELDS 或 SCHEMA_ONLY_FIELDS 里', () => {
    const fields = schemaFields()
    // 先确认解析到了东西，否则下面的断言会空转通过
    expect(fields.length).toBeGreaterThanOrEqual(4)
    expect(fields).toContain('enabledModelIds')
    expect(fields).toContain('imageToolEnabled')

    const writable = new Set(writableFields())
    const unaccounted = fields.filter(
      field => !writable.has(field) && SCHEMA_ONLY_FIELDS[field] === undefined,
    )
    expect(unaccounted, `这些字段既不可写也没说明为什么：${unaccounted.join(', ')}`).toEqual([])
  })

  /** 反向：白名单里不能有 schema 里不存在的字段（拼错了会静默失效）。 */
  it('WRITABLE_FIELDS 里的每个字段都存在于 schema', () => {
    const fields = new Set(schemaFields())
    const bogus = writableFields().filter(field => !fields.has(field))
    expect(bogus, `白名单里有 schema 不认识的字段：${bogus.join(', ')}`).toEqual([])
  })
})

describe('规则：白名单里的每个字段都要能应用到活配置', () => {
  /**
   * 反例（同一批 bug 的另一半）：字段进了白名单、文件也写成功，但
   * `onApplied` 不认识它 → `current` 不变 → 用户看到「保存成功但不生效」。
   */
  it('WRITABLE_FIELDS ⊂ APPLY_SAVED_FIELD', () => {
    const appliers = new Set(applierFields())
    const missing = writableFields().filter(field => !appliers.has(field))
    expect(missing, `这些字段存得进去但不会生效：${missing.join(', ')}`).toEqual([])
  })

  it('APPLY_SAVED_FIELD 里没有白名单之外的键（多余的 applier 是死代码）', () => {
    const writable = new Set(writableFields())
    const extra = applierFields().filter(field => !writable.has(field))
    expect(extra, `这些 applier 永远不会被触发：${extra.join(', ')}`).toEqual([])
  })
})

/**
 * 从 doubao-store.ts 取 READ_COERCERS 的键（第四道清单：读出的类型校验）。
 *
 * 这一道最隐蔽：写入、白名单、活配置都对，唯独读回来时字段被丢掉，
 * 症状是「已写入磁盘，但回读的值与提交的不一致」。
 */
function readerFields(): string[] {
  const source = read('src/doubao-store.ts')
  const start = source.indexOf('const READ_COERCERS')
  expect(start).toBeGreaterThan(-1)
  const block = source.slice(start, source.indexOf('\n}', start))
  return [...block.matchAll(/^ {2}(\w+): (?:raw|\()/gm)].map(match => match[1] as string)
}

describe('规则：每个可落盘字段都要能读回来（第四道清单）', () => {
  /**
   * 反例（2026-12-04 用户报告）：「保存失败：已写入磁盘，但回读的值与提交的不一致」。
   * 值确实写进文件了、活配置也更新了，但 `normalise()` 不认这个字段，
   * `readStoredSettings()` 读回来时把它丢了 → 卡片判定保存失败。
   */
  it('PERSISTABLE_FIELDS ⊂ READ_COERCERS', () => {
    const readers = new Set(readerFields())
    // 先确认解析到了东西
    expect(readers.size).toBeGreaterThanOrEqual(4)
    const missing = persistableFields().filter(field => !readers.has(field))
    expect(missing, `这些字段存得进去但读不回来：${missing.join(', ')}`).toEqual([])
  })

  it('READ_COERCERS 里没有落盘清单之外的键（多余的读取器是死代码）', () => {
    const persistable = new Set(persistableFields())
    const extra = readerFields().filter(field => !persistable.has(field))
    expect(extra, `这些读取器永远不会命中：${extra.join(', ')}`).toEqual([])
  })

  /** 端到端：写进文件后必须能读回同样的值（true 和 false 都不能丢）。 */
  it('imageToolEnabled 写入后能被读回', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join: pjoin } = await import('node:path')
    const dir = mkdtempSync(pjoin(tmpdir(), 'dbq-readback-'))
    const file = pjoin(dir, 'settings.json')
    try {
      const { writeStoredSetting, readStoredSettings } = await import('../src/doubao-store.ts')
      writeStoredSetting('imageToolEnabled', true, file)
      expect(readStoredSettings(file).imageToolEnabled).toBe(true)
      // `false` 不能因为「假值」被当成缺失丢掉
      writeStoredSetting('imageToolEnabled', false, file)
      expect(readStoredSettings(file).imageToolEnabled).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('规则：白名单里的每个字段都要能真正落盘（第三道清单）', () => {
  /**
   * 反例（2026-12-04 同一批 bug 的第三处，实际会在修完前两处后撞上）：
   * `writeStoredSetting` 有自己的白名单，不认新字段就抛
   * `field imageToolEnabled is not persistable` → 保存 500。
   */
  it('WRITABLE_FIELDS ⊂ PERSISTABLE_FIELDS', () => {
    const persistable = new Set(persistableFields())
    // 先确认解析到了东西
    expect(persistable.size).toBeGreaterThanOrEqual(4)
    const missing = writableFields().filter(field => !persistable.has(field))
    expect(missing, `这些字段路由放行了但存不进去：${missing.join(', ')}`).toEqual([])
  })

  it('解析出的常量名都能映射到真实字段（防止解析器静默失效）', () => {
    expect(persistableFields().some(field => field.startsWith('?'))).toBe(false)
  })
})

describe('规则：imageToolEnabled 这条链路端到端接通', () => {
  it('在 schema 里', () => {
    expect(schemaFields()).toContain('imageToolEnabled')
  })

  it('在白名单里（否则保存被 400 拒掉）', () => {
    expect(writableFields()).toContain('imageToolEnabled')
  })

  it('有 applier（否则存了要重启才生效）', () => {
    expect(applierFields()).toContain('imageToolEnabled')
  })

  it('在 PERSISTABLE_FIELDS 里（否则写入抛 not persistable）', () => {
    expect(persistableFields()).toContain('imageToolEnabled')
  })

  /** 保存后的形状检查必须认布尔值，不能落到 enabledModelIds 的数组分支。 */
  it('save 路由的 shape-check 把它当布尔处理', () => {
    const status = read('src/doubao-status.ts')
    const start = status.indexOf("const valid = field === 'enabledModelIds'")
    expect(start).toBeGreaterThan(-1)
    const block = status.slice(start, start + 300)
    // 非 enabledModelIds 的字段一律按布尔校验
    expect(block).toMatch(/:\s*typeof value === 'boolean'/)
  })

  /** 应用到活配置后，工具挂载必须跟着同步（否则开关拨了但工具还在/还没挂）。 */
  it('活配置更新后调用 syncImageTool', () => {
    const index = read('src/index.ts')
    const start = index.indexOf('const onSettingsChanged')
    const block = index.slice(start, start + 500)
    expect(block).toContain('syncImageTool(current)')
  })
})

describe('规则：错误消息要列出全部可写字段（用户能自己看出来该找谁）', () => {
  it('400 的 message 由 WRITABLE_FIELDS 动态拼出，不是硬编码两个名字', () => {
    const status = read('src/doubao-status.ts')
    expect(status).toMatch(/field must be one of: \$\{\[\.\.\.WRITABLE_FIELDS\]\.join/)
    // 反例形态：写死 'enabledModelIds, toolEmulation' 的字符串
    expect(status).not.toMatch(/field must be one of: enabledModelIds, toolEmulation'/)
  })
})
