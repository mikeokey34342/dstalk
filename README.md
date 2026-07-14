# Dstalk 0.2.0

Dstalk 是面向 Windows 10/11 x64 的本地桌面 AI 应用。0.2.0 在普通 DeepSeek 对话和长期记忆之外，加入了可暂停、可恢复、逐步授权的本地 Agent。

## 功能

- 普通聊天：DeepSeek V4 Pro / Flash、思考模式、SSE 流式输出、取消、超时与有限重试。
- 本地 Agent：在用户通过系统目录选择器绑定的工作区内搜索、读取、制定计划、申请修改或命令授权、执行验证并总结。
- 运行恢复：计划、工具调用、授权请求和运行状态写入 SQLite；Core 重启后只允许手动继续，不自动重放副作用。
- 长期记忆：仅从成功完成的普通聊天抽取。Agent 的文件内容、路径和工具输出不会进入画像或长期记忆。
- 本地密钥：DeepSeek 与 Tavily Key 由 Electron `safeStorage`（Windows DPAPI）加密；渲染进程只看到掩码。
- 双语与主题：简体中文 / English，跟随系统 / 浅色 / 深色。

## 架构

```text
React Renderer ── typed IPC ── Electron Main ── RPC/events ── Core utilityProcess
                                      │                         ├─ DeepSeek client
                                      │                         ├─ Agent state machine
                               OS dialogs/keys                  ├─ safe tools
                                                                └─ better-sqlite3 (WAL)
```

主进程负责窗口、目录选择、密钥和权限仲裁。Core 独立进程是数据库唯一写入者，负责聊天、Agent、工具与恢复；Core 异常不会直接拖垮窗口，并且最多自动重启一次。

## Agent 权限边界

| 操作 | 默认权限 | 主要限制 |
|---|---|---|
| 更新计划、获取时间 | 自动 | 计划最多 20 步 |
| 列目录、搜索、读文件 | 自动 | 仅绑定工作区；有数量、行数和大小上限 |
| 网页搜索、抓取 HTTP(S) | 自动 | 阻止回环、私网、链路本地、恶意重定向和超大响应 |
| 修改/创建文件 | 每次或当前任务精确授权 | 写前显示 diff；要求原文件 SHA-256；不提供删除工具 |
| 直接运行程序 | 每次或当前任务精确授权 | `shell:false`；授权绑定程序、参数和工作目录；超时与输出上限 |
| PowerShell | 每次授权 | 不支持任务级放行；非交互执行 |

文件路径会经过规范化、真实路径和重解析点检查。进程输出最多保留 1 MB，传给模型的内容最多 200 KB。默认全局只允许一个未终结 Agent；每批最多 20 个模型回合，单运行硬上限 100 回合。

## 安装

从 Releases 获取 0.2.0 构建：

- `Dstalk-0.2.0-unsigned-setup.exe`：未签名安装版。
- `Dstalk-0.2.0-unsigned-win-x64.zip`：未签名便携版。

未签名包首次运行时 Windows 可能显示 SmartScreen 提示。签名流水线产物不会带 `unsigned` 标记。启动后在设置中添加 DeepSeek API Key；只有 `web_search` 需要另行配置 Tavily Key，`fetch_url` 不依赖 Tavily。

## 从源码运行

要求：

- Windows 10/11 x64
- Node.js `>= 22.12.0`
- npm

```powershell
npm.cmd install
npm.cmd run dev
```

常用校验与发布命令：

```powershell
npm.cmd run verify
npm.cmd run build
npm.cmd run test:e2e
npm.cmd run package:unsigned
npm.cmd run verify:release
```

`package:signed` 只在提供 `CSC_LINK + CSC_KEY_PASSWORD`，或完整 Azure Trusted Signing 环境变量时运行。缺少凭据会直接失败，不会生成看似已签名的包。

## 数据、备份与恢复

默认数据目录为 `%APPDATA%\Dstalk`：

- `memory.db`：对话、消息、记忆、工作区、Agent 运行与审计事件。
- `config.json`：界面设置和经过系统加密的密钥密文。
- `memory.db.v<版本>-<时间>.bak`：数据库迁移前自动创建的只读备份。

SQLite 使用外键、WAL、事务和 busy timeout。手动备份时应先完全退出 Dstalk，再复制整个数据目录，以免遗漏 WAL 中尚未检查点的数据。恢复时也应先退出应用，保留当前目录副本，再用同一组备份文件替换。迁移或完整性检查失败时，Dstalk 会显示恢复错误并保留原库与备份，不会静默创建空库覆盖数据。

卸载不会主动删除用户数据。若需要彻底清除，请先确认已完成备份，再手动删除 `%APPDATA%\Dstalk`。

## 当前范围

首版 Agent 不包含 MCP、多 Agent、浏览器自动化、交互式终端、定时任务和直接删除工具，也暂不支持 macOS/Linux。

## License

MIT
