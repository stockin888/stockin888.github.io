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
from concurrent.futures import ThreadPoolExecutor, as_completed
import threading
from datetime import datetime, timezone, timedelta

# gm：MIS 對無 cookie 的請求（尤其雲端 IP）常回空 msgArray，先暖機拿 cookie
_JAR = http.cookiejar.CookieJar()
_LOCAL = threading.local()
def _opener():
    # gx：每條線程自己的 opener（共用 cookie jar），避免並行共用 opener 互相干擾
    op = getattr(_LOCAL, "opener", None)
    if op is None:
        op = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(_JAR))
        _LOCAL.opener = op
    return op
_HEADERS = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
            "Referer": "https://mis.twse.com.tw/stock/"}


def _warmup():
    # hn：舊暖機網址 /stock/index.jsp 已回 404（12/30 本地實測），
    # 改 /stock/（200），cookie 才拿得到。
    try:
        req = urllib.request.Request(
            "https://mis.twse.com.tw/stock/", headers=_HEADERS)
        _opener().open(req, timeout=8).read()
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
    with _opener().open(req, timeout=12) as r:
        return json.load(r).get("msgArray") or []


def _iso_date(d):
    d = str(d or "")
    return f"{d[:4]}-{d[4:6]}-{d[6:8]}" if len(d) == 8 and d.isdigit() else None


def _row_price_time(m):
    """hn：MIS 盤中 z（成交價）多數回 '-'，實際最後成交在
    trade.z/trade.t（12/30 09:27 本地實測：4938/2330/0050 的
    z/pz 皆 '-'，trade.z=94.0/2135/89.9；10 檔批次 z 僅 2 檔、
    trade.z 有 7 檔，餘 3 檔 trade 為空＝今日尚無成交）。
    舊版只讀 z/pz，hm 手動輪 coverage 只剩 164、4938 不在檔內，
    不是批次沒抓到（批次回傳完整），是價格被解析丟掉。
    依序取 z→pz→trade.z；用 trade.z 時時間取 trade.t。"""
    price = _num(m.get("z")) or _num(m.get("pz"))
    if price is not None:
        return price, str(m.get("t") or "")[:5]
    trade = m.get("trade") or {}
    price = _num(trade.get("z"))
    if price is not None:
        return price, str(trade.get("t") or m.get("t") or "")[:5]
    return None, str(m.get("t") or "")[:5]


def _five_levels(m):
    """hw：MIS 最佳五檔——b=買價、g=買量、a=賣價、f=賣量，
    皆為底線分隔（例 b="93.90_93.80_..."、g="6_12_..."，量單位張）。
    下單彈窗五檔區用；欄位缺/為"-"回空清單，前端顯示「-」不編造。"""
    def pairs(prices, vols):
        ps = str(prices or "").split("_")
        vs = str(vols or "").split("_")
        out = []
        for i, pv in enumerate(ps[:5]):
            price = _num(pv)
            if price is None:
                continue
            vol = _num(vs[i]) if i < len(vs) else None
            out.append([price, int(vol) if vol else 0])
        return out
    return pairs(m.get("b"), m.get("g")), pairs(m.get("a"), m.get("f"))


def _merge_quotes(new_q, old_file, date):
    """hn 防縮水聯集：同日既有報價與本輪聯集，缺檔保留上一輪
    同日價；同檔取時間較新者（晚完成的舊輪不可洗掉較新價）。
    本輪 coverage 明顯低於同日既有（例如 164 vs 1,974）時，
    結果不縮水、只更新有抓到的檔。舊檔非同日不併入（昨收不
    冒充今日即時）。"""
    merged = {}
    if (old_file or {}).get("date") == date:
        for c, q in ((old_file or {}).get("quotes") or {}).items():
            if q.get("d") == date:
                merged[c] = q
    for c, q in (new_q or {}).items():
        old = merged.get(c)
        if old is None or (q.get("t") or "") >= (old.get("t") or ""):
            merged[c] = q
    return merged


def _fetch_chunk(chunk):
    # hm：批次回傳不全（<80%）也重試並聯集合併，舊版只要有回傳就
    # 接受，缺的檔永遠不補（coverage 卡在約85%）。
    merged = {}
    for attempt in range(2):
        try:
            rows = mis_batch(chunk)
            for m in rows:
                if m.get("c"):
                    merged[str(m["c"])] = m
            if len(merged) >= len(chunk) * 0.8:
                return list(merged.values())
            print(f"[warn] MIS 批次 {chunk[0]} 回傳 {len(merged)}/{len(chunk)}"
                  f"（第{attempt+1}次）", file=sys.stderr)
        except Exception as e:
            print(f"[warn] MIS 批次 {chunk[0]} 失敗：{e}", file=sys.stderr)
        time.sleep(1 + attempt)
    return list(merged.values())


