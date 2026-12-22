#!/usr/bin/env python3
"""主動式 ETF 每日持股（PCF）抓取與「ETF主動出擊」策略資料。

定義（Chia 2026-12-21 決定擴充）：近 1 天主動 ETF[41 檔股票型]買超超過 400 張。
買超張數 = 各檔 ETF 今日持股股數 - 前一揭露日持股股數，加總後 /1000。
另計算「單位數調整後」買超（今日股數 - 昨日股數 * 今日單位數/昨日單位數），
用來標示申購/贖回造成的被動增減；策略篩選以實際持股增減（市場實際買盤）為準。

來源（各投信官網每日 PCF/申購買回清單，公開免登入）：
  群益 capitalfund、野村 nomurafunds、第一金 fsitc、富邦/台新/永豐/凱基 HTML、
  復華 fhtrust、統一 ezmoney 內嵌 JSON、中信 ctbcinvestments API（匿名訪客 token）、
  安聯 allianzgi webapi（AntiForgery）、摩根 jpmorgan PCF xlsx、國泰 cwapi、
  聯博 abfunds 官方 PCF 頁、兆豐 megafunds 官方 PCF 頁（trade_pcf）。
  國泰/聯博/兆豐本機出口被 WAF 擋（403/連線中斷），管線環境每輪試抓官方入口，
  抓到自動進快照；抓不到誠實列入涵蓋缺口，不編造、不繞防護。
  清單核對（2026-12-21 Chia 提供證交所主動式ETF列表頁並決定全部加）：
  股票型 A 共 41 檔全納入持股頁與策略（債券型 D 不納入）；玉山 00413A、
  施羅德 00419A、元大 00990A 官方入口尚未破解，誠實列缺口不編造。

快照累積在 data/active_etf_history.json（每檔保留最近 12 個揭露日），
HTML 只有最新一日的來源靠快照累積算增減；API 可指定日期者直接回補前一日。

快照驗證與自動修正（Chia 2026-12-21：快照不一定對，自動重新更新）：
每一輪先稽核已存快照（單位數被誤解析成日期數字、持股檔數異常驟減的
疑似殘缺快照、未來日期），有問題的先清掉；再向各投信官網重新抓取，
同日期快照與已存不同時以官網最新回應覆寫並記錄修正。抓回的快照先
驗證（日期不超前、持股檔數與歷史中位數相比不驟減/暴增）才存，
疑似殘缺解析不覆寫既有好快照、改重抓一次，仍不合格就保留舊快照並
記錄拒絕原因。專用排程（active-etf-update.yml，盤後多次＋上傳更新包
即觸發）以 ACTIVE_ETF_VERIFY=deep 深驗證：可指定日期的來源每輪重抓
最近 4 個揭露日逐日覆寫核對，錯誤快照自動被官網正確值取代。
"""
import html as _html
import http.cookiejar
import io
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
import zipfile
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
TPE = timezone(timedelta(hours=8))
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
      "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36"}

