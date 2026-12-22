---
sidebar_position: 18
title: 虚拟机
description: 使用 KizamuBeam Virtual Machine，无需硬件即可试验任务、摄像头功能和打印后切割。
---

# 虚拟机

**KizamuBeam Virtual Machine** 是一个独立的程序（在[发布页面](https://github.com/KizamuBeam/kizamubeam/releases)单独下载），它的行为像一台带 FluidNC 3.7 或 GRBL 1.1 控制器的激光机。你可以用它学习 KizamuBeam，在浪费材料之前试运行任务，或者在没有摄像头的情况下测试摄像头功能。

:::note
虚拟机的界面没有中文版本。下文中虚拟机的菜单名称保留英文。
:::

## 连接 {#connecting}

1. 启动虚拟机。
2. 在 KizamuBeam 中，用模板 **KizamuBeam Virtual Machine** 添加一个设备并连接。

虚拟机在 Telnet（端口 2323）和 WebSocket（端口 8181）上监听。端口可以更改，机器也可以选择允许从网络访问。其他程序可以把它作为 GRBL 或 FluidNC 网络设备连接。

## 它显示什么 {#what-it-shows}

- **俯视图**：带烧灼痕迹的台面（功率越高颜色越深）、快速移动以及带激光光斑的激光头。
- **3D 视图**：台面、机架、横梁、激光头和光束。可以放置工件，设置尺寸、厚度、位置以及 21 种材料外观之一。每条线都会实时烧进材料：速度更慢或功率更高的加工会更深更暗，在能量足够的地方，材料会被切透。
- **零件**：一个形状一旦被完整切下一圈，就会成为一个松散的零件。可以把它取出、翻转并查看。仍挂在某个未切透位置上的零件会被标为橙色。
- **状态**：位置、实时调整、运动规划器、运行时间、连接和控制台。

烧灼模型按 10 W 二极管激光机校准（100 %、300 mm/min 可切透 3 mm 胶合板）。它是一个模型，而不是测量结果，因此真实材料仍需要进行[材料测试](materials-tests.md#material-test)。

## 像真实机器一样 {#like-a-real-machine}

虚拟机模拟了接收缓冲区、带加速度的运动规划器、实时命令（暂停、继续、复位、实时调整、气泵辅助）、回原点、点动、工件坐标偏移和报警。当程序使接收缓冲区溢出时，它会告诉你；当激光头撞到机架时，它会像真实机器一样丢失位置。**Power cycle**（重新上电）会把它关闭再打开。

## 模拟特定设备 {#behaving-like-a-specific-device}

从 0.6.0 版起，**Settings → Controller → Machine profile** 可以让虚拟机像某台特定设备一样应答：固件（GRBL 1.1、Grbl_Esp32、grblHAL 或 FluidNC）、工作区域、缓冲区、端口及其特殊行为。例如 Snapmaker Ray 配置在 Telnet 端口 23 上监听且只接受一个连接，串口需要 460800 波特，电机关闭时会忘记工件原点。**Load device preset …** 可以读取 KizamuBeam 的设备预设文件（来自 `presets/devices`），每个变体一个配置。这些配置基于文档和源代码，而不是实测，因此仍需在真实机器上测试。

在 macOS 和 Linux 上，虚拟机还提供一个**虚拟串口**。它在 KizamuBeam 的端口列表中显示为 *KizamuBeam Virtual Machine*（`/tmp/kizamubeam-vm.serial`）。打开它会像真实的 USB 主板一样重启控制器。在 Linux 上，波特率错误会像真实机器一样产生乱码；macOS 无法为虚拟端口设置波特率，因此那里不检查波特率。Windows 没有虚拟串口。

## 虚拟摄像头 {#virtual-camera}

虚拟机会从台面上方或激光头处渲染其 3D 场景的摄像头图像，并像网络摄像头一样提供（MJPEG 流，地址 `http://…:8282/stream`）。在 KizamuBeam 中，把它作为网络摄像头添加到[摄像头](camera.md)窗口，就可以在没有硬件的情况下试验校准、工件检测和[打印后切割](print-and-cut.md)。

## Ruida 模式 {#ruida-mode}

虚拟机还可以通过 UDP 像 Ruida 控制器（许多 CO2 激光机使用）一样应答。这是为测试其他支持 Ruida 的程序准备的；KizamuBeam 本身目前还不支持 Ruida 控制器。

## 窗口 {#window}

侧边栏可以调整大小、隐藏（Ctrl+B，Mac 上为 ⌘B），并放在左侧或右侧。主题和语言位于 **Settings → View** 中。
