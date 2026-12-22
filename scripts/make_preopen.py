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

SYMBOLS = [
    ("^DJI", "道瓊工業"),
    ("^GSPC", "S&P 500"),
    ("^IXIC", "那斯達克"),
    ("^SOX", "費城半導體"),
    ("TSM", "台積電 ADR"),
    ("^VIX", "VIX 恐慌指數"),
]


def fetch_index(symbol):
    """回傳 {date, close, change, changePct}（最後一根日K vs 前一根），失敗回 None。"""
    for host in ("query1", "query2"):
        url = (f"https://{host}.finance.yahoo.com/v8/finance/chart/"
               f"{urllib.parse.quote(symbol)}?range=5d&interval=15m&includePrePost=true")
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                payload = json.load(r)
            result = payload["chart"]["result"][0]
            meta = result["meta"]
            tz = ZoneInfo(meta.get("exchangeTimezoneName") or "America/New_York")
            close = meta.get("regularMarketPrice")
            prev = meta.get("previousClose")
            ts = meta.get("regularMarketTime")
            if not prev:  # previousClose 缺值時用日K前一根收盤
                stamps = result.get("timestamp") or []
                closes = (result.get("indicators", {}).get("quote", [{}])[0]
                          .get("close") or [])
                days = {}
                for t0, c0 in zip(stamps, closes):
                    if c0 is not None:
                        days[datetime.fromtimestamp(t0, tz).strftime("%Y-%m-%d")] = c0
                today = datetime.fromtimestamp(ts, tz).strftime("%Y-%m-%d") if ts else ""
                prior = [v for k, v in sorted(days.items()) if k < today]
                prev = prior[-1] if prior else None
            if close is None or not prev or not ts:
                continue
            return {
                "date": datetime.fromtimestamp(ts, tz).strftime("%Y-%m-%d %H:%M"),
                "close": round(close, 2),
                "change": round(close - prev, 2),
                "changePct": round((close - prev) / prev * 100, 2),
            }
        except Exception as e:  # 換下一個 host 再試
            print(f"{symbol} {host} 失敗：{e}")
    return None


def main():
    old = {}
    try:
        with open(OUT, encoding="utf-8") as f:
            old = {x["symbol"]: x for x in json.load(f).get("us", [])}
    except Exception:
        old = {}

    us, errors = [], []
    for symbol, name in SYMBOLS:
        got = fetch_index(symbol)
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
