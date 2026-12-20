#!/usr/bin/env python3
"""主動式 ETF 每日持股（PCF）抓取與「ETF主動出擊」策略資料。

定義（Chia 截圖 #9284）：近 1 天主動 ETF[26 檔]買超超過 400 張。
買超張數 = 各檔 ETF 今日持股股數 - 前一揭露日持股股數，加總後 /1000。
另計算「單位數調整後」買超（今日股數 - 昨日股數 * 今日單位數/昨日單位數），
用來標示申購/贖回造成的被動增減；策略篩選以實際持股增減（市場實際買盤）為準。

來源（各投信官網每日 PCF/申購買回清單，公開免登入）：
  群益 capitalfund CFWeb API、野村 nomurafunds ETFAPI、第一金 fsitc WebAPI、
  富邦 websys.fsit HTML、台新 tsit HTML、兆豐 megafunds HTML、
  永豐 sinopac HTML、統一 ezmoney、復華 fhtrust。
抓不到的投信（SPA/WAF 未破解）誠實列入涵蓋缺口，不編造、不繞過防護。

快照累積在 data/active_etf_history.json（每檔保留最近 12 個揭露日），
HTML 只有最新一日的來源靠快照累積算增減；API 可指定日期者直接回補前一日。
"""
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
TPE = timezone(timedelta(hours=8))
UA = {"User-Agent": "Mozilla/5.0 (tidebot-public active-etf fetch)"}

# Chia 截圖 26 檔主動 ETF（順序照截圖）
ACTIVE_ETFS = [
    "00400A", "00401A", "00403A", "00404A", "00405A", "00406A", "00407A",
    "00408A", "00410A", "00980A", "00981A", "00982A", "00983A", "00984A",
    "00985A", "00986A", "00987A", "00988A", "00991A", "00992A", "00993A",
    "00994A", "00995A", "00996A", "00997A", "00999A",
]
ETF_NAMES = {
    "00400A": "主動國泰動能高息", "00401A": "主動摩根台灣鑫收",
    "00403A": "主動統一升級50", "00404A": "主動聯博動能50",
    "00405A": "主動富邦台灣龍耀", "00406A": "主動中信台灣收益",
    "00407A": "主動凱基台灣", "00408A": "主動第一金優股息",
    "00410A": "主動永豐科技趨勢", "00980A": "主動野村臺灣優選",
    "00981A": "主動統一台股增長", "00982A": "主動群益台灣強棒",
    "00983A": "主動中信ARK創新", "00984A": "主動安聯台灣高息",
    "00985A": "主動野村台灣50", "00986A": "主動台新龍頭成長",
    "00987A": "主動台新優勢成長", "00988A": "主動統一全球創新",
    "00991A": "主動復華未來50", "00992A": "主動群益科技創新",
    "00993A": "主動安聯台灣", "00994A": "主動第一金台股優",
    "00995A": "主動中信台灣卓越", "00996A": "主動兆豐台灣豐收",
    "00997A": "主動群益美國增長", "00999A": "主動野村臺灣高息",
}
# 已驗證可抓的來源對照；不在此表者為缺口（國泰/摩根/聯博/中信/凱基/安聯）
CAPITAL_FUND_ID = {"00982A": "399", "00992A": "500", "00997A": "502"}
NOMURA = {"00980A", "00985A", "00999A"}
FSITC_FUND_ID = {"00994A": "182", "00408A": "183"}
EZMONEY_FUND_CODE = {"00981A": "49YTW", "00403A": "63YTW"}
HTML_SOURCES = {  # 伺服器渲染 HTML（最新一日，靠快照累積）
    "00405A": "https://websys.fsit.com.tw/FubonETF/Fund/Assets.aspx?stkId=00405A",
    "00986A": "https://www.tsit.com.tw/ETF/Home/ETFSeriesDetail/00986A",
    "00987A": "https://www.tsit.com.tw/ETF/Home/ETFSeriesDetail/00987A",
    "00996A": "https://www.megafunds.com.tw/MEGA/etf/etf_product.aspx?id=23",
    "00410A": "https://sitc.sinopac.com/SinopacEtfs/Etfs/SinglePcf/00410A",
    "00407A": "https://www.kgifund.com.tw/Fund/Detail?fundID=J024",
}


def _req(url, data=None, headers=None, timeout=30):
    h = dict(UA)
    if headers:
        h.update(headers)
    body = None
    if data is not None:
        body = json.dumps(data).encode()
        h.setdefault("Content-Type", "application/json; charset=utf-8")
    last = None
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, data=body, headers=h)
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read().decode("utf-8-sig", "replace")
        except Exception as e:  # 連線被切/暫時維護時重試，403 不重試
            last = e
            if getattr(e, "code", None) in (401, 403, 404):
                raise
            if attempt < 2:
                time.sleep(1.5 * (attempt + 1))
    raise last


