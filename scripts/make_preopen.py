#!/usr/bin/env python3
"""每日開盤前重點：抓隔夜美股收盤，產生 data/preopen.json。

由 .github/workflows/preopen.yml 在台北平日清晨（美股收盤後、台股開盤前）
每 15 分鐘跑一輪；單一指數抓取失敗時保留上一版該指數數值（前端以日期
標示，不冒充最新），全部失敗也不覆寫舊檔。
台指期夜盤由前端即時抓取、昨日籌碼與今日關注讀既有 market/digest 資料，
不在此重複產生。

2026-12-29 gw 修復（Chia 07:16 截圖美股停在 12/23「沒更新」）：
根因是 Stooq 自 2026 年中起對腳本請求回 JavaScript 驗證頁（HTTP 200
HTML、不是 CSV），舊解析器靜默得到空資料；Nasdaq 備援標頭不足又逾時，
兩路全滅卻只印「未抓到」，preopen.json 的 generatedAt 照樣更新、
數值停在 12/23，前端還拿舊值算「隔夜美股平均」。
修復：多來源並行、取日期最新者（Nasdaq 官方 API 完整標頭＋cookie 暖機、
FRED 官方 CSV、Cboe 延遲行情 JSON、Stooq 最後且驗證 CSV 表頭/偵測驗證頁），
每路失敗印明原因供 Actions log 稽核，輸出每檔標 source；
不繞過任何驗證頁、不使用鉅亨/Yahoo。
2026-12-29 hg：那斯達克/費半仍停 12/23（Nasdaq/FRED 在 Actions 逾時、
Cboe 無代號、Stooq 驗證頁）。新增 CNBC 公開報價 API（.IXIC/.SOX 等，
實測 12/28 收盤可抓）；只接受台北今日之前的日期，避免把今晚美股
盤中價冒充隔夜收盤。
"""
import concurrent.futures
import http.cookiejar
import json
import os
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "preopen.json")
TAIPEI = ZoneInfo("Asia/Taipei")
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/126.0 Safari/537.36")

# (symbol, name, nasdaq_sym, assetclass, fred_id, cboe_sym, stooq_sym,
#  cboe_quote_sym, cboe_quote_scale)；_DJX 為道瓊/100，乘回原尺度。
# 那斯達克綜合與費半在 Cboe 無可用即時代號（_IXIC 403、_SOX 停舊日），
# 分別靠 Nasdaq/FRED 與 Nasdaq，不拿 NDX/SOXX 等不同指數冒充。
# FRED 官方日線：DJIA/SP500/NASDAQCOM/VIXCLS（費半與 TSM 無 FRED 日線）。
# Cboe 延遲行情歷史 JSON：指數加底線前綴、個股直接代號。
SYMBOLS = [
    ("^DJI", "道瓊工業", "DJI", "index", "DJIA", "_DJI", "^dji", "_DJX", 100),
    ("^GSPC", "S&P 500", "SPX", "index", "SP500", "_SPX", "^spx", "_SPX", 1),
    ("^IXIC", "那斯達克", "COMP", "index", "NASDAQCOM", "_IXIC", "^ndq", None, 1),
    ("^SOX", "費城半導體", "SOX", "index", None, "_SOX", "^sox", None, 1),
    ("TSM", "台積電 ADR", "TSM", "stocks", None, "TSM", "tsm.us", "TSM", 1),
    ("^VIX", "VIX 恐慌指數", "VIX", "index", "VIXCLS", "_VIX", "^vix", "_VIX", 1),
]


CNBC_SYM = {"^DJI": ".DJI", "^GSPC": ".SPX", "^IXIC": ".IXIC",
            "^SOX": ".SOX", "TSM": "TSM", "^VIX": ".VIX"}


