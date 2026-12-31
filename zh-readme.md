# Aeolus

[English](README.md) · 简体中文

**用一个控制台管理所有项目中的编程智能体。**

[快速上手](docs/guide/getting-started.md) · [配置](docs/guide/configuration.md) · [系统架构](docs/ARCHITECTURE.md) · [版本功能与限制](docs/PLAN.md)

你可以让 Claude Code、Codex 或 Antigravity 同时处理多个项目，并在同一个控制台中查看所有回复。
即使关闭客户端，Linux 上的本地守护进程也会让任务继续运行。
你可以通过[终端](docs/guide/terminal.md)、[浏览器](docs/guide/web.md)或 [Android 原生应用](docs/guide/mobile.md)使用 Aeolus。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/browser-dark.webp">
    <img src="docs/images/browser-light.webp" alt="桌面浏览器中的控制台。左侧是项目列表，中间是两个正在运行的任务，右侧是活动面板。">
  </picture>
</p>
<p align="center"><sub>桌面浏览器中的项目列表、运行中的任务和任务动态</sub></p>

<p align="center">
  <img src="docs/images/android.webp" width="280" alt="Android 应用的控制台中有两个正在运行的任务">
  &nbsp;&nbsp;&nbsp;&nbsp;
  <img src="docs/images/phone.webp" width="280" alt="手机浏览器中的项目对话">
</p>
<p align="center"><sub>左图为 Android 应用，右图为手机浏览器中的项目对话</sub></p>

<p align="center">
  <img src="docs/images/terminal.webp" alt="终端控制台中显示的项目列表和同一组运行中的任务">
</p>
<p align="center"><sub>在终端中查看相同的项目和正在运行的任务</sub></p>

## 在 Linux 上安装

