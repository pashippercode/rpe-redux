---
"rpe-redux": minor
---

### 中文

**新增**

- 新增原生噪域（`blockAreaList`）数据模型能力，包含稳定对象 ID 归一化与导出剥离、纯工厂/轨道工具、节拍与秒双向预闪（`readyFlash`）换算，以及只读 `chart.blockAreas()`、`chart.blockArea(id)` 与 `chart.read("blockAreas")` API/Schema。
- 新增 Phigros v4.0.0 官方谱面导入对 `blockAreaList` 噪域的完整解析，支持坐标系与时间换算、锚点变换、全量缓动类型（0–14）及 `isSubtract` 到 `isInvert` 的规范化转换。
- 为噪域编辑提供细粒度 `blockArea:<id>` 协作锁（前端与 Go 后端同步生效）及事务资源上限、原型污染防护与预览 LRU 淘汰机制。

### English

**Added**

- Add native noise-area (`blockAreaList`) core model support, including stable object ID normalization and export stripping, pure factory and track helpers, bidirectional `readyFlash` beat/second conversion, and read-only `chart.blockAreas()`, `chart.blockArea(id)`, and `chart.read("blockAreas")` API and schema contracts.
- Add Phigros v4.0.0 official chart `blockAreaList` import support with coordinate and timing conversion, anchored move/rotate/scale transforms, full easing coverage (0–14), and `isSubtract` to `isInvert` normalization.
- Add fine-grained `blockArea:<id>` collaboration lock scoping across TypeScript and Go, along with transaction resource limits, prototype-pollution guards, and preview plan LRU bounds.
