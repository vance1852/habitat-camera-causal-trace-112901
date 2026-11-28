# 河岸相机回放语言的因果断点与对照轨迹

fixtures/program.txt 保存源声明或示例规程。fixtures/records.json 保存与之对应的合成工位或业务记录。

## 交换约定

event intervals 包含左右端点。before 表示严格先于。讨论引用记录保留评论当时的证据版本。card 记录只证明有向先后，不能提供绝对时刻。

## 读取资料

使用 Node.js 24.22.2，依赖为标准库。在项目根目录运行 node --test 核对交换资料，运行 node input.mjs 可查看源声明大小及记录根字段。亦可给读取入口传入相同格式的另一个资料目录。manifest.json 保存源声明和记录原始字节的 SHA-256。
