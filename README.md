# Twitter Stream Forwarder Chrome Extension

Chrome 扩展，用于在浏览 Twitter (X) 时监听页面上动态出现的 tweets。后端是可选组件，你可以只用前端本地缓存，也可以开启推送到自定义后端接口。

## 功能

- 使用 MutationObserver 捕获时间线中新出现的推文，包括用户名、ID、正文、媒体、互动数据等，支持 `x.com`、`twitter.com` 与 `mobile.twitter.com`。
- 正文提取会同时保留纯文本、原始 HTML 片段，以及结构化实体信息（`mentions`、`hashtags`、`cashtags`、`urls` 与顺序化 `segments`）。
- 内容脚本将数据发送给后台 Service Worker 统一做去重、批量缓存与投递。
- 可配置“是否推送到后端”、批量大小、定时刷新间隔、后端接口地址、本地保存上限。
- 只有在开启推送且配置了后端地址时，后台才会按批次通过 `POST` 方式发送到后端。
- 关闭推送时自动进入纯前端模式：只保存本地缓存，不依赖后端服务；已有待发送队列会保留，待重新开启推送后继续发送。
- 本地缓存可限制最大条数，超过后自动淘汰最早记录。
- 点击扩展图标直接打开侧边栏，查看实时队列、最近推送状态，并手动触发“立即推送”或清空列表。
- 最近捕获的推文会持久化在浏览器存储中，刷新或重启后仍可继续查看；开启推送后队列同样持久化。
- 支持配置后端查询接口，侧边栏可刷新回显已存档的推文并支持删除。
- 后端存档页提供正文/作者主搜索与可折叠高级筛选，可逐项移除当前条件；记录卡片会标注来源、语言、媒体和翻译状态，并通过详情弹窗完整阅读长文。
- 启动后端后可直接访问 `/history` 使用同一套存档能力，不依赖扩展页面或 Chrome API。

## 文件结构

```
extension/
├── manifest.json         // MV3 清单
├── content-script.js     // 注入 twitter.com 页面收集推文
├── service-worker.js     // 批量队列、配置管理、推送逻辑
├── sidepanel.html        // Chrome 侧边栏界面（队列、缓存与推送状态）
├── sidepanel.js          // 侧边栏逻辑（本地推文列表与常用操作）
├── history.html          // 后端存档查看页面
├── history.js            // 存档页面脚本
├── options.html          // 配置页面（推送开关、本地上限、后端地址、查询/删除接口、批量大小、刷新间隔）
└── options.js            // 配置页面脚本

relay/
└── http_relay.py         // 本地 HTTP relay（REST 导出 / 外部控制入口）

backend/static/
├── history.html          // 后端直接访问的 History Web 页面
└── history.js            // 同源调用后端接口的页面逻辑
```

## 使用步骤

1. 打开 Chrome -> `chrome://extensions/`，开启「开发者模式」。
2. 选择“加载已解压的扩展程序”，指向此仓库中的 `extension/` 目录。
3. 打开 Twitter/X 页面，扩展会自动开始捕获。点击浏览器工具栏里的扩展图标即可打开侧边栏面板，查看推文详情，并通过侧边栏中的设置按钮配置推送地址、缓存上限、批量大小与刷新间隔。
4. 默认可直接使用纯前端模式：在设置页关闭“推送到后端”，推文只保存到本地缓存。
5. 若需要写入你自己的服务，再在设置页开启“推送到后端”并配置 API 基础地址；只有“开关开启 + 地址已配置”时才会发送。
6. 启动仓库自带后端后，可访问 `http://localhost:8002/history` 查看、筛选、翻译、删除或导出后端存档；侧边栏仍可打开扩展内的存档页面。

> 删除模板示例：`https://api.example.com/tweets/{id}` —— 点击删除时会用实际 `id` 或 `tweetId` 替换占位符并发送 `DELETE` 请求。

## 后端接收格式

后台发送 `POST` 请求到你的接口，`Content-Type: application/json`，主体示例：