def _cnbc_daily(symbol):
    """CNBC 公開報價 API：last/change/last_time。前收=last-change。
    日期須為台北今日之前（隔夜已收盤），今晚盤中值不收。"""
    sym = CNBC_SYM[symbol]
    url = ("https://quote.cnbc.com/quote-html-webservice/restQuote/"
           "symbolType/symbol?symbols=" + urllib.parse.quote(sym)
           + "&requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1"
             "&output=json")
    data = json.loads(_get(url, headers={"Accept": "application/json",
                                         "Referer": "https://www.cnbc.com/"},
                           timeout=15))
    rows = (data.get("FormattedQuoteResult") or {}).get("FormattedQuote") or []
    if not rows:
        raise RuntimeError("empty")
    q = rows[0]
    dt = str(q.get("last_time") or "")[:10]
    today = datetime.now(TAIPEI).date().isoformat()
    if not dt or dt >= today:
        raise RuntimeError(f"日期 {dt} 非隔夜收盤，不收")
    close = float(str(q["last"]).replace(",", ""))
    change = float(str(q["change"]).replace(",", ""))
    if not close or close - change <= 0:
        raise RuntimeError(f"欄位不全 {close} {change}")
    return [("", close - change), (dt, close)]


def _get(url, headers=None, opener=None, timeout=20):
    req = urllib.request.Request(url, headers={"User-Agent": UA, **(headers or {})})
    open_fn = opener.open if opener else urllib.request.urlopen
    with open_fn(req, timeout=timeout) as r:
        return r.read().decode("utf-8", "replace")


def _clean(rows):
    """[(date, close)] 去重排序、剔除未來日期，只留最後 10 根。"""
    today = datetime.now(TAIPEI).date().isoformat()
    by = {}
    for d, c in rows:
        if d and c and d <= today:
            by[d] = c
    return sorted(by.items())[-10:]


def _nasdaq_daily(sym, asset):
    """Nasdaq 官方歷史 API。先暖機拿 cookie、帶完整標頭，失敗重試一次。"""
    frm = (date.today() - timedelta(days=21)).strftime("%Y-%m-%d")
    url = (f"https://api.nasdaq.com/api/quote/{sym}/historical"
           f"?assetclass={asset}&fromdate={frm}&limit=9999")
    headers = {"Accept": "application/json, text/plain, */*",
               "Accept-Language": "en-US,en;q=0.9",
               "Referer": "https://www.nasdaq.com/",
               "Origin": "https://www.nasdaq.com"}
    last_err = None
    for _ in range(2):
        try:
            jar = http.cookiejar.CookieJar()
            opener = urllib.request.build_opener(
                urllib.request.HTTPCookieProcessor(jar))
            try:
                _get("https://www.nasdaq.com/", headers=headers,
                     opener=opener, timeout=12)
            except Exception:
                pass  # 暖機失敗仍直接打 API
            data = json.loads(_get(url, headers=headers, opener=opener))
            rows = (((data.get("data") or {}).get("tradesTable") or {})
                    .get("rows") or [])
            out = []
            for row in rows:
                try:
                    m, d, y = str(row["date"]).split("/")
                    out.append((f"{y}-{int(m):02d}-{int(d):02d}",
                                float(str(row["close"]).replace(",", ""))))
                except (KeyError, ValueError):
                    continue
            if len(out) >= 2:
                return _clean(out)
            last_err = f"rows={len(out)}"
        except Exception as e:  # noqa: BLE001 - 印明原因供稽核
            last_err = f"{type(e).__name__}: {e}"
    raise RuntimeError(last_err or "empty")


def _fred_daily(series):
    """FRED 官方 fredgraph CSV（免金鑰）：observation_date,<series>。"""
    frm = (date.today() - timedelta(days=30)).strftime("%Y-%m-%d")
    text = _get(f"https://fred.stlouisfed.org/graph/fredgraph.csv"
                f"?id={series}&cosd={frm}")
    lines = text.strip().splitlines()
    if not lines or "observation_date" not in lines[0]:
        raise RuntimeError(f"非 CSV 回應：{text[:80]!r}")
    out = []
    for line in lines[1:]:
        parts = line.split(",")
        if len(parts) >= 2:
            try:
                out.append((parts[0].strip(), float(parts[1])))
            except ValueError:
                continue  # 休市日為 "."
    if len(out) < 2:
        raise RuntimeError(f"rows={len(out)}")
    return _clean(out)


