# eNSP 拓扑助手

给 DSH 里的 agent 装三只手：生成、查看、检查华为 eNSP 的 `.topo` 拓扑文件。不用再让我对着 XML 手搓坐标和接口索引。

## 它解决什么问题

eNSP 的 `.topo` 是 XML，真正麻烦的是两件事：

1. **接口索引**。链路两端写的是 `srcIndex` / `tarIndex`，是设备内 **0 基**的端口序号，不是端口名。写错了，eNSP 打开后线缆要么接错口，要么根本挂不上。
2. **拓扑一致性**。设备重名、链路引用一个不存在的 id、同一个端口被两条线占着——这些问题 eNSP 打开时才暴露，排查费劲。

本插件按真实样本反推了索引规则：索引按 `slot` 内 `interface` 段的声明顺序累计；端口名到索引的换算随型号而异（交换机 `GE0/0/1` 起算 1 基，AR2220 的 `GE0/0/0` 起算 0 基）。

## 三个工具

### `ensp_topo_create`

按设备列表和链路列表生成 `.topo`。自动分配设备 GUID、画布坐标、com 端口，并按型号写标准 `slot` / `interface` 段。

```json
{
  "path": "labs/bgp-basic.topo",
  "devices": [
    { "name": "R1", "model": "AR2220" },
    { "name": "R2", "model": "AR2220" },
    { "name": "S1", "model": "S5700" }
  ],
  "links": [
    { "from": "R1", "fromPort": "GE0/0/0", "to": "R2", "toPort": "GE0/0/0" },
    { "from": "R2", "fromPort": "GE0/0/1", "to": "S1", "toPort": "GE0/0/1", "media": "Copper" }
  ],
  "notes": ["BGP 基础实验"]
}
```

链路端口可以写端口名，也可以直接写 0 基索引（`fromIndex` / `toIndex`）；两者都给时索引优先。

### `ensp_topo_inspect`

解析已有 `.topo`，返回设备（型号、坐标、端口数）、链路（两端设备与端口名）、备注文本。

### `ensp_topo_validate`

校验拓扑并返回 `errors` 与 `warnings`：

- 设备重名、设备 id 重复
- 链路引用了不存在的设备
- 自环链路
- 同一端口被重复占用
- 索引越界
- `interface` 段合计与内置型号表不符

`ok: true` 表示没有错误。

## 内置型号表

`AR201`、`AR1220`、`AR2220`、`AR2240`、`AR3260`、`S3700`、`S5700`、`AC6005`、`AP6050`、`PC`、`Laptop`、`MCS`、`Cloud`。

不在表里的型号仍可生成（按显式索引），但端口名校验与越界检查不可用。需要新型号时，在 `core.js` 的 `MODELS` 里补一条：`{ name, start, count }`，`start` 是该段第一个端口的显示编号。

## 限制

- 只读写 `.topo` 文件，不启动、不操作 eNSP 进程。
- 不生成设备配置（VRP 命令），只管拓扑骨架。
- 生成的拓扑用 eNSP 打开后，建议再在 GUI 里确认线缆两端是否落在预期端口。
- 型号端口表来自 eNSP V1.3.00 自带样本的统计，插了扩展卡的设备端口段可能不同；这类设备用 `validate` 的警告提示。
