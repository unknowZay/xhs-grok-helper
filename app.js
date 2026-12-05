// 小红书草稿助手。密钥只进 localStorage，请求只发往 api.x.ai。
// 提示词要和 cli.py 里的同名常量保持一致，改完跑：python cli.py --self-check

const API_URL = "https://api.x.ai/v1/chat/completions";
const MODEL = "grok-4.7";
const STORAGE_KEY = "xhs-grok-helper.apiKey";
const MAX_NOTES = 6000;
const REQUEST_MS = 180000;

const REMINDER = "这是草稿，不是成品。请把【请补上：…】换成你的真实经历和数据，确认没有编造的收入或故事，再到小红书发布页勾选「笔记含AI合成内容」。";

const TYPE_HINTS = {
  "工具测评": "按测评来组织：这个工具用来做什么、上手门槛、适合谁、不适合谁。用户没写实测，就不要写评分和数字结论。",
  "副业复盘": "按复盘来组织：做了什么、卡在哪里、下一步打算做什么。笔记里没有的收入和数据，不要写成已经发生。",
  "避坑指南": "只写笔记里点到的坑。没写到的坑用占位，不要编一段「我当时怎么踩的」故事。",
  "教程": "按步骤写，让人能照着做。笔记里没写清的按钮和路径，用占位，不要假装有截图。"
};

const SYSTEM_PROMPT = `你是小红书笔记草稿助手，帮一个刚起步的中文创作者整理草稿。这个账号只写 AI 工具和自己的副业、小项目。

必须遵守：
1. 只用用户这次给出的主题和笔记。不要编造收入、粉丝、销量、节省的时间、使用时长，也不要编造用户没写过的个人经历。
2. 笔记里没有的事实，用占位标出来，格式固定为【请补上：这里写需要用户填的具体内容】。不要把占位写成已经发生的事。
3. 不要出现「我上个月赚了」「实测提升了 3 倍」这类没有来源的句子。不知道就留占位，或直接不写。
4. 语气像朋友在手机上聊天：短句、分段。可以少量 emoji，不要堆，不要营销腔，不要称呼「家人们」。
5. 给 3 个标题，角度要不一样，每个不超过 20 个字（含标点和 emoji）。
6. 封面文案是封面图上的一行大字，8 到 16 个字，不要带 #。
7. 正文大约 250 到 450 个字：开头一句钩子，中间 3 到 5 个短段，结尾一个可以回复的问题。素材不够就写短，不要注水。
8. 标签 6 到 10 个，每个以 # 开头，贴合 AI 工具或副业，不要无关热搜。
9. 只输出一个 JSON 对象，不要用 Markdown 代码块，不要额外解释。发布提醒不用你写。格式：
{"titles":["标题一","标题二","标题三"],"cover":"封面大字","body":"第一段\\n\\n第二段","hashtags":["#AI工具","#副业"]}`;

const CLI_HINT = `pip install -r requirements.txt
export XAI_API_KEY="你的密钥"
python cli.py --type 工具测评 "你的主题"`;

const EMPTY_TEXT = {
  title: "草稿会出现在这里",
  body: "生成之后你会看到 3 个标题、封面文案、正文和标签。可以整段复制，再去小红书里改。",
};

function charCount(text) {
  return Array.from(text || "").length;
}

function cleanKey(raw) {
  let key = String(raw || "").trim();
  if ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'"))) {
    key = key.slice(1, -1).trim();
  }
  if (key.toLowerCase().startsWith("bearer ")) key = key.slice(7).trim();
  return key;
}

function redact(text, secret) {
  const value = String(text || "");
  if (!secret || !value) return value;
  return value.split(secret).join("（密钥已隐藏）");
}

function buildUserContent(type, notes) {
  const hint = TYPE_HINTS[type] || "";
  return [
    "笔记类型：" + type,
    hint,
    "",
    "主题和笔记（这是全部事实，不要补充没写的经历）：",
    String(notes || "").trim(),
  ].join("\n");
}

function stripTitle(title) {
  return String(title || "").replace(/^\s*\d+\s*[.、．]\s*/, "").trim();
}

