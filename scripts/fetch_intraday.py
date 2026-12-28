#!/usr/bin/env python3
"""盤中即時資料（證交所 MIS 公開行情，官方來源）。

產出：
  data/taiex_intraday.json  加權指數當天 5 分鐘K（逐輪累積快照聚合）
  data/live_quotes.json     全市場即時報價快照（前端庫存/自選/個股/關注股用）
  data/stock_intraday.json  個股當天 5 分鐘分時點（逐輪累積）

MIS 無 CORS，前端不能直抓，改由排程每 5 分鐘抓全市場寫入 data 檔，
前端每 30 秒讀檔。抓不到保留既有檔案並標實際日期時間，不編造。
MIS 盤中約 5 秒更新；本管線每 5 分鐘一輪，顯示時間以檔案時間戳為準。
"""
import http.cookiejar
import json
import os
import sys
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone, timedelta

# gm：MIS 對無 cookie 的請求（尤其雲端 IP）常回空 msgArray，先暖機拿 cookie
_OPENER = urllib.request.build_opener(
    urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
_HEADERS = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
            "Referer": "https://mis.twse.com.tw/stock/index.jsp"}


def _warmup():
    try:
        req = urllib.request.Request(
            "https://mis.twse.com.tw/stock/index.jsp", headers=_HEADERS)
        _OPENER.open(req, timeout=15).read()
    except Exception as e:
        print(f"[warn] MIS 暖機失敗：{e}", file=sys.stderr)

TAIPEI = timezone(timedelta(hours=8))
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")


