# Bing Image Viewer (iOS 原生版)

这是一个基于 **SwiftUI** 的 iOS 原生图库 App，使用 Bing Image Search API 来搜索和浏览图片。

## 功能

- 搜索 Bing 图片（标题/关键词）
- 卡片瀑布式网格
- 点击查看大图与元信息
- 下拉刷新和滚动分页加载
- 通过设置页填写 Bing API Key（不会在其他地方上传）

## 使用步骤

1. 用 Xcode 打开一个新建的 `SwiftUI App` 工程，并将 `BingImageViewer/` 里的全部 `.swift` 文件加入项目。
2. 项目 `Bundle Identifier` 用你自己的。
3. 运行前先在 Azure 创建 Bing Search v7 的 `Subscription Key`，放到 App 内设置页。
4. 点击右上角齿轮按钮配置 Key，返回后即可搜索图片。

## 目录

- `BingImageViewerApp.swift`：应用入口
- `AppConfig.swift`：全局常量
- `Models.swift`：Bing API 解码模型
- `Services/BingImageService.swift`：网络请求层
- `ViewModels/GalleryViewModel.swift`：状态与分页逻辑
- `Views/`：主界面、图片卡片、详情与配置页

> 说明：为避免泄露密钥，密钥仅存储在 `UserDefaults(AppStorage)`。