# 主動 ETF 股票型 41 檔（Chia 2026-12-21：全部41檔都加，策略也用41檔）
ACTIVE_ETFS = [
    "00400A", "00401A", "00402A", "00403A", "00404A", "00405A", "00406A",
    "00407A", "00408A", "00409A", "00410A", "00411A", "00412A", "00413A",
    "00415A", "00416A", "00418A", "00419A", "00420A", "00421A", "00422A",
    "00980A", "00981A", "00982A", "00983A", "00984A", "00985A", "00986A",
    "00987A", "00988A", "00989A", "00990A", "00991A", "00992A", "00993A",
    "00994A", "00995A", "00996A", "00997A", "00998A", "00999A",
]
ETF_NAMES = {
    "00400A": "主動國泰動能高息", "00401A": "主動摩根台灣鑫收",
    "00402A": "主動安聯美國科技", "00409A": "主動復華全球50",
    "00411A": "主動統一前沿科技", "00412A": "主動安聯亞半導體",
    "00413A": "主動玉山關鍵科技", "00415A": "主動群益核心50",
    "00416A": "主動台新臺灣中小", "00418A": "主動復華台灣新星",
    "00419A": "主動施羅德AI台股", "00420A": "主動野村亞洲科技",
    "00421A": "主動摩根日本鑫收", "00422A": "主動摩根歐洲鑫收",
    "00989A": "主動摩根美國科技", "00990A": "主動元大AI新經濟",
    "00998A": "主動復華金融股息",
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
CAPITAL_FUND_ID = {"00982A": "399", "00992A": "500", "00997A": "502", "00415A": "504"}
NOMURA = {"00980A", "00985A", "00999A", "00420A"}
FSITC_FUND_ID = {"00994A": "182", "00408A": "183"}
HTML_SOURCES = {  # 伺服器渲染 HTML（最新一日，靠快照累積）
    "00405A": "https://websys.fsit.com.tw/FubonETF/Fund/Assets.aspx?stkId=00405A",
    "00986A": "https://www.tsit.com.tw/ETF/Home/ETFSeriesDetail/00986A",
    "00987A": "https://www.tsit.com.tw/ETF/Home/ETFSeriesDetail/00987A",
    "00416A": "https://www.tsit.com.tw/ETF/Home/ETFSeriesDetail/00416A",
    # 兆豐官方申購買回清單（PCF）頁；聯博官方 PCF 頁（ISIN TW00000404A5）
    "00996A": "https://www.megafunds.com.tw/MEGA/etf/trade_pcf.aspx",
    "00404A": "https://www.abfunds.com.tw/zh-tw/etfs/pcf.TW00000404A5.html",
    "00410A": "https://sitc.sinopac.com/SinopacEtfs/Etfs/SinglePcf/00410A",
    "00407A": "https://www.kgifund.com.tw/Fund/Detail?fundID=J024",
}


_OPENER = urllib.request.build_opener(
    urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))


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
            try:
                import requests
            except ImportError:
                requests = None
            if requests is not None:
                # 部分投信站（ezmoney/中信）對 urllib 的 TLS/cookie 處理回
                # 302 迴圈/403，requests session 可正常取得公開頁面
                global _SESSION
                try:
                    sess = _SESSION
                except NameError:
                    sess = _SESSION = requests.Session()
                r = sess.request("POST" if body else "GET", url, data=body,
                                 headers=h, timeout=timeout)
                r.raise_for_status()
                return r.content.decode("utf-8-sig", "replace")
            req = urllib.request.Request(url, data=body, headers=h)
            with _OPENER.open(req, timeout=timeout) as r:
                return r.read().decode("utf-8-sig", "replace")
        except Exception as e:  # 連線被切/暫時維護時重試，403 不重試
            last = e
            code = getattr(e, "code", None) or getattr(
                getattr(e, "response", None), "status_code", None)
            if code in (401, 403, 404):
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
    # 只接受台股尾碼；海外數字代號（如 6857 JP）不可誤認為台股
    c = re.sub(r"\s*(TT|TW)$", "", c).strip()
    return c if re.fullmatch(r"\d{4,6}[A-Z]?", c) else None


def _sanitize_units(units):
    """單位數合理性：擋掉被誤解析的日期數字（如 20261218）與異常小值。"""
    u = _num(units)
    if not u or u < 1000:
        return None
    s = str(int(u)) if u == int(u) else ""
    if re.fullmatch(r"20\d{6}", s):
        try:
            datetime.strptime(s, "%Y%m%d")
            return None  # 是日期不是單位數（00410A HTML 解析曾誤抓）
        except ValueError:
            pass
    return u


def _snap(date, units, holdings, min_holdings=5):
    holdings = {c: int(round(v)) for c, v in holdings.items()
                if c and v is not None and v > 0}
    if not date or len(holdings) < min_holdings:
        return None
    return {"date": date, "units": _sanitize_units(units),
            "holdings": holdings}


# ---------- 快照驗證／覆寫／稽核（自動修正錯誤快照） ----------

