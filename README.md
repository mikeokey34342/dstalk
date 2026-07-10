# Dstalk

基于 Electron 的桌面端 AI 对话软件，连接 DeepSeek v4，带持久记忆——跨会话记住用户的偏好、说话方式与人设，记忆由对话自动抽取塑造。

## 主要功能
- DeepSeek v4（V4-Pro / V4-Flash + 思考模式）SSE 流式对话
- 持久记忆：跨会话记住用户画像、行为准则、长期记忆；每轮对话自动抽取，可在记忆库查看 / 删除
- 人设由对话塑造，无设置面板；自动去重压缩、滚动摘要
- 双语 UI（简体中文 / English）+ 主题（跟随系统 / 浅色 / 深色）
- 多 API Key 加密历史（掩码显示，可切换）
- Markdown + 代码高亮
- 安全：sandbox + contextIsolation + 严格 CSP + IPC 来源校验 + Zod 参数校验
- 数据本地存储，无云端、无遥测

## 安装

### 方式一：安装包
1. 到 Releases 下载：
   - `Dstalk-0.1.1-setup.exe` —— 安装版，双击安装
   - `Dstalk-0.1.1-win-x64.zip` —— 便携版，解压后运行 `Dstalk.exe`
2. 启动后点 **⚙** 设置，粘贴 DeepSeek API Key（https://platform.deepseek.com 获取）

> 仅支持 Windows 10/11 x64。未做代码签名，首次运行提示"未知发布者"时选"仍要运行"。

### 方式二：源码
```bash
git clone <your-repo-url>
cd dstalk
npm install        # 国内网络建议用 npmmirror 镜像
npm run dev        # 开发模式
npm run package    # 打包（先跑 typecheck + lint + test，再产出 dist/ 安装包）
```
需要 Node 18+。

## 数据
- 位置：`%APPDATA%\Dstalk`（`memory.db` 对话与记忆，`config.json` 设置与加密密钥）
- API Key 用系统密钥环（Windows DPAPI）加密，不明文落盘
- 卸载不删数据；彻底清除需手动删该目录

## License
MIT
