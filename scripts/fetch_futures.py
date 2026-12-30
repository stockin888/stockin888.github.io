#!/usr/bin/env python3
"""台指期：歷史日K（期交所 OpenAPI 每日行情逐日累積）+
當前盤別即時 5 分鐘K（期交所 MIS 行情逐輪累積快照）。

官方公開來源。MIS 無 CORS，前端讀 data/txf_intraday.json，
排程日盤夜盤皆每 5 分鐘更新（夜盤只跑本檔）。抓不到保留既有檔案標日期。

2026-12-25 修復（Chia 截圖：即時K空白、歷史停 12/23）：
- 歷史：OpenAPI 會落後（12/25 仍只到 12/23），舊版回補只補 OpenAPI
  最新日「之前」的缺口，最新日之後到昨天永遠不補。改為每日行情頁
  回補到最近一個已收盤交易日（假日頁無資料自動跳過、未收盤不抓當日，
  避免把前一日資料標成當日）；OpenAPI 失敗也不擋回補。
- 即時：舊版以牆鐘判盤別，夜盤 05:00 後排程（05:03–05:48）抓到日盤
  最終報價就把整晚累積清成 1 根，前端 <2 根顯示「累積中」空白。
  改為只在實際交易時段接受對應盤別報價、非交易時段保留既有累積；
  CTime 無冒號格式（134500）正規化為 HH:MM（舊版產出 "13450"）；
  夜盤跨午夜以交易日為累積鍵，不因 CDate 翻日清盤。

2026-12-30 hp（Chia 19:28 夜盤只取得6/50根、「這不是5分k線」）：
GitHub schedule 夜盤實際約每小時才啟動一輪（15:00/15:58/16:47/
17:34/18:21/19:04），逐輪快照累積必然稀疏。修：日盤每輪以證交所
MIS futures_chart.txt（1分鐘收盤點，實測300根08:46~13:45）回補整段
聚合真5分K；夜盤無官方回補端點（TWSE圖表只到日盤、CMoney即時圖
夜盤空），改 workflow 連續取樣（每分鐘抓報價、每5分鐘commit，
TXF_INTRADAY_ONLY=1 跳過歷史抓取），排程延遲由連續取樣吸收。
每根量改單根口數（cumVolume 存累計供差分）。
"""
import json
import os
import re
import subprocess
import sys
import time
import urllib.request
from datetime import date, datetime, timezone, timedelta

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


def _daily_page_row(day):
    """期交所每日行情頁查單日 TX 一般盤量最大合約；無資料回 None。

    假日查詢頁無 TX 列；未來日期會回前一交易日資料，故呼叫端只查
    已收盤日期，這裡再驗證頁面含查詢日期字串才採用。
    """
    url = ("https://www.taifex.com.tw/cht/3/futDailyMarketReport"
           "?queryType=2&marketCode=0&commodity_id=TX&queryDate="
           + day.strftime("%Y%%2F%m%%2F%d"))
    out = subprocess.run(["curl", "-s", "--http1.1", "--retry", "2",
                          "--max-time", "40", "-A", "Mozilla/5.0", url],
                         capture_output=True, timeout=90)
    html = out.stdout.decode("utf-8", "replace")
    plain = re.sub(r"<script.*?</script>", "", html, flags=re.S)
    plain = re.sub(r"<[^>]+>", "|", plain)
    plain = re.sub(r"\s+", "", plain)
    plain = re.sub(r"\|+", "|", plain)
    if day.strftime("%Y/%m/%d") not in plain:
        return None
    cands = [m.groups() for m in re.finditer(
        r"\|TX\|(\d{6})\|([\d,.-]+)\|([\d,.-]+)\|([\d,.-]+)"
        r"\|([\d,.-]+)\|[^|]*\|[^|]*\|([\d,]+)\|([\d,]+)\|", plain)]
    cands = [c for c in cands if _num(c[4])]
    if not cands:
        return None
    c = max(cands, key=lambda c: _num(c[6]) or 0)
    return {"date": day.isoformat(), "open": _num(c[1]),
            "high": _num(c[2]), "low": _num(c[3]),
            "close": _num(c[4]),
            "volume": int(_num(c[6]) or 0),
            "contract": c[0]}