```json
{
  "reason": "batch",
  "capturedAt": "2024-05-20T12:34:56.789Z",
  "count": 3,
  "tweets": [
    {
      "tweetId": "1234567890123456789",
      "permalink": "https://twitter.com/user/status/1234567890123456789",
      "capturedAt": "2024-05-20T12:34:56.123Z",
      "author": {
        "displayName": "User Name",
        "username": "user",
        "profileUrl": "https://twitter.com/user",
        "avatarUrl": "..."
      },
      "content": {
        "text": "Tweet text...",
        "html": "<span>Tweet text…</span>",
        "entities": {
          "mentions": [{ "text": "@user", "username": "user", "url": "https://x.com/user" }],
          "hashtags": [{ "text": "#AI", "tag": "AI", "url": "https://x.com/hashtag/AI" }],
          "cashtags": [],
          "urls": [{ "text": "example.com", "url": "https://t.co/abc", "displayUrl": "example.com" }]
        },
        "segments": [
          { "type": "text", "text": "Tweet text with " },
          { "type": "mention", "text": "@user", "username": "user", "url": "https://x.com/user" }
        ]
      },
      "createdAt": "2024-05-20T12:34:01.000Z",
      "language": "en",
      "metrics": {
        "replies": 2,
        "retweets": 0,
        "quotes": 0,
        "likes": 5,
        "views": null
      },
      "media": [
        {
          "type": "video",
          "src": "blob:https://x.com/...",
          "poster": "https://pbs.twimg.com/...",
          "duration": 83.4,
          "playbackUrl": "https://video.twimg.com/...mp4"
        }
      ],
      "quotedTweet": null,
      "context": {
        "tabId": 123,
        "pageUrl": "https://twitter.com/home"
      }
    }
  ]
}
```

## 注意

- Twitter 的 DOM 结构偶尔会调整，若出现字段缺失需要根据最新结构更新选择器。
- 后端不是必需组件，可单独只使用前端扩展进行采集和本地查看。
- 关闭推送或未配置后端地址时，扩展不会进行推送，仅保存本地缓存；已进入待发送队列的数据不会被主动清空。
- 存档页中的 `content.html` 会以转义后的源码形式展示，不会直接作为扩展页面 DOM 回灌执行。
- 内容脚本会先短暂等待 X 的懒加载 DOM 稳定，并在首次采集后的 1 秒、3 秒重新检查媒体和引用推文；若后续结果更完整，会按 `tweetId` 合并补全本地缓存与后端记录。视频还会保留封面、时长以及尽力解析到的播放地址。
- Bridge/Relay 的后台兼容实现仍保留给开发调试，但不再出现在日常侧边栏和设置页中。
- 开启推送且配置后端地址后，扩展才会写入发送队列并推送数据。
- 后端推送失败时，扩展会保留本地队列并按退避策略重试，不会按固定短周期持续重试。
- 本地缓存保存在 `chrome.storage` 中，数量受“本地最多保存条数”限制，超出后会自动删除最早记录。
- 某些 X 页面媒体会使用页面上下文专属的 `blob:` URL。若能解析到 MP4，侧边栏和历史页会直接播放；否则展示 `poster` 并把点击操作回退到原推文。播放地址是尽力提取，受 X 的加载方式影响，不保证每条视频都有。

## HTTP relay（可选）

### relay 是什么

`relay` 是一个运行在你本机上的轻量 HTTP 服务。它不负责直接抓取 X 页面，而是把“扩展里的采集能力”和“扩展里的本地数据”变成可以通过 HTTP 调用的接口。

可以把三者关系理解成：

- `扩展`：真正打开 `x.com/home` 或 `x.com/i/bookmarks`，自动滚动并提取 tweets。
- `relay`：对外暴露本地 REST API，让 `curl`、Python、Node 或其他服务可以读数据、发命令。
- `backend`：可选的长期存储/服务端系统，和 relay 不是一回事。

### relay 的功能

当前 relay 支持 6 类能力：

1. 健康检查和整体状态：
   - `GET /bridge/health`
   - `GET /bridge/status`
2. 自动采集任务控制：
   - `POST /bridge/jobs/capture/start`
   - `POST /bridge/jobs/capture/pause`
   - `POST /bridge/jobs/capture/resume`
   - `POST /bridge/jobs/capture/stop`
   - `GET /bridge/jobs/capture/status`
3. 导出最近同步的 tweets：
   - `GET /bridge/tweets`
   - `GET /bridge/tweets.ndjson`
4. 同步抓取单个页面实体：
   - `POST /bridge/capture/sync`
5. 通过 HTTP 调用 Browser Bridge：
   - `POST /bridge/execute`