def _num(v):
    if v is None:
        return None
    s = str(v).replace(",", "").replace("%", "").strip()
    try:
        return float(s)
    except ValueError:
        return None


def _iso_date(s):
    """各種日期格式 -> YYYY-MM-DD；抓不到回 None。"""
    if not s:
        return None
    s = str(s).strip()
    m = re.search(r"(20\d{2})[/-](\d{1,2})[/-](\d{1,2})", s)
    if m:
        return f"{m.group(1)}-{int(m.group(2)):02d}-{int(m.group(3)):02d}"
    m = re.search(r"\b(20\d{2})(\d{2})(\d{2})\b", s)
    if m:
        return f"{m.group(1)}-{m.group(2)}-{m.group(3)}"
    return None


def _clean_code(raw):
    """持股代號正規化：去 TT/CH 等字尾，只留台股代號型式。"""
    c = str(raw or "").strip().upper()
    c = re.sub(r"\s*(TT|TW|CH|HK|US|JP)$", "", c).strip()
    return c if re.fullmatch(r"\d{4,6}[A-Z]?", c) else None


def _snap(date, units, holdings, min_holdings=5):
    holdings = {c: int(round(v)) for c, v in holdings.items()
                if c and v is not None and v != 0}
    if not date or len(holdings) < min_holdings:
        return None
    return {"date": date, "units": units, "holdings": holdings}


# ---------- 各投信抓取（回傳 snapshot dict 或 None） ----------

def fetch_capital(etf, date_str=None):
    fid = CAPITAL_FUND_ID[etf]
    txt = _req("https://www.capitalfund.com.tw/CFWeb/api/etf/buyback",
               data={"fundId": fid, "date": date_str})
    d = json.loads(txt)
    if isinstance(d, dict) and isinstance(d.get("data"), dict):
        d = d["data"]
    pcf = d.get("pcf") or {}
    stocks = d.get("stocks") or []
    holdings = {}
    for s in stocks:
        code = _clean_code(s.get("stocNo") or s.get("stockNo") or s.get("code"))
        shares = _num(s.get("share") if s.get("share") is not None
                      else s.get("shares"))
        if code and shares:
            holdings[code] = shares
    # date2=淨值/持股基準日，date1=次一交易日（PCF 適用日）
    date = _iso_date(pcf.get("date2") or d.get("date") or date_str)
    return _snap(date, _num(pcf.get("totUnit") or d.get("totUnit")), holdings,
                 min_holdings=0 if stocks else 5)


def fetch_nomura(etf, date_str=None):
    base = "https://www.nomurafunds.com.tw/API/ETFAPI/api/Fund/"
    if not date_str:
        txt = _req(base + "GetFundTradeInfoDate",
                   data={"FundNo": etf, "Type": 2})
        d = json.loads(txt)
        dates = []
        def collect(x):
            if isinstance(x, dict):
                for v in x.values():
                    collect(v)
            elif isinstance(x, list):
                for v in x:
                    collect(v)
            elif isinstance(x, str):
                iso = _iso_date(x)
                if iso:
                    dates.append(iso)
        collect(d)
        dates = sorted(set(dates), reverse=True)
        if not dates:
            return None
        date_str = dates[0]
    txt = _req(base + "GetFundTradeInfo",
               data={"FundNo": etf, "Type": 2, "Date": date_str})
    d = json.loads(txt)
    if isinstance(d, dict) and isinstance(d.get("Entries"), (dict, list)):
        d = d["Entries"]
    if isinstance(d, dict) and isinstance(d.get("Data"), (dict, list)):
        d = d["Data"]
    if isinstance(d, list):
        d = d[0] if d else {}
    stocks = d.get("Stocks") or d.get("stocks") or []
    holdings = {}
    for s in stocks:
        code = _clean_code(s.get("CStockCode") or s.get("CStockNo")
                           or s.get("StockNo") or s.get("stocNo")
                           or s.get("Code"))
        shares = None
        for k in ("CQuantity", "CShares", "Shares", "share",
                  "CStockShares", "Qty"):
            if s.get(k) is not None:
                shares = _num(s.get(k))
                break
        if code and shares:
            holdings[code] = shares
    # CPcfdate=PCF 適用日（次一交易日），CNavDt=持股基準日
    date = _iso_date(d.get("CNavDt") or d.get("CDate") or d.get("Date"))
    units = _num(d.get("CAnceTotalIssues") or d.get("TotalIssues"))
    return _snap(date, units, holdings)


