#!/usr/bin/env python3
"""每日開盤前重點：抓隔夜美股收盤，產生 data/preopen.json。

由 .github/workflows/preopen.yml 在台北平日清晨（美股收盤後、台股開盤前）
每 15 分鐘跑一輪；單一指數抓取失敗時保留上一版該指數數值（前端以日期
標示，不冒充最新），全部失敗也不覆寫舊檔。
台指期夜盤由前端即時抓取、昨日籌碼與今日關注讀既有 market/digest 資料，
不在此重複產生。
"""
import json
import os
import urllib.parse
import urllib.request
from datetime import datetime
from zoneinfo import ZoneInfo

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "preopen.json")
TAIPEI = ZoneInfo("Asia/Taipei")

# 公開來源：Stooq 日線 CSV（主）＋ Nasdaq 官方 API（備援）。
# 兩者皆免金鑰；抓不到保留上一版數值並標日期，不編造。
SYMBOLS = [
    ("^DJI", "道瓊工業", "^dji", "DJI", "index"),
    ("^GSPC", "S&P 500", "^spx", "SPX", "index"),
    ("^IXIC", "那斯達克", "^ndq", "COMP", "index"),
    ("^SOX", "費城半導體", "^sox", "SOX", "index"),
    ("TSM", "台積電 ADR", "tsm.us", "TSM", "stocks"),
    ("^VIX", "VIX 恐慌指數", "^vix", "VIX", "index"),
]


def _get_text(url):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=25) as r:
        return r.read().decode("utf-8", "replace")


def _stooq_daily(sym):
    """Stooq 日線 CSV -> [(date, close), ...]，失敗回 []。"""
    try:
        text = _get_text(f"https://stooq.com/q/d/l/?s={urllib.parse.quote(sym)}&i=d")
    except Exception:
        return []
    out = []
    for line in text.strip().splitlines()[1:]:
        parts = line.split(",")
        if len(parts) >= 5:
            try:
                out.append((parts[0], float(parts[4])))
            except ValueError:
                continue
    return out[-10:]


def _nasdaq_daily(sym, asset):
    """Nasdaq 官方歷史 API -> [(date, close), ...]，失敗回 []。"""
    import json as _json
    from datetime import date as _date, timedelta as _td
    frm = (_date.today() - _td(days=14)).strftime("%Y-%m-%d")
    url = (f"https://api.nasdaq.com/api/quote/{sym}/historical"
           f"?assetclass={asset}&fromdate={frm}&limit=9999")
    try:
        req = urllib.request.Request(url, headers={
            "User-Agent": "Mozilla/5.0", "Accept": "application/json"})
        with urllib.request.urlopen(req, timeout=25) as r:
            data = _json.load(r)
        rows = (((data.get("data") or {}).get("tradesTable") or {})
                .get("rows") or [])
        out = []
        for row in rows:
            try:
                m, d, y = str(row["date"]).split("/")
                out.append((f"{y}-{m}-{d}",
                            float(str(row["close"]).replace(",", ""))))
            except (KeyError, ValueError):
                continue
        return sorted(out)[-10:]
    except Exception:
        return []


def fetch_index(symbol, stooq_sym, nasdaq_sym, asset):
    """回傳 {date, close, change, changePct}（最後一根日K vs 前一根），失敗回 None。"""
    rows = _stooq_daily(stooq_sym) or _nasdaq_daily(nasdaq_sym, asset)
    if len(rows) < 2:
        print(f"{symbol} 公開來源未抓到")
        return None
    (prev_date, prev), (date, close) = rows[-2], rows[-1]
    if not prev:
        return None
    return {"date": date, "close": round(close, 2),
            "change": round(close - prev, 2),
            "changePct": round((close - prev) / prev * 100, 2)}


def main():
    old = {}
    try:
        with open(OUT, encoding="utf-8") as f:
            old = {x["symbol"]: x for x in json.load(f).get("us", [])}
    except Exception:
        old = {}

    us, errors = [], []
    for symbol, name, stooq_sym, nasdaq_sym, asset in SYMBOLS:
        got = fetch_index(symbol, stooq_sym, nasdaq_sym, asset)
        if got and symbol in old and (got.get("date") or "") < (old[symbol].get("date") or ""):
            got = None  # 來源回舊快照，不倒退
            errors.append(f"{name} 本輪資料較舊，保留 {old[symbol].get('date', '')} 數值")
        if got:
            us.append({"symbol": symbol, "name": name, **got})
        elif symbol in old:  # 抓不到保留上一版，前端以日期標示
            us.append(old[symbol])
            errors.append(f"{name} 本輪未抓到，保留 {old[symbol].get('date', '')} 數值")
        else:
            errors.append(f"{name} 未抓到且無舊值")

    if not us:
        print("美股全部未抓到且無舊檔，不覆寫。")
        return

    data = {
        "generatedAt": datetime.now(TAIPEI).strftime("%Y-%m-%d %H:%M (Asia/Taipei)"),
        "us": us,
        "errors": errors,
    }
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    print("preopen.json 已更新：",
          "；".join(f"{x['name']} {x['close']}（{x['changePct']:+.2f}%，{x['date']}）" for x in us))


if __name__ == "__main__":
    main()
