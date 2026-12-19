#!/usr/bin/env python3
"""每日彙整重點短片：讀 data/digest.json，產生直式 1080x1920 影片。

台北時間 22:00 由 GitHub Actions 執行（.github/workflows/daily-video.yml）。
產出 videos/<YYYYMMDD>-digest.mp4 與 data/video.json manifest。
休市日（彙整日期為最近交易日）產週末回顧版，每天 22:00 都有新影片。
容量清理：每次執行刪除超過 7 天的舊影片（自動版 <YYYYMMDD>-digest.mp4
與管理員自製版 custom-<YYYYMMDD>.mp4），只保留最近 7 天（含當日），
避免 videos/ 在 repo 與 GitHub Pages 無限累積。
旁白：edge-tts zh-TW（workflow 內 pip 安裝）；數字 1 唸「壹」、宏碁唸「宏機」。
畫面：PIL 深紫霓虹、安全邊界（內容在 y=210~1600）、紅漲綠跌、非投資建議聲明。
"""
import argparse, json, os, re, subprocess, sys, tempfile
from datetime import datetime, timedelta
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


KEEP_VIDEO_DAYS = 7
_VIDEO_NAME_RE = re.compile(r"^(?:custom-)?(\d{8})(?:-digest)?\.mp4$")


def cleanup_old_videos(out_dir, today, keep_days=KEEP_VIDEO_DAYS):
    """刪除超過 keep_days 天的舊影片，只保留最近 keep_days 天（含當日）。

    只處理自動版 <YYYYMMDD>-digest.mp4 與自製版 custom-<YYYYMMDD>.mp4，
    其他檔案（README、.gitkeep、手放的非日期檔名）一律不碰。
    回傳 (刪除檔名清單, 釋放 MB)。
    """
    out_dir = Path(out_dir)
    if not out_dir.is_dir():
        return [], 0.0
    today_d = datetime.strptime(today, "%Y-%m-%d").date()
    cutoff = today_d - timedelta(days=keep_days - 1)  # 此日（含）之後保留
    deleted, freed = [], 0
    for f in sorted(out_dir.iterdir()):
        if not f.is_file():
            continue
        m = _VIDEO_NAME_RE.match(f.name)
        if not m:
            continue
        # 檔名須是這兩種格式之一，避免誤刪 20261218.mp4 這類手放檔案
        if not (f.name.startswith("custom-") or f.name.endswith("-digest.mp4")):
            continue
        try:
            file_date = datetime.strptime(m.group(1), "%Y%m%d").date()
        except ValueError:
            continue
        if file_date < cutoff:
            freed += f.stat().st_size
            f.unlink()
            deleted.append(f.name)
    if deleted:
        print(f"清理舊影片（保留最近 {keep_days} 天）：刪除 {len(deleted)} 支"
              f" {', '.join(deleted)}，釋放 {freed / 1024 / 1024:.1f}MB")
    else:
        print(f"清理舊影片（保留最近 {keep_days} 天）：無超過 {keep_days} 天的影片")
    return deleted, freed / 1024 / 1024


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


MINT = (140, 240, 210)

_BG_CACHE = None
def _bg():
    global _BG_CACHE
    if _BG_CACHE is not None:
        return _BG_CACHE.copy()
    from PIL import Image, ImageDraw
    grad = Image.new("RGB", (1, H))
    for y in range(H):
        r = y / H
        grad.putpixel((0, y), tuple(
            int(BG_TOP[i] + (BG_BOT[i] - BG_TOP[i]) * r) for i in range(3)))
    img = grad.resize((W, H))
    d = ImageDraw.Draw(img, "RGBA")
    for cx, cy, cr in [(120, 300, 150), (980, 520, 190), (900, 1500, 160), (90, 1650, 120)]:
        d.ellipse([cx - cr, cy - cr, cx + cr, cy + cr], fill=(255, 255, 255, 14))
    _BG_CACHE = img
    return img.copy()

