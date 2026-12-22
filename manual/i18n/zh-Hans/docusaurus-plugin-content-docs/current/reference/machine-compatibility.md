---
sidebar_position: 3
title: 机器兼容性
description: 哪些激光机和控制器可以与 KizamuBeam 配合使用。
---

# 机器兼容性

KizamuBeam 直接与你的激光机控制器通信，发送 G 代码或二进制 Ruida `.rd` 任务。它适用于大多数二极管激光机，以及控制器运行以下固件之一的 CO₂ 激光机：

| 固件 | 连接 | 说明 |
|---|---|---|
| **FluidNC** | USB、Wi-Fi（Telnet、WebSocket） | 配置编辑器、从控制器 SD 卡或闪存运行任务、网络搜索 |
| **GRBL 1.1** | USB，控制器支持时也可用 Wi-Fi | 实时状态和实时调整 |
| **grblHAL** | USB、网络 | 与 GRBL 相同 |
| **Marlin** | USB | 逐行发送；通过 M114 获取位置 |
| **Smoothieware** | USB | 逐行发送；功率范围 0 到 1 |
| **xTool（USB）** | USB | xTool D1 系列；由设置向导检测。状态只在空闲时读取，因此最后一行被接受时任务即视为完成。尚未在硬件上测试 |
| **Ruida DSP** | 网络（UDP 50200/50207）、USB 串口、`.rd` 文件导出 | RDC6442G/S、RDC6445G、RDC6332G、KT332N 及兼容的 CO₂ 控制器；二进制 `.rd` 导出/导入、直接流式发送任务、把命名任务保存到控制器存储、走边框和点动 |

支持旋转轴附件（滚轮式或卡盘式，接在 Y 端口上或作为独立轴）、电动 Z 轴和气泵辅助。

## 设备模板 {#device-templates}

创建设备时，常见激光机的模板会填好工作区域和设置，例如 Swiitol、Ortur、Atomstack、Sculpfun、xTool、Creality Falcon、Two Trees、Longer、Comgrow、Snapmaker、OMTech 和 Ruida。对于其他激光机，请选择其控制器对应的通用模板。随后[设置向导](../getting-started/connect-laser.md)会从机器读取真实数值。

## （暂）不支持 {#not-supported-yet}

- **其他 DSP 控制器**（例如 Trocen/AWC、TopWisdom 或 Leetro）：未内置。一旦有人编写了[驱动插件](../features/driver-plugins.md)，就可以通过它添加。
- **振镜激光机**：不支持。
- **使用专有协议的激光机**，例如某些只通过厂商网络协议通信的 xTool 型号。

## 用户测试过的机器 {#tested-by-users}

来自真实机器的报告能帮助其他人。请在 [Discord](https://discord.gg/SSr8VHh7EJ) 或 [GitHub issue](https://github.com/KizamuBeam/kizamubeam/issues) 中告诉我们你在 KizamuBeam 中使用哪台激光机，以及效果如何。
