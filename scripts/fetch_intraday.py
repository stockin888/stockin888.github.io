#!/usr/bin/env python3
"""加權指數當天即時K線（5分鐘OHLC） -> data/taiex_intraday.json

來源：鉅亨網公開 charting 介面（1 分鐘資料聚合 5 分鐘K，延遲約 1 分鐘內，
2026-12-18 13:03 實測時間戳 13:03）；失敗時退回 Yahoo 延遲行情。
前端每 30 秒直接抓即時來源，本腳本為排程備援。
"""
import json
import os
import sys
import urllib.request
from datetime import datetime, timezone, timedelta

TAIPEI = timezone(timedelta(hours=8))
DATA_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data")
OUT = os.path.join(DATA_DIR, "taiex_intraday.json")


def fetch_yahoo():
    import time
    last = None
    for host in ("query1", "query2", "query1"):
        try:
            url = (f"https://{host}.finance.yahoo.com/v8/finance/chart/%5ETWII"
                   f"?interval=5m&range=5d&includePrePost=false&_={int(time.time())}")
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.load(r)
        except Exception as e:
            last = e; time.sleep(5)
    raise last

def fetch_realtime():
    import time
    to = int(time.time()) + 3600
    url = ("https://ws.api.cnyes.com/ws/api/v1/charting/history?resolution=1"
           f"&symbol=TWS:TSE01:INDEX&from={to-5*86400}&to={to}")
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=30) as r:
        d = json.load(r)["data"]
    rows = sorted(zip(d["t"], d["o"], d["h"], d["l"], d["c"]))
    by_date = {}
    for ts, o, h, l, c in rows:
        if c is None: continue
        dt = datetime.fromtimestamp(ts, TAIPEI)
        if dt.hour < 9 or dt.hour > 13 or (dt.hour == 13 and dt.minute > 30): continue
        by_date.setdefault(dt.strftime("%Y-%m-%d"), []).append((dt, o, h, l, c))
    if not by_date: raise ValueError("no realtime rows")
    date = max(by_date); day = by_date[date]
    prev_close = day[0][1] if (day[0][0].hour, day[0][0].minute) == (9, 0) else None
    buckets = {}
    for dt, o, h, l, c in day:
        if (dt.hour, dt.minute) == (9, 0): continue
        key = dt.strftime("%H:") + f"{dt.minute//5*5:02d}"
        b = buckets.setdefault(key, {"t": key, "open": round(o,2), "high": round(h,2),
                                      "low": round(l,2), "close": round(c,2), "volume": None})
        b["high"] = max(b["high"], round(h,2)); b["low"] = min(b["low"], round(l,2)); b["close"] = round(c,2)
    points = [buckets[k] for k in sorted(buckets)]
    last_ts = day[-1][0].timestamp()
    return {"date": date, "prevClose": round(prev_close,2) if prev_close else None,
            "points": points,
            "updatedAt": day[-1][0].strftime("%Y-%m-%d %H:%M:%S"),
            "delayMinutes": max(0, round((datetime.now(timezone.utc).timestamp()-last_ts)/60)),
            "note": "盤中每 30 秒自動更新，行情延遲約 1 分鐘內"}


def _existing():
    try:
        with open(OUT, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}

def _is_newer(out, old):
    """新資料日期/最後時間不得比既有舊（來源偶回舊快照時不倒退）。"""
    if not old.get("date"):
        return True
    if (out.get("date") or "") != old["date"]:
        return (out.get("date") or "") > old["date"]
    return (out.get("updatedAt") or "") >= (old.get("updatedAt") or "")

def main():
    try:
        out = fetch_realtime()
        if not _is_newer(out, _existing()):
            print("[warn] 即時分時比既有舊，保留既有檔案", file=sys.stderr)
            return 0
        os.makedirs(DATA_DIR, exist_ok=True)
        with open(OUT, "w", encoding="utf-8") as f:
            json.dump(out, f, ensure_ascii=False)
        print(f"[ok] 即時分時 {out['date']} 共 {len(out['points'])} 點，最後 {out['points'][-1]}，更新 {out['updatedAt']}，延遲 {out['delayMinutes']} 分鐘")
        return 0
    except Exception as e:
        print(f"[warn] 即時來源失敗，退回延遲來源：{e}", file=sys.stderr)
    try:
        payload = fetch_yahoo()
        result = payload["chart"]["result"][0]
        meta = result["meta"]
        stamps = result.get("timestamp") or []
        quote = result["indicators"]["quote"][0]
        closes = quote.get("close") or []
        opens = quote.get("open") or []
        highs = quote.get("high") or []
        lows = quote.get("low") or []
        volumes = quote.get("volume") or []
    except Exception as e:
        print(f"[warn] 分時抓取失敗，保留既有檔案：{e}", file=sys.stderr)
        return 0  # 不讓排程失敗；前端顯示既有最近交易日

    points_by_date = {}
    for i, ts in enumerate(stamps):
        c = closes[i] if i < len(closes) else None
        if c is None:
            continue
        dt = datetime.fromtimestamp(ts, TAIPEI)
        if dt.hour < 9 or dt.hour > 14:
            continue
        def val(arr):
            v = arr[i] if i < len(arr) else None
            return round(float(v), 2) if v is not None else None
        points_by_date.setdefault(dt.strftime("%Y-%m-%d"), []).append({
            "t": dt.strftime("%H:%M"),
            "open": val(opens), "high": val(highs), "low": val(lows),
            "close": round(float(c), 2),
            "volume": volumes[i] if i < len(volumes) else None,
        })
    if not points_by_date:
        print("[warn] 分時無資料點，保留既有檔案", file=sys.stderr)
        return 0

    date = max(points_by_date)
    points = points_by_date[date]
    prev_close = meta.get("chartPreviousClose") or meta.get("previousClose")
    # chartPreviousClose 是 range 起點前收盤；用前一交易日最後一點校正
    earlier = [d for d in sorted(points_by_date) if d < date]
    if earlier and points_by_date[earlier[-1]]:
        prev_close = points_by_date[earlier[-1]][-1]["close"]
    # 以站上日線收盤校正昨收（分時最後一點非收盤競價價）
    try:
        with open(os.path.join(DATA_DIR, "market.json"), encoding="utf-8") as f:
            series = json.load(f).get("taiexSeries") or []
        prior = [x for x in series if x.get("date", "") < date and x.get("close")]
        if prior:
            prev_close = prior[-1]["close"]
    except Exception:
        pass

    market_time = meta.get("regularMarketTime")
    updated = (datetime.fromtimestamp(market_time, TAIPEI).strftime("%Y-%m-%d %H:%M")
               if market_time else datetime.now(TAIPEI).strftime("%Y-%m-%d %H:%M"))
    delay = None
    if market_time:
        delay = max(0, round((datetime.now(timezone.utc).timestamp() - market_time) / 60))
    out = {
        "date": date,
        "prevClose": round(float(prev_close), 2) if prev_close else None,
        "points": points,
        "updatedAt": updated,
        "delayMinutes": delay,
        "note": "盤中每 5 分鐘自動更新，行情延遲以 delayMinutes 為準",
    }
    if not _is_newer(out, _existing()):
        print("[warn] 延遲分時比既有舊，保留既有檔案", file=sys.stderr)
        return 0
    os.makedirs(DATA_DIR, exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False)
    print(f"[ok] 分時 {date} 共 {len(points)} 點，最後 {points[-1]}，更新 {updated}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