6. 与扩展之间的内部协议：
   - `POST /bridge/extension/sync`
   - `GET /bridge/extension/commands/next`
   - `POST /bridge/extension/commands/{id}/result`

其中前 5 类是给你或外部程序直接使用的，第 6 类是扩展内部使用，一般不需要手动调用。

### relay 不做什么

relay 本身不会：

1. 直接登录 X
2. 直接解析 X 页面 DOM
3. 单独替代扩展抓 `timeline/bookmarks`

真正抓取数据的仍然是 Chrome 扩展。relay 只是本地 API 层、命令转发层和数据导出层。

### 什么情况下需要 relay

如果你只是：

1. 在 Chrome 里打开侧边栏
2. 手动点按钮采集
3. 只看扩展本地缓存

那不需要 relay。

如果你想：

1. 用 `curl` 或脚本启动 `home/bookmarks` 自动采集
2. 通过 HTTP 拉取最近抓到的 tweets
3. 把扩展变成一个能被其他程序消费的数据源

那就需要 relay。

### 启动 relay

最常用启动命令：

```bash
python3 relay/http_relay.py --host 127.0.0.1 --port 3939 --base-path /bridge
```

常用参数：

- `--host`：监听地址，默认 `127.0.0.1`
- `--port`：监听端口，默认 `3939`
- `--base-path`：HTTP 基础路径，默认 `/bridge`
- `--state-file`：relay 状态文件，默认 `relay/data/relay-state.json`
- `--token`：可选 Bearer Token
- `--wait-timeout-sec`：同步命令等待扩展回传的超时时间

示例：

```bash
python3 relay/http_relay.py \
  --host 127.0.0.1 \
  --port 3939 \
  --base-path /bridge \
  --state-file relay/data/relay-state.json
```

### 扩展接入说明

日常侧边栏和设置页已经移除 Bridge/Relay 入口。下面内容只作为现有后台兼容实现和 relay 协议的开发参考；普通扩展使用无需启动或配置 relay。

### relay 的工作流程

典型流程如下：

1. 你调用 relay 的 REST 接口，比如 `POST /bridge/jobs/capture/start`
2. relay 把命令放进本地命令队列
3. 扩展轮询 `GET /bridge/extension/commands/next`
4. 扩展拿到命令后，在托管标签页里真正开始采集
5. 扩展通过 `POST /bridge/extension/sync` 把状态和最近 tweets 同步给 relay
6. 你再通过 `GET /bridge/tweets` 或 `GET /bridge/jobs/capture/status` 读结果

所以 relay 本质上是：

1. 命令入口
2. 状态镜像
3. 数据导出层

### REST 接口说明

#### 1. 健康检查

```bash
curl http://127.0.0.1:3939/bridge/health
```

返回示例：

```json
{
  "ok": true,
  "time": "2026-03-21T10:12:49Z"
}
```

#### 2. 整体状态

```bash
curl http://127.0.0.1:3939/bridge/status
```

返回示例：

```json
{
  "ok": true,
  "relay": {
    "basePath": "/bridge",
    "lastSyncAt": "2026-03-21T10:01:00Z",
    "pendingCommandCount": 0
  },
  "captureJob": {
    "jobId": "capture-bookmarks-2",
    "status": "running",
    "surface": "bookmarks",
    "capturedCount": 1
  },
  "exportedTweetCount": 2,
  "bridge": {
    "enabled": true,
    "adapterType": "local"
  },
  "stats": {
    "queueLength": 0,
    "recentTweetCount": 2
  }
}
```

这个接口主要用来看：

1. relay 是否在线
2. 扩展最近有没有同步
3. 当前是否有待执行命令
4. 当前自动采集任务状态

#### 3. 启动自动采集

启动首页时间线采集：

```bash
curl -X POST http://127.0.0.1:3939/bridge/jobs/capture/start \
  -H "Content-Type: application/json" \
  -d '{"surface":"home","maxTweets":50,"maxDurationSec":120}'
```

启动书签页采集：

```bash
curl -X POST http://127.0.0.1:3939/bridge/jobs/capture/start \
  -H "Content-Type: application/json" \
  -d '{"surface":"bookmarks","maxTweets":50,"maxDurationSec":120}'
```

参数说明：

