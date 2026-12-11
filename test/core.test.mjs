import assert from 'node:assert/strict'
import {
  MODELS,
  buildTopo,
  indexToPort,
  parseDevices,
  parseLinks,
  portToIndex,
  validate,
} from '../core.js'

let passed = 0
function check(name, fn) {
  fn()
  passed += 1
  console.log(`ok - ${name}`)
}

check('S5700 端口名 1 基换算', () => {
  assert.equal(portToIndex('S5700', 'GE0/0/1'), 0)
  assert.equal(portToIndex('S5700', 'GE0/0/24'), 23)
  assert.equal(portToIndex('S5700', 'GE0/0/25'), null)
})

check('AR2220 端口名 0 基换算（两段 GE 累计）', () => {
  assert.equal(portToIndex('AR2220', 'GE0/0/0'), 0)
  assert.equal(portToIndex('AR2220', 'GE0/0/1'), 1)
  assert.equal(portToIndex('AR2220', 'GE0/0/2'), 2)
  assert.equal(portToIndex('AR2220', 'GE0/0/3'), null)
})

check('S3700 混合段：Ethernet 在前、GE 在后', () => {
  assert.equal(portToIndex('S3700', 'Ethernet0/0/1'), 0)
  assert.equal(portToIndex('S3700', 'Ethernet0/0/22'), 21)
  assert.equal(portToIndex('S3700', 'GE0/0/1'), 22)
  assert.equal(portToIndex('S3700', 'GE0/0/2'), 23)
})

check('AR1220 混合段：GE 在前、Ethernet 在后', () => {
  assert.equal(portToIndex('AR1220', 'GE0/0/0'), 0)
  assert.equal(portToIndex('AR1220', 'GE0/0/1'), 1)
  assert.equal(portToIndex('AR1220', 'Ethernet0/0/0'), 2)
  assert.equal(portToIndex('AR1220', 'Ethernet0/0/7'), 9)
})

check('未知型号返回 null', () => {
  assert.equal(portToIndex('NE40E', 'GE0/0/1'), null)
})

check('索引反向还原端口名', () => {
  assert.equal(indexToPort('S5700', 0), 'GE0/0/1')
  assert.equal(indexToPort('AR2220', 2), 'GE0/0/2')
  assert.equal(indexToPort('S3700', 22), 'GE0/0/1')
  assert.equal(indexToPort('S5700', 24), null)
})

check('生成后解析回来：设备、链路、端口一致', () => {
  const devices = [
    { name: 'R1', model: 'AR2220' },
    { name: 'R2', model: 'AR2220' },
    { name: 'S1', model: 'S5700' },
  ]
  const links = [
    { from: 'R1', to: 'R2', fromIndex: portToIndex('AR2220', 'GE0/0/0'), toIndex: portToIndex('AR2220', 'GE0/0/1'), media: 'Copper' },
    { from: 'R2', to: 'S1', fromIndex: 2, toIndex: 0, media: 'Copper' },
  ]
  const xml = buildTopo(devices, links, ['实验一'])
  const parsedDevices = parseDevices(xml)
  const parsedLinks = parseLinks(xml)
  assert.equal(parsedDevices.length, 3)
  assert.deepEqual(parsedDevices.map((d) => d.name), ['R1', 'R2', 'S1'])
  assert.deepEqual(parsedDevices.map((d) => d.model), ['AR2220', 'AR2220', 'S5700'])
  assert.equal(parsedDevices[0].segments.length, 2)
  assert.equal(parsedDevices[2].segments[0].count, 24)
  assert.equal(parsedLinks.length, 2)
  assert.equal(parsedLinks[0].pairs[0].srcIndex, 0)
  assert.equal(parsedLinks[0].pairs[0].tarIndex, 1)
  assert.equal(parsedLinks[1].pairs[0].srcIndex, 2)
  assert.equal(parsedLinks[1].pairs[0].tarIndex, 0)
  assert.ok(xml.includes('实验一'))
})

check('校验：干净的拓扑 ok', () => {
  const xml = buildTopo(
    [{ name: 'R1', model: 'AR2220' }, { name: 'R2', model: 'AR2220' }],
    [{ from: 'R1', to: 'R2', fromIndex: 0, toIndex: 0, media: 'Copper' }],
    [],
  )
  const result = validate({ devices: parseDevices(xml), links: parseLinks(xml) })
  assert.deepEqual(result.errors, [])
})

check('校验：端口重复占用报错', () => {
  const xml = buildTopo(
    [{ name: 'R1', model: 'AR2220' }, { name: 'R2', model: 'AR2220' }, { name: 'R3', model: 'AR2220' }],
    [
      { from: 'R1', to: 'R2', fromIndex: 0, toIndex: 0, media: 'Copper' },
      { from: 'R1', to: 'R3', fromIndex: 0, toIndex: 0, media: 'Copper' },
    ],
    [],
  )
  const result = validate({ devices: parseDevices(xml), links: parseLinks(xml) })
  assert.equal(result.errors.length > 0, true)
  assert.ok(result.errors.some((e) => e.includes('端口重复占用')))
})

check('校验：悬空设备引用报错', () => {
  const xml = buildTopo(
    [{ name: 'R1', model: 'AR2220' }],
    [{ from: 'R1', to: 'R2', fromIndex: 0, toIndex: 0, media: 'Copper' }],
    [],
  )
  const result = validate({ devices: parseDevices(xml), links: parseLinks(xml) })
  assert.ok(result.errors.some((e) => e.includes('不存在')))
})

check('校验：索引越界报错', () => {
  const xml = buildTopo(
    [{ name: 'R1', model: 'AR2220' }, { name: 'R2', model: 'AR2220' }],
    [{ from: 'R1', to: 'R2', fromIndex: 9, toIndex: 0, media: 'Copper' }],
    [],
  )
  const result = validate({ devices: parseDevices(xml), links: parseLinks(xml) })
  assert.ok(result.errors.some((e) => e.includes('越界')))
})

check('型号表结构自洽', () => {
  for (const [model, info] of Object.entries(MODELS)) {
    assert.ok(info.ifaces.length > 0, `${model} 没有接口段`)
    for (const seg of info.ifaces) {
      assert.ok(seg.count > 0, `${model}/${seg.name} count 必须为正`)
    }
  }
})

console.log(`\n全部通过：${passed} 项`)
