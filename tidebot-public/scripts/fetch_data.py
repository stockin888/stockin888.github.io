#!/usr/bin/env python3
"""每日盤後抓取台股公開資料，產生網站讀取的 JSON。

資料來源（皆為公開、免金鑰）：
  - 證交所 OpenAPI: STOCK_DAY_ALL（上市個股日成交）、BWIBBU_ALL（本益比/殖利率/淨值比）、
    t187ap05_L（上市公司月營收）、MI_INDEX（指數）
  - 證交所網站 JSON: T86（三大法人買賣超，含自營商）、BFI82U（三大法人金額）、
    MI_MARGN（融資融券增減/餘額/券資比）、MI_QFIIS（外資及陸資持股比率）
  - 櫃買中心 OpenAPI: tpex_mainboard_quotes（上櫃個股）、tpex_3insti_daily_trading（上櫃法人）、
    tpex_qfii_trading（上櫃外資持股比率，介面若變動會留空並記錄警告）
  - 集保結算所 OpenData: getOD.ashx?id=1-5（股權分散表，每週更新）→
    400 張以上（持股分級 12~15）與 1,000 張以上（分級 15）大戶持股比
  - 持股比例與上個月比較：每日把外資持股比、每週把集保大戶持股比存成
    快照累積在 data/holdings_history.json（Actions commit 回 repo），
    再與約一個月前的快照比較（本月% vs 上月%、增減百分點）。
    外資持股比另可用 MI_QFIIS 帶 date 參數回補上個月（上市）；
    集保只有最新一週，無法回補，累積約 4 週後才有上月比較，
    在此之前前端標示「上月比較累積中」，不編數字。
  - 買賣家數差／主力買賣超（分點前 15 名）／集中度：證交所分點資料
    （bsr.twse.com.tw）為逐檔、驗證碼保護的查詢頁，櫃買中心亦同，
    沒有可自動化抓取的全市場公開 API；付費產品（如股票挖土機）亦不爬取。
    因此本站不自動抓取、不推估：欄位與解讀已備好，數值由站長查證後
    手動維護在 data/fundamentals.json（格式見 README），
    腳本負責算集中度、累積近 5 日家數差（data/branch_history.json），
    前端誠實標示覆蓋檔數與資料日期。

設計原則：
  - 只用 Python 標準函式庫，GitHub Actions 不需 pip install。
  - 每個來源獨立 try/except：單一來源失敗（限速、格式變動）不中斷整體，
    該欄位留 null，前端選股條件遇到缺漏一律視為不符合。
  - 歷史收盤價累積在 data/history.json（逐日 append），用來計算
    RSI、20 日均線、突破均線、均線多頭、量比、籌碼集中度等技術/籌碼指標。
    歷史不足時對應欄位為 null，累積約 60 個交易日後完整。
  - 季報類欄位（EPS 年增、三率三升、毛利率連兩季、近三季營收）：
    嘗試抓證交所 OpenAPI 綜合損益表 t187ap06_L_ci；抓不到或欄位對不上時留 null，
    並保留 data/fundamentals.json 既有內容不覆蓋（可手動維護或之後擴充）。
    詳見 README「資料來源與限制」。
"""
import csv
import io
import json
import os
import statistics
import sys
import urllib.request
from datetime import date, datetime, timezone, timedelta

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
TPE = timezone(timedelta(hours=8))
UA = {"User-Agent": "Mozilla/5.0 (tidebot-public daily data fetch)"}


def fetch_json(url, timeout=30):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8", "replace"))


def fetch_text(url, timeout=60):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read().decode("utf-8-sig", "replace")


def num(v):
    if v is None:
        return None
    s = str(v).replace(",", "").replace("+", "").strip()
    if s in ("", "-", "--", "---"):
        return None
    try:
        return float(s)
    except ValueError:
        return None