def _mascot(d, cx, cy, expr, F):
    """薄荷綠吉祥物（左下）：圓臉、耳朵、腮紅、表情隨段落切換。"""
    r = 92
    for ex in (-62, 62):
        d.ellipse([cx + ex - 26, cy - r - 18, cx + ex + 26, cy - r + 34],
                  fill=MINT, outline=(20, 60, 50), width=4)
        d.ellipse([cx + ex - 12, cy - r - 4, cx + ex + 12, cy - r + 20], fill=PINK)
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=MINT, outline=(20, 60, 50), width=5)
    for ex in (-58, 58):
        d.ellipse([cx + ex - 20, cy + 18, cx + ex + 20, cy + 48], fill=(255, 150, 180, 200))
    if expr % 3 == 1:  # 開心眯眼
        for ex in (-38, 38):
            d.arc([cx + ex - 20, cy - 34, cx + ex + 20, cy + 6], 200, 340, fill=(20, 40, 40), width=7)
    elif expr % 3 == 2:  # 驚訝圓眼
        for ex in (-38, 38):
            d.ellipse([cx + ex - 15, cy - 36, cx + ex + 15, cy - 4], fill=(20, 40, 40))
            d.ellipse([cx + ex - 5, cy - 30, cx + ex + 6, cy - 18], fill=WHITE)
    else:
        for ex in (-38, 38):
            d.ellipse([cx + ex - 13, cy - 34, cx + ex + 13, cy - 2], fill=(20, 40, 40))
            d.ellipse([cx + ex - 4, cy - 28, cx + ex + 6, cy - 17], fill=WHITE)
    if expr % 3 == 1:
        d.arc([cx - 26, cy + 6, cx + 26, cy + 52], 15, 165, fill=(20, 40, 40), width=7)
    elif expr % 3 == 2:
        d.ellipse([cx - 14, cy + 22, cx + 14, cy + 54], fill=(120, 50, 60))
    else:
        d.arc([cx - 22, cy + 4, cx + 22, cy + 44], 20, 160, fill=(20, 40, 40), width=6)
    d.ellipse([cx - 30, cy + r - 34, cx + 30, cy + r + 14], fill=YELLOW, outline=(120, 90, 0), width=3)
    d.text((cx, cy + r - 10), "A+", font=F(30), fill=(90, 60, 0), anchor="mm")

def split_sentences(text):
    parts = [x.strip() for x in re.split(r"(?<=[。！？；])", str(text)) if x.strip()]
    out = []
    for x in parts:
        while len(x) > 34:
            cut = max(x.rfind("，", 0, 34), x.rfind("、", 0, 34))
            if cut < 12:
                cut = 32
            out.append(x[:cut + 1]); x = x[cut + 1:]
        if x:
            out.append(x)
    return out or [""]