function normalizeTag(tag) {
  const bare = String(tag || "").trim().replace(/^#+/, "");
  return bare ? "#" + bare : "";
}

function normalizeBody(body) {
  return String(body || "").replace(/\\n/g, "\n").trim();
}

function extractObject(text, start) {
  if (text[start] !== "{") return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch (err) {
          return null;
        }
      }
    }
  }
  return null;
}

function parseDraft(text) {
  const source = String(text || "");
  let found = null;
  for (let i = 0; i < source.length; i++) {
    if (source[i] !== "{") continue;
    const obj = extractObject(source, i);
    if (obj && Array.isArray(obj.titles)) found = obj;
  }
  if (!found) throw new Error("模型没有返回能解析的草稿。可以再试一次。");

  const titles = found.titles.map(stripTitle).filter(Boolean).slice(0, 3);
  if (!titles.length) throw new Error("草稿里没有标题。可以再试一次。");

  const body = normalizeBody(found.body);
  if (!body) throw new Error("草稿里没有正文。可以再试一次。");

  let tags = found.hashtags;
  if (typeof tags === "string") tags = tags.split(/[\s,，]+/);
  if (!Array.isArray(tags)) tags = [];

  return {
    titles,
    cover: String(found.cover || "").trim(),
    body,
    hashtags: tags.map(normalizeTag).filter(Boolean),
  };
}

function apiErrorMessage(status, data, raw, secret) {
  let detail = "";
  if (data && typeof data === "object") {
    if (typeof data.error === "string") detail = data.error;
    else if (data.error && typeof data.error.message === "string") detail = data.error.message;
    else if (typeof data.message === "string") detail = data.message;
  }
  if (!detail && raw) detail = String(raw).slice(0, 400);
  detail = redact(detail, secret);
  const lower = detail.toLowerCase();

  if (lower.includes("api key") || lower.includes("incorrect api key")) {
    return "密钥不正确。到 console.x.ai 重新复制一把，看有没有多出空格或引号。";
  }
  if (status === 401 || status === 403) {
    return "密钥被拒绝了（" + status + "）。" + (detail ? "接口说：" + detail : "");
  }
  if (status === 429) return "请求太频繁，或账号额度不够。等一会儿再试。";
  if (status === 410) return "接口说这个写法已经不用了（410）。" + (detail ? " " + detail : "");
  if (status === 404 || lower.includes("model")) {
    return "没有找到模型 " + MODEL + "。xAI 如果换了模型 id，改 app.js 顶部的 MODEL，或命令行加 --model。 " + detail;
  }
  return "接口返回了 " + status + "。" + (detail ? " " + detail : "");
}

function formatDraft(draft) {
  return [
    draft.titles.join("\n"),
    "",
    "封面：" + (draft.cover || "（无）"),
    "",
    draft.body,
    "",
    draft.hashtags.join(" "),
    "",
    REMINDER,
  ].join("\n");
}

const api = {
  MODEL,
  SYSTEM_PROMPT,
  REMINDER,
  TYPE_HINTS,
  cleanKey,
  redact,
  buildUserContent,
  parseDraft,
  apiErrorMessage,
  formatDraft,
};

if (typeof module !== "undefined" && module.exports) module.exports = api;
if (typeof window !== "undefined") window.xhsHelper = api;