def load_json(name, default):
    try:
        with open(os.path.join(DATA, name), encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default


def save_json(name, obj):
    os.makedirs(DATA, exist_ok=True)
    with open(os.path.join(DATA, name), "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)


def save_json_compact(name, obj):
    """歷史快照類檔案用緊湊格式，避免全市場快照把 repo 撐大。"""
    os.makedirs(DATA, exist_ok=True)
    with open(os.path.join(DATA, name), "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))


def parse_iso_date(s):
    try:
        return date.fromisoformat(str(s))
    except (TypeError, ValueError):
        return None


def roc_date_to_iso(s):
    """民國日期字串（如 1151217 或 115/12/17）轉 ISO。"""
    s = str(s).replace("/", "").strip()
    if len(s) == 7 and s.isdigit():
        return f"{int(s[:3]) + 1911:04d}-{s[3:5]}-{s[5:7]}"
    return None


# ---------------- 各資料來源 ----------------

def fetch_twse_stocks(stocks):
    """上市個股當日成交（收盤、漲跌、成交量/值）。"""
    rows = fetch_json("https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL")
    date = None
    for r in rows:
        code = str(r.get("Code", "")).strip()
        if len(code) != 4 or not code.isdigit():
            continue
        close, change = num(r.get("ClosingPrice")), num(r.get("Change"))
        prev = close - change if close is not None and change is not None else None
        s = stocks.setdefault(code, {"code": code})
        s.update({
            "name": r.get("Name", code), "market": "上市",
            "close": close,
            "changePct": round(change / prev * 100, 2) if prev else None,
            "volume": int(num(r.get("TradeVolume")) or 0) // 1000,  # 張
            "turnoverValue": round((num(r.get("TradeValue")) or 0) / 1e8, 2),  # 億元
            "high": num(r.get("HighestPrice")), "low": num(r.get("LowestPrice")),
        })
        date = roc_date_to_iso(r.get("Date")) or date
    return date


def fetch_tpex_stocks(stocks):
    """上櫃個股當日成交。"""
    rows = fetch_json("https://www.tpex.org.tw/openapi/v1/tpex_mainboard_quotes")
    for r in rows:
        code = str(r.get("SecuritiesCompanyCode", "")).strip()
        if len(code) != 4 or not code.isdigit():
            continue
        close, change = num(r.get("Close")), num(r.get("Change"))
        prev = close - change if close is not None and change is not None else None
        s = stocks.setdefault(code, {"code": code})
        s.update({
            "name": r.get("CompanyName", code), "market": "上櫃",
            "close": close,
            "changePct": round(change / prev * 100, 2) if prev else None,
            "volume": int(num(r.get("TradingShares")) or 0) // 1000,
            "turnoverValue": round((num(r.get("TransactionAmount")) or 0) / 1e8, 2),
            "high": num(r.get("High")), "low": num(r.get("Low")),
        })


def fetch_valuation(stocks):
    """本益比、殖利率、淨值比（上市）。"""
    rows = fetch_json("https://openapi.twse.com.tw/v1/exchangeReport/BWIBBU_ALL")
    for r in rows:
        code = str(r.get("Code", "")).strip()
        if code in stocks:
            stocks[code].update({
                "pe": num(r.get("PEratio")),
                "dividendYield": num(r.get("DividendYield")),
                "pb": num(r.get("PBratio")),
            })


def fetch_institutional(stocks):
    """三大法人買賣超（上市，T86）。欄位順序以證交所公告為準，失敗則略過。"""
    today = datetime.now(TPE).strftime("%Y%m%d")
    url = ("https://www.twse.com.tw/rwd/zh/fund/T86"
           f"?date={today}&selectType=ALLBUT0999&response=json")
    data = fetch_json(url)
    fields = data.get("fields") or []
    idx = {name: i for i, name in enumerate(fields)}

    def col(row, *names):
        for n in names:
            if n in idx:
                return num(row[idx[n]])
        return None

    for row in data.get("data") or []:
        code = str(row[0]).strip()
        if code not in stocks:
            continue
        foreign = col(row, "外陸資買賣超股數(不含外資自營商)", "外資買賣超股數")
        trust = col(row, "投信買賣超股數")
        dealer = col(row, "自營商買賣超股數")
        total = col(row, "三大法人買賣超股數")
        stocks[code].update({
            "foreignNet": int(foreign // 1000) if foreign is not None else None,
            "trustNet": int(trust // 1000) if trust is not None else None,
            "dealerNet": int(dealer // 1000) if dealer is not None else None,
            "instNet": int(total // 1000) if total is not None else None,
        })


def fetch_margin(stocks):
    """融資融券增減與券資比（上市，MI_MARGN）。"""
    today = datetime.now(TPE).strftime("%Y%m%d")
    url = ("https://www.twse.com.tw/rwd/zh/marginTrading/MI_MARGN"
           f"?date={today}&selectType=ALL&response=json")
    data = fetch_json(url)
    # tables 結構隨版本不同，盡力解析含「融資」字樣的表格
    for table in data.get("tables", []):
        fields = table.get("fields") or []
        flat = " ".join(str(f) for f in fields)
        if "融資" not in flat:
            continue
        for row in table.get("data") or []:
            code = str(row[0]).strip()
            if code not in stocks or len(row) < 13:
                continue
            # 依證交所欄位：融資買進/賣出/現金償還/前日餘額/今日餘額 ... 融券同理
            m_prev, m_now = num(row[4]), num(row[5])
            s_prev, s_now = num(row[10]), num(row[11])
            stocks[code].update({
                "marginChange": int(m_now - m_prev) if None not in (m_now, m_prev) else None,
                "shortChange": int(s_now - s_prev) if None not in (s_now, s_prev) else None,
                "marginBalance": int(m_now) if m_now is not None else None,
                "shortBalance": int(s_now) if s_now is not None else None,
                "shortMarginRatio": round(s_now / m_now * 100, 1) if m_now else None,
            })
        break


def fetch_monthly_revenue(stocks):
    """上市公司月營收（當月營收年增率、近3月/12月平均需歷史累積）。"""
    rows = fetch_json("https://openapi.twse.com.tw/v1/opendata/t187ap05_L")
    for r in rows:
        code = str(r.get("公司代號", "")).strip()
        if code not in stocks:
            continue
        stocks[code].update({
            "revenueMonthYoY": num(r.get("營業收入-去年同月增減(%)")),
            "industry": stocks[code].get("industry") or r.get("產業別"),
            "_revMonth": num(r.get("營業收入-當月營收")),
            "_revYM": str(r.get("資料年月", "")),
        })


def fetch_indices():
    """加權/櫃買等指數（MI_INDEX）。失敗回傳空清單。"""
    rows = fetch_json("https://openapi.twse.com.tw/v1/exchangeReport/MI_INDEX")
    wanted = {"發行量加權股價指數": "加權指數", "櫃買指數": "櫃買指數"}
    out = []
    for r in rows:
        name = str(r.get("指數", "")).strip()
        if name in wanted:
            close, change = num(r.get("收盤指數")), num(r.get("漲跌點數"))
            sign = -1 if str(r.get("漲跌", "")).strip().startswith("-") else 1
            change = change * sign if change is not None else None
            prev = close - change if None not in (close, change) else None
            out.append({
                "name": wanted[name], "value": close, "change": change,
                "changePct": round(change / prev * 100, 2) if prev else None,
            })
    return out


def fetch_institutional_amount():
    """三大法人買賣金額（億元，BFI82U）。"""
    today = datetime.now(TPE).strftime("%Y%m%d")
    url = f"https://www.twse.com.tw/rwd/zh/fund/BFI82U?dayDate={today}&type=day&response=json"
    data = fetch_json(url)
    out, total = [], 0.0
    rename = {"外資及陸資(不含外資自營商)": "外資", "投信": "投信", "自營商(自行買賣)": "自營商"}
    for row in data.get("data") or []:
        name = str(row[0]).strip()
        if name in rename and len(row) >= 4:
            amt = (num(row[3]) or 0) / 1e8
            out.append({"name": rename[name], "amount": round(amt, 2)})
            total += amt
    if out:
        out.append({"name": "合計", "amount": round(total, 2)})
    return out



def _pick_key(row, *needles):
    """在 dict 的鍵中找同時包含所有 needle 的鍵（大小寫不敏感）。"""
    for k in row:
        lk = str(k).lower()
        if all(n.lower() in lk for n in needles):
            return k
    return None


def fetch_tpex_institutional(stocks):
    """上櫃三大法人買賣超（櫃買 OpenAPI）。欄位名以關鍵字比對，介面變動時留空。"""
    rows = fetch_json("https://www.tpex.org.tw/openapi/v1/tpex_3insti_daily_trading")
    if not isinstance(rows, list) or not rows:
        raise ValueError("上櫃法人資料為空或格式不符")
    sample = rows[0]
    code_key = _pick_key(sample, "securitiescompanycode") or _pick_key(sample, "code")
    f_key = _pick_key(sample, "foreign", "difference") or _pick_key(sample, "foreign", "net")
    t_key = _pick_key(sample, "trust", "difference") or _pick_key(sample, "trust", "net")
    d_key = _pick_key(sample, "dealer", "difference") or _pick_key(sample, "dealer", "net")
    total_key = _pick_key(sample, "total", "difference") or _pick_key(sample, "total", "net")
    if not code_key or not (f_key or t_key):
        raise ValueError(f"上櫃法人欄位對不上：{list(sample)[:8]}")
    for r in rows:
        code = str(r.get(code_key, "")).strip()
        if code not in stocks:
            continue
        def lots(key):
            v = num(r.get(key)) if key else None
            return int(v // 1000) if v is not None else None
        stocks[code].update({
            "foreignNet": lots(f_key), "trustNet": lots(t_key),
            "dealerNet": lots(d_key), "instNet": lots(total_key),
        })


def parse_qfiis(data):
    """解析證交所 MI_QFIIS（外資及陸資持股統計）→ {code: (持股比率%, 日期或None)}。"""
    fields = data.get("fields") or []
    ratio_idx = None
    for i, f in enumerate(fields):
        if "持股比率" in str(f) and "全體" in str(f):
            ratio_idx = i
            break
    if ratio_idx is None:
        for i, f in enumerate(fields):
            if "持股比率" in str(f):
                ratio_idx = i
                break
    if ratio_idx is None:
        raise ValueError(f"MI_QFIIS 找不到持股比率欄位：{fields}")
    raw_date = str(data.get("date") or "")
    date = (f"{raw_date[:4]}-{raw_date[4:6]}-{raw_date[6:8]}"
            if len(raw_date) == 8 and raw_date.isdigit() else None)
    out = {}
    for row in data.get("data") or []:
        code = str(row[0]).strip()
        ratio = num(row[ratio_idx]) if ratio_idx < len(row) else None
        if len(code) == 4 and code.isdigit() and ratio is not None:
            out[code] = (round(ratio, 2), date)
    if not out:
        raise ValueError("MI_QFIIS 無可用資料列")
    return out


def fetch_foreign_holding_twse(stocks):
    """上市外資持股比（證交所 MI_QFIIS）。"""
    url = ("https://www.twse.com.tw/rwd/zh/fund/MI_QFIIS"
           "?selectType=ALLBUT0999&response=json")
    for code, (ratio, date) in parse_qfiis(fetch_json(url)).items():
        if code in stocks:
            stocks[code]["foreignHoldingRatio"] = ratio
            if date:
                stocks[code]["foreignHoldingDate"] = date


def fetch_foreign_holding_tpex(stocks):
    """上櫃外資持股比（櫃買 OpenAPI）。介面若不存在/變動會拋錯，由 main 記錄警告，
    該欄位留空，可改以 data/fundamentals.json 手動維護。"""
    rows = fetch_json("https://www.tpex.org.tw/openapi/v1/tpex_qfii_trading")
    if not isinstance(rows, list) or not rows:
        raise ValueError("上櫃外資持股資料為空或格式不符")
    sample = rows[0]
    code_key = _pick_key(sample, "securitiescompanycode") or _pick_key(sample, "code")
    ratio_key = (_pick_key(sample, "holding", "ratio") or _pick_key(sample, "持股比率")
                 or _pick_key(sample, "foreign", "ratio"))
    if not code_key or not ratio_key:
        raise ValueError(f"上櫃外資持股欄位對不上：{list(sample)[:8]}")
    applied = 0
    for r in rows:
        code = str(r.get(code_key, "")).strip()
        ratio = num(r.get(ratio_key))
        if code in stocks and ratio is not None:
            stocks[code]["foreignHoldingRatio"] = round(ratio, 2)
            applied += 1
    if not applied:
        raise ValueError("上櫃外資持股無可用資料列")


# 集保股權分散持股分級：12=400,001~600,000股、13=600,001~800,000、
# 14=800,001~1,000,000、15=1,000,001股以上（即 1000 張以上）
TDCC_BIG400_LEVELS = {12, 13, 14, 15}
TDCC_BIG1000_LEVELS = {15}


def parse_tdcc_csv(text):
    """解析集保股權分散表 CSV → {code: {bigHolder400Ratio, bigHolder1000Ratio, holderDate}}。

    欄位：資料日期,證券代號,持股分級,人數,股數,占集保庫存數比例%
    """
    reader = csv.reader(io.StringIO(text))
    rows = [r for r in reader if len(r) >= 6]
    if not rows:
        raise ValueError("集保股權分散表為空")
    if "證券代號" in "".join(rows[0]):
        rows = rows[1:]
    out = {}
    for r in rows:
        date_raw, code, level = str(r[0]).strip(), str(r[1]).strip(), num(r[2])
        ratio = num(r[5])
        if len(code) != 4 or not code.isdigit() or level is None or ratio is None:
            continue
        entry = out.setdefault(code, {"bigHolder400Ratio": 0.0,
                                      "bigHolder1000Ratio": 0.0, "holderDate": None})
        if int(level) in TDCC_BIG400_LEVELS:
            entry["bigHolder400Ratio"] += ratio
        if int(level) in TDCC_BIG1000_LEVELS:
            entry["bigHolder1000Ratio"] += ratio
        if len(date_raw) == 8 and date_raw.isdigit():
            entry["holderDate"] = f"{date_raw[:4]}-{date_raw[4:6]}-{date_raw[6:8]}"
    for entry in out.values():
        entry["bigHolder400Ratio"] = round(entry["bigHolder400Ratio"], 2)
        entry["bigHolder1000Ratio"] = round(entry["bigHolder1000Ratio"], 2)
    if not out:
        raise ValueError("集保股權分散表無可用資料列")
    return out


def fetch_tdcc_holders(stocks):
    """集保大戶持股比（每週更新；每日排程抓最新一期，日期以資料本身為準）。"""
    text = fetch_text("https://opendata.tdcc.com.tw/getOD.ashx?id=1-5")
    for code, entry in parse_tdcc_csv(text).items():
        if code in stocks:
            stocks[code].update(entry)


# ---------------- 指標計算（歷史累積） ----------------

def rsi(closes, period=14):
    if len(closes) < period + 1:
        return None
    gains, losses = [], []
    for a, b in zip(closes[-period - 1:-1], closes[-period:]):
        d = b - a
        gains.append(max(d, 0))
        losses.append(max(-d, 0))
    avg_g, avg_l = statistics.mean(gains), statistics.mean(losses)
    if avg_l == 0:
        return 100.0
    return round(100 - 100 / (1 + avg_g / avg_l), 1)


def kd_series(hist, period=9):
    """KD(9,3,3)：需歷史最高/最低價；回傳 [(K,D), ...]，資料不足回傳空清單。"""
    rows = [h for h in hist if None not in (h.get("close"), h.get("high"), h.get("low"))]
    if len(rows) < period:
        return []
    k = d = 50.0
    out = []
    for i in range(period - 1, len(rows)):
        window = rows[i - period + 1:i + 1]
        hi = max(h["high"] for h in window)
        lo = min(h["low"] for h in window)
        rsv = (rows[i]["close"] - lo) / (hi - lo) * 100 if hi > lo else 50.0
        k = 2 / 3 * k + 1 / 3 * rsv
        d = 2 / 3 * d + 1 / 3 * k
        out.append((round(k, 1), round(d, 1)))
    return out


def macd_series(closes, fast=12, slow=26, signal=9):
    """MACD：回傳 [(DIF, 訊號線, 柱狀體), ...]，資料不足回傳空清單。"""
    if len(closes) < slow + signal:
        return []
    def ema(values, period):
        alpha = 2 / (period + 1)
        out, cur = [], None
        for v in values:
            cur = v if cur is None else alpha * v + (1 - alpha) * cur
            out.append(cur)
        return out
    dif = [a - b for a, b in zip(ema(closes, fast), ema(closes, slow))]
    sig = ema(dif, signal)
    return [(round(a, 2), round(b, 2), round(a - b, 2)) for a, b in zip(dif, sig)]


def compute_indicators(stocks, history, data_date):
    """history: {code: [{date, close, high, low, volume}, ...]}，逐日累積、保留近 260 日（年線 MA240 用）。

    同時補齊主力欄位：合計/自營商缺一項時以其餘欄位推算（不編造）。
    """
    for code, s in stocks.items():
        hist = history.setdefault(code, [])
        if s.get("close") is not None and (not hist or hist[-1]["date"] != data_date):
            hist.append({"date": data_date, "close": s["close"],
                         "high": s.get("high"), "low": s.get("low"),
                         "volume": s.get("volume")})
            del hist[:-260]
        closes = [h["close"] for h in hist if h.get("close") is not None]
        vols = [h["volume"] for h in hist if h.get("volume")]
        s["rsi"] = rsi(closes)
        if len(closes) >= 5:
            s["ma5"] = round(statistics.mean(closes[-5:]), 2)
        if len(closes) >= 20:
            ma20 = statistics.mean(closes[-20:])
            s["ma20"] = round(ma20, 2)
            s["aboveMa20"] = closes[-1] > ma20
            if len(closes) >= 21:
                prev_ma20 = statistics.mean(closes[-21:-1])
                s["breakMa20"] = closes[-2] <= prev_ma20 and closes[-1] > ma20
        if len(closes) >= 240:
            s["ma240"] = round(statistics.mean(closes[-240:]), 2)
        if len(closes) >= 60:
            s["ma60"] = round(statistics.mean(closes[-60:]), 2)
            s["maBull"] = (statistics.mean(closes[-5:]) > statistics.mean(closes[-20:])
                           > statistics.mean(closes[-60:]))
        kd = kd_series(hist)
        if kd:
            s["kdK"], s["kdD"] = kd[-1]
            s["kdGolden"] = len(kd) >= 2 and kd[-2][0] <= kd[-2][1] and kd[-1][0] > kd[-1][1]
        macd = macd_series(closes)
        if macd:
            s["macdDif"], s["macdSignal"], s["macdHist"] = macd[-1]
            s["macdGolden"] = (len(macd) >= 2 and macd[-2][0] <= macd[-2][1]
                               and macd[-1][0] > macd[-1][1])
        # 主力（三大法人合計）與自營商互相推算
        f, tr, de, tot = (s.get("foreignNet"), s.get("trustNet"),
                          s.get("dealerNet"), s.get("instNet"))
        if tot is None and None not in (f, tr, de):
            s["instNet"] = f + tr + de
        elif de is None and None not in (tot, f, tr):
            s["dealerNet"] = tot - f - tr
        if len(vols) >= 6 and statistics.mean(vols[-6:-1]) > 0:
            s["volumeRatio"] = round(vols[-1] / statistics.mean(vols[-6:-1]), 2)
        # 籌碼集中度：三大法人買賣超佔成交量（與站內定義一致）
        if s.get("instNet") is not None and s.get("volume"):
            s["chipConcentration"] = round(s["instNet"] / s["volume"] * 100, 1)
        # 周轉率需發行股數：由 fundamentals.json 提供 sharesOutstanding（張）時計算
        shares = s.get("sharesOutstanding")
        if shares and s.get("volume"):
            s["turnoverRate"] = round(s["volume"] / shares * 100, 2)


# ---------------- 持股比例歷史快照與上個月比較 ----------------
# data/holdings_history.json 結構：
#   {"foreign": {"2026-12-17": {"2330": 72.1, ...}, ...},          # 外資持股比%，每日
#    "holders": {"2026-12-11": {"2330": [400張%, 1000張%], ...}}}   # 集保大戶比%，每週
# 快照由每日排程累積並 commit 回 repo；上月比較取約一個月前的快照。
# 只有涵蓋檔數夠多（全市場等級）的快照才記錄，避免手動維護的零星數值污染比較基準。
SNAPSHOT_MIN_CODES = 100


def record_holdings_snapshot(stocks, history, data_date):
    """把本次抓到的外資持股比／集保大戶比存成快照（以資料本身日期為準）。"""
    foreign, holders = {}, {}
    foreign_date = holder_date = None
    for code, s in stocks.items():
        if s.get("foreignHoldingRatio") is not None:
            foreign[code] = s["foreignHoldingRatio"]
            foreign_date = s.get("foreignHoldingDate") or foreign_date
        if s.get("bigHolder400Ratio") is not None:
            holders[code] = [s["bigHolder400Ratio"], s.get("bigHolder1000Ratio")]
            holder_date = s.get("holderDate") or holder_date
    if len(foreign) >= SNAPSHOT_MIN_CODES:
        history.setdefault("foreign", {})[foreign_date or data_date] = foreign
    if len(holders) >= SNAPSHOT_MIN_CODES and holder_date:
        history.setdefault("holders", {})[holder_date] = holders
    prune_holdings_history(history)


def prune_holdings_history(history):
    """外資快照保留近 75 天（足夠做上月比較）、集保保留最近 12 期，避免檔案無限長大。"""
    foreign = history.get("foreign") or {}
    dated = sorted((d for d in foreign if parse_iso_date(d)), reverse=True)
    if dated:
        cutoff = parse_iso_date(dated[0]) - timedelta(days=75)
        history["foreign"] = {d: foreign[d] for d in dated
                              if parse_iso_date(d) >= cutoff}
    holders = history.get("holders") or {}
    hdated = sorted((d for d in holders if parse_iso_date(d)), reverse=True)
    history["holders"] = {d: holders[d] for d in hdated[:12]}


def _prev_snapshot(snapshots, current_date, target_days=30, min_gap=21, max_gap=45):
    """找約一個月前的快照：間隔需在 min_gap~max_gap 天內，取最接近 target_days 者。

    回傳 (日期字串, 快照 dict) 或 (None, None)。間隔不足（例如集保累積未滿約 4 週）
    時回傳 None，前端據此標示「上月比較累積中」，不拿太近的快照冒充上個月。
    """
    cur = parse_iso_date(current_date)
    if not cur or not snapshots:
        return None, None
    best = None
    for dstr, snap in snapshots.items():
        d = parse_iso_date(dstr)
        if not d:
            continue
        gap = (cur - d).days
        if min_gap <= gap <= max_gap:
            score = abs(gap - target_days)
            if best is None or score < best[0]:
                best = (score, dstr, snap)
    return (best[1], best[2]) if best else (None, None)


def backfill_foreign_prev_month(history, data_date):
    """外資持股比上月回補（上市）：MI_QFIIS 可帶 date 查歷史，往回試約一個月前的日期。

    已有可用快照時不抓；抓到就存進歷史快照，之後每日排程自然累積、不必再回補。
    上櫃無對應歷史介面，其上月比較靠每日快照累積約一個月後才有。
    """
    cur = parse_iso_date(data_date)
    if not cur:
        return
    prev_date, _ = _prev_snapshot(history.get("foreign") or {}, data_date)
    if prev_date:
        return
    for back in range(28, 36):  # 約一個月前，逐日往回找交易日
        target = cur - timedelta(days=back)
        url = ("https://www.twse.com.tw/rwd/zh/fund/MI_QFIIS"
               f"?date={target.strftime('%Y%m%d')}&selectType=ALLBUT0999&response=json")
        try:
            parsed = parse_qfiis(fetch_json(url))
        except Exception:
            continue
        snap = {code: ratio for code, (ratio, _d) in parsed.items()}
        snap_date = next((d for _r, d in parsed.values() if d), target.isoformat())
        if len(snap) >= SNAPSHOT_MIN_CODES:
            history.setdefault("foreign", {})[snap_date] = snap
            prune_holdings_history(history)
            print(f"[ok] 外資持股比上月回補（{snap_date}，{len(snap)} 檔）")
            return
    print("[warn] 外資持股比上月回補未取得，上月比較將靠每日快照累積", file=sys.stderr)


def apply_holdings_comparison(stocks, history):
    """為每檔補上上個月持股比與增減百分點（pp）。無可用快照時留空，不推估。

    產出欄位：foreignHoldingPrevRatio / foreignHoldingPrevDate /
    foreignHoldingChangePp、bigHolder400PrevRatio / bigHolder1000PrevRatio /
    holderPrevDate / bigHolder400ChangePp / bigHolder1000ChangePp。
    手動維護的上月值（fundamentals.json）若已存在且快照算不出來，保留手動值。
    """
    for s in stocks.values():
        code = s["code"]
        if s.get("foreignHoldingRatio") is not None:
            prev_date, snap = _prev_snapshot(
                history.get("foreign") or {},
                s.get("foreignHoldingDate") or "")
            if snap and code in snap:
                s["foreignHoldingPrevRatio"] = snap[code]
                s["foreignHoldingPrevDate"] = prev_date
            if s.get("foreignHoldingPrevRatio") is not None:
                s["foreignHoldingChangePp"] = round(
                    s["foreignHoldingRatio"] - s["foreignHoldingPrevRatio"], 2)
        if s.get("bigHolder400Ratio") is not None:
            prev_date, snap = _prev_snapshot(
                history.get("holders") or {}, s.get("holderDate") or "",
                target_days=28, min_gap=21, max_gap=42)
            if snap and code in snap:
                s["bigHolder400PrevRatio"] = snap[code][0]
                if len(snap[code]) > 1 and snap[code][1] is not None:
                    s["bigHolder1000PrevRatio"] = snap[code][1]
                s["holderPrevDate"] = prev_date
            if s.get("bigHolder400PrevRatio") is not None:
                s["bigHolder400ChangePp"] = round(
                    s["bigHolder400Ratio"] - s["bigHolder400PrevRatio"], 2)
            if (s.get("bigHolder1000Ratio") is not None
                    and s.get("bigHolder1000PrevRatio") is not None):
                s["bigHolder1000ChangePp"] = round(
                    s["bigHolder1000Ratio"] - s["bigHolder1000PrevRatio"], 2)


# ---------------- 買賣家數差／分點主力（手動維護＋歷史累積） ----------------
# 欄位（定義同常見分點統計，如股票挖土機 2.0 的呈現方式；本站不爬付費產品）：
#   brokerBuySellDiff   買賣家數差（買進家數－賣出家數；負＝籌碼集中、正＝分散）
#   brokerMainNet       主力買賣超（分點買賣超前 15 名合計，張）
#   brokerConcentration 集中度% ＝ 主力買賣超 ÷ 成交量 × 100（腳本計算）
#   brokerDiff5d        近 5 日家數差合計（由 data/branch_history.json 累積計算）
#   brokerDate          資料日期；brokerSource 來源註記（手動維護時填）
#   govBrokerNet        八大官股買賣超（張）；sblNet 借券賣淨額（張）
#                       同樣無公開自動來源，僅手動維護，未填前端顯示「—」
# 無公開自動來源（見檔頭說明），數值由站長查證後填 data/fundamentals.json。

def apply_branch_fields(stocks, branch_history, data_date):
    """累積家數差歷史、計算集中度與近 5 日家數差。回傳覆蓋統計供 meta 標示。"""
    covered, latest_date = 0, None
    for code, s in stocks.items():
        if s.get("brokerBuySellDiff") is not None:
            covered += 1
            bdate = s.get("brokerDate") or data_date
            if parse_iso_date(bdate):
                latest_date = max(latest_date or bdate, bdate)
                hist = [h for h in branch_history.get(code, [])
                        if h.get("date") != bdate]
                hist.append({"date": bdate, "diff": s["brokerBuySellDiff"]})
                hist.sort(key=lambda h: h["date"])
                branch_history[code] = hist[-10:]
        if (s.get("brokerConcentration") is None
                and s.get("brokerMainNet") is not None and s.get("volume")):
            s["brokerConcentration"] = round(
                s["brokerMainNet"] / s["volume"] * 100, 1)
        hist = branch_history.get(code) or []
        if s.get("brokerDiff5d") is None and hist:
            last5 = hist[-5:]
            s["brokerDiff5d"] = sum(h["diff"] for h in last5)
            s["brokerDiffDays"] = len(last5)
    return {"covered": covered, "total": len(stocks), "date": latest_date,
            "source": "manual" if covered else None}


def merge_fundamentals(stocks):
    """合併 data/fundamentals.json（季報類欄位，可手動/另行維護）。

    支援欄位：epsYoY, threeRatesUp, grossProfitYoY, grossProfitQoQ,
    grossMargin, grossMarginUp2Q, revenueQuarters, rev3mAvg, rev12mAvg,
    sharesOutstanding, industry，以及持股結構備援欄位 foreignHoldingRatio /
    foreignHoldingDate / bigHolder400Ratio / bigHolder1000Ratio / holderDate
    （自動抓取成功時以自動值為準，手動值僅在缺漏時補上）、
    上個月持股比備援 foreignHoldingPrevRatio / foreignHoldingPrevDate /
    bigHolder400PrevRatio / bigHolder1000PrevRatio / holderPrevDate
    （快照累積未滿一個月時可手動補查證過的上月值），
    以及買賣家數差／分點主力欄位 brokerBuySellDiff / brokerMainNet /
    brokerConcentration / brokerDiff5d / brokerDate / brokerSource /
    govBrokerNet（八大官股）/ sblNet（借券賣）
    （無公開自動來源，見檔頭說明；集中度與近 5 日家數差可由腳本計算，
    手動值存在時以手動值為準）。
    檔案不存在時全部留空，不影響其他功能。
    """
    fund = load_json("fundamentals.json", {})
    for code, fields in (fund.get("stocks") or {}).items():
        if code in stocks and isinstance(fields, dict):
            for k, v in fields.items():
                # 自動抓到的比率不要配上手動填的日期，避免日期與數值對不上
                if k == "foreignHoldingDate" and stocks[code].get("foreignHoldingRatio") is not None:
                    continue
                if k == "holderDate" and stocks[code].get("bigHolder400Ratio") is not None:
                    continue
                stocks[code].setdefault(k, v)


def main():
    stocks = {}
    errors = []
    data_date = datetime.now(TPE).strftime("%Y-%m-%d")

    steps = [
        ("上市個股", lambda: fetch_twse_stocks(stocks)),
        ("上櫃個股", lambda: fetch_tpex_stocks(stocks)),
        ("本益比/殖利率", lambda: fetch_valuation(stocks)),
        ("三大法人（上市）", lambda: fetch_institutional(stocks)),
        ("三大法人（上櫃）", lambda: fetch_tpex_institutional(stocks)),
        ("融資融券", lambda: fetch_margin(stocks)),
        ("外資持股比（上市）", lambda: fetch_foreign_holding_twse(stocks)),
        ("外資持股比（上櫃）", lambda: fetch_foreign_holding_tpex(stocks)),
        ("集保大戶持股比（週）", lambda: fetch_tdcc_holders(stocks)),
        ("月營收", lambda: fetch_monthly_revenue(stocks)),
    ]
    for name, fn in steps:
        try:
            result = fn()
            if name == "上市個股" and result:
                data_date = result
            print(f"[ok] {name}")
        except Exception as e:  # 單一來源失敗不中斷
            errors.append(f"{name}: {e}")
            print(f"[warn] {name} 失敗：{e}", file=sys.stderr)

    if not stocks:
        print("所有個股來源皆失敗，保留既有 data/*.json 不覆蓋。", file=sys.stderr)
        return 1

    # 持股比例快照：先記錄本次自動抓到的值（手動備援值不入快照，避免污染比較基準），
    # 外資上月值嘗試以 MI_QFIIS 歷史日期回補；集保大戶比無歷史來源，靠每週累積。
    holdings_history = load_json("holdings_history.json", {})
    record_holdings_snapshot(stocks, holdings_history, data_date)
    try:
        backfill_foreign_prev_month(holdings_history, data_date)
    except Exception as e:  # 回補失敗不中斷，上月比較改靠快照累積
        errors.append(f"外資持股比上月回補: {e}")
        print(f"[warn] 外資持股比上月回補失敗：{e}", file=sys.stderr)
    save_json_compact("holdings_history.json", holdings_history)

    merge_fundamentals(stocks)
    apply_holdings_comparison(stocks, holdings_history)
    branch_history = load_json("branch_history.json", {})
    branch_coverage = apply_branch_fields(stocks, branch_history, data_date)
    save_json_compact("branch_history.json", branch_history)
    history = load_json("history.json", {})
    compute_indicators(stocks, history, data_date)
    save_json("history.json", history)

    for s in stocks.values():
        s.pop("_revMonth", None)
        s.pop("_revYM", None)
        s.setdefault("industry", None)

    meta = {
        "dataDate": data_date,
        "updatedAt": datetime.now(TPE).strftime("%Y-%m-%d %H:%M") + " (Asia/Taipei)",
        "sample": False,
        "sourceErrors": errors,
        # 持股結構資料日期（集保為週資料，與 dataDate 不同屬正常）
        "foreignHoldingDate": max((s["foreignHoldingDate"] for s in stocks.values()
                                   if s.get("foreignHoldingDate")), default=None),
        "holderDate": max((s["holderDate"] for s in stocks.values()
                           if s.get("holderDate")), default=None),
        # 持股上月比較累積狀態（集保週快照約 4 期後才有上月比較）
        "holdingsHistory": {
            "foreignSnapshots": len(holdings_history.get("foreign") or {}),
            "holderSnapshots": len(holdings_history.get("holders") or {}),
        },
        # 買賣家數差覆蓋範圍（無公開自動來源，僅手動維護個股；前端據此誠實標示）
        "branchCoverage": branch_coverage,
    }
    save_json("stocks.json", {"meta": meta,
                              "stocks": sorted(stocks.values(), key=lambda x: x["code"])})

    # 市場總覽
    indices, flows = [], []
    for name, fn in [("指數", fetch_indices), ("法人金額", fetch_institutional_amount)]:
        try:
            if name == "指數":
                indices = fn()
            else:
                flows = fn()
            print(f"[ok] {name}")
        except Exception as e:
            errors.append(f"{name}: {e}")
            print(f"[warn] {name} 失敗：{e}", file=sys.stderr)

    up = sum(1 for s in stocks.values() if (s.get("changePct") or 0) > 0)
    down = sum(1 for s in stocks.values() if (s.get("changePct") or 0) < 0)
    flat = len(stocks) - up - down
    breadth = {
        "up": up, "down": down, "flat": flat,
        "limitUp": sum(1 for s in stocks.values() if (s.get("changePct") or 0) >= 9.5),
        "limitDown": sum(1 for s in stocks.values() if (s.get("changePct") or 0) <= -9.5),
    }
    # 產業熱力圖：以個股產業別彙總（無產業別者歸「其他」）
    ind = {}
    for s in stocks.values():
        key = s.get("industry") or "其他"
        bucket = ind.setdefault(key, {"name": key, "turnoverValue": 0.0, "_w": 0.0, "_wp": 0.0})
        tv = s.get("turnoverValue") or 0
        bucket["turnoverValue"] += tv
        if s.get("changePct") is not None and tv:
            bucket["_w"] += tv
            bucket["_wp"] += tv * s["changePct"]
    industries = []
    for b in ind.values():
        industries.append({
            "name": b["name"],
            "turnoverValue": round(b["turnoverValue"], 1),
            "changePct": round(b["_wp"] / b["_w"], 2) if b["_w"] else None,
        })
    industries.sort(key=lambda x: -x["turnoverValue"])

    # 加權指數歷史序列（逐日累積）
    market = load_json("market.json", {})
    series = [p for p in market.get("taiexSeries", []) if not market.get("meta", {}).get("sample")]
    taiex = next((i for i in indices if i["name"] == "加權指數"), None)
    if taiex and taiex.get("value") is not None:
        if not series or series[-1]["date"] != data_date:
            series.append({"date": data_date, "close": taiex["value"]})
        else:
            series[-1]["close"] = taiex["value"]
    save_json("market.json", {
        "meta": meta, "indices": indices, "taiexSeries": series[-120:],
        "institutional": flows, "breadth": breadth, "industries": industries[:24],
    })
    print(f"完成：{len(stocks)} 檔，資料日期 {data_date}，來源警告 {len(errors)} 項")
    return 0


if __name__ == "__main__":
    sys.exit(main())
