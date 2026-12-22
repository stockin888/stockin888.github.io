#!/usr/bin/env python3
"""台指期：歷史日K（近月，量最大合約）+ 當前盤別即時5分鐘K。
歷史來源 FinMind TaiwanFuturesDaily（免費）；即時來源鉅亨 charting（延遲約1分鐘內）。
前端每30秒直接抓即時來源，本腳本為排程備援與歷史更新。"""
import json, os, sys, time, urllib.request
from datetime import datetime, timezone, timedelta, date
TAIPEI = timezone(timedelta(hours=8))
DATA = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data")

def get_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)

def fetch_history():
    start = (date.today() - timedelta(days=560)).isoformat()
    d = get_json(f"https://api.finmindtrade.com/api/v4/data?dataset=TaiwanFuturesDaily&data_id=TX&start_date={start}")
    by = {}
    for r in d.get("data") or []:
        if r.get("trading_session") != "position" or len(str(r.get("contract_date"))) != 6: continue
        if not r.get("close"): continue
        cur = by.get(r["date"])
        if not cur or (r.get("volume") or 0) > (cur.get("volume") or 0): by[r["date"]] = r
    rows = [{"date": k, "open": v["open"], "high": v["max"], "low": v["min"],
             "close": v["close"], "volume": v["volume"], "contract": v["contract_date"]}
            for k, v in sorted(by.items())]
    if len(rows) < 60: raise ValueError(f"history too few {len(rows)}")
    try:
        old_rows = json.load(open(os.path.join(DATA, "txf_history.json"),
                                  encoding="utf-8")).get("rows") or []
    except Exception:
        old_rows = []
    if old_rows and rows[-1]["date"] < old_rows[-1]["date"]:
        raise ValueError(f"history regressed {rows[-1]['date']} < {old_rows[-1]['date']}")
    out = {"rows": rows, "updatedAt": datetime.now(TAIPEI).strftime("%Y-%m-%d %H:%M")}
    with open(os.path.join(DATA, "txf_history.json"), "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False)
    print(f"[ok] 台指期歷史 {rows[0]['date']}~{rows[-1]['date']} 共{len(rows)}日 近月{rows[-1]['contract']} 收{rows[-1]['close']}")
    return rows

def fetch_intraday(hist):
    to = int(time.time()) + 3600
    d = get_json(f"https://ws.api.cnyes.com/ws/api/v1/charting/history?resolution=1&symbol=TWF:TXF:INDEX&from={to-3*86400}&to={to}")["data"]
    rows = sorted((ts, o, h, l, c, v) for ts, o, h, l, c, v in
                  zip(d["t"], d["o"], d["h"], d["l"], d["c"], d.get("v") or [None]*len(d["t"])) if c is not None)
    if not rows: raise ValueError("no intraday rows")
    # 取最後一個連續盤別（間隔>30分鐘切段）
    seg = [rows[-1]]
    for r in reversed(rows[:-1]):
        if seg[0][0] - r[0] > 1800: break
        seg.insert(0, r)
    buckets = {}
    for ts, o, h, l, c, v in seg:
        dt = datetime.fromtimestamp(ts, TAIPEI)
        key = dt.strftime("%H:") + f"{dt.minute//5*5:02d}"
        b = buckets.setdefault(key + dt.strftime("%d"), {"t": key, "open": o, "high": h, "low": l, "close": c, "volume": 0, "ts": ts})
        b["high"] = max(b["high"], h); b["low"] = min(b["low"], l); b["close"] = c; b["ts"] = ts
        if v: b["volume"] += v
    points = sorted(buckets.values(), key=lambda x: x["ts"])
    first = datetime.fromtimestamp(seg[0][0], TAIPEI); last = datetime.fromtimestamp(seg[-1][0], TAIPEI)
    night = first.hour >= 15 or first.hour < 5
    sdate = first.strftime("%Y-%m-%d")
    ref = None
    for r in hist:
        if r["date"] < sdate or (night and r["date"] == sdate): ref = r["close"]
    out = {"date": sdate, "session": "夜盤" if night else "日盤", "prevClose": ref,
           "points": points, "updatedAt": last.strftime("%Y-%m-%d %H:%M:%S"),
           "delayMinutes": max(0, round((time.time() - seg[-1][0]) / 60))}
    try:
        old = json.load(open(os.path.join(DATA, "txf_intraday.json"),
                             encoding="utf-8"))
    except Exception:
        old = {}
    if old.get("updatedAt") and out["updatedAt"] < old["updatedAt"]:
        print("[warn] 台指期即時比既有舊，保留既有檔案", file=sys.stderr)
        return
    with open(os.path.join(DATA, "txf_intraday.json"), "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False)
    print(f"[ok] 台指期{out['session']} {sdate} {points[0]['t']}~{points[-1]['t']} 共{len(points)}根 最後{points[-1]['close']} 參考{ref} 延遲{out['delayMinutes']}分")

def main():
    os.makedirs(DATA, exist_ok=True)
    hist = []
    try: hist = fetch_history()
    except Exception as e:
        print(f"[warn] 歷史失敗保留既有：{e}", file=sys.stderr)
        try: hist = json.load(open(os.path.join(DATA, "txf_history.json"), encoding="utf-8"))["rows"]
        except Exception: pass
    try: fetch_intraday(hist)
    except Exception as e: print(f"[warn] 即時失敗保留既有：{e}", file=sys.stderr)
    return 0

if __name__ == "__main__":
    sys.exit(main())