def fetch_history():
    """期交所 OpenAPI 最新一日 TX 一般盤量最大合約，併入歷史累積；
    再以每日行情頁回補近 14 日缺口（含 OpenAPI 落後的最新日之後）。"""
    merged = {r["date"]: r
              for r in (_load("txf_history.json", {}).get("rows") or [])
              if r.get("date")}
    url = "https://openapi.taifex.com.tw/v1/DailyMarketReportFut"
    try:
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=60) as r:
                rows = json.load(r)
        except Exception:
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
        if not merged or row["date"] >= max(merged):
            merged[row["date"]] = row
    except Exception as e:
        # OpenAPI 失敗/落後不擋回補：每日行情頁仍可補到最近收盤日
        print(f"[warn] 台指期 OpenAPI 失敗，改靠每日行情頁回補：{e}",
              file=sys.stderr)
    # 回補近 14 日缺口：只查已收盤日期（今天 14:00 前不查今天，
    # 避免未收盤/未來日期頁回前一交易日資料被誤標）
    now = datetime.now(TAIPEI)
    last_closed = now.date() if now.hour >= 14 else now.date() - timedelta(days=1)
    for back in range(14):
        day = last_closed - timedelta(days=back)
        iso = day.isoformat()
        if iso in merged or day.weekday() >= 5:
            continue
        try:
            r = _daily_page_row(day)
            if r:
                merged[iso] = r
                print(f"[ok] 台指期歷史回補 {iso} 收{r['close']}")
        except Exception as e:
            print(f"[warn] 台指期歷史回補 {iso} 失敗：{e}", file=sys.stderr)
    if not merged:
        raise ValueError("台指期歷史無任何資料")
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
    last_err = None
    for attempt in range(3):
        try:
            req = urllib.request.Request(
                "https://mis.taifex.com.tw/futures/api/getQuoteList",
                data=body,
                headers={"User-Agent": "Mozilla/5.0",
                         "Content-Type": "application/json",
                         "Referer": "https://mis.taifex.com.tw/futures/"})
            with urllib.request.urlopen(req, timeout=30) as r:
                data = json.load(r)
            return ((data.get("RtData") or {}).get("QuoteList")) or []
        except Exception as e:  # 429 等暫時失敗退避重試
            last_err = e
            if attempt < 2:
                time.sleep(5 * (attempt + 1))
    raise last_err


def _norm_hhmm(ctime):
    """CTime 可能是 134500 / 13:45:00 / 1345，統一回 HH:MM 或 None。"""
    s = re.sub(r"\D", "", str(ctime or ""))
    if len(s) >= 4:
        hh, mm = int(s[:2]), int(s[2:4])
        if 0 <= hh <= 23 and 0 <= mm <= 59:
            return f"{hh:02d}:{mm:02d}"
    return None


def _session_of(now):
    """依台北時間判目前盤別與交易日；非交易時段回 (None, None)。

    日盤 08:45–13:50（收盤後 5 分鐘容許最後一筆）、
    夜盤 15:00–05:00（跨午夜交易日為前一日）。
    05:00–08:45、13:50–15:00 非交易時段：保留既有累積，不接受
    另一盤別的最終報價清盤（2026-12-25 空白根因）。
    """
    mins = now.hour * 60 + now.minute
    if 8 * 60 + 45 <= mins <= 13 * 60 + 50:
        return "日盤", now.date()
    if mins >= 15 * 60:
        return "夜盤", now.date()
    if mins < 5 * 60:
        return "夜盤", now.date() - timedelta(days=1)
    return None, None


def _twse_day_bars(date_str):
    """證交所 MIS futures_chart.txt：台指期日盤1分鐘收盤點（frequency=1，
    實測 2026-12-30 300根 08:46~13:45，t=epoch毫秒、s=該分鐘口數）。
    聚合為5分K：open=首分鐘收盤、high/low=分鐘收盤極值、close=末分鐘
    收盤、volume=口數和。夜盤此檔停在日盤收盤，不可用於夜盤。"""
    url = ("https://mis.twse.com.tw/stock/data/futures_chart.txt?_="
           + str(int(time.time() * 1000)))
    req = urllib.request.Request(url, headers={
        "User-Agent": "Mozilla/5.0",
        "Referer": "https://mis.twse.com.tw/stock/futures"})
    with urllib.request.urlopen(req, timeout=30) as r:
        d = json.load(r)
    info = (d.get("infoArray") or [{}])[0]
    if str(info.get("d") or "") != date_str.replace("-", ""):
        return None
    buckets = {}
    for row in d.get("ohlcArray") or []:
        c, t = _num(row.get("c")), row.get("t")
        if c is None or not str(t).isdigit():
            continue
        dt = datetime.fromtimestamp(int(t) / 1000, TAIPEI)
        if dt.strftime("%Y-%m-%d") != date_str:
            continue
        mins = dt.hour * 60 + dt.minute
        if mins < 8 * 60 + 45 or mins > 13 * 60 + 45:
            continue
        # 1分鐘點時間為該分鐘收盤時刻；5分K以結束時刻標示（08:50含08:46~08:50）
        end = (mins + 4) // 5 * 5
        lab = f"{end // 60:02d}:{end % 60:02d}"
        b = buckets.get(lab)
        vol = int(_num(row.get("s")) or 0)
        if b is None:
            buckets[lab] = {"t": lab, "open": c, "high": c, "low": c,
                            "close": c, "volume": vol}
        else:
            b["high"] = max(b["high"], c)
            b["low"] = min(b["low"], c)
            b["close"] = c
            b["volume"] += vol
    if not buckets:
        return None
    points, cum = [], 0
    for lab in sorted(buckets):
        b = buckets[lab]
        cum += b["volume"]
        b["cumVolume"] = cum
        b["gap"] = False
        points.append(b)
    return points