def fetch_all():
    # gq：原本逐批循序抓（47 批×逾時重試）盤中常跑不完被 12 分鐘
    # timeout 砍掉，12/28 整天只剩 13:13 與 18:32 兩輪、分時只累積
    # 1~2 點。改 8 線程並行、每批 100 檔，單輪壓到 1~2 分鐘內。
    stocks = _load("stocks.json", {}).get("stocks") or []
    channels = ["tse_t00.tw"] + [
        ("tse_" if s.get("market") == "上市" else "otc_") + s["code"] + ".tw"
        for s in stocks if s.get("code")]
    # gx：50 檔一批、12 線程、整輪 150 秒預算。舊版 100 檔×8 線程×
    # 30 秒逾時×3 重試最壞拖過 workflow 12 分鐘被砍、整輪無產出
    # （12/29 09:28 模擬下單仍停昨收）。預算到先交已抓到的部分，
    # 不讓少數慢批次拖死全市場即時價。
    chunks = [channels[i:i + 50] for i in range(0, len(channels), 50)]
    rows_by_code, done = {}, 0
    ex = ThreadPoolExecutor(max_workers=12)
    fut_map = {ex.submit(_fetch_chunk, c): c for c in chunks}
    try:
        for fut in as_completed(fut_map, timeout=150):
            done += 1
            try:
                for m in fut.result():
                    if m.get("c"):
                        rows_by_code[str(m["c"])] = m
            except Exception as e:
                print(f"[warn] MIS 批次例外：{e}", file=sys.stderr)
    except TimeoutError:
        print(f"[warn] MIS 整輪逾 150 秒，補抓缺漏"
              f"（{done}/{len(chunks)} 批、已收 {len(rows_by_code)} 檔）",
              file=sys.stderr)
    ex.shutdown(wait=False, cancel_futures=True)
    # hm：缺漏以「全市場代號－實際收到代號」計算（舊版只補回傳
    # <80% 的批次，回傳九成的批次缺的那一成永遠不補，coverage
    # 卡約1,974/2,327）；補抓兩輪、批次逐輪縮小（25→10檔），
    # 每輪重新暖機。總預算 150+120+90 秒，workflow timeout 12 分鐘內。
    for round_no, (size, budget) in enumerate(((25, 120), (10, 90)), 1):
        missing = [ch for ch in channels
                   if ch.split("_", 1)[1].split(".")[0] not in rows_by_code]
        if not missing:
            break
        print(f"[info] MIS 補抓第{round_no}輪：缺 {len(missing)} 檔，"
              f"{size} 檔一批")
        _warmup()
        small = [missing[i:i + size] for i in range(0, len(missing), size)]
        ex2 = ThreadPoolExecutor(max_workers=8)
        futs2 = [ex2.submit(_fetch_chunk, c) for c in small]
        try:
            for fut in as_completed(futs2, timeout=budget):
                try:
                    for m in fut.result():
                        if m.get("c"):
                            rows_by_code[str(m["c"])] = m
                except Exception:
                    pass
        except TimeoutError:
            print(f"[warn] MIS 補抓第{round_no}輪逾 {budget} 秒",
                  file=sys.stderr)
        ex2.shutdown(wait=False, cancel_futures=True)
    rows = list(rows_by_code.values())
    print(f"[info] MIS 批次完成 {done}/{len(chunks)}，"
          f"回傳 {len(rows)} 檔（全市場 {len(channels)}）")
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


def fetch_taiex_mis_chart(date_iso):
    """hd：MIS 圖表端點 getChartOhlc（fqy=5）盤中即有當日全程5分鐘
    收盤點（12/29 13:00 實測47根09:05~12:55，t×100=epoch秒）。
    MI_5MINS_INDEX 盤中回「沒有符合條件的資料」、僅盤後公布，
    故盤中逐輪累積漏跑時只剩5根（Chia 12:59「k線長得太奇怪」）。
    每根 open=前根 close、high/low 夾 open/close（端點只給收盤，
    不編造影線）；infoArray 日期須相符。"""
    url = ("https://mis.twse.com.tw/stock/api/getChartOhlc.jsp"
           "?ex=tse&ch=t00.tw&fqy=5&delay=0&_=" + str(int(time.time() * 1000)))
    req = urllib.request.Request(url, headers=_HEADERS)
    with _opener().open(req, timeout=20) as r:
        d = json.load(r)
    info = (d.get("infoArray") or [{}])[0]
    if _iso_date(info.get("d")) != date_iso or not d.get("ohlcArray"):
        return None
    points, prev_c = [], _num(info.get("o"))
    for row in d["ohlcArray"]:
        c, t = _num(row.get("c")), row.get("t")
        if c is None or not str(t).isdigit():
            continue
        dt = datetime.fromtimestamp(int(t) * 100, TAIPEI)
        if dt.strftime("%Y-%m-%d") != date_iso:
            continue
        lab = dt.strftime("%H:%M")
        if lab < "09:05" or lab > "13:30":
            continue
        o = prev_c if prev_c is not None else c
        points.append({"t": lab, "open": o, "high": max(o, c),
                       "low": min(o, c), "close": c,
                       "volume": int(_num(row.get("s")) or 0) or None})
        prev_c = c
    if not points:
        return None
    return {"date": date_iso, "prevClose": _num(info.get("y")),
            "points": points,
            "note": "證交所MIS圖表5分鐘收盤點（getChartOhlc）"}


