"""Score paced local ASR replay. Re-run on the saved JSON without opening a model."""
import argparse
from collections import Counter, defaultdict, deque
from datetime import datetime
from itertools import permutations
import json
import math
from pathlib import Path
import re
import unicodedata


def plain(s):
    return "".join(c for c in unicodedata.normalize("NFKC", s) if c.isalnum() or c == "〇")


def normalized(s):
    # Symmetric scoring only. Keep 万/亿 and other units, and all negations.
    digits = str.maketrans("〇零一二三四五六七八九兩两萬億沒無認異議簽", "0012345678922万亿没无认异议签")
    text = unicodedata.normalize("NFKC", s).translate(digits)
    return plain(re.sub(r"([0-9]?)十([0-9]?)", lambda m: (m[1] or "1") + (m[2] or "0"), text))


def distance(a, b):
    row = list(range(len(b) + 1))
    for i, x in enumerate(a):
        nxt = [i + 1]
        for j, y in enumerate(b):
            nxt.append(min(nxt[-1] + 1, row[j+1] + 1, row[j] + (x != y)))
        row = nxt
    return row[-1]


def align(refs, observed):
    # Maximum shared time first, with neither text nor speaker used for matching.
    edges = []
    for i, ref in enumerate(refs):
        for j, turn in enumerate(observed):
            shared = min(ref["end"], turn["start"] + turn["length"]) - max(ref["start"], turn["start"])
            if 2 * shared >= ref["end"] - ref["start"] and plain(turn["text"]):
                edges.append((-shared, i, j))
    aligned, used = {}, set()
    for _, i, j in sorted(edges):
        if i not in aligned and j not in used:
            aligned[i] = observed[j]
            used.add(j)
    return aligned


def pct(errors, total):
    return f"{errors / total:.1%}" if total else "—"


def quantiles(ms):
    ordered = sorted(ms)
    if not ordered:
        return "—"
    return " / ".join(str(round(ordered[math.ceil(len(ms) * p) - 1])) for p in [.5, .95])


def queue_model(observed):
    # FIFO service times are cycled, not independently sampled. A draft-only
    # message occupies one slot; assume negligible cost for its delivery.
    jobs = [t for clip in observed for t in clip["turns"]]
    if not jobs:
        return "无可用的实测服务时间。"
    lines = ["## 离散队列模拟", "",
             "按实测片段顺序循环取样，单线程、待处理上限 30 秒音频和 96 个任务。积压时仅发已有字幕，按零耗时估算。"
             "固定间隔投递 1,200 次，模拟集中到达，未连续运行模型或测量进程内存。", "",
             "| 投递间隔 | 送入二次转写 | 仅临时字幕 | 丢弃 | 排队峰值 | 最长等待 |",
             "|---|---:|---:|---:|---:|---:|"]
    for gap in [1000, 500]:
        waiting = deque()
        free = peak = peak_wait = dropped = draft_only = 0
        for i in range(1200):
            now = i * gap
            job = jobs[i % len(jobs)]
            while waiting and waiting[0][0] <= now:
                waiting.popleft()
            length = job["length"]
            cost = job["service_ms"]
            if len(waiting) >= 96:
                dropped += 1
                continue
            if sum(x[1] for x in waiting) + length > 30 * 16000:
                if not job["draft"]:
                    dropped += 1
                    continue
                draft_only += 1
                length = cost = 0
            start = max(free, now)
            if start > now:
                waiting.append((start, length))
            free = start + cost
            peak = max(peak, len(waiting))
            peak_wait = max(peak_wait, start - now)
        lines.append(f"| {gap} ms | {1200-dropped-draft_only} | {draft_only} | {dropped} | {peak} | {peak_wait / 1000:.2f} 秒 |")
    return "\n".join(lines)