def _load(name, default):
    try:
        with open(os.path.join(DATA, name), encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default


def _save(name, obj):
    os.makedirs(DATA, exist_ok=True)
    with open(os.path.join(DATA, name), "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))


def _num(v):
    try:
        x = float(str(v).replace(",", ""))
        return x if x > 0 else None
    except (TypeError, ValueError):
        return None


def mis_batch(channels):
    """channels: ['tse_2330.tw', ...] -> msgArray list。"""
    ex = "|".join(channels)
    url = ("https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch="
           + urllib.parse.quote(ex) + "&json=1&delay=0")
    req = urllib.request.Request(url, headers=_HEADERS)
    with _OPENER.open(req, timeout=30) as r:
        return json.load(r).get("msgArray") or []


def _iso_date(d):
    d = str(d or "")
    return f"{d[:4]}-{d[4:6]}-{d[6:8]}" if len(d) == 8 and d.isdigit() else None


def _fetch_chunk(chunk):
    for attempt in range(3):
        try:
            return mis_batch(chunk)
        except Exception as e:
            if attempt == 2:
                print(f"[warn] MIS 批次 {chunk[0]} 失敗：{e}", file=sys.stderr)
                return []
            time.sleep(2 * (attempt + 1))
    return []


def fetch_all():
    # gq：原本逐批循序抓（47 批×逾時重試）盤中常跑不完被 12 分鐘
    # timeout 砍掉，12/28 整天只剩 13:13 與 18:32 兩輪、分時只累積
    # 1~2 點。改 8 線程並行、每批 100 檔，單輪壓到 1~2 分鐘內。
    stocks = _load("stocks.json", {}).get("stocks") or []
    channels = ["tse_t00.tw"] + [
        ("tse_" if s.get("market") == "上市" else "otc_") + s["code"] + ".tw"
        for s in stocks if s.get("code")]
    chunks = [channels[i:i + 100] for i in range(0, len(channels), 100)]
    rows = []
    with ThreadPoolExecutor(max_workers=8) as ex:
        for part in ex.map(_fetch_chunk, chunks):
            rows += part
    return rows


def fetch_taiex_official_5min(date_iso):
    """gu：證交所官方 MI_5MINS_INDEX（每5秒指數統計，當日全程）聚合
    成真5分鐘OHLC。Chia 21:45「要K線圖」不要圓點虛線；盤中管線漏跑
    時盤後由此回補完整54根（09:05~13:30），不編造。09:00:00 為昨收
    占位 tick，不入OHLC、作 prevClose。"""
    url = ("https://www.twse.com.tw/exchangeReport/MI_5MINS_INDEX"
           "?response=json&date=" + date_iso.replace("-", ""))
    req = urllib.request.Request(url, headers=_HEADERS)
    with urllib.request.urlopen(req, timeout=30) as r:
        d = json.load(r)
    if d.get("stat") != "OK" or not d.get("data"):
        return None
    prev, buckets = None, {}
    for row in d["data"]:
        t, v = str(row[0]), _num(row[1])
        if v is None or len(t) < 8:
            continue
        if t == "09:00:00":
            prev = v
            continue
        mins = int(t[:2]) * 60 + int(t[3:5]) + (1 if int(t[6:8]) else 0)
        end = (mins + 4) // 5 * 5  # (09:00,09:05] -> 09:05
        if end < 545 or end > 810:
            continue
        lab = f"{end // 60:02d}:{end % 60:02d}"
        b = buckets.get(lab)
        if b is None:
            buckets[lab] = {"t": lab, "open": v, "high": v, "low": v,
                            "close": v, "volume": None}
        else:
            b["high"] = max(b["high"], v); b["low"] = min(b["low"], v)
            b["close"] = v
    points = [buckets[k] for k in sorted(buckets)]
    # 開盤連續性：每根 open 以前根 close 校正（5秒tick聚合的open即
    # 該bucket首tick，保留真實值，不校正）
    return {"date": date_iso, "prevClose": prev, "points": points} if points else None


def backfill_taiex_official():
    now = datetime.now(TAIPEI)
    if now.weekday() >= 5:
        return
    date_iso = now.strftime("%Y-%m-%d")
    try:
        off = fetch_taiex_official_5min(date_iso)
    except Exception as e:
        print(f"[warn] MI_5MINS_INDEX 回補失敗：{e}", file=sys.stderr)
        return
    if not off:
        return
    ti = _load("taiex_intraday.json", {})
    same = ti.get("date") == date_iso
    if same and len(ti.get("points") or []) >= len(off["points"]):
        return
    if not same and (ti.get("date") or "") > date_iso:
        return
    off["updatedAt"] = now.strftime("%Y-%m-%d %H:%M:%S")
    off["delayMinutes"] = 0
    off["note"] = "證交所官方每5秒指數聚合5分鐘K（MI_5MINS_INDEX）"
    _save("taiex_intraday.json", off)
    print(f"[ok] 加權官方5分K回補 {date_iso} 共 {len(off['points'])} 根")


def main():
    backfill_taiex_official()
    _warmup()
    rows = fetch_all()
    if len(rows) < 100:
        print(f"[warn] MIS 回傳僅 {len(rows)} 筆，重新暖機再抓一次",
              file=sys.stderr)
        time.sleep(5)
        _warmup()
        rows = fetch_all()
    if len(rows) < 100:
        print(f"[warn] MIS 回傳僅 {len(rows)} 筆，保留既有檔案", file=sys.stderr)
        return 0
    now = datetime.now(TAIPEI)
    quotes, index_row = {}, None
    for m in rows:
        code = str(m.get("c") or "")
        date = _iso_date(m.get("d"))
        price = _num(m.get("z")) or _num(m.get("pz"))
        if not code or not date or price is None:
            continue
        q = {"p": price, "y": _num(m.get("y")), "o": _num(m.get("o")),
             "h": _num(m.get("h")), "l": _num(m.get("l")),
             "v": int(_num(m.get("v")) or 0), "d": date,
             "t": str(m.get("t") or "")[:5]}
        if code == "t00":
            index_row = q
        else:
            quotes[code] = q
    if not quotes:
        print("[warn] MIS 無有效報價，保留既有檔案", file=sys.stderr)
        return 0
    date = max(q["d"] for q in quotes.values())
    quotes = {c: q for c, q in quotes.items() if q["d"] == date}
    old_q = _load("live_quotes.json", {})
    if (old_q.get("date") or "") > date:
        print("[warn] MIS 日期比既有舊，保留既有檔案", file=sys.stderr)
        return 0
    if date < now.strftime("%Y-%m-%d") and now.weekday() < 5 and \
            "09:00" <= now.strftime("%H:%M") <= "13:35":
        print(f"[warn] MIS 盤中仍回舊日期 {date}（今日 "
              f"{now.strftime('%Y-%m-%d')}），即時價未更新", file=sys.stderr)
    stamp = now.strftime("%Y-%m-%d %H:%M:%S")
    _save("live_quotes.json", {"date": date, "updatedAt": stamp,
                               "quotes": quotes})
    print(f"[ok] MIS 即時報價 {date} 共 {len(quotes)} 檔，{stamp}")

    # 個股分時：逐輪累積 5 分鐘點（同日續加、換日重置）
    si = _load("stock_intraday.json", {})
    if si.get("date") != date:
        si = {"date": date, "points": {}}
    pts = si.setdefault("points", {})
    for code, q in quotes.items():
        t = q["t"]
        if not t or t < "09:00" or t > "13:30":
            continue
        bucket = t[:3] + f"{int(t[3:5]) // 5 * 5:02d}"
        lst = pts.setdefault(code, [])
        # gq：第一輪就晚到（盤中管線失敗、盤後才補）時，以 MIS 開盤價
        # 補 09:00 起點（真實開盤價、量 0），盤後至少有開→收走勢不空白；
        # 中間缺點不編造，前端會標示分時點不足。
        if not lst and bucket > "09:00" and q.get("o"):
            lst.append(["09:00", q["o"], 0])
        row = [bucket, q["p"], q["v"]]
        # 聯集合併：同 bucket 覆蓋、缺 bucket 插入排序，永不丟既有點
        # （舊 checkout 的輪次晚完成也不得洗掉已累積的分時）
        for i, old in enumerate(lst):
            if old[0] == bucket:
                lst[i] = row
                break
            if old[0] > bucket:
                lst.insert(i, row)
                break
        else:
            lst.append(row)
    si["updatedAt"] = stamp
    _save("stock_intraday.json", si)

    # 加權指數 5 分鐘K：逐輪累積
    if index_row and index_row["d"] == date:
        ti = _load("taiex_intraday.json", {})
        if ti.get("date") != date:
            ti = {"date": date, "prevClose": index_row["y"], "points": []}
        t = index_row["t"]
        # gr：盤後輪次 MIS 時間 >13:30 原本整段跳過，收盤點永遠補不進
        # （12/28 線上只剩 13:00 一點、updatedAt 停 13:13）。盤後夾到
        # 13:30 收盤點；首輪晚到以真實開盤補 09:00 起點；缺 bucket
        # 插入排序聯集，永不丟點（比照個股分時 gq）。
        if t and t >= "09:00":
            bucket = "13:30" if t > "13:30" else t[:3] + f"{int(t[3:5]) // 5 * 5:02d}"
            p = index_row["p"]
            points = ti.setdefault("points", [])
            if not points and bucket > "09:00" and index_row.get("o"):
                o = index_row["o"]
                points.append({"t": "09:00", "open": o, "high": o,
                               "low": o, "close": o, "volume": None})
            _hit = next((b for b in points if b["t"] == bucket), None)
            if _hit is not None:
                _hit["high"] = max(_hit["high"], p)
                _hit["low"] = min(_hit["low"], p)
                _hit["close"] = p
            else:
                _before = [b for b in points if b["t"] < bucket]
                prev = _before[-1]["close"] if _before else (index_row["o"] or p)
                row = {"t": bucket, "open": prev, "high": max(prev, p),
                       "low": min(prev, p), "close": p, "volume": None}
                _pos = next((i for i, b in enumerate(points)
                             if b["t"] > bucket), len(points))
                points.insert(_pos, row)
            ti["prevClose"] = index_row["y"] or ti.get("prevClose")
            ti["updatedAt"] = stamp
            ti["delayMinutes"] = 0
            ti["note"] = "盤中每 5 分鐘自動更新（證交所即時行情）"
            _save("taiex_intraday.json", ti)
            print(f"[ok] 加權分時 {date} 共 {len(points)} 點，最後 {points[-1]}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
