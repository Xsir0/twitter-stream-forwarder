# Sync X Tweet Capture Design

## Background

当前项目已经具备两条能力线：

1. `timeline/bookmarks` 的异步列表采集
2. `HTTP relay` 的本地 REST 导出与外部控制

但这两条能力都不适合“同步抓取某一个具体帖子”的场景。用户希望保留已有能力，同时新增一个同步接口，用于抓取单条 X/Twitter 推文详情页，返回：

1. 主推文
2. 当前页面已经加载出来的评论
3. 当前页面已经加载出来的嵌套回复
4. 主推文与评论的主要互动指标
5. 如果存在引用推文，则返回引用推文的简略信息

`v1` 只支持 `x_tweet`，但架构必须为未来的更多抓取源预留扩展空间，例如：

1. `wechat_article`
2. `xiaohongshu_note`

## Goals

1. 新增同步抓取单帖能力，不影响现有 `home/bookmarks` 异步采集链路
2. 通过统一 API 支持未来新增不同来源的单页同步抓取
3. `v1` 支持 `x_tweet`
4. 返回结构化结果，适合脚本或服务直接消费
5. 保持 relay 作为控制层，不让 relay 直接承担页面抓取逻辑

## Non-goals

1. 不展开“更多回复 / 更多对话”
2. 不保证抓完整棵评论树
3. 不支持 X 以外的平台
4. 不把同步抓取结果混入现有 `recentTweets`、`queue`、`/bridge/tweets`
5. 不改现有 `home/bookmarks` 任务语义

## Architecture

### High-level flow

1. 调用方请求 `POST /bridge/capture/sync`
2. relay 生成一条 `sync_capture` 命令并等待扩展回传结果
3. extension service worker 打开目标 URL，等待页面稳定
4. service worker 向 content script 发送同步抓取请求
5. content script 根据 `sourceType` 调用对应 extractor
6. extractor 返回结构化结果
7. service worker 回传给 relay
8. relay 将结果直接返回给调用方

### Responsibility split

#### relay

负责：

1. 暴露同步抓取 REST 接口
2. 下发 `sync_capture` 命令
3. 等待结果并同步返回

不负责：

1. 打开页面
2. 解析 DOM
3. 直接抓取评论树

#### service worker

负责：

1. 创建或复用托管标签页
2. 打开目标 URL
3. 等待页面加载稳定
4. 调 content script 执行具体 extractor
5. 回收结果并回传 relay

不负责：

1. 直接解析具体页面内容
2. 把同步抓取结果混入 timeline/bookmarks 采集存储

#### content script / extractor

负责：

1. 页面内内容识别
2. `sourceType` 对应的结构化提取

`v1` 仅实现：

1. `x_tweet`

未来扩展时，每个来源走独立 extractor：

1. `x_tweet`
2. `wechat_article`
3. `xiaohongshu_note`

## API Design

### Request

`POST /bridge/capture/sync`

```json
{
  "sourceType": "x_tweet",
  "url": "https://x.com/xxx/status/1234567890",
  "timeoutSec": 20,
  "options": {
    "includeReplies": true,
    "includeNestedReplies": true,
    "includeQuotedSummary": true
  }
}
```

### Success response

```json
{
  "ok": true,
  "status": "complete",
  "sourceType": "x_tweet",
  "requestId": "sync-1740000000",
  "url": "https://x.com/xxx/status/1234567890",
  "capturedAt": "2026-03-21T10:30:00Z",
  "data": {}
}
```

### Partial timeout response

```json
{
  "ok": false,
  "status": "timeout",
  "sourceType": "x_tweet",
  "requestId": "sync-1740000000",
  "url": "https://x.com/xxx/status/1234567890",
  "error": "Capture timed out before page became stable",
  "partial": {}
}
```

### Failure response

```json
{
  "ok": false,
  "status": "failed",
  "sourceType": "x_tweet",
  "requestId": "sync-1740000000",
  "url": "https://x.com/xxx/status/1234567890",
  "error": "Root tweet not found"
}
```

### Status semantics

允许的状态：

1. `complete`
2. `timeout`
3. `failed`
4. `login_required`

## Data Model

### Root response structure

```json
{
  "entityType": "x_tweet_thread",
  "rootTweet": {},
  "replies": [],
  "page": {},
  "summary": {}
}
```

### rootTweet

字段尽量复用现有 tweet 模型：

1. `tweetId`
2. `permalink`
3. `author`
4. `content`
5. `createdAt`
6. `language`
7. `metrics`
8. `media`
9. `quotedTweet`