def _cboe_daily(sym):
    """Cboe 延遲行情歷史 JSON，遞迴找含 date/close 的列。"""
    url = ("https://cdn.cboe.com/api/global/delayed_quotes/charts/"
           f"historical/{urllib.parse.quote(sym)}.json")
    import time as _time
    last_err = None
    for attempt in range(3):  # Cboe CDN 間歇 403，重試
        try:
            data = json.loads(_get(url, headers={
                "Accept": "application/json",
                "Referer": "https://www.cboe.com/"}))
            break
        except Exception as e:  # noqa: BLE001
            last_err = e
            _time.sleep(1.5 * (attempt + 1))
    else:
        raise RuntimeError(str(last_err))
    found = []

    def walk(node):
        if isinstance(node, dict):
            d = node.get("date") or node.get("trade_date") or node.get("timestamp")
            c = node.get("close")
            if d and c is not None:
                try:
                    found.append((str(d)[:10], float(str(c).replace(",", ""))))
                except ValueError:
                    pass
            for v in node.values():
                walk(v)
        elif isinstance(node, list):
            for v in node:
                walk(v)

    walk(data)
    out = _clean(found)
    if len(out) < 2:
        raise RuntimeError(f"rows={len(out)}")
    return out


def _cboe_quote(sym, scale=1):
    """Cboe 延遲報價：close/prev_day_close/last_trade_time。
    歷史圖表檔常落後數日，報價端點收盤後即有當日值（實測 12/28）。
    回傳 [("", prev), (trade_date, close)]，前一根日期不編造。"""
    import time as _time
    url = ("https://cdn.cboe.com/api/global/delayed_quotes/quotes/"
           f"{urllib.parse.quote(sym)}.json")
    last_err = None
    for attempt in range(3):
        try:
            data = json.loads(_get(url, headers={
                "Accept": "application/json",
                "Referer": "https://www.cboe.com/"}))
            d = data.get("data") or {}
            close = float(d["close"]) * scale
            prev = float(d["prev_day_close"]) * scale
            trade_date = str(d.get("last_trade_time") or "")[:10]
            if not trade_date or not prev or not close:
                raise RuntimeError(f"欄位不全 {trade_date} {close} {prev}")
            return [("", prev), (trade_date, close)]
        except Exception as e:  # noqa: BLE001
            last_err = e
            _time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(str(last_err))


def _stooq_daily(sym):
    """Stooq 日線 CSV。2026 年中起腳本請求多半拿到 JS 驗證頁：
    驗證表頭、偵測驗證頁並明講，不繞過。"""
    text = _get(f"https://stooq.com/q/d/l/?s={urllib.parse.quote(sym)}&i=d")
    lines = text.strip().splitlines()
    if not lines or not lines[0].startswith("Date,"):
        raise RuntimeError("回應非 CSV（疑似 JS 驗證頁，不繞過）")
    out = []
    for line in lines[1:]:
        parts = line.split(",")
        if len(parts) >= 5:
            try:
                out.append((parts[0], float(parts[4])))
            except ValueError:
                continue
    if len(out) < 2:
        raise RuntimeError(f"rows={len(out)}")
    return _clean(out)


