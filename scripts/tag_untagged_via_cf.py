#!/usr/bin/env python3
"""
针对洛谷 404 的无官方 tag 题目（主要是 ICPC 区域赛 / 冠军赛镜像，如 1938F、2052B、2073G）：
直接从 Codeforces 官方题面页抓取正文，通过轻量 LLM（OpenAI 兼容接口）或英文规则提取器
自动补全标准 CF analyzed_tags 并原子写回 cf_problems_cache.json。

用法示例:
  1. 查看当前所有无官方 tag 的有评分题（仅约 178 题）:
     python3 scripts/tag_untagged_via_cf.py --list

  2. 使用 LLM 精准打标（推荐，支持任意 OpenAI 兼容接口，如 DeepSeek / Gemini / OpenAI）:
     LLM_API_KEY="sk-..." LLM_BASE_URL="https://api.deepseek.com/v1" LLM_MODEL="deepseek-chat" \
       python3 scripts/tag_untagged_via_cf.py --limit 50

  3. 仅使用英文题面规则提取（无 API Key 兜底）:
     python3 scripts/tag_untagged_via_cf.py --no-llm --limit 20
"""

import argparse
import html
import json
import os
import re
import time
import urllib.request

OFFICIAL_CF_TAGS = [
    "2-sat", "binary search", "bitmasks", "brute force", "chinese remainder theorem",
    "combinatorics", "constructive algorithms", "data structures", "dfs and similar",
    "divide and conquer", "dp", "dsu", "expression parsing", "fft", "flows", "games",
    "geometry", "graph matchings", "graphs", "greedy", "hashing", "implementation",
    "interactive", "math", "matrices", "meet-in-the-middle", "number theory",
    "probabilities", "schedules", "shortest paths", "sortings", "string suffix structures",
    "strings", "ternary search", "trees", "two pointers",
]
OFFICIAL_TAG_SET = set(OFFICIAL_CF_TAGS)

EN_STATEMENT_RULES = {
    "trees": [r"\btree\b", r"\brooted tree\b", r"\bsubtree\b", r"\bleaf\b"],
    "graphs": [r"\bundirected graph\b", r"\bdirected graph\b", r"\bvertices\b.*\bedges\b", r"\bconnected component\b"],
    "shortest paths": [r"\bshortest path\b", r"\bminimum distance\b"],
    "strings": [r"\bsubstring\b", r"\bpalindrome\b", r"\blexicographically\b", r"\bprefix\b.*\bsuffix\b"],
    "geometry": [r"\bpolygon\b", r"\bconvex hull\b", r"\bcoordinates\b", r"\beuclidean\b", r"\btriangle\b"],
    "probabilities": [r"\bexpected value\b", r"\bprobability\b", r"\buniformly at random\b"],
    "games": [r"\bplay optimally\b", r"\btake turns\b", r"\balice and bob\b", r"\bwinning strategy\b"],
    "interactive": [r"\binteractive problem\b", r"\bflush\b", r"\binteractor\b"],
    "number theory": [r"\bgcd\b", r"\bdivisor\b", r"\bprime\b", r"\bmodulo\b.*\b998244353\b|\b10\^9\s*\+\s*7\b"],
    "combinatorics": [r"\bnumber of ways\b", r"\bpermutation\b", r"\bbinomial\b"],
    "bitmasks": [r"\bbitwise xor\b", r"\bbitwise and\b", r"\bbitwise or\b"],
    "matrices": [r"\bmatrix\b", r"\bdeterminant\b"],
    "flows": [r"\bmaximum flow\b", r"\bminimum cut\b", r"\bbipartite\b"],
    "data structures": [r"\bqueries\b", r"\bupdate\b.*\bquery\b"],
}


def strip_html(raw_html):
    text = re.sub(r"<script[\s\S]*?</script>", " ", raw_html, flags=re.I)
    text = re.sub(r"<style[\s\S]*?</style>", " ", text, flags=re.I)
    text = re.sub(r"<[^>]+>", " ", text)
    text = html.unescape(text)
    return re.sub(r"\s+", " ", text).strip()


def fetch_cf_statement(contest_id, index, timeout=15):
    url = f"https://codeforces.com/problemset/problem/{contest_id}/{index}"
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
            "Accept-Language": "en-US,en;q=0.9",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        page = resp.read().decode("utf-8", errors="ignore")

    m = re.search(r'<div class="problem-statement">([\s\S]*?)</div>\s*</div>\s*<script', page)
    chunk = m.group(1) if m else page[:15000]
    return strip_html(chunk)[:6000]


