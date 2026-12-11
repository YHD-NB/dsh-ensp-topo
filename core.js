/**
 * eNSP 拓扑核心逻辑：XML 读写、端口索引换算、校验。
 * 不依赖 DSH 运行时，可被离线测试直接 import。
 *
 * .topo 格式依据本机 eNSP V1.3.00 的真实样本（examples/*.topo）反推：
 *   <topo version="1.2.00.300">
 *     <devices><dev ...><slot number="slot17" isMainBoard="1">
 *       <interface sztype="Ethernet" interfacename="GE" count="24" />
 *     </slot></dev></devices>
 *     <lines><line srcDeviceID="..." destDeviceID="...">
 *       <interfacePair lineName="Copper" srcIndex="0" ... tarIndex="0" ... />
 *     </line></lines>
 *     <shapes /><txttips />
 *   </topo>
 *
 * 关键规则（对 40 个样本统计验证）：接口索引是 0 基的设备内端口序号，
 * 按 slot 内 interface 段的声明顺序累计；端口名到索引的换算随型号而异
 * （交换机 GE0/0/1 起为 1 基，AR2220 的 GE0/0/0 起为 0 基）。
 */

import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'

/* ------------------------------------------------------------------ */
/* 型号表：端口段按声明顺序累计，start 是该段第一个端口的显示编号。      */
/* ------------------------------------------------------------------ */

const MODELS = {
  AR201: { bootmode: 0, ifaces: [{ name: 'Ethernet', start: 0, count: 8 }, { name: 'Ethernet', start: 8, count: 1 }] },
  AR1220: { bootmode: 0, ifaces: [{ name: 'GE', start: 0, count: 2 }, { name: 'Ethernet', start: 0, count: 8 }] },
  AR2220: { bootmode: 0, ifaces: [{ name: 'GE', start: 0, count: 1 }, { name: 'GE', start: 1, count: 2 }] },
  AR2240: { bootmode: 0, ifaces: [{ name: 'GE', start: 0, count: 1 }, { name: 'GE', start: 1, count: 3 }] },
  AR3260: { bootmode: 0, ifaces: [{ name: 'GE', start: 0, count: 1 }, { name: 'GE', start: 1, count: 3 }] },
  S3700: { bootmode: 1, ifaces: [{ name: 'Ethernet', start: 1, count: 22 }, { name: 'GE', start: 1, count: 2 }] },
  S5700: { bootmode: 1, ifaces: [{ name: 'GE', start: 1, count: 24 }] },
  AC6005: { bootmode: 1, ifaces: [{ name: 'GE', start: 1, count: 8 }] },
  AP6050: { bootmode: 1, ifaces: [{ name: 'GE', start: 1, count: 2 }] },
  PC: { bootmode: 0, ifaces: [{ name: 'Ethernet', start: 0, count: 1 }] },
  Laptop: { bootmode: 0, ifaces: [{ name: 'Ethernet', start: 0, count: 1 }] },
  MCS: { bootmode: 0, ifaces: [{ name: 'Ethernet', start: 0, count: 1 }] },
  Cloud: { bootmode: 0, ifaces: [{ name: 'Ethernet', start: 0, count: 3 }] },
}

function modelInfo(model) {
  return Object.hasOwn(MODELS, model) ? MODELS[model] : undefined
}

function totalPorts(info) {
  let n = 0
  for (const seg of info.ifaces) n += seg.count
  return n
}

/** 端口名（如 "GE0/0/1"）→ 设备内 0 基索引；失败返回 null。 */
export function portToIndex(model, portName) {
  const info = modelInfo(model)
  if (!info) return null
  const m = /^([A-Za-z]+)0\/0\/(\d+)$/.exec(String(portName).trim())
  if (!m) return null
  const ifName = m[1]
  const num = Number(m[2])
  let offset = 0
  for (const seg of info.ifaces) {
    if (seg.name === ifName && num >= seg.start && num < seg.start + seg.count) {
      return offset + (num - seg.start)
    }
    offset += seg.count
  }
  return null
}