def nomura_dates(etf):
    txt = _req("https://www.nomurafunds.com.tw/API/ETFAPI/api/Fund/"
               "GetFundTradeInfoDate", data={"FundNo": etf, "Type": 2})
    dates = set(re.findall(r"20\d{2}[/-]\d{1,2}[/-]\d{1,2}", txt))
    return sorted((_iso_date(x) for x in dates), reverse=True)


def fetch_fsitc(etf, date_str=None):
    fid = FSITC_FUND_ID[etf]
    txt = _req("https://www.fsitc.com.tw/WebAPI.aspx/Get_hd",
               data={"pStrFundID": fid, "pStrDate": date_str or ""})
    d = json.loads(txt)
    rows = d.get("d") if isinstance(d, dict) else d
    if isinstance(rows, str):
        rows = json.loads(rows)
    holdings, date = {}, None
    for r in rows or []:
        if str(r.get("group")) not in ("1", "01", ""):
            continue
        code = _clean_code(r.get("A"))
        shares = _num(r.get("D"))
        if code and shares:
            holdings[code] = shares
        date = date or _iso_date(r.get("sdate"))
    return _snap(date or _iso_date(date_str), None, holdings)


def _html_text(html):
    html = re.sub(r"(?is)<(script|style)[^>]*>.*?</\1>", " ", html)
    text = re.sub(r"(?s)<[^>]+>", "\n", html)
    text = (text.replace("&nbsp;", " ").replace("&amp;", "&")
            .replace("&lt;", "<").replace("&gt;", ">"))
    return [ln.strip() for ln in text.splitlines() if ln.strip()]


def parse_html_holdings(html, today, min_holdings=5):
    """通用 HTML 持股表解析：逐列找 代號/名稱/股數(/權重)。"""
    lines = _html_text(html)
    holdings = {}
    # 日期：取頁面中最新的合理日期（不晚於今天+1）
    dates = [d for d in (_iso_date(x) for x in
             re.findall(r"20\d{2}[/-]\d{1,2}[/-]\d{1,2}", html)) if d]
    dates = [d for d in dates if d <= today]
    date = max(dates) if dates else None
    units = None
    for i, ln in enumerate(lines):
        if units is None and ("已發行受益權單位" in ln or "在外流通單位" in ln
                              or "受益權單位總數" in ln):
            for j in range(i, min(i + 3, len(lines))):
                v = _num(re.sub(r"[^\d.]", "", lines[j]))
                if v and v > 1_000_000:
                    units = v
                    break
        code = _clean_code(ln)
        if not code:
            continue
        # 代號後幾列找股數：第一個 >=100 的整數（排除權重小數與年份）
        for j in range(i + 1, min(i + 6, len(lines))):
            raw = lines[j].replace(",", "")
            if re.fullmatch(r"\d+(\.0+)?", raw):
                v = float(raw)
                if v >= 100 and not (2020 <= v <= 2030):
                    if code not in holdings or v > holdings[code]:
                        holdings[code] = v
                    break
            if _clean_code(lines[j]):
                break
    return _snap(date, units, holdings, min_holdings)


def fetch_html(etf, today):
    # 全球型 ETF 台股持股可能只有 1 檔，放寬最少檔數
    return parse_html_holdings(_req(HTML_SOURCES[etf], timeout=40), today,
                               min_holdings=1)


def fetch_ezmoney(etf, date_str=None):
    """統一投信：ETF/Fund/Info 頁的投資組合 API（待驗證端點時回 None）。"""
    return None


FHTRUST_FUND_ID = {"00991A": "ETF23"}


def fetch_fhtrust(etf, date_str=None):
    """復華投信資產明細 API（可指定歷史日）。

    GET /api/assets?fundID=ETF23&qDate=2026/12/18
    result[0].dDate=持股基準日、pcf_FundQissue=發行單位數、
    detail[]（ftype=股票）stockid/qshare=代號/持股股數。
    """
    q = urllib.parse.urlencode(
        {"fundID": FHTRUST_FUND_ID[etf], "qDate": date_str or ""})
    txt = _req("https://www.fhtrust.com.tw/api/assets?" + q)
    d = json.loads(txt)
    rows = d.get("result") or []
    if not rows:
        return None
    r = rows[0]
    holdings = {}
    for x in r.get("detail") or []:
        if x.get("ftype") != "股票":
            continue
        code = _clean_code(x.get("stockid"))
        shares = _num(x.get("qshare"))
        if code and shares:
            holdings[code] = shares
    return _snap(_iso_date(r.get("dDate")),
                 _num(r.get("pcf_FundQissue")), holdings)


