#!/usr/bin/env python3
"""每日彙整重點短片：讀 data/digest.json，產生直式 1080x1920 影片。

台北時間 22:00 由 GitHub Actions 執行（.github/workflows/daily-video.yml）。
產出 videos/<YYYYMMDD>-digest.mp4 與 data/video.json manifest。
休市日不產片（Chia 2026-12-26：1225 休市不該有影片）：彙整資料日
非當日即跳過並寫 skipped manifest，只做容量清理。
容量清理：每次執行只保留最新 3 支影片（自動版 <YYYYMMDD>-digest.mp4
與管理員自製版 custom-<YYYYMMDD>.mp4，同一日期算一支），其餘刪除，
避免 videos/ 在 repo 與 GitHub Pages 無限累積。
旁白：edge-tts zh-TW（workflow 內 pip 安裝）；數字 1 唸「壹」、宏碁唸「宏機」。
畫面：PIL 深藍卡片（Chia 2026-12-30 上傳 1229 影片樣式：深藍底、左對齊標題、
數據卡＋長條、吉祥物＋黃框對話框）、安全邊界、紅漲綠跌、非投資建議聲明。
旁白台灣男生（edge-tts zh-TW-YunJheNeural）白話說明；結尾照上傳影片原樣
（致富軌跡＋888機器人，Chia 2026-12-30 更正「結尾不用改」）。
"""
import argparse, collections, json, os, re, statistics, subprocess, sys, tempfile
import urllib.parse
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
BG_TOP, BG_BOT = (7, 14, 32), (4, 8, 20)  # 深藍底（1229 影片樣式）
PINK, YELLOW, CYAN, RED, GREEN, WHITE, MUTED = (
    (255, 92, 120), (255, 176, 32), (120, 200, 255),
    (255, 82, 82), (64, 220, 140), (255, 255, 255), (170, 182, 205))
CARD = (16, 26, 51)      # 數據卡深藍
CARD_LINE = (38, 54, 92)


def taipei_now():
    return datetime.now(TAIPEI)


def write_manifest(manifest, path):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(manifest, ensure_ascii=False, indent=1), encoding="utf-8")


KEEP_VIDEO_COUNT = 3
_VIDEO_NAME_RE = re.compile(r"^(?:custom-)?(\d{8})(?:-digest)?\.mp4$")


def cleanup_old_videos(out_dir, today, keep_count=KEEP_VIDEO_COUNT):
    """只保留最新 keep_count 支影片（同一日期自動版+自製版算一支）。

    只處理自動版 <YYYYMMDD>-digest.mp4 與自製版 custom-<YYYYMMDD>.mp4，
    其他檔案一律不碰。回傳 (刪除檔名清單, 釋放 MB)。
    """
    out_dir = Path(out_dir)
    if not out_dir.is_dir():
        return [], 0.0
    by_date = {}
    for f in sorted(out_dir.iterdir()):
        if not f.is_file():
            continue
        m = _VIDEO_NAME_RE.match(f.name)
        if not m or not (f.name.startswith("custom-") or f.name.endswith("-digest.mp4")):
            continue
        try:
            file_date = datetime.strptime(m.group(1), "%Y%m%d").date()
        except ValueError:
            continue
        by_date.setdefault(file_date, []).append(f)
    keep_dates = set(sorted(by_date, reverse=True)[:keep_count])
    deleted, freed = [], 0
    for file_date, files in sorted(by_date.items()):
        if file_date in keep_dates:
            continue
        for f in files:
            freed += f.stat().st_size
            f.unlink()
            deleted.append(f.name)
    if deleted:
        print(f"清理舊影片（保留最新 {keep_count} 支）：刪除 {len(deleted)} 支"
              f" {', '.join(deleted)}，釋放 {freed / 1024 / 1024:.1f}MB")
    else:
        print(f"清理舊影片（保留最新 {keep_count} 支）：無超過 {keep_count} 支的影片")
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
    if expr % 5 == 3:  # 擔心：汗滴
        d.polygon([(cx + r - 6, cy - r - 34), (cx + r - 26, cy - r + 6),
                   (cx + r + 14, cy - r + 6)], fill=(120, 200, 255))
    if expr % 5 == 4:  # 愛心眼
        for ex in (-38, 38):
            d.text((cx + ex, cy - 18), "♥", font=F(44), fill=(255, 92, 120), anchor="mm")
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

def _card_height(card):
    kind = card.get("kind", "big")
    if kind == "bars":
        return 64 + 74 * len(card.get("rows") or [])
    if kind == "rows":
        return 56 + 58 * len(card.get("rows") or [])
    if kind == "note":
        return 150
    return 210 if card.get("sub") else 176


