---
sidebar_position: 5
title: 常见问题
description: 关于 KizamuBeam 的常见问题解答。
---

# 常见问题

## KizamuBeam 真的免费吗？ {#is-kizamubeam-really-free}

是的。KizamuBeam 采用 GPL-3.0-or-later 许可：没有许可费，没有订阅，不需要账户，也允许商业使用。

## 它能用于我的激光机吗？ {#will-it-work-with-my-laser}

如果你的激光机运行 FluidNC、GRBL、grblHAL、Marlin、Smoothieware 或 Ruida DSP 控制器，那么很可能可以；这涵盖了大多数二极管激光机和 Ruida CO₂ 激光机。不支持振镜激光机。请参阅[机器兼容性](machine-compatibility.md)。

## 为什么安装时我的电脑会发出警告？ {#why-does-my-computer-warn-me-when-i-install-it}

安装程序尚未进行代码签名，这对年轻的开源项目来说很常见。请参阅[安装](../getting-started/installation.md)。

## 我能沿用现有的材料设置和项目吗？ {#can-i-bring-my-existing-material-settings-and-projects}

可以。LightBurn 材料库（`.clb`）中有对应项的字段可以导入，LightBurn 项目（`.lbrn2`）打开时会保留形状、图片和图层设置。SVG、DXF、PDF 和 Illustrator（`.ai`）文件照常导入。请参阅[文件格式](file-formats.md)。

## KizamuBeam 足够稳定，能用于实际项目吗？ {#is-kizamubeam-stable-enough-for-real-projects}

是的。从 2.2.0 版起就有稳定版，KizamuBeam 每天都在真实硬件上使用。与任何激光软件一样：请用预览和走边框检查新任务，并备份重要项目。

## MCP 服务器是做什么的？ {#what-is-the-mcp-server-about}

它让 AI 智能体可以读取和编辑你的设计。它默认关闭，仅限本地，并受令牌保护；没有你在 KizamuBeam 中的确认，任何内容都不会发送到你的机器。

## 我能怎样帮忙？ {#how-can-i-help}

在你的激光机上试用 KizamuBeam，在 [GitHub](https://github.com/KizamuBeam/kizamubeam/issues) 上报告错误和想法，在 [Discord](https://discord.gg/SSr8VHh7EJ) 上提问并分享你的项目，翻译界面或[本手册](../contributing.md)，或者提交拉取请求。
