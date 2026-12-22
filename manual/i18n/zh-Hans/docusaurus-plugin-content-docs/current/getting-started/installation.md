---
sidebar_position: 1
title: 安装
description: 在 macOS、Windows 和 Linux 上下载并安装 KizamuBeam，并保持更新。
---

# 安装

KizamuBeam 是免费的，无需账户或许可证密钥。请从[发布页面](https://github.com/KizamuBeam/kizamubeam/releases)或[网站](https://kizamubeam.github.io/kizamubeam/en/#download)下载适合你系统的安装程序。

| 系统 | 文件 |
|---|---|
| **macOS**（Apple Silicon 和 Intel） | `KizamuBeam_…_universal.dmg` |
| **Windows**（64 位） | `KizamuBeam_…_x64-setup.exe` |
| **Linux**（64 位） | `KizamuBeam_…_amd64.AppImage`、`.deb` 或 `.rpm` |

## macOS {#macos}

1. 打开 `.dmg` 文件，把 **KizamuBeam** 拖入 **应用程序** 文件夹。
2. 从应用程序文件夹启动 KizamuBeam。

该应用尚未经过 Apple 公证，因此首次启动时 macOS 可能会提示无法检查它。请打开 **系统设置 → 隐私与安全性**，向下滚动并点击 **仍要打开**。这一步只需要做一次。

:::tip 如果没有出现“仍要打开”
打开“终端”并运行

```bash
xattr -cr /Applications/KizamuBeam.app
```

然后再次启动 KizamuBeam。
:::

## Windows {#windows}

1. 运行 `KizamuBeam_…_x64-setup.exe`。
2. 如果 Windows SmartScreen 警告发布者未知，请点击 **更多信息 → 仍要运行**。安装程序尚未进行代码签名，这对年轻的开源项目来说很常见。
3. 按照安装程序的提示操作。之后 KizamuBeam 会出现在“开始”菜单中。

## Linux {#linux}

选择适合你的发行版的软件包：

- **AppImage**（任何发行版）：为文件添加可执行权限并启动它。
  ```bash
  chmod +x KizamuBeam_*_amd64.AppImage
  ./KizamuBeam_*_amd64.AppImage
  ```
- **.deb**（Debian、Ubuntu、Linux Mint …）：
  ```bash
  sudo apt install ./KizamuBeam_*_amd64.deb
  ```
- **.rpm**（Fedora、openSUSE …，仅限稳定版）：
  ```bash
  sudo dnf install ./KizamuBeam-*.x86_64.rpm
  ```

:::note Linux 上的 USB 连接
要通过 USB 与激光机通信，你的用户通常需要访问串口的权限。在大多数发行版上，这意味着要加入 `dialout` 组（在基于 Arch 的系统上是 `uucp`）。把自己加入该组后，请注销并重新登录：

```bash
sudo usermod -aG dialout $USER
```
:::

## 更新 {#updates}

KizamuBeam 会检查新版本并自行更新：**帮助 → 检查更新 …**。在 **编辑 → 设置 → 常规 → 更新** 中选择更新渠道：

- **稳定版**：只有正式发布的版本（推荐）。
- **每夜版（含预发布版本）**：每晚根据当前开发状态生成一个新版本，另外还有每个稳定版之前的候选发布版。你可以更早试用新功能并帮助发现错误。每夜版**未在真实硬件上测试**：请留意你的第一个任务，用每夜版保存的文件可能无法在稳定版中打开。

如果你以前使用的是 Beta 渠道，KizamuBeam 会把你切换到稳定版；如需每夜版，请自行选择。

## 下一步 {#next-steps}

- [用户界面](interface.md)：主窗口导览。
- [连接激光机](connect-laser.md)：首次启动时，设置向导会自动打开。
