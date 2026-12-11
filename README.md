# dsh-ensp-topo

eNSP topology assistant for [DeepSeek Harness](https://github.com/deepseek-ai/dsh): create, inspect, and validate Huawei eNSP `.topo` files from the chat.

It gives the agent three tools, so a topology can be built and checked in plain language instead of hand-editing XML and guessing interface indexes.

| Tool | What it does |
|---|---|
| `ensp_topo_create` | Builds a `.topo` from a device list and a link list; assigns device IDs, layout coordinates, com ports, and interface indexes. |
| `ensp_topo_inspect` | Parses an existing `.topo` into devices, links, ports, and notes. |
| `ensp_topo_validate` | Reports duplicate device names, dangling link references, self-loops, duplicate port use, index overflows, and port segments that disagree with the model table. |

## Why interface indexes are the hard part

In a `.topo`, each link stores `srcIndex` / `tarIndex`: the **0-based** port ordinal of the device, accumulated across the `interface` segments declared inside the device's `slot`. Port names differ by device family: switch ports start at `GE0/0/1` (1-based), while AR2220 ports start at `GE0/0/0` (0-based). Write the wrong index and eNSP either refuses the cable or attaches it to the wrong port.

This plugin encodes that mapping, so links can be written as port names and converted for you; an explicit 0-based index is also accepted when you know it.

The rules were derived from the 40 `.topo` samples shipped with eNSP V1.3.00 and verified by parsing all of them back.

## Install

Inside DSH, add a local bundle from the package directory:

1. Open **Plugins** and choose **Add plugin**.
2. Point it at this directory (or install it with `plugin_manager` / the equivalent local-directory action).
3. Enable the row.

The bundle is Host-only: it registers agent tools and needs no browser code, no build step, and no third-party dependency.

## Usage

Ask the agent for what you want:

> Build a topology: two AR2220 running OSPF, one S5700 underneath, two PCs attached.

The agent calls `ensp_topo_create`, then optionally `ensp_topo_validate`, and you open the result in eNSP.

Or call the tools with structured input:

```json
{
  "path": "labs/demo.topo",
  "devices": [
    { "name": "R1", "model": "AR2220" },
    { "name": "R2", "model": "AR2220" },
    { "name": "S1", "model": "S5700" }
  ],
  "links": [
    { "from": "R1", "fromPort": "GE0/0/0", "to": "R2", "toPort": "GE0/0/0" },
    { "from": "R2", "fromPort": "GE0/0/1", "to": "S1", "toPort": "GE0/0/1" }
  ],
  "notes": ["OSPF lab"]
}
```

## Built-in model table

`AR201`, `AR1220`, `AR2220`, `AR2240`, `AR3260`, `S3700`, `S5700`, `AC6005`, `AP6050`, `PC`, `Laptop`, `MCS`, `Cloud`.

Other models still work with explicit indexes, but port-name resolution and overflow checks are unavailable. To add a model, append `{ name, start, count }` to `MODELS` in `core.js`; `start` is the display number of the segment's first port.

## Limitations

- Reads and writes `.topo` files only; it never starts or drives the eNSP process.
- Does not generate device configuration (VRP commands); topology skeleton only.
- After opening a generated topology in eNSP, confirm the cable ends landed on the expected ports.
- The model port table reflects eNSP V1.3.00 samples; devices with expansion cards declare extra segments, and `validate` warns about those instead of failing them.

## Development

```sh
node test/core.test.mjs        # port mapping, build→parse round trip, validation cases
node test/real-samples.mjs     # optional: re-parse all .topo files from a local eNSP install
```

## License

MIT