def _median_count(snaps, exclude_date=None):
    counts = sorted(len(s.get("holdings") or {}) for d, s in snaps.items()
                    if d != exclude_date and (s.get("holdings") or {}))
    if not counts:
        return None
    n = len(counts)
    return counts[n // 2] if n % 2 else (counts[n // 2 - 1] + counts[n // 2]) / 2


def validate_snap(etf, snap, snaps, real_today):
    """抓回的快照存入前驗證；回傳 (ok, reason)。

    擋：未來日期、持股檔數相對歷史中位數驟減（疑似殘缺解析）或暴增
    （疑似抓到別的表）。同日期已有好快照時門檻更嚴，不讓殘缺解析覆寫。
    海外型台股持股本來就少（中位數 <10）不套檔數門檻。
    """
    if not snap or not snap.get("date"):
        return False, "無日期"
    if snap["date"] > real_today:
        return False, f"日期超前 {snap['date']}"
    count = len(snap.get("holdings") or {})
    med = _median_count(snaps, exclude_date=snap["date"])
    if med and med >= 10:
        same_day = snap["date"] in snaps
        floor = 0.6 if same_day else 0.4
        if count < med * floor:
            return False, f"持股檔數 {count} 遠低於歷史中位數 {med:g}，疑似殘缺"
        if count > med * 3:
            return False, f"持股檔數 {count} 遠高於歷史中位數 {med:g}，疑似誤抓"
    return True, ""


def _store(etf, snaps, snap, real_today, log):
    """驗證後存入；同日期不同內容以官網最新回應覆寫並記錄修正。"""
    if not snap:
        return False
    ok, reason = validate_snap(etf, snap, snaps, real_today)
    if not ok:
        log["rejected"].append(f"{etf} {snap.get('date')}：{reason}")
        return False
    old = snaps.get(snap["date"])
    if old is not None and old != snap:
        changed = sum(1 for c in set(old.get("holdings") or {})
                      | set(snap["holdings"])
                      if (old.get("holdings") or {}).get(c)
                      != snap["holdings"].get(c))
        log["corrected"].append(
            f"{etf} {snap['date']}：覆寫已存快照（{changed} 檔持股不同）")
    snaps[snap["date"]] = snap
    return True


def audit_history(history, real_today, log):
    """每輪先稽核已存快照：清掉確定錯誤者，之後重抓會補回正確值。"""
    for etf, snaps in list(history.items()):
        if not isinstance(snaps, dict):
            history[etf] = {}
            continue
        for date in list(snaps):
            snap = snaps[date]
            if not isinstance(snap, dict) or date > real_today:
                del snaps[date]
                log["dropped"].append(f"{etf} {date}：日期異常移除")
                continue
            units = _sanitize_units(snap.get("units"))
            if units != snap.get("units"):
                snap["units"] = units
                log["corrected"].append(f"{etf} {date}：單位數異常已清除")
            hold = {c: v for c, v in (snap.get("holdings") or {}).items()
                    if isinstance(v, (int, float)) and v > 0}
            if hold != (snap.get("holdings") or {}):
                snap["holdings"] = hold
                log["corrected"].append(f"{etf} {date}：清除異常持股值")
        # 疑似殘缺快照（檔數遠低於其他日期中位數）：移除避免污染增減，
        # 可指定日期的來源本輪重抓會以正確值補回。
        if len(snaps) > 1:
            for date in list(snaps):
                med = _median_count(snaps, exclude_date=date)
                count = len(snaps[date].get("holdings") or {})
                if med and med >= 10 and count < med * 0.4:
                    del snaps[date]
                    log["dropped"].append(
                        f"{etf} {date}：持股檔數 {count} 遠低於中位數 "
                        f"{med:g}，疑似殘缺移除待重抓")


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
    return _snap(date, units, holdings, min_holdings=0)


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
                v = _sanitize_units(_num(re.sub(r"[^\d.]", "", lines[j])))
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


EZMONEY_FUND_CODE = {"00981A": "49YTW", "00403A": "63YTW", "00988A": "61YTW", "00411A": "64YTW"}


def fetch_ezmoney(etf, date_str=None):
    """統一投信 ezmoney：Fund/Info 頁內嵌 DataAsset JSON（只有最新一日）。"""
    txt = _req("https://www.ezmoney.com.tw/ETF/Fund/Info?fundCode="
               + EZMONEY_FUND_CODE[etf], timeout=40)
    m = re.search(r'id="DataAsset" data-content="(.*?)" style=', txt, re.S)
    if not m:
        return None
    asset = json.loads(_html.unescape(m.group(1)))
    holdings, date, units = {}, None, None
    for a in asset:
        if a.get("AssetCode") == "ST":
            for x in a.get("Details") or []:
                code = _clean_code(x.get("DetailCode"))
                shares = _num(x.get("Share"))
                if code and shares:
                    holdings[code] = shares
                date = date or _iso_date(x.get("TranDate"))
        if a.get("AssetCode") == "OUT_UNIT":
            units = _num(a.get("Value"))
    return _snap(date, units, holdings, min_holdings=0)


CTBC_FID = {"00406A": "E0038", "00983A": "E0034", "00995A": "E0036"}
_ctbc_token = [None]


def _ctbc_post(path, body):
    base = "https://www.ctbcinvestments.com.tw/API/"
    hdr = {"Origin": "https://www.ctbcinvestments.com",
           "Referer": "https://www.ctbcinvestments.com/"}
    if not _ctbc_token[0]:
        # 官網給每位訪客的匿名 token 流程（非登入）；每次執行重新領
        txt = _req(base + "home/AuthToken?token=www.ctbcinvestments.com",
                   data={"token": "www.ctbcinvestments.com"}, headers=hdr)
        _ctbc_token[0] = json.loads(txt)["Data"]["token"]
    tok = _ctbc_token[0]
    txt = _req(base + path + "?token=" + urllib.parse.quote(tok),
               data=dict(body, token=tok), headers=hdr)
    d = json.loads(txt)
    if d.get("ResultCode") != 0:
        raise RuntimeError("ctbc " + str(d.get("ResultMsg"))[:80])
    return d["Data"]


def fetch_ctbc(etf, date_str=None):
    """中信投信 ETFHoldingWeight（可指定歷史日，週末自動回前一交易日）。"""
    d = _ctbc_post("etf/ETFHoldingWeight",
                   {"FID": CTBC_FID[etf], "StartDate": date_str or ""})
    fa = (d.get("FundAssets") or [{}])[0]
    holdings = {}
    for g in d.get("FundAssetsDetail") or []:
        if g.get("Code") != "STOCK":
            continue
        for x in g.get("Data") or []:
            code = _clean_code(x.get("code_"))
            shares = _num(x.get("qty_"))
            if code and shares:
                holdings[code] = shares
    return _snap(_iso_date(fa.get("資料日期")),
                 _num(fa.get("基金在外流通單位數")), holdings,
                 min_holdings=0)


ALLIANZ_FUND_NO = {"00984A": "E0001", "00993A": "E0002", "00402A": "E0003", "00412A": "E0004"}


def fetch_allianz(etf, date_str=None):
    """安聯投信 webapi GetFundTradeInfo（Date=PCF日，持股日=CNavDt）。"""
    import http.cookiejar
    jar = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(
        urllib.request.HTTPCookieProcessor(jar))
    hdr = {"User-Agent": "Mozilla/5.0", "Accept": "application/json"}
    opener.open(urllib.request.Request(
        "https://etf.allianzgi.com.tw/webapi/api/AntiForgery/"
        "GetAntiForgeryToken", headers=hdr), timeout=30).read()
    tok = next(urllib.parse.unquote(c.value) for c in jar
               if c.name == "X-XSRF-TOKEN")
    payload = {"FundNo": ALLIANZ_FUND_NO[etf]}
    if date_str:
        payload["Date"] = date_str
    req = urllib.request.Request(
        "https://etf.allianzgi.com.tw/webapi/api/Fund/GetFundTradeInfo",
        data=json.dumps(payload).encode(),
        headers=dict(hdr, **{"Content-Type": "application/json",
                             "X-XSRF-TOKEN": tok}))
    e = json.loads(opener.open(req, timeout=30).read())["Entries"]
    holdings = {}
    for t in e.get("DynamicTableData") or []:
        cols = [c.get("Name") for c in t.get("Columns") or []]
        if "股票代號" not in cols:
            continue
        ci, si = cols.index("股票代號"), cols.index("股數")
        for r in t.get("Rows") or []:
            code = _clean_code(r[ci])
            shares = _num(r[si])
            if code and shares:
                holdings[code] = shares
    return _snap(_iso_date(e.get("CNavDt")), None, holdings, min_holdings=0)


JPM_ISIN = {"00401A": "TW00000401A1", "00989A": "TW00000989A5",
            "00421A": "TW00000421A9", "00422A": "TW00000422A7"}
JPM_URL = ("https://am.jpmorgan.com/content/dam/jpm-am-aem/asiapacific/tw/zh/"
           "regulatory/etf-supplement/"
           "jpm_apac_tw_etf_pcf_updates_{code}_{isin}.xlsx")
JPM_REFERER = ("https://am.jpmorgan.com/tw/zh/asset-management/twetf/products/"
               "jpmorgan-taiwan-taiwan-equity-high-income-active-etf-"
               "tw00000401a1")


def _xlsx_rows(blob):
    """stdlib 解析 xlsx 第一個工作表（摩根 PCF 固定格式）。"""
    z = zipfile.ZipFile(io.BytesIO(blob))
    ns = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    shared = []
    if "xl/sharedStrings.xml" in z.namelist():
        root = ET.fromstring(z.read("xl/sharedStrings.xml"))
        for si in root.findall("m:si", ns):
            shared.append("".join(t.text or "" for t in si.iter(
                "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}t")))
    sheet = sorted(n for n in z.namelist()
                   if re.fullmatch(r"xl/worksheets/sheet\d+\.xml", n))[0]
    root = ET.fromstring(z.read(sheet))
    rows = []
    for row in root.iter(
            "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}row"):
        vals = {}
        for c in row.findall("m:c", ns):
            ref = c.get("r") or ""
            col = 0
            for ch in re.match(r"[A-Z]+", ref).group(0):
                col = col * 26 + ord(ch) - 64
            v = c.find("m:v", ns)
            val = v.text if v is not None else None
            if c.get("t") == "s" and val is not None:
                val = shared[int(val)]
            elif c.get("t") == "inlineStr":
                val = "".join(t.text or "" for t in c.iter(
                    "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}t"))
            vals[col - 1] = val
        rows.append([vals.get(i) for i in range(max(vals) + 1)] if vals else [])
    return rows


def fetch_jpmorgan(etf, date_str=None):
    """摩根投信 PCF xlsx（固定檔名，須帶產品頁 Referer；只有最新一日）。"""
    req = urllib.request.Request(
        JPM_URL.format(code=etf, isin=JPM_ISIN[etf]), headers={
        "User-Agent": "Mozilla/5.0", "Referer": JPM_REFERER})
    with urllib.request.urlopen(req, timeout=40) as r:
        rows = _xlsx_rows(r.read())
    if len(rows) < 4:
        return None
    date = _iso_date(rows[1][16]) if len(rows[1]) > 16 else None
    units = _num(rows[1][12]) if len(rows[1]) > 12 else None
    holdings = {}
    for r in rows[3:]:
        # 只收台股掛牌（XTAI/ROCO、TWD），海外數字代號不誤認台股
        if len(r) > 10 and r[0] == "D" and r[7] == "Equity" and \
                r[5] in ("XTAI", "ROCO") and r[10] == "TWD":
            code = _clean_code(r[4])
            shares = _num(r[9])
            if code and shares:
                holdings[code] = shares
    return _snap(date, units, holdings, min_holdings=0)


def fetch_cathay(etf, date_str=None):
    """國泰投信 cwapi PCF（本機出口被 Akamai 403，管線環境試抓；
    basketShares 為每申購基數股數，乘 totUnit/basketUnit 放大為全基金）。"""
    base = "https://cwapi.cathaysite.com.tw/api/"
    hdr = {"Referer": "https://www.cathaysite.com.tw/ETF/purchase"}
    lst = json.loads(_req(base + "ETF/GetETFList?Keyword=00400A&status=1",
                          headers=hdr))
    rows = lst.get("result") or []
    if not rows:
        return None
    fc = rows[0].get("fundCode")
    q = f"FundCode={fc}&SearchDate={date_str or ''}&status=1"
    info = json.loads(_req(base + "BuySale/GetBuySale?" + q,
                           headers=hdr)).get("result") or {}
    stocks = json.loads(_req(base + "BuySale/GetStocksList?" + q,
                             headers=hdr)).get("result") or []
    tot, basket = _num(info.get("totUnit")), _num(info.get("basketUnit"))
    if not tot or not basket:
        return None
    ratio = tot / basket
    holdings = {}
    for x in stocks:
        code = _clean_code(x.get("prod"))
        shares = _num(x.get("basketShares"))
        if code and shares:
            holdings[code] = shares * ratio
    return _snap(_iso_date(info.get("date") or info.get("preDate")),
                 tot, holdings)


FHTRUST_FUND_ID = {"00991A": "ETF23", "00998A": "ETF24", "00409A": "ETF26", "00418A": "ETF27"}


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
                 _num(r.get("pcf_FundQissue")), holdings, min_holdings=0)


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
for _e in EZMONEY_FUND_CODE:
    FETCHERS[_e] = ("ezmoney", fetch_ezmoney)
