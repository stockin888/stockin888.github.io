#!/usr/bin/env python3
"""台指期：歷史日K（期交所 OpenAPI 每日行情逐日累積）+
當前盤別即時 5 分鐘K（期交所 MIS 行情逐輪累積快照）。

官方公開來源。MIS 無 CORS，前端讀 data/txf_intraday.json，
排程盤中每 5 分鐘、夜盤每 15 分鐘更新。抓不到保留既有檔案標日期。
"""
import json
import os
import sys
import urllib.request
from datetime import datetime, timezone, timedelta

TAIPEI = timezone(timedelta(hours=8))
DATA = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data")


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
        return float(str(v).replace(",", ""))
    except (TypeError, ValueError):
        return None


def fetch_history():
    """期交所 OpenAPI 最新一日 TX 一般盤量最大合約，併入歷史累積。"""
    url = "https://openapi.taifex.com.tw/v1/DailyMarketReportFut"
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=60) as r:
            rows = json.load(r)
    except Exception:
        import subprocess
        out = subprocess.run(["curl", "-s", "--http1.1", "--retry", "3",
                              "--max-time", "90", "-A", "Mozilla/5.0", url],
                             capture_output=True, timeout=120)
        rows = json.loads(out.stdout.decode("utf-8", "replace"))
    tx = [x for x in rows if x.get("Contract") == "TX"
          and x.get("TradingSession") == "一般"
          and len(str(x.get("ContractMonth(Week)"))) == 6
          and _num(x.get("Last"))]
    if not tx:
        raise ValueError("OpenAPI 無 TX 一般盤資料")
    best = max(tx, key=lambda x: _num(x.get("Volume")) or 0)
    d = str(best["Date"])
    row = {"date": f"{d[:4]}-{d[4:6]}-{d[6:8]}",
           "open": _num(best.get("Open")), "high": _num(best.get("High")),
           "low": _num(best.get("Low")), "close": _num(best.get("Last")),
           "volume": int(_num(best.get("Volume")) or 0),
           "contract": best.get("ContractMonth(Week)")}
    old = _load("txf_history.json", {}).get("rows") or []
    merged = {r["date"]: r for r in old if r.get("date")}
    # OpenAPI 只有最新一日：近 14 日缺口以期交所每日行情頁回補
    import re as _re
    from datetime import date as _date, timedelta as _td
    for back in range(1, 15):
        day = _date.fromisoformat(row["date"]) - _td(days=back)
        iso = day.isoformat()
        if iso in merged or day.weekday() >= 5:
            continue
        try:
            url = ("https://www.taifex.com.tw/cht/3/futDailyMarketReport"
                   "?queryType=2&marketCode=0&commodity_id=TX&queryDate="
                   + day.strftime("%Y%%2F%m%%2F%d"))
            import subprocess
            out = subprocess.run(["curl", "-s", "--http1.1", "--retry", "2",
                                  "--max-time", "40", "-A", "Mozilla/5.0", url],
                                 capture_output=True, timeout=90)
            html = out.stdout.decode("utf-8", "replace")
            plain = _re.sub(r"<script.*?</script>", "", html, flags=_re.S)
            plain = _re.sub(r"<[^>]+>", "|", plain)
            plain = _re.sub(r"\s+", "", plain)
            plain = _re.sub(r"\|+", "|", plain)
            cands = []
            for m in _re.finditer(
                    r"\|TX\|(\d{6})\|([\d,.-]+)\|([\d,.-]+)\|([\d,.-]+)"
                    r"\|([\d,.-]+)\|[^|]*\|[^|]*\|([\d,]+)\|([\d,]+)\|",
                    plain):
                cands.append(m.groups())
            cands = [c for c in cands if _num(c[4])]
            if cands:
                c = max(cands, key=lambda c: _num(c[6]) or 0)
                merged[iso] = {"date": iso, "open": _num(c[1]),
                               "high": _num(c[2]), "low": _num(c[3]),
                               "close": _num(c[4]),
                               "volume": int(_num(c[6]) or 0),
                               "contract": c[0]}
        except Exception as e:
            print(f"[warn] 台指期歷史回補 {iso} 失敗：{e}", file=sys.stderr)
    if not merged or row["date"] >= max(merged):
        merged[row["date"]] = row
    out_rows = [merged[k] for k in sorted(merged)][-560:]
    _save("txf_history.json",
          {"rows": out_rows,
           "updatedAt": datetime.now(TAIPEI).strftime("%Y-%m-%d %H:%M")})
    print(f"[ok] 台指期歷史 {out_rows[0]['date']}~{out_rows[-1]['date']} "
          f"共{len(out_rows)}日 近月{out_rows[-1].get('contract')} "
          f"收{out_rows[-1]['close']}")
    return out_rows