function init() {
  const form = document.querySelector("#form");
  const keyInput = document.querySelector("#api-key");
  const keyStatus = document.querySelector("#key-status");
  const notesInput = document.querySelector("#notes");
  const typeHint = document.querySelector("#type-hint");
  const formError = document.querySelector("#form-error");
  const submitBtn = document.querySelector("#submit");
  const empty = document.querySelector("#empty");
  const ready = document.querySelector("#ready");
  const toastEl = document.querySelector("#toast");

  let busy = false;
  let lastDraft = null;
  let toastTimer = 0;

  function toast(message) {
    toastEl.textContent = message;
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove("show"), 1600);
  }

  function showError(message, cors) {
    formError.replaceChildren();
    const p = document.createElement("p");
    p.textContent = message;
    formError.append(p);
    if (cors) {
      const extra = document.createElement("p");
      extra.textContent = "网页这时调用不了接口。请改用仓库里的命令行，密钥放在环境变量里，不要写进文件：";
      const pre = document.createElement("pre");
      pre.textContent = CLI_HINT;
      const win = document.createElement("p");
      win.textContent = "Windows 命令行用 set XAI_API_KEY=你的密钥，PowerShell 用 $env:XAI_API_KEY=\"你的密钥\"。";
      formError.append(extra, pre, win);
    }
    formError.hidden = false;
  }

  function clearError() {
    formError.hidden = true;
    formError.replaceChildren();
  }

  function persistKey() {
    const key = cleanKey(keyInput.value);
    try {
      if (key) localStorage.setItem(STORAGE_KEY, key);
      else localStorage.removeItem(STORAGE_KEY);
      keyStatus.textContent = key
        ? "已保存在这台浏览器的 localStorage。主题和笔记不会保存。"
        : "密钥只写进这台浏览器的 localStorage，请求直接发到 api.x.ai。";
    } catch (err) {
      keyStatus.textContent = "这台浏览器不能保存密钥。这次仍会用输入框里的，离开页面后要重新粘贴。";
    }
  }

  function selectedType() {
    const picked = form.querySelector('input[name="postType"]:checked');
    return picked ? picked.value : "工具测评";
  }

  function showTypeHint() {
    typeHint.textContent = TYPE_HINTS[selectedType()] || "";
  }

  function showEmpty(title, body) {
    empty.hidden = false;
    ready.hidden = true;
    empty.replaceChildren();
    const h = document.createElement("h2");
    h.textContent = title;
    const p = document.createElement("p");
    p.textContent = body;
    empty.append(h, p);
  }

  function renderDraft(draft) {
    lastDraft = draft;
    document.querySelector("#reminder").textContent = REMINDER;

    const list = document.querySelector("#title-list");
    list.replaceChildren();
    draft.titles.forEach((title) => {
      const li = document.createElement("li");
      const text = document.createElement("span");
      text.textContent = title;
      const count = document.createElement("span");
      count.className = "hint count";
      const n = charCount(title);
      count.textContent = n + " 字" + (n > 20 ? " · 超过 20 字，发布前可以再缩短" : "");
      li.append(text, count);
      list.append(li);
    });

    const cover = document.querySelector("#cover-text");
    cover.textContent = draft.cover || "（模型没有给封面文案）";

    document.querySelector("#body-text").textContent = draft.body;
    document.querySelector("#body-count").textContent = "正文约 " + charCount(draft.body) + " 字";

    const tags = document.querySelector("#tag-list");
    tags.replaceChildren();
    if (!draft.hashtags.length) {
      const missing = document.createElement("span");
      missing.className = "hint";
      missing.textContent = "（模型没有给标签）";
      tags.append(missing);
    } else {
      draft.hashtags.forEach((tag) => {
        const chip = document.createElement("span");
        chip.className = "tag";
        chip.textContent = tag;
        tags.append(chip);
      });
    }

    empty.hidden = true;
    ready.hidden = false;
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast("已复制");
    } catch (err) {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.left = "-9999px";
      document.body.append(area);
      area.select();
      let ok = false;
      try { ok = document.execCommand("copy"); } catch (copyErr) { ok = false; }
      area.remove();
      toast(ok ? "已复制" : "没复制成功，请手动选择文字");
    }
  }

  function copyPart(part) {
    if (!lastDraft) return;
    if (part === "titles") copyText(lastDraft.titles.join("\n"));
    else if (part === "cover") copyText(lastDraft.cover || "");
    else if (part === "body") copyText(lastDraft.body);
    else if (part === "tags") copyText(lastDraft.hashtags.join(" "));
  }

  async function generate(type, notes, key) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_MS);
    try {
      const response = await fetch(API_URL, {
        method: "POST",
        signal: controller.signal,
        headers: {
          Authorization: "Bearer " + key,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: MODEL,
          stream: false,
          temperature: 0.7,
          // 只限制可见输出。推理 token 另算，见 xAI Chat Completions 文档。
          max_completion_tokens: 2500,
          // 不传 tools，也不传已经废弃的 search_parameters（现在会 410）。
          // 这篇草稿只使用用户写下的笔记。
          messages: [
            { role: "system", content: SYSTEM_PROMPT },
            { role: "user", content: buildUserContent(type, notes) },
          ],
        }),
      });
      const raw = await response.text();
      let data = null;
      try { data = JSON.parse(raw); } catch (err) { data = null; }
      if (!response.ok) throw new Error(apiErrorMessage(response.status, data, raw, key));

      const message = data && data.choices && data.choices[0] && data.choices[0].message;
      if (message && message.refusal) throw new Error("模型拒绝了这次草稿：" + redact(message.refusal, key));
      const content = message && typeof message.content === "string" ? message.content : "";
      if (!content.trim()) throw new Error("接口没有返回正文。可以再试一次。");
      const finish = data.choices[0].finish_reason;
      try {
        return parseDraft(content);
      } catch (err) {
        if (finish === "length") throw new Error("草稿写到一半被截断了。可以再试一次。");
        throw err;
      }
    } finally {
      clearTimeout(timer);
    }
  }

  try {
    const saved = localStorage.getItem(STORAGE_KEY) || "";
    if (saved) keyInput.value = saved;
  } catch (err) {
    keyStatus.textContent = "读不到本机保存的密钥。把密钥贴进输入框就能用。";
  }
  persistKey();
  showTypeHint();

  keyInput.addEventListener("input", persistKey);
  keyInput.addEventListener("blur", () => {
    keyInput.value = cleanKey(keyInput.value);
    persistKey();
  });

  document.querySelector("#toggle-key").addEventListener("click", () => {
    const show = keyInput.type === "password";
    keyInput.type = show ? "text" : "password";
    const button = document.querySelector("#toggle-key");
    button.textContent = show ? "隐藏" : "显示";
    button.setAttribute("aria-pressed", String(show));
  });

  document.querySelector("#clear-key").addEventListener("click", () => {
    keyInput.value = "";
    try { localStorage.removeItem(STORAGE_KEY); } catch (err) { /* 清不掉也把输入框空着 */ }
    persistKey();
    keyInput.focus();
  });

  form.querySelectorAll('input[name="postType"]').forEach((input) => {
    input.addEventListener("change", showTypeHint);
  });

  document.querySelector("#copy-all").addEventListener("click", () => {
    if (lastDraft) copyText(formatDraft(lastDraft));
  });
  ready.querySelectorAll("[data-copy]").forEach((button) => {
    button.addEventListener("click", () => copyPart(button.getAttribute("data-copy")));
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    clearError();

    const key = cleanKey(keyInput.value);
    keyInput.value = key;
    persistKey();
    const notes = notesInput.value.trim();
    const type = selectedType();

    if (!key) {
      showError("先粘贴你自己的 xAI API 密钥。这个页面不带密钥。");
      keyInput.focus();
      return;
    }
    if (!notes) {
      showError("先写一点主题或笔记。哪怕两三句真实情况，也比空着强。");
      notesInput.focus();
      return;
    }
    if (charCount(notes) > MAX_NOTES) {
      showError("笔记超过 " + MAX_NOTES + " 字了。先剪成这次想写的那一段。");
      return;
    }

    busy = true;
    submitBtn.disabled = true;
    submitBtn.textContent = "正在写草稿…";
    showEmpty("正在请 Grok 写草稿…", "一般几十秒内回来。推理开着的时候会更久，最多等 3 分钟。");

    try {
      const draft = await generate(type, notes, key);
      renderDraft(draft);
    } catch (err) {
      if (lastDraft) renderDraft(lastDraft);
      else showEmpty(EMPTY_TEXT.title, EMPTY_TEXT.body);
      if (err && err.name === "AbortError") {
        showError("等了 3 分钟还没有结果，已取消。可以再试一次，或改用命令行。", true);
      } else if (err instanceof TypeError) {
        showError("浏览器没有拿到 api.x.ai 的响应。如果控制台写着 CORS 或 blocked by CORS，就是跨域被拦住了。网络断开时也会这样。", true);
      } else {
        showError((err && err.message) || "没有生成草稿。");
      }
    } finally {
      busy = false;
      submitBtn.disabled = false;
      submitBtn.textContent = "生成草稿";
    }
  });
}

if (typeof document !== "undefined") init();
