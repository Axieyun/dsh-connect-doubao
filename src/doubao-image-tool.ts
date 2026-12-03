/**
 * `doubao_draw_image`：把豆包自己的生图能力（Seedream）交给模型调用。
 *
 * 参考：dsh-connect-workbuddy 的 `src/image-tool.ts` —— 工具定义的结构子集
 * （name / description / parameters / output.render / timeoutMs / execute）、
 * 「本地落盘 + 返回路径」的输出形态、以及逐工具的 opt-in 开关，均沿用其做法。
 *
 * 与 workbuddy 的三处本质差异（都是上游事实，不是简化）：
 *
 *  1. **没有尺寸参数。** workbuddy 有自己的 `/v2/images/generations`，那里能指定
 *     「宽x高」。豆包客户端没有独立的生图 HTTP 端点，生图是一条带
 *     `input_skill: {skill_id:"3"}` 的普通对话轮次（见 doubao-catalog.ts），
 *     请求体里没有尺寸/比例字段可传 —— 出图尺寸由豆包自己定。所以本工具**不提供
 *     size 参数**：提供一个传下去会被忽略的参数，比不提供更糟（模型会以为自己
 *     控制了尺寸并向用户承诺）。
 *  2. **没有参考图输入。** 本插件的对话请求不携带图片附件，所以只能文生图。
 *     同样不提供 `image` 参数，理由同上。
 *  3. **没有单张计价。** 豆包消耗的是账号额度而不是「每张 N 积分」，所以输出里
 *     没有 credit 字段 —— 编一个数字比不报更糟。
 *
 * @module dsh-connect-doubao/pro-image-tool
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { doubaoDataPath } from './doubao-paths.ts'
import {
  DOUBAO_IMAGE_MODEL_ID,
  SKILL_CARRIER_MODEL_ID,
  inputSkillOf,
} from './doubao-catalog.ts'
import type { DoubaoCredentials } from './doubao-auth.ts'
import type { DoubaoImage } from './doubao-upstream.ts'
import { streamChat } from './doubao-upstream.ts'

/** The model-facing tool name. */
export const DOUBAO_IMAGE_TOOL_NAME = 'doubao_draw_image'

/** 生图超时。豆包排队 + 出图通常 10–40 秒，但要允许慢轮次。 */
const IMAGE_TOOL_TIMEOUT_MS = 180_000

/** 下载一张已生成图片的超时（只覆盖 CDN 那一次 GET）。 */
const IMAGE_DOWNLOAD_TIMEOUT_MS = 30_000

/** 宿主 ContentBlock 的最小结构（只需要文本块）。 */
export interface DoubaoImageContentBlock {
  readonly type: 'text'
  readonly text: string
}

/**
 * 宿主 `ToolDefinition` 的结构子集。
 *
 * 刻意不 import 宿主的类型：`@deepseek-ai/dsh-tools` 在运行期由宿主提供，
 * 这里只描述「宿主会读哪些字段」，避免把插件绑死在某个宿主版本的类型上。
 */
export interface DoubaoImageToolDefinition {
  readonly name: string
  readonly description: string
  readonly parameters: Record<string, unknown>
  readonly output: {
    readonly schema: Record<string, unknown>
    render(args: unknown, value: unknown): DoubaoImageContentBlock[]
  }
  readonly timeoutMs: number
  execute(args: unknown, exec: DoubaoImageToolExec): Promise<Record<string, unknown>>
}

/** 宿主传给 execute 的执行上下文里本工具用得到的部分。 */
export interface DoubaoImageToolExec {
  readonly signal?: AbortSignal
}

/** 工具运行所需的外部能力。 */
export interface DoubaoImageToolDeps {
  /** 本次调用用的登录态；由插件在每次调用时现解析（账号池可能刚换过号）。 */
  resolveCredentials?: () => DoubaoCredentials | undefined
}

/** 落盘后的图片信息。 */
interface SavedImage {
  /** 本地绝对路径（下载成功时才有）。 */
  path?: string
  /** 原始签名 URL（下载失败时模型仍可展示它）。 */
  url: string
  width?: number
  height?: number
}

