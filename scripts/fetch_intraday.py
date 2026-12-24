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
import json
import os
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone, timedelta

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
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r).get("msgArray") or []


def _iso_date(d):
    d = str(d or "")
    return f"{d[:4]}-{d[4:6]}-{d[6:8]}" if len(d) == 8 and d.isdigit() else None


def fetch_all():
    stocks = _load("stocks.json", {}).get("stocks") or []
    channels = ["tse_t00.tw"] + [
        ("tse_" if s.get("market") == "上市" else "otc_") + s["code"] + ".tw"
        for s in stocks if s.get("code")]
    rows = []
    for i in range(0, len(channels), 50):
        for attempt in range(3):
            try:
                rows += mis_batch(channels[i:i + 50])
                break
            except Exception as e:
                if attempt == 2:
                    print(f"[warn] MIS 批次 {i} 失敗：{e}", file=sys.stderr)
                time.sleep(2 * (attempt + 1))
        time.sleep(0.3)
    return rows


def main():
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
        row = [bucket, q["p"], q["v"]]
        if lst and lst[-1][0] == bucket:
            lst[-1] = row
        elif not lst or lst[-1][0] < bucket:
            lst.append(row)
    si["updatedAt"] = stamp
    _save("stock_intraday.json", si)

    # 加權指數 5 分鐘K：逐輪累積
    if index_row and index_row["d"] == date:
        ti = _load("taiex_intraday.json", {})
        if ti.get("date") != date:
            ti = {"date": date, "prevClose": index_row["y"], "points": []}
        t = index_row["t"]
        if t and "09:00" <= t <= "13:30":
            bucket = t[:3] + f"{int(t[3:5]) // 5 * 5:02d}"
            p = index_row["p"]
            points = ti.setdefault("points", [])
            if points and points[-1]["t"] == bucket:
                b = points[-1]
                b["high"] = max(b["high"], p)
                b["low"] = min(b["low"], p)
                b["close"] = p
            elif not points or points[-1]["t"] < bucket:
                prev = points[-1]["close"] if points else (index_row["o"] or p)
                points.append({"t": bucket, "open": prev, "high": max(prev, p),
                               "low": min(prev, p), "close": p,
                               "volume": None})
            ti["prevClose"] = index_row["y"] or ti.get("prevClose")
            ti["updatedAt"] = stamp
            ti["delayMinutes"] = 0
            ti["note"] = "盤中每 5 分鐘自動更新（證交所即時行情）"
            _save("taiex_intraday.json", ti)
            print(f"[ok] 加權分時 {date} 共 {len(points)} 點，最後 {points[-1]}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