def fetch_index(spec):
    """四路並行、取日期最新者（同日依 Nasdaq>Cboe>FRED>Stooq）。
    回傳 ({date, close, change, changePct, source} | None, [失敗原因])。"""
    (symbol, _name, nasdaq_sym, asset, fred_id, cboe_sym, stooq_sym,
     cboe_q, cboe_scale) = spec
    jobs = [("CNBC", lambda: _cnbc_daily(symbol)),
            ("Nasdaq", lambda: _nasdaq_daily(nasdaq_sym, asset)),
            ("Cboe", lambda: _cboe_daily(cboe_sym))]
    if cboe_q:
        jobs.append(("Cboe報價", lambda: _cboe_quote(cboe_q, cboe_scale)))
    if fred_id:
        jobs.append(("FRED", lambda: _fred_daily(fred_id)))
    jobs.append(("Stooq", lambda: _stooq_daily(stooq_sym)))
    prio = {name: i for i, (name, _) in enumerate(jobs)}
    results, fails = [], []
    with concurrent.futures.ThreadPoolExecutor(max_workers=len(jobs)) as ex:
        futs = {ex.submit(fn): name for name, fn in jobs}
        for fut in concurrent.futures.as_completed(futs):
            name = futs[fut]
            try:
                rows = fut.result()
                if len(rows) >= 2 and rows[-2][1]:
                    results.append((rows[-1][0], -prio[name], name, rows))
            except Exception as e:  # noqa: BLE001
                fails.append(f"{name}: {e}")
    if not results:
        print(f"[warn] {symbol} 各路全失敗：{'；'.join(fails)}")
        return None, fails
    results.sort()
    _d, _p, source, rows = results[-1]
    (prev_date, prev), (dt, close) = rows[-2], rows[-1]
    print(f"{symbol} 來源 {source} {dt}（前一根 {prev_date}）"
          + (f"；失敗路：{'；'.join(fails)}" if fails else ""))
    return ({"date": dt, "close": round(close, 2),
             "change": round(close - prev, 2),
             "changePct": round((close - prev) / prev * 100, 2),
             "source": source}, fails)


def main():
    old = {}
    try:
        with open(OUT, encoding="utf-8") as f:
            old = {x["symbol"]: x for x in json.load(f).get("us", [])}
    except Exception:
        old = {}

    us, errors = [], []
    with concurrent.futures.ThreadPoolExecutor(max_workers=len(SYMBOLS)) as ex:
        fetched = list(ex.map(fetch_index, SYMBOLS))
    for spec, (got, fails) in zip(SYMBOLS, fetched):
        symbol, name = spec[0], spec[1]
        if got and symbol in old and (got.get("date") or "") < (old[symbol].get("date") or ""):
            errors.append(f"{name} 本輪最新 {got['date']} 較舊，保留 {old[symbol].get('date', '')} 數值")
            got = None
        if got:
            us.append({"symbol": symbol, "name": name, **got})
        elif symbol in old:  # 抓不到保留上一版，前端以日期標示
            us.append(old[symbol])
            errors.append(f"{name} 本輪未抓到，保留 {old[symbol].get('date', '')} 數值"
                          + (f"（{'；'.join(fails)}）" if fails else ""))
        else:
            errors.append(f"{name} 未抓到且無舊值（{'；'.join(fails)}）")

    if not us:
        print("美股全部未抓到且無舊檔，不覆寫。")
        return

    newest = max((x.get("date") or "")[:10] for x in us)
    age = (datetime.now(TAIPEI).date()
           - date.fromisoformat(newest)).days if newest else 999
    if age > 4:
        errors.append(f"美股最新資料日 {newest}（距今 {age} 天），尚未更新，"
                      "前端與彙整須標示舊日期、不得稱隔夜")
        print(f"[warn] {errors[-1]}")

    data = {
        "generatedAt": datetime.now(TAIPEI).strftime("%Y-%m-%d %H:%M (Asia/Taipei)"),
        "usDate": newest,
        "us": us,
        "errors": errors,
    }
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    print("preopen.json 已更新：",
          "；".join(f"{x['name']} {x['close']}（{x['changePct']:+.2f}%，{x['date']}"
                    f"{'，' + x['source'] if x.get('source') else ''}）" for x in us))


if __name__ == "__main__":
    main()
