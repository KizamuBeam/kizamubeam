---
sidebar_position: 8
title: 参与编写手册
description: 如何改进、扩充和翻译 KizamuBeam 手册。
---

# 参与编写手册

本手册用 Markdown 编写，位于 KizamuBeam 代码仓库的 [`manual/`](https://github.com/KizamuBeam/kizamubeam/tree/main/manual) 文件夹中。每次更改都通过拉取请求提交，合并后会自动发布。

## 小修改 {#small-fixes}

每个页面底部都有 **编辑此页** 链接。它会在 GitHub 上打开对应文件，你可以直接在浏览器中修改，并以拉取请求的形式提交更改。

## 文件在哪里 {#where-the-files-are}

| 路径 | 内容 |
|---|---|
| `manual/docs/` | 英文页面（原文） |
| `manual/i18n/de/docusaurus-plugin-content-docs/current/` | 德文页面 |
| `manual/i18n/it/docusaurus-plugin-content-docs/current/` | 意大利文页面 |
| `manual/i18n/zh-Hans/docusaurus-plugin-content-docs/current/` | 简体中文页面 |
| `manual/i18n/<lang>/*.json` | 已翻译的导航、页脚和侧边栏标签 |
| `manual/static/img/` | 截图和图片 |

`docs/` 中的每个文件夹都是侧边栏中的一章。其中的 `_category_.json` 设置章节标题和位置；页面 front matter 中的 `sidebar_position` 设置章节内的顺序。只包含一个 `index.md` 的文件夹显示为单个页面；一旦有了更多页面，请添加 `_category_.json`，并在 `manual/i18n/<lang>/docusaurus-plugin-content-docs/current.json` 中翻译其标签。

## 编写页面 {#writing-a-page}

页面以 front matter 开头：

```md
---
sidebar_position: 2
title: 排版
description: 搜索引擎和链接预览中显示的一句话。
---

# 排版

正文 …
```

指南：

- 为用户而不是开发者写作：先说明某项功能有什么用，再说明在哪里找到它（**菜单 → 条目**）以及如何使用。
- 使用应用中显示的名称，并加粗。中文页面使用应用简体中文界面中的名称。
- 句子简短，每页一个主题，链接到相关页面。
- 不要把 KizamuBeam 与其他激光软件进行比较。
- 新功能：当拉取请求增加了用户可见的功能时，也应添加或更新对应的手册页面（至少英文版）。

## 截图 {#screenshots}

- 把截图以 PNG 或 WebP 格式保存在 `manual/static/img/` 中，文件名中包含语言，例如 `nesting-dialog-en.png` 和 `nesting-dialog-de.png`。
- 使用浅色主题和约 1500 × 950 像素的窗口，使截图风格一致。
- 使用当前版本的应用截图，界面变化时请替换。
- 嵌入时为屏幕阅读器提供描述：`![带间距和旋转设置的排版对话框](/img/nesting-dialog-en.png)`。

## 图表和视频 {#diagrams-and-videos}

图表以 [Mermaid](https://mermaid.js.org/) 代码块编写，并在页面上绘制：

````md
```mermaid
flowchart LR
  A[绘图] --> B[预览] --> C[开始]
```
````

视频用 `iframe` 嵌入，例如使用不带 Cookie 的 YouTube：

```html
<iframe width="560" height="315" src="https://www.youtube-nocookie.com/embed/VIDEO_ID"
  title="视频标题" allowFullScreen></iframe>
```

提示框使用 `:::tip`、`:::note`、`:::info` 和 `:::warning`。

## 翻译 {#translations}

英文是原文。德文、意大利文和简体中文页面在 `manual/i18n/<lang>/docusaurus-plugin-content-docs/current/` 下使用相同的文件名和文件夹。缺少翻译时会显示英文页面，因此页面可以以后再翻译。

翻译后的标题如果被其他页面链接，需要显式的英文锚点，例如 `## 校准配合 {#calibrate-fit}`。

要添加一种新语言，请把它加入 `manual/docusaurus.config.ts` 中的 `i18n.locales`，然后在 `manual/` 中运行 `npm run write-translations -- --locale <lang>` 来创建标签文件。

## 在本地预览 {#previewing-locally}

你需要 Node.js 20 或更新版本。

```bash
cd manual
npm ci
npm start              # 英文，每次更改都会重新加载
npm run start:de       # 德文
npm run start:zh-Hans  # 简体中文
npm run build          # 全部内容，与发布时相同
npm run serve          # 查看构建结果
```

搜索功能只在 `npm run build` 的结果中可用。
