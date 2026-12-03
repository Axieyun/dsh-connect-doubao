/**
 * 规则：豆包自己的生图能力必须以**工具**形式暴露，且不能伪造做不到的参数。
 *
 * 背景：用户报告「豆包是有自己的生图模型的！！！请参考 WorkBuddy 插件实现
 * 豆包的！」。查证后确认：
 *   - 豆包生图链路本来就完整（`input_skill: imageGen` → Seedream → DoubaoImage[]）
 *   - 但插件**一个工具都没注册**，所以模型永远调不到它
 *
 * 本文件钉住三件事：
 *   1. 工具存在、参数与上游能力一致（没有 size、没有 image —— 上游做不到）
 *   2. 开关默认关（花用户额度），关掉时工具不注册
 *   3. 编码与「豆包 生图」模型别名完全一致（两条路径不能分叉）
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const read = (p: string): string => readFileSync(join(root, p), 'utf8')

describe('规则：生图工具存在且形状符合宿主约定', () => {
  const tool = read('src/doubao-image-tool.ts')

  it('工具名是 doubao_draw_image', () => {
    expect(tool).toMatch(/DOUBAO_IMAGE_TOOL_NAME = 'doubao_draw_image'/)
  })

  /** 宿主 ToolDefinition 的必需字段：缺 output.render 会被 register 拒掉。 */
  it('具备宿主校验的字段：output.render 是函数、output.schema 是对象', () => {
    expect(tool).toMatch(/output:\s*\{/)
    expect(tool).toMatch(/render\(/)
    expect(tool).toMatch(/schema:\s*\{/)
    // 参数与超时
    expect(tool).toMatch(/parameters:\s*\{/)
    expect(tool).toMatch(/timeoutMs:/)
    expect(tool).toMatch(/async execute\(/)
  })

  /** 结构子集刻意不 import 宿主类型，避免绑死宿主版本。 */
  it('不 import 宿主工具类型（只描述宿主会读的字段）', () => {
    expect(tool).not.toMatch(/from '@deepseek-ai\/dsh-tools'/)
  })
})

describe('规则：不提供上游做不到的参数', () => {
  const tool = read('src/doubao-image-tool.ts')
  const paramsBlock = tool.slice(
    tool.indexOf('properties: {'),
    tool.indexOf('required: ['),
  )

  /**
   * 反例：给一个传下去会被上游忽略的 size 参数 ——
   * 模型会以为自己控制了尺寸并向用户承诺具体像素。
   * 豆包的对话请求体里没有尺寸/比例字段（只有解析返回值时才出现 width/height）。
   */
  it('没有 size 参数（豆包这条路径无法指定尺寸）', () => {
    expect(paramsBlock).not.toMatch(/^\s*size:/m)
    // 但描述里必须说明这件事，否则模型会自己编
    expect(tool).toMatch(/没有 size 参数|尺寸由豆包自己定/)
  })

  /** 反例：给 image 参数但插件不支持发送图片附件。 */
  it('没有 image 参数（本插件不支持参考图输入）', () => {
    expect(paramsBlock).not.toMatch(/^\s*image:/m)
    expect(tool).toMatch(/只能文生图|没有参考图输入/)
  })

  /** 反例：编一个 credit 数字（豆包消耗的是账号额度，没有每张计价）。 */
  it('输出里没有 credit 字段', () => {
    const schemaBlock = tool.slice(tool.indexOf('output:'), tool.indexOf('timeoutMs:'))
    expect(schemaBlock).not.toMatch(/credit:/)
    expect(tool).toMatch(/不是每张单独扣钱|不回报单价/)
  })

  it('prompt 是唯一必填参数', () => {
    expect(tool).toMatch(/required: \['prompt'\]/)
  })
})

describe('规则：执行编码必须与「豆包 生图」模型别名完全一致', () => {
  const tool = read('src/doubao-image-tool.ts')
  const shim = read('src/doubao-shim.ts')

  /**
   * 两条路径分叉的后果：用户选「豆包 生图」能出图，模型调工具却出不来
   * （或少一个 deepThink:false，导致豆包先用文字回答而不画）。
   */
  it('工具用 SKILL_CARRIER_MODEL_ID + imageGen + deepThink:false', () => {
    expect(tool).toMatch(/modelKey: SKILL_CARRIER_MODEL_ID/)
    expect(tool).toMatch(/skill: 'imageGen'/)
    expect(tool).toMatch(/deepThink: false/)
  })

  it('shim 对 image-gen 别名用的是同一组编码', () => {
    expect(shim).toMatch(/modelKey: SKILL_CARRIER_MODEL_ID/)
    expect(shim).toMatch(/skill: 'imageGen'/)
    expect(shim).toMatch(/deepThink: false/)
  })

  it('工具复用 streamChat（从而复用账号池换号与登录态刷新）', () => {
    expect(tool).toMatch(/import \{ streamChat \} from '\.\/doubao-upstream\.ts'/)
    expect(tool).toMatch(/await streamChat\(/)
  })
})

describe('规则：开关默认关闭，关掉时工具不注册', () => {
  const config = read('src/doubao-config.ts')
  const index = read('src/index.ts')

  /** 花用户额度的能力，缺字段必须读成「未授权」。 */
  it('配置默认 false', () => {
    expect(config).toMatch(/imageToolEnabled: asVolatile\(z\.boolean\(\)\.default\(false\)\)/)
  })

  it('读取函数只在明确 true 时算开', () => {
    expect(config).toMatch(/return value === true/)
  })

  it('store 缺字段时读成关（不继承别的字段的默认方向）', () => {
    const store = read('src/doubao-store.ts')
    expect(store).toMatch(/imageToolEnabled: imageToolEnabledOf\(config\)/)
  })

  /** 反例：关掉后模型仍看得见工具 → 调了必失败。 */
  it('关掉时 dispose 工具', () => {
    expect(index).toMatch(/if \(!wanted && disposeImageTool !== undefined\) \{[\s\S]{0,120}disposeImageTool\(\)/)
  })

  /** tools 服务可能晚于 apply 出现，必须 inject 等它。 */
  it('用 ctx.inject([tools]) 等 service，而不是 apply 里探一下', () => {
    expect(index).toMatch(/ctx\.inject\(\['tools'\]/)
  })

  /** 设置写入后要同步挂载状态（volatile 字段不重跑 apply）。 */
  it('设置变更时同步工具挂载', () => {
    const fnStart = index.indexOf('const onSettingsChanged')
    const fnBody = index.slice(fnStart, fnStart + 600)
    expect(fnBody).toContain('syncImageTool(current)')
  })
})

describe('规则：没有图片时必须报错并带上豆包的原话', () => {
  const tool = read('src/doubao-image-tool.ts')

  /**
   * 豆包把「画不出来」当成普通文字回答，没有错误码。静默返回空会让模型
   * 以为工具成功了。
   */
  it('images 为空时抛错，并附上豆包的文字回复', () => {
    expect(tool).toMatch(/images\.length === 0/)
    expect(tool).toMatch(/its原话|它的原话是/)
  })

  it('下载失败时退回在线 URL，不丢图', () => {
    expect(tool).toMatch(/out\.push\(base\)/)
    expect(tool).toMatch(/url: image\.url/)
  })

  it('图片落盘到插件数据目录下的 doubao-images', () => {
    expect(tool).toMatch(/doubaoDataPath\('doubao-images'\)/)
  })
})
