// 用本机 eNSP 自带样本做真实回环：解析 → 校验，确认不是只对自造数据成立。
// 只在装了 eNSP 的机器上跑：node test/real-samples.mjs [eNSP安装目录]
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { parseDevices, parseLinks, validate } from '../core.js'

const root = process.argv[2] ?? 'D:\\Huawei\\eNSP\\examples'

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) walk(full, out)
    else if (entry.toLowerCase().endsWith('.topo')) out.push(full)
  }
  return out
}

const files = walk(root)
if (files.length === 0) {
  console.error(`没有找到 .topo 文件：${root}`)
  process.exit(1)
}

let parsedOk = 0
let failed = 0
const warnings = []

for (const file of files) {
  try {
    const xml = readFileSync(file, 'utf8')
    const devices = parseDevices(xml)
    const links = parseLinks(xml)
    if (devices.length === 0) throw new Error('解析出 0 台设备')
    const result = validate({ devices, links })
    parsedOk += 1
    if (result.errors.length > 0) warnings.push(`${file}\n  ${result.errors.join('\n  ')}`)
  } catch (error) {
    failed += 1
    console.error(`FAIL ${file}: ${error.message}`)
  }
}

console.log(`样本总数 ${files.length}，解析成功 ${parsedOk}，失败 ${failed}`)
if (warnings.length > 0) {
  console.log(`\n有校验错误的样本（${warnings.length} 个）：`)
  for (const w of warnings) console.log(w)
} else {
  console.log('所有样本校验无错误')
}
process.exit(failed === 0 ? 0 : 1)
