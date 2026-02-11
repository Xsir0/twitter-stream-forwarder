# Twitter Stream Forwarder Chrome Extension

Chrome 扩展，用于在浏览 Twitter (X) 时监听页面上动态出现的 tweets。后端是可选组件，你可以只用前端本地缓存，也可以开启推送到自定义后端接口。

## 功能

- 使用 MutationObserver 捕获时间线中新出现的推文，包括用户名、ID、正文、媒体、互动数据等。
- 内容脚本将数据发送给后台 Service Worker 统一做去重、批量缓存与投递。
- 可配置“是否推送到后端”、批量大小、定时刷新间隔、后端接口地址、本地保存上限。
- 只有在开启推送且配置了后端地址时，后台才会按批次通过 `POST` 方式发送到后端。
- 关闭推送时自动进入纯前端模式：只保存本地缓存，不依赖后端服务。
- 本地缓存可限制最大条数，超过后自动淘汰最早记录。
- 点击扩展图标直接打开侧边栏，查看实时队列、最近推送状态，并手动触发“立即推送”或清空列表。
- 最近捕获的推文会持久化在浏览器存储中，刷新或重启后仍可继续查看；开启推送后队列同样持久化。
- 支持配置后端查询接口，侧边栏可刷新回显已存档的推文并支持删除。

## 文件结构

```
extension/
├── manifest.json         // MV3 清单
├── content-script.js     // 注入 twitter.com 页面收集推文
├── service-worker.js     // 批量队列、配置管理、推送逻辑
├── sidepanel.html        // Chrome 侧边栏界面
├── sidepanel.js          // 侧边栏逻辑
├── history.html          // 后端存档查看页面
├── history.js            // 存档页面脚本
├── options.html          // 配置页面（推送开关、本地上限、后端地址、查询/删除接口、批量大小、刷新间隔）
└── options.js            // 配置页面脚本
```

## 使用步骤

1. 打开 Chrome -> `chrome://extensions/`，开启「开发者模式」。
2. 选择“加载已解压的扩展程序”，指向此仓库中的 `extension/` 目录。
3. 打开 Twitter/X 页面，扩展会自动开始捕获。点击浏览器工具栏里的扩展图标即可打开侧边栏面板，查看推文详情并在需要时前往 `chrome://extensions/` 或侧边栏中的按钮进入“扩展程序选项”配置推送地址、查询接口、删除模板、批量大小与刷新间隔。
4. 默认可直接使用纯前端模式：在设置页关闭“推送到后端”，推文只保存到本地缓存。
5. 若需要写入你自己的服务，再在设置页开启“推送到后端”并配置 API 基础地址；只有“开关开启 + 地址已配置”时才会发送。
6. 若后端提供查询接口，可在设置中填写 GET 地址；若支持删除，在模板中使用 `{id}` 或 `{tweetId}` 代表记录标识。侧边栏提供“新标签页查看”按钮，会打开扩展内的存档页面，并支持通过 `limit`/`offset` 分页刷新、删除后端记录。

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
        "html": "<span>Tweet text…</span>"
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
        { "type": "image", "src": "https://...", "alt": "..." }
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
- 关闭推送或未配置后端地址时，扩展不会进行推送，仅保存本地缓存。
- 开启推送且配置后端地址后，扩展才会写入发送队列并推送数据。
- 本地缓存保存在 `chrome.storage` 中，数量受“本地最多保存条数”限制，超出后会自动删除最早记录。
