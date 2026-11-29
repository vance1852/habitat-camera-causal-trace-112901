# 河岸相机回放语言的因果断点与对照轨迹

fixtures/program.txt 保存源声明或示例规程。fixtures/records.json 保存与之对应的合成工位或业务记录。

## 交换约定

event intervals 包含左右端点。before 表示严格先于。讨论引用记录保留评论当时的证据版本。card 记录只证明有向先后，不能提供绝对时刻。

## 读取资料

使用 Node.js 24.22.2，依赖为标准库。在项目根目录运行 node --test 核对交换资料，运行 node input.mjs 可查看源声明大小及记录根字段。亦可给读取入口传入相同格式的另一个资料目录。manifest.json 保存源声明和记录原始字节的 SHA-256。

## 回放语言与调试工具

`node replay.mjs [资料目录]` 按 records.json 的 asOf 逐版本评估规程并打印报告，`--json` 输出结构化结果。小组输入另一轮合成记录时：把新的 program.txt 与 records.json 放进目录，运行 `node new-round.mjs <目录>` 重算清单封存，再用 replay.mjs 检查提出的观察顺序（写在 records.prior 中）。

规程语法（行式，# 为注释）：

- `site <点位> sequence <事件> -> <事件> ...` 声明单设备有序。
- `pair <编号>: <事件> before <事件>` 声明跨设备配对（借调卡或抄录编号）。
- `break <名> after <点位.事件> before <点位.事件> on possible|guaranteed`、`break <名> from <点位.事件> to <点位.事件> on ...` 声明希望停下检查的条件；possible 表示存在某种合法顺序触发，guaranteed 表示所有合法顺序都触发。

语义与标识约定：

- 合法回放是时间强制边与因果边共同偏序的线性扩展。能确定先后时，报告区分依据来自时间证据还是因果约束（time / causal / time+causal / combined）。
- 使所有顺序失效的约束按环定位，逐条给出来源（序列行号、配对编号、抄录卡版本、时间证据区间）。冲突只隔离环上的事件，环外事件与未接到点位之外的其他相机线仍可查询。
- records.prior 中的既往讨论按 asOf 逐版本复验：保留讨论当时的事件与前提快照，对新证据给出合法反例或确认仍成立；复验建议（suggestions）指向应去补证的观察点。
- 现场记录标记为 field-record，重新排列的解释标记为 interpretation（interp# 编号，只含回放位置）。推得的位置不写成照片真实时刻。