/** 设备内 0 基索引 → 端口名；无型号表时返回 null。 */
export function indexToPort(model, index) {
  const info = modelInfo(model)
  if (!info) return null
  let offset = 0
  for (const seg of info.ifaces) {
    if (index >= offset && index < offset + seg.count) {
      return `${seg.name}0/0/${seg.start + (index - offset)}`
    }
    offset += seg.count
  }
  return null
}

/* ------------------------------------------------------------------ */
/* 极简 XML 工具（.topo 结构固定，正则足够；不引入外部依赖）             */
/* ------------------------------------------------------------------ */

const ATTR_RE = /([A-Za-z_:][\w:.-]*)="([^"]*)"/g

function parseAttrs(source) {
  const out = {}
  ATTR_RE.lastIndex = 0
  let m
  while ((m = ATTR_RE.exec(source)) !== null) out[m[1]] = m[2]
  return out
}

function escapeAttr(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export function parseDevices(xml) {
  const devices = []
  const re = /<dev\b([^>]*)>([\s\S]*?)<\/dev>/g
  let m
  while ((m = re.exec(xml)) !== null) {
    const attrs = parseAttrs(m[1])
    const body = m[2]
    const segments = []
    const ifRe = /<interface\b([^>]*?)\/>/g
    let im
    while ((im = ifRe.exec(body)) !== null) {
      const a = parseAttrs(im[1])
      segments.push({ name: a.interfacename ?? '', count: Number(a.count ?? 0) })
    }
    devices.push({
      id: attrs.id ?? '',
      name: attrs.name ?? '',
      model: attrs.model ?? '',
      com_port: attrs.com_port ?? '',
      bootmode: attrs.bootmode ?? '',
      cx: Number(attrs.cx ?? 0),
      cy: Number(attrs.cy ?? 0),
      segments,
    })
  }
  return devices
}

export function parseLinks(xml) {
  const links = []
  const re = /<line\b([^>]*)>([\s\S]*?)<\/line>/g
  let m
  while ((m = re.exec(xml)) !== null) {
    const attrs = parseAttrs(m[1])
    const pairs = []
    const pairRe = /<interfacePair\b([^>]*?)\/>/g
    let pm
    while ((pm = pairRe.exec(m[2])) !== null) {
      const a = parseAttrs(pm[1])
      pairs.push({
        media: a.lineName ?? 'Copper',
        srcIndex: Number(a.srcIndex ?? -1),
        tarIndex: Number(a.tarIndex ?? -1),
      })
    }
    links.push({ srcDeviceID: attrs.srcDeviceID ?? '', destDeviceID: attrs.destDeviceID ?? '', pairs })
  }
  return links
}

export function parseNotes(xml) {
  const notes = []
  const re = /<txttip\b([^>]*?)\/>/g
  let m
  while ((m = re.exec(xml)) !== null) {
    const a = parseAttrs(m[1])
    if (a.content) notes.push(a.content)
  }
  return notes
}

/* ------------------------------------------------------------------ */
/* 生成 .topo                                                          */
/* ------------------------------------------------------------------ */

const LAYOUT = { dx: 220, dy: 170, cols: 4, ox: 120, oy: 120 }

function layoutPosition(index, given) {
  if (given && Number.isFinite(given.x) && Number.isFinite(given.y)) {
    return { cx: given.x, cy: given.y }
  }
  const col = index % LAYOUT.cols
  const row = Math.floor(index / LAYOUT.cols)
  return { cx: LAYOUT.ox + col * LAYOUT.dx, cy: LAYOUT.oy + row * LAYOUT.dy }
}

export function buildTopo(devices, links, notes) {
  const ids = new Map()
  const lines = []
  lines.push('<?xml version="1.0" encoding="UNICODE" ?>')
  lines.push('<topo version="1.2.00.300">')
  lines.push('    <devices>')

  devices.forEach((dev, i) => {
    const id = randomUUID().toUpperCase()
    ids.set(dev.name, id)
    const pos = layoutPosition(i, dev)
    const info = modelInfo(dev.model)
    const bootmode = info ? info.bootmode : 0
    const comPort = 2000 + i
    const editLeft = Math.round(pos.cx + 31)
    const editTop = Math.round(pos.cy + 60)

    lines.push(
      `        <dev id="${id}" name="${escapeAttr(dev.name)}" model="${escapeAttr(dev.model)}" settings="" ` +
      `com_port="${comPort}" bootmode="${bootmode}" cx="${pos.cx.toFixed(6)}" cy="${pos.cy.toFixed(6)}" ` +
      `edit_left="${editLeft}" edit_top="${editTop}">`,
    )
    lines.push('            <slot number="slot17" isMainBoard="1">')
    if (info) {
      for (const seg of info.ifaces) {
        lines.push(
          `                <interface sztype="Ethernet" interfacename="${escapeAttr(seg.name)}" count="${seg.count}" />`,
        )
      }
    } else {
      lines.push('                <interface sztype="Ethernet" interfacename="Ethernet" count="1" />')
    }
    lines.push('            </slot>')
    lines.push('        </dev>')
  })

  lines.push('    </devices>')
  lines.push('    <lines>')

  for (const link of links) {
    const srcId = ids.get(link.from)
    const destId = ids.get(link.to)
    lines.push(`        <line srcDeviceID="${srcId}" destDeviceID="${destId}">`)
    const media = link.media || 'Copper'
    lines.push(
      `            <interfacePair lineName="${escapeAttr(media)}" srcIndex="${link.fromIndex}" ` +
      `srcBoundRectIsMoved="0" srcBoundRect_X="0" srcBoundRect_Y="0" srcOffset_X="0" srcOffset_Y="0" ` +
      `tarIndex="${link.toIndex}" tarBoundRectIsMoved="0" tarBoundRect_X="0" tarBoundRect_Y="0" ` +
      `tarOffset_X="0" tarOffset_Y="0" />`,
    )
    lines.push('        </line>')
  }

  lines.push('    </lines>')
  lines.push('    <shapes />')

  if (notes && notes.length > 0) {
    lines.push('    <txttips>')
    let top = 20
    for (const note of notes) {
      lines.push(
        `        <txttip left="40" top="${top}" right="640" bottom="${top + 18}" ` +
        `content="${escapeAttr(note)}" fontname="Consolas" fontstyle="0" editsize="100" ` +
        `txtcolor="-16777216" txtbkcolor="-7278960" charset="1" />`,
      )
      top += 22
    }
    lines.push('    </txttips>')
  } else {
    lines.push('    <txttips />')
  }

  lines.push('</topo>')
  return lines.join('\n')
}

/* ------------------------------------------------------------------ */
/* 解析与校验                                                          */
/* ------------------------------------------------------------------ */

export function resolvePath(rawPath) {
  const p = String(rawPath ?? '').trim()
  if (!p) throw new Error('path 不能为空')
  const abs = isAbsolute(p) ? p : resolve(process.cwd(), p)
  if (!/\.topo$/i.test(abs)) throw new Error(`路径必须以 .topo 结尾：${abs}`)
  return abs
}

export function readTopo(absPath) {
  let text
  try {
    text = readFileSync(absPath, 'utf8')
  } catch (error) {
    throw new Error(`读取失败：${absPath}（${error.code ?? error.message}）`)
  }
  if (!text.includes('<topo')) throw new Error(`不是 eNSP 拓扑文件（缺少 <topo>）：${absPath}`)
  return text
}

export function validate(topo) {
  const errors = []
  const warnings = []
  const byName = new Map()
  const byId = new Map()
  // 设备实际声明的端口总数：以 .topo 内 interface 段为准，型号表只作参考。
  // 插了扩展卡的设备（如 AR1220 加 Serial 卡）声明数会大于基础表，此时不能按表判越界。
  const declaredPorts = (dev) => dev.segments.reduce((n, s) => n + s.count, 0)

  for (const dev of topo.devices) {
    if (!dev.name) errors.push('存在未命名设备')
    if (byName.has(dev.name)) errors.push(`设备名重复：${dev.name}`)
    byName.set(dev.name, dev)
    if (byId.has(dev.id)) errors.push(`设备 id 重复：${dev.id}`)
    byId.set(dev.id, dev)
    const info = modelInfo(dev.model)
    if (!info) {
      warnings.push(`型号 ${dev.model} 不在内置端口表中，端口名校验与换算不可用`)
    } else if (declaredPorts(dev) !== totalPorts(info)) {
      warnings.push(
        `设备 ${dev.name}（${dev.model}）声明端口 ${declaredPorts(dev)} 个，基础表 ${totalPorts(info)} 个` +
        '，可能插了扩展卡：端口名换算按基础表，建议改用 index',
      )
    }
  }

  const used = new Map()
  const usePort = (dev, index, label) => {
    const key = `${dev.name}#${index}`
    if (used.has(key)) {
      errors.push(`${label}：端口重复占用 ${dev.name} ${indexToPort(dev.model, index) ?? `index ${index}`}`)
    }
    used.set(key, label)
    const declared = declaredPorts(dev)
    const limit = declared > 0 ? declared : (modelInfo(dev.model) ? totalPorts(modelInfo(dev.model)) : 0)
    if (limit > 0 && (index < 0 || index >= limit)) {
      errors.push(`${label}：设备 ${dev.name}（${dev.model}）索引 ${index} 越界（0..${limit - 1}）`)
    }
  }

  for (const link of topo.links) {
    const a = byId.get(link.srcDeviceID)
    const b = byId.get(link.destDeviceID)
    if (!a) errors.push(`链路引用了不存在的源设备 id：${link.srcDeviceID}`)
    if (!b) errors.push(`链路引用了不存在的目标设备 id：${link.destDeviceID}`)
    if (!a || !b) continue
    if (a.id === b.id) errors.push(`设备 ${a.name} 存在自环链路`)
    for (const pair of link.pairs) {
      if (pair.srcIndex < 0) errors.push(`链路 ${a.name} 的 srcIndex 无效`)
      else usePort(a, pair.srcIndex, `链路 ${a.name}-${b.name}`)
      if (pair.tarIndex < 0) errors.push(`链路 ${a.name} 的 tarIndex 无效`)
      else usePort(b, pair.tarIndex, `链路 ${a.name}-${b.name}`)
    }
  }

  return { errors, warnings }
}

export function summarize(topo, absPath) {
  const byId = new Map(topo.devices.map((d) => [d.id, d]))
  return {
    path: absPath,
    deviceCount: topo.devices.length,
    linkCount: topo.links.length,
    devices: topo.devices.map((dev) => ({
      name: dev.name,
      model: dev.model,
      x: dev.cx,
      y: dev.cy,
      comPort: Number(dev.com_port) || null,
      portCount: dev.segments.reduce((n, s) => n + s.count, 0),
    })),
    links: topo.links.map((link) => ({
      from: byId.get(link.srcDeviceID)?.name ?? '?',
      to: byId.get(link.destDeviceID)?.name ?? '?',
      pairs: link.pairs.map((pair) => {
        const a = byId.get(link.srcDeviceID)
        const b = byId.get(link.destDeviceID)
        return {
          media: pair.media,
          fromPort: a ? (indexToPort(a.model, pair.srcIndex) ?? `index ${pair.srcIndex}`) : `index ${pair.srcIndex}`,
          toPort: b ? (indexToPort(b.model, pair.tarIndex) ?? `index ${pair.tarIndex}`) : `index ${pair.tarIndex}`,
        }
      }),
    })),
    notes: parseNotes(readTopo(absPath)),
  }
}

/* ------------------------------------------------------------------ */
/* 工具执行体（构造、解析、校验；与 DSH 解耦）                           */
/* ------------------------------------------------------------------ */

export function normalizeDevices(raw) {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error('devices 至少需要一个设备')
  const seen = new Set()
  return raw.map((dev, i) => {
    const name = String(dev?.name ?? '').trim()
    const model = String(dev?.model ?? '').trim()
    if (!name) throw new Error(`devices[${i}] 缺少 name`)
    if (!model) throw new Error(`devices[${i}]（${name}）缺少 model`)
    if (seen.has(name)) throw new Error(`设备名重复：${name}`)
    seen.add(name)
    return {
      name,
      model,
      x: Number.isFinite(dev?.x) ? Number(dev.x) : undefined,
      y: Number.isFinite(dev?.y) ? Number(dev.y) : undefined,
    }
  })
}

function toIndex(dev, portName, explicitIndex, side) {
  if (Number.isInteger(explicitIndex)) {
    if (explicitIndex < 0) throw new Error(`${dev.name} 的 ${side}Index 不能为负`)
    const info = modelInfo(dev.model)
    if (info && explicitIndex >= totalPorts(info)) {
      throw new Error(`${dev.name}（${dev.model}）${side}Index ${explicitIndex} 超出端口范围 0..${totalPorts(info) - 1}`)
    }
    return explicitIndex
  }
  if (portName !== undefined && portName !== '') {
    const idx = portToIndex(dev.model, portName)
    if (idx === null) {
      const info = modelInfo(dev.model)
      if (!info) throw new Error(`${dev.name} 的型号 ${dev.model} 不在端口表中，请直接给 ${side}Index`)
      throw new Error(`${dev.name}（${dev.model}）没有端口 ${portName}，可用端口如 ${indexToPort(dev.model, 0)}`)
    }
    return idx
  }
  throw new Error(`链路缺少 ${dev.name} 的端口：请给 ${side}Port 或 ${side}Index`)
}

export function applyCreate(args) {
  const abs = resolvePath(args.path)
  const devices = normalizeDevices(args.devices)
  const byName = new Map(devices.map((d) => [d.name, d]))
  const warnings = []

  if (!Array.isArray(args.links)) throw new Error('links 必须是数组')
  const links = args.links.map((link, i) => {
    const from = String(link?.from ?? '').trim()
    const to = String(link?.to ?? '').trim()
    if (!byName.has(from)) throw new Error(`links[${i}] 引用了不存在的设备：${from}`)
    if (!byName.has(to)) throw new Error(`links[${i}] 引用了不存在的设备：${to}`)
    const a = byName.get(from)
    const b = byName.get(to)
    if (!modelInfo(a.model)) warnings.push(`型号 ${a.model} 不在端口表中，按显式索引生成`)
    if (!modelInfo(b.model)) warnings.push(`型号 ${b.model} 不在端口表中，按显式索引生成`)
    return {
      from,
      to,
      fromIndex: toIndex(a, link?.fromPort, link?.fromIndex, 'from'),
      toIndex: toIndex(b, link?.toPort, link?.toIndex, 'to'),
      media: link?.media || 'Copper',
    }
  })

  const notes = Array.isArray(args.notes) ? args.notes.map((n) => String(n)).filter(Boolean) : []
  const xml = buildTopo(devices, links, notes)

  mkdirSync(dirname(abs), { recursive: true })
  if (args.overwrite === false) {
    try {
      readFileSync(abs)
      throw new Error(`文件已存在且 overwrite=false：${abs}`)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
  writeFileSync(abs, xml, 'utf8')

  const occupied = new Map()
  for (const link of links) {
    for (const [name, index] of [[link.from, link.fromIndex], [link.to, link.toIndex]]) {
      const key = `${name}#${index}`
      if (occupied.has(key)) warnings.push(`端口重复占用：${name} index ${index}`)
      occupied.set(key, true)
    }
  }

  return { path: abs, deviceCount: devices.length, linkCount: links.length, warnings }
}

export function applyInspect(args) {
  const abs = resolvePath(args.path)
  const xml = readTopo(abs)
  const topo = { devices: parseDevices(xml), links: parseLinks(xml) }
  return summarize(topo, abs)
}

export function applyValidate(args) {
  const abs = resolvePath(args.path)
  const xml = readTopo(abs)
  const topo = { devices: parseDevices(xml), links: parseLinks(xml) }
  const result = validate(topo)
  return { path: abs, ok: result.errors.length === 0, errors: result.errors, warnings: result.warnings }
}

export { MODELS }
