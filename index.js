/**
 * dsh-ensp-topo — 华为 eNSP 拓扑助手（Host 插件入口）。
 *
 * 只负责把 core.js 的能力包装成三个模型可调用的工具。
 *
 * 这里刻意不 import '@deepseek-ai/dsh-tools'：插件由 DSH 以 Junction 链接装进
 * profile，模块从真实路径 F:\DSH\plugins\... 解析，够不到 dsh 安装内的包。
 * ctx.tools.register 本身只要求 definition.output = { schema, render }，因此
 * 工具定义直接写成标准 JSON Schema（而不是 dsh-tools 的 DSL）即可，无需第三方依赖。
 */

import { applyCreate, applyInspect, applyValidate } from './core.js'

export const name = 'ensp-topo'
export const inject = ['tools']

const text = (value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }]

const pathProperty = { type: 'string', description: '要写入或读取的 .topo 文件路径（相对路径基于当前工作目录）。' }

function objectSchema(properties, required) {
  return { type: 'object', properties, required, additionalProperties: false }
}

export function apply(ctx) {
  ctx.tools.register({
    name: 'ensp_topo_create',
    description: '生成华为 eNSP 拓扑文件（.topo）。' +
      '按设备列表与链路列表写入标准 XML 拓扑，自动分配设备 ID、坐标、com 端口与接口索引。' +
      '链路端口可写端口名（如 GE0/0/1）或 0 基索引；两者都给时以索引为准。' +
      '生成后可用 eNSP 直接打开，再用 ensp_topo_validate 校验。',
    parameters: objectSchema({
      path: pathProperty,
      devices: {
        type: 'array',
        description: '设备列表。name 唯一；model 用 eNSP 型号名（如 AR2220、S5700、PC）。',
        items: objectSchema({
          name: { type: 'string', description: '设备名，拓扑内唯一，如 R1。' },
          model: { type: 'string', description: 'eNSP 型号，如 AR2220、S5700。' },
          x: { type: 'number', description: '画布 X 坐标，省略则自动排布。' },
          y: { type: 'number', description: '画布 Y 坐标，省略则自动排布。' },
        }, ['name', 'model']),
      },
      links: {
        type: 'array',
        description: '链路列表。每条链路连接两台设备的两个端口。',
        items: objectSchema({
          from: { type: 'string', description: '源设备名。' },
          fromPort: { type: 'string', description: '源端口名，如 GE0/0/0。' },
          fromIndex: { type: 'integer', description: '源端口 0 基索引；给了就忽略 fromPort。' },
          to: { type: 'string', description: '目标设备名。' },
          toPort: { type: 'string', description: '目标端口名。' },
          toIndex: { type: 'integer', description: '目标端口 0 基索引。' },
          media: { type: 'string', description: '线缆类型，默认 Copper（可写 Fiber）。' },
        }, ['from', 'to']),
      },
      notes: { type: 'array', description: '画布备注文本，每项一条。', items: { type: 'string' } },
      overwrite: { type: 'boolean', description: '文件已存在时是否覆盖，默认 true。' },
    }, ['path', 'devices', 'links']),
    output: {
      schema: objectSchema({
        path: { type: 'string' },
        deviceCount: { type: 'integer' },
        linkCount: { type: 'integer' },
        warnings: { type: 'array', items: { type: 'string' } },
      }, ['path', 'deviceCount', 'linkCount', 'warnings']),
      render: (_args, value) => text(
        `已生成 ${value.path}：${value.deviceCount} 台设备、${value.linkCount} 条链路。` +
        (value.warnings.length ? `\n注意：\n- ${value.warnings.join('\n- ')}` : ''),
      ),
    },
    execute(args) {
      return Promise.resolve(applyCreate(args))
    },
    presentCall: (args) => ({ card: 'generic', title: '生成 eNSP 拓扑', kind: 'other', rawInput: args }),
  })

  ctx.tools.register({
    name: 'ensp_topo_inspect',
    description: '解析 eNSP 拓扑文件（.topo），返回设备、链路、端口与备注的结构化摘要。' +
      '用于查看现成拓扑，或确认生成结果是否符合预期。',
    parameters: objectSchema({ path: pathProperty }, ['path']),
    output: {
      schema: objectSchema({
        path: { type: 'string' },
        deviceCount: { type: 'integer' },
        linkCount: { type: 'integer' },
        devices: { type: 'array', items: { type: 'object' } },
        links: { type: 'array', items: { type: 'object' } },
        notes: { type: 'array', items: { type: 'string' } },
      }, ['path', 'deviceCount', 'linkCount', 'devices', 'links', 'notes']),
      render: (_args, value) => text(
        `拓扑 ${value.path}：${value.deviceCount} 台设备、${value.linkCount} 条链路。\n` +
        value.devices.map((d) => `- ${d.name}（${d.model}）@ (${d.x}, ${d.y})`).join('\n') +
        (value.links.length
          ? `\n链路：\n${value.links.map((l) => `- ${l.from} ${l.pairs.map((p) => p.fromPort).join(',')} ↔ ${l.to} ${l.pairs.map((p) => p.toPort).join(',')}`).join('\n')}`
          : ''),
      ),
    },
    execute(args) {
      return Promise.resolve(applyInspect(args))
    },
    presentCall: (args) => ({ card: 'generic', title: '查看 eNSP 拓扑', kind: 'other', rawInput: args }),
  })

  ctx.tools.register({
    name: 'ensp_topo_validate',
    description: '校验 eNSP 拓扑文件（.topo）：设备重名、链路悬空引用、自环、端口重复占用、' +
      '索引越界、端口段数量与型号不符。返回错误与警告列表，ok 为 true 表示无错误。',
    parameters: objectSchema({ path: pathProperty }, ['path']),
    output: {
      schema: objectSchema({
        path: { type: 'string' },
        ok: { type: 'boolean' },
        errors: { type: 'array', items: { type: 'string' } },
        warnings: { type: 'array', items: { type: 'string' } },
      }, ['path', 'ok', 'errors', 'warnings']),
      render: (_args, value) => text(
        (value.ok ? `校验通过：${value.path}` : `校验失败：${value.path}`) +
        (value.errors.length ? `\n错误：\n- ${value.errors.join('\n- ')}` : '') +
        (value.warnings.length ? `\n警告：\n- ${value.warnings.join('\n- ')}` : ''),
      ),
    },
    execute(args) {
      return Promise.resolve(applyValidate(args))
    },
    presentCall: (args) => ({ card: 'generic', title: '校验 eNSP 拓扑', kind: 'other', rawInput: args }),
  })
}