def tag_with_rules(statement_text):
    lower = statement_text.lower()
    matched = []
    for tag, patterns in EN_STATEMENT_RULES.items():
        hits = sum(1 for pat in patterns if re.search(pat, lower))
        if hits >= 1:
            matched.append((hits, tag))
    matched.sort(reverse=True)
    return [t for _, t in matched[:4]]


def tag_with_llm(problem_id, title, rating, statement_text, api_key, base_url, model):
    prompt = (
        f"You are an ICPC/Codeforces problem classifier.\n"
        f"Given Codeforces problem {problem_id} ({title}, rating {rating}), return 1 to 4 official tags "
        f"STRICTLY chosen from this allowed list:\n{', '.join(OFFICIAL_CF_TAGS)}\n\n"
        f"Output ONLY a JSON array of strings, e.g. [\"dp\", \"graphs\"].\n\n"
        f"Problem statement:\n{statement_text[:4000]}"
    )
    body = json.dumps({
        "model": model,
        "temperature": 0.1,
        "messages": [{"role": "user", "content": prompt}],
    }).encode("utf-8")

    endpoint = base_url.rstrip("/") + "/chat/completions"
    req = urllib.request.Request(
        endpoint,
        data=body,
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        res = json.loads(resp.read().decode("utf-8"))
    content = res["choices"][0]["message"]["content"]
    m = re.search(r"\[[\s\S]*?\]", content)
    if not m:
        return []
    raw_tags = json.loads(m.group(0))
    return [t for t in raw_tags if isinstance(t, str) and t in OFFICIAL_TAG_SET][:4]


def save_atomic(path, payload):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(payload, f, separators=(",", ":"))
    os.replace(tmp, path)


def main():
    repo_root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
    parser = argparse.ArgumentParser(description="Tag untagged rated CF problems directly via CF statement + LLM/rules")
    parser.add_argument("--cache", default=os.path.join(repo_root, "cf_problems_cache.json"))
    parser.add_argument("--list", action="store_true", help="List untagged rated problems and exit")
    parser.add_argument("--no-llm", action="store_true", help="Use English rule extractor instead of LLM API")
    parser.add_argument("--limit", type=int, default=50, help="Max problems to process in one run")
    parser.add_argument("--delay", type=float, default=1.5, help="Delay between CF requests in seconds")
    args = parser.parse_args()

    with open(args.cache, "r", encoding="utf-8") as f:
        data = json.load(f)

    targets = [
        p for p in data.get("problems", [])
        if (p.get("rating") or 0) > 0 and not p.get("tags") and not p.get("analyzed_tags")
    ]
    targets.sort(key=lambda p: p.get("contestId", 0), reverse=True)

    print(f"Found {len(targets)} rated problems without official/analyzed tags.")
    if args.list:
        for p in targets[:30]:
            print(f"  CF{p['contestId']}{p['index']} (rating={p['rating']}) - {p['name']}")
        if len(targets) > 30:
            print(f"  ... and {len(targets) - 30} more")
        return

    api_key = os.environ.get("LLM_API_KEY", "")
    base_url = os.environ.get("LLM_BASE_URL", "https://api.openai.com/v1")
    model = os.environ.get("LLM_MODEL", "gpt-4o-mini")
    use_llm = (not args.no_llm) and bool(api_key)
    if not args.no_llm and not api_key:
        print("[warn] LLM_API_KEY not set, falling back to English rule-based extractor (--no-llm).")

    processed = 0
    tagged = 0
    for p in targets[:args.limit]:
        cid, idx = p["contestId"], p["index"]
        pid = f"{cid}{idx}"
        try:
            stmt = fetch_cf_statement(cid, idx)
            if use_llm:
                tags = tag_with_llm(pid, p["name"], p["rating"], stmt, api_key, base_url, model)
                status = "cf_llm"
            else:
                tags = tag_with_rules(stmt)
                status = "cf_rules"

            p["analyzed_tags"] = tags
            p["analyzed_status"] = status
            processed += 1
            if tags:
                tagged += 1
            print(f"[{processed}/{min(len(targets), args.limit)}] CF{pid} ({p['rating']}): {tags}")

            if processed % 10 == 0:
                save_atomic(args.cache, data)
        except Exception as e:
            print(f"[warn] Failed CF{pid}: {e}")
        time.sleep(args.delay)

    if processed > 0:
        save_atomic(args.cache, data)
    print(f"Done: processed={processed}, tagged={tagged}")


if __name__ == "__main__":
    main()
