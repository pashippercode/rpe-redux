---
"rpe-redux": patch
---

### 中文

**修复**

- 在后台同步系统剪贴板前先静默检查 `clipboard-read` 权限，仅在已授权时启动轮询；若读取仍因权限被拒则立即停止后台轮询，防止浏览器或 WebView 反复弹出剪贴板权限提示框导致卡死。
- 网页端在用户复制、剪切或粘贴时显示可关闭的剪贴板授权提示；权限未授予时仍保留谱面内部复制粘贴，授权成功后恢复跨谱面同步。

### English

**Fixes**

- Gate background system clipboard polling behind a silent `clipboard-read` permission check so it starts only when permission is already granted, and stop polling immediately on permission denial to prevent repeated clipboard prompt loops in browsers and WebViews.
- Show a dismissible web prompt after a copy, cut, or paste action, while keeping in-chart copy and paste available without permission and resuming cross-chart sync after approval.
