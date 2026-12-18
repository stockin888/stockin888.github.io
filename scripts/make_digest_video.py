#!/usr/bin/env python3
"""每日彙整重點短片：讀 data/digest.json，產生直式 1080x1920 影片。

台北時間 22:00 由 GitHub Actions 執行（.github/workflows/daily-video.yml）。
產出 videos/<YYYYMMDD>-digest.mp4 與 data/video.json manifest。
休市/彙整日期非當日（台北）則跳過產片，manifest 標示原因。
旁白：edge-tts zh-TW（workflow 內 pip 安裝）；數字 1 唸「壹」、宏碁唸「宏機」。
畫面：PIL 深紫霓虹、安全邊界（內容在 y=210~1600）、紅漲綠跌、非投資建議聲明。
"""
import argparse, json, os, re, subprocess, sys, tempfile
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent.parent
TAIPEI = ZoneInfo("Asia/Taipei")
W, H = 1080, 1920
SAFE_TOP, SAFE_BOT = 210, 1600
BG_TOP, BG_BOT = (38, 16, 72), (16, 6, 36)
PINK, YELLOW, CYAN, RED, GREEN, WHITE, MUTED = (
    (255, 92, 168), (255, 214, 64), (80, 220, 255),
    (255, 82, 82), (64, 220, 140), (255, 255, 255), (200, 190, 225))


def taipei_now():
    return datetime.now(TAIPEI)


def write_manifest(manifest, path):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(manifest, ensure_ascii=False, indent=1), encoding="utf-8")


def tts_text(text):
    """旁白文字替換：宏碁唸宏機、數字 1 唸壹（只改 TTS 文字，不改畫面）。"""
    t = text.replace("宏碁", "宏機")
    t = t.replace("1", "壹")
    t = re.sub(r"[「」『』《》【】#*`_~|]", "", t)
    return re.sub(r"\s+", " ", t).strip()


def find_font():
    cands = [
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Black.ttc",
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
        "/usr/share/fonts/truetype/noto/NotoSansCJK-Bold.ttc",
        os.path.expanduser("~/workspace/fonts/NotoSansCJKtc-Black.otf"),
        os.path.expanduser("~/workspace/fonts/NotoSansCJKtc-Bold.otf"),
    ]
    for c in cands:
        if os.path.exists(c):
            return c
    import glob
    hits = glob.glob("/usr/share/fonts/**/NotoSansCJK*", recursive=True) + \
        glob.glob("/usr/share/fonts/**/NotoSansTC*", recursive=True)
    return hits[0] if hits else None


def wrap(draw, text, font, max_w):
    lines, cur = [], ""
    for ch in str(text):
        if ch == "\n":
            lines.append(cur); cur = ""; continue
        if draw.textlength(cur + ch, font=font) > max_w and cur:
            lines.append(cur); cur = ch
        else:
            cur += ch
    if cur:
        lines.append(cur)
    return lines or [""]


