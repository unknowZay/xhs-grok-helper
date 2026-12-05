#!/usr/bin/env python3
"""用 Grok 起草一篇小红书笔记。密钥放在环境变量 XAI_API_KEY 里。

网页版打不开接口时，用这个命令行。提示词和 app.js 是同一份，
改完请运行：python cli.py --self-check
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path

API_URL = "https://api.x.ai/v1/chat/completions"
MODEL = "grok-4.7"
MAX_NOTES = 6000
ROOT = Path(__file__).resolve().parent

REMINDER = "这是草稿，不是成品。请把【请补上：…】换成你的真实经历和数据，确认没有编造的收入或故事，再到小红书发布页勾选「笔记含AI合成内容」。"

TYPE_HINTS = {
    "工具测评": "按测评来组织：这个工具用来做什么、上手门槛、适合谁、不适合谁。用户没写实测，就不要写评分和数字结论。",
    "副业复盘": "按复盘来组织：做了什么、卡在哪里、下一步打算做什么。笔记里没有的收入和数据，不要写成已经发生。",
    "避坑指南": "只写笔记里点到的坑。没写到的坑用占位，不要编一段「我当时怎么踩的」故事。",
    "教程": "按步骤写，让人能照着做。笔记里没写清的按钮和路径，用占位，不要假装有截图。",
}

SYSTEM_PROMPT = """你是小红书笔记草稿助手，帮一个刚起步的中文创作者整理草稿。这个账号只写 AI 工具和自己的副业、小项目。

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
{"titles":["标题一","标题二","标题三"],"cover":"封面大字","body":"第一段\\n\\n第二段","hashtags":["#AI工具","#副业"]}"""


def configure_stdio() -> None:
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is None:
            continue
        try:
            reconfigure(encoding="utf-8")
        except Exception:
            pass


def fail(message: str, code: int = 2) -> None:
    print(message, file=sys.stderr)
    raise SystemExit(code)


def redact(text: str, secret: str) -> str:
    value = text or ""
    if not secret or not value:
        return value
    return value.replace(secret, "（密钥已隐藏）")


def build_user_content(post_type: str, notes: str) -> str:
    hint = TYPE_HINTS.get(post_type, "")
    return "\n".join(
        [
            f"笔记类型：{post_type}",
            hint,
            "",
            "主题和笔记（这是全部事实，不要补充没写的经历）：",
            notes.strip(),
        ]
    )


def strip_title(title: str) -> str:
    return re.sub(r"^\s*\d+\s*[.、．]\s*", "", str(title or "")).strip()


def normalize_tag(tag: str) -> str:
    bare = str(tag or "").strip().lstrip("#")
    return f"#{bare}" if bare else ""


def normalize_body(body: str) -> str:
    return str(body or "").replace("\\n", "\n").strip()


def parse_draft(text: str) -> dict:
    source = str(text or "")
    decoder = json.JSONDecoder()
    found = None
    index = 0
    while index < len(source):
        start = source.find("{", index)
        if start < 0:
            break
        try:
            obj, _end = decoder.raw_decode(source[start:])
        except json.JSONDecodeError:
            index = start + 1
            continue
        if isinstance(obj, dict) and isinstance(obj.get("titles"), list):
            found = obj
        index = start + 1
    if found is None:
        raise ValueError("模型没有返回能解析的草稿。可以再试一次。")

    titles = [strip_title(item) for item in found["titles"]]
    titles = [item for item in titles if item][:3]
    if not titles:
        raise ValueError("草稿里没有标题。可以再试一次。")

    body = normalize_body(found.get("body") or "")
    if not body:
        raise ValueError("草稿里没有正文。可以再试一次。")

    tags = found.get("hashtags")
    if isinstance(tags, str):
        tags = re.split(r"[\s,，]+", tags)
    if not isinstance(tags, list):
        tags = []

    return {
        "titles": titles,
        "cover": str(found.get("cover") or "").strip(),
        "body": body,
        "hashtags": [tag for tag in (normalize_tag(item) for item in tags) if tag],
    }


def explain_http(status: int, raw: str, secret: str, model: str) -> str:
    detail = ""
    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        data = None
    if isinstance(data, dict):
        err = data.get("error")
        if isinstance(err, str):
            detail = err
        elif isinstance(err, dict) and err.get("message"):
            detail = str(err["message"])
        elif data.get("message"):
            detail = str(data["message"])
    if not detail:
        detail = (raw or "")[:400]
    detail = redact(detail, secret)
    lower = detail.lower()
    if "api key" in lower or "incorrect api key" in lower:
        return "密钥不正确。到 console.x.ai 重新复制一把，看有没有多出空格或引号。"
    if status in (401, 403):
        return f"密钥被拒绝了（{status}）。" + (f"接口说：{detail}" if detail else "")
    if status == 429:
        return "请求太频繁，或账号额度不够。等一会儿再试。"
    if status == 410:
        return "接口说这个写法已经不用了（410）。" + (f" {detail}" if detail else "")
    if status == 404 or "model" in lower:
        return f"没有找到模型 {model}。可以换 --model，或设置环境变量 XAI_MODEL。 {detail}"
    return f"接口返回了 {status}。" + (f" {detail}" if detail else "")


def call_grok(api_key: str, post_type: str, notes: str, model: str) -> dict:
    try:
        import requests
    except ImportError:
        fail("缺少 requests。先运行：pip install -r requirements.txt", 1)

    payload = {
        "model": model,
        "stream": False,
        "temperature": 0.7,
        # 只限制可见输出。推理 token 另算，见 xAI Chat Completions 文档。
        "max_completion_tokens": 2500,
        # 不传 tools，也不传已经废弃的 search_parameters（现在会 410）。
        # 这篇草稿只使用用户写下的笔记。
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": build_user_content(post_type, notes)},
        ],
    }
    try:
        response = requests.post(
            API_URL,
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
            },
            json=payload,
            timeout=(15, 180),
        )
    except requests.Timeout:
        fail("等了 3 分钟还没有结果。可以再试一次。", 1)
    except requests.RequestException as exc:
        fail("没有连上 api.x.ai：" + redact(str(exc), api_key), 1)

    if response.status_code >= 400:
        fail(explain_http(response.status_code, response.text, api_key, model), 1)

    try:
        data = response.json()
    except ValueError:
        fail("接口没有返回 JSON。", 1)

    try:
        message = data["choices"][0]["message"]
    except (KeyError, IndexError, TypeError):
        fail("接口没有返回正文。可以再试一次。", 1)

    refusal = message.get("refusal")
    if refusal:
        fail("模型拒绝了这次草稿：" + redact(str(refusal), api_key), 1)

    content = message.get("content") or ""
    if not str(content).strip():
        fail("接口没有返回正文。可以再试一次。", 1)

    finish = data["choices"][0].get("finish_reason")
    try:
        return parse_draft(content)
    except ValueError as exc:
        if finish == "length":
            fail("草稿写到一半被截断了。可以再试一次。", 1)
        fail(str(exc), 1)


def format_draft(draft: dict) -> str:
    lines = [
        "标题",
        *[f"{index}. {title}" for index, title in enumerate(draft["titles"], 1)],
        "",
        "封面文案",
        draft["cover"] or "（无）",
        "",
        "正文",
        draft["body"],
        "",
        "标签",
        " ".join(draft["hashtags"]),
        "",
        REMINDER,
    ]
    return "\n".join(lines)


def resolve_notes(args: argparse.Namespace) -> str:
    if args.notes and args.notes != "-":
        return args.notes.strip()
    if args.notes == "-" or not sys.stdin.isatty():
        return sys.stdin.read().strip()
    return ""


def decode_js_template(raw: str) -> str:
    """把 app.js 模板字符串的源码还原成运行时的值。只处理这里用到的转义。"""
    out: list[str] = []
    index = 0
    while index < len(raw):
        if raw[index] == "\\" and index + 1 < len(raw):
            nxt = raw[index + 1]
            if nxt in "\\`$":
                out.append(nxt)
                index += 2
                continue
            if nxt == "n":
                out.append("\n")
                index += 2
                continue
        out.append(raw[index])
        index += 1
    return "".join(out)


def read_js_const(name: str):
    text = (ROOT / "app.js").read_text(encoding="utf-8")
    marker = f"const {name} = "
    start = text.index(marker) + len(marker)
    if text.startswith("`", start):
        end = text.index("`;", start)
        return decode_js_template(text[start + 1 : end])
    if text.startswith('"', start):
        end = text.index('";', start)
        return json.loads(text[start : end + 1])
    if text.startswith("{", start):
        end = text.index("\n};", start)
        return json.loads(text[start : end + 2])
    raise RuntimeError(f"读不到 app.js 里的 {name}")


def self_check() -> None:
    draft = parse_draft(
        "说明\n```json\n"
        '{"titles":["1. 别再收藏了","第二个","第三个"],"cover":"先写再用",'
        '"body":"一行\\n两行","hashtags":["AI工具"," #副业 "]}\n```'
    )
    assert draft["titles"] == ["别再收藏了", "第二个", "第三个"], draft["titles"]
    assert draft["cover"] == "先写再用"
    assert draft["body"] == "一行\n两行"
    assert draft["hashtags"] == ["#AI工具", "#副业"]
    assert normalize_body("甲\\n乙") == "甲\n乙"

    fenced_only = parse_draft('{"titles":["只有标题"],"cover":"","body":"正文","hashtags":"#工具 #副业"}')
    assert fenced_only["hashtags"] == ["#工具", "#副业"]

    try:
        parse_draft("这里没有草稿")
    except ValueError:
        pass
    else:
        raise AssertionError("坏输出应该解析失败")

    assert "不要编造收入" in SYSTEM_PROMPT
    assert "个人经历" in SYSTEM_PROMPT
    assert "笔记含AI合成内容" in REMINDER
    user = build_user_content("教程", "先写这里")
    assert "笔记类型：教程" in user
    assert TYPE_HINTS["教程"] in user
    assert "先写这里" in user
    assert redact("key=secret-value", "secret-value") == "key=（密钥已隐藏）"

    assert read_js_const("MODEL") == MODEL
    assert read_js_const("REMINDER") == REMINDER
    assert read_js_const("SYSTEM_PROMPT") == SYSTEM_PROMPT
    assert read_js_const("TYPE_HINTS") == TYPE_HINTS

    html = (ROOT / "index.html").read_text(encoding="utf-8")
    for post_type in TYPE_HINTS:
        if post_type not in html:
            raise AssertionError(f"index.html 缺少笔记类型：{post_type}")
    if "笔记含AI合成内容" not in html:
        raise AssertionError("网页上缺少发布提醒")
    if "localStorage" not in html:
        raise AssertionError("网页上没说明密钥存在哪里")

    print("self-check ok")


def main(argv: list[str] | None = None) -> None:
    configure_stdio()
    parser = argparse.ArgumentParser(
        description="用 Grok 起草一篇小红书笔记（AI 工具 / 副业）。",
        epilog="发布前把占位换成真实经历，并在小红书勾选「笔记含AI合成内容」。密钥放在环境变量 XAI_API_KEY，不要写进命令参数。",
    )
    parser.add_argument("notes", nargs="?", help="主题和笔记。写 - 或留空并从管道读入")
    parser.add_argument(
        "--type",
        "-t",
        default="工具测评",
        choices=list(TYPE_HINTS),
        help="笔记类型，默认工具测评",
    )
    parser.add_argument("--model", default=os.environ.get("XAI_MODEL", MODEL), help="模型 id，默认 grok-4.7")
    parser.add_argument("--json", action="store_true", help="只打印 JSON（里面带发布提醒）")
    parser.add_argument("--self-check", action="store_true", help="不联网，检查解析和提示词是否和网页一致")
    args = parser.parse_args(argv)

    if args.self_check:
        self_check()
        return

    notes = resolve_notes(args)
    if not notes:
        fail('还没有主题。例如：python cli.py --type 工具测评 "这周用 Grok 读了一段英文报错"')
    if len(notes) > MAX_NOTES:
        fail(f"笔记超过 {MAX_NOTES} 字了。先剪成这次想写的那一段。")

    api_key = os.environ.get("XAI_API_KEY", "").strip()
    if not api_key:
        fail("没有找到环境变量 XAI_API_KEY。到 console.x.ai 创建密钥，再 export XAI_API_KEY=你的密钥")

    draft = call_grok(api_key, args.type, notes, args.model.strip() or MODEL)
    if args.json:
        print(json.dumps({**draft, "reminder": REMINDER}, ensure_ascii=False, indent=2))
    else:
        print(format_draft(draft))


if __name__ == "__main__":
    main()