for _e in CTBC_FID:
    FETCHERS[_e] = ("ctbc", fetch_ctbc)
for _e in ALLIANZ_FUND_NO:
    FETCHERS[_e] = ("allianz", fetch_allianz)
for _e in JPM_ISIN:
    FETCHERS[_e] = ("jpmorgan", fetch_jpmorgan)
FETCHERS["00400A"] = ("cathay", fetch_cathay)


def _prev_day_candidates(date_iso, back=6):
    # PCF 參數日對應前一交易日持股（如參數 12/18 -> 持股基準 12/17），
    # 故從基準日本身開始往前試，取第一個基準日 < 最新日的快照。
    d = datetime.strptime(date_iso, "%Y-%m-%d").date()
    return [(d - timedelta(days=i)).isoformat() for i in range(0, back + 1)]


def _fetch_priors(etf, snaps, fetch_one, latest_date, want, real_today, log):
    """可指定日期的來源：往回重抓最近 want 個揭露日，逐日驗證覆寫。

    參數日與持股基準日的對應各家不同（PCF 參數日常對應前一交易日），
    故從最新日往回逐日試，以回應的實際基準日為準收集不同日期；
    同日期與已存不同者由 _store 以官網回應覆寫（自動修正錯誤快照）。
    """
    got = set()
    for cand in _prev_day_candidates(latest_date, back=13):
        if len(got) >= want:
            break
        try:
            prev = fetch_one(cand)
        except Exception:
            prev = None
        if prev and prev["date"] < latest_date and prev["date"] not in got:
            if _store(etf, snaps, prev, real_today, log):
                got.add(prev["date"])


