# Browser Bridge MVP Design

## Goal

为 `Twitter Stream Forwarder` 增加一个最小可用的 Browser Bridge，但它首先是扩展自己的能力，不依赖 backend、daemon 或外部 relay。MVP 目标是让扩展在真实 Chrome 会话里自行执行浏览器命令，并提供一个最小调试入口：

- `navigate`
- `exec`
- `tabs`
- `cookies`
- `screenshot`

本轮只做 MVP，不扩展到通用浏览器代理，不引入远程控制、外部命令总线或复杂会话编排。

## Scope

### In scope

- 扩展 service worker 内建 bridge executor
- 设置页增加 bridge 开关、默认目标模式和最小调试面板
- `manifest.json` 补齐 bridge 所需权限

### Out of scope

- backend / daemon / WebSocket transport
- 多工作区窗口编排
- `<all_urls>` 之外的产品化浏览器代理
- 独立 doctor 页面和复杂调试控制台

## Architecture

### Extension

扩展 service worker 直接承担 Browser Bridge executor：

1. 设置页保存 `enableBrowserBridge` 和 `bridgeTargetMode`
2. 调试面板通过 `chrome.runtime.sendMessage` 发 `bridgeExecute`
3. service worker 解析命令并调用 `chrome.tabs` / `chrome.cookies` / `chrome.debugger`
4. 返回结构化结果给设置页

默认支持两种目标模式：

- `managed`: 扩展托管标签页，尽量不打断用户当前浏览
- `active`: 当前活动标签页，适合临时调试

另外，Bridge 内部会预留一个 adapter 层：

- `local adapter`: 当前 MVP 默认实现，直接调用扩展内部 executor
- 后续可增量扩展为 `http` / `ws` / `native` adapter

这样 transport 变化不会反向污染核心命令执行逻辑。

`chrome.debugger` 用于：

- `Runtime.evaluate`
- `Page.captureScreenshot`

普通 tab 级操作使用 `chrome.tabs` 和 `chrome.cookies`。

### UX

MVP 不是只做内部 API，还要让用户自己能用：

- 设置页显示 Browser Bridge 状态摘要
- 提供 URL 导航、JS 执行、列出标签页、读取 cookies、页面截图按钮
- 截图结果在设置页直接预览
- 默认推荐托管标签页，减少“扩展乱动当前标签页”的惊扰感

## Command Model

内部消息请求统一格式：

```json
{
  "command": "exec",
  "params": {
    "expression": "document.title"
  },
  "targetTabId": null,
  "useActiveTab": false,
  "targetMode": "managed"
}
```

命令执行结果统一格式：

```json
{
  "ok": true,
  "result": {},
  "error": null
}
```

## Security

- 不引入外部命令入口，缩小攻击面
- 只在用户显式开启 Browser Bridge 时允许执行
- 默认推荐托管标签页，避免误操作当前页面
- 仍然受 Chrome 扩展权限模型约束

## Testing

本轮最小验证包括：

- `node --check` 检查扩展脚本语法
- `python -m py_compile` 检查 backend 未被破坏
- 手动 smoke：在 options 页触发 `tabs / navigate / exec / cookies / screenshot`

## Next Phase

下一阶段优先级：

1. 外部 adapter 抽象层，但不绑定 backend
2. `doctor/status` 面板
3. 真实 Chrome 会话下的提取 smoke