FETCHERS = {}
for _e in CAPITAL_FUND_ID:
    FETCHERS[_e] = ("capital", fetch_capital)
for _e in NOMURA:
    FETCHERS[_e] = ("nomura", fetch_nomura)
for _e in FSITC_FUND_ID:
    FETCHERS[_e] = ("fsitc", fetch_fsitc)
for _e in HTML_SOURCES:
    FETCHERS[_e] = ("html", None)
for _e in FHTRUST_FUND_ID:
    FETCHERS[_e] = ("fhtrust", fetch_fhtrust)


def _prev_day_candidates(date_iso, back=6):
    # PCF 參數日對應前一交易日持股（如參數 12/18 -> 持股基準 12/17），
    # 故從基準日本身開始往前試，取第一個基準日 < 最新日的快照。
    d = datetime.strptime(date_iso, "%Y-%m-%d").date()
    return [(d - timedelta(days=i)).isoformat() for i in range(0, back + 1)]


def collect_snapshots(today, history):
    """抓各 ETF 最新快照，API 可指定日期者一併回補前一揭露日。"""
    errors = {}
    for etf in ACTIVE_ETFS:
        kind = FETCHERS.get(etf, (None, None))[0]
        if not kind:
            continue
        snaps = history.setdefault(etf, {})
        try:
            if kind == "html":
                snap = fetch_html(etf, today)
                if snap:
                    snaps[snap["date"]] = snap
            elif kind == "nomura":
                for ds in nomura_dates(etf)[:3]:
                    snap = fetch_nomura(etf, ds)
                    if snap:
                        snaps[snap["date"]] = snap
            elif kind == "capital":
                snap = fetch_capital(etf)
                if snap:
                    snaps[snap["date"]] = snap
                    for cand in _prev_day_candidates(snap["date"]):
                        try:
                            prev = fetch_capital(etf, cand.replace("-", "/"))
                        except Exception:
                            prev = None
                        if prev and prev["date"] < snap["date"]:
                            snaps[prev["date"]] = prev
                            break
            elif kind == "fhtrust":
                snap = fetch_fhtrust(etf, today.replace("-", "/"))
                if snap:
                    snaps[snap["date"]] = snap
                    for cand in _prev_day_candidates(snap["date"])[1:]:
                        try:
                            prev = fetch_fhtrust(etf, cand.replace("-", "/"))
                        except Exception:
                            prev = None
                        if prev and prev["date"] < snap["date"]:
                            snaps[prev["date"]] = prev
                            break
            elif kind == "fsitc":
                snap = fetch_fsitc(etf)
                if snap:
                    snaps[snap["date"]] = snap
                    for cand in _prev_day_candidates(snap["date"]):
                        try:
                            prev = fetch_fsitc(etf, cand.replace("-", "/"))
                        except Exception:
                            prev = None
                        if prev and prev["date"] < snap["date"]:
                            snaps[prev["date"]] = prev
                            break
        except Exception as e:
            errors[etf] = str(e)[:120]
        # 只保留最近 12 個揭露日
        for old in sorted(snaps)[:-12]:
            del snaps[old]
    return errors


def compute_active_etf(history, data_date):
    """回傳 (per_stock, coverage)。per_stock[code] = 欄位 dict。"""
    per_stock = {}
    covered, missing, no_prev, stale = [], [], [], []
    latest_dates = []
    for etf in ACTIVE_ETFS:
        snaps = history.get(etf) or {}
        dates = sorted(snaps)
        if etf not in FETCHERS:
            missing.append(etf)
            continue
        if len(dates) < 2:
            (no_prev if dates else missing).append(etf)
            continue
        prev, cur = snaps[dates[-2]], snaps[dates[-1]]
        if cur["date"] < data_date:
            stale.append(f"{etf}({cur['date']})")
        covered.append(etf)
        latest_dates.append(cur["date"])
        ratio = None
        if cur.get("units") and prev.get("units"):
            ratio = cur["units"] / prev["units"]
        codes = set(cur["holdings"]) | set(prev["holdings"])
        for code in codes:
            diff = cur["holdings"].get(code, 0) - prev["holdings"].get(code, 0)
            if diff == 0:
                continue
            adj = None
            if ratio:
                adj = cur["holdings"].get(code, 0) - \
                    prev["holdings"].get(code, 0) * ratio
            row = per_stock.setdefault(code, {
                "activeEtfBuyLots": 0.0, "activeEtfAdjLots": 0.0,
                "_adjKnown": True, "activeEtfDetail": []})
            row["activeEtfBuyLots"] += diff / 1000.0
            if adj is None:
                row["_adjKnown"] = False
            else:
                row["activeEtfAdjLots"] += adj / 1000.0
            row["activeEtfDetail"].append(
                {"etf": etf, "lots": round(diff / 1000.0, 1)})
    for row in per_stock.values():
        row["activeEtfBuyLots"] = round(row["activeEtfBuyLots"], 1)
        row["activeEtfAdjLots"] = (round(row["activeEtfAdjLots"], 1)
                                   if row.pop("_adjKnown") else None)
        row["activeEtfDetail"].sort(key=lambda x: -abs(x["lots"]))
        row["activeEtfDetail"] = row["activeEtfDetail"][:6]
        row["activeEtfBuyCount"] = sum(
            1 for x in row["activeEtfDetail"] if x["lots"] > 0)
    coverage = {
        "covered": len(covered), "total": len(ACTIVE_ETFS),
        "coveredEtfs": covered, "missingEtfs": missing,
        "noPrevEtfs": no_prev, "staleEtfs": stale,
        "date": max(latest_dates) if latest_dates else None,
        "names": {e: ETF_NAMES[e] for e in ACTIVE_ETFS},
    }
    return per_stock, coverage


