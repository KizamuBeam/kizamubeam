---
sidebar_position: 4
title: 连接激光机
description: 使用设置向导，通过 USB 或网络连接 GRBL、grblHAL、FluidNC、Marlin、Smoothieware 或 Ruida 激光机。
---

# 连接激光机

KizamuBeam 支持控制器运行 **FluidNC、GRBL、grblHAL、Marlin、Smoothieware 或 Ruida DSP** 的激光机。这涵盖了大多数二极管激光机和 Ruida CO₂ 激光机。详情请参阅[机器兼容性](../reference/machine-compatibility.md)。

## 激光设置向导 {#the-laser-setup-wizard}

最简单的方法是使用设置向导：**激光 → 激光设置向导 …**，或激光窗口中的按钮。应用首次启动时，它会自动打开。它通过五个步骤引导你从第一次连接走到第一个安全的测试任务。

```mermaid
flowchart LR
  A[1. 连接] --> B[2. 检测]
  B --> C[3. 检查]
  C --> D[4. 移动]
  D --> E[5. 测试任务]
```

1. **连接**：为你的激光机选择一个设备模板，或为你的控制器选择一个通用模板，然后选择 USB 或网络并连接。KizamuBeam 在连接时从不让机器回原点。
2. **检测**：KizamuBeam 向控制器询问固件及其版本，并读取其设置，例如工作区域、功率刻度和激光模式。
3. **检查**：问题会用通俗的语言列出，例如工作区域不一致、激光模式已关闭，或没有限位开关却启用了回原点。KizamuBeam 中的设置可以一键应用。控制器上的更改只会作为建议给出，并附带撤销命令，只有在你确认后才会发送。
4. **移动**：激光头在激光关闭的状态下沿 X 和 Y 移动，由你说明它移动到了哪里。如果某个轴方向相反，会给出修正建议。
5. **测试任务**：以低功率加工一个带圆的小正方形，带预览和走边框。只有在你确认材料和对焦、走边框、护目镜以及排风都没问题后，它才会开始。

## USB {#usb}

用 USB 线连接激光机，在向导或激光窗口中选择 **USB** 并选择端口。波特率在设备设置中设置（大多数控制器为 115200）。

- **Windows**：某些控制器需要激光机厂商提供的 USB 驱动（通常是 CH340 或 CP210x）。
- **Linux**：你的用户需要访问串口的权限，请参阅[安装](installation.md#linux)。

## Wi-Fi / 网络 {#wi-fi--network}

带有 Wi-Fi 或以太网的控制器（例如 FluidNC 或 Ruida DSP）通过网络连接：

- 端口 23 上的 **Telnet**，
- 端口 81 上的 **WebSocket**（FluidNC；如果 81 无响应，会尝试端口 80），或
- 端口 50200 上的 **UDP**（Ruida DSP；面板端口 50207）。控制器会在你电脑的 40200 端口上应答，因此连接前请关闭其他激光软件，例如 LightBurn 或 RDWorks。

输入控制器的地址，例如 `192.168.1.50` 或 `fluidnc.local`。地址框旁的 **搜索 …** 可以在本地网络中查找 FluidNC 控制器。

:::tip Wi-Fi 不稳定
使用 FluidNC 时，可以把任务上传到控制器的 SD 卡或闪存并从那里运行（**激光 → FluidNC**）。使用 Ruida 时，**保存到控制器 …** 会把一个命名的 `.rd` 任务存入控制器的内部存储。这样网络中断就不会再中止任务。
:::

## 多台设备 {#several-devices}

每台激光机都保存为一个设备，带有自己的工作区域、连接和设置。可以在激光窗口顶部或 **激光 → 设备 → 设备 …** 中切换。许多常见激光机都有设备模板（例如 Swiitol、Ortur、Atomstack、Sculpfun、xTool、Creality Falcon、Two Trees、Longer、Comgrow、Snapmaker、OMTech 和 Ruida）；工作区始终显示所选设备的台面。

如果你的激光机厂商提供 LightBurn 设备文件（`.lbdev`，或 `.lbzip` 包），请在 **激光 → 设备 → 设备 … → 导入设备文件 …** 中导入。KizamuBeam 会从中读取名称、工作区域、控制器、连接、起始和结束 G 代码以及宏；在第一个任务之前请检查这些设置。

## 没有激光机 {#without-a-laser}

**KizamuBeam Virtual Machine** 是一个独立的程序，它的行为像 FluidNC、GRBL 或 Ruida 控制器，并以 3D 显示任务在虚拟材料上烧刻的过程。请从[发布页面](https://github.com/KizamuBeam/kizamubeam-vm/releases)下载，并使用设备模板“KizamuBeam Virtual Machine”连接。