/**
 * 把豆包返回的图下载到本地。
 *
 * 为什么落盘而不是只给 URL：签名 URL 虽然长期有效，但它指向豆包 CDN，
 * 用户后续打开需要登录态；本地文件才是能直接展示、能拖进别的工具的产物。
 * 下载失败不抛 —— 退回 URL，让模型至少能把它展示出来。
 */
async function saveImages(
  images: readonly DoubaoImage[],
  stamp: string,
  signal?: AbortSignal,
): Promise<SavedImage[]> {
  const dir = doubaoDataPath('doubao-images')
  const out: SavedImage[] = []
  for (const [index, image] of images.entries()) {
    const base: SavedImage = {
      url: image.url,
      ...image.width === undefined ? {} : { width: image.width },
      ...image.height === undefined ? {} : { height: image.height },
    }
    try {
      const response = await fetch(image.url, {
        signal: signal ?? AbortSignal.timeout(IMAGE_DOWNLOAD_TIMEOUT_MS),
      })
      if (!response.ok) {
        out.push(base)
        continue
      }
      const bytes = Buffer.from(await response.arrayBuffer())
      mkdirSync(dir, { recursive: true })
      const file = join(dir, `doubao-${stamp}-${index + 1}.png`)
      writeFileSync(file, bytes)
      out.push({ ...base, path: file })
    } catch {
      out.push(base)
    }
  }
  return out
}

/** 参数读数：只认结构化对象。 */
function readArgs(args: unknown): { prompt: string } {
  const record = typeof args === 'object' && args !== null ? args as Record<string, unknown> : {}
  const prompt = typeof record.prompt === 'string' ? record.prompt.trim() : ''
  if (prompt === '') throw new Error('缺少 prompt：请写明想画什么（主体、风格、构图、光线）。')
  return { prompt }
}

/**
 * 造一个 `doubao_draw_image` 工具定义。
 *
 * 执行路径与用户在模型选择器里选「豆包 生图」完全一致：一条
 * `input_skill: imageGen` 的对话轮次。这样账号池换号、风险熔断、登录态刷新
 * 全部复用同一条路径，不会出现「对话能换号、生图不能」的分叉。
 */