def scene_frame(tag, pill, title_lines, cards, dialogue, progress=1.0, expr=0, ending=False):
    """深紫霓虹模板（同文章版）：膠囊/粉框三行標題/編號段落面板/霓虹數據卡
    依旁白進度依序揭露/吉祥物＋黃色對話框字幕/安全邊距/聲明。"""
    from PIL import ImageDraw, ImageFont
    img = _bg()
    d = ImageDraw.Draw(img, "RGBA")
    fp = find_font()
    F = lambda s: ImageFont.truetype(fp, s) if fp else ImageFont.load_default()
    # 頂部膠囊：左標題、右品牌
    d.rounded_rectangle([60, SAFE_TOP, 500, SAFE_TOP + 62], 31, outline=CYAN, width=3)
    d.text((280, SAFE_TOP + 31), pill, font=F(33), fill=CYAN, anchor="mm")
    d.rounded_rectangle([640, SAFE_TOP, 1020, SAFE_TOP + 62], 31, outline=YELLOW, width=3)
    d.text((830, SAFE_TOP + 31), "A+ 致富軌跡", font=F(33), fill=YELLOW, anchor="mm")
    y = SAFE_TOP + 88
    if ending:
        d.text((W // 2, 620), "致富軌跡", font=F(120), fill=WHITE, anchor="mm")
        for i, (line, color) in enumerate(title_lines):
            d.text((W // 2, 790 + i * 110), line, font=F(72), fill=color, anchor="mm")
    else:
        th = 86 * len(title_lines) + 34
        d.rounded_rectangle([60, y, 1020, y + th], 26, fill=(20, 8, 44, 235), outline=PINK, width=4)
        for i, (line, color) in enumerate(title_lines):
            fs = 60
            while fs > 30 and d.textlength(line, font=F(fs)) > 880:
                fs -= 4
            d.text((W // 2, y + 62 + i * 86), line, font=F(fs), fill=color, anchor="mm")
        y += th + 40
        panel_bot = SAFE_BOT - 300
        d.rounded_rectangle([60, y, 1020, panel_bot], 26, fill=(18, 8, 42, 220),
                            outline=(150, 90, 220), width=3)
        tw = d.textlength(tag, font=F(32)) + 56
        d.rounded_rectangle([84, y - 26, 84 + tw, y + 28], 27, fill=(40, 16, 80), outline=YELLOW, width=3)
        d.text((84 + tw / 2, y + 1), tag, font=F(32), fill=YELLOW, anchor="mm")
        cards = cards[:3]
        ch = min(240, (panel_bot - y - 90) // max(1, len(cards)) - 24)
        cy = y + 56
        for i, (label, big, sub, color) in enumerate(cards):
            reveal = min(1.0, max(0.0, progress * (len(cards) + 0.6) - i))
            if reveal <= 0:
                cy += ch + 24; continue
            slide = int((1 - reveal) * 46)
            alpha = int(235 * reveal)
            d.rounded_rectangle([110 + slide, cy, 970 + slide, cy + ch], 22,
                                fill=(10, 10, 40, alpha), outline=color + (alpha,), width=4)
            d.text((W // 2 + slide, cy + ch * 0.24), label, font=F(36),
                   fill=WHITE + (alpha,), anchor="mm")
            big_lines = wrap(d, big, F(62), 800)[:2]
            for j, bl in enumerate(big_lines):
                d.text((W // 2 + slide, cy + ch * 0.52 + j * 66), bl, font=F(62),
                       fill=color + (alpha,), anchor="mm")
            if sub:
                d.text((W // 2 + slide, cy + ch - 36), wrap(d, sub, F(32), 800)[0],
                       font=F(32), fill=YELLOW + (alpha,), anchor="mm")
            cy += ch + 24
        for sx in (105, 975):
            d.text((sx, panel_bot - 34), "★", font=F(34), fill=YELLOW, anchor="mm")
    # 吉祥物左下＋黃色對話框（字幕，隨旁白逐句切換）
    dy = SAFE_BOT - 236
    bob = int(6 * abs(progress * 6 % 2 - 1))
    _mascot(d, 150, dy + 96 - bob, expr, F)
    d.rounded_rectangle([272, dy, 1020, dy + 196], 24, fill=(24, 18, 6, 242),
                        outline=YELLOW, width=4)
    d.polygon([(272, dy + 78), (238, dy + 104), (272, dy + 130)], fill=YELLOW)
    for i, line in enumerate(wrap(d, dialogue, F(42), 680)[:3]):
        d.text((306, dy + 46 + i * 56), line, font=F(42), fill=WHITE, anchor="lm")
    d.text((W // 2, SAFE_BOT + 30), "非投資買賣建議，請勿以此為買賣依據",
           font=F(30), fill=MUTED, anchor="mm")
    return img

def build_scenes(digest, edition_date=None, weekend=False):
    s, a = digest.get("summary", {}), digest.get("article", {}) or {}
    date = s.get("dataDate") or digest.get("date") or ""
    mmdd = date[5:].replace("-", "") if len(date) >= 10 else ""
    ed = edition_date or date
    ed_mmdd = ed[5:].replace("-", "") if len(ed) >= 10 else mmdd
    title = f"{ed_mmdd}籌碼放大鏡" + ("週末回顧" if weekend else "")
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
        "tag": "① 開場", "pill": title,
        "title": [(title, WHITE), (a.get("headline") or "今日盤勢重點", YELLOW), (f"週末回顧・{mmdd}盤勢" if weekend else "阿嘉整理給你看", PINK)],
        "cards": [("加權指數", num(idx.get("value")), chg, chg_c),
                  ("成交金額", num(s.get("turnover"), "{:,.1f} 億"), "", YELLOW),
                  ("漲跌家數", f"{b.get('up', '—')}／{b.get('down', '—')}",
                   f"漲停 {b.get('limitUp', '—')}", CYAN)],
        "dialogue": a.get("headline") or s.get("headline") or "今日盤勢重點整理",
        "narration": (f"週末休市，阿嘉帶你回顧最近交易日{mmdd}的盤勢。" if weekend else "") + f"先講結論，{a.get('headline') or s.get('headline') or '今日盤勢重點整理'}。{title}，阿嘉整理給你看。",
    })
    if a.get("intro"):
        scenes.append({
            "tag": "② 盤勢劇本", "pill": title, "title": [(title, WHITE), ("今天市場演了什麼戲", YELLOW), ("先看法人站哪邊", PINK)],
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
            "tag": f"{chr(9314+i)} 重點 {i + 1}", "pill": title,
            "title": [(title, WHITE),
                      (re.sub(r"^\d+\.\s*", "", sec.get("title", ""))[:14], YELLOW),
                      ((sec.get("subtitle") or "")[:16], PINK)],
            "cards": [("本段重點", (sec.get("subtitle") or "")[:30], "", CYAN),
                      ("小結", verdict[:34] + ("…" if len(verdict) > 34 else ""), "", PINK)],
            "dialogue": (sec.get("subtitle") or "")[:36],
            "narration": (re.sub(r"^【[^】]*】", "", para)[:140] + "。" + verdict[:120]).strip("。"),
        })
    wp = a.get("watchPoints") or []
    if wp:
        scenes.append({
            "tag": "⑦ 觀察重點", "pill": title, "title": [(title, WHITE), ("下一個交易日", YELLOW), ("三大觀察重點", PINK)],
            "cards": [(f"重點 {i + 1}", w.get("title", "")[:20], "", CYAN)
                      for i, w in enumerate(wp[:3])],
            "dialogue": "阿嘉的想法是，先看這三件事",
            "narration": "阿嘉的想法是，下一個交易日看三件事。" + "；".join(
                f"{w.get('title', '')}，{w.get('body', '')[:80]}" for w in wp[:3]),
        })
    groups = a.get("strategyGroups") or []
    if groups:
        scenes.append({
            "tag": "⑧ 策略選股", "pill": title, "title": [(title, WHITE), ("今日策略選股", YELLOW), ("名單一次看", PINK)],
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
        "tag": title, "pill": title, "ending": True,
        "title": [("想要看更多", WHITE), ("請觀看致富軌跡", YELLOW), (f"《{title}》", PINK)],
        "cards": [],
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
    # 本機備援（GitHub Actions 無此工具，仍用 edge-tts）
    hatch = "/opt/hatch/bin/tts"
    if os.path.exists(hatch):
        try:
            r = subprocess.run([hatch, "speak", "--language", "zh_TW", "--speed", "112",
                                "--output", str(out_mp3), "--text-stdin"],
                               input=tts_text(text), text=True, timeout=120,
                               capture_output=True)
            return r.returncode == 0 and out_mp3.exists() and out_mp3.stat().st_size > 0
        except Exception as e:
            print(f"本機 TTS 失敗：{e}", file=sys.stderr)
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
    ap.add_argument("--allow-stale", action="store_true", help="彙整日期非當日也產片（週末回顧）")
    ap.add_argument("--date", default="", help="指定產片日期 YYYY-MM-DD（補產用）")
    ap.add_argument("--max-scenes", type=int, default=0, help="測試用：只產前 N 場")
    ap.add_argument("--cleanup-only", action="store_true",
                    help="只清理超過 7 天的舊影片，不產片、不改 manifest")
    args = ap.parse_args()

    now = taipei_now()
    today = args.date or now.strftime("%Y-%m-%d")
    if args.cleanup_only:
        cleanup_old_videos(args.out_dir, today)
        return 0
    manifest_path = Path(args.manifest)
    digest_path = Path(args.digest)
    stamp = now.strftime("%Y-%m-%d %H:%M (Asia/Taipei)")
    if not digest_path.exists():
        write_manifest({"date": today, "status": "skipped", "file": None,
                        "reason": "找不到 data/digest.json，當日彙整尚未產生",
                        "generatedAt": stamp}, manifest_path)
        print("跳過：無 digest.json")
        cleanup_old_videos(args.out_dir, today)
        return 0
    digest = json.loads(digest_path.read_text(encoding="utf-8"))
    data_date = (digest.get("summary", {}) or {}).get("dataDate") or digest.get("date") or ""
    weekend = data_date != today
    if weekend:
        try:
            gap = (datetime.strptime(today, "%Y-%m-%d")
                   - datetime.strptime(data_date, "%Y-%m-%d")).days
        except ValueError:
            gap = 99
        if not (1 <= gap <= 4) and not args.allow_stale:
            write_manifest({"date": today, "status": "skipped", "file": None,
                            "reason": f"彙整資料日期 {data_date or '不明'} 與當日（{today}）差距過大，不產片",
                            "generatedAt": stamp}, manifest_path)
            print(f"跳過：彙整日期 {data_date} 與 {today} 差距 {gap} 天")
            cleanup_old_videos(args.out_dir, today)
            return 0
        print(f"休市日：以最近交易日 {data_date} 彙整產 {today} 週末回顧版")

    scenes, title = build_scenes(digest, edition_date=today, weekend=weekend)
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
            mp3, seg = td / f"s{i}.mp3", td / f"s{i}.mp4"
            if not synth_tts(sc["narration"], mp3):
                tts_ok = False
                dur = max(4.0, len(sc["narration"]) / 6.0)
                subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi",
                                "-i", "anullsrc=r=44100:cl=stereo", "-t", str(dur),
                                "-q:a", "9", str(mp3)], check=True)
            dur = probe_duration(mp3) + 0.35
            # 動畫幀：數據卡依旁白進度揭露、黃框字幕逐句同步、吉祥物表情切換
            sentences = split_sentences(sc["narration"])
            fps = 12
            proc = subprocess.Popen(
                ["ffmpeg", "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24",
                 "-s", f"{W}x{H}", "-r", str(fps), "-i", "-", "-i", str(mp3),
                 "-t", f"{dur:.2f}", "-c:v", "libx264", "-preset", "ultrafast",
                 "-pix_fmt", "yuv420p", "-crf", "21", "-r", "30",
                 "-c:a", "aac", "-b:a", "128k", "-af", "apad=pad_dur=0.35",
                 "-shortest", str(seg)], stdin=subprocess.PIPE)
            total = max(1, int(dur * fps))
            for fi in range(total):
                prog = fi / total
                si = min(len(sentences) - 1, int(prog * len(sentences)))
                frame = scene_frame(sc["tag"], sc.get("pill", sc["tag"]), sc["title"],
                                    sc["cards"], sentences[si], progress=prog,
                                    expr=i + si, ending=bool(sc.get("ending")))
                proc.stdin.write(frame.tobytes())
            proc.stdin.close()
            if proc.wait() != 0:
                raise RuntimeError(f"ffmpeg 場景 {i} 失敗")
            segments.append(seg)
        lst = td / "list.txt"
        lst.write_text("".join(f"file '{s}'\n" for s in segments), encoding="utf-8")
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0",
                        "-i", str(lst), "-c", "copy", str(out_mp4)], check=True)
    duration = round(probe_duration(out_mp4), 1)
    rel = f"videos/{out_mp4.name}"
    write_manifest({"date": today, "status": "ready", "file": rel, "title": title,
                    "edition": "weekend" if weekend else "daily", "dataDate": data_date,
                    "generatedAt": stamp, "duration": duration,
                    "narration": "edge-tts zh-TW" if tts_ok else "無（TTS 失敗，靜音備援）"},
                   manifest_path)
    print(f"完成 {rel} 時長 {duration}s 旁白={'edge-tts' if tts_ok else '靜音備援'}")
    cleanup_old_videos(out_dir, today)
    return 0


if __name__ == "__main__":
    sys.exit(main())
