---
"rpe-redux": patch
---

### 中文

**修复**

- 在后台同步系统剪贴板前先静默检查 `clipboard-read` 权限，仅在已授权时启动轮询；若读取仍因权限被拒则立即停止后台轮询，防止浏览器或 WebView 反复弹出剪贴板权限提示框导致卡死。

### English

**Fixes**

- Gate background system clipboard polling behind a silent `clipboard-read` permission check so it starts only when permission is already granted, and stop polling immediately on permission denial to prevent repeated clipboard prompt loops in browsers and WebViews.
