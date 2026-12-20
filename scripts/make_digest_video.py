#!/usr/bin/env python3
"""每日彙整重點短片：讀 data/digest.json，產生直式 1080x1920 影片。

台北時間 22:00 由 GitHub Actions 執行（.github/workflows/daily-video.yml）。
產出 videos/<YYYYMMDD>-digest.mp4 與 data/video.json manifest。
休市日產週末回顧版：本週 vs 上週變化＋週五最新三大策略名單回顧＋
週五收盤後國際重點與重大新聞（講重點＋「A+ 的想法」判讀，不照念），
不重述週五盤勢細節。每天 22:00 都有新影片。
容量清理：每次執行刪除超過 7 天的舊影片（自動版 <YYYYMMDD>-digest.mp4
與管理員自製版 custom-<YYYYMMDD>.mp4），只保留最近 7 天（含當日），
避免 videos/ 在 repo 與 GitHub Pages 無限累積。
旁白：edge-tts zh-TW（workflow 內 pip 安裝）；數字 1 唸「壹」、宏碁唸「宏機」。
畫面：PIL 深紫霓虹、安全邊界（內容在 y=210~1600）、紅漲綠跌、非投資建議聲明。
"""
import argparse, collections, json, os, re, statistics, subprocess, sys, tempfile
import urllib.request
import xml.etree.ElementTree as ET
from datetime import date, datetime, time, timedelta
from email.utils import parsedate_to_datetime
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
            d.text((W // 2 + slide, cy + 34), label, font=F(36),
                   fill=WHITE + (alpha,), anchor="mm")
            bfs = 62 if len(str(big)) <= 15 else 46 if len(str(big)) <= 30 else 38
            big_lines = wrap(d, big, F(bfs), 800)[:2]
            for j, bl in enumerate(big_lines):
                d.text((W // 2 + slide, cy + ch * 0.46 + j * (bfs + 8)), bl, font=F(bfs),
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


def _signal_filtered_groups(digest):
    """Chia 2026-12-20：彙整策略股只留下同時符合三條件者——
    在20日均價以上、RSI>65、量能比前一日高。影片名單與網站每日彙整一致。
    新版 digest.json 已過濾（有 rawTotal）直接用；舊版快照缺 rsi1，
    改用 data/stocks.json + data/kline.json 現算（kline 落後一天時，
    最後一筆量就是前一交易日量）。算不出來就不留，不猜。"""
    groups = ((digest.get("article") or {}).get("strategyGroups") or [])
    if not groups or all("rawTotal" in g for g in groups):
        return groups
    def _j(name, default):
        try:
            return json.loads((ROOT / "data" / name).read_text(encoding="utf-8"))
        except Exception:
            return default
    stocks = {x.get("code"): x for x in (_j("stocks.json", {}).get("stocks") or [])}
    kline = _j("kline.json", {}) or {}
    k_dates = kline.get("dates") or []
    k_last = k_dates[-1] if k_dates else ""
    data_date = (digest.get("summary") or {}).get("dataDate") or digest.get("date") or ""
    prev_vol = {}
    for code, arr in (kline.get("series") or {}).items():
        vols = [k[4] for k in (arr or []) if k and isinstance(k[4], (int, float))]
        if not vols:
            continue
        if data_date and k_last == data_date:
            if len(vols) >= 2:
                prev_vol[code] = vols[-2]
        elif k_last and (not data_date or k_last < data_date):
            prev_vol[code] = vols[-1]
    def _rsi5(code, st):
        if isinstance(st.get("rsi5"), (int, float)):
            return st["rsi5"]
        arr = (kline.get("series") or {}).get(code) or []
        closes = [k[3] for k in arr if k and isinstance(k[3], (int, float))]
        if len(closes) < 6:
            return None
        gains = [max(b - a, 0) for a, b in zip(closes, closes[1:])]
        losses = [max(a - b, 0) for a, b in zip(closes, closes[1:])]
        ag, al = sum(gains[:5]) / 5, sum(losses[:5]) / 5
        for g_, l_ in zip(gains[5:], losses[5:]):
            ag, al = (ag * 4 + g_) / 5, (al * 4 + l_) / 5
        return 100.0 if al == 0 and ag > 0 else 50.0 if al == 0 else round(100 - 100 / (1 + ag / al), 1)
    def ok(snap):
        st = stocks.get(snap.get("code")) or snap
        pv = prev_vol.get(st.get("code"))
        r5 = _rsi5(st.get("code"), st)
        return (isinstance(st.get("close"), (int, float))
                and isinstance(st.get("ma20"), (int, float))
                and st["close"] > st["ma20"]
                and isinstance(r5, (int, float)) and r5 > 65
                and ((isinstance(st.get("changePct"), (int, float))
                      and st["changePct"] >= 9.5)
                     or (isinstance(st.get("volume"), (int, float))
                         and isinstance(pv, (int, float))
                         and st["volume"] > pv)))
    out = []
    for g in groups:
        kept = [x for x in (g.get("stocks") or []) if ok(x)] if g.get("name") in (
            "熱門籌碼", "轉折策略", "營收成長+法人佈局") else (g.get("stocks") or [])
        out.append({**g, "stocks": kept})
    return out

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
    groups = _signal_filtered_groups(digest)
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



# ---------------- 週末回顧：本週 vs 上週＋週五收盤後國際新聞 ----------------
# Chia 定義：週末回顧不是再講一次星期五的事情。內容以整週變化與
# 週五收盤後新消息為主，不重述週五盤勢細節。

def _load(name, default):
    try:
        return json.loads((ROOT / "data" / name).read_text(encoding="utf-8"))
    except Exception:
        return default


def _num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def _week_windows(series, data_date):
    """依 ISO 週切本週/上週交易日，回傳 [(本週日期, 基準日), (上週日期, 基準日)]。"""
    dates = [r["date"] for r in series if r.get("date") and r["date"] <= data_date]
    if not dates:
        return []
    last = date.fromisoformat(dates[-1])
    monday = last - timedelta(days=last.weekday())
    out = []
    for offset in (0, 7):
        start = monday - timedelta(days=offset)
        wk = [d for d in dates if start <= date.fromisoformat(d) < start + timedelta(days=7)]
        base = [d for d in dates if date.fromisoformat(d) < start]
        out.append((wk, base[-1] if base else None))
    return out


def _rsi1(closes):
    if len(closes) < 2:
        return None
    return 100.0 if closes[-1] > closes[-2] else 0.0 if closes[-1] < closes[-2] else 50.0


def _strategy_at(stocks, history, when):
    """回算上週五熱門籌碼/營收成長名單（條件同預設策略；基本面用最新季報，
    兩週相同、差異只來自當日 RSI 與周轉率）。轉折策略需分點集中度歷史，
    未保存不回算，改以週快照逐週比較（見 build_weekend_scenes）。"""
    hot, growth = [], []
    for code, s in stocks.items():
        if code.startswith("00"):
            continue
        rows = [h for h in history.get(code, [])
                if h.get("date", "") <= when and _num(h.get("close"))]
        if len(rows) < 2 or rows[-1]["date"] != when:
            continue
        closes = [h["close"] for h in rows]
        rsi1 = _rsi1(closes)
        vol = rows[-1].get("volume") or 0
        shares = s.get("sharesOutstanding")
        tor = vol / shares * 100 if shares else 0
        if tor > 10 and (rsi1 or 0) > 70:
            hot.append(s.get("name") or code)
        if (_num(s.get("rev3mAvg")) and _num(s.get("rev12mAvg"))
                and s["rev3mAvg"] > s["rev12mAvg"]
                and (s.get("epsYoY") or 0) > 100 and s.get("threeRatesUp") is True
                and (s.get("grossProfitYoY") or 0) > 0
                and (s.get("grossProfitQoQ") or 0) > 0 and (rsi1 or 0) > 60):
            growth.append(s.get("name") or code)
    return {"熱門籌碼": hot, "營收成長+法人佈局": growth}


def weekly_stats(digest):
    market = _load("market.json", {})
    series = market.get("taiexSeries") or []
    data_date = (digest.get("summary", {}) or {}).get("dataDate") or digest.get("date") or ""
    windows = _week_windows(series, data_date)
    if len(windows) < 2 or not windows[0][0] or not windows[1][0]:
        return None
    close = {r["date"]: r.get("close") for r in series}
    stocks = {s["code"]: s for s in (_load("stocks.json", {}).get("stocks") or [])}
    history = _load("history.json", {})
    inst = (_load("inst_history.json", {}).get("series") or {})

    def hist_on(code, when):
        for h in reversed(history.get(code, [])):
            if h.get("date") == when:
                return h
            if h.get("date", "") < when:
                break
        return None

    weeks = []
    for wk_dates, base in windows:
        end = wk_dates[-1]
        idx_ret = (close[end] / close[base] - 1) * 100 if base and close.get(base) else None
        idx_pts = close[end] - close[base] if base and close.get(base) else None
        turnover = 0.0
        for d in wk_dates:
            for code, s in stocks.items():
                if s.get("isEtf"):
                    continue
                h = hist_on(code, d)
                if h and _num(h.get("volume")) and _num(h.get("close")):
                    turnover += h["volume"] * h["close"] / 1e5  # 張*元 -> 億
        inst_lots = [sum((inst.get(c, {}).get(d) or [0, 0, 0])[i]
                         for c in inst if not c.startswith("00") for d in wk_dates)
                     for i in range(3)]
        ind = collections.defaultdict(list)
        if base:
            for code, s in stocks.items():
                if s.get("isEtf"):
                    continue
                a, b = hist_on(code, base), hist_on(code, end)
                if a and b and a.get("close"):
                    ind[s.get("industry") or "其他"].append(
                        (b["close"] / a["close"] - 1) * 100)
        ind_rows = sorted(
            ((statistics.median(v), k) for k, v in ind.items() if len(v) >= 5),
            reverse=True)
        weeks.append({
            "dates": wk_dates, "base": base, "end": end,
            "indexClose": close.get(end), "indexRet": idx_ret, "indexPts": idx_pts,
            "turnover": turnover, "turnoverAvg": turnover / len(wk_dates),
            "instLots": inst_lots,
            "indStrong": ind_rows[:3], "indWeak": ind_rows[-3:][::-1],
            "indAll": {k: v for v, k in ind_rows},
        })
    prev_friday = windows[1][0][-1]
    return {"dataDate": data_date, "this": weeks[0], "prev": weeks[1],
            "prevFriday": prev_friday,
            "prevStrategy": _strategy_at(stocks, history, prev_friday)}


GLOBAL_SYMBOLS = [
    ("道瓊", "%5EDJI", "{:,.0f}"), ("那斯達克", "%5EIXIC", "{:,.0f}"),
    ("費半", "%5ESOX", "{:,.0f}"), ("美10年債殖利率", "%5ETNX", "{:.3f}%"),
    ("美元指數", "DX-Y.NYB", "{:.2f}"), ("WTI原油", "CL%3DF", "{:.2f}"),
    ("黃金", "GC%3DF", "{:,.0f}"), ("美元兌台幣", "TWD%3DX", "{:.3f}"),
]


def fetch_global(edition_date):
    """週五收盤後國際市場：美股週五收盤（台北週六凌晨）與利率/匯率/原物料。
    只取 edition_date 當日 22:00 前已收盤的最後一根日線，不用未來資料。"""
    cutoff = datetime.combine(date.fromisoformat(edition_date), time(22, 0), TAIPEI)
    out = []
    for name, sym, fmt in GLOBAL_SYMBOLS:
        try:
            req = urllib.request.Request(
                f"https://query1.finance.yahoo.com/v8/finance/chart/{sym}"
                "?interval=1d&range=10d",
                headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=15) as r:
                result = json.load(r)["chart"]["result"][0]
            stamps = result.get("timestamp") or []
            closes = (result.get("indicators", {}).get("quote") or [{}])[0].get("close") or []
            pairs = [(datetime.fromtimestamp(t, TAIPEI), c)
                     for t, c in zip(stamps, closes) if _num(c)]
            # 日線時間戳為該交易日開盤附近（台北週五晚間），收盤在隔日凌晨；
            # 以時間戳日期 <= edition_date 且時間戳 < cutoff 判定已收盤。
            pairs = [(t, c) for t, c in pairs if t < cutoff]
            if len(pairs) >= 2:
                (t, last), (_, prev) = pairs[-1], pairs[-2]
                out.append({"name": name, "value": fmt.format(last),
                            "changePct": (last / prev - 1) * 100,
                            "date": t.strftime("%m/%d")})
        except Exception as e:
            print(f"[warn] 國際市場 {name} 抓取失敗：{e}", file=sys.stderr)
    return out


NEWS_SOURCES = [
    ("中央社產經", "https://feeds.feedburner.com/rsscna/finance"),
    ("中央社科技", "https://feeds.feedburner.com/rsscna/technology"),
    ("Yahoo股市", "https://tw.stock.yahoo.com/rss?category=news"),
    ("自由時報財經", "https://news.ltn.com.tw/rss/business.xml"),
]
NEWS_KEYS = ["出口管制", "黑名單", "美股", "道瓊", "那斯達克", "費半", "聯準會",
             "Fed", "升息", "降息", "利率", "美元", "匯率", "油價", "黃金",
             "關稅", "輝達", "NVIDIA", "歐股", "日股", "港股", "陸股", "IMF",
             "通膨", "CPI", "非農", "央行", "晶片", "半導體", "AI", "智邦",
             "台積電", "比特幣", "加密貨幣", "貿易", "制裁"]
NEWS_EXCLUDE = ["今彩", "大樂透", "威力彩", "房市", "房價", "速食", "醬"]


def fetch_weekend_news(friday, edition_date):
    """週五台股收盤（13:30）後到產片當日 22:00 的國際重大新聞標題。
    只引用 RSS 標題原文並標明來源與時間，不編造。"""
    start = datetime.combine(date.fromisoformat(friday), time(13, 30), TAIPEI)
    end = datetime.combine(date.fromisoformat(edition_date), time(22, 0), TAIPEI)
    items = []
    for source, url in NEWS_SOURCES:
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=15) as r:
                root = ET.fromstring(r.read())
        except Exception as e:
            print(f"[warn] 新聞來源 {source} 失敗：{e}", file=sys.stderr)
            continue
        for it in root.iter("item"):
            title = re.sub(r"\s+", " ", (it.findtext("title") or "")).strip()
            if not title or any(x in title for x in NEWS_EXCLUDE):
                continue
            try:
                pub = parsedate_to_datetime(it.findtext("pubDate")).astimezone(TAIPEI)
            except Exception:
                continue
            if not (start < pub <= end):
                continue
            hits = [k for k in NEWS_KEYS if k.lower() in title.lower()]
            if not hits:
                continue
            score = len(hits) + (3 if any(k in title for k in
                     ("出口管制", "黑名單", "聯準會", "升息", "降息", "關稅")) else 0) \
                + (2 if any(k in title for k in ("美股", "費半", "輝達", "智邦")) else 0)
            items.append({"title": title, "source": source,
                          "publishedAt": pub.strftime("%m/%d %H:%M"), "score": score})
    items.sort(key=lambda x: (-x["score"], x["publishedAt"]), reverse=False)
    picked, seen, topics = [], [], collections.Counter()
    for it in sorted(items, key=lambda x: -x["score"]):
        # 同一事件多家標題只留一則；同主題（如出口管制）最多兩則
        words = set(re.findall(r"[\u4e00-\u9fff]{2,}", it["title"]))
        if any(len(words & w) >= 3 for w in seen):
            continue
        topic = ("出口管制" if any(k in it["title"] for k in
                 ("出口管制", "黑名單", "智邦", "管制名單")) else
                 next((k for k in ("輝達", "聯準會") if k in it["title"]), None))
        if topic and topics[topic] >= 2:
            continue
        if topic:
            topics[topic] += 1
        seen.append(words)
        picked.append(it)
        if len(picked) >= 5:
            break
    picked.sort(key=lambda x: x["publishedAt"])
    return picked


def _global_read(glob):
    """國際市場重點＋A+ 判讀：不逐項照念數字，講方向與對台股的意涵。"""
    by = {g["name"]: g.get("changePct") for g in glob}
    def v(n):
        x = by.get(n)
        return x if _num(x) else None
    dow, nas, sox = v("道瓊"), v("那斯達克"), v("費半")
    us = [x for x in (dow, nas, sox) if x is not None]
    us_up = sum(1 for x in us if x > 0)
    if us and us_up == len(us):
        point = "美股三大指數全面收紅，風險偏好明顯回升"
    elif us and us_up == 0:
        point = "美股三大指數全面收黑，避險情緒升溫"
    else:
        point = "美股漲跌互見，資金在類股之間輪動"
    if sox is not None and nas is not None:
        gap = sox - nas
        if gap <= -0.8:
            point += "；但費半明顯落後那斯達克，半導體是相對弱勢的一邊"
        elif gap >= 0.8:
            point += "；費半領漲那斯達克，半導體是這波反彈的主引擎"
        else:
            point += "；費半與那斯達克步調接近，科技股買盤不算獨強"
    y10, dxy, twd = v("美10年債殖利率"), v("美元指數"), v("美元兌台幣")
    rate_bits = []
    if y10 is not None:
        rate_bits.append("美債殖利率" + ("走高，資金成本壓力還在" if y10 > 0.3
                                        else "回落，評價壓力減輕" if y10 < -0.3 else "大致持平"))
    if dxy is not None:
        rate_bits.append("美元指數" + ("走強" if dxy > 0.2 else "走弱" if dxy < -0.2 else "持穩"))
    if twd is not None:
        rate_bits.append("台幣" + ("貶值，外資匯出壓力要留意" if twd > 0.15
                                    else "升值，外資回流訊號" if twd < -0.15 else "大致持穩"))
    oil, gold = v("WTI原油"), v("黃金")
    comm = []
    if oil is not None and abs(oil) >= 1:
        comm.append("油價" + ("大漲，通膨疑慮升溫" if oil > 0 else "大跌，需求疑慮浮現"))
    if gold is not None and abs(gold) >= 1:
        comm.append("黃金" + ("大漲，避險買盤進場" if gold > 0 else "回落，避險需求降溫"))
    # A+ 判讀：依方向組合給結論，不預測點位
    if us and us_up == len(us) and sox is not None and nas is not None and sox - nas <= -0.8:
        opinion = ("美股氣氛是好的，但費半沒跟上，代表這波買盤先買大型科技、還沒輪到半導體。"
                   "下週台股開盤，權值半導體可能先震盪，資金反而有機會往其他族群擴散，"
                   "不要只盯著半導體一邊。")
    elif us and us_up == len(us):
        opinion = ("外部環境對台股是順風，週五的反彈有機會延續；但漲多之後追價要看量，"
                   "量能跟不上，開高就容易被獲利了結壓回來。")
    elif us and us_up == 0:
        opinion = ("外部環境轉弱，下週開盤先防守，觀察外資賣壓是否擴大；"
                   "這種時候逆勢強勢股的籌碼穩定度，比跌深反彈更值得看。")
    else:
        opinion = ("國際面沒有一致方向，下週台股大概率是個股表現大於大盤，"
                   "選股重於猜指數，籌碼集中的名單優先追蹤。")
    if twd is not None and twd > 0.15 and us_up:
        opinion += "另外台幣貶值與美股上漲背離，外資動向要多看一天確認。"
    return point, "；".join(rate_bits + comm), opinion


NEWS_THEMES = [
    ("出口管制", ("出口管制", "黑名單", "管制名單", "制裁", "智邦"),
     "出口管制名單牽動台廠",
     "這類消息先衝擊的是情緒與供應鏈想像，實際影響要看公司澄清與曝險程度；"
     "下週先看相關個股開盤量價，恐慌性賣壓若沒有法人跟進，通常是短線震盪而不是趨勢改變。"),
    ("輝達與AI", ("輝達", "NVIDIA", "AI", "晶片"),
     "AI 與輝達動向仍是市場焦點",
     "AI 題材的消息面還在主導資金方向，台廠供應鏈的訂單能見度是關鍵；"
     "消息利多但股價不漲的，要小心利多出盡，反而是法人默默布局的才值得追蹤。"),
    ("聯準會與利率", ("聯準會", "Fed", "升息", "降息", "利率", "通膨", "CPI", "非農"),
     "利率路徑仍是資金面主軸",
     "利率預期一變，成長股評價就跟著重估；下週看美債殖利率與美元是否延續，"
     "兩者同向走強時，高本益比個股的壓力會先出現。"),
    ("美股走勢", ("美股", "道瓊", "那斯達克", "費半"),
     "美股走勢牽動下週開盤氣氛",
     "美股方向決定台股開盤的情緒溫度，但台股自己的籌碼結構決定能走多遠；"
     "開盤跳空之後，量能與外資買賣才是真正的答案。"),
    ("關稅貿易", ("關稅", "貿易", "川普"),
     "關稅與貿易政策出現新變數",
     "政策消息的影響通常先反映在供應鏈移轉受惠股，實際訂單要等財報驗證；"
     "短線跟著消息跑可以，但部位要留給基本面跟得上的公司。"),
]


def _news_read(news):
    """重大新聞重點＋A+ 判讀：歸納主題講重點，不逐則照念標題。"""
    hits = []
    for theme, keys, point, opinion in NEWS_THEMES:
        matched = [n for n in news if any(k in n["title"] for k in keys)]
        if matched:
            hits.append((theme, point, opinion, matched))
    if not hits:
        return ("週五收盤後沒有單一主導市場的大消息", "",
                "消息面平靜時，行情回到籌碼與基本面，下週照原本的策略名單追蹤就好。")
    points = "；".join(h[1] for h in hits[:3])
    opinion = hits[0][2]
    if len(hits) > 1:
        opinion += "整體來看，消息面多空交雜，下週開盤先看市場選哪一邊反應，不要預設立場。"
    return points, hits, opinion


def build_weekend_scenes(digest, edition_date):
    """週末回顧場景：整週變化＋週五收盤後國際新聞，不重述週五盤勢。"""
    ws = weekly_stats(digest)
    if not ws:
        return None, None, None
    this, prev = ws["this"], ws["prev"]
    ed = date.fromisoformat(edition_date)
    ed_mmdd = edition_date[5:].replace("-", "")
    kind = "週末回顧" if ed.weekday() >= 5 else "休市回顧"
    title = f"{ed_mmdd}籌碼放大鏡{kind}"

    def pct(v):
        return f"{v:+.2f}%" if _num(v) else "—"

    def color(v):
        return RED if _num(v) and v >= 0 else GREEN

    def lots(v):
        return f"{v:+,} 張"

    turn_chg = (this["turnoverAvg"] / prev["turnoverAvg"] - 1) * 100 \
        if prev["turnoverAvg"] else None
    scenes = []
    scenes.append({
        "tag": "① 本週 vs 上週", "pill": title,
        "title": [(title, WHITE),
                  (f"上週 {pct(prev['indexRet'])} → 本週 {pct(this['indexRet'])}", YELLOW),
                  ("整週變化一次看", PINK)],
        "cards": [("本週加權指數", pct(this["indexRet"]),
                   f"{this['indexPts']:+,.0f} 點，收 {this['indexClose']:,.0f}", color(this["indexRet"])),
                  ("上週加權指數", pct(prev["indexRet"]),
                   f"{prev['indexPts']:+,.0f} 點", color(prev["indexRet"])),
                  ("日均成交值", f"{this['turnoverAvg']:,.0f} 億",
                   f"上週 {prev['turnoverAvg']:,.0f} 億（{pct(turn_chg)}）", YELLOW)],
        "dialogue": "週末回顧，看整週不看單日",
        "narration": (f"{title}。週末回顧不重講星期五的盤勢，阿嘉帶你看整週變化，"
                      f"還有週五收盤之後國際市場的新消息。先講結論，上週加權指數"
                      f"{pct(prev['indexRet'])}，本週{('反彈' if (this['indexRet'] or 0) > 0 else '續跌')}"
                      f"{pct(this['indexRet'])}，一來一回，市場情緒完全翻面。"),
    })
    scenes.append({
        "tag": "② 量能變化", "pill": title,
        "title": [(title, WHITE), ("量能跟上週比", YELLOW), ("錢有沒有回來", PINK)],
        "cards": [("本週日均成交值", f"{this['turnoverAvg']:,.0f} 億", "", YELLOW),
                  ("上週日均成交值", f"{prev['turnoverAvg']:,.0f} 億", "", CYAN),
                  ("量能變化", pct(turn_chg), "個股成交值加總估算", color(turn_chg))],
        "dialogue": "量能比上週明顯放大" if (turn_chg or 0) > 5 else "量能變化看這裡",
        "narration": (f"量能方面，本週日均成交值約{this['turnoverAvg']:,.0f}億元，"
                      f"上週約{prev['turnoverAvg']:,.0f}億元，變化{pct(turn_chg)}。"
                      + ("指數反彈又有量，代表資金真的有回來，不是無量反彈。"
                         if (turn_chg or 0) > 5 and (this["indexRet"] or 0) > 0
                         else "量價關係是下週開盤先看的第一件事。")),
    })
    names = ["外資", "投信", "自營商"]
    flip = []
    for i, n in enumerate(names):
        a, b = prev["instLots"][i], this["instLots"][i]
        if a and b and (a > 0) != (b > 0):
            flip.append(f"{n}由{'買' if a > 0 else '賣'}轉{'買' if b > 0 else '賣'}")
    scenes.append({
        "tag": "③ 法人整週買賣", "pill": title,
        "title": [(title, WHITE), ("法人這週站哪邊", YELLOW),
                  ("、".join(flip)[:16] or "與上週對照", PINK)],
        "cards": [(f"{n}本週", lots(this["instLots"][i]),
                   f"上週 {lots(prev['instLots'][i])}", color(this["instLots"][i]))
                  for i, n in enumerate(names)],
        "dialogue": "、".join(flip) or "法人整週買賣超",
        "narration": ("法人整週買賣超，" + "；".join(
            f"{n}本週{lots(this['instLots'][i])}，上週{lots(prev['instLots'][i])}"
            for i, n in enumerate(names)) + "。"
            + ("，".join(flip) + "，這是本週籌碼面最大的改變。"
               if flip else "方向與上週大致相同。")),
    })
    def ind_text(rows):
        return "、".join(f"{k}{pct(v)}" for v, k in rows)
    semi_this = this["indAll"].get("半導體業")
    semi_prev = prev["indAll"].get("半導體業")
    scenes.append({
        "tag": "④ 產業強弱輪動", "pill": title,
        "title": [(title, WHITE), ("本週強勢產業", YELLOW),
                  (this["indStrong"][0][1] if this["indStrong"] else "", PINK)],
        "cards": [("本週最強", ind_text(this["indStrong"][:2]), "", RED),
                  ("本週最弱", ind_text(this["indWeak"][:2]), "", GREEN),
                  ("上週最弱", ind_text(prev["indWeak"][:2]), "", CYAN)],
        "dialogue": "產業強弱跟上週完全不同",
        "narration": (f"產業輪動更明顯。本週最強的是{ind_text(this['indStrong'])}，"
                      f"最弱的是{ind_text(this['indWeak'])}。上週最弱的是"
                      f"{ind_text(prev['indWeak'])}"
                      + (f"，其中半導體上週{pct(semi_prev)}、本週{pct(semi_this)}，"
                         "跌最兇的先反彈，是本週的主軸。" if _num(semi_this) else "。")
                      + "產業週漲跌以個股中位數計算。"),
    })
    groups = {g.get("name"): g for g in _signal_filtered_groups(digest)}
    snap_path = ROOT / "data" / "weekend_snapshot.json"
    snap = _load("weekend_snapshot.json", {})
    prev_snap = snap.get("strategy") if snap.get("weekEnd") not in (None, this["end"]) else None
    fri_mmdd = this["end"][5:].replace("-", "")
    strat_cards, strat_lines = [], []
    name_sets = {}
    for name in ("熱門籌碼", "轉折策略", "營收成長+法人佈局"):
        g = groups.get(name) or {}
        cur_total = g.get("total")
        stocks = g.get("stocks") or []
        cur_names = [x.get("name") for x in stocks]
        name_sets[name] = set(cur_names)
        top3 = "、".join(cur_names[:3])
        limit_up = sum(1 for x in stocks if (x.get("changePct") or 0) >= 9.5)
        inst_sum = sum(x.get("instNet") or 0 for x in stocks)
        conc = [x["brokerConcentration"] for x in stocks
                if _num(x.get("brokerConcentration"))]
        conc_avg = sum(conc) / len(conc) if conc else None
        # 與上週的變化（快照優先，其次上週五回算）
        change = ""
        if prev_snap and name in prev_snap:
            old_total = prev_snap[name].get("total")
            new_names = [n for n in cur_names if n not in prev_snap[name].get("names", [])]
            change = f"上週{old_total}檔、本週{cur_total}檔" + \
                (f"，新進{'、'.join(new_names[:3])}" if new_names else "，名單變化不大")
        elif name in ws["prevStrategy"]:
            old = ws["prevStrategy"][name]
            new_names = [n for n in cur_names if n not in old]
            change = f"上週五回算{len(old)}檔、本週{cur_total}檔" + \
                (f"，新進{'、'.join(new_names[:3])}" if new_names else "")
        trait = {"熱門籌碼": f"前十檔有{limit_up}檔漲停、主力集中度平均{conc_avg:.0f}%"
                              if conc_avg is not None else f"前十檔有{limit_up}檔漲停",
                 "轉折策略": f"平均主力集中度{conc_avg:.0f}%，剛突破月線的轉折股"
                              if conc_avg is not None else "剛突破月線的轉折股",
                 "營收成長+法人佈局": f"前十檔法人合計買超{inst_sum:,}張"}[name]
        strat_cards.append((f"{name} {cur_total} 檔", top3,
                            change.split("，")[0] if change else trait, CYAN))
        strat_lines.append(f"{name}共{cur_total}檔，代表股{top3}，{trait}"
                           + (f"；{change}" if change else ""))
    overlap = sorted(set.intersection(*name_sets.values())) if len(name_sets) == 3 else []
    if not overlap and len(name_sets) == 3:
        from collections import Counter as _Counter
        cnt = _Counter(n for s in name_sets.values() for n in s)
        overlap = [n for n, c in cnt.items() if c >= 2]
    scenes.append({
        "tag": f"⑤ {fri_mmdd}籌碼放大鏡名單回顧", "pill": title,
        "title": [(title, WHITE), (f"{fri_mmdd}三大策略名單", YELLOW),
                  ("週五最新選股回顧", PINK)],
        "cards": strat_cards[:3],
        "dialogue": f"回顧{fri_mmdd}籌碼放大鏡名單",
        "narration": (f"再回顧週五最新選股，也就是{fri_mmdd}籌碼放大鏡的三大策略名單。"
                      + "。".join(strat_lines) + "。"
                      + (f"其中{'、'.join(overlap[:3])}同時出現在多個策略名單，"
                         "籌碼與基本面共振，是下週優先追蹤的對象。"
                         if overlap else "完整名單在網站選股器，下週開盤看誰先表態。")),
    })
    # 建立本週快照，供下週逐週比較（workflow 會 commit 回 repo）
    try:
        snap_path.write_text(json.dumps({
            "weekEnd": this["end"],
            "strategy": {n: {"total": (groups.get(n) or {}).get("total"),
                             "names": [x.get("name") for x in
                                       (groups.get(n) or {}).get("stocks") or []]}
                         for n in groups},
        }, ensure_ascii=False, indent=1), encoding="utf-8")
    except Exception as e:
        print(f"[warn] 週快照寫入失敗：{e}", file=sys.stderr)
    glob = fetch_global(edition_date)
    if glob:
        by = {g["name"]: g for g in glob}
        def gtext(n):
            g = by.get(n)
            return f"{pct(g['changePct'])}" if g else "—"
        point, rate_point, opinion = _global_read(glob)
        scenes.append({
            "tag": "⑥ 週五收盤後國際市場", "pill": title,
            "title": [(title, WHITE), ("國際市場重點", YELLOW), ("A+ 的想法", PINK)],
            "cards": [("美股週五", f"道瓊{gtext('道瓊')} 那指{gtext('那斯達克')}",
                       f"費半 {gtext('費半')}", CYAN),
                      ("利率匯率", f"美10年債 {gtext('美10年債殖利率')}",
                       f"美元指數 {gtext('美元指數')}・台幣 {gtext('美元兌台幣')}", YELLOW),
                      ("A+ 的想法", opinion.split("，")[0][:16], "判讀在旁白", PINK)],
            "dialogue": "國際重點講完，講 A+ 的想法",
            "narration": (f"國際市場先講重點，不逐項念數字。{point}。"
                          + (f"{rate_point}。" if rate_point else "")
                          + f"A+ 的想法是，{opinion}"),
        })
    news = fetch_weekend_news(this["end"], edition_date)
    if news:
        points, hits, opinion = _news_read(news)
        scenes.append({
            "tag": "⑦ 週五收盤後重大新聞", "pill": title,
            "title": [(title, WHITE), ("重大新聞重點", YELLOW), ("A+ 的想法", PINK)],
            "cards": [(f"{n['publishedAt']}・{n['source']}", n["title"][:30], "", CYAN)
                      for n in sorted(news, key=lambda x: -x["score"])[:2]]
                     + [("A+ 的想法", opinion.split("，")[0][:16], "判讀在旁白", PINK)],
            "dialogue": "新聞講重點，再講 A+ 的想法",
            "narration": (f"週五收盤後的重大新聞，重點是：{points}。"
                          f"消息來源與時間都在畫面上。A+ 的想法是，{opinion}"),
        })
    scenes.append({
        "tag": "⑧ 下週觀察", "pill": title,
        "title": [(title, WHITE), ("下週先看三件事", YELLOW), ("阿嘉的想法", PINK)],
        "cards": [("法人方向", "、".join(flip) or "外資整週買賣超延續性", "", CYAN),
                  ("國際消息反應", (_news_read(news)[0][:24] if news else "美股與費半走勢"), "", YELLOW),
                  ("量能", f"日均 {this['turnoverAvg']:,.0f} 億能否維持", "", PINK)],
        "dialogue": "阿嘉的想法是，下週看三件事",
        "narration": ("阿嘉的想法是，下週先看三件事。第一，"
                      + ("、".join(flip) + "之後，法人買盤能不能延續" if flip
                         else "法人整週方向能不能延續")
                      + "。第二，週五收盤後的國際消息，台股開盤怎麼反應"
                      + ("，特別是消息面主題的開盤反應" if news else "")
                      + f"。第三，本週日均成交值{this['turnoverAvg']:,.0f}億元的量能，"
                        "下週還在不在。量在，行情才走得遠。"),
    })
    scenes.append({
        "tag": title, "pill": title, "ending": True,
        "title": [("想要看更多", WHITE), ("請觀看致富軌跡", YELLOW), (f"《{title}》", PINK)],
        "cards": [],
        "dialogue": "想要看更多，請觀看致富軌跡",
        "narration": f"想要看更多，請觀看致富軌跡，《{title}》。",
    })
    info = {"weekly": {"thisWeek": this["dates"], "prevWeek": prev["dates"],
                       "indexRetThis": this["indexRet"], "indexRetPrev": prev["indexRet"],
                       "turnoverAvgThis": round(this["turnoverAvg"]),
                       "turnoverAvgPrev": round(prev["turnoverAvg"]),
                       "instLotsThis": this["instLots"], "instLotsPrev": prev["instLots"]},
            "global": glob, "news": news}
    return scenes, title, info


def synth_tts(text, out_mp3, voice="zh-TW-HsiaoChenNeural"):
    """edge-tts 合成；不可用時回 False（呼叫端改用靜音，誠實標示）。"""
    try:
        import edge_tts, asyncio
        asyncio.run(asyncio.wait_for(edge_tts.Communicate(tts_text(text), voice, rate="+12%").save(str(out_mp3)), timeout=45))
        return "edge" if out_mp3.exists() and out_mp3.stat().st_size > 0 else False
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
            return "hatch" if r.returncode == 0 and out_mp3.exists() and out_mp3.stat().st_size > 0 else False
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

    weekend_info = None
    if weekend:
        scenes, title, weekend_info = build_weekend_scenes(digest, today)
        if not scenes:
            scenes, title = build_scenes(digest, edition_date=today, weekend=True)
    else:
        scenes, title = build_scenes(digest, edition_date=today, weekend=False)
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
            tts_src = synth_tts(sc["narration"], mp3)
            if tts_src != "edge":
                tts_ok = tts_src or False
            if not tts_src:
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
                 "-pix_fmt", "yuv420p", "-crf", "24", "-r", "30",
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
                    **({"weekend": weekend_info} if weekend_info else {}),
                    "narration": ("edge-tts zh-TW" if tts_ok is True else
                                "本機 TTS zh-TW" if tts_ok == "hatch" else
                                "無（TTS 失敗，靜音備援）")},
                   manifest_path)
    print(f"完成 {rel} 時長 {duration}s 旁白={tts_ok}")
    cleanup_old_videos(out_dir, today)
    return 0


if __name__ == "__main__":
    sys.exit(main())