def collect_snapshots(today, history, real_today=None, deep=False):
    """抓各 ETF 最新快照並驗證存入；可指定日期者重抓前一揭露日核對覆寫。

    deep（專用排程）：重抓最近 4 個揭露日逐日覆寫，深驗證錯誤快照。
    回傳 (errors, log)；log 記錄 corrected/rejected/dropped 供 meta 與印出。
    """
    real_today = real_today or today
    want_priors = 3 if deep else 1
    errors = {}
    log = {"corrected": [], "rejected": [], "dropped": []}
    audit_history(history, real_today, log)
    for etf in ACTIVE_ETFS:
        kind = FETCHERS.get(etf, (None, None))[0]
        if not kind:
            continue
        snaps = history.setdefault(etf, {})
        try:
            if kind in ("html", "ezmoney", "jpmorgan"):
                # 只有最新一日的來源：驗證不過（疑似殘缺）重抓一次再判，
                # 仍不合格保留舊快照，不讓錯誤快照進站。
                fetch_latest = (lambda: fetch_html(etf, today)) if kind == "html" \
                    else (lambda: FETCHERS[etf][1](etf))
                snap = fetch_latest()
                if snap and not _store(etf, snaps, snap, real_today, log):
                    time.sleep(2)
                    snap2 = fetch_latest()
                    if snap2:
                        _store(etf, snaps, snap2, real_today, log)
            elif kind == "nomura":
                for ds in nomura_dates(etf)[:(5 if deep else 3)]:
                    snap = fetch_nomura(etf, ds)
                    if snap:
                        _store(etf, snaps, snap, real_today, log)
            else:
                # 可指定日期的 API 來源：先抓最新，再往回重抓前幾個揭露日
                if kind == "capital":
                    snap = fetch_capital(etf)
                    fetch_one = lambda c: fetch_capital(etf, c.replace("-", "/"))
                elif kind == "fsitc":
                    snap = fetch_fsitc(etf)
                    fetch_one = lambda c: fetch_fsitc(etf, c.replace("-", "/"))
                elif kind == "allianz":
                    snap = fetch_allianz(etf)
                    fetch_one = lambda c: fetch_allianz(etf, c)
                elif kind == "cathay":
                    snap = fetch_cathay(etf, today)
                    fetch_one = lambda c: fetch_cathay(etf, c)
                elif kind == "fhtrust":
                    snap = None
                    for cand in _prev_day_candidates(today):
                        try:
                            snap = fetch_fhtrust(etf, cand.replace("-", "/"))
                        except Exception:
                            snap = None
                        if snap:
                            break
                    fetch_one = lambda c: fetch_fhtrust(etf, c.replace("-", "/"))
                elif kind == "ctbc":
                    snap = None
                    for cand in [today] + _prev_day_candidates(today)[1:]:
                        try:
                            snap = fetch_ctbc(etf, cand)
                        except Exception:
                            snap = None
                        if snap:
                            break
                    fetch_one = lambda c: fetch_ctbc(etf, c)
                else:
                    snap, fetch_one = None, None
                if snap:
                    _store(etf, snaps, snap, real_today, log)
                    _fetch_priors(etf, snaps, fetch_one, snap["date"],
                                  want_priors, real_today, log)
        except Exception as e:
            errors[etf] = str(e)[:120]
        # 只保留最近 12 個揭露日
        for old in sorted(snaps)[:-12]:
            del snaps[old]
    return errors, log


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
        # 快照非最新交易日（stale）：不計入當日增減總額與 covered 當日數，
        # 持股明細仍由前端依快照顯示並標實際日期，不混日加總冒充今日。
        if cur["date"] != data_date:
            stale.append(f"{etf}({cur['date']})")
            continue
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
    real_today = datetime.now(TPE).strftime("%Y-%m-%d")
    deep = os.environ.get("ACTIVE_ETF_VERIFY") == "deep"
    errors, snap_log = collect_snapshots(data_date, history,
                                         real_today=real_today, deep=deep)
    os.makedirs(DATA, exist_ok=True)
    with open(hist_path, "w", encoding="utf-8") as f:
        json.dump(history, f, ensure_ascii=False, separators=(",", ":"))
    per_stock, coverage = compute_active_etf(history, data_date)
    coverage["errors"] = errors
    # 快照自動修正紀錄（覆寫錯誤快照/拒絕殘缺/移除異常），只進 meta 不上頁面
    coverage["snapshotCorrections"] = snap_log["corrected"][:50]
    coverage["snapshotRejected"] = snap_log["rejected"][:50]
    coverage["snapshotDropped"] = snap_log["dropped"][:50]
    for key, label in (("corrected", "覆寫修正"), ("rejected", "拒絕殘缺"),
                       ("dropped", "移除異常")):
        for line in snap_log[key]:
            print(f"[快照{label}] {line}")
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
