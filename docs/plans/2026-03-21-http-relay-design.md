# HTTP Relay Design

## Goal

在不修改 `backend/` 角色的前提下，增加一个可选的本地 HTTP relay，使外部程序可以：

- 通过 REST 启动/停止 `Home` 或 `Bookmarks` 自动采集
- 查询当前采集状态
- 读取扩展本地缓存中的最近推文

扩展仍然是采集内核；relay 只做同步、查询和命令转发。

## Architecture

1. Chrome 扩展继续负责：
   - 打开托管标签页
   - 自动滚动时间线或书签页
   - 结构化提取推文
   - 本地去重与缓存

2. 本地 relay 负责：
   - 暴露 REST 接口
   - 保存扩展同步过来的最近推文与采集状态
   - 将外部命令排队，等待扩展轮询执行

3. 扩展与 relay 的内部协议：
   - `POST /bridge/extension/sync`
   - `GET /bridge/extension/commands/next`
   - `POST /bridge/extension/commands/{id}/result`

## REST Surface

- `GET /bridge/health`
- `GET /bridge/status`
- `POST /bridge/jobs/capture/start`
- `POST /bridge/jobs/capture/pause`
- `POST /bridge/jobs/capture/resume`
- `POST /bridge/jobs/capture/stop`
- `GET /bridge/jobs/capture/status`
- `GET /bridge/tweets`
- `GET /bridge/tweets.ndjson`

## Tradeoffs

- relay 只监听 `127.0.0.1`，默认不暴露到外网。
- 扩展侧依赖 `chrome.alarms` 轮询 relay，因此空闲时命令延迟可能接近 30 秒。
- 一旦采集任务开始，扩展会在进度更新和新推文写入时主动同步，因此运行中延迟会明显更低。

## Testing

- `node --check extension/service-worker.js`
- `node --check extension/options.js`
- `python3 -m py_compile relay/http_relay.py`
- 启动 relay 后验证：
  - `GET /bridge/health`
  - `POST /bridge/jobs/capture/start`
  - `GET /bridge/status`
