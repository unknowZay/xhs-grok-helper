# 小红书草稿助手（xhs-grok-helper）

**English.** A small open-source helper that uses the xAI Grok API to draft Xiaohongshu (RED / 小红书) posts for a beginner creator writing about AI tools and side projects. You bring your own API key. The web page stores that key only in `localStorage` and calls `https://api.x.ai/v1/chat/completions` (model `grok-4.7`). The model is told not to invent income figures or personal experiences. Before you publish, replace the placeholders with what you actually did, and tick 「笔记含AI合成内容」. If the browser blocks the call (CORS), use the Python CLI.

## 这是什么

给刚开始做小红书的人用。你写下这次想发的主题和自己的笔记，选一个类型（工具测评、副业复盘、避坑指南、教程），Grok 帮你整理成：

- 3 个标题
- 一句封面大字
- 正文草稿
- 一组标签

草稿里缺的事实会写成【请补上：…】。它不应该替你编收入、粉丝或没发生过的经历。请求里不打开联网搜索，避免把别人的数据写进来。

网页和命令行用的是同一套提示词（`app.js` 和 `cli.py`）。改完跑 `python cli.py --self-check`，会检查两边有没有写岔。

## 准备密钥

到 [xAI 控制台](https://console.x.ai) 创建一把 API 密钥。**不要**把密钥写进代码、截图或 git。这个仓库里也不应该出现密钥。

当前模型 id 用的是文档里的 `grok-4.7`（xAI Chat Completions 示例，文档更新于 2026-11）。以后如果换了名字，改 `app.js` 里的 `MODEL`，或给命令行加 `--model` / 环境变量 `XAI_MODEL`。

## 用网页

发布后的地址：<https://unknowzay.github.io/xhs-grok-helper/>

本地先看页面：

```bash
python3 -m http.server 8080
```

浏览器打开 <http://127.0.0.1:8080> 。直接双击 `index.html` 也可以，脚本和样式都是相对路径。

1. 粘贴你自己的密钥。它只保存在这台浏览器的 `localStorage`（键名 `xhs-grok-helper.apiKey`），请求直接发到 `api.x.ai`，不经过别的服务器。
2. 选笔记类型，写下主题和真实笔记。笔记不会被页面保存。
3. 点「生成草稿」。
4. 把占位换成你的经历，发布时勾选「笔记含AI合成内容」。

2026-12-05 测过：从浏览器发到 `https://api.x.ai/v1/chat/completions` 的预检和响应都带 `Access-Control-Allow-Origin: *`，所以网页一般能直接调用。这个策略 xAI 以后可能改。一旦浏览器因为跨域拿不到响应，页面会提示改用下面的命令行。

公共电脑上用完点「清除」。

## 用命令行

只依赖 `requests`。

```bash
pip install -r requirements.txt
export XAI_API_KEY="你的密钥"
python cli.py --type 工具测评 "这周用 Grok 把英文报错翻成中文，有一步我没改对，是自己查文档才过的"
```

从标准输入读笔记：

```bash
python cli.py --type 避坑指南 <<'EOF'
我曾经把 API 密钥提交进了前端仓库，后来删掉了提交，密钥也作废重开了。
EOF
```

Windows 命令行：`set XAI_API_KEY=你的密钥`  
PowerShell：`$env:XAI_API_KEY="你的密钥"`

常用参数：

| 参数 | 作用 |
| --- | --- |
| `--type` / `-t` | `工具测评`（默认）、`副业复盘`、`避坑指南`、`教程` |
| `--model` | 模型 id，默认 `grok-4.7`，也可用环境变量 `XAI_MODEL` |
| `--json` | 只打印 JSON，其中有 `reminder` 字段 |
| `--self-check` | 不联网，检查解析，并确认提示词和网页一致 |

成功时，正文下面会再提醒一次：换成真实经历，并勾选「笔记含AI合成内容」。

## 让 GitHub Pages 生效

工作流在 `.github/workflows/pages.yml`。它只在推送到 `main`（且改了页面或工作流）时，把 `index.html`、`style.css`、`app.js` 部署出去。合并进 `main` 之前不会发布。

仓库主人要做的事：

1. 把改动合并进 `main`。
2. 打开仓库 **Settings → Pages → Build and deployment**，**Source 选 GitHub Actions**（不要选 Deploy from a branch）。
3. 到 **Actions** 看 “Deploy to GitHub Pages” 是否成功。若提示权限不够：再打开 **Settings → Actions → General → Workflow permissions**，选 **Read and write permissions**。
4. 仓库保持公开（免费计划上，公开仓库才能用 Pages）。工作流变绿后，站点在 <https://unknowzay.github.io/xhs-grok-helper/> ，有时要等一分钟。

## 文件

| 文件 | 作用 |
| --- | --- |
| `index.html` `style.css` `app.js` | 静态网页，放在仓库根目录，给 GitHub Pages 用 |
| `cli.py` | 命令行，同一套草稿 |
| `requirements.txt` | 只有 `requests` |
| `.github/workflows/pages.yml` | 部署到 GitHub Pages |

## 许可

[MIT](LICENSE)