def summarize(data, queue_sim):
    refs, observations = data["references"], data["observed"]
    if not refs or len(refs) != len(observations):
        raise ValueError("音轨与实测结果数量不符")
    clips = [(r, o, align(r["turns"], o["turns"])) for r, o in zip(refs, observations)]
    # Anonymous cluster labels have no intrinsic order. Learn one global
    # permutation for the entire two-voice session, never one per clip.
    pairs = Counter((r["turns"][i]["voice"], t["cluster"]) for r, _, a in clips
                    for i, t in a.items() if t["cluster"] and r["kind"] != "重叠")
    labels = sorted({c for _, c in pairs}) + [None, None]
    best = max(permutations(labels, 2), key=lambda p: pairs[0, p[0]] + pairs[1, p[1]])
    stats = defaultdict(Counter)
    first, stable = [], []
    merged = 0
    issues = []
    fields = {
        "金额": re.compile(r"[0-9]+[万亿]?元"),
        "日期": re.compile(r"(?:[0-9]+年)?[0-9]+月[0-9]+日"),
        "否定词": re.compile(r"没有|[不无未非没]|(?<!是)否"),
    }
    eligible, equal = Counter(), Counter()
    for ref, obs, aligned in clips:
        kind, truth = ref["kind"], ref["turns"]
        group = Counter(n=len(truth), extra=sum(bool(plain(t["text"])) for t in obs["turns"]) - len(aligned),
                        failures=sum(bool(t.get("engine_error")) for t in obs["turns"]))
        a = "".join(r["text"] for r in truth)
        b = "".join(t["text"] for t in obs["turns"])
        for k, norm in [("raw", plain), ("norm", normalized)]:
            group[k] = distance(norm(a), norm(b))
            group[k+"len"] = len(norm(a))
        if obs["first_ms"] is not None and obs["first_ms"] >= truth[0]["start"] / 16:
            first.append(obs["first_ms"] - truth[0]["start"] / 16)
        for i, target in enumerate(truth):
            out = aligned.get(i)
            for name, pattern in fields.items():
                expected = pattern.findall(normalized(target["text"]))
                if expected:
                    eligible[name] += 1
                    equal[name] += int(out is not None and expected == pattern.findall(normalized(out["text"])))
            if out is None:
                group["miss"] += 1
                issues.append((kind, target["text"], "未匹配独立转写"))
                continue
            cluster = out["cluster"]
            if not cluster:
                group["pending"] += 1
            elif kind == "重叠" or cluster != best[target["voice"]]:
                group["wrong"] += 1
            else:
                group["ok"] += 1
            group["review"] += int(bool(out["review"]))
            group["exact"] += int(normalized(target["text"]) == normalized(out["text"]))
            if not out.get("engine_error") and out["review"] != "仅实时转写" and out["done_ms"] >= target["end"] / 16:
                stable.append(out["done_ms"] - target["end"] / 16)
            if normalized(target["text"]) != normalized(out["text"]):
                issues.append((kind, target["text"], out["text"]))
        if group["norm"] == 0:
            merged += group["miss"]
        stats[kind].update(group)
        stats["全组"].update(group)
    total = stats["全组"]
    lines = [
        "# 本机庭审语音合成回放", "",
        f"运行目录 `{data['runtime']}`", "",
        f"{len(clips)} 条音轨共 {total['n']} 句，规范化后逐句完全一致 {total['exact']} 句，"
        f"未独立转写 {total['miss']} 句（{pct(total['miss'], total['n'])}）。"
        f"其中 {merged} 句所在音轨拼接后文字完整，仅缺少独立分段。已匹配句中提示复核 {total['review']} 句，另有 {total['extra']} 段未匹配输出。", "",
        "| 场景 | 句数 | 原文 CER | 规范 CER | 整句相符 | 漏句 | 分人正确 | 错分 | 身份待核 |",
        "|---|---:|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for kind in [k for k in stats if k != "全组"] + ["全组"]:
        s = stats[kind]
        lines.append(f"| {kind} | {s['n']} | {pct(s['raw'], s['rawlen'])} | {pct(s['norm'], s['normlen'])} "
                     f"| {s['exact']} | {s['miss']} | {s['ok']} | {s['wrong']} | {s['pending']} |")
    lines += [
        "", "各类词项按句比较规范化后的出现顺序，未匹配计错。"
        + "、".join(f"{name} {equal[name]}/{eligible[name]}" for name in fields if eligible[name]) + "。"
        "否定词不含问句中的“是否”，词项一致不代表语义相同。", "", "## 回放实测", "",
        f"- 每轨首句起声至首条非空临时字幕 P50 / P95 为 {quantiles(first)} ms，有字幕 {len(first)}/{len(clips)} 轨。",
        f"- 参考句末至稳定输出 P50 / P95 为 {quantiles(stable)} ms，纳入 {len(stable)}/{total['n']} 句。",
        f"- 最大喂入滞后 {max(o['max_lag_ms'] for o in observations)} ms，"
        f"实时工作进程重启 {sum(o['restarts'] for o in observations)} 次，Whisper 错误或超时 {total['failures']} 段。",
        "", "按 150 ms 分块实时喂入，以单调时钟记录首次非空字幕和转写、分人完成时刻，减去参考音轨起止时刻。"
        "首字仅计每轨首句，句后耗时排除未匹配、仅实时稿和提前结束的片段。合成语音裁切两端各留至多 20 ms。包括识别线程排队，未计入设备、界面、实时模型首次加载。", "",
        "## 口径", "",
        "- 中文语音由系统 Tingting、Eddy 以 205 语速合成。环境噪声为固定种子 726 的高斯噪声，标准差 90 个 PCM16 单位。"
        "远场为 0.024 倍衰减，加 37.5 和 90 ms 回声及标准差 24 的噪声，两种模式用相同波形。样本有重复，不能外推真实庭审。",
        "- CER 为每轨参考句与输出各自拼接后的编辑距离之和除以参考字数。原文去标点和空白，规范评分另统一常见繁简、数字和十位写法。"
        "重叠按合成顺序拼接。保留原始输出，参考文本不参与识别。",
        "- 参考句与非空输出按时间交集从大到小一对一匹配，至少覆盖该句一半才计入。未匹配计漏句，含合并发言。"
        "语音完全同时重叠时无法据时间区分归属，强行归人计错分。分人按全场两个匿名声线与聚类编号的最优一对一映射，未绑定身份单列，未验证诉讼角色。", "",
    ]
    if issues:
        lines += ["## 逐句差异", ""] + [f"- {k}　{a} → {b}" for k, a, b in issues] + [""]
    if queue_sim:
        lines.append(queue_model(observations))
    return "\n".join(lines) + "\n"


def report(data, scratch, queue_sim):
    text = summarize(data, queue_sim)
    scratch.mkdir(exist_ok=True)
    root = scratch / ("hearing-" + datetime.now().strftime("%Y%m%d-%H%M%S-%f"))
    root.with_suffix(".json").write_text(json.dumps(data, ensure_ascii=False, indent=2))
    root.with_suffix(".md").write_text(text)
    print(text, root.with_suffix(".md"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("measurements", type=Path)
    parser.add_argument("--queue-sim", action="store_true")
    args = parser.parse_args()
    report(json.loads(args.measurements.read_text()), Path(__file__).resolve().parents[1] / "tmp", args.queue_sim)
