# 飞书工作上下文助手

Chrome 侧边栏插件，通过文字与 DeepSeek 对话，自动检索飞书聊天、文档和妙记。

## 功能

- 自然语言提问，AI 自动调用飞书工具获取信息并回答
- 多轮对话，支持追问
- 自动检测当前 Chrome 标签页的飞书链接
- 查询近期工作轨迹（聊天、文档、妙记）

## 配置

### 1. 安装依赖

```powershell
npm install
```

### 2. 创建 .env

```powershell
Copy-Item .env.example .env
```

在 `.env` 中填写：

- `DEEPSEEK_API_KEY`：DeepSeek API Key，在 [DeepSeek API Keys](https://platform.deepseek.com/api_keys) 创建。

### 3. 飞书授权

需要以下只读权限：

- `im:message:readonly`
- `drive:drive:readonly`
- `minutes:minutes:readonly`
- `docs:doc:readonly`
- `vc:note:read`

### 4. 启动

```powershell
npm start
```

## 加载 Chrome 插件

1. 打开 `chrome://extensions`
2. 开启右上角「开发者模式」
3. 点击「加载已解压的扩展程序」
4. 选择项目中的 `chrome-extension` 文件夹
5. 点击浏览器工具栏的「飞书工作上下文助手」图标

## 使用示例

- "最近一周我做了什么？"
- "今天各群聊了什么？"
- "总结本周工作，列出待办。"
- 打开飞书文档页面后："这个文档说了什么？"
- 打开妙记页面后："这场会议的结论是什么？"

## 数据流

```
Chrome 插件（文字）
    ↓ HTTP
本机 Node 服务
    ↓ HTTP (工具调用)
DeepSeek API
    ↓ Function Calling
本机 Node 服务 → lark-cli → 飞书
```
