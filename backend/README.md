# Twitter 推文接收后端

基于 FastAPI + SQLite 的简单后端服务，用于接收 Chrome 插件推送的推文批次数据并持久化保存。

> 这是可选组件：前端扩展可以单独运行（仅本地缓存），只有在你需要服务端落库/查询/删除时才需要部署本后端。

## 启动方式

### 使用 Docker 一键部署

```bash
cd backend
docker compose up --build -d
```

- Docker 部署后默认在宿主机监听 `http://localhost:8002`（容器内部仍监听 `8000`）。
- History Web 页面地址为 `http://localhost:8002/history`。
- SQLite 数据保存在 `backend/data/`，已绑定到容器内 `/app/data`，容器重启不会丢失。
- 更新代码后重新运行 `docker compose up --build -d` 使镜像生效。

### 本地运行（可选）

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

默认会在 `backend/data/ingest.db` 中创建 SQLite 数据库。若需修改端口或监听地址，可调整 `uvicorn` 启动参数，例如 `--host 0.0.0.0 --port 9000`。

## History Web 页面

启动后端后访问 `/history`，无需安装 Chrome 扩展即可查询已经写入后端的推文。页面支持正文与作者搜索、高级筛选、无限加载、详情查看、单条删除、翻译，以及 CSV / NDJSON 导出。

Web 页面通过同源请求直接调用后端接口，不依赖 `chrome.runtime` 或浏览器扩展配置。扩展仍负责从 X 页面采集并向后端写入数据。

## 接口说明

- `GET /history`
  - 功能：打开后端存档 Web 页面。

- `POST /ingest`
  - 请求体：参照仓库根目录 `README.md` 中的推文批次格式。
  - 功能：保存推文批次及其中的推文详情。
  - 响应：`{"batchId": 1, "storedTweets": 3}`。

- `DELETE /ingest/tweets/{id}`
  - 功能：根据数据库中推文记录 ID 删除单条推文，并同步更新所属批次的计数。
  - 响应：204 No Content；若记录不存在返回 404。

- `GET /health`
  - 功能：服务健康检查。

- `GET /batches?limit=20&offset=0`
  - 功能：分页返回最近的推文批次及推文详情。
  - 查询参数：`limit`（1-100）、`offset`（>=0）。
  - 响应：`{"total": 100, "limit": 20, "offset": 0, "items": [...]}`。

- `GET /tweets?limit=20&offset=0`
  - 功能：分页返回已存储的推文列表，并包含所属批次信息。
  - 查询参数：
    - 分页：`limit`（1-200）、`offset`（>=0）
    - 文本筛选：`username`、`text`、`tweetId`
    - 属性筛选：`language`、`page`（`home` / `bookmarks`）、`hasTranslation`、`hasMedia`
    - 时间筛选：`capturedAfter`、`capturedBefore`（ISO 8601）
  - 响应：`{"total": 250, "limit": 20, "offset": 0, "items": [...]}`。

- `GET /tweets.ndjson`
  - 功能：按当前筛选条件导出 NDJSON，适合脚本流式消费。
  - 查询参数：与 `GET /tweets` 相同；额外支持 `limit`（默认 5000）和 `offset`。

- `GET /tweets.csv`
  - 功能：按当前筛选条件导出 CSV，适合表格/分析工具直接打开。
  - 查询参数：与 `GET /tweets` 相同；额外支持 `limit`（默认 5000）和 `offset`。

已默认开启跨域策略（`Allow-Origin: *`），便于浏览器扩展直接访问。生产环境请按需收紧配置。

## 开发提示

- 如需重新建表，可删除 `backend/data/ingest.db` 后重新启动服务。
- 插件推送中的媒体列表和被引用推文会以 JSON 字符串形式存储；视频媒体可包含 `poster`、`duration` 与 `playbackUrl`，供存档页预览或播放。
- 重复 `tweetId` 不会创建重复行；如果后续推送包含更完整的正文、媒体、引用推文或互动数据，`POST /ingest` 会增量补全原记录，并在响应中返回 `updatedTweets`。
- 推送日志会写入 `backend/logs/ingest.log`（容器内 `/app/logs/ingest.log`），用于记录成功的推送与删除操作。
- 历史页现在可以直接组合筛选条件并导出 CSV / NDJSON，更适合做手工复核或脚本二次处理。
