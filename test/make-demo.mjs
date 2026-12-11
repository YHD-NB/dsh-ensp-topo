// 生成一个可直接用 eNSP 打开的示例拓扑，用于人工验收。
// 用法：node test/make-demo.mjs <输出目录>
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildTopo, parseDevices, parseLinks, portToIndex, validate } from '../core.js'

const outDir = process.argv[2] ?? 'F:\\DSH\\ensp-topology-demo'
mkdirSync(outDir, { recursive: true })

const devices = [
  { name: 'R1', model: 'AR2220' },
  { name: 'R2', model: 'AR2220' },
  { name: 'R3', model: 'AR2220' },
  { name: 'S1', model: 'S5700' },
  { name: 'PC1', model: 'PC' },
  { name: 'PC2', model: 'PC' },
]

const links = [
  { from: 'R1', fromPort: 'GE0/0/0', to: 'R2', toPort: 'GE0/0/0', media: 'Copper' },
  { from: 'R2', fromPort: 'GE0/0/1', to: 'R3', toPort: 'GE0/0/0', media: 'Copper' },
  { from: 'R2', fromPort: 'GE0/0/2', to: 'S1', toPort: 'GE0/0/1', media: 'Copper' },
  { from: 'PC1', fromPort: 'Ethernet0/0/0', to: 'S1', toPort: 'GE0/0/2', media: 'Copper' },
  { from: 'PC2', fromPort: 'Ethernet0/0/0', to: 'S1', toPort: 'GE0/0/3', media: 'Copper' },
]

const normalizedLinks = links.map((link) => {
  const a = devices.find((d) => d.name === link.from)
  const b = devices.find((d) => d.name === link.to)
  return {
    from: link.from,
    to: link.to,
    fromIndex: portToIndex(a.model, link.fromPort),
    toIndex: portToIndex(b.model, link.toPort),
    media: link.media,
  }
})

const notes = [
  'eNSP 拓扑助手示例：R1-R2-R3 串成一条链，R2 下挂 S1，S1 接两台 PC。',
  '打开后可在 eNSP 里直接补 IP 规划与路由配置。',
]

const xml = buildTopo(devices, normalizedLinks, notes)
const target = join(outDir, 'demo.topo')
writeFileSync(target, xml, 'utf8')

const check = validate({ devices: parseDevices(xml), links: parseLinks(xml) })
console.log(`已生成 ${target}`)
console.log(`设备 ${devices.length} 台，链路 ${normalizedLinks.length} 条`)
console.log(`自检：${check.errors.length === 0 ? '无错误' : '错误 -> ' + check.errors.join('; ')}`)
console.log(`警告：${check.warnings.length === 0 ? '无' : check.warnings.join('; ')}`)