export function createDoubaoImageTool(deps: DoubaoImageToolDeps = {}): DoubaoImageToolDefinition {
  return {
    name: DOUBAO_IMAGE_TOOL_NAME,
    description:
      '用豆包（Seedream）生图。一次调用出 1 张或数张，由豆包决定；没有 seed、不存历史，'
      + '同一段 prompt 重调不保证一样。\n'
      + '尺寸由豆包自己定：本工具没有 size 参数，也做不到指定「宽x高」或比例。'
      + '用户要求特定比例时，可以在 prompt 里写「竖版构图」「方形构图」这类画面描述，'
      + '但那是建议不是保证，不要向用户承诺具体像素。\n'
      + '只能文生图：没有参考图输入，做不了「照着这张改」。用户要改图时如实说明这一点。\n'
      + '计费走的是账号额度，不是每张单独扣钱，所以本工具不回报单价 —— 别编数字。\n'
      + 'prompt 写主体、风格、构图、光线，控制在 300 字以内（超了后面容易被忽略）；'
      + '用户给了主体但没给风格和光线，就自己补，不要为此反问。\n'
      + '只有用户连主体都没给（只说了尺寸、比例、用途、风格）时才先问「想画什么」，别自己编一个主体去画。'
      + '「秋季新品」「高级感」这种是主题和风格，不是主体；「一束向日葵」才是主体。\n'
      + '不要在 prompt 里写「不要出现 XX」以外的硬性禁令期待；需要图上出现文字时写明确切文字和位置（10 字以内）。',
    parameters: {
      type: 'object',
      properties: {
        prompt: {
          type: 'string',
          minLength: 1,
          description:
            '画面描述（中文或英文都可以）。写清主体、风格、构图、光线。'
            + '这里只写「画什么」；尺寸做不到，别在这里写像素数。',
        },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          mode: { type: 'string', description: "固定为 'generate'（豆包这条路径只支持文生图）。" },
          model: { type: 'string', description: '实际使用的模型别名。' },
          prompt: { type: 'string', description: '实际提交的画面描述。' },
          count: { type: 'number', description: '本次返回的图片数量。' },
          images: {
            type: 'array',
            description: '返回的图片，按豆包给出的顺序。',
            items: {
              type: 'object',
              properties: {
                path: { type: 'string', description: '本地文件绝对路径；下载失败时没有该字段。' },
                url: { type: 'string', description: '原始签名 URL。' },
                width: { type: 'number', description: '像素宽（豆包给了才有）。' },
                height: { type: 'number', description: '像素高（豆包给了才有）。' },
              },
            },
          },
          hint: { type: 'string', description: '给模型的后续提示（怎么展示、注意什么）。' },
        },
      },
      render(_args: unknown, value: unknown): DoubaoImageContentBlock[] {
        const record = typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}
        const images = Array.isArray(record.images) ? record.images as SavedImage[] : []
        const lines: string[] = []
        for (const [index, image] of images.entries()) {
          const label = `豆包生图 ${index + 1}`
          // 有本地文件就引用本地文件：它不依赖登录态，也不会过期。
          lines.push(`![${label}](${(image.path ?? image.url).replace(/\\/g, '/')})`)
          if (image.path !== undefined) lines.push(`本地文件：${image.path}`)
        }
        if (lines.length === 0) lines.push('豆包这次没有返回图片。')
        const hint = typeof record.hint === 'string' ? record.hint : ''
        if (hint !== '') lines.push('', hint)
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    timeoutMs: IMAGE_TOOL_TIMEOUT_MS,
    async execute(args: unknown, exec: DoubaoImageToolExec): Promise<Record<string, unknown>> {
      const { prompt } = readArgs(args)

      const result = await streamChat(prompt, {
        // 与「豆包 生图」这个别名走完全相同的编码：载体模型 + imageGen 技能，
        // 且强制关思考，否则豆包会先用文字回答而不出图。
        modelKey: SKILL_CARRIER_MODEL_ID,
        skill: 'imageGen',
        deepThink: false,
        ...exec.signal === undefined ? {} : { signal: exec.signal },
        ...deps.resolveCredentials === undefined
          ? {}
          : (() => {
              const credentials = deps.resolveCredentials?.()
              return credentials === undefined ? {} : { credentials }
            })(),
      })

      const images = Array.isArray(result.images) ? result.images : []
      if (images.length === 0) {
        // 豆包把「画不出来」当成一次普通文字回答，没有错误码。把那句话原样带回去，
        // 否则模型会以为工具静默失败了。
        const said = result.text.trim()
        throw new Error(
          said === ''
            ? '豆包没有返回图片（也没有说明原因）。常见原因是这条描述被内容审核拦下，或账号额度已用尽。'
            : `豆包没有返回图片，它的原话是：${said.slice(0, 300)}`,
        )
      }

      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
      const saved = await saveImages(images, stamp, exec.signal)
      const local = saved.filter(image => image.path !== undefined).length

      return {
        mode: 'generate',
        model: DOUBAO_IMAGE_MODEL_ID,
        prompt,
        count: saved.length,
        images: saved,
        hint:
          (local === saved.length
            ? '图片已保存到本地，直接用 Markdown 图片语法展示给用户。'
            : '部分图片只拿到了在线地址（下载失败）；展示时用 url，并提醒用户尽快另存，'
              + '因为该地址指向豆包 CDN，后续打开需要登录态。')
          + '不要声称图片尺寸是用户要求的某个像素数——尺寸由豆包决定。',
      }
    },
  }
}

/**
 * 工具描述里用到的技能常量，导出只为让测试能断言「编码与 shim 一致」。
 *
 * 值必须与 `requestOptions` 里给 `image-gen` 别名的那组完全一样，否则
 * 「选模型生图」和「调工具生图」会产出不同形态的结果。
 */
export const DOUBAO_IMAGE_SKILL_ENCODING = {
  modelKey: SKILL_CARRIER_MODEL_ID,
  skill: 'imageGen' as const,
  hasInputSkill: inputSkillOf('imageGen') !== undefined,
} as const