def _mis_quote(market_type):
    body = json.dumps({
        "MarketType": market_type, "SymbolType": "F", "KindID": "1",
        "CID": "TXF", "ExpireMonth": "", "RowSize": "全部",
        "PageNo": "", "SortColumn": "", "AscDesc": "A"}).encode()
    req = urllib.request.Request(
        "https://mis.taifex.com.tw/futures/api/getQuoteList", data=body,
        headers={"User-Agent": "Mozilla/5.0",
                 "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        data = json.load(r)
    return ((data.get("RtData") or {}).get("QuoteList")) or []


def fetch_intraday(hist):
    now = datetime.now(TAIPEI)
    night = now.hour >= 15 or now.hour < 5
    quotes = []
    for mt in (["1", "0"] if night else ["0", "1"]):
        try:
            quotes = _mis_quote(mt)
        except Exception as e:
            print(f"[warn] 期交所 MIS MarketType={mt} 失敗：{e}",
                  file=sys.stderr)
        if quotes:
            break
    tx = [q for q in quotes
          if str(q.get("SymbolID") or "").startswith("TXF")
          and _num(q.get("CLastPrice") or q.get("LastPrice"))]
    if not tx:
        print("[warn] 期交所 MIS 無 TXF 即時價，保留既有檔案",
              file=sys.stderr)
        return
    q = max(tx, key=lambda x: _num(x.get("CTotalVolume")
                                   or x.get("TotalVolume")) or 0)
    price = _num(q.get("CLastPrice") or q.get("LastPrice"))
    ref = _num(q.get("CRefPrice") or q.get("RefPrice"))
    cdate = str(q.get("CDate") or q.get("Date") or "")
    date = (f"{cdate[:4]}-{cdate[4:6]}-{cdate[6:8]}"
            if len(cdate) == 8 and cdate.isdigit()
            else now.strftime("%Y-%m-%d"))
    ctime = str(q.get("CTime") or q.get("Time") or now.strftime("%H:%M:%S"))
    hhmm = ctime[:5] if len(ctime) >= 5 else now.strftime("%H:%M")
    session = "夜盤" if night else "日盤"
    old = _load("txf_intraday.json", {})
    if old.get("date") != date or old.get("session") != session:
        old = {"date": date, "session": session, "points": []}
    points = old.setdefault("points", [])
    bucket = hhmm[:3] + f"{int(hhmm[3:5]) // 5 * 5:02d}"
    vol = int(_num(q.get("CTotalVolume") or q.get("TotalVolume")) or 0)
    if points and points[-1]["t"] == bucket:
        b = points[-1]
        b["high"] = max(b["high"], price)
        b["low"] = min(b["low"], price)
        b["close"] = price
        b["volume"] = vol
    elif not points or points[-1]["t"] < bucket:
        prev = points[-1]["close"] if points else (
            _num(q.get("COpenPrice") or q.get("OpenPrice")) or price)
        points.append({"t": bucket, "open": prev,
                       "high": max(prev, price), "low": min(prev, price),
                       "close": price, "volume": vol,
                       "ts": int(now.timestamp())})
    if ref is None:
        for r in hist or []:
            if r["date"] < date or (night and r["date"] == date):
                ref = r["close"]
    old["prevClose"] = ref
    old["updatedAt"] = now.strftime("%Y-%m-%d %H:%M:%S")
    old["delayMinutes"] = 0
    _save("txf_intraday.json", old)
    print(f"[ok] 台指期{session} {date} {points[0]['t']}~{points[-1]['t']} "
          f"共{len(points)}根 最後{price} 參考{ref}")


def main():
    hist = []
    try:
        hist = fetch_history()
    except Exception as e:
        print(f"[warn] 歷史失敗保留既有：{e}", file=sys.stderr)
        hist = _load("txf_history.json", {}).get("rows") or []
    try:
        fetch_intraday(hist)
    except Exception as e:
        print(f"[warn] 即時失敗保留既有：{e}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