def backfill_taiex_official():
    now = datetime.now(TAIPEI)
    if now.weekday() >= 5:
        return
    date_iso = now.strftime("%Y-%m-%d")
    cands = []
    for name, fn in (("MIS圖表", fetch_taiex_mis_chart),
                     ("MI_5MINS_INDEX", fetch_taiex_official_5min)):
        try:
            got = fn(date_iso)
            if got:
                if name == "MI_5MINS_INDEX":
                    got["note"] = "證交所官方每5秒指數聚合5分鐘K（MI_5MINS_INDEX）"
                cands.append(got)
        except Exception as e:
            print(f"[warn] 加權5分K回補 {name} 失敗：{e}", file=sys.stderr)
    if not cands:
        return
    # 根數多者勝；同根數官方真OHLC（後者）勝
    off = max(cands, key=lambda x: len(x["points"]))
    ti = _load("taiex_intraday.json", {})
    same = ti.get("date") == date_iso
    if same and len(ti.get("points") or []) > len(off["points"]):
        return
    if same and len(ti.get("points") or []) == len(off["points"]) \
            and "MI_5MINS" in str(ti.get("note") or ""):
        return
    if not same and (ti.get("date") or "") > date_iso:
        return
    off["updatedAt"] = now.strftime("%Y-%m-%d %H:%M:%S")
    off["delayMinutes"] = 0
    _save("taiex_intraday.json", off)
    print(f"[ok] 加權5分K回補 {date_iso} 共 {len(off['points'])} 根"
          f"（{off['note']}）")


def main():
    # hw：盤前（09:00前）不抓全市場——MIS 回昨收、日期閘門本來就
    # 不覆寫，抓完整輪只是拖慢開盤第一輪（連續取樣輪在開盤前
    # 啟動時，靠這裡快速返回＋workflow 短睡等到09:00立刻抓）。
    _now = datetime.now(TAIPEI)
    if _now.weekday() < 5 and _now.strftime("%H:%M") < "09:00" \
            and _now.hour >= 5:
        print("[info] 盤前未開盤，跳過即時抓取（不覆寫昨收）")
        return 0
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
        backfill_taiex_official()
        return 0
    now = datetime.now(TAIPEI)
    quotes, index_row = {}, None
    for m in rows:
        code = str(m.get("c") or "")
        date = _iso_date(m.get("d"))
        price, qtime = _row_price_time(m)
        if not code or not date or price is None:
            continue
        bid5, ask5 = _five_levels(m)
        q = {"p": price, "y": _num(m.get("y")), "o": _num(m.get("o")),
             "h": _num(m.get("h")), "l": _num(m.get("l")),
             "v": int(_num(m.get("v")) or 0), "d": date,
             "t": qtime,
             # hw：五檔與最近一筆成交（tv=當盤成交量張、tt=成交時間含秒）
             "b5": bid5, "a5": ask5,
             "tv": int(_num(m.get("tv")) or 0),
             "tt": str(m.get("t") or "")[:8]}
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
    if date < now.strftime("%Y-%m-%d"):
        # hm：MIS 日期不是今天（盤前/清晨夜盤延遲輪次回昨收）一律
        # 不覆寫、不刷新 updatedAt。舊版只擋盤中 09:00-13:35，
        # 12/30 06:03 夜盤排程延遲輪把 12/29 收盤寫入並把
        # updatedAt 刷成 06:03，前端警告顯示「最後06:03」誤導。
        # 昨收前端本來就用站上收盤資料，不需靠即時檔重寫。
        print(f"[warn] MIS 日期 {date} 非今日 "
              f"{now.strftime('%Y-%m-%d')}，不覆寫即時檔、"
              f"不刷新 updatedAt，保留既有檔案", file=sys.stderr)
        return 0
    # hc/hn：部分輪次不得洗掉同日既有報價（防縮水聯集，見
    # _merge_quotes）；覆蓋率寫入檔案供稽核。
    fetched = len(quotes)
    quotes = _merge_quotes(quotes, old_q, date)
    if len(quotes) > fetched:
        print(f"[info] 同日聯集合併：本輪 {fetched} 檔＋既有同日"
              f"保留 {len(quotes) - fetched} 檔＝{len(quotes)} 檔")
    stamp = now.strftime("%Y-%m-%d %H:%M:%S")
    _save("live_quotes.json", {"date": date, "updatedAt": stamp,
                               "source": "TWSE MIS",
                               "version": "20261231hw",
                               "coverage": len(quotes), "quotes": quotes})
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
    backfill_taiex_official()
    return 0


if __name__ == "__main__":
    sys.exit(main())