`metrics` 目标字段：

1. `replies`
2. `retweets`
3. `quotes`
4. `likes`
5. `bookmarks`
6. `views`

`bookmarks` 如果页面不可见，返回 `null`。

### quotedTweet

只返回简略信息，不展开评论或线程：

1. `tweetId`
2. `permalink`
3. `author`
4. `content.text`
5. `createdAt`
6. `metrics`

### replies

`replies[]` 包含当前页面已经加载出来的评论与嵌套回复，每一项结构与普通 tweet 近似，但额外带：

```json
{
  "conversation": {
    "rootTweetId": "123",
    "parentTweetId": "123",
    "depth": 1,
    "position": 0
  }
}
```

说明：

1. `rootTweetId` 一定指向主推文
2. `depth` 表示当前页面视觉层级下的嵌套深度
3. `parentTweetId` 只在可以可靠推断时填写，否则为 `null`
4. `position` 为抓取顺序位置

### page

```json
{
  "url": "https://x.com/xxx/status/123",
  "title": "...",
  "capturedAt": "...",
  "loadedReplyCount": 18
}
```

### summary

```json
{
  "replyCountLoaded": 18,
  "nestedReplyCountLoaded": 4,
  "hasMoreHiddenReplies": false
}
```

`hasMoreHiddenReplies` 仅做启发式判断，不追求 100% 精准。

## Extraction Rules

### Root tweet detection

1. 从 URL 中解析 `status/<tweetId>`
2. 在详情页里定位与该 `tweetId` 对应的主推文 article
3. 将其作为 `rootTweet`

### Reply extraction

收集当前详情页里已经加载出来的 reply article，并排除：

1. 主推文自身
2. 仅作为 quoted tweet 内部展示的嵌套 article

保留：

1. 一级评论
2. 当前页面已经显示出来的嵌套回复

### Metrics extraction

对主推文与评论统一尝试提取：

1. `replies`
2. `retweets`
3. `quotes`
4. `likes`
5. `bookmarks`
6. `views`

缺失时返回 `null`，不伪造值。

### Quoted tweet extraction

如果主推文或评论中存在引用推文：

1. 只提取引用推文摘要
2. 不递归抓取引用推文的评论或更多上下文

## Isolation Strategy

为避免未来来源耦合，本次同步抓取必须与现有列表采集彻底隔离：

1. 不写入现有 `recentTweets`
2. 不写入现有 `queue`
3. 不影响 `/bridge/tweets` 的 timeline/bookmarks 语义
4. 不复用现有 capture job 状态机
5. 新增 `sourceType -> extractor` 映射表

推荐新增的内部抽象：

1. `normalizeSyncCaptureRequest()`
2. `executeSyncCaptureRequest()`
3. `extractSyncCaptureBySourceType()`
4. `extractXTweetThread()`

未来扩展其他来源时，只需要新增 extractor，不修改现有 `x_tweet` 协议。

## Error Handling

### login_required

当页面跳到登录流或页面明显处于未登录状态时，返回：

1. `status = login_required`
2. 明确错误文案

### timeout

当页面部分加载、但在 `timeoutSec` 内没有完全稳定时：

1. 如果已有部分结果，返回 `timeout + partial`
2. 如果没有主推文结果，则直接 `failed`

### failed

常见失败场景：

1. URL 不是 tweet 详情页
2. 主推文未找到
3. content script 不可用
4. tab 加载失败
5. extractor 抛错

## Testing Strategy

`v1` 至少覆盖：

1. 普通单条 tweet，无评论
2. 单条 tweet + 多条评论
3. 评论里带嵌套回复
4. 主推文带 quoted tweet
5. 评论带 quoted tweet
6. 指标字段存在与缺失
7. 登录失效
8. 超时 partial

## File-level Implementation Scope

### relay/http_relay.py

新增：

1. `POST /bridge/capture/sync`
2. 新命令类型：`sync_capture`

### extension/service-worker.js

新增：

1. 同步抓取请求标准化
2. 同步抓取 orchestrator
3. 页面稳定等待与结果回收

### extension/content-script.js

新增：

1. 同步抓取消息入口
2. `x_tweet` extractor
3. 当前页面评论树提取逻辑

## Recommendation

按以下顺序实现：

1. relay 接口与命令协议
2. service worker 的同步抓取 orchestrator
3. content script 的 `x_tweet` extractor
4. 最小静态检查与协议级 smoke
5. 再做真实页面联调