- `surface`：`home` 或 `bookmarks`
- `maxTweets`：最多抓多少条
- `maxDurationSec`：任务最多跑多少秒

返回的是“命令已入队”，不是最终执行结果：

```json
{
  "ok": true,
  "command": {
    "id": "cmd-1774087680514-1",
    "type": "capture",
    "status": "pending",
    "action": "start",
    "params": {
      "surface": "bookmarks",
      "maxTweets": 5,
      "maxDurationSec": 30
    }
  }
}
```

#### 4. 暂停、继续、停止自动采集

暂停：

```bash
curl -X POST http://127.0.0.1:3939/bridge/jobs/capture/pause
```

继续：

```bash
curl -X POST http://127.0.0.1:3939/bridge/jobs/capture/resume
```

停止：

```bash
curl -X POST http://127.0.0.1:3939/bridge/jobs/capture/stop \
  -H "Content-Type: application/json" \
  -d '{"reason":"manual_stop"}'
```

#### 5. 查看自动采集任务状态

```bash
curl http://127.0.0.1:3939/bridge/jobs/capture/status
```

返回示例：

```json
{
  "ok": true,
  "job": {
    "jobId": "capture-bookmarks-2",
    "status": "running",
    "surface": "bookmarks",
    "capturedCount": 1
  }
}
```

#### 6. 读取 tweets

读取最近 20 条 bookmarks：

```bash
curl "http://127.0.0.1:3939/bridge/tweets?surface=bookmarks&limit=20"
```

读取最近 20 条 home：

```bash
curl "http://127.0.0.1:3939/bridge/tweets?surface=home&limit=20"
```

按 `jobId` 读取：

```bash
curl "http://127.0.0.1:3939/bridge/tweets?jobId=capture-bookmarks-2&limit=20"
```

按 `tweetId` 读取：

```bash
curl "http://127.0.0.1:3939/bridge/tweets?tweetId=222"
```

支持查询参数：

- `surface`
- `limit`
- `jobId`
- `tweetId`
- `since`

返回示例：

```json
{
  "ok": true,
  "items": [
    {
      "tweetId": "222",
      "permalink": "https://x.com/demo/status/222",
      "capturedAt": "2026-03-21T10:01:00Z",
      "content": {
        "text": "bookmark tweet"
      },
      "context": {
        "pageUrl": "https://x.com/i/bookmarks",
        "surface": "bookmarks",
        "jobId": "capture-bookmarks-2"
      },
      "surface": "bookmarks",
      "lastSyncedAt": "2026-03-21T10:01:00Z"
    }
  ],
  "count": 1
}
```

#### 7. NDJSON 导出

如果你要接日志管道或流式处理，可以用：

```bash
curl "http://127.0.0.1:3939/bridge/tweets.ndjson?surface=home&limit=100"
```

每一行都是一个 JSON 对象。

#### 8. 通过 relay 执行 Browser Bridge 命令

relay 还支持通过 HTTP 同步执行 Browser Bridge 命令：

```bash
curl -X POST http://127.0.0.1:3939/bridge/execute \
  -H "Content-Type: application/json" \
  -d '{
    "command": {
      "command": "navigate",
      "params": { "url": "https://x.com/home" },
      "targetMode": "managed"
    }
  }'
```

当前支持的命令与扩展内 Bridge 一致：

- `navigate`
- `tabs`
- `cookies`
- `exec`
- `screenshot`

#### 9. 同步抓取单条 tweet 详情页

如果你要的是“给一个具体 tweet URL，直接返回主帖和当前页面已加载评论”，可以用：

```bash
curl -X POST http://127.0.0.1:3939/bridge/capture/sync \
  -H "Content-Type: application/json" \
  -d '{
    "sourceType": "x_tweet",
    "url": "https://x.com/jack/status/20",
    "timeoutSec": 20,
    "options": {
      "includeReplies": true,
      "includeNestedReplies": true,
      "includeQuotedSummary": true
    }
  }'
```

当前 `v1` 只支持：

- `sourceType = x_tweet`

返回特点：

- 直接阻塞等待结果，不需要再手动走 `start -> status -> tweets`
- 返回主推文、当前页面已加载评论、当前页面已加载嵌套回复
- 在详情页内会做有限次数的自动滚动，尽量把懒加载出来的评论一起抓到
- 会尽量带上 `replies / retweets / quotes / likes / bookmarks / views`
- 如果存在引用推文，只返回引用推文的简略摘要，不展开它的评论树
- 这条能力是独立链路，不会写入 `/bridge/tweets` 的列表缓存