def apply_active_etf(stocks, data_date):
    """抓取+計算+寫入個股欄位，回傳 coverage（供 meta）。"""
    hist_path = os.path.join(DATA, "active_etf_history.json")
    try:
        with open(hist_path, encoding="utf-8") as f:
            history = json.load(f)
    except Exception:
        history = {}
    errors = collect_snapshots(data_date, history)
    os.makedirs(DATA, exist_ok=True)
    with open(hist_path, "w", encoding="utf-8") as f:
        json.dump(history, f, ensure_ascii=False, separators=(",", ":"))
    per_stock, coverage = compute_active_etf(history, data_date)
    coverage["errors"] = errors
    for code, s in stocks.items():
        row = per_stock.get(code)
        s["activeEtfBuyLots"] = row["activeEtfBuyLots"] if row else None
        s["activeEtfAdjLots"] = row["activeEtfAdjLots"] if row else None
        s["activeEtfDetail"] = row["activeEtfDetail"] if row else None
        s["activeEtfDate"] = coverage["date"]
    # 主動ETF前十大成分股（依持股市值，占比以已知持股市值合計估算）
    for etf_code, snaps in (history or {}).items():
        s = stocks.get(etf_code)
        if not s or not isinstance(snaps, dict) or not snaps:
            continue
        day = max(snaps)
        hold = (snaps.get(day) or {}).get("holdings") or {}
        rows = []
        for code, lots in hold.items():
            st = stocks.get(code)
            price = (st or {}).get("close")
            if lots and price:
                rows.append((lots * price, code, lots))
        total = sum(r[0] for r in rows)
        if rows and total:
            rows.sort(reverse=True)
            s["etfTopHoldings"] = [
                {"code": code, "name": (stocks.get(code) or {}).get("name"),
                 "lots": int(lots), "weight": round(val / total * 100, 2)}
                for val, code, lots in rows[:10]]
            s["etfHoldingsDate"] = day
    hits = [c for c, r in per_stock.items() if r["activeEtfBuyLots"] > 400]
    print(f"[ok] 主動ETF持股：涵蓋 {coverage['covered']}/{coverage['total']} 檔"
          f"（缺 {','.join(coverage['missingEtfs']) or '無'}；"
          f"無前日 {','.join(coverage['noPrevEtfs']) or '無'}），"
          f"買超>400張 {len(hits)} 檔")
    return coverage


if __name__ == "__main__":
    # 獨立執行：更新既有 data/stocks.json 的主動ETF欄位（不重抓全市場）
    path = os.path.join(DATA, "stocks.json")
    with open(path, encoding="utf-8") as f:
        payload = json.load(f)
    stocks = {s["code"]: s for s in payload["stocks"]}
    data_date = payload["meta"]["dataDate"]
    cov = apply_active_etf(stocks, data_date)
    payload["meta"]["activeEtfCoverage"] = cov
    with open(path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=1)
    hits = sorted((s for s in stocks.values()
                   if (s.get("activeEtfBuyLots") or 0) > 400),
                  key=lambda s: -s["activeEtfBuyLots"])
    for s in hits:
        print(s["code"], s["name"], s["activeEtfBuyLots"],
              "adj", s.get("activeEtfAdjLots"), s.get("activeEtfDetail"))
    print(json.dumps(cov, ensure_ascii=False))
