---
sidebar_position: 4
title: 故障排除
description: 安装 KizamuBeam 和连接激光机时常见问题的解决方法。
---

# 故障排除

## 安装 {#installation}

**macOS 提示无法检查该应用或应用已损坏。**
该应用尚未经过 Apple 公证。请打开 **系统设置 → 隐私与安全性** 并点击 **仍要打开**，或者在“终端”中运行 `xattr -cr /Applications/KizamuBeam.app`。请参阅[安装](../getting-started/installation.md#macos)。

**Windows SmartScreen 阻止了安装程序。**
点击 **更多信息 → 仍要运行**。安装程序尚未进行代码签名。

## 连接 {#connection}

**USB 端口没有出现。**
- 换一根线试试：有些 USB 线只能充电，不能传输数据。
- 关闭可能占用该端口的其他程序（其他激光程序、串口终端）。
- Windows：为你的控制器安装 USB 驱动（通常是 CH340 或 CP210x）。
- Linux：把你的用户加入 `dialout` 组，然后注销并重新登录。

**通过 Wi-Fi 找不到激光机。**
- 电脑和激光机必须在同一个网络中。
- 输入控制器的 IP 地址，而不是 `fluidnc.local` 这样的名称。
- 使用 FluidNC 时，试试地址框旁的 **搜索 …**，或者在 Telnet 和 WebSocket 之间切换。

**连接后机器报警。**
许多控制器在回原点或解锁之前都处于报警状态。如果机器有限位开关，请让它回原点，否则在移动窗口中解锁。激光窗口会用通俗的语言显示报警内容。

## 激光加工 {#lasering}

**激光头会移动但不出光，或者只以满功率出光。**
KizamuBeam 中的功率刻度（100 % 对应的 S 值）必须与控制器一致（GRBL 上为 `$30`），并且激光模式必须打开（`$32=1`）。[设置向导](../getting-started/connect-laser.md)会检测这两项并提供修正。

**某个轴的移动方向错误。**
运行设置向导的第 4 步（“移动”）。它会检测出方向相反的轴并建议正确的设置。

**KizamuBeam 提示任务放不进台面。**
在每个任务之前，KizamuBeam 都会根据工作区域检查所有移动。请检查激光窗口中的任务原点和起始模式（绝对坐标、用户原点或当前位置），以及设备设置中的工作区域。

**Wi-Fi 断开时任务停止。**
使用 FluidNC 时，把任务上传到控制器并从那里运行（**激光 → FluidNC**）。

## 仍然无法解决？ {#still-stuck}

请在 [Discord](https://discord.gg/SSr8VHh7EJ) 上提问，或提交一个 [GitHub issue](https://github.com/KizamuBeam/kizamubeam/issues)。请注明你的操作系统、KizamuBeam 版本、激光机和固件。