下面的命令会为当前用户安装[最新稳定版](https://github.com/troy-mitchell/Aeolus/releases/latest)。
安装脚本会根据系统架构自动选择 x86_64 或 ARM64 软件包。

```sh
curl -fsSL https://raw.githubusercontent.com/troy-mitchell/Aeolus/main/install.sh | sh
```

如果希望同时安装 Aeolus 专用的 Pi 执行器，请改用下面的命令。这不会影响 PATH 中已有的 Pi 及其个人配置。

```sh
curl -fsSL https://raw.githubusercontent.com/troy-mitchell/Aeolus/main/install.sh | sh -s -- --with-pi
```

你也可以指定要安装的版本。Aeolus 从 v0.1.7 开始提供 ARM64 软件包。
如需在 ARM64 上使用更早的版本，请[从源码构建](docs/guide/getting-started.md#build-from-source)。

```sh
curl -fsSL https://raw.githubusercontent.com/troy-mitchell/Aeolus/main/install.sh | sh -s -- --version 0.1.9
```

[安装脚本](install.sh)会先校验每个压缩包，再切换到新版本。后续版本可以通过 `aeolus update` 更新。
如果当前使用的是 v0.1.6，请重新运行上面的第一条安装命令，因为[该版本的更新工具](docs/guide/maintenance.md#update-from-v016)无法识别较新的发行版。
安装脚本会将启动命令放在 `~/.local/bin` 下，请确保该目录已加入 PATH。
发行包包含守护进程、终端客户端、浏览器客户端和专用运行时，系统无需预装 Node.js、glibc、Rust 或 pnpm。
运行下载的脚本前，请先阅读[安装要求与离线校验说明](docs/guide/maintenance.md#manage-an-installed-build)。

1. 安装并登录至少一个可担任架构师（Architect）的命令行客户端。
2. 运行 `aeolus`。按照[设置向导](docs/guide/setup.md)选择架构师，并为共享控制台配置 Fast 模型。Fast 模型可以使用兼容的 API 端点或受支持的本地客户端。两个角色可以共用同一个原生客户端。
3. 运行 `aeolus doctor` 检查本地环境。以后可以用 `aeolus install pi` 安装专用的 Pi，也可以[选用已有的 Pi](docs/guide/delegation.md#use-pi-coding-agent)。未配置执行器时，架构师可以直接完成任务。

### 连接浏览器或手机

发行包已包含浏览器客户端，默认关闭。运行 [`aeolus web enable`](docs/guide/web.md#start-on-loopback) 即可启用。
其他设备可以通过 Tailscale 等专用网络连接。

Android 应用与浏览器客户端共用同一个监听端口。请先[配置好守护进程](docs/guide/mobile.md#prepare-the-daemon)，
然后在 arm64 设备上安装 `aeolus-android.apk`。安装包可从[最新发行版](https://github.com/troy-mitchell/Aeolus/releases/latest)下载，要求设备运行 Android 7.0 或更高版本。

> [!NOTE]
> Android 应用目前只在模拟器上测试过。仓库中的 iOS 代码**尚未经过测试**，也没有 iOS 安装包。

## 主要功能

- **在一个控制台中管理多个项目。** 无需等待上一个请求完成，就能发出下一个请求，并在各自的对话中查看回复。每个项目对话都保留自己的工作目录、历史记录和智能体原生会话。
- **在不同设备间切换。** 终端、浏览器和移动应用显示同一组对话。你可以在电脑上启动任务，稍后用手机回答智能体的问题。
- **直接在控制台中查看项目。** 在浏览器和移动应用中，点击项目即可[在控制台上方打开项目对话](docs/guide/web.md#look-at-a-project-from-the-console)。阅读并回复消息后，关闭对话即可回到原来的位置。
- **实时查看工作进展。** 任务运行时，你可以查看当前步骤、子代理和已委派的任务。发送新消息后，你还可以跟踪[控制台的处理进度](docs/guide/web.md#watch-the-console-work)。
- **整理对话列表。** 对话按项目分组，无需访问项目文件的对话归入[“通用”](docs/guide/configuration.md#conversations-without-a-project)分组。待回答的问题和未读回复集中在[收件箱](docs/guide/terminal.md#work-through-the-inbox)中。
  你可以手动[归档](docs/guide/web.md#archive-a-conversation)或[删除](docs/guide/web.md#delete-a-conversation)对话。默认情况下，[连续 30 天没有活动的对话会自动归档](docs/guide/configuration.md#archive-old-conversations)。
- **使用 Vim 命令编辑草稿。** 终端中的草稿编辑器支持[光标移动、文本对象和撤销操作](docs/guide/terminal.md#read-and-reply)。
- **在同一项目中并行工作。** 同一目录或 Git 工作区可以同时运行多个会话。它们共享文件，但各自保留独立的历史记录。请协调好编辑和提交操作，或使用[独立的 Git 工作树](docs/specs/09-workspaces.md)。
- **按需委派任务。** 架构师可以直接完成工作，也可以通过 MCP 把[相互独立的任务](docs/guide/delegation.md#delegate-independent-work)交给 Pi Coding Agent 或你配置的命令，审查执行报告后再继续工作。
  [执行器路由](docs/guide/executor-routing.md)可以根据模型、可用额度、服务状态和本地策略选择平台。它可以查询 GitHub Copilot 用量、New API 订阅情况和钱包余额，也可以通过[本地命令](docs/guide/executor-routing.md#local-command)读取这些信息。
- **额度耗尽后继续工作。** 启用[按优先级自动交接](docs/guide/configuration.md#automatic-quota-handoff)后，Aeolus 可以在适合交接的节点切换到另一位架构师，或等待额度恢复。
  每位架构师都会恢复自己的原生会话，获取[最新进展并按需检索历史记录](docs/specs/11-task-continuity.md#assemble-the-next-request-locally)。

Aeolus 仍在开发中，目前面向 Linux 单用户环境。控制台可以将项目请求交给 Claude Code、Codex CLI 或 [Antigravity CLI](docs/guide/configuration.md#antigravity-cli)（`agy`）。
开始新任务前，请先[配置一个 Fast 模型和至少一位架构师](docs/guide/configuration.md)。
你可以[为每位架构师指定模型](docs/guide/configuration.md#per-architect-models)，还可以分别设置[架构师](docs/guide/configuration.md#architect-reasoning-effort)和[执行器](docs/guide/executor-routing.md#executor-reasoning-effort)的推理强度。
要查看[剩余额度](docs/guide/cli.md#inspect-architect-quota)，请在终端按 `Space u`。`agy` 的 Gemini 和 Claude/GPT 额度分开显示。
各客户端默认使用英语，支持[简体中文](docs/guide/configuration.md#interface-language)。

> [!WARNING]
> 执行项目任务时，Aeolus 会以 `bypassPermissions` 模式启动 Claude Code，为 Codex CLI 设置 `danger-full-access` 并将审批策略设为 `never`，启动 Antigravity CLI 时则会传入 `--dangerously-skip-permissions`。
> 这三个客户端都能直接使用你的账户权限运行命令和修改文件，无需事先征求你的同意。
> 受委派的执行器、项目钩子、扩展、已配置的 MCP 服务器和本地路由脚本也可以使用你的账户权限。
> 如果[将用户主目录用作项目目录](docs/guide/profiles.md#claude-code)，Claude Code 还可能需要 Bubblewrap 来隔离个人设置。
> 请在可信环境中使用 Aeolus，并阅读[信任边界说明](docs/ARCHITECTURE.md#trust-boundary)。

## 用户指南

| 指南 | 内容 |
| --- | --- |
| [快速上手](docs/guide/getting-started.md) | 安装发行版或从源码构建，开始第一次对话 |
| [设置向导](docs/guide/setup.md) | 通过交互式向导或 JSON 配置必需的角色、可选执行器和浏览器访问 |
| [配置](docs/guide/configuration.md) | 配置模型、凭证和本地存储 |
| [智能体配置](docs/guide/profiles.md) | 区分控制台专用技能与项目共享的指令、技能和 MCP 服务器 |
| [浏览器](docs/guide/web.md) | 连接手机、管理已记住的浏览器并调整偏好设置 |
| [移动应用](docs/guide/mobile.md) | 安装 Android 应用并连接守护进程 |
| [终端](docs/guide/terminal.md) | 切换项目对话、固定标签页和复制文本 |
| [命令行](docs/guide/cli.md) | 提交任务、查看运行情况和管理守护进程 |
| [任务委派](docs/guide/delegation.md) | 配置 Pi 或自定义命令，指定可委派的任务类别 |
| [执行器路由](docs/guide/executor-routing.md) | 查看余额，在共享额度的多个平台之间选择模型 |
| [更新与恢复](docs/guide/maintenance.md) | 检查版本、更新或回滚安装，恢复中断的工作 |

## 参与开发

请先阅读[贡献指南](docs/development/contributing.md)和[仓库规则](AGENTS.md)。
参考[测试矩阵](docs/development/testing.md)选择需要运行的检查，并按照 [Git 工作流](docs/development/git-workflow.md)整理待审查的提交。
维护者可参照[移动应用发布指南](docs/development/mobile-release.md)为 Android 应用签名。

[架构概览](docs/ARCHITECTURE.md)介绍了一个请求在系统中的处理过程，并提供各组件的规范链接。
当前版本的限制见[版本功能与限制](docs/PLAN.md)，本地验证方法见[测试指南](docs/PROBES.md)。

## 待办事项

这里只列出尚未完成的工作。已支持的功能见[用户指南](#用户指南)。

### 存储兼容性

- 在更改任何持久化状态之前，拒绝使用不受支持的数据库。
- 分别记录能[读取和写入数据](docs/development/compatibility.md#readers-and-writers)的最低软件版本，与数据库结构版本分开管理。
- 允许各模块独立管理自己的存储版本，避免无关模块被迫升级。
- 在升级及受支持的降级过程中保留设置、会话、草稿和任务历史。
- 在可能破坏数据的迁移前自动备份状态，并验证迁移中断后能否恢复。
- 在持续集成（CI）中测试跨版本升级、受支持的降级，以及能否安全拒绝不兼容的版本。

### 分发

- 为校验和文件提供独立签名。
- 支持系统级安装。
- 测试 [iOS 代码](docs/development/mobile-release.md#ios)。

### 对话与恢复

- 显示任务中断前已完成的步骤。
- 帮助用户继续未完成的工作，避免重复执行已完成的操作。
- 对于尚未启动的任务，由守护进程暂存用户发来的消息，确保任务开始时无需原设备在线即可投递。

### 模块

- 允许模块声明自身能力和所需权限。
- 允许经授权的模块使用已配置的推理模型。

## 许可证

Aeolus 采用 [GNU Affero 通用公共许可证 v3.0（仅限该版本）](LICENSE)。
Markdown 渲染器保留其原有的 [MIT 许可证](tui/src/markdown/LICENSE)。
凭证脱敏规则来自 Hermes Agent，遵循其 [MIT 许可证](src/contracts/redact.LICENSE)。
Android 应用的玻璃效果源自同一作者的另一款应用，详见[相关声明](app/modules/aeolus-glass/NOTICE)。