def scene_image(path, tag, title_lines, cards, dialogue):
    """cards: [(label, big, sub, color)]；dialogue: 黃框旁白短句。"""
    from PIL import Image, ImageDraw, ImageFont
    grad = Image.new("RGB", (1, H))
    for y in range(H):
        r = y / H
        grad.putpixel((0, y), tuple(
            int(BG_TOP[i] + (BG_BOT[i] - BG_TOP[i]) * r) for i in range(3)))
    img = grad.resize((W, H))
    d = ImageDraw.Draw(img, "RGBA")
    for cx, cy, cr in [(120, 300, 150), (980, 520, 190), (900, 1500, 160), (90, 1650, 120)]:
        d.ellipse([cx - cr, cy - cr, cx + cr, cy + cr], fill=(255, 255, 255, 14))
    fp = find_font()
    F = lambda s: ImageFont.truetype(fp, s) if fp else ImageFont.load_default()
    d.rounded_rectangle([60, SAFE_TOP, 430, SAFE_TOP + 64], 32, outline=CYAN, width=3)
    d.text((245, SAFE_TOP + 32), tag, font=F(34), fill=CYAN, anchor="mm")
    d.rounded_rectangle([650, SAFE_TOP, 1020, SAFE_TOP + 64], 32, outline=YELLOW, width=3)
    d.text((835, SAFE_TOP + 32), "A+ 致富軌跡", font=F(34), fill=YELLOW, anchor="mm")
    y = SAFE_TOP + 96
    th = 84 * len(title_lines) + 36
    d.rounded_rectangle([60, y, 1020, y + th], 28, outline=PINK, width=4)
    for i, (line, color) in enumerate(title_lines):
        d.text((W // 2, y + 60 + i * 84), line, font=F(62), fill=color, anchor="mm")
    y += th + 44
    for label, big, sub, color in cards[:4]:
        d.rounded_rectangle([60, y, 1020, y + 168], 24, fill=(24, 12, 48, 235),
                            outline=color, width=3)
        d.text((100, y + 40), label, font=F(34), fill=MUTED, anchor="lm")
        d.text((100, y + 102), wrap(d, big, F(56), 880)[0], font=F(56),
               fill=color, anchor="lm")
        if sub:
            d.text((980, y + 132), wrap(d, sub, F(30), 560)[0], font=F(30),
                   fill=YELLOW, anchor="rm")
        y += 192
    dy = SAFE_BOT - 210
    d.rounded_rectangle([60, dy, 1020, dy + 150], 24, fill=(30, 20, 8, 240),
                        outline=YELLOW, width=3)
    for i, line in enumerate(wrap(d, dialogue, F(40), 880)[:2]):
        d.text((100, dy + 48 + i * 56), line, font=F(40), fill=WHITE, anchor="lm")
    d.text((W // 2, SAFE_BOT + 24), "非投資買賣建議，請勿以此為買賣依據",
           font=F(30), fill=MUTED, anchor="mm")
    img.save(path)


def build_scenes(digest):
    s, a = digest.get("summary", {}), digest.get("article", {}) or {}
    date = s.get("dataDate") or digest.get("date") or ""
    mmdd = date[5:].replace("-", "") if len(date) >= 10 else ""
    title = f"{mmdd}籌碼放大鏡"
    idx = next((i for i in s.get("indices", []) if "加權" in str(i.get("name", ""))), {})
    inst = {f.get("name"): f.get("amount") for f in s.get("institutional", [])}
    b = s.get("breadth", {}) or {}

    def signed(v, unit=""):
        if not isinstance(v, (int, float)):
            return "—", MUTED
        return f"{'+' if v >= 0 else ''}{v:,.1f}{unit}", (RED if v >= 0 else GREEN)

    def num(v, fmt="{:,.2f}"):
        return fmt.format(v) if isinstance(v, (int, float)) else "—"

    scenes = []
    chg, chg_c = signed(idx.get("change"), " 點")
    scenes.append({
        "tag": title,
        "title": [(title, WHITE), ("今日盤勢重點", YELLOW), ("A+ 整理給你看", PINK)],
        "cards": [("加權指數", num(idx.get("value")), chg, chg_c),
                  ("成交金額", num(s.get("turnover"), "{:,.1f} 億"), "", YELLOW),
                  ("漲跌家數", f"{b.get('up', '—')}／{b.get('down', '—')}",
                   f"漲停 {b.get('limitUp', '—')}", CYAN)],
        "dialogue": a.get("headline") or s.get("headline") or "今日盤勢重點整理",
        "narration": f"{title}，今日重點整理。{a.get('headline') or s.get('headline') or ''}",
    })
    if a.get("intro"):
        scenes.append({
            "tag": "① 開場", "title": [("今天市場", WHITE), ("演了什麼戲", YELLOW)],
            "cards": [("三大法人合計", signed(inst.get("合計"), " 億")[0], "", signed(inst.get("合計"))[1]),
                      ("外資", signed(inst.get("外資"), " 億")[0], "", signed(inst.get("外資"))[1]),
                      ("投信", signed(inst.get("投信"), " 億")[0], "", signed(inst.get("投信"))[1])],
            "dialogue": "先看今天的盤勢劇本",
            "narration": a["intro"][:220],
        })
    for i, sec in enumerate((a.get("sections") or [])[:4]):
        verdict = sec.get("verdict") or ""
        para = (sec.get("paragraphs") or [""])[0]
        scenes.append({
            "tag": f"② 重點 {i + 1}",
            "title": [(re.sub(r"^\d+\.\s*", "", sec.get("title", ""))[:12], WHITE),
                      ((sec.get("subtitle") or "")[:14], YELLOW)],
            "cards": [("小結", verdict[:26] + ("…" if len(verdict) > 26 else ""), "", PINK)],
            "dialogue": (sec.get("subtitle") or "")[:36],
            "narration": (para[:140] + "。" + verdict[:120]).strip("。"),
        })
    wp = a.get("watchPoints") or []
    if wp:
        scenes.append({
            "tag": "③ 觀察重點", "title": [("下一個交易日", WHITE), ("三大觀察重點", YELLOW)],
            "cards": [(f"重點 {i + 1}", w.get("title", "")[:20], "", CYAN)
                      for i, w in enumerate(wp[:3])],
            "dialogue": "阿嘉的想法是，先看這三件事",
            "narration": "阿嘉的想法是，下一個交易日看三件事。" + "；".join(
                f"{w.get('title', '')}，{w.get('body', '')[:80]}" for w in wp[:3]),
        })
    groups = a.get("strategyGroups") or []
    if groups:
        scenes.append({
            "tag": "④ 策略選股", "title": [("今日策略", WHITE), ("選股結果", YELLOW)],
            "cards": [(g.get("name", "")[:14], f"{g.get('total', 0)} 檔",
                       "、".join(x.get("name", "") for x in (g.get("stocks") or [])[:3]), CYAN)
                      for g in groups[:4]],
            "dialogue": "策略名單在網站每日彙整",
            "narration": "今日策略選股，" + "；".join(
                f"{g.get('name', '')} {g.get('total', 0)} 檔，代表股"
                + "、".join(x.get("name", "") for x in (g.get("stocks") or [])[:3])
                for g in groups[:4]) + "。完整名單與籌碼分析在網站每日彙整。",
        })
    scenes.append({
        "tag": title, "title": [("想要看更多", WHITE), ("請觀看致富軌跡", YELLOW),
                                (f"《{title}》", PINK)],
        "cards": [("致富軌跡", title, "每日彙整完整版", PINK)],
        "dialogue": "想要看更多，請觀看致富軌跡",
        "narration": f"想要看更多，請觀看致富軌跡，《{title}》。",
    })
    return scenes, title


def synth_tts(text, out_mp3, voice="zh-TW-HsiaoChenNeural"):
    """edge-tts 合成；不可用時回 False（呼叫端改用靜音，誠實標示）。"""
    try:
        import edge_tts, asyncio
        asyncio.run(asyncio.wait_for(edge_tts.Communicate(tts_text(text), voice, rate="+12%").save(str(out_mp3)), timeout=45))
        return out_mp3.exists() and out_mp3.stat().st_size > 0
    except Exception as e:
        print(f"edge-tts 失敗：{e}", file=sys.stderr)
        return False


def probe_duration(path):
    r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration",
                        "-of", "csv=p=0", str(path)], capture_output=True, text=True)
    try:
        return float(r.stdout.strip())
    except ValueError:
        return 0.0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--digest", default=str(ROOT / "data" / "digest.json"))
    ap.add_argument("--out-dir", default=str(ROOT / "videos"))
    ap.add_argument("--manifest", default=str(ROOT / "data" / "video.json"))
    ap.add_argument("--allow-stale", action="store_true", help="測試用：彙整日期非當日也產片")
    ap.add_argument("--max-scenes", type=int, default=0, help="測試用：只產前 N 場")
    args = ap.parse_args()

    now = taipei_now()
    today = now.strftime("%Y-%m-%d")
    manifest_path = Path(args.manifest)
    digest_path = Path(args.digest)
    stamp = now.strftime("%Y-%m-%d %H:%M (Asia/Taipei)")
    if not digest_path.exists():
        write_manifest({"date": today, "status": "skipped", "file": None,
                        "reason": "找不到 data/digest.json，當日彙整尚未產生",
                        "generatedAt": stamp}, manifest_path)
        print("跳過：無 digest.json")
        return 0
    digest = json.loads(digest_path.read_text(encoding="utf-8"))
    data_date = (digest.get("summary", {}) or {}).get("dataDate") or digest.get("date") or ""
    if data_date != today and not args.allow_stale:
        write_manifest({"date": today, "status": "skipped", "file": None,
                        "reason": f"彙整資料日期 {data_date or '不明'} 非當日（{today}），休市或彙整尚未更新，不產片",
                        "generatedAt": stamp}, manifest_path)
        print(f"跳過：彙整日期 {data_date} != {today}")
        return 0

    scenes, title = build_scenes(digest)
    if args.max_scenes:
        scenes = scenes[:args.max_scenes]
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    out_mp4 = out_dir / f"{today.replace('-', '')}-digest.mp4"
    tts_ok = True
    with tempfile.TemporaryDirectory() as td:
        td = Path(td)
        segments = []
        for i, sc in enumerate(scenes):
            png, mp3, seg = td / f"s{i}.png", td / f"s{i}.mp3", td / f"s{i}.mp4"
            scene_image(png, sc["tag"], sc["title"], sc["cards"], sc["dialogue"])
            if not synth_tts(sc["narration"], mp3):
                tts_ok = False
                dur = max(4.0, len(sc["narration"]) / 6.0)
                subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi",
                                "-i", "anullsrc=r=44100:cl=stereo", "-t", str(dur),
                                "-q:a", "9", str(mp3)], check=True)
            dur = probe_duration(mp3) + 0.35
            subprocess.run(["ffmpeg", "-y", "-v", "error", "-loop", "1", "-i", str(png),
                            "-i", str(mp3), "-t", f"{dur:.2f}", "-r", "15",
                            "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-crf", "23",
                            "-c:a", "aac", "-b:a", "128k", "-af", "apad=pad_dur=0.35",
                            "-shortest", str(seg)], check=True)
            segments.append(seg)
        lst = td / "list.txt"
        lst.write_text("".join(f"file '{s}'\n" for s in segments), encoding="utf-8")
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0",
                        "-i", str(lst), "-c", "copy", str(out_mp4)], check=True)
    duration = round(probe_duration(out_mp4), 1)
    rel = f"videos/{out_mp4.name}"
    write_manifest({"date": today, "status": "ready", "file": rel, "title": title,
                    "generatedAt": stamp, "duration": duration,
                    "narration": "edge-tts zh-TW" if tts_ok else "無（TTS 失敗，靜音備援）"},
                   manifest_path)
    print(f"完成 {rel} 時長 {duration}s 旁白={'edge-tts' if tts_ok else '靜音備援'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