成功返回示例：

```json
{
  "ok": true,
  "status": "complete",
  "sourceType": "x_tweet",
  "requestId": "sync-1774087680514",
  "url": "https://x.com/jack/status/20",
  "capturedAt": "2026-03-21T11:20:00Z",
  "data": {
    "entityType": "x_tweet_thread",
    "rootTweet": {
      "tweetId": "20"
    },
    "replies": [],
    "summary": {
      "replyCountLoaded": 0,
      "nestedReplyCountLoaded": 0,
      "hasMoreHiddenReplies": false
    }
  }
}
```

超时但拿到部分结果时，会返回：

- HTTP `504`
- `status = timeout`
- `partial` 字段里带已抓到的主帖/评论

如果没有登录 X 或页面跳到了登录流，会返回：

- HTTP `422`
- `status = login_required`

### 两个最常见的完整用法

#### 用法 1：通过 HTTP 抓 bookmarks

```bash
curl -X POST http://127.0.0.1:3939/bridge/jobs/capture/start \
  -H "Content-Type: application/json" \
  -d '{"surface":"bookmarks","maxTweets":20,"maxDurationSec":120}'

curl "http://127.0.0.1:3939/bridge/jobs/capture/status"

curl "http://127.0.0.1:3939/bridge/tweets?surface=bookmarks&limit=20"
```

#### 用法 2：通过 HTTP 抓 home timeline

```bash
curl -X POST http://127.0.0.1:3939/bridge/jobs/capture/start \
  -H "Content-Type: application/json" \
  -d '{"surface":"home","maxTweets":20,"maxDurationSec":120}'

curl "http://127.0.0.1:3939/bridge/jobs/capture/status"

curl "http://127.0.0.1:3939/bridge/tweets?surface=home&limit=20"
```

### 内部接口说明

下面这组接口主要给扩展内部使用，一般不需要你手动调用：

- `POST /bridge/extension/sync`
- `GET /bridge/extension/commands/next`
- `POST /bridge/extension/commands/{id}/result`

它们的职责分别是：

1. 扩展把最近推文、Bridge 状态、采集状态同步给 relay
2. 扩展从 relay 拉取待执行命令
3. 扩展把命令执行结果回传给 relay

### 安全与边界

1. relay 默认只监听本机 `127.0.0.1`
2. 如果你设置了 `--token`，除 `/health` 外都需要带：

```text
Authorization: Bearer <token>
```

3. relay 不会替代扩展登录 X
4. relay 不会自己去抓 X 的私有 API
5. relay 保存的是扩展最近同步过来的数据镜像，不是长期数据库

### 时延与实时性

当前有两个节奏：

1. 空闲时：
   - 扩展通过 `chrome.alarms` 轮询 relay
   - 命令生效可能有最多约 30 秒延迟
2. 运行中：
   - 一旦采集任务开始
   - 扩展会在进度更新和新推文写入时主动同步
   - 实时性会明显更好

日常界面不再提供手动刷新 relay 的入口；保留此兼容链路时，需要依赖后台轮询或直接调试 Service Worker。

### 排障

如果 relay 看起来没工作，按这个顺序排查：

1. 看 relay 是否在线：

```bash
curl http://127.0.0.1:3939/bridge/health
```

2. 看 relay 是否收到扩展同步：

```bash
curl http://127.0.0.1:3939/bridge/status
```

重点看：

- `lastSyncAt`
- `pendingCommandCount`
- `captureJob`
- `exportedTweetCount`

3. 如果 `lastSyncAt` 一直是 `null`
   - 说明扩展还没成功同步到 relay
   - 需要在开发调试中检查旧配置项 `enableHttpRelaySync` 与 `relayHttpEndpoint`

4. 如果 `pendingCommandCount` 一直不降
   - 说明扩展还没成功轮询并执行 relay 命令
   - 检查 Service Worker 日志与兼容配置

5. 如果 `/tweets` 为空
   - 说明 relay 当前还没收到实际 tweet
   - 先确认采集任务真的在 `running`
   - 再看托管标签页是否真的打开到了 `home` 或 `bookmarks`
