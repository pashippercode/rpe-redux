---
"rpe-redux": minor
---

### 中文

**新增**

- 整合原生噪域（`blockAreaList`）到判定线单栏钻取页列表与详情页，支持紧凑态钻入噪域属性页、宽态左右并排预览，并集成激活区间与预闪编辑以及旧版噪域线一键无损迁移。
- 新增噪域舞台变换手柄覆盖层，支持预览画面直拖平移、缩放与旋转、吸附切换、局部切拍预览及草稿态实时渲染。
- 扩展多线模式与顶栏输入支持 `#` 噪域语法（含单噪域 `#i` 跳转、多噪域过滤与判定线/噪域混合表达式）以及顶栏/多线面板双通道框选；含噪域谱面中 `K` 可循环 notes / events / noise 模式。
- 新增 6 轨原生噪域事件时间轴（`active`、`moveX`、`moveY`、`rotate`、`scaleX`、`scaleY`），支持双击创建、`Q`/`R` 两步放置、边沿/整体拖拽、状态栏计数以及统一噪域事件检查器。
- 为原生噪域区间编辑器、噪域时间轴事件检查器及旧版噪域线事件检查器统一接入预闪时长秒/拍双向实时换算控件。

### English

**Added**

- Integrate native noise areas (`blockAreaList`) into the judge-line drill-down list and detail inspector, supporting compact drill-down and wide side-by-side editing, embedded active-interval authoring, and one-step undoable migration from legacy noise lines.
- Add the on-stage noise-area transform overlay with direct move/resize/rotate gizmo handles, snapping controls, stage beat scrubbing, and live draft rendering on the preview canvas.
- Extend multi-line editing and toolbar selection with `#` noise-area expressions (single `#i` focus, multi-area filters, and combined judge-line/noise expressions) plus dual-channel marquee selection across the picker and multi-line panel; `K` cycles notes, events, and noise modes when the chart has noise areas.
- Add the 6-track native noise-area event timeline (`active`, `moveX`, `moveY`, `rotate`, `scaleX`, `scaleY`) with double-click insertion, two-step `Q`/`R` placement, drag and edge trimming, status-bar readouts, and a dedicated noise event inspector.
- Add synchronized seconds/beats `readyFlash` conversion controls across the noise-area interval editor, noise timeline event inspector, and legacy noise-line event inspector.