def _roll_text(card, reveal):
    """數字滾動：big 卡帶 roll=(值, 格式) 時依揭露進度由 0 滾到目標。"""
    roll = card.get("roll")
    if not roll:
        return str(card.get("big", ""))
    val, fmt = roll
    eased = 1 - (1 - min(1.0, reveal)) ** 3
    return fmt.format(val * eased)


def scene_frame(tag, pill, title_lines, cards, dialogue, progress=1.0, expr=0, ending=False):
    """深藍卡片模板（Chia 2026-12-30 上傳 1229 影片樣式）：
    深藍底、黃色小標＋左對齊大標題、深藍數據卡（大數字滾動/長條/列）、
    吉祥物左下＋黃框對話框、非投資建議聲明、安全邊界內。"""
    from PIL import ImageDraw, ImageFont
    img = _bg()
    d = ImageDraw.Draw(img, "RGBA")
    fp = find_font()
    F = lambda s: ImageFont.truetype(fp, s) if fp else ImageFont.load_default()
    # 舊 tuple 卡片轉 dict（週末回顧共用渲染）
    norm = []
    for c in cards or []:
        if isinstance(c, dict):
            norm.append(c)
        else:
            label, big, sub, color = (list(c) + ["", "", WHITE])[:4]
            norm.append({"kind": "big", "label": label, "big": big,
                         "sub": sub, "color": color})
    cards = norm
    if ending:
        # 結尾照上傳影片原樣：A+觀點聲明＋追蹤致富軌跡＋卡片（888機器人）
        d.text((W // 2, 560), "A+觀點，不是投資建議", font=F(46), fill=WHITE, anchor="mm")
        d.text((W // 2, 800), "如果想知道更多", font=F(54), fill=WHITE, anchor="mm")
        d.text((W // 2, 890), "歡迎追蹤「致富軌跡」", font=F(62), fill=YELLOW, anchor="mm")
        d.rounded_rectangle([190, 1010, 890, 1180], 24, fill=CARD, outline=CARD_LINE, width=3)
        d.text((W // 2, 1062), title_lines[0][0] if title_lines else pill,
               font=F(50), fill=WHITE, anchor="mm")
        d.text((W // 2, 1132), "888機器人", font=F(44), fill=YELLOW, anchor="mm")
    elif tag == "logo":
        # A+ logo 動畫頁（上傳影片結尾）：大 A+ 隨進度放大
        scale = 0.82 + 0.18 * min(1.0, progress * 2)
        fs = int(430 * scale)
        d.text((W // 2, 860), "A+", font=F(fs), fill=WHITE, anchor="mm",
               stroke_width=10, stroke_fill=(200, 40, 60))
        d.line([140, 1080, 940, 1080], fill=RED, width=10)
        d.text((W // 2, 1160), "致富軌跡", font=F(56), fill=YELLOW, anchor="mm")
    else:
        x = 72
        y = 238
        d.rectangle([x, y, x + 58, y + 9], fill=YELLOW)
        d.text((x, y + 44), tag, font=F(36), fill=YELLOW, anchor="lm")
        y += 92
        for line, color in title_lines:
            fs = 76
            while fs > 40 and d.textlength(line, font=F(fs)) > 920:
                fs -= 4
            d.text((x, y + fs // 2), line, font=F(fs), fill=color, anchor="lm")
            y += fs + 22
        y += 26
        for i, card in enumerate(cards[:4]):
            ch = _card_height(card)
            if y + ch > 1400:
                break
            reveal = min(1.0, max(0.0, progress * (len(cards) + 0.8) - i))
            if reveal <= 0:
                y += ch + 26
                continue
            alpha = int(255 * reveal)
            slide = int((1 - reveal) * 40)
            x0, x1 = x + slide, 1008 + slide
            d.rounded_rectangle([x0, y, x1, y + ch], 24,
                                fill=CARD + (alpha,), outline=CARD_LINE + (alpha,), width=3)
            kind = card.get("kind", "big")
            if card.get("label"):
                d.text((x0 + 36, y + 38), card["label"], font=F(34),
                       fill=MUTED + (alpha,), anchor="lm")
            if kind == "bars":
                rows = card.get("rows") or []
                mx = max([abs(r[2]) for r in rows] + [1e-9])
                ry = y + (76 if card.get("label") else 34)
                for name, val_text, val, color in rows:
                    d.text((x0 + 36, ry + 20), name, font=F(38),
                           fill=WHITE + (alpha,), anchor="lm")
                    d.text((x1 - 36, ry + 20), val_text, font=F(40),
                           fill=color + (alpha,), anchor="rm")
                    bw = int(560 * min(1.0, abs(val) / mx) * reveal)
                    d.rounded_rectangle([x0 + 36, ry + 46, x0 + 36 + max(bw, 14), ry + 64],
                                        9, fill=color + (alpha,))
                    ry += 74
            elif kind == "rows":
                ry = y + (82 if card.get("label") else 44)
                for left, right, color in card.get("rows") or []:
                    d.text((x0 + 36, ry), left, font=F(40),
                           fill=WHITE + (alpha,), anchor="lm")
                    d.text((x1 - 36, ry), right, font=F(40),
                           fill=color + (alpha,), anchor="rm")
                    ry += 58
            elif kind == "note":
                for j, line in enumerate(wrap(d, card.get("big", ""), F(42), 840)[:2]):
                    d.text((W // 2 + slide, y + ch // 2 - 28 + j * 56), line,
                           font=F(42), fill=card.get("color", WHITE) + (alpha,), anchor="mm")
            else:
                big = _roll_text(card, reveal)
                bfs = 84 if len(big) <= 12 else 62 if len(big) <= 20 else 48
                d.text((W // 2 + slide, y + (ch // 2 + 16 if card.get("label") else ch // 2)),
                       big, font=F(bfs), fill=card.get("color", WHITE) + (alpha,), anchor="mm")
                if card.get("sub"):
                    d.text((W // 2 + slide, y + ch - 38), card["sub"], font=F(34),
                           fill=MUTED + (alpha,), anchor="mm")
            y += ch + 26
    # 吉祥物左下＋黃框對話框（上傳影片樣式：深藍框、黃邊、置中字）
    dy = 1446
    bob = int(6 * abs(progress * 6 % 2 - 1))
    _mascot(d, 172, dy + 92 - bob, expr, F)
    d.rounded_rectangle([300, dy, 1008, dy + 184], 24, fill=(10, 18, 40, 245),
                        outline=YELLOW, width=4)
    lines = wrap(d, dialogue, F(46), 640)[:2]
    for i, line in enumerate(lines):
        d.text((654, dy + 92 + (i - (len(lines) - 1) / 2) * 60), line,
               font=F(46), fill=WHITE, anchor="mm")
    d.text((W // 2, 1696), "非投資建議，請勿以此為買賣依據",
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




# ---------------- 每日版段落（1229 影片方式，Chia 2026-12-30） ----------------
# 段落順序照上傳影片：封面→大盤→資金面（三大法人/台指期/夜盤）→隔夜美股
# →法人買什麼→籌碼集中股→強勢股漲停焦點→A+觀點看三件事→結尾→A+ logo。
# 資料全取當日 digest；夜盤/美股/融資標實際日期，舊資料不冒充當日；缺資料略卡。

def _sec(digest, key):
    for sec in (digest.get("article", {}) or {}).get("sections") or []:
        if sec.get("key") == key:
            return sec
    return {}


def _find(pat, text, cast=float):
    m = re.search(pat, text or "")
    if not m:
        return None
    try:
        return cast(m.group(1).replace(",", ""))
    except Exception:
        return None


def _top_list(text, label):
    """從籌碼段「外資買超前五（以張數計）：華南金（2880）+14,900 張、…」解析。"""
    m = re.search(label + r"[^：:]*[：:]([^。]+)", text or "")
    if not m:
        return []
    return [(n, int(v.replace(",", ""))) for n, v in
            re.findall(r"([^\s、（(]+)[（(]\d+[）)]\s*\+?([\d,]+)\s*張", m.group(1))][:5]


def build_scenes_v2(digest, edition_date=None):
    s, a = digest.get("summary", {}), digest.get("article", {}) or {}
    date = s.get("dataDate") or digest.get("date") or ""
    mmdd = date[5:].replace("-", "") if len(date) >= 10 else ""
    title = f"{mmdd}籌碼放大鏡"
    idx = next((i for i in s.get("indices", []) if "加權" in str(i.get("name", ""))), {})
    inst = {f.get("name"): f.get("amount") for f in s.get("institutional", [])}
    b = s.get("breadth", {}) or {}
    headline = a.get("headline") or s.get("headline") or "今日盤勢重點"
    up = isinstance(idx.get("change"), (int, float)) and idx["change"] >= 0

    def col(v):
        return RED if isinstance(v, (int, float)) and v >= 0 else GREEN

    def signed(v, unit=" 億", dec=1):
        if not isinstance(v, (int, float)):
            return "—"
        return f"{v:+,.{dec}f}{unit}"

    scenes = []
    # ① 封面
    scenes.append({
        "tag": f"A+ 分析觀點・{date.replace('-', '/')}", "pill": title,
        "title": [(mmdd, YELLOW), ("籌碼放大鏡", WHITE),
                  (headline.split("，")[0][:16], RED if up else GREEN),
                  ("錢跑去哪？", YELLOW)],
        "cards": [],
        "dialogue": "A+ 帶你看籌碼！",
        "narration": f"{title}。{headline}。錢跑去哪，A加帶你看籌碼。",
        "expr": 1,
    })
    # ② 大盤
    taiex = _sec(digest, "taiex")
    ttext = " ".join(taiex.get("paragraphs") or [])
    ma20 = _find(r"20日均線\s*([\d,]+)", ttext)
    above_ma = ma20 and isinstance(idx.get("value"), (int, float)) and idx["value"] > ma20
    tsmc = next((x for x in s.get("leadingByTurnover") or [] if x.get("code") == "2330"), None)
    rows = [("漲停／跌停", f"{b.get('limitUp', '—')}／{b.get('limitDown', '—')} 家", RED),
            ("成交金額", f"{s.get('turnover', 0):,.1f} 億" if s.get("turnover") else "—", YELLOW)]
    if tsmc:
        rows.append((f"台積電 {tsmc['code']}",
                     f"{tsmc['close']:,.0f}（{tsmc['changePct']:+.2f}%）", col(tsmc["changePct"])))
    scenes.append({
        "tag": "大盤", "pill": title,
        "title": [("站上月線" if above_ma else "月線之下" if ma20 else "今日大盤", WHITE),
                  (f"{'大漲' if up else '下跌'} {abs(idx.get('change') or 0):,.0f} 點", RED if up else GREEN)],
        "cards": [
            {"kind": "big", "label": "加權指數收盤", "big": f"{idx.get('value', 0):,.2f}",
             "roll": (idx.get("value") or 0, "{:,.2f}"), "color": col(idx.get("change")),
             "sub": f"{signed(idx.get('change'), ' 點', 0)}（{idx.get('changePct', 0):+.2f}%）"
                    + (f"｜月線 {ma20:,.0f}" if ma20 else "")},
            {"kind": "bars", "rows": [("上漲家數", f"{b.get('up', 0):,} 家", b.get("up") or 0, RED),
                                      ("下跌家數", f"{b.get('down', 0):,} 家", b.get("down") or 0, GREEN)]},
            {"kind": "rows", "rows": rows},
        ],
        "dialogue": "大反攻啦！" if up else "今天先防守",
        "narration": (f"先看大盤。加權指數收在{idx.get('value', 0):,.0f}點，"
                      f"{'上漲' if up else '下跌'}{abs(idx.get('change') or 0):,.0f}點"
                      + (f"，站上月線{ma20:,.0f}點" if above_ma else "")
                      + f"。上漲{b.get('up', '—')}家、下跌{b.get('down', '—')}家，"
                        f"漲停{b.get('limitUp', '—')}家，成交金額{s.get('turnover', 0):,.0f}億元。"),
        "expr": 1 if up else 3,
    })
    # ③ 資金面：三大法人＋台指期＋夜盤（標實際日期時間）
    fut = _sec(digest, "futures")
    ftext = " ".join(fut.get("paragraphs") or [])
    fut_close = _find(r"臺指期終場收在\s*([\d,]+)", ftext)
    fut_chg = _find(r"較前一交易日(?:上漲|下跌)\s*([\d,]+)", ftext)
    if fut_chg is not None and "較前一交易日下跌" in ftext:
        fut_chg = -fut_chg
    night = s.get("futuresNight") or {}
    cards = [{"kind": "bars", "label": f"三大法人買賣超（{s.get('institutionalDate') or date}）",
              "rows": [(n, signed(inst.get(n)), inst.get(n) or 0, col(inst.get(n)))
                       for n in ("外資", "投信", "自營商", "合計")]}]
    if fut_close:
        cards.append({"kind": "big", "label": "台指期收盤", "big": f"{fut_close:,.0f}",
                      "roll": (fut_close, "{:,.0f}"), "color": col(fut_chg),
                      "sub": signed(fut_chg, " 點", 0) if fut_chg is not None else ""})
    night_note = ""
    if isinstance(night.get("value"), (int, float)):
        ndate = night.get("date") or ""
        same = ndate == date
        cards.append({"kind": "big",
                      "label": f"夜盤{'最新' if same else '資料'}（{ndate[5:].replace('-', '/')} {night.get('time', '')}）",
                      "big": f"{night['value']:,.0f}", "roll": (night["value"], "{:,.0f}"),
                      "color": col(night.get("change")),
                      "sub": f"{signed(night.get('change'), ' 點', 0)}（{night.get('changePct', 0):+.2f}%）"})
        night_note = (f"夜盤{night.get('time', '')}報{night['value']:,.0f}點，"
                      f"{'上漲' if (night.get('change') or 0) >= 0 else '下跌'}"
                      f"{abs(night.get('change') or 0):,.0f}點。" if same else
                      f"夜盤最新資料是{ndate}，還沒更新，不拿來判斷方向。")
    total = inst.get("合計")
    scenes.append({
        "tag": "資金面", "pill": title,
        "title": [("三大法人", WHITE),
                  (f"{'買超' if (total or 0) >= 0 else '賣超'} {abs(total or 0):,.1f} 億", col(total))],
        "cards": cards,
        "dialogue": "法人回來買了" if (total or 0) >= 0 else "法人站在賣方",
        "narration": (f"資金面。三大法人合計{'買超' if (total or 0) >= 0 else '賣超'}"
                      f"{abs(total or 0):,.1f}億元，外資{signed(inst.get('外資'))}、"
                      f"投信{signed(inst.get('投信'))}、自營商{signed(inst.get('自營商'))}。"
                      + (f"台指期收{fut_close:,.0f}點。" if fut_close else "") + night_note),
        "expr": 1 if (total or 0) >= 0 else 3,
    })
    # ④ 隔夜美股（標實際日期）
    glob = _sec(digest, "global")
    gtext = " ".join(glob.get("paragraphs") or [])
    gdate = (re.search(r"（(\d{4}-\d{2}-\d{2})）", glob.get("subtitle") or "") or [None, ""])[1]
    us = []
    for name in ("道瓊工業", "S&P 500", "那斯達克", "費城半導體", "台積電 ADR", "VIX 恐慌指數"):
        m = re.search(re.escape(name) + r"\s*([\d,]+\.?\d*)\s*（([+-][\d.]+)%）", gtext)
        if m:
            us.append((name, float(m.group(1).replace(",", "")), float(m.group(2))))
    if us:
        downs = sum(1 for _, _, p in us[:4] if p < 0)
        scenes.append({
            "tag": f"隔夜美股 {gdate[5:].replace('-', '/')}" if gdate else "隔夜美股",
            "pill": title,
            "title": [("四大指數", WHITE),
                      ("全部收黑" if downs == 4 else "全部收紅" if downs == 0 else "漲跌互見",
                       GREEN if downs >= 3 else RED if downs <= 1 else YELLOW)],
            "cards": [{"kind": "rows", "rows": [
                (n, f"{v:,.2f}（{p:+.2f}%）", col(p)) for n, v, p in us]}],
            "dialogue": "美股收黑，要小心" if downs >= 3 else "美股給了順風",
            "narration": (f"隔夜美股{gdate[5:].replace('-', '月') + '日' if gdate else ''}收盤，"
                          + "、".join(f"{n}{p:+.2f}%" for n, _, p in us[:4])
                          + ("。費半和台積電ADR是隔天外資動向的風向球。"
                             if len(us) > 4 else "。")),
            "expr": 3 if downs >= 3 else 1,
        })
    # ⑤ 法人買什麼
    chips = _sec(digest, "chips")
    ctext = " ".join(chips.get("paragraphs") or [])
    foreign_top = _top_list(ctext, "外資買超前五")
    trust_top = _top_list(ctext, "投信買超前五")
    if foreign_top or trust_top:
        cards = []
        if foreign_top:
            cards.append({"kind": "rows", "label": "外資大買",
                          "rows": [(n, f"+{v:,} 張", RED) for n, v in foreign_top[:4]]})
        if trust_top:
            cards.append({"kind": "rows", "label": "投信大買",
                          "rows": [(n, f"+{v:,} 張", RED) for n, v in trust_top[:4]]})
        scenes.append({
            "tag": "法人買什麼", "pill": title,
            "title": [("看看大戶", WHITE), ("買什麼", YELLOW)],
            "cards": cards,
            "dialogue": "看看大戶買什麼",
            "narration": ("法人買什麼？"
                          + (f"外資買最多的是{foreign_top[0][0]}，{foreign_top[0][1]:,}張。"
                             if foreign_top else "")
                          + (f"投信買最多的是{trust_top[0][0]}，{trust_top[0][1]:,}張。"
                             if trust_top else "")
                          + "名單在畫面上，截圖慢慢看。"),
            "expr": 0,
        })
    # ⑥ 籌碼集中股＋融資（標日期）
    conc = [(n, int(v)) for n, v in
            re.findall(r"([^\s、（(]+)[（(]\d+[）)]\s*(-\d+)\s*間", ctext)][:4]
    margin = s.get("margin") or {}
    cards = []
    if conc:
        cards.append({"kind": "rows", "label": f"買賣家數差最集中（{date[5:].replace('-', '/')}）",
                      "rows": [(n, f"{v} 間", GREEN) for n, v in conc]})
    if isinstance(margin.get("marginChange"), (int, float)):
        mdate = margin.get("date") or ""
        cards.append({"kind": "big",
                      "label": f"融資增減（{mdate[5:].replace('-', '/')}）",
                      "big": f"{margin['marginChange']:+,.0f} 張",
                      "roll": (margin["marginChange"], "{:+,.0f} 張"),
                      "color": RED if margin["marginChange"] >= 0 else GREEN,
                      "sub": "散戶追價" if margin["marginChange"] > 0 else "散戶退場，籌碼較乾淨"})
    if cards:
        scenes.append({
            "tag": "籌碼集中", "pill": title,
            "title": [("籌碼集中股", WHITE), ("家數差看這裡", YELLOW)],
            "cards": cards,
            "dialogue": "籌碼很集中喔",
            "narration": ("籌碼集中股看家數差，負越多代表籌碼越集中在少數人手上。"
                          + (f"最集中是{conc[0][0]}，{conc[0][1]}間。" if conc else "")
                          + (f"融資{margin.get('date', '')[5:].replace('-', '月')}日"
                             f"{'增加' if margin['marginChange'] > 0 else '減少'}"
                             f"{abs(margin['marginChange']):,.0f}張。"
                             if isinstance(margin.get("marginChange"), (int, float)) else "")),
            "expr": 0,
        })
    # ⑦ 強勢股漲停焦點＋策略名單
    groups = _signal_filtered_groups(digest)
    main_groups = [g for g in groups if g.get("name") in
                   ("熱門籌碼", "轉折策略", "營收成長+法人佈局")]
    lead = s.get("leadingByChange") or []
    cards = [{"kind": "big", "label": "今日漲停家數",
              "big": f"{b.get('limitUp', 0)} 家", "roll": (b.get("limitUp") or 0, "{:.0f} 家"),
              "color": RED,
              "sub": "、".join(x.get("name", "") for x in lead[:4])}]
    if main_groups:
        cards.append({"kind": "rows", "label": "三大策略名單",
                      "rows": [(g.get("name", ""), f"{g.get('total', 0)} 檔", CYAN)
                               for g in main_groups]})
    scenes.append({
        "tag": "強勢股", "pill": title,
        "title": [("漲停焦點", WHITE), (f"{b.get('limitUp', 0)} 家亮燈", RED)],
        "cards": cards,
        "dialogue": "警報漲停！",
        "narration": (f"強勢股焦點，今天{b.get('limitUp', 0)}家漲停，"
                      + ("領漲有" + "、".join(x.get("name", "") for x in lead[:3]) + "。"
                         if lead else "")
                      + ("三大策略名單：" + "、".join(
                          f"{g.get('name')} {g.get('total', 0)}檔" for g in main_groups)
                         + "，完整名單在網站每日彙整。" if main_groups else "")),
        "expr": 1,
    })
    # ⑧ A+ 觀點看三件事
    wp = a.get("watchPoints") or []
    if wp:
        scenes.append({
            "tag": "A+ 觀點", "pill": title,
            "title": [("短線看三件事", WHITE), ("別追太快", YELLOW)],
            "cards": [{"kind": "rows", "rows": [
                (f"{i + 1}. {w.get('title', '')[:14]}", "", CYAN)
                for i, w in enumerate(wp[:3])]}],
            "dialogue": "別追太快，看清楚再說",
            "narration": ("A加觀點，下一個交易日看三件事。"
                          + "；".join(w.get("title", "") for w in wp[:3])
                          + "。看清楚再說，不要追太快。"),
            "expr": 3,
        })
    # ⑨ 結尾（照上傳影片原樣，含 888機器人）＋ ⑩ A+ logo
    scenes.append({
        "tag": title, "pill": title, "ending": True,
        "title": [(title, WHITE)],
        "cards": [],
        "dialogue": "歡迎追蹤致富軌跡！",
        "narration": f"如果想知道更多，歡迎追蹤致富軌跡，{title}。",
        "expr": 4,
    })
    scenes.append({
        "tag": "logo", "pill": title, "title": [], "cards": [],
        "dialogue": "A+ 致富軌跡",
        "narration": "",
        "expr": 4,
    })
    return scenes, title


# ---------------- 週末回顧：本週 vs 上週＋週五收盤後國際市場 ----------------
# Chia 定義：週末回顧不是再講一次星期五的事情。內容以整週變化與
# 週五收盤後國際市場為主，不重述週五盤勢細節。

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


# 公開來源（gw 修復：Stooq 對腳本回 JS 驗證頁、美股停 12/23）：
# 指數優先讀管線已抓的 data/preopen.json（Nasdaq/Cboe/FRED 多來源），
# 其餘用 FRED 官方 CSV；Stooq 只作最後備援且驗證表頭，不繞驗證頁。
# 落後 edition_date 超過 6 天的項目省略，不把舊資料唸成當晚訊號。
GLOBAL_SYMBOLS = [
    ("道瓊", "^dji", "{:,.0f}"), ("那斯達克", "^ndq", "{:,.0f}"),
    ("費半", "^sox", "{:,.0f}"), ("美元指數", "^dxy", "{:.2f}"),
    ("WTI原油", "cl.f", "{:.2f}"), ("黃金", "gc.f", "{:,.0f}"),
    ("美元兌台幣", "usdtwd", "{:.3f}"),
]
GLOBAL_FRED = {"美元指數": "DTWEXBGS", "WTI原油": "DCOILWTICO",
               "美元兌台幣": "DEXTAUS"}
GLOBAL_PREOPEN = {"道瓊": "^DJI", "那斯達克": "^IXIC", "費半": "^SOX"}


def _stooq_rows(sym):
    try:
        req = urllib.request.Request(
            f"https://stooq.com/q/d/l/?s={urllib.parse.quote(sym)}&i=d",
            headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=20) as r:
            text = r.read().decode("utf-8", "replace")
    except Exception:
        return []
    lines = text.strip().splitlines()
    if not lines or not lines[0].startswith("Date,"):
        print("[warn] Stooq 回應非 CSV（疑似 JS 驗證頁，不繞過）",
              file=sys.stderr)
        return []
    out = []
    for line in lines[1:]:
        parts = line.split(",")
        if len(parts) >= 5:
            try:
                out.append((parts[0], float(parts[4])))
            except ValueError:
                continue
    return out


def _fred_rows(series):
    try:
        req = urllib.request.Request(
            f"https://fred.stlouisfed.org/graph/fredgraph.csv?id={series}",
            headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=20) as r:
            text = r.read().decode("utf-8", "replace")
    except Exception:
        return []
    out = []
    for line in text.strip().splitlines()[1:]:
        parts = line.split(",")
        if len(parts) >= 2:
            try:
                out.append((parts[0], float(parts[1])))
            except ValueError:
                continue
    return out[-30:]


def fetch_global(edition_date):
    """週五收盤後國際市場：只取 edition_date 當日（含）以前最後兩根日線，
    不用未來資料；抓不到的項目省略，不編造。"""
    out = []
    pre = {}
    try:
        with open(os.path.join(ROOT, "data", "preopen.json"),
                  encoding="utf-8") as f:
            pre = {x.get("symbol"): x for x in json.load(f).get("us", [])}
    except Exception:
        pre = {}

    def rows_for(name, sym):
        x = pre.get(GLOBAL_PREOPEN.get(name) or "")
        if x and _num(x.get("close")) and _num(x.get("change")):
            prev = x["close"] - x["change"]
            if prev:
                return [("", prev), (str(x.get("date") or ""), x["close"])]
        if name in GLOBAL_FRED:
            rows = _fred_rows(GLOBAL_FRED[name])
            if len(rows) >= 2:
                return rows
        return _stooq_rows(sym)

    items = [(name, rows_for(name, sym), fmt)
             for name, sym, fmt in GLOBAL_SYMBOLS]
    items.insert(3, ("美10年債殖利率", _fred_rows("DGS10"), "{:.3f}%"))
    for name, rows, fmt in items:
        pairs = [(d, c) for d, c in rows if d <= edition_date and _num(c)]
        if pairs:
            try:
                age = (date.fromisoformat(edition_date)
                       - date.fromisoformat(pairs[-1][0])).days
            except Exception:
                age = 999
            if age > 6:
                print(f"[warn] 國際市場 {name} 最新 {pairs[-1][0]} "
                      f"落後 {age} 天，省略不冒充當晚", file=sys.stderr)
                pairs = []
        if len(pairs) >= 2:
            (d0, last), (_, prev) = pairs[-1], pairs[-2]
            if prev:
                out.append({"name": name, "value": fmt.format(last),
                            "changePct": (last / prev - 1) * 100,
                            "date": d0[5:].replace("-", "/")})
        else:
            print(f"[warn] 國際市場 {name} 公開來源未抓到", file=sys.stderr)
    return out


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


def build_weekend_scenes(digest, edition_date):
    """週末回顧場景：整週變化＋週五收盤後國際市場，不重述週五盤勢。"""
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
                      f"還有週五收盤之後的國際市場。先講結論，上週加權指數"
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
    scenes.append({
        "tag": "⑦ 下週觀察", "pill": title,
        "title": [(title, WHITE), ("下週先看三件事", YELLOW), ("阿嘉的想法", PINK)],
        "cards": [("法人方向", "、".join(flip) or "外資整週買賣超延續性", "", CYAN),
                  ("國際市場反應", "美股與費半走勢", "", YELLOW),
                  ("量能", f"日均 {this['turnoverAvg']:,.0f} 億能否維持", "", PINK)],
        "dialogue": "阿嘉的想法是，下週看三件事",
        "narration": ("阿嘉的想法是，下週先看三件事。第一，"
                      + ("、".join(flip) + "之後，法人買盤能不能延續" if flip
                         else "法人整週方向能不能延續")
                      + "。第二，週五收盤後的國際市場，台股開盤怎麼反應"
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
            "global": glob}
    return scenes, title, info


def synth_tts(text, out_mp3, voice="zh-TW-YunJheNeural"):  # 台灣男生（Chia 2026-12-24）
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
    ap.add_argument("--allow-stale", action="store_true", help="彙整日期非當日也產片（手動補產用；預設休市不產）")
    ap.add_argument("--date", default="", help="指定產片日期 YYYY-MM-DD（補產用）")
    ap.add_argument("--max-scenes", type=int, default=0, help="測試用：只產前 N 場")
    ap.add_argument("--cleanup-only", action="store_true",
                    help="只清理舊影片至最新 3 支，不產片、不改 manifest")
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
    if weekend and not args.allow_stale:
        # Chia 2026-12-26：休市不產片（1225 誤產週末回顧版）
        write_manifest({"date": today, "status": "skipped", "file": None,
                        "reason": f"休市（最近交易日 {data_date or '不明'}），不產新影片",
                        "dataDate": data_date, "generatedAt": stamp}, manifest_path)
        print(f"跳過：休市，彙整資料日 {data_date} 非當日 {today}，不產片")
        # 刪掉休市日誤產的當日影片（如 20261225-digest.mp4），自製版不碰
        stray = Path(args.out_dir) / f"{today.replace('-', '')}-digest.mp4"
        if stray.is_file():
            stray.unlink()
            print(f"刪除休市日誤產影片 {stray.name}")
        cleanup_old_videos(args.out_dir, today)
        return 0

    weekend_info = None
    if weekend:
        scenes, title, weekend_info = build_weekend_scenes(digest, today)
        if not scenes:
            scenes, title = build_scenes(digest, edition_date=today, weekend=True)
    else:
        scenes, title = build_scenes_v2(digest, edition_date=today)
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
            tts_src = synth_tts(sc["narration"], mp3) if sc["narration"].strip() else "silent"
            if tts_src not in ("edge", "silent"):
                tts_ok = tts_src or False
            if tts_src in (False, "silent"):
                dur = 3.5 if tts_src == "silent" else max(4.0, len(sc["narration"]) / 6.0)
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
                 "-c:a", "aac", "-b:a", "128k", "-af", f"aresample=48000,apad=pad_dur=0.35,atrim=0:{dur:.2f},asetpts=PTS-STARTPTS",
                 "-shortest", str(seg)], stdin=subprocess.PIPE)
            total = max(1, int(dur * fps))
            for fi in range(total):
                prog = fi / total
                si = min(len(sentences) - 1, int(prog * len(sentences)))
                frame = scene_frame(sc["tag"], sc.get("pill", sc["tag"]), sc["title"],
                                    sc["cards"], sentences[si], progress=prog,
                                    expr=sc.get("expr", i + si), ending=bool(sc.get("ending")))
                proc.stdin.write(frame.tobytes())
            proc.stdin.close()
            if proc.wait() != 0:
                raise RuntimeError(f"ffmpeg 場景 {i} 失敗")
            segments.append(seg)
        lst = td / "list.txt"
        lst.write_text("".join(f"file '{s}'\n" for s in segments), encoding="utf-8")
        # 音軌重編碼：concat copy 曾出現音軌時長翻倍（2026-12-30 樣片實測
        # 影122s/音224s），影 copy、音 aac 重編避免時間戳錯位
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0",
                        "-i", str(lst), "-c:v", "copy", "-c:a", "aac", "-b:a", "128k",
                        str(out_mp4)], check=True)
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