def fetch_intraday(hist):
    now = datetime.now(TAIPEI)
    session, sess_date = _session_of(now)
    if session is None:
        print("[ok] 台指期非交易時段，保留既有即時累積", file=sys.stderr)
        return
    night = session == "夜盤"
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
    hhmm = _norm_hhmm(q.get("CTime") or q.get("Time")) or now.strftime("%H:%M")
    # 報價時間必須落在目前盤別內，否則是另一盤別的最終報價，不清盤
    qmins = int(hhmm[:2]) * 60 + int(hhmm[3:5])
    in_session = (qmins >= 15 * 60 or qmins < 5 * 60) if night else \
        (8 * 60 + 45 <= qmins <= 13 * 60 + 50)
    if not in_session:
        print(f"[warn] 期交所 MIS 報價時間 {hhmm} 不在{session}，保留既有累積",
              file=sys.stderr)
        return
    cdate = re.sub(r"\D", "", str(q.get("CDate") or q.get("Date") or ""))
    if len(cdate) == 8:
        try:
            qdate = date(int(cdate[:4]), int(cdate[4:6]), int(cdate[6:8]))
            if abs((qdate - sess_date).days) > 1:
                print(f"[warn] 期交所 MIS 報價日期 {qdate} 與交易日 "
                      f"{sess_date} 差異過大，保留既有累積", file=sys.stderr)
                return
        except ValueError:
            pass
    date_str = sess_date.isoformat()
    old = _load("txf_intraday.json", {})
    if old.get("date") != date_str or old.get("session") != session:
        old = {"date": date_str, "session": session, "points": []}
    # 修復舊版無冒號時間（13450）並去重排序
    fixed = {}
    for p in old.get("points") or []:
        t = _norm_hhmm(p.get("t"))
        if t and _num(p.get("close")):
            p = dict(p, t=t)
            fixed[t] = p
    points = [fixed[k] for k in sorted(fixed)]
    if not night:
        try:
            bars = _twse_day_bars(date_str)
        except Exception as e:
            bars = None
            print(f"[warn] 證交所台指期日盤回補失敗：{e}", file=sys.stderr)
        if bars and len(bars) >= len(points):
            points = bars
            old["note"] = "證交所MIS台指期1分鐘收盤點聚合5分K（futures_chart）"
    old["points"] = points
    bucket = hhmm[:3] + f"{int(hhmm[3:5]) // 5 * 5:02d}"
    vol = int(_num(q.get("CTotalVolume") or q.get("TotalVolume")) or 0)
    # 夜盤跨午夜排序：00:xx 排在 23:xx 之後
    def _ord(t):
        m = int(t[:2]) * 60 + int(t[3:5])
        return m + 24 * 60 if night and m < 5 * 60 else m
    if points and points[-1]["t"] == bucket:
        b = points[-1]
        b["high"] = max(b["high"], price)
        b["low"] = min(b["low"], price)
        b["close"] = price
        prev_cum = points[-2].get("cumVolume") if len(points) > 1 else 0
        if prev_cum is None:
            prev_cum = points[-2].get("volume") or 0
        b["volume"] = max(0, vol - int(prev_cum or 0))
        b["cumVolume"] = vol
    elif not points or _ord(points[-1]["t"]) < _ord(bucket):
        sess_start = 15 * 60 if night else 8 * 60 + 45
        gap = (_ord(bucket) - _ord(points[-1]["t"]) > 5) if points else \
            (_ord(bucket) - sess_start > 5)
        # 連續取樣下新根 open=前根 close；缺口後第一根 open=當下價，
        # 不跨未知時段畫巨大實體（前端一律畫K棒，不畫點線）
        prev = price if gap or not points else points[-1]["close"]
        prev_cum = points[-1].get("cumVolume") if points else 0
        if prev_cum is None:
            prev_cum = points[-1].get("volume") or 0
        points.append({"t": bucket, "open": prev,
                       "high": max(prev, price), "low": min(prev, price),
                       "close": price,
                       "volume": max(0, vol - int(prev_cum or 0)),
                       "cumVolume": vol, "gap": gap,
                       "ts": int(now.timestamp())})
    else:
        print(f"[warn] 期交所 MIS 報價 {bucket} 早於既有累積 "
              f"{points[-1]['t']}，略過不清盤", file=sys.stderr)
        return
    if ref is None:
        for r in hist or []:
            if r["date"] < date_str or (night and r["date"] == date_str):
                ref = r["close"]
    old["prevClose"] = ref
    old["updatedAt"] = now.strftime("%Y-%m-%d %H:%M:%S")
    old["delayMinutes"] = 0
    _save("txf_intraday.json", old)
    print(f"[ok] 台指期{session} {date_str} {points[0]['t']}~{points[-1]['t']} "
          f"共{len(points)}根 最後{price} 參考{ref}")


def main():
    hist = []
    if os.environ.get("TXF_INTRADAY_ONLY") == "1":
        # 夜盤連續取樣每分鐘一輪：跳過歷史抓取，只更新即時K
        hist = _load("txf_history.json", {}).get("rows") or []
        try:
            fetch_intraday(hist)
        except Exception as e:
            print(f"[warn] 即時失敗保留既有：{e}", file=sys.stderr)
        return 0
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
