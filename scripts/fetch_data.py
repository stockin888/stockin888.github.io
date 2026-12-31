#!/usr/bin/env python3
"""每日盤後抓取台股公開資料，產生網站讀取的 JSON。

資料來源（皆為公開、免金鑰）：
  - 證交所 OpenAPI: STOCK_DAY_ALL（上市個股日成交）、BWIBBU_ALL（本益比/殖利率/淨值比）、
    t187ap05_L（上市公司月營收）、MI_INDEX（指數）
  - 證交所網站 JSON: T86（三大法人買賣超，含自營商）、BFI82U（三大法人金額）、
    MI_MARGN（融資融券增減/餘額/券資比）、MI_QFIIS（外資及陸資持股比率）
  - 櫃買中心 OpenAPI: tpex_mainboard_quotes（上櫃個股）、tpex_3insti_daily_trading（上櫃法人）、
    tpex_3insti_qfii（上櫃僑外資及陸資持股比例排行表）
  - 集保結算所 OpenData: getOD.ashx?id=1-5（股權分散表，每週更新）→
    400 張以上（持股分級 12~15）與 1,000 張以上（分級 15）大戶持股比
  - 持股比例每週統計（Chia 2026-12-28）＋與上個月比較：每日把外資
    持股比、每週把集保大戶持股比存成快照累積在
    data/holdings_history.json（Actions commit 回 repo），週統計與約
    7 天前（外資）／上一期集保（400張）比較，月比較與約一個月前
    快照比較（增減百分點 pp，實際日期一併輸出）。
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
import re
import statistics
import sys
import urllib.request
from datetime import date, datetime, timezone, timedelta

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
TPE = timezone(timedelta(hours=8))
UA = {"User-Agent": "Mozilla/5.0 (tidebot-public daily data fetch)"}

# 2026-12-20 手動更新跑滿 GitHub 6 小時上限被取消：每日盤後只跑當日資料
# ＋少量輪替回補（有時間上限，保證能 commit），大量歷史回補改由
# backfill.yml 週末/手動以 FETCH_MODE=backfill 分開跑，不拖住盤後更新。
PIPELINE_VERSION = "20261231ic"  # 管線自報版本：meta.pipelineVersion，稽核實際執行版號
FETCH_MODE = os.environ.get("FETCH_MODE", "daily").strip().lower()
BACKFILL_MODE = FETCH_MODE == "backfill"
INST_MODE = FETCH_MODE == "inst"  # 法人快速通道：只抓三大法人金額＋個股法人，1-2 分鐘 commit
MARGIN_MODE = FETCH_MODE == "margin"  # 融資快速通道：只抓上市/上櫃融資融券，公布即進站
HOLDERS_MODE = FETCH_MODE == "holders"  # 集保快速通道：週末只抓集保大戶持股比，公布即進站

def _cap(name, daily, backfill):
    """每輪上限：環境變數有指定就用指定值，否則依 daily/backfill 模式。"""
    v = os.environ.get(name)
    if v:
        return int(v)
    return backfill if BACKFILL_MODE else daily


def fetch_json(url, timeout=30):
    import time as _t
    last=None
    for i in range(6):
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.loads(r.read().decode("utf-8", "replace"))
        except Exception as e:
            last=e; _t.sleep(2*(i+1))
    # 大型 JSON 偶有 IncompleteRead 截斷，改用 curl（http1.1）備援
    try:
        import subprocess
        out = subprocess.run(
            ["curl", "-s", "--http1.1", "--retry", "3", "--max-time", "120",
             "-A", UA["User-Agent"], url],
            capture_output=True, timeout=180)
        if out.returncode == 0 and out.stdout:
            return json.loads(out.stdout.decode("utf-8", "replace"))
    except Exception:
        pass
    raise last


def fetch_text(url, timeout=60):
    import time as _t
    last = None
    for i in range(4):
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read().decode("utf-8-sig", "replace")
        except Exception as e:
            last = e; _t.sleep(2 * (i + 1))
    try:
        import subprocess
        out = subprocess.run(
            ["curl", "-s", "--http1.1", "--retry", "3", "--max-time", "120",
             "-A", UA["User-Agent"], url],
            capture_output=True, timeout=180)
        if out.returncode == 0 and out.stdout:
            return out.stdout.decode("utf-8-sig", "replace")
    except Exception:
        pass
    raise last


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


_ETF_RE = re.compile(r"^00\d{2,3}[A-Z]?$")
def is_etf_code(code):
    """ETF 代號：00 開頭（0050、00878、00631L 正2、00632R 反1、
    00679B 債券、00981A 主動式等）。"""
    return bool(_ETF_RE.match(str(code).strip()))

def is_stock_or_etf(code):
    """資料宇宙：4 位數個股 + ETF。舊版只收 4 位數字，
    把 00631L 等 5-6 碼 ETF 全擋掉（搜尋不到、庫存加不了）。"""
    code = str(code).strip()
    return (len(code) == 4 and code.isdigit()) or is_etf_code(code)

def trading_day_candidates(data_date, back=10):
    """由 data_date 往前列平日候選（新→舊），供當日未發布欄位抓最近交易日。"""
    d = parse_iso_date(data_date) or datetime.now(TPE).date()
    out=[]
    for i in range(back+1):
        day=d-timedelta(days=i)
        if day.weekday()<5: out.append(day)
    return out

def _resp_date(raw):
    """來源回應日期正規化為 ISO：支援 20261222、2026/12/22、1151217、115/12/22。
    無法判讀回 None（不猜日期）。"""
    s = str(raw or "").strip().replace("/", "").replace("-", "")
    if len(s) == 8 and s.isdigit():
        iso = f"{s[:4]}-{s[4:6]}-{s[6:8]}"
    elif len(s) == 7 and s.isdigit():
        iso = f"{int(s[:3]) + 1911:04d}-{s[3:5]}-{s[5:7]}"
    else:
        return None
    return iso if parse_iso_date(iso) else None

def _resp_date_ok(payload, day):
    """回應若帶日期必須等於請求日；來源忽略 date 參數回前一交易日時，
    不得把前一日數值標成請求日（法人/融資/借券/指數共用守門）。
    回應完全沒帶日期欄位時放行（舊格式相容），由覆蓋檔數守門把關。"""
    if not isinstance(payload, dict):
        return True
    raw = payload.get("date")
    if raw in (None, ""):
        tables = payload.get("tables") or []
        if tables and isinstance(tables[0], dict):
            raw = tables[0].get("date")
    if raw in (None, ""):
        return True
    parsed = _resp_date(raw)
    # 日期欄格式無法判讀時放行（覆蓋守門把關），不因格式未知整批擋掉；
    # 可判讀但與請求日不符才拒絕（來源回前一交易日的典型形狀）。
    return parsed is None or parsed == day.isoformat()

# ---------------- 各資料來源 ----------------

def fetch_twse_stocks(stocks):
    """上市個股當日成交（收盤、漲跌、成交量/值）。

    OpenAPI STOCK_DAY_ALL 盤後公布較晚（實測 18:59 仍為前一交易日），
    先抓證交所網站盤後檔（指定日期、當日下午即公布），抓不到才退 OpenAPI。
    data_date 以實際抓到的日期為準，後續法人/融資才會抓同一天。"""
    today = datetime.now(TPE).date()
    for back in range(0, 5):
        day = today - timedelta(days=back)
        if day.weekday() >= 5:
            continue
        try:
            text = fetch_text(
                "https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY_ALL"
                f"?date={day:%Y%m%d}&response=json")
            rows = list(csv.DictReader(io.StringIO(text)))
            # 來源忽略 date 參數、回最新已公布日；列日期與請求日不符就往前一天找，
            # 避免盤中把前一交易日數值標成今日（收盤＝昨收、漲跌 0%）
            roc = f"{day.year - 1911}{day:%m%d}"
            if rows and str(rows[0].get("日期", "")).strip().strip('"') not in (roc, day.strftime("%Y%m%d")):
                continue
            got = 0
            batch = {}
            for r in rows:
                code = str(r.get("證券代號", "")).strip().strip('"')
                if not is_stock_or_etf(code):
                    continue
                close, change = num(r.get("收盤價")), num(r.get("漲跌價差"))
                prev = close - change if None not in (close, change) else None
                batch.setdefault(code, {"code": code}).update({
                    "name": str(r.get("證券名稱", code)).strip().strip('"'),
                    "market": "上市", "close": close,
                    "changePct": round(change / prev * 100, 2) if prev else None,
                    "volume": int(round((num(r.get("成交股數")) or 0) / 1000)),
                    "turnoverValue": round((num(r.get("成交金額")) or 0) / 1e8, 2),
                    "open": num(r.get("開盤價")),
                    "high": num(r.get("最高價")), "low": num(r.get("最低價")),
                    "priceDate": day.isoformat(),
                })
                got += 1
            if got > 500:
                # 覆蓋夠才整批併入：殘缺回應不得先污染 stocks 再往前一天找，
                # 否則少數檔停在新日期、多數檔舊日期卻共用一個 dataDate。
                for code, entry in batch.items():
                    stocks.setdefault(code, {"code": code}).update(entry)
                print(f"[ok] 上市個股（盤後檔 {day}，{got} 檔）")
                return day.isoformat()
        except Exception:
            continue
    rows = fetch_json("https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL")
    date = None
    batch = {}
    for r in rows:
        code = str(r.get("Code", "")).strip()
        if not is_stock_or_etf(code):
            continue
        close, change = num(r.get("ClosingPrice")), num(r.get("Change"))
        prev = close - change if close is not None and change is not None else None
        s = batch.setdefault(code, {"code": code})
        s.update({
            "name": r.get("Name", code), "market": "上市",
            "close": close,
            "changePct": round(change / prev * 100, 2) if prev else None,
            "volume": int(round((num(r.get("TradeVolume")) or 0) / 1000)),  # 張
            "turnoverValue": round((num(r.get("TradeValue")) or 0) / 1e8, 2),  # 億元
            "open": num(r.get("OpeningPrice")),
            "high": num(r.get("HighestPrice")), "low": num(r.get("LowestPrice")),
            "priceDate": roc_date_to_iso(r.get("Date")),
        })
        date = roc_date_to_iso(r.get("Date")) or date
    if len(batch) <= 500 or not date:
        raise ValueError(f"上市個股備援覆蓋不足（{len(batch)} 檔，日期 {date}），不併入")
    for code, entry in batch.items():
        stocks.setdefault(code, {"code": code}).update(entry)
    return date


def fetch_tpex_stocks(stocks):
    """上櫃個股當日成交。以櫃買 dailyQuotes 指定日期全市場行情為準；
    OpenAPI 實測 12/18 穩懋量 63,548 張 vs dailyQuotes 64,499 張，
    OpenAPI 為盤中/部分統計，僅作備援。"""
    rows = None
    try:
        raise RuntimeError("prefer dailyQuotes")
    except Exception:
        today = datetime.now(TPE).date()
        for back in range(0, 5):
            day = today - timedelta(days=back)
            if day.weekday() >= 5:
                continue
            try:
                data = json.loads(_fetch_retry(
                    "https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes"
                    f"?date={day.year}/{day.month:02d}/{day.day:02d}&id=&response=json", timeout=40))
            except Exception:
                continue  # 單日失敗往前找/退備援，不得整段上櫃放棄
            if str(data.get("date") or "") not in ("", day.strftime("%Y%m%d")):
                continue
            got = 0
            batch = {}
            for table in data.get("tables", []):
                fields = table.get("fields") or []
                if "代號" not in fields or "收盤" not in fields:
                    continue
                idx = {f: i for i, f in enumerate(fields)}
                for row in table.get("data") or []:
                    code = str(row[idx["代號"]]).strip()
                    if not is_stock_or_etf(code):
                        continue
                    close = num(row[idx["收盤"]])
                    chg = num(row[idx["漲跌"]]) if "漲跌" in idx else None
                    prev = close - chg if None not in (close, chg) else None
                    batch.setdefault(code, {"code": code}).update({
                        "name": row[idx["名稱"]] if "名稱" in idx else code,
                        "market": "上櫃", "close": close,
                        "changePct": round(chg / prev * 100, 2) if prev else None,
                        "volume": int(round((num(row[idx["成交股數"]]) or 0) / 1000)) if "成交股數" in idx else 0,
                        "turnoverValue": round((num(row[idx["成交金額(元)"]]) or 0) / 1e8, 2) if "成交金額(元)" in idx else None,
                        "open": num(row[idx["開盤"]]) if "開盤" in idx else None,
                        "high": num(row[idx["最高"]]) if "最高" in idx else None,
                        "low": num(row[idx["最低"]]) if "最低" in idx else None,
                        "priceDate": day.isoformat(),
                    })
                    got += 1
            if got > 500:
                for code, entry in batch.items():
                    stocks.setdefault(code, {"code": code}).update(entry)
                print(f"[ok] 上櫃個股（dailyQuotes {day}，{got} 檔）")
                return day.isoformat()
            # 當日未公布（0 家/太少）不收，往前一天找，避免空表覆蓋
        rows = fetch_json("https://www.tpex.org.tw/openapi/v1/tpex_mainboard_quotes")
    batch = {}
    date = None
    for r in rows:
        code = str(r.get("SecuritiesCompanyCode", "")).strip()
        if not is_stock_or_etf(code):
            continue
        close, change = num(r.get("Close")), num(r.get("Change"))
        prev = close - change if close is not None and change is not None else None
        s = batch.setdefault(code, {"code": code})
        s.update({
            "name": r.get("CompanyName", code), "market": "上櫃",
            "close": close,
            "changePct": round(change / prev * 100, 2) if prev else None,
            "volume": int(round((num(r.get("TradingShares")) or 0) / 1000)),
            "turnoverValue": round((num(r.get("TransactionAmount")) or 0) / 1e8, 2),
            "open": num(r.get("Open")),
            "high": num(r.get("High")), "low": num(r.get("Low")),
            "priceDate": _resp_date(r.get("Date")),
        })
        date = _resp_date(r.get("Date")) or date
    if len(batch) <= 500:
        raise ValueError(f"上櫃個股備援覆蓋不足（{len(batch)} 檔），不併入")
    for code, entry in batch.items():
        stocks.setdefault(code, {"code": code}).update(entry)
    return date


def fetch_valuation(stocks):
    """本益比、殖利率、淨值比（上市 BWIBBU_ALL＋上櫃 peratio_analysis）。"""
    rows = fetch_json("https://openapi.twse.com.tw/v1/exchangeReport/BWIBBU_ALL")
    for r in rows:
        code = str(r.get("Code", "")).strip()
        if code in stocks:
            stocks[code].update({
                "pe": num(r.get("PEratio")),
                "dividendYield": num(r.get("DividendYield")),
                "pb": num(r.get("PBratio")),
                # 估值以其資料日收盤計算；來源落後時標實際日期，不冒充今日
                "valuationDate": _resp_date(r.get("Date")),
            })
    try:
        rows = fetch_json(
            "https://www.tpex.org.tw/openapi/v1/tpex_mainboard_peratio_analysis")
        for r in rows:
            code = str(r.get("SecuritiesCompanyCode", "")).strip()
            if code in stocks:
                stocks[code].update({
                    "pe": num(r.get("PriceEarningRatio")),
                    "dividendYield": num(r.get("YieldRatio")),
                    "pb": num(r.get("PriceBookRatio")),
                    "valuationDate": _resp_date(r.get("Date")),
                })
    except Exception as e:
        print(f"[warn] 上櫃本益比/淨值比失敗：{e}", file=sys.stderr)



# ===== 股票面額變更（拆股）調整（Chia 2026-12-24 寶雅5904）=====
# 面額變更後每股數據基準改變，歷史 EPS/股利須換算現行股數基準，
# 否則與拆股後股價混算（寶雅近一年每股25.5元拆股前、殖利率43.5%、
# 推估股息配發率106%）。名單來源：櫃買中心「採彈性面額之上(興)櫃
# 公司資訊」、證交所變更股票面額公告與公司重訊；倍數=變更前面額÷
# 變更後面額。firstRestated=季報累計 EPS 首個已重編季度（以累計 EPS
# 隱含股數跳變核對），之前各季除以倍數，該季單季差分假象加回
# cumPrev×(1-1/倍數) 還原。divThrough=拆股前已分派的最後所屬年度。
# 前端 js/app.js 有同一份名單對舊資料即時調整，pipeline 產出帶
# splitAdj/splitApplied 標記避免前端重複調整。fq 起新拆股由
# scripts/fetch_splits.py 自動偵測寫入 data/splits.json（重訊/櫃買彈性面額/
# 證交所預告表/基本資料面額快照），本名單為已查證 seed 優先合併；
# 未生效事件不調整，生效日後自動套用。
SPLIT_ADJ = {
    "2327": [("2025-08-25", 4, "2025Q3", 2024)],
    "3086": [("2026-04-20", 10, "2026Q1", 2025)],
    "3093": [("2022-12-12", 4, "2022Q4", 2021)],
    "4747": [("2026-08-31", 2, "2026Q3", 2025)],
    "4763": [("2025-06-30", 10, "2025Q2", 2024)],
    "5278": [("2024-12-09", 10, "2024Q4", 2024)],
    "5314": [("2025-03-31", 20, "2025Q1", 2023)],
    "5536": [("2022-09-19", 2, "2022Q3", 2021)],
    "5904": [("2026-08-10", 10, "2026Q3", 2025)],
    "6415": [("2022-05-27", 4, "2022Q2", 2021)],
    "6548": [("2022-09-05", 2.5, "2022Q3", 2021)],
    "6613": [("2022-08-29", 2, "2022Q3", 2021)],
    "6763": [("2024-09-09", 10, "2024Q3", 2023)],
    "6919": [("2024-03-01", 2, "2024Q1", 2023), ("2025-07-21", 10, "2025Q1", 2024)],
    "6949": [("2026-09-07", 20, "2026Q3", 2025)],
    "7780": [("2026-01-19", 10, "2025Q4", 2025)],
    "8422": [("2025-11-17", 10, "2025Q4", 2024)],
    "8476": [("2024-11-11", 2, "2024Q3", 2023)],
    "8932": [("2024-09-09", 2, "2024Q3", 2023), ("2026-03-09", 2, "2025Q4", 2024)],
    "8937": [("2026-04-13", 4, "2026Q1", 2025)],
}


_SPLIT_ADJ_CACHE = None


def get_split_adj():
    """seed 名單＋data/splits.json 自動偵測事件合併（seed 同檔同日優先）。

    只回傳已生效（生效日<=今天）事件：未生效拆股（如騰雲6870
    2026-12-28）股價/EPS 仍是拆股前基準，提前調整會混算。"""
    global _SPLIT_ADJ_CACHE
    if _SPLIT_ADJ_CACHE is not None:
        return _SPLIT_ADJ_CACHE
    today = datetime.now(TPE).strftime("%Y-%m-%d")
    merged = {code: list(evs) for code, evs in SPLIT_ADJ.items()}
    auto = load_json("splits.json", {})
    for code, evs in (auto.get("events") or {}).items():
        have = {e[0] for e in merged.get(code, [])}
        for ev in evs:
            if len(ev) >= 4 and ev[0] <= today and ev[0] not in have:
                merged.setdefault(code, []).append(
                    (ev[0], ev[1], ev[2], ev[3]))
    for code in merged:
        merged[code] = sorted(merged[code])
    _SPLIT_ADJ_CACHE = merged
    return merged


def split_adjust_eps_series(code, quarters, eps):
    """單季 EPS 序列換算現行股數基準（見 SPLIT_ADJ 說明）。"""
    splits = get_split_adj().get(code)
    if not splits:
        return eps
    out = list(eps)
    for _date, factor, first_restated, _div_through in splits:
        if first_restated in quarters:
            fi = quarters.index(first_restated)
        elif quarters and first_restated > quarters[-1]:
            fi = len(quarters)  # 重編季尚未入列：現有各季皆拆股前，全除
        else:
            continue  # 重編季早於序列：已是現行基準，不調整
        cum_prev, cum_ok = 0.0, not first_restated.endswith("Q1")
        if cum_ok:
            for i in range(fi - 1, -1, -1):
                if quarters[i][:4] != first_restated[:4]:
                    break
                if out[i] is None:
                    cum_ok = False
                    break
                cum_prev += out[i]
        for i in range(fi):
            if out[i] is not None:
                out[i] = round(out[i] / factor, 4)
        if cum_ok and fi < len(out) and out[fi] is not None:
            out[fi] = round(out[fi] + cum_prev * (1 - 1 / factor), 4)
    return out


def apply_split_adjustment(stocks):
    """存檔前統一調整拆股公司每股欄位：最新股利（董事會分派日在
    拆股前者除以倍數）＋殖利率重算；最新季 EPS/累計/年增以調整後
    單季序列重算。標記 splitAdj 供前端辨識、不重複調整。"""
    qcache = load_json("quarterly_history.json", {})
    quarters = sorted(qcache)
    for code, splits in get_split_adj().items():
        s = stocks.get(code)
        if not s:
            continue
        factor = 1
        for split_date, f, _fr, _dt in splits:
            if s.get("dividendBoardDate") and s["dividendBoardDate"] < split_date:
                factor *= f
        if factor != 1:
            for k in ("dividendCash", "dividendCashAnnual"):
                if s.get(k) is not None:
                    s[k] = round(s[k] / factor, 4)
            annual = s.get("dividendCashAnnual") or s.get("dividendCash")
            if annual and s.get("close"):
                s["dividendYieldCalc"] = round(annual / s["close"] * 100, 2)
        # 單季 EPS 序列（累計差分）調整後回填最新季欄位
        singles = []
        for q in quarters:
            cur = (qcache.get(q) or {}).get(code) or {}
            if q.endswith("Q1"):
                singles.append(cur.get("eps"))
            else:
                prev = (qcache.get(f"{q[:4]}Q{int(q[-1]) - 1}") or {}).get(code) or {}
                singles.append(cur["eps"] - prev["eps"]
                               if cur.get("eps") is not None
                               and prev.get("eps") is not None else None)
        adj = split_adjust_eps_series(code, quarters, singles)
        # 最新有值季度須與 quarterLabel 一致才回填，避免拿舊季冒充
        li = next((i for i in range(len(quarters) - 1, -1, -1)
                   if adj[i] is not None), None)
        if li is not None and quarters[li] == s.get("quarterLabel"):
            s["epsQuarter"] = round(adj[li], 2)
            cum = [adj[i] for i in range(len(quarters))
                   if quarters[i][:4] == quarters[li][:4]]
            if cum and all(v is not None for v in cum):
                s["epsCumulative"] = round(sum(cum), 2)
                ly = [adj[i] for i in range(len(quarters))
                      if quarters[i][:4] == str(int(quarters[li][:4]) - 1)]
                if len(ly) == 4 and all(v is not None for v in ly) and sum(ly) > 0:
                    s["epsCumVsLastYearPct"] = round(sum(cum) / sum(ly) * 100, 1)
            if li >= 4 and adj[li - 4]:
                s["epsYoY"] = round((adj[li] - adj[li - 4]) / adj[li - 4] * 100, 1)
        s["splitAdj"] = 1
        s["splitApplied"] = [e[0] for e in splits]


def fetch_dividends(stocks):
    """股利分派（上市 t187ap45_L JSON＋上櫃 mopsfin t187ap45_O CSV）
    ＋ETF收益分配（證交所 ETF e添富配息清單）＋除權息預告（上市/上櫃）。

    配息頻率依「股利所屬年(季)度」判讀：第1~4季＝季配、上/下半年＝半年配、
    年度＝年配。dividendCash 為最近一次配發金額；dividendCashAnnual 為最近
    一年（以最新董事會分派日往前 365 天）現金股利合計，供殖利率與持股
    預估股息試算（季配股如台積電不能只用單季金額算年殖利率）。
    ETF 無股利分派表，改用證交所配息清單（除息日/發放日/每單位金額），
    近一年合計以除息日在最近 365 天內者加總；槓桿/反向等不配息 ETF
    清單無紀錄，誠實留空。"""
    rows = fetch_json("https://openapi.twse.com.tw/v1/opendata/t187ap45_L")
    try:
        text = fetch_text("https://mopsfin.twse.com.tw/opendata/t187ap45_O.csv")
        rows = rows + list(csv.DictReader(io.StringIO(text.lstrip("\ufeff"))))
    except Exception as e:
        print(f"[warn] 上櫃股利分派抓取失敗: {e}")
    by_code = {}
    for r in rows:
        code = str(r.get("公司代號", "")).strip()
        if code in stocks:
            by_code.setdefault(code, []).append(r)
    for code, rs in by_code.items():
        def board(r):
            bd = str(r.get("董事會（擬議）股利分派日", "")).strip()
            return bd if len(bd) == 7 and bd.isdigit() else ""
        rs.sort(key=board)
        periods = [str(r.get("股利所屬年(季)度", "")).strip() for r in rs]
        if any(p.startswith("第") and p.endswith("季") for p in periods):
            freq = "季配"
        elif any(p in ("上半年", "下半年") for p in periods):
            freq = "半年配"
        elif any(p == "年度" for p in periods):
            freq = "年配"
        else:
            freq = None
        def cash_of(r):
            return sum(num(r.get(k)) or 0 for k in r
                       if "現金股利(元/股)" in k or "發放之現金(元/股)" in k)
        latest = rs[-1]
        cash = cash_of(latest)
        stock = sum(num(latest.get(k)) or 0 for k in latest if "轉增資配股(元/股)" in k)
        s = stocks[code]
        s["dividendCash"] = round(cash, 4) if cash else None
        s["dividendStock"] = round(stock, 4) if stock else None
        s["dividendFreq"] = freq
        s["dividendPeriod"] = str(latest.get("股利所屬年(季)度", "")).strip() or None
        s["dividendYear"] = str(latest.get("股利年度", "")).strip() or None
        # 有分派決議但現金/股票股利皆 0＝該年度不配息，前端誠實標示
        s["dividendNone"] = not cash and not stock
        bd = board(latest)
        if bd:
            s["dividendBoardDate"] = f"{int(bd[:3])+1911}-{bd[3:5]}-{bd[5:]}"
            try:
                latest_day = date(int(bd[:3]) + 1911, int(bd[3:5]), int(bd[5:]))
                annual = 0.0
                for r in rs:
                    b = board(r)
                    if not b:
                        continue
                    d = date(int(b[:3]) + 1911, int(b[3:5]), int(b[5:]))
                    if 0 <= (latest_day - d).days < 365:
                        annual += cash_of(r)
                if annual:
                    s["dividendCashAnnual"] = round(annual, 4)
            except ValueError:
                pass
        annual = s.get("dividendCashAnnual") or cash
        if annual and s.get("close"):
            s["dividendYieldCalc"] = round(annual / s["close"] * 100, 2)
    # ETF 收益分配（證交所配息清單，含上市/上櫃 ETF；近兩年）
    try:
        today = datetime.now(TPE).date()
        url = ("https://www.twse.com.tw/zh/ETFortune/dividendList"
               f"?startDate={today.year-1}&endDate={today.year+1}")
        html = fetch_text(url, timeout=90)
        etf = {}
        for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", html, re.S):
            cells = [re.sub(r"<[^>]+>", "", c).strip()
                     for c in re.findall(r"<td[^>]*>(.*?)</td>", tr, re.S)]
            if len(cells) < 6 or cells[0] not in stocks:
                continue
            def roc(t):
                m = re.match(r"(\d+)年(\d+)月(\d+)日", t or "")
                return date(int(m.group(1)) + 1911, int(m.group(2)),
                            int(m.group(3))) if m else None
            ex, pay, amt = roc(cells[2]), roc(cells[4]), num(cells[5])
            if ex:
                etf.setdefault(cells[0], []).append((ex, pay, amt))
        for code, ds in etf.items():
            ds.sort()
            s = stocks[code]
            past = [d for d in ds if d[0] <= today and d[2]]
            upcoming = [d for d in ds if d[0] > today]
            latest = past[-1] if past else None
            annual = sum(d[2] for d in past if (today - d[0]).days < 365)
            if latest:
                s["dividendCash"] = round(latest[2], 4)
                s["dividendPayDate"] = latest[1].isoformat() if latest[1] else None
            if annual:
                s["dividendCashAnnual"] = round(annual, 4)
                n = sum(1 for d in past if (today - d[0]).days < 365)
                s["dividendFreq"] = ("月配" if n >= 10 else "季配" if n >= 4
                                     else "半年配" if n == 2 else "年配")
                if s.get("close"):
                    s["dividendYieldCalc"] = round(annual / s["close"] * 100, 2)
            if upcoming:
                s["exDividendDate"] = upcoming[0][0].isoformat()
                if upcoming[0][1]:
                    s["dividendPayDate"] = upcoming[0][1].isoformat()
                if upcoming[0][2]:
                    s["dividendCash"] = round(upcoming[0][2], 4)
            elif latest:
                s["exDividendDate"] = latest[0].isoformat()
    except Exception as e:
        print(f"[warn] ETF配息清單抓取失敗: {e}")
    try:
        ex = fetch_json("https://openapi.twse.com.tw/v1/exchangeReport/TWT48U_ALL")
        for r in ex:
            code = str(r.get("Code", "")).strip()
            if code in stocks:
                d = str(r.get("Date", "")).strip()
                if len(d) == 7 and d.isdigit():
                    stocks[code]["exDividendDate"] = f"{int(d[:3])+1911}-{d[3:5]}-{d[5:]}"
                if num(r.get("CashDividend")):
                    stocks[code]["dividendCash"] = num(r.get("CashDividend"))
    except Exception:
        pass
    try:
        ex = fetch_json("https://www.tpex.org.tw/openapi/v1/tpex_exright_prepost")
        for r in ex:
            code = str(r.get("SecuritiesCompanyCode", "")).strip()
            if code in stocks:
                d = str(r.get("ExRrightsExDividendDate", "")).strip()
                if len(d) == 7 and d.isdigit():
                    stocks[code]["exDividendDate"] = f"{int(d[:3])+1911}-{d[3:5]}-{d[5:]}"
                if num(r.get("CashDividend")):
                    stocks[code]["dividendCash"] = num(r.get("CashDividend"))
                if num(r.get("StockDividendRatio")):
                    stocks[code]["dividendStock"] = round(
                        num(r.get("StockDividendRatio")) * 10, 4)
    except Exception:
        pass

def _parse_dividend_history_html(html):
    """MOPS 公司股利分派情形（ajax_t05st09_2）→ {西元年: [現金, 股票]}。
    依股利所屬年(季)度的年份彙總（季配/半年配同年加總）；同年同期間
    重複列（董事會擬議→股東會確認）只取進度最確定的一列，避免重複加總。"""
    best = {}
    for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", html, re.S | re.I):
        cells = [re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", c)).replace("&nbsp;", " ").strip()
                 for c in re.findall(r"<td[^>]*>(.*?)</td>", tr, re.S | re.I)]
        if len(cells) < 17:
            continue
        m = re.match(r"(\d{2,3})年\s*(.*)", cells[1])
        if not m:
            continue
        year = int(m.group(1)) + 1911
        period = m.group(2).strip()
        cash = sum(num(cells[i]) or 0 for i in (10, 11, 12))
        stock = sum(num(cells[i]) or 0 for i in (14, 15, 16))
        rank = 3 if "股東會確認" in cells[0] else 2 if "董事會決議" in cells[0] else 1
        key = (year, period, cells[3])
        if key not in best or rank >= best[key][0]:
            best[key] = (rank, cash, stock)
    by_year = {}
    for (year, _p, _q), (_r, cash, stock) in best.items():
        cur = by_year.setdefault(year, [0.0, 0.0])
        cur[0] += cash
        cur[1] += stock
    return {y: [round(c, 4), round(s, 4)] for y, (c, s) in by_year.items()}


def _fetch_one_dividend_history(code, roc_from, roc_to):
    import time as _t
    import urllib.parse
    form = {"step": "1", "firstin": "ture", "off": "1", "queryName": "co_id",
            "inpuType": "co_id", "TYPEK": "all", "isnew": "false",
            "co_id": code, "date1": str(roc_from), "date2": str(roc_to),
            "qryType": "1"}
    last = None
    for i in range(3):
        try:
            req = urllib.request.Request(
                "https://mopsov.twse.com.tw/mops/web/ajax_t05st09_2",
                data=urllib.parse.urlencode(form).encode(),
                headers={**UA, "Referer": "https://mopsov.twse.com.tw/mops/web/t05st09_2"})
            with urllib.request.urlopen(req, timeout=60) as r:
                html = r.read().decode("utf-8", "replace")
            if "公司股利分派情形" not in html:
                raise ValueError("回應非股利分派頁")
            return _parse_dividend_history_html(html)
        except Exception as e:
            last = e
            _t.sleep(2 * (i + 1))
    raise last


def fetch_dividend_history(stocks, data_date):
    """歷年股息政策（個股頁長條圖）：data/dividend_history.json 累積保存。
    個股逐檔查 MOPS 股利分派情形（近 13 年，圖表顯示近 12 年），每輪
    輪替回補未涵蓋（成交值大優先）與逾 45 天未更新者，時間上限內
    盡量多抓；ETF 用證交所配息清單近 12 年依除息年加總。"""
    import time as _t
    from concurrent.futures import ThreadPoolExecutor, as_completed
    store = load_json("dividend_history.json", {})
    history = store.get("history") or {}
    fetched = store.get("fetched") or {}
    today = parse_iso_date(data_date) or datetime.now(TPE).date()
    roc_to = today.year - 1911
    roc_from = roc_to - 12
    # ETF 歷年配息（一次抓近 12 年清單，依除息年加總）
    try:
        url = ("https://www.twse.com.tw/zh/ETFortune/dividendList"
               f"?startDate={today.year - 11}&endDate={today.year + 1}")
        html = fetch_text(url, timeout=120)
        etf = {}
        for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", html, re.S):
            cells = [re.sub(r"<[^>]+>", "", c).strip()
                     for c in re.findall(r"<td[^>]*>(.*?)</td>", tr, re.S)]
            if len(cells) < 6 or cells[0] not in stocks:
                continue
            m = re.match(r"(\d+)年(\d+)月(\d+)日", cells[2] or "")
            amt = num(cells[5])
            if m and amt:
                y = int(m.group(1)) + 1911
                etf.setdefault(cells[0], {})[y] = etf.setdefault(cells[0], {}).get(y, 0) + amt
        for code, by_year in etf.items():
            history[code] = [[y, round(by_year[y], 4), 0] for y in sorted(by_year)]
            fetched[code] = today.isoformat()
    except Exception as e:
        print(f"[warn] ETF歷年配息抓取失敗: {e}")
    # 個股輪替回補
    cap = _cap("DIV_HIST_CAP", 60, 400)
    deadline = _t.time() + _cap("DIV_HIST_SECONDS", 120, 600)
    cands = [s for s in stocks.values() if not is_etf_code(s["code"])]
    def stale_days(s):
        d = parse_iso_date(fetched.get(s["code"]))
        return (today - d).days if d else 9999
    todo = [s for s in cands if stale_days(s) > 45]
    todo.sort(key=lambda s: (0 if s["code"] not in fetched else 1,
                             -(s.get("turnoverValue") or 0)))
    todo = todo[:cap]
    done = 0
    if todo:
        with ThreadPoolExecutor(max_workers=int(os.environ.get("DIV_HIST_WORKERS", "6"))) as ex:
            futs = {ex.submit(_fetch_one_dividend_history, s["code"],
                              roc_from, roc_to): s["code"] for s in todo}
            for fut in as_completed(futs):
                code = futs[fut]
                try:
                    by_year = fut.result()
                    history[code] = [[y, v[0], v[1]] for y, v in sorted(by_year.items())]
                    fetched[code] = today.isoformat()
                    done += 1
                except Exception as e:
                    print(f"[warn] {code} 歷年股利抓取失敗: {e}")
                if _t.time() > deadline:
                    ex.shutdown(wait=False, cancel_futures=True)
                    break
    store = {"updated": today.isoformat(), "history": history, "fetched": fetched}
    save_json_compact("dividend_history.json", store)
    covered = sum(1 for s in cands if s["code"] in fetched)
    print(f"[ok] 歷年股利 本輪回補 {done} 檔，個股涵蓋 {covered}/{len(cands)}")


def _zero_fill_inst(stocks, batch, market, day, eligible):
    """官方法人清單只列當日有法人買賣的個股：未列入＝當日法人買賣超為 0，
    不是沒資料。舊版未列入者整組沿用舊日期（博晟生醫 6733 停在 12/23、
    全市場 212 檔落後）。覆蓋率夠高（清單完整）才補 0，避免殘缺清單誤判；
    只補價格日期與法人日期相同（當日有交易）者，停牌/價格落後者保留舊標示。"""
    if not eligible or len(batch) < eligible * 0.75:
        return 0
    filled = 0
    for code, s in stocks.items():
        if s.get("market") != market or code in batch:
            continue
        if s.get("priceDate") not in (None, day.isoformat()):
            continue
        s.update({"foreignNet": 0, "trustNet": 0, "dealerNet": 0,
                  "dealerHedgeNet": 0, "instNet": 0, "instDate": day.isoformat()})
        filled += 1
    if filled:
        print(f"[ok] 三大法人（{market}）未列入官方清單補 0：{filled} 檔（{day}）")
    return filled

def fetch_institutional(stocks, data_date=None):
    """三大法人買賣超（上市，T86）。以資料日期為準往前找最近已發布交易日，
    避免盤前/假日用「今天」抓到空資料；實際日期寫入 instDate。"""
    last=None
    for day in trading_day_candidates(data_date):
        # 中文版未公布時改抓英文版（同一官方資料，英文版有時先出）；英文版無名稱欄、欄位位置固定
        data=None; rows=[]
        for url in (f"https://www.twse.com.tw/rwd/zh/fund/T86?date={day:%Y%m%d}&selectType=ALLBUT0999&response=json",
                    f"https://www.twse.com.tw/en/fund/T86?date={day:%Y%m%d}&selectType=ALLBUT0999&response=json"):
            try: cand=fetch_json(url)
            except Exception as e: last=e; continue
            if cand.get("data") and _resp_date_ok(cand, day):
                data,rows=cand,cand["data"]; break
        if not rows: continue
        fields=data.get("fields") or []; idx={n:i for i,n in enumerate(fields)}
        def col(row,*names):
            for n in names:
                if isinstance(n,int):
                    if len(row)>n: return num(row[n])
                elif n in idx: return num(row[idx[n]])
            return None
        en = "Security Code" in idx  # 英文版位置：外資淨3 投信淨9 自營自行淨13 避險淨16 合計17
        applied=0; batch={}
        for row in rows:
            code=str(row[0]).strip()
            if code not in stocks: continue
            foreign=col(row,3) if en else col(row,"外陸資買賣超股數(不含外資自營商)","外資買賣超股數")
            trust=col(row,9) if en else col(row,"投信買賣超股數")
            # 自營欄口徑同股票挖土機：自營商(自行買賣)，避險另欄；
            # 三大法人合計 = 外資+投信+自營自行+自營避險
            dealer=col(row,13) if en else col(row,"自營商買賣超股數(自行買賣)","自營商買賣超股數")
            hedge=col(row,16) if en else col(row,"自營商買賣超股數(避險)")
            total=col(row,17) if en else col(row,"三大法人買賣超股數")
            def lots(v): return int(round(v/1000)) if v is not None else None
            batch[code]={
                "foreignNet": lots(foreign), "trustNet": lots(trust),
                "dealerNet": lots(dealer), "dealerHedgeNet": lots(hedge),
                "instNet": lots(total), "instDate": day.isoformat(),
            }; applied+=1
        eligible=sum(1 for s in stocks.values() if s.get("market")=="上市")
        if applied and (eligible<=200 or applied>=eligible*0.5):
            for code,entry in batch.items(): stocks[code].update(entry)
            _zero_fill_inst(stocks, batch, "上市", day, eligible)
            print(f"[ok] 三大法人（上市）資料日期 {day}，{applied} 檔")
            return day.isoformat()
        if applied:
            print(f"[warn] 三大法人（上市）{day} 覆蓋僅 {applied}/{eligible}，視為殘缺往前找",
                  file=sys.stderr)
    raise ValueError(f"上市三大法人近10日皆無資料：{last}")

def _parse_twse_margin(data, stocks, day):
    """解析上市 MI_MARGN 為 {code: 欄位}，不直接寫 stocks（覆蓋驗證後才併入）。"""
    batch={}
    for table in data.get("tables", []):
        fields = table.get("fields") or []
        flat = " ".join(str(f) for f in fields) + " " + str(table.get("title") or "")
        if "融資" not in flat or "代號" not in fields:
            continue
        for row in table.get("data") or []:
            code = str(row[0]).strip()
            if code not in stocks or len(row) < 13:
                continue
            m_prev, m_now = num(row[5]), num(row[6])
            s_prev, s_now = num(row[11]), num(row[12])
            batch[code]={
                "marginChange": int(m_now - m_prev) if None not in (m_now, m_prev) else None,
                "shortChange": int(s_now - s_prev) if None not in (s_now, s_prev) else None,
                "marginBalance": int(m_now) if m_now is not None else None,
                "shortBalance": int(s_now) if s_now is not None else None,
                "shortMarginRatio": round(s_now / m_now * 100, 1) if m_now else None,
                "marginDate": day.isoformat(),
            }
        break
    return batch

def fetch_margin(stocks, data_date=None):
    """融資融券增減與券資比（上市，MI_MARGN）。當日未發布往前抓最近交易日。"""
    data=None; used=None; batch={}
    eligible=sum(1 for s in stocks.values() if s.get("market")=="上市")
    for day in trading_day_candidates(data_date):
        url=("https://www.twse.com.tw/rwd/zh/marginTrading/MI_MARGN"
             f"?date={day:%Y%m%d}&selectType=ALL&response=json")
        try: cand=fetch_json(url)
        except Exception: continue
        if not _resp_date_ok(cand, day):
            continue
        if any((t.get("data") for t in cand.get("tables",[]))):
            parsed=_parse_twse_margin(cand, stocks, day)
            if parsed and (eligible<=200 or len(parsed)>=eligible*0.5):
                data,used,batch=cand,day,parsed; break
            if parsed:
                print(f"[warn] 融資融券（上市）{day} 覆蓋僅 {len(parsed)}/{eligible}，視為殘缺往前找",
                      file=sys.stderr)
    if data is None: raise ValueError("上市融資融券近10日皆無完整資料")
    if data_date and used.isoformat() < data_date:
        # TWSE 融資公布較晚時靜默退前一交易日曾造成整批落後一天卻無紀錄，
        # fallback 必須留 log，尾段 refetch_lagging_margin_sbl 會再重抓一次。
        print(f"[warn] 融資融券（上市）退用 {used}（資料日 {data_date} 尚未公布），"
              f"{len(batch)} 檔標 {used}", file=sys.stderr)
    for code,entry in batch.items(): stocks[code].update(entry)
    # 手動補融資（玩股網瀏覽查詢）：官方日期落後時用補值，官方追上自動覆蓋
    for _code, _ov in load_json("manual_override.json", {}).items():
        _st = stocks.get(_code)
        if _st and _ov.get("marginChange") is not None and \
                (_st.get("marginDate") or "") < (_ov.get("marginDate") or ""):
            _st["marginChange"] = _ov["marginChange"]
            _st["marginDate"] = _ov["marginDate"]
            # 補值只有融資增減時，舊融券/餘額/券資比不得跟著標新日期
            for _k in ("shortChange", "marginBalance", "shortBalance",
                       "shortMarginRatio"):
                _st[_k] = _ov.get(_k)



def _margin_totals_day(day):
    """單日全市場融資融券合計（上市 MI_MARGN＋上櫃 margin/balance），回傳 dict 或 None。
    日期守門：回應日期與請求日不符（來源忽略 date 回前一交易日）該市場整批不收；
    兩市場都齊才回傳，缺一邊回 None 等下一輪重抓，不把半邊合計存成當日全市場。"""
    tot = {"marginChange": 0, "marginBalance": 0, "shortChange": 0, "shortBalance": 0}
    got = {"上市": 0, "上櫃": 0}
    def curl_json(url):
        import subprocess
        out = subprocess.run(["curl", "-s", "--http1.1", "--max-time", "25",
                              "-A", UA["User-Agent"], url],
                             capture_output=True, timeout=30)
        return json.loads(out.stdout.decode("utf-8-sig", "replace"))
    try:
        data = curl_json("https://www.twse.com.tw/rwd/zh/marginTrading/MI_MARGN"
                         f"?date={day:%Y%m%d}&selectType=ALL&response=json")
        if not _resp_date_ok(data, day):
            print(f"[warn] 融資融券合計（上市 {day}）回應日期不符，不收", file=sys.stderr)
        else:
            for table in data.get("tables", []):
                fields = table.get("fields") or []
                if "融資" not in (" ".join(map(str, fields)) + str(table.get("title") or "")) or "代號" not in fields:
                    continue
                for row in table.get("data") or []:
                    if len(row) < 13: continue
                    m_prev, m_now, s_prev, s_now = num(row[5]), num(row[6]), num(row[11]), num(row[12])
                    if None in (m_prev, m_now, s_prev, s_now): continue
                    tot["marginChange"] += m_now - m_prev; tot["marginBalance"] += m_now
                    tot["shortChange"] += s_now - s_prev; tot["shortBalance"] += s_now; got["上市"] += 1
                break
    except Exception as e:
        print(f"[warn] 融資融券合計（上市 {day}）失敗：{e}", file=sys.stderr)
    try:
        data = curl_json(
            "https://www.tpex.org.tw/www/zh-tw/margin/balance"
            f"?date={day.year}/{day.month:02d}/{day.day:02d}&response=json")
        if not _resp_date_ok(data, day):
            print(f"[warn] 融資融券合計（上櫃 {day}）回應日期不符，不收", file=sys.stderr)
        else:
            for table in data.get("tables", []):
                fields = table.get("fields") or []; idx = {f: i for i, f in enumerate(fields)}
                if "資餘額" not in idx: continue
                for row in table.get("data") or []:
                    def g(name):
                        return num(row[idx[name]]) if name in idx and idx[name] < len(row) else None
                    m_prev, m_now = g("前資餘額(張)"), g("資餘額")
                    s_prev, s_now = g("前券餘額(張)"), g("券餘額")
                    if None in (m_prev, m_now, s_prev, s_now): continue
                    tot["marginChange"] += m_now - m_prev; tot["marginBalance"] += m_now
                    tot["shortChange"] += s_now - s_prev; tot["shortBalance"] += s_now; got["上櫃"] += 1
    except Exception as e:
        print(f"[warn] 融資融券合計（上櫃 {day}）失敗：{e}", file=sys.stderr)
    if got["上市"] < 500 or got["上櫃"] < 300:
        print(f"[warn] 融資融券合計 {day} 覆蓋不足（上市 {got['上市']}、上櫃 {got['上櫃']}），"
              "不存半邊合計，下一輪重抓", file=sys.stderr)
        return None
    return {k: int(round(v)) for k, v in tot.items()}


def update_margin_history(stocks, data_date):
    """累積全市場融資融券每日合計（data/margin_history.json），缺漏往回補近 30 個交易日。"""
    hist = load_json("margin_history.json", {"days": []})
    by = {d["date"]: d for d in hist.get("days") or [] if d.get("date")}
    cur = parse_iso_date(data_date)
    if cur:
        want, d = [], cur
        while len(want) < 30 and (cur - d).days < 60:
            if d.weekday() < 5: want.append(d)
            d -= timedelta(days=1)
        fetched = 0
        for day in want:
            if day.isoformat() in by: continue
            if fetched >= 30: break
            fetched += 1
            tot = _margin_totals_day(day)
            if tot:
                by[day.isoformat()] = {"date": day.isoformat(), **tot}
                print(f"[ok] 融資融券合計歷史 {day}")
    days = [by[d] for d in sorted(by)][-90:]
    save_json_compact("margin_history.json", {"days": days})

def fetch_monthly_revenue(stocks):
    """上市＋上櫃公司月營收（同 t187ap05 格式；產業別一併補齊，
    上櫃產業別供太空人產業資金雷達/流向/領漲彙總）。"""
    rows = fetch_json("https://openapi.twse.com.tw/v1/opendata/t187ap05_L")
    try:
        rows = rows + fetch_json("https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap05_O")
    except Exception as e:
        print(f"[warn] 上櫃月營收/產業別失敗：{e}", file=sys.stderr)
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


def fetch_indices(data_date=None):
    """加權/櫃買等指數。先抓指定日期 MI_INDEX（盤後即公布），失敗退 OpenAPI。"""
    wanted = {"發行量加權股價指數": "加權指數", "櫃買指數": "櫃買指數"}
    days = trading_day_candidates(data_date) if data_date else [datetime.now(TPE).date()]
    for day in days:
        try:
            data = fetch_json(
                "https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX"
                f"?date={day:%Y%m%d}&type=IND&response=json")
            if not _resp_date_ok(data, day):
                continue
            out = []
            for table in data.get("tables", []):
                fields = table.get("fields") or []
                if "指數" not in fields or "收盤指數" not in fields:
                    continue
                idx = {f: i for i, f in enumerate(fields)}
                for row in table.get("data") or []:
                    name = str(row[idx["指數"]]).strip()
                    if name not in wanted:
                        continue
                    close = num(row[idx["收盤指數"]])
                    change = num(row[idx["漲跌點數"]]) if "漲跌點數" in idx else None
                    sign_raw = str(row[idx["漲跌(+/-)"]]) if "漲跌(+/-)" in idx else ""
                    if change is not None and "-" in sign_raw:
                        change = -abs(change)
                    prev = close - change if None not in (close, change) else None
                    out.append({"name": wanted[name], "value": close, "change": change,
                                "changePct": round(change / prev * 100, 2) if prev else None})
            if out:
                return out
        except Exception:
            continue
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


def fetch_institutional_amount(data_date=None):
    """三大法人買賣金額（億元，BFI82U）。當日未發布往前抓最近交易日。"""
    data={"data":[]}; found_day=None
    for day in trading_day_candidates(data_date):
        # 中文版未公布時改抓英文版（同一官方資料，英文版有時先出，別站先出即此故）
        for url in (f"https://www.twse.com.tw/rwd/zh/fund/BFI82U?dayDate={day:%Y%m%d}&type=day&response=json",
                    f"https://www.twse.com.tw/en/fund/BFI82U?dayDate={day:%Y%m%d}&type=day&response=json"):
            try: cand=fetch_json(url)
            except Exception: continue
            if cand.get("data") and _resp_date_ok(cand, day):
                data=cand; found_day=day; break
        if found_day: break
    # 自營商＝自行＋避險（同官方合計口徑）；合計直接用官方合計列
    rename = {"外資及陸資(不含外資自營商)": "外資", "投信": "投信",
              "自營商(自行買賣)": "自營商", "自營商(避險)": "自營商",
              "Foreign Investors": "外資", "Investment Trusts": "投信",
              "Dealers (Proprietary)": "自營商", "Dealers (Hedge)": "自營商"}
    agg, official_total = {}, None
    for row in data.get("data") or []:
        name = str(row[0]).strip()
        if len(row) < 4: continue
        amt = (num(row[3]) or 0) / 1e8
        if name in ("合計", "Total"): official_total = amt
        elif name in rename: agg[rename[name]] = agg.get(rename[name], 0.0) + amt
        elif "Foreign" in name and "Dealer" not in name: agg["外資"] = agg.get("外資", 0.0) + amt
    out = [{"name": n, "amount": round(agg[n], 2)} for n in ("自營商", "投信", "外資") if n in agg]
    if out:
        total = official_total if official_total is not None else sum(agg.values())
        out.append({"name": "合計", "amount": round(total, 2)})
    return out, (found_day.isoformat() if found_day else None)

def fetch_taiex_history(data_date, months=26):
    """證交所 MI_5MINS_HIST 回補加權指數日收盤（近 months 個月），圖直接有線。"""
    from datetime import date as _date
    y, m = int(data_date[:4]), int(data_date[5:7])
    series = {}
    for back in range(months):
        mm, yy = m - back, y
        while mm <= 0:
            mm += 12; yy -= 1
        try:
            d = fetch_json("https://www.twse.com.tw/rwd/zh/TAIEX/MI_5MINS_HIST"
                           f"?date={yy}{mm:02d}01&response=json")
        except Exception as e:
            print(f"[warn] 指數歷史 {yy}-{mm:02d} 失敗：{e}", file=sys.stderr)
            continue
        for row in d.get("data") or []:
            parts = str(row[0]).split("/")
            if len(parts) != 3:
                continue
            iso = f"{int(parts[0]) + 1911}-{int(parts[1]):02d}-{int(parts[2]):02d}"
            close = num(row[4])
            if close and iso <= data_date:
                series[iso] = {"date": iso, "open": num(row[1]), "high": num(row[2]),
                               "low": num(row[3]), "close": close}
    return [series[k] for k in sorted(series)]



def _pick_key(row, *needles):
    """在 dict 的鍵中找同時包含所有 needle 的鍵（大小寫不敏感）。"""
    for k in row:
        lk = str(k).lower()
        if all(n.lower() in lk for n in needles):
            return k
    return None


def fetch_tpex_institutional(stocks, data_date=None):
    """上櫃三大法人（櫃買 dailyTrade，可指定日期）。當日未發布往前抓最近交易日。
    欄位組：外資合計買賣超 idx10、投信 idx13、自營商合計 idx22、三大法人合計 idx23。"""
    last=None
    for day in trading_day_candidates(data_date):
        url=("https://www.tpex.org.tw/www/zh-tw/insti/dailyTrade?type=Daily&sect=EW"
             f"&date={day:%Y/%m/%d}&response=json")
        try: data=fetch_json(url, timeout=40)
        except Exception as e: last=e; continue
        if not _resp_date_ok(data, day): continue
        tables=data.get("tables") or []
        rows=tables[0].get("data") if tables else []
        if not rows: continue
        applied=0; batch={}
        for row in rows:
            if len(row)<24: continue
            code=str(row[0]).strip()
            if code not in stocks: continue
            def lots(i):
                v=num(row[i]); return int(round(v/1000)) if v is not None else None
            # idx16 自營自行、idx19 自營避險、idx22 自營合計、idx23 三大合計
            batch[code]={"foreignNet":lots(10),"trustNet":lots(13),
                "dealerNet":lots(16),"dealerHedgeNet":lots(19),
                "instNet":lots(23),"instDate":day.isoformat()}
            applied+=1
        eligible=sum(1 for s in stocks.values() if s.get("market")=="上櫃")
        if applied and (eligible<=200 or applied>=eligible*0.5):
            for code,entry in batch.items(): stocks[code].update(entry)
            _zero_fill_inst(stocks, batch, "上櫃", day, eligible)
            print(f"[ok] 三大法人（上櫃）資料日期 {day}，{applied} 檔")
            return day.isoformat()
        if applied:
            print(f"[warn] 三大法人（上櫃）{day} 覆蓋僅 {applied}/{eligible}，視為殘缺往前找",
                  file=sys.stderr)
    raise ValueError(f"上櫃三大法人近10日皆無資料：{last}")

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


def _roc_date_to_iso(raw):
    raw=str(raw or "").strip().replace("/","").replace("-","")
    if len(raw)==7 and raw.isdigit():
        return f"{int(raw[:3])+1911}-{raw[3:5]}-{raw[5:7]}"
    if len(raw)==8 and raw.isdigit():
        return f"{raw[:4]}-{raw[4:6]}-{raw[6:8]}"
    return None


def fetch_foreign_holding_tpex(stocks):
    """上櫃外資持股比（櫃買 OpenAPI tpex_3insti_qfii 排行表）。

    注意：舊端點 tpex_qfii_trading 不存在（回首頁 HTML），導致上櫃全缺；
    正確端點為 tpex_3insti_qfii，持股比率欄位 PercentageOfSharesOC/FMIHeld。
    排行表只列有外資持股者，未列入之上櫃個股（多為債券 ETF）留空不推估。
    """
    rows = fetch_json("https://www.tpex.org.tw/openapi/v1/tpex_3insti_qfii")
    if not isinstance(rows, list) or not rows:
        raise ValueError("上櫃外資持股資料為空或格式不符")
    applied = 0
    for r in rows:
        code = str(r.get("SecuritiesCompanyCode", "")).strip()
        ratio = num(str(r.get("PercentageOfSharesOC/FMIHeld", "")).replace("%", ""))
        if code in stocks and ratio is not None:
            stocks[code]["foreignHoldingRatio"] = round(ratio, 2)
            date = _roc_date_to_iso(r.get("Date"))
            if date:
                stocks[code]["foreignHoldingDate"] = date
            applied += 1
    if not applied:
        raise ValueError("上櫃外資持股無可用資料列")
    print(f"[ok] 上櫃外資持股比 {applied} 檔")


def fetch_tpex_qfii_history(target):
    """上櫃外資持股比歷史（櫃買網站 insti/qfii，可指定日期）。

    回傳 (實際資料日期 ISO, {code: ratio})；無資料拋錯。
    欄位：排行/代號/名稱/發行股數/尚可投資股數/持有股數/尚可比率/持股比率/上限/備註
    """
    url = ("https://www.tpex.org.tw/www/zh-tw/insti/qfii"
           f"?date={target:%Y/%m/%d}&response=json")
    # 歷史回補逐月多次呼叫，用短逾時避免單次卡住拖慢整輪排程
    import subprocess
    out = subprocess.run(
        ["curl", "-s", "--http1.1", "--retry", "2", "--max-time", "30",
         "-A", UA["User-Agent"], url],
        capture_output=True, text=True, timeout=90)
    data = json.loads(out.stdout)
    tables = data.get("tables") or []
    if not tables or not tables[0].get("data"):
        raise ValueError("上櫃外資持股歷史無資料")
    table = tables[0]
    fields = table.get("fields") or []
    ratio_idx = next((i for i, f in enumerate(fields) if "持股比率" in str(f)), 7)
    out = {}
    for row in table["data"]:
        code = str(row[1]).strip() if len(row) > 1 else ""
        ratio = num(str(row[ratio_idx]).replace("%", "")) if ratio_idx < len(row) else None
        if code and ratio is not None:
            out[code] = round(ratio, 2)
    if len(out) < SNAPSHOT_MIN_CODES:
        raise ValueError("上櫃外資持股歷史檔數不足")
    return _roc_date_to_iso(table.get("date")) or target.isoformat(), out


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
        if not is_stock_or_etf(code) or level is None or ratio is None:
            continue
        entry = out.setdefault(code, {"bigHolder400Ratio": 0.0,
                                      "bigHolder1000Ratio": 0.0, "holderDate": None,
                                      "smallHolder10Ratio": 0.0, "shareholderCount": None})
        if int(level) in TDCC_BIG400_LEVELS:
            entry["bigHolder400Ratio"] += ratio
        if int(level) in TDCC_BIG1000_LEVELS:
            entry["bigHolder1000Ratio"] += ratio
        if int(level) in (1, 2, 3):  # 10張以下（1~10,000股）
            entry["smallHolder10Ratio"] += ratio
        if int(level) == 17:  # 合計人數
            entry["shareholderCount"] = int(num(r[3])) if num(r[3]) is not None else None
        if len(date_raw) == 8 and date_raw.isdigit():
            entry["holderDate"] = f"{date_raw[:4]}-{date_raw[4:6]}-{date_raw[6:8]}"
    for entry in out.values():
        entry["bigHolder400Ratio"] = round(entry["bigHolder400Ratio"], 2)
        entry["bigHolder1000Ratio"] = round(entry["bigHolder1000Ratio"], 2)
        entry["smallHolder10Ratio"] = round(entry["smallHolder10Ratio"], 2)
    if not out:
        raise ValueError("集保股權分散表無可用資料列")
    return out


_TDCC_TEXT = None
def _tdcc_text():
    """集保分散表全市場大檔（約2.4MB）：大戶比與發行股數共用同一次下載，
    避免同輪抓兩次逾時（12/29 兩步皆 timed out，turnoverRate/sharesOutstanding
    全缺、熱門籌碼變0檔）。逾時拉長至120秒。"""
    global _TDCC_TEXT
    if _TDCC_TEXT is None:
        _TDCC_TEXT = fetch_text("https://opendata.tdcc.com.tw/getOD.ashx?id=1-5", timeout=120)
    return _TDCC_TEXT


def fetch_tdcc_holders(stocks):
    """集保大戶持股比（每週更新；每日排程抓最新一期，日期以資料本身為準）。"""
    text = _tdcc_text()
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
        # 平盤（漲跌皆 0，如 2609/8088 12/18）RSI=50，不得誤判 100 入選
        return 100.0 if avg_g > 0 else 50.0
    return round(100 - 100 / (1 + avg_g / avg_l), 1)


def rsi_wilder(closes, period=5):
    """Wilder RSI（台股看盤軟體口徑）：盟立 2026-12-17 RSI5=66.9 核對一致。"""
    closes = [c for c in closes if c is not None]
    if len(closes) < period + 1:
        return None
    gains = [max(b - a, 0) for a, b in zip(closes, closes[1:])]
    losses = [max(a - b, 0) for a, b in zip(closes, closes[1:])]
    avg_g, avg_l = statistics.mean(gains[:period]), statistics.mean(losses[:period])
    for g, l in zip(gains[period:], losses[period:]):
        avg_g = (avg_g * (period - 1) + g) / period
        avg_l = (avg_l * (period - 1) + l) / period
    if avg_l == 0:
        return 100.0 if avg_g > 0 else 50.0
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


def apply_ytd_return(stocks, history, data_date):
    """今年以來報酬（hz）：年初基準＝去年最後交易日收盤（history 累積
    官方收盤），基準年自動跟 data_date 年份走、明年自動換基準。
    口徑：價格漲幅，未含現金股息/除權還原（頁面明標）；面額分割
    （SPLIT_ADJ＋splits.json）生效日在基準日之後者，基準價除以倍數
    換算現行股數基準，不算出假報酬。今年新掛牌無基準價者不列入
    （欄位留空），基準日距去年底超過 15 天（長期停牌/資料斷檔）
    亦不列入，避免拿舊價冒充年初價。"""
    year = int(data_date[:4])
    cutoff = f"{year - 1}-12-31"
    cutoff_d = parse_iso_date(cutoff)
    splits_map = get_split_adj()
    covered = 0
    for code, s in stocks.items():
        s.pop("ytdReturnPct", None)
        s.pop("ytdBaseClose", None)
        s.pop("ytdBaseDate", None)
        close = s.get("close")
        if not close or close <= 0:
            continue
        base = None
        for h in history.get(code) or []:
            d = h.get("date")
            if d and d <= cutoff and h.get("close"):
                if base is None or d > base[0]:
                    base = (d, h["close"])
        if not base:
            continue
        base_d = parse_iso_date(base[0])
        if not base_d or (cutoff_d - base_d).days > 15:
            continue
        base_close = base[1]
        for split_date, factor, _fr, _dt in splits_map.get(code) or []:
            if base[0] < split_date <= data_date and factor:
                base_close = base_close / factor
        if base_close <= 0:
            continue
        s["ytdBaseClose"] = round(base_close, 4)
        s["ytdBaseDate"] = base[0]
        s["ytdReturnPct"] = round((close / base_close - 1) * 100, 2)
        covered += 1
    print(f"[ok] 今年以來報酬 {year} 年基準 {cutoff} 前最後收盤，涵蓋 {covered}/{len(stocks)} 檔")
    return covered


def compute_indicators(stocks, history, data_date):
    """history: {code: [{date, close, high, low, volume}, ...]}，逐日累積、保留近 500 日
    （顯示一年 260 日＋年線 MA240 需前置 239 日，均線才能整段連續）。

    同時補齊主力欄位：合計/自營商缺一項時以其餘欄位推算（不編造）。
    """
    for code, s in stocks.items():
        hist = history.setdefault(code, [])
        # 價格日期以該市場實際公布日為準：上市/上櫃公布不同步時，
        # 落後市場的收盤不得寫進 data_date 那一列污染歷史K與均線。
        pdate = s.get("priceDate") or data_date
        if s.get("close") is not None and parse_iso_date(pdate):
            entry = {"date": pdate, "close": s["close"], "open": s.get("open"),
                     "high": s.get("high"), "low": s.get("low"),
                     "volume": s.get("volume")}
            existing = next((h for h in hist if h.get("date") == pdate), None)
            if existing is not None:
                # 同日重跑以最新值覆蓋（盤後正確收盤覆蓋盤中占位列），缺值不洗掉舊值
                for k, v in entry.items():
                    if v is not None:
                        existing[k] = v
            elif not hist or hist[-1]["date"] < pdate:
                hist.append(entry)
                del hist[:-500]
        closes = [h["close"] for h in hist if h.get("close") is not None]
        vols = [h["volume"] for h in hist if h.get("volume")]
        s["rsi"] = rsi(closes)
        s["rsi1"] = rsi(closes, 1)
        s["rsi5"] = rsi_wilder(closes, 5)
        # 興櫃轉上市等新掛牌：近 5 筆內有 >=10 天斷檔（如耐特 8058
        # 12/03 興櫃 75.7 -> 12/17 上市 62.2），均線只用新段計算，
        # 否則混入興櫃價使 MA20 失真、突破判斷錯誤（同挖土機口徑）。
        seg = closes
        dated = [h for h in hist if h.get("close") is not None and h.get("date")]
        for i in range(max(1, len(dated) - 4), len(dated)):
            gap = (parse_iso_date(dated[i]["date"])
                   - parse_iso_date(dated[i - 1]["date"])).days
            if gap >= 10:
                seg = [h["close"] for h in dated[i:]]
        if len(seg) >= 5:
            s["ma5"] = round(statistics.mean(seg[-5:]), 2)
        if len(seg) >= 2:
            ma20 = statistics.mean(seg[-20:])
            s["ma20"] = round(ma20, 2)
            s["aboveMa20"] = seg[-1] > ma20
            prev_ma20 = statistics.mean(seg[-21:-1]) if len(seg) >= 3 else seg[-2]
            s["breakMa20"] = seg[-2] <= prev_ma20 and seg[-1] > ma20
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
        hedge = s.get("dealerHedgeNet") or 0
        if tot is None and None not in (f, tr, de):
            s["instNet"] = f + tr + de + hedge
        elif de is None and None not in (tot, f, tr):
            s["dealerNet"] = tot - f - tr - hedge
        if len(vols) >= 6 and statistics.mean(vols[-6:-1]) > 0:
            s["volumeRatio"] = round(vols[-1] / statistics.mean(vols[-6:-1]), 2)
        # 籌碼集中度：三大法人買賣超佔成交量（與站內定義一致）
        if s.get("instNet") is not None and s.get("volume"):
            s["chipConcentration"] = round(s["instNet"] / s["volume"] * 100, 2)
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
    """把本次抓到的外資持股比／集保大戶比存成快照（以資料本身日期為準）。

    上市/上櫃公布日期可能不同，必須依個股實際日期分組存快照；
    舊版用迴圈最後一檔的日期當全市場快照日，會把另一市場的舊值
    寫進新日期快照、污染上月比較基準。"""
    foreign_by_date, holders_by_date = {}, {}
    for code, s in stocks.items():
        if s.get("foreignHoldingRatio") is not None:
            d = s.get("foreignHoldingDate") or data_date
            foreign_by_date.setdefault(d, {})[code] = s["foreignHoldingRatio"]
        if s.get("bigHolder400Ratio") is not None and s.get("holderDate"):
            holders_by_date.setdefault(s["holderDate"], {})[code] = [
                s["bigHolder400Ratio"], s.get("bigHolder1000Ratio"),
                s.get("smallHolder10Ratio"), s.get("shareholderCount")]
    for d, snap in foreign_by_date.items():
        if len(snap) >= SNAPSHOT_MIN_CODES:
            # 合併不覆蓋：單次抓取可能只有上市或上櫃，覆蓋會把另一半洗成空白
            _fd = history.get("foreign")
            if not isinstance(_fd, dict): _fd = history["foreign"] = {}
            _fs = _fd.get(d)
            if not isinstance(_fs, dict): _fs = _fd[d] = {}
            _fs.update(snap)
    for d, snap in holders_by_date.items():
        if len(snap) >= SNAPSHOT_MIN_CODES:
            _hd = history.get("holders")
            if not isinstance(_hd, dict): _hd = history["holders"] = {}
            _hs = _hd.get(d)
            if not isinstance(_hs, dict): _hs = _hd[d] = {}
            _hs.update(snap)
    prune_holdings_history(history)


def prune_holdings_history(history):
    """外資保留近75天每日＋近15個月每月一筆；集保保留近70期；董監保留近15個月。"""
    foreign = history.get("foreign") or {}
    dated = sorted((d for d in foreign if parse_iso_date(d)), reverse=True)
    if dated:
        cutoff = parse_iso_date(dated[0]) - timedelta(days=75)
        keep, seen_months = {}, set()
        for d in dated:
            if parse_iso_date(d) >= cutoff:
                keep[d] = foreign[d]
            elif d[:7] not in seen_months and len(seen_months) < 15:
                keep[d] = foreign[d]
            seen_months.add(d[:7])
        history["foreign"] = keep
    holders = history.get("holders") or {}
    hdated = sorted((d for d in holders if parse_iso_date(d)), reverse=True)
    history["holders"] = {d: holders[d] for d in hdated[:70]}
    directors = history.get("directors") or {}
    history["directors"] = {m: directors[m] for m in sorted(directors, reverse=True)[:15]}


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
        if not d or not isinstance(snap, dict):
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
    上櫃以櫃買 insti/qfii 指定日期回補，併入同一快照。
    """
    cur = parse_iso_date(data_date)
    if not cur:
        return
    prev_date, prev_snap = _prev_snapshot(history.get("foreign") or {}, data_date)
    if prev_date:
        # 已有快照但可能只有上市（舊版上櫃全缺）：補上櫃後才算齊
        if prev_snap and len(prev_snap) >= 1800:
            return
        try:
            _d, otc = fetch_tpex_qfii_history(parse_iso_date(prev_date))
            (prev_snap if isinstance(prev_snap, dict) else {}).update(otc)
            print(f"[ok] 外資持股比上月快照補上櫃（{prev_date}，共 {len(prev_snap)} 檔）")
        except Exception as e:
            print(f"[warn] 上櫃外資上月回補失敗：{e}", file=sys.stderr)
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
        try:
            _d, otc = fetch_tpex_qfii_history(target)
            snap.update(otc)
        except Exception:
            pass
        if len(snap) >= SNAPSHOT_MIN_CODES:
            history.setdefault("foreign", {})[snap_date] = snap
            prune_holdings_history(history)
            print(f"[ok] 外資持股比上月回補（{snap_date}，{len(snap)} 檔）")
            return
    print("[warn] 外資持股比上月回補未取得，上月比較將靠每日快照累積", file=sys.stderr)


def backfill_foreign_prev_week(history, data_date):
    """外資持股比上週回補（gl 每週統計）：快照缺約7天前那期時，
    以 MI_QFIIS 指定日期（上市）＋櫃買 insti/qfii（上櫃）回補，
    之後每日快照自然累積。已有全市場等級快照不抓。"""
    cur = parse_iso_date(data_date)
    if not cur:
        return
    foreign = history.setdefault("foreign", {})
    best = None
    for dstr, snap in foreign.items():
        d = parse_iso_date(dstr)
        if d and isinstance(snap, dict) and 4 <= (cur - d).days <= 14:
            score = abs((cur - d).days - 7)
            if best is None or score < best[0]:
                best = (score, dstr, snap)
    if best:
        if len(best[2]) >= 1800:
            return
        try:
            _d, otc = fetch_tpex_qfii_history(parse_iso_date(best[1]))
            best[2].update(otc)
            print(f"[ok] 外資持股比上週快照補上櫃（{best[1]}，共 {len(best[2])} 檔）")
        except Exception as e:
            print(f"[warn] 上櫃外資上週回補失敗：{e}", file=sys.stderr)
        return
    for back in (7, 8, 6, 9, 10, 5, 11, 12):
        target = cur - timedelta(days=back)
        url = ("https://www.twse.com.tw/rwd/zh/fund/MI_QFIIS"
               f"?date={target.strftime('%Y%m%d')}&selectType=ALLBUT0999&response=json")
        try:
            parsed = parse_qfiis(fetch_json(url))
        except Exception:
            continue
        snap = {code: ratio for code, (ratio, _d) in parsed.items()}
        snap_date = next((d for _r, d in parsed.values() if d), target.isoformat())
        if not (4 <= (cur - (parse_iso_date(snap_date) or cur)).days <= 14):
            continue
        try:
            _d, otc = fetch_tpex_qfii_history(target)
            snap.update(otc)
        except Exception:
            pass
        if len(snap) >= SNAPSHOT_MIN_CODES:
            foreign.setdefault(snap_date, {}).update(snap)
            prune_holdings_history(history)
            print(f"[ok] 外資持股比上週回補（{snap_date}，{len(snap)} 檔）")
            return
    print("[warn] 外資持股比上週回補未取得，週比較將靠每日快照累積", file=sys.stderr)


def backfill_foreign_prev_day(history, data_date):
    """外資持股比前一交易日回補（go 每日統計）：快照缺前一交易日
    （間隔1~7天全市場等級）時，以 MI_QFIIS＋櫃買指定日期往回找
    最近交易日回補；之後每日快照自然累積。"""
    cur = parse_iso_date(data_date)
    if not cur:
        return
    foreign = history.setdefault("foreign", {})
    cands = []
    for dstr, snap in foreign.items():
        d = parse_iso_date(dstr)
        if d and isinstance(snap, dict) and 1 <= (cur - d).days <= 7:
            cands.append((dstr, snap))
    if cands:
        dstr, snap = max(cands, key=lambda x: x[0])
        if len(snap) >= 1800:
            return
        try:
            _d, otc = fetch_tpex_qfii_history(parse_iso_date(dstr))
            snap.update(otc)
            print(f"[ok] 外資持股比前一交易日快照補上櫃（{dstr}，共 {len(snap)} 檔）")
        except Exception as e:
            print(f"[warn] 上櫃外資前一交易日回補失敗：{e}", file=sys.stderr)
        return
    for back in range(1, 8):
        target = cur - timedelta(days=back)
        url = ("https://www.twse.com.tw/rwd/zh/fund/MI_QFIIS"
               f"?date={target.strftime('%Y%m%d')}&selectType=ALLBUT0999&response=json")
        try:
            parsed = parse_qfiis(fetch_json(url))
        except Exception:
            continue
        snap = {code: ratio for code, (ratio, _d) in parsed.items()}
        snap_date = next((d for _r, d in parsed.values() if d), target.isoformat())
        sd = parse_iso_date(snap_date)
        if not sd or not (1 <= (cur - sd).days <= 7):
            continue
        try:
            _d, otc = fetch_tpex_qfii_history(target)
            snap.update(otc)
        except Exception:
            pass
        if len(snap) >= SNAPSHOT_MIN_CODES:
            foreign.setdefault(snap_date, {}).update(snap)
            prune_holdings_history(history)
            print(f"[ok] 外資持股比前一交易日回補（{snap_date}，{len(snap)} 檔）")
            return
    print("[warn] 外資持股比前一交易日回補未取得，日比較將靠每日快照累積", file=sys.stderr)


def backfill_foreign_weekly_series(history, data_date, cap=3):
    """外資每週序列回補（gl 近12週表）：往回 7/14/.../77 天各需一期
    快照，缺期以 MI_QFIIS＋櫃買指定日期回補，每輪最多 cap 期，
    幾輪後補齊、之後每日快照自然維持。已有期距3天內快照不抓。"""
    cur = parse_iso_date(data_date)
    if not cur:
        return
    foreign = history.setdefault("foreign", {})
    have = [parse_iso_date(d) for d in foreign if parse_iso_date(d)]
    done = 0
    for back in range(7, 78, 7):
        if done >= cap:
            break
        target = cur - timedelta(days=back)
        if any(abs((target - d).days) <= 3 for d in have):
            continue
        for delta in (0, 1, 2, 3):
            day = target - timedelta(days=delta)
            url = ("https://www.twse.com.tw/rwd/zh/fund/MI_QFIIS"
                   f"?date={day.strftime('%Y%m%d')}&selectType=ALLBUT0999&response=json")
            try:
                parsed = parse_qfiis(fetch_json(url))
            except Exception:
                continue
            snap = {c: r for c, (r, _d) in parsed.items()}
            snap_date = next((d for _r, d in parsed.values() if d), day.isoformat())
            if len(snap) < SNAPSHOT_MIN_CODES:
                continue
            try:
                _d, otc = fetch_tpex_qfii_history(day)
                snap.update(otc)
            except Exception:
                pass
            foreign.setdefault(snap_date, {}).update(snap)
            have.append(parse_iso_date(snap_date))
            done += 1
            print(f"[ok] 外資每週序列回補（{snap_date}，{len(snap)} 檔）")
            break
    if done:
        prune_holdings_history(history)


def _prev_snapshot_for_code(snapshots, current_date, code, target_days=30, min_gap=21, max_gap=45):
    """逐檔找含該股的上月快照（快照可能只有上市/上櫃一半，單一快照缺股不代表無資料）。"""
    cur = parse_iso_date(current_date)
    if not cur or not snapshots:
        return None, None
    best = None
    for dstr, snap in snapshots.items():
        d = parse_iso_date(dstr)
        if not d or not isinstance(snap, dict) or snap.get(code) is None:
            continue
        gap = (cur - d).days
        if min_gap <= gap <= max_gap:
            score = abs(gap - target_days)
            if best is None or score < best[0]:
                best = (score, dstr, snap)
    return (best[1], best[2]) if best else (None, None)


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
            prev_date, snap = _prev_snapshot_for_code(
                history.get("foreign") or {},
                s.get("foreignHoldingDate") or "", code)
            if snap and snap.get(code) is not None:
                s["foreignHoldingPrevRatio"] = snap[code]
                s["foreignHoldingPrevDate"] = prev_date
            if s.get("foreignHoldingPrevRatio") is not None:
                s["foreignHoldingChangePp"] = round(
                    s["foreignHoldingRatio"] - s["foreignHoldingPrevRatio"], 2)
            # 日增減（go）：前一交易日快照（間隔1~7天取最近一期，
            # 含週末/連假；超過7天不冒充昨日）
            d_date, d_snap = _prev_snapshot_for_code(
                history.get("foreign") or {},
                s.get("foreignHoldingDate") or "", code,
                target_days=1, min_gap=1, max_gap=7)
            # _prev_snapshot_for_code 取最接近 target，gap1~7 中若有
            # 週快照與昨日快照並存會選昨日；但若只有較舊期仍可能選到，
            # 故再確認沒有更近的含該股快照被漏掉（target=1 已保證最近優先）
            if d_snap and d_snap.get(code) is not None:
                s["foreignHoldingDayPrevRatio"] = d_snap[code]
                s["foreignHoldingDayPrevDate"] = d_date
                s["foreignHoldingDayChangePp"] = round(
                    s["foreignHoldingRatio"] - d_snap[code], 2)
            # 週增減（gl）：約7天前快照（間隔4~14天取最接近7天者）
            w_date, w_snap = _prev_snapshot_for_code(
                history.get("foreign") or {},
                s.get("foreignHoldingDate") or "", code,
                target_days=7, min_gap=4, max_gap=14)
            if w_snap and w_snap.get(code) is not None:
                s["foreignHoldingWeekPrevRatio"] = w_snap[code]
                s["foreignHoldingWeekPrevDate"] = w_date
                s["foreignHoldingWeekChangePp"] = round(
                    s["foreignHoldingRatio"] - w_snap[code], 2)
        if s.get("bigHolder400Ratio") is not None:
            prev_date, snap = _prev_snapshot_for_code(
                history.get("holders") or {}, s.get("holderDate") or "", code,
                target_days=28, min_gap=21, max_gap=42)
            _pv = snap.get(code) if snap else None
            if isinstance(_pv, (list, tuple)) and _pv and _pv[0] is not None:
                s["bigHolder400PrevRatio"] = _pv[0]
                if len(_pv) > 1 and _pv[1] is not None:
                    s["bigHolder1000PrevRatio"] = _pv[1]
                s["holderPrevDate"] = prev_date
            if s.get("bigHolder400PrevRatio") is not None:
                s["bigHolder400ChangePp"] = round(
                    s["bigHolder400Ratio"] - s["bigHolder400PrevRatio"], 2)
            if (s.get("bigHolder1000Ratio") is not None
                    and s.get("bigHolder1000PrevRatio") is not None):
                s["bigHolder1000ChangePp"] = round(
                    s["bigHolder1000Ratio"] - s["bigHolder1000PrevRatio"], 2)
            # 週增減：取上一期集保快照（間隔>=3天、最近一期）
            cur_d = parse_iso_date(s.get("holderDate") or "")
            if cur_d:
                cands = [(d, snap) for d, snap in (history.get("holders") or {}).items()
                         if isinstance(snap, dict) and isinstance(snap.get(code), (list, tuple)) and snap[code] and parse_iso_date(d) and 3 <= (cur_d - parse_iso_date(d)).days <= 21]
                if cands:
                    wd, wsnap = max(cands, key=lambda x: x[0])
                    w = wsnap.get(code) if isinstance(wsnap, dict) else None
                    if isinstance(w, (list, tuple)) and w:
                        s["holderWeekPrevDate"] = wd
                        if w[0] is not None:
                            s["bigHolder400WeekPrevRatio"] = w[0]
                            s["bigHolder400WeekChangePp"] = round(s["bigHolder400Ratio"] - w[0], 2)
                        if len(w) > 1 and w[1] is not None:
                            s["bigHolder1000WeekPrevRatio"] = w[1]
                            if s.get("bigHolder1000Ratio") is not None:
                                s["bigHolder1000WeekChangePp"] = round(s["bigHolder1000Ratio"] - w[1], 2)
                        if len(w) > 2 and w[2] is not None and s.get("smallHolder10Ratio") is not None:
                            s["smallHolder10WeekChangePp"] = round(s["smallHolder10Ratio"] - w[2], 2)
                        if len(w) > 3 and w[3] is not None and s.get("shareholderCount") is not None:
                            s["shareholderCountChange"] = s["shareholderCount"] - w[3]


# ---------------- 買賣家數差／分點主力（手動維護＋歷史累積） ----------------
# 欄位（定義同常見分點統計，如股票挖土機 2.0 的呈現方式；本站不爬付費產品）：
#   brokerBuySellDiff   買賣家數差（買進家數－賣出家數；負＝籌碼集中、正＝分散）
#   brokerMainNet       主力買賣超（分點買賣超前 15 名合計，張）
#   brokerConcentration 集中度% ＝ 主力買賣超 ÷ 成交量 × 100（腳本計算）
#   brokerDiff5d        近 5 日家數差合計（由 data/branch_history.json 累積計算）
#   brokerDate          資料日期；brokerSource 來源註記（手動維護時填）
#   sblNet              借券賣淨額（張）
# 無公開自動來源（見檔頭說明），數值由站長查證後填 data/fundamentals.json。

def apply_branch_fields(stocks, branch_history, data_date):
    """累積家數差歷史、計算集中度與近 5 日家數差。回傳覆蓋統計供 meta 標示。"""
    covered, latest_date = 0, None
    for code, s in stocks.items():
        if s.get("brokerBuySellDiff") is not None:
            covered += 1
            # 家數差日期與主力日期不同，歷史必須用家數差本身日期；
            # 舊版誤用主力日期（12/17）標記 12/16 家數差，先修復該筆。
            bdate = s.get("brokerDiffDate") or data_date
            if s.get("brokerDiffDate"):
                fixed = []
                for h in branch_history.get(code, []):
                    if (h.get("date") or "") > bdate and h.get("diff") == s["brokerBuySellDiff"]:
                        h = {"date": bdate, "diff": h["diff"]}
                    elif (h.get("date") or "") == (s.get("brokerDate") or "") > bdate:
                        continue  # 誤用主力日期寫入的家數差歷史，移除
                    if h not in fixed:
                        fixed.append(h)
                branch_history[code] = fixed
            if parse_iso_date(bdate):
                latest_date = max(latest_date or bdate, bdate)
                hist = [h for h in branch_history.get(code, [])
                        if h.get("date") != bdate]
                hist.append({"date": bdate, "diff": s["brokerBuySellDiff"]})
                hist.sort(key=lambda h: h["date"])
                branch_history[code] = hist[-10:]
        # 集中度分母必須是主力資料日當天成交量；主力日期落後時
        # 不得拿今日成交量去除昨日主力（7765 事故：12/17 主力÷12/18 量）。
        # fetch_broker_candidates 已用主力日歷史量計算，此處僅同日補算。
        if (s.get("brokerConcentration") is None
                and s.get("brokerMainNet") is not None and s.get("volume")
                and (s.get("brokerDate") or data_date) == data_date):
            s["brokerConcentration"] = round(
                s["brokerMainNet"] / s["volume"] * 100, 2)
        hist = branch_history.get(code) or []
        if s.get("brokerDiff5d") is None and hist:
            last5 = hist[-5:]
            s["brokerDiff5d"] = sum(h["diff"] for h in last5)
            s["brokerDiffDays"] = len(last5)
    main_covered = sum(1 for s in stocks.values()
                       if s.get("brokerMainNet") is not None)
    both = sum(1 for s in stocks.values()
               if s.get("brokerMainNet") is not None
               and s.get("brokerBuySellDiff") is not None)
    def _mode_date(key):
        from collections import Counter
        dates = [s.get(key) for s in stocks.values() if s.get(key)]
        return Counter(dates).most_common(1)[0][0] if dates else None
    main_date = _mode_date("brokerDate")
    # date/diffDate/mainDate 是眾數日期，不能拿來宣稱涵蓋檔數全是該日；
    # 另給當日檔數與落後檔數，顯示端以這組為準。
    diff_today = sum(1 for s in stocks.values()
                     if s.get("brokerBuySellDiff") is not None
                     and s.get("brokerDiffDate") == data_date)
    main_today = sum(1 for s in stocks.values()
                     if s.get("brokerMainNet") is not None
                     and s.get("brokerDate") == data_date)
    # 分點名稱榜（branchTopDate）覆蓋另計：2026-12-24 主力/家數差都
    # 進到當日，但分點榜全市場停在 12/23，舊 coverage 看不出來。
    branch_covered = sum(1 for s in stocks.values() if s.get("branchTopDate"))
    branch_today = sum(1 for s in stocks.values()
                       if s.get("branchTopDate") == data_date)
    return {"covered": covered, "diffCovered": covered,
            "mainCovered": main_covered, "bothCovered": both,
            "total": len(stocks), "date": data_date,
            "diffDate": _mode_date("brokerDiffDate") or latest_date,
            "mainDate": main_date,
            "diffToday": diff_today, "diffLagging": covered - diff_today,
            "mainToday": main_today, "mainLagging": main_covered - main_today,
            "branchCovered": branch_covered,
            "branchDate": _mode_date("branchTopDate"),
            "branchToday": branch_today,
            "branchLagging": branch_covered - branch_today,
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
    sblNet（借券賣）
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


# ---------------- 全自動欄位（基本面／歷史K／分點／借券） ----------------
import re
import time as _time

def _fetch_retry(url, timeout=30, tries=3, headers=None, encoding="utf-8-sig"):
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={**UA, **(headers or {})})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read().decode(encoding, "replace")
        except Exception as e:
            last = e
            _time.sleep(2 * (i + 1))
    try:
        import subprocess
        cmd = ["curl", "-s", "--http1.1", "--retry", "3", "--max-time", "120",
               "-A", UA["User-Agent"]]
        for k, v in (headers or {}).items():
            cmd += ["-H", f"{k}: {v}"]
        out = subprocess.run(cmd + [url], capture_output=True, timeout=180)
        if out.returncode == 0 and out.stdout:
            return out.stdout.decode(encoding, "replace")
    except Exception:
        pass
    raise last

def _html_rows(text):
    rows = []
    for r in re.findall(r"<tr[^>]*>(.*?)</tr>", text, re.S | re.I):
        cells = [re.sub(r"<[^>]+>", "", c).strip()
                 for c in re.findall(r"<t[dh][^>]*>(.*?)</t[dh]>", r, re.S | re.I)]
        if cells:
            rows.append(cells)
    return rows

# --- 季財報：MOPS 綜合損益表（累計數），快取 data/quarterly_history.json ---
def _mops_quarter(year_roc, season, typek):
    url = ("https://mopsov.twse.com.tw/mops/web/ajax_t163sb04"
           f"?encodeURIComponent=1&step=1&firstin=1&off=1&TYPEK={typek}"
           f"&year={year_roc}&season={season:02d}")
    text = _fetch_retry(url, timeout=40,
                        headers={"Referer": "https://mopsov.twse.com.tw/mops/web/t163sb04"})
    out = {}
    header = None
    for cells in _html_rows(text):
        cells = [c.replace(" ", "").replace("　", "") for c in cells]
        # 綜合損益彙總含多張產業別表（一般業/銀行/證券/保險/投控…），
        # 欄位不同，逐表重設 header；只認第一張會漏金融股 EPS/淨利。
        if cells and cells[0] == "公司代號" and any(
                "每股盈餘" in c for c in cells):
            header = {name: i for i, name in enumerate(cells)}
            continue
        if header and len(cells) > 2 and len(cells[0]) == 4 and cells[0].isdigit():
            def g(*names):
                for n in names:
                    if n in header and header[n] < len(cells):
                        return num(cells[header[n]])
                return None
            rev = g("營業收入", "淨收益", "收益", "收入")
            if rev is None:
                continue
            out[cells[0]] = {
                "rev": rev,
                "gross": g("營業毛利（毛損）淨額", "營業毛利（毛損）"),
                "op": g("營業利益（損失）", "營業利益"),
                "net": g("本期淨利（淨損）", "本期稅後淨利（淨損）"),
                "eps": g("基本每股盈餘（元）", "基本每股盈餘"),
            }
    if len(out) < 100:
        raise ValueError(f"MOPS 季報 {typek} {year_roc}Q{season} 僅 {len(out)} 檔")
    return out

def _mops_inventory_stock(code, year_ad, season):
    """逐檔財報資產負債表存貨（130X）；彙總表無存貨欄，故逐檔抓並快取。
    合併報表 REPORT_ID=C 優先，無資料改個體 A。回傳存貨（仟元）或 None。"""
    for report in ("C", "A"):
        url = ("https://mopsov.twse.com.tw/server-java/t164sb01"
               f"?step=1&CO_ID={code}&SYEAR={year_ad}&SSEASON={season}&REPORT_ID={report}")
        try:
            text = _fetch_retry(url, timeout=30)
        except Exception:
            continue
        for cells in _html_rows(text):
            if len(cells) >= 3 and cells[0].strip() == "130X":
                inv = num(cells[2])
                if inv is not None:
                    return inv
    return None

def _quarter_list(data_date, count=14):
    """依日期推估最新已公告季別，往回列 count 季 [(roc_year, season), ...] 新→舊。"""
    d = parse_iso_date(data_date) or datetime.now(TPE).date()
    # 公告期限：Q1 5/15、Q2 8/14、Q3 11/14、Q4(年報) 隔年3/31
    y, m = d.year, d.month
    if m >= 11:
        latest = (y, 3)
    elif m >= 8:
        latest = (y, 2)
    elif m >= 5:
        latest = (y, 1)
    else:
        latest = (y - 1, 3)
    out, (yy, ss) = [], latest
    for _ in range(count):
        out.append((yy - 1911, ss))
        ss -= 1
        if ss == 0:
            yy, ss = yy - 1, 4
    return out

def fetch_quarterly(stocks, data_date):
    """季財報自動抓取＋快取，算單季 EPS YoY、三率三升、毛利 YoY/QoQ、
    毛利率、毛利率連兩季升、近三季營收。累計數相減得單季（Q1 即累計）。"""
    cache = load_json("quarterly_history.json", {})
    quarters = _quarter_list(data_date, count=26)  # 近6年年顯示需24季+差分
    for (ry, ss) in quarters:
        key = f"{ry + 1911}Q{ss}"
        cached_q = cache.get(key) or {}
        eps_missing = sum(1 for v in cached_q.values() if v.get("eps") is None)
        if len(cached_q) >= 500 and eps_missing <= 15:
            continue
        merged = {c: dict(v) for c, v in cached_q.items()}
        for typek in ("sii", "otc"):
            try:
                for c, v in _mops_quarter(ry, ss, typek).items():
                    merged.setdefault(c, {}).update(v)
                print(f"[ok] 季報 {key} {typek}")
            except Exception as e:
                print(f"[warn] 季報 {key} {typek} 失敗：{e}", file=sys.stderr)
            _time.sleep(1)
        if merged:
            cache[key] = merged
    # 存貨：最新季與前一季逐檔補抓（每輪上限 1600 檔季，靠快取累積全市場；
    # 依成交值優先，讓熱門/自選常見股先有資料）
    from concurrent.futures import ThreadPoolExecutor as _TPE2
    todo = []
    for (ry, ss) in quarters[:2]:
        key = f"{ry + 1911}Q{ss}"
        entries = cache.setdefault(key, {})
        for code in stocks:
            if "inv" not in (entries.get(code) or {}):
                todo.append((key, code, ry + 1911, ss))
    todo.sort(key=lambda t: -(stocks[t[1]].get("turnoverValue") or 0))
    todo = todo[:_cap("INVENTORY_CAP", 200, 1600)]
    if todo:
        def _inv_job(t):
            key, code, yy, ss = t
            return key, code, _mops_inventory_stock(code, yy, ss)
        got = 0
        import time as _t2
        _inv_deadline = _t2.time() + _cap("INVENTORY_SECONDS", 120, 900)
        from concurrent.futures import as_completed as _ac2
        with _TPE2(max_workers=12) as ex:
            for fut in _ac2([ex.submit(_inv_job, t) for t in todo]):
                if _t2.time() > _inv_deadline:
                    print("[warn] 存貨逐檔補抓達本輪時間上限，其餘下輪續補", file=sys.stderr)
                    ex.shutdown(wait=False, cancel_futures=True)
                    break
                try:
                    key, code, inv = fut.result()
                except Exception:
                    continue
                # 查過無存貨科目（金融業等）也標記，避免每輪重抓；
                # 新一季會重新查，誠實留空不編造。
                cache[key].setdefault(code, {})["inv"] = inv
                if inv is not None:
                    got += 1
        print(f"[ok] 存貨逐檔補抓 {got}/{len(todo)}")
    # 只留最近 26 季（財報年顯示近6年需24季）
    cache = {k: cache[k] for k in sorted(cache)[-26:]}
    save_json_compact("quarterly_history.json", cache)

    def single(code, idx):
        """quarters[idx] 的單季數值（累計差分）。"""
        ry, ss = quarters[idx]
        cur = (cache.get(f"{ry + 1911}Q{ss}") or {}).get(code)
        if not cur:
            return None
        if ss == 1:
            return cur
        prev_key = f"{ry + 1911}Q{ss - 1}"
        prev = (cache.get(prev_key) or {}).get(code)
        if not prev:
            return None
        return {k: (cur[k] - prev[k] if None not in (cur.get(k), prev.get(k)) else None)
                for k in ("rev", "gross", "op", "net", "eps", "ocf", "icf", "fcf")}

    applied = 0
    for code, s in stocks.items():
        q0, q1 = single(code, 0), single(code, 1)
        q_yoy = single(code, 4) if len(quarters) > 4 else None
        if not q0 or not q0.get("rev"):
            continue
        applied += 1
        revs = []
        for i in (2, 1, 0):
            qi = single(code, i)
            revs.append(round(qi["rev"] / 1000, 1) if qi and qi.get("rev") else None)
        if all(v is not None for v in revs):
            s["revenueQuarters"] = revs  # 百萬元，舊→新
        def margin(q, k):
            return q[k] / q["rev"] * 100 if q and q.get(k) is not None and q.get("rev") else None
        gm0, gm1 = margin(q0, "gross"), margin(q1, "gross")
        gm2 = margin(single(code, 2), "gross")
        if gm0 is not None:
            s["grossMargin"] = round(gm0, 2)
        if None not in (gm0, gm1, gm2):
            s["grossMarginUp2Q"] = gm2 < gm1 < gm0
            s["grossMargins"] = [round(gm2, 2), round(gm1, 2), round(gm0, 2)]
        om0, om1 = margin(q0, "op"), margin(q1, "op")
        nm0, nm1 = margin(q0, "net"), margin(q1, "net")
        if None not in (gm0, gm1, om0, om1, nm0, nm1):
            s["threeRatesUp"] = gm0 > gm1 and om0 > om1 and nm0 > nm1
        if q0.get("eps") is not None:
            s["epsQuarter"] = round(q0["eps"], 2)
            if q_yoy and q_yoy.get("eps"):
                s["epsYoY"] = round((q0["eps"] - q_yoy["eps"]) / q_yoy["eps"] * 100, 1)  # 分母不取絕對值：去年虧損轉盈年增為負，不入選 EPS YoY>100（同挖土機口徑）
        if q0.get("gross") is not None:
            if q_yoy and q_yoy.get("gross"):
                s["grossProfitYoY"] = round((q0["gross"] - q_yoy["gross"]) / q_yoy["gross"] * 100, 1)
            if q1 and q1.get("gross"):
                s["grossProfitQoQ"] = round((q0["gross"] - q1["gross"]) / q1["gross"] * 100, 1)
        # 自選股基本面欄位（截圖格式）
        if om0 is not None:
            s["operatingMargin"] = round(om0, 2)
        if nm0 is not None:
            s["netMargin"] = round(nm0, 2)
        # 毛利率連續增減季數：最新方向連續幾季（增為正、減為負）
        margins = []
        for i in range(len(quarters)):
            margins.append(margin(single(code, i), "gross"))
        if len(margins) >= 2 and None not in margins[:2] and margins[0] != margins[1]:
            up = margins[0] > margins[1]
            streak = 0
            for i in range(len(margins) - 1):
                if None in (margins[i], margins[i + 1]):
                    break
                if (margins[i] > margins[i + 1]) == up and margins[i] != margins[i + 1]:
                    streak += 1
                else:
                    break
            s["grossMarginStreak"] = streak if up else -streak
        elif len(margins) >= 2 and None not in margins[:2]:
            s["grossMarginStreak"] = 0
        # 累季 EPS 與達去年全年 %
        cur_cum = (cache.get(f"{quarters[0][0] + 1911}Q{quarters[0][1]}") or {}).get(code) or {}
        if cur_cum.get("eps") is not None:
            s["epsCumulative"] = round(cur_cum["eps"], 2)
            # 去年全年 = 去年 Q4 累計 EPS
            ly = (cache.get(f"{quarters[0][0] + 1911 - 1}Q4") or {}).get(code) or {}
            if ly.get("eps") and ly["eps"] > 0:
                s["epsCumVsLastYearPct"] = round(cur_cum["eps"] / ly["eps"] * 100, 1)
        # 最新季度存貨季增 %
        prev_cum = (cache.get(f"{quarters[1][0] + 1911}Q{quarters[1][1]}") or {}).get(code) or {}
        if cur_cum.get("inv") is not None and prev_cum.get("inv"):
            s["inventoryQoQ"] = round(
                (cur_cum["inv"] - prev_cum["inv"]) / abs(prev_cum["inv"]) * 100, 2)
        s["quarterLabel"] = f"{quarters[0][0] + 1911}Q{quarters[0][1]}"
    print(f"[ok] 季財報套用 {applied} 檔（{quarters[0][0] + 1911}Q{quarters[0][1]}）")
    return applied

# --- 月營收歷史：MOPS 營收彙總表快取 data/revenue_history.json ---
def _mops_revenue_month(year_roc, month, typek, suffix=0):
    # suffix=0 本國公司、suffix=1 外國公司（KY，如聯德控股-KY 4912 在 sii_1）；
    # 只抓 _0 會漏掉全部 KY 月營收，營收策略因此少選 KY 股。
    url = (f"https://mopsov.twse.com.tw/nas/t21/{typek}/"
           f"t21sc03_{year_roc}_{month}_{suffix}.html")
    text = _fetch_retry(url, timeout=40)
    out = {}
    for cells in _html_rows(text):
        # 列格式：公司代號,公司名稱,當月營收,上月營收,去年當月營收,上月比較%,去年同月%,累計...
        if len(cells) >= 7 and len(cells[0]) == 4 and cells[0].isdigit():
            rev, yoy = num(cells[2]), num(cells[6])
            if rev is not None:
                entry = {"rev": rev, "yoy": yoy, "mom": num(cells[5])}
                if len(cells) >= 10:  # 累計營收去年同期增減%
                    entry["cumYoy"] = num(cells[9])
                out[cells[0]] = entry
    if len(out) < (20 if suffix else 100):
        raise ValueError(f"MOPS 月營收 {typek}_{suffix} {year_roc}/{month} 僅 {len(out)} 檔")
    return out

def fetch_revenue_history(stocks, data_date):
    """月營收 12 個月歷史（快取，缺的月份才抓），算 3 月/12 月平均與近月年增。"""
    cache = load_json("revenue_history.json", {})
    d = parse_iso_date(data_date) or datetime.now(TPE).date()
    # 最新營收月份候選＝上月：公司每月 10 日前陸續公布，1~9 日已公布者
    # 就要用（舊版等到 10 日才整批換月，營收動能慢一週）。取 13 個月，
    # 逐檔以其最新已公布月為準算平均，未公布者自動用前一月窗口。
    y, m = d.year, d.month - 1
    if m <= 0:
        y, m = y - 1, m + 12
    months = []
    yy, mm = y, m
    for _ in range(13):
        months.append((yy, mm))
        mm -= 1
        if mm == 0:
            yy, mm = yy - 1, 12
    for (yy, mm) in months:
        key = f"{yy}-{mm:02d}"
        cached = cache.get(key) or {}
        # 舊快取缺 KY（外國公司 _1 檔）時強制重抓補齊
        ky_codes = [c for c, s in stocks.items() if "-KY" in (s.get("name") or "")]
        ky_missing = bool(ky_codes) and not any(c in cached for c in ky_codes)
        # 最新月若舊快取缺累月年增/月增率，強制重抓補齊
        if len(cached) >= 500 and not ky_missing and not (
                (yy, mm) == months[0]
                and (sum(1 for v in cached.values() if v.get("cumYoy") is not None) < 500
                     or sum(1 for v in cached.values() if v.get("mom") is not None) < 500)):
            continue
        merged = dict(cache.get(key) or {})
        for typek in ("sii", "otc"):
            for suffix in (0, 1):
                try:
                    merged.update(_mops_revenue_month(yy - 1911, mm, typek, suffix))
                    print(f"[ok] 月營收 {key} {typek}_{suffix}")
                except Exception as e:
                    print(f"[warn] 月營收 {key} {typek}_{suffix} 失敗：{e}", file=sys.stderr)
                _time.sleep(1)
        if merged:
            cache[key] = merged
    cache = {k: cache[k] for k in sorted(cache)[-62:]}
    save_json_compact("revenue_history.json", cache)
    applied = 0
    for code, s in stocks.items():
        entries = []
        for (yy, mm) in reversed(months):  # 舊→新
            entries.append(((yy, mm),
                            (cache.get(f"{yy}-{mm:02d}") or {}).get(code)))
        # 逐檔最新已公布月（上月未公布者退前一月，標籤照實寫該月）
        latest_idx = next((i for i in range(len(entries) - 1, -1, -1)
                           if entries[i][1] and entries[i][1].get("rev") is not None),
                          None)
        if latest_idx is None:
            continue
        window = entries[max(0, latest_idx - 11):latest_idx + 1]
        series = [e["rev"] if e else None for _ym, e in window]
        (ly, lm), latest = entries[latest_idx]
        if latest.get("yoy") is not None:
            s["revenueMonthYoY"] = round(latest["yoy"], 2)
        if latest.get("cumYoy") is not None:
            s["revenueCumYoY"] = round(latest["cumYoy"], 2)
        if latest.get("mom") is not None:
            s["revenueMonthMoM"] = round(latest["mom"], 2)
        elif len(series) >= 2 and series[-2]:
            s["revenueMonthMoM"] = round((series[-1] / series[-2] - 1) * 100, 2)
        s["revenueMonthLabel"] = f"{ly}/{lm:02d}"
        last3 = [v for v in series[-3:] if v is not None]
        last12 = [v for v in series if v is not None]
        if len(last3) == 3 and len(last12) >= 10:
            s["rev3mAvg"] = round(statistics.mean(last3), 1)
            s["rev12mAvg"] = round(statistics.mean(last12), 1)
            applied += 1
    print(f"[ok] 月營收平均套用 {applied} 檔")
    return applied

# --- 發行股數：集保庫存總股數（TDCC 分散表加總）→ 周轉率 ---
def fetch_shares_tdcc(stocks):
    text = _tdcc_text()
    totals = {}
    for r in csv.reader(io.StringIO(text)):
        # 分級17=合計；1~15加總會與17重複計算（舊版股數因此變2倍）
        if len(r) >= 6 and is_stock_or_etf(str(r[1]).strip()) and num(r[2]) == 17:
            shares = num(r[4])
            if shares:
                totals[str(r[1]).strip()] = shares
    applied = 0
    for code, total in totals.items():
        if code in stocks and total > 0:
            stocks[code]["sharesOutstanding"] = int(total // 1000)  # 張
            applied += 1
    print(f"[ok] 發行股數（集保庫存）{applied} 檔")
    return applied

# --- 借券賣：證交所 TWT93U＋櫃買 margin/sbl（當日賣出－還券，張） ---
def fetch_sbl(stocks, data_date):
    """借券賣（上市 TWT93U＋上櫃 margin/sbl）：當日未發布往前找最近交易日，
    回應日期不符不收，避免把前一日借券標成 data_date。"""
    applied = 0
    for market in ("上市", "上櫃"):
        eligible = sum(1 for s in stocks.values() if s.get("market") == market)
        for day in trading_day_candidates(data_date):
            batch = {}
            try:
                if market == "上市":
                    data = json.loads(_fetch_retry(
                        "https://www.twse.com.tw/rwd/zh/marginTrading/TWT93U"
                        f"?date={day:%Y%m%d}&response=json"))
                    if not _resp_date_ok(data, day):
                        continue
                    fields = data.get("fields") or []
                    sell_idx = max(i for i, f in enumerate(fields) if f == "當日賣出")
                    ret_idx = max(i for i, f in enumerate(fields) if f == "當日還券")
                    rows = data.get("data") or []
                    for row in rows:
                        code = str(row[0]).strip()
                        if code in stocks:
                            sell, ret = num(row[sell_idx]) or 0, num(row[ret_idx]) or 0
                            batch[code] = {"sblNet": int(round((sell - ret) / 1000)),
                                           "sblDate": day.isoformat()}
                else:
                    data = json.loads(_fetch_retry(
                        "https://www.tpex.org.tw/www/zh-tw/margin/sbl"
                        f"?date={day.year}/{day.month:02d}/{day.day:02d}&response=json"))
                    if not _resp_date_ok(data, day):
                        continue
                    for table in data.get("tables", []):
                        fields = table.get("fields") or []
                        if "當日賣出" not in fields:
                            continue
                        sell_idx = max(i for i, f in enumerate(fields) if f == "當日賣出")
                        ret_idx = max(i for i, f in enumerate(fields) if f == "當日還券")
                        for row in table.get("data") or []:
                            code = str(row[0]).strip()
                            if code in stocks:
                                sell, ret = num(row[sell_idx]) or 0, num(row[ret_idx]) or 0
                                batch[code] = {"sblNet": int(round((sell - ret) / 1000)),
                                               "sblDate": day.isoformat()}
            except Exception as e:
                print(f"[warn] 借券賣（{market} {day}）失敗：{e}", file=sys.stderr)
                continue
            if batch and (eligible <= 200 or len(batch) >= eligible * 0.5):
                for code, entry in batch.items():
                    stocks[code].update(entry)
                applied += len(batch)
                print(f"[ok] 借券賣（{market}）資料日期 {day}，{len(batch)} 檔")
                if data_date and day.isoformat() < data_date:
                    print(f"[warn] 借券賣（{market}）退用 {day}（資料日 {data_date} "
                          "尚未公布），fallback 留紀錄、尾段重抓", file=sys.stderr)
                break
            if batch:
                print(f"[warn] 借券賣（{market}）{day} 覆蓋僅 {len(batch)}/{eligible}，往前找",
                      file=sys.stderr)
    # 手動補借券（manual_override）：官方日期落後時用補值，官方追上自動覆蓋
    _ov_applied = 0
    for _code, _ov in load_json("manual_override.json", {}).items():
        _st = stocks.get(_code)
        if _st and _ov.get("sblNet") is not None and \
                (_st.get("sblDate") or "") < (_ov.get("sblDate") or ""):
            _st["sblNet"] = _ov["sblNet"]
            _st["sblDate"] = _ov["sblDate"]
            _ov_applied += 1
    if _ov_applied:
        print(f"[ok] 借券賣 manual_override 補值套用 {_ov_applied} 檔")
    print(f"[ok] 借券賣 {applied} 檔")
    return applied

# --- 上櫃融資融券（櫃買 margin/balance） ---
def fetch_tpex_margin(stocks, data_date):
    """上櫃融資融券：當日未發布往前找最近交易日（同上市口徑），
    回應日期不符/覆蓋殘缺不收，marginDate 標實際日期。"""
    eligible = sum(1 for s in stocks.values() if s.get("market") == "上櫃")
    for day in trading_day_candidates(data_date):
        try:
            data = json.loads(_fetch_retry(
                "https://www.tpex.org.tw/www/zh-tw/margin/balance"
                f"?date={day.year}/{day.month:02d}/{day.day:02d}&response=json"))
        except Exception as e:
            print(f"[warn] 融資融券（上櫃 {day}）失敗：{e}", file=sys.stderr)
            continue
        if not _resp_date_ok(data, day):
            continue
        batch = {}
        for table in data.get("tables", []):
            fields = table.get("fields") or []
            idx = {f: i for i, f in enumerate(fields)}
            if "資餘額" not in idx:
                continue
            for row in table.get("data") or []:
                code = str(row[0]).strip()
                if code not in stocks:
                    continue
                def g(name, row=row, idx=idx):
                    return num(row[idx[name]]) if name in idx and idx[name] < len(row) else None
                m_prev, m_now = g("前資餘額(張)"), g("資餘額")
                s_prev, s_now = g("前券餘額(張)"), g("券餘額")
                batch[code] = {
                    "marginChange": int(m_now - m_prev) if None not in (m_now, m_prev) else None,
                    "shortChange": int(s_now - s_prev) if None not in (s_now, s_prev) else None,
                    "marginBalance": int(m_now) if m_now is not None else None,
                    "shortBalance": int(s_now) if s_now is not None else None,
                    "shortMarginRatio": round(s_now / m_now * 100, 1) if m_now else None,
                    "marginDate": day.isoformat(),
                }
        if batch and (eligible <= 200 or len(batch) >= eligible * 0.5):
            for code, entry in batch.items():
                stocks[code].update(entry)
            # 手動補融資同上市：官方落後時用補值（只補融資增減，舊融券欄清掉）
            for _code, _ov in load_json("manual_override.json", {}).items():
                _st = stocks.get(_code)
                if _st and _st.get("market") == "上櫃" and \
                        _ov.get("marginChange") is not None and \
                        (_st.get("marginDate") or "") < (_ov.get("marginDate") or ""):
                    _st["marginChange"] = _ov["marginChange"]
                    _st["marginDate"] = _ov["marginDate"]
                    for _k in ("shortChange", "marginBalance", "shortBalance",
                               "shortMarginRatio"):
                        _st[_k] = _ov.get(_k)
            print(f"[ok] 融資融券（上櫃）資料日期 {day}，{len(batch)} 檔")
            if data_date and day.isoformat() < data_date:
                print(f"[warn] 融資融券（上櫃）退用 {day}（資料日 {data_date} "
                      "尚未公布），fallback 留紀錄", file=sys.stderr)
            return len(batch)
        if batch:
            print(f"[warn] 融資融券（上櫃）{day} 覆蓋僅 {len(batch)}/{eligible}，往前找",
                  file=sys.stderr)
    raise ValueError("上櫃融資融券近10日皆無完整資料")

# --- 歷史日K回補（證交所 MI_INDEX＋櫃買 dailyQuotes，全市場逐日） ---
def backfill_price_history(stocks, history, data_date, target_days=500, max_fetch=90):
    """全市場逐日回補歷史K（上市+上櫃各一請求/日），4 路平行抓取。

    優先補「完全缺的日期」由新到舊，讓最近連續區段往前延伸
    （期間切換 66/132/260 根才看得出差別、長均線才接得起來）；
    開盤價缺漏的既有日期排在缺日之後補。
    """
    have_dates = {h.get("date") for hist in history.values() for h in hist}
    d = parse_iso_date(data_date)
    if not d:
        return 0
    recent, cur = [], d
    while len(recent) < target_days and (d - cur).days < 800:
        if cur.weekday() < 5:
            recent.append(cur)
        cur -= timedelta(days=1)
    from collections import Counter as _Counter
    _tot, _miss = _Counter(), _Counter()
    for hist in history.values():
        for h in hist:
            _tot[h.get("date")] += 1
            if h.get("open") is None:
                _miss[h.get("date")] += 1
    open_missing = {dte for dte, tot in _tot.items() if tot and _miss[dte] / tot > 0.5}
    missing = [day for day in recent if day.isoformat() not in have_dates]
    reopen = [day for day in recent if day.isoformat() in open_missing]
    # 停牌後恢復交易/減資新股（如競國 6108 12/18 掛牌）歷史只有 1 筆：
    # 補抓近 35 個平日，只併入短歷史個股，讓 RSI/MA20 可計算。
    short_codes = {c for c in stocks if len(history.get(c) or []) < 25}
    short_days = recent[:25] if short_codes else []
    want = list(dict.fromkeys(missing + reopen + short_days))[:max_fetch + 25]
    if not want:
        return 0
    def fetch_one(day):
        iso, ymd = day.isoformat(), day.strftime("%Y%m%d")
        entries = {}
        try:
            data = json.loads(_fetch_retry(
                "https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX"
                f"?date={ymd}&type=ALLBUT0999&response=json", timeout=40))
            if str(data.get("date") or "") not in ("", ymd):
                raise RuntimeError(f"MI_INDEX 日期不符 {data.get('date')} != {ymd}")
            for table in data.get("tables", []):
                fields = table.get("fields") or []
                if "證券代號" not in fields or "收盤價" not in fields:
                    continue
                idx = {f: i for i, f in enumerate(fields)}
                for row in table.get("data") or []:
                    code = str(row[idx["證券代號"]]).strip()
                    close = num(row[idx["收盤價"]])
                    if code in stocks and close:
                        entries[code] = {"date": iso, "close": close,
                            "open": num(row[idx["開盤價"]]) if "開盤價" in idx else None,
                            "high": num(row[idx["最高價"]]),
                            "low": num(row[idx["最低價"]]),
                            "volume": int(round((num(row[idx["成交股數"]]) or 0) / 1000))}
        except Exception as e:
            print(f"[warn] 歷史K {iso} 上市失敗：{e}", file=sys.stderr)
        try:
            data = json.loads(_fetch_retry(
                "https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes"
                f"?date={day.year}/{day.month:02d}/{day.day:02d}&id=&response=json", timeout=40))
            if str(data.get("date") or "") not in ("", ymd):
                raise RuntimeError(f"dailyQuotes 日期不符 {data.get('date')} != {ymd}")
            for table in data.get("tables", []):
                fields = table.get("fields") or []
                if "代號" not in fields or "收盤" not in fields:
                    continue
                idx = {f: i for i, f in enumerate(fields)}
                for row in table.get("data") or []:
                    code = str(row[idx["代號"]]).strip()
                    close = num(row[idx["收盤"]])
                    if code in stocks and close:
                        entries[code] = {"date": iso, "close": close,
                            "open": num(row[idx["開盤"]]) if "開盤" in idx else None,
                            "high": num(row[idx["高"]]) if "高" in idx else
                                    num(row[idx["最高"]]) if "最高" in idx else None,
                            "low": num(row[idx["低"]]) if "低" in idx else
                                   num(row[idx["最低"]]) if "最低" in idx else None,
                            "volume": int(round((num(row[idx["成交股數"]]) or 0) / 1000))
                                      if "成交股數" in idx else None}
        except Exception as e:
            print(f"[warn] 歷史K {iso} 上櫃失敗：{e}", file=sys.stderr)
        return iso, entries
    from concurrent.futures import ThreadPoolExecutor as _TPE
    fetched = 0
    with _TPE(max_workers=2) as ex:
        for iso, entries in ex.map(fetch_one, sorted(want)):
            if not entries:
                continue
            for code, entry in entries.items():
                if code in short_codes or iso not in have_dates or iso in open_missing:
                    pass
                else:
                    continue
                hist = [h for h in history.get(code, []) if h.get("date") != iso]
                hist.append(entry)
                hist.sort(key=lambda h: h["date"])
                history[code] = hist[-500:]
            fetched += 1
            print(f"[ok] 歷史K回補 {iso}（{len(entries)} 檔）")
    return fetched

# --- 分點主力（CMoney 主力淨額＋MoneyDJ 分點榜，同日晚間）＋家數差（CMoney） ---
# 市場慣稱的隔日沖活躍分點（無官方名單，僅供風險提示、非認定）：
# 凱基台北/松山、富邦建國、元大土城永寧、國票敦北法人、統一士林、
# 群益金鼎大安、中國信託忠孝，及嘉義幫/虎尾幫地緣分點（嘉義/虎尾結尾）。
OVERNIGHT_BRANCHES = {"凱基台北", "凱基松山", "富邦建國", "元大土城永寧",
                      "元大土城永", "國票敦北法人", "統一士林",
                      "群益金鼎大安", "中國信託忠孝", "永豐金匯立"}
def _is_overnight_branch(name):
    return name in OVERNIGHT_BRANCHES or name.endswith(("嘉義", "虎尾"))


def _branch_buy_history(entry):
    """分點買超榜歷史（近7個揭露日）：由已存歷史＋前一日榜＋當日榜組裝。
    格式 [[日期, [[分點, 買超張數], ...]], ...]，只進不退、去重。"""
    hist = {}
    for item in entry.get("branchBuyHistory") or []:
        if isinstance(item, (list, tuple)) and len(item) == 2 and item[0]:
            hist[item[0]] = item[1] or []
    if entry.get("prevBranchTopDate") and entry.get("prevBranchBuyTop"):
        hist[entry["prevBranchTopDate"]] = entry["prevBranchBuyTop"]
    if entry.get("branchTopDate") and entry.get("branchBuyTop"):
        hist[entry["branchTopDate"]] = entry["branchBuyTop"]
    return [[d, hist[d]] for d in sorted(hist)[-7:]]

def _accumulation(entry, shares_outstanding, krows, volume=None):
    """主力囤貨分點偵測（Chia 2026-12-22：幾天算囤貨每家不同、由系統
    判斷）：非隔日沖分點連續交易日進買超榜（前15名）。自適應門檻：
    所需累計張數依股本（0.1%）與當日成交量（5%）取較小者、夾在
    30~300張——小股本/低量門檻低、大股本/高量門檻高；累計達門檻
    連續2日初步跡象、3日以上主力囤貨（strong）；未達門檻但連續
    3日以上列初步觀察（慢速囤貨）。連續以實際交易日曆核對，缺榜日
    即中斷、不推估榜外買賣。估計均價以各日收盤價按張數加權，非實際
    成交均價；缺收盤價就不給均價。回傳前3名。"""
    hist = _branch_buy_history(entry)
    if len(hist) < 2 or hist[-1][0] != entry.get("branchTopDate"):
        return []
    closes = {h.get("date"): h.get("close") for h in (krows or [])}
    trading = sorted({d for d in closes if d and d <= hist[-1][0]}
                     | {d for d, _ in hist})
    # 只保留到當日為止的交易日序列，連續日必須相鄰
    pos = {d: i for i, d in enumerate(trading)}
    by_date = {d: {n: net for n, net in rows if net and net > 0}
               for d, rows in hist}
    out = []
    for name, today_net in by_date[hist[-1][0]].items():
        if _is_overnight_branch(name):
            continue
        days, cum, weighted, priced = 0, 0, 0.0, 0
        i = pos[hist[-1][0]]
        while i >= 0:
            d = trading[i]
            net = (by_date.get(d) or {}).get(name)
            if not net:
                break
            days += 1; cum += net
            if isinstance(closes.get(d), (int, float)):
                weighted += closes[d] * net; priced += net
            i -= 1
        if days < 2:
            continue
        share_pct = (cum / shares_outstanding * 100
                     if shares_outstanding else None)
        cap_t = shares_outstanding * 0.001 if shares_outstanding else 200
        vol_t = volume * 0.05 if volume else 200
        thresh = max(30, min(300, cap_t, vol_t))
        # 前3名都顯示；自適應門檻決定 strong 標示
        item = {"n": name, "days": days, "net": cum,
                "todayNet": today_net, "strong": days >= 3 and cum >= thresh,
                "from": trading[pos[hist[-1][0]] - days + 1],
                "to": hist[-1][0]}
        if share_pct is not None:
            item["sharePct"] = round(share_pct, 2)
        if priced == cum and cum:
            item["avgPrice"] = round(weighted / cum, 2)
        out.append(item)
    out.sort(key=lambda x: (-x["net"], -x["days"]))
    return out[:3]

def _moneydj_main(code, market=None):
    """主力分點榜（MoneyDJ 主力進出公開頁，買/賣超各前15名）。
    2026-12-24 實測台積電 12/23：買超合計 6,827、賣超合計 8,678，
    主力 -1,851，與 CMoney mainforceoverbuy -1,855 差 4 張（合計
    截斷誤差），定義一致（前15名買超－前15名賣超）。主力淨額以
    CMoney 同日值優先，本頁提供分點名稱榜與主力備援。
    2026-12-25 實測：moneydj.com 主站查 2~3 檔即跳登入牆（Actions
    資料中心 IP 更是整批被擋，12/24 分點榜全市場 0 檔更新、停在
    12/23）；同一套 MoneyDJ 系統的富邦 ebrokerdj 公開頁節流 0.35 秒
    連抓 30 檔全成功、日期 12/24，台積電主力 2,818 與主站一致。
    改以富邦主機為主、moneydj.com 備援，任一主機跳牆就換下一個。"""
    # 全域節流 0.4 秒/檔（實測 0.35 秒連抓 30 檔無牆，留一點餘裕）
    import threading as _th
    global _MONEYDJ_LOCK, _MONEYDJ_LAST
    try:
        lock = _MONEYDJ_LOCK
    except NameError:
        lock = _MONEYDJ_LOCK = _th.Lock()
        _MONEYDJ_LAST = 0.0
    text = None
    for host in ("fubon-ebrokerdj.fbs.com.tw", "www.moneydj.com"):
        with lock:
            wait = 0.4 - (_time.time() - _MONEYDJ_LAST)
            if wait > 0:
                _time.sleep(wait)
            _MONEYDJ_LAST = _time.time()
        try:
            t = _fetch_retry(
                f"https://{host}/z/zc/zco/zco_{code}.djhtm",
                timeout=25, tries=1, encoding="big5")
        except Exception:
            continue
        if "sso/signin" not in t and "最後更新日" in t:
            text = t
            break
    if text is None:
        raise ValueError("分點榜未取得（兩主機皆限流/登入牆）")
    m = re.search(r"最後更新日：(\d{4}/\d{2}/\d{2})", text)
    plain = re.sub(r"<script.*?</script>", "", text, flags=re.S)
    plain = re.sub(r"<[^>]+>", "|", plain)
    plain = re.sub(r"\s+", "", plain)
    plain = re.sub(r"\|+", "|", plain)
    i = plain.find("買超券商|買進|賣出|買超|佔成交比重")
    if i < 0:
        raise ValueError("MoneyDJ 分點榜找不到")
    seg = plain[i:i + 4000]
    rows = re.findall(
        r"\|([^|]+)\|([\d,]+)\|([\d,]+)\|([\d,]+)\|[\d.]+%"
        r"\|([^|]+)\|([\d,]+)\|([\d,]+)\|([\d,]+)\|[\d.]+%", seg)
    if not rows:
        raise ValueError("MoneyDJ 分點榜解析失敗")
    def _name(n):
        return n.replace("-", "").strip()
    buy = [[_name(r[0]), int(r[3].replace(",", ""))] for r in rows[:15]]
    sell = [[_name(r[4]), -int(r[7].replace(",", ""))] for r in rows[:15]]
    main_net = sum(x[1] for x in buy) + sum(x[1] for x in sell)
    return {"brokerMainNet": main_net,
            "brokerDate": m.group(1).replace("/", "-") if m else None,
            "brokerSource": "MoneyDJ主力進出",
            "_branchBuy": buy, "_branchSell": sell}


_CMONEY_KEY = None
def _cmoney_key():
    """籌碼K線公開頁的 cmkey（頁型金鑰、與個股無關）：每輪管線抓一次
    公開頁取得，不寫死，避免金鑰輪替後整批失敗。"""
    global _CMONEY_KEY
    if _CMONEY_KEY:
        return _CMONEY_KEY
    text = _fetch_retry("https://www.cmoney.tw/finance/2330/stockmainkline",
                        timeout=25, tries=2)
    m = re.search(r"primary-navi-now'><a[^>]*cmkey='([^']+)'", text)
    if not m:
        raise ValueError("CMoney 籌碼K線 cmkey 找不到")
    _CMONEY_KEY = m.group(1)
    return _CMONEY_KEY

def _cmoney_diff(code):
    """家數差＝買家數－賣家數（CMoney 籌碼K線 tradersum，與股票挖土機
    同定義；2026-12-21 台積電 -16 經 Chia 確認）。舊版誤用論壇
    main-force 頁：公布晚一天，造成全市場家數差停在前一交易日
    （2026-12-22 早上仍停在 12/18，僅手動補值 46 檔為 12/21）。同一回應的主力買賣超另抓 mainforceoverbuy 同步。"""
    import urllib.parse
    key = _cmoney_key()
    def _get(action):
        q = urllib.parse.urlencode({"action": action, "stockId": code,
                                    "days": 10, "cmkey": key})
        text = _fetch_retry(
            "https://www.cmoney.tw/finance/ashx/MainPage.ashx?" + q,
            timeout=25, tries=2,
            headers={"Referer": f"https://www.cmoney.tw/finance/{code}/stockmainkline"})
        rows = json.loads(text)
        if not isinstance(rows, list) or not rows:
            raise ValueError(f"CMoney {action} 無資料")
        return sorted(rows, key=lambda r: r.get("Date") or "")
    rows = _get("tradersum")
    last = rows[-1]
    diff = last.get("TraderSum")
    buyer, seller = last.get("BuyerCount"), last.get("SellerCount")
    if not isinstance(diff, (int, float)):
        raise ValueError("CMoney 家數差找不到")
    if isinstance(buyer, (int, float)) and isinstance(seller, (int, float)) \
            and int(buyer) - int(seller) != int(diff):
        raise ValueError("CMoney 家數差買賣家數不符")
    date_s = str(last.get("Date") or "")
    if len(date_s) != 8 or not date_s.isdigit() or not parse_iso_date(
            f"{date_s[:4]}-{date_s[4:6]}-{date_s[6:8]}"):
        raise ValueError(f"CMoney 家數差日期格式異常：{date_s!r}")
    diffs = [int(r["TraderSum"]) for r in rows[-5:]
             if isinstance(r.get("TraderSum"), (int, float))]
    out = {"brokerBuySellDiff": int(diff),
           "brokerDiffDate": f"{date_s[:4]}-{date_s[4:6]}-{date_s[6:8]}",
           "brokerDiff5d": sum(diffs), "brokerDiffDays": len(diffs)}
    try:
        mrows = _get("mainforceoverbuy")
        if mrows and str(mrows[-1].get("Date")) == date_s \
                and isinstance(mrows[-1].get("OverBuy"), (int, float)):
            out["_cmoneyMain"] = int(mrows[-1]["OverBuy"])
            out["_cmoneyMainHist"] = [
                [f"{str(r['Date'])[:4]}-{str(r['Date'])[4:6]}-{str(r['Date'])[6:8]}",
                 int(r["OverBuy"])] for r in mrows
                if isinstance(r.get("OverBuy"), (int, float))
                and len(str(r.get("Date") or "")) == 8]
    except Exception:
        pass  # 主力有 MoneyDJ 來源，抓不到不擋家數差
    return out

def _preset_codes(stocks):
    """五個預設策略目前選出的股票（與前端 js/app.js PRESETS 同定義），
    分點抓取最優先，確保選股結果主力/家數差/集中度不空白。"""
    def n(v): return isinstance(v, (int, float))
    codes = set()
    for s in stocks.values():
        if is_etf_code(s["code"]):  # 策略結果不含ETF
            continue
        rev = (n(s.get("rev3mAvg")) and n(s.get("rev12mAvg")) and s["rev3mAvg"] > s["rev12mAvg"]
               and n(s.get("epsYoY")) and s["epsYoY"] > 100 and s.get("threeRatesUp")
               and n(s.get("grossProfitYoY")) and s["grossProfitYoY"] > 0
               and n(s.get("grossProfitQoQ")) and s["grossProfitQoQ"] > 0
               and n(s.get("rsi1")) and s["rsi1"] > 60)
        turn = (n(s.get("rsi1")) and s["rsi1"] > 65 and n(s.get("chipConcentration"))
                and s["chipConcentration"] > 20 and s.get("breakMa20"))
        hot = (not is_etf_code(s["code"]) and n(s.get("turnoverRate")) and s["turnoverRate"] > 10
               and n(s.get("rsi1")) and s["rsi1"] > 70)
        gm = bool(s.get("grossMarginUp2Q"))
        rq = s.get("revenueQuarters") or []
        growth = (gm and n(s.get("revenueMonthYoY")) and s["revenueMonthYoY"] > 0
                  and len(rq) >= 3 and all(n(x) for x in rq[-3:])
                  and rq[-3] < rq[-2] < rq[-1])
        if rev or turn or hot or gm or growth:
            codes.add(s["code"])
    return codes

def _priority3_codes(stocks):
    """Chia 指定 21:40 前必更新的三策略（熱門籌碼／轉折策略／營收成長+法人佈局）
    目前選出的股票，家數差抓取最優先、重抓間隔最短。定義同前端 PRESETS。"""
    def n(v): return isinstance(v, (int, float))
    codes = set()
    for s in stocks.values():
        if is_etf_code(s["code"]):  # 策略結果不含ETF
            continue
        hot = (not is_etf_code(s["code"]) and n(s.get("turnoverRate")) and s["turnoverRate"] > 10
               and n(s.get("rsi1")) and s["rsi1"] > 70)
        turn = (n(s.get("rsi1")) and s["rsi1"] > 65 and n(s.get("chipConcentration"))
                and s["chipConcentration"] > 20 and s.get("breakMa20"))
        rev = (n(s.get("rev3mAvg")) and n(s.get("rev12mAvg")) and s["rev3mAvg"] > s["rev12mAvg"]
               and n(s.get("epsYoY")) and s["epsYoY"] > 100 and s.get("threeRatesUp")
               and n(s.get("grossProfitYoY")) and s["grossProfitYoY"] > 0
               and n(s.get("grossProfitQoQ")) and s["grossProfitQoQ"] > 0
               and n(s.get("rsi1")) and s["rsi1"] > 60)
        if hot or turn or rev:
            codes.add(s["code"])
    return codes

def fetch_broker_candidates(stocks, data_date, cap=1600, history=None):
    """分點主力與家數差：全市場覆蓋為目標。
    優先序：五策略選股 > 主力/家數差缺值 > 資料日期落後 > 成交量大；
    每輪上限 cap 檔、16 並行，排程多次執行靠快取續抓到全市場。
    主力與家數差分開判斷是否需重抓（家數差公布較晚，避免每輪全市場重抓）；
    抓不到保留舊值並標實際日期，不編造。快取 data/broker_cache.json。"""
    cache = load_json("broker_cache.json", {})
    # 手動補值（玩股網瀏覽查詢）：管線抓不到當日時先用，抓到更新日期自動覆蓋
    for _code, _ov in load_json("manual_override.json", {}).items():
        _e = cache.setdefault(_code, {})
        if (_e.get("brokerDiffDate") or "") < (_ov.get("brokerDiffDate") or ""):
            _e["brokerBuySellDiff"] = _ov["brokerBuySellDiff"]
            _e["brokerDiffDate"] = _ov["brokerDiffDate"]
            # 近5日合計是舊日期的加總，補值進來後清掉重算，不混日
            _e.pop("brokerDiff5d", None); _e.pop("brokerDiffDays", None)
    preset = _preset_codes(stocks)
    priority3 = _priority3_codes(stocks)
    now = _time.time()
    todo = []  # (priority, volume, stock, need_main, need_diff)
    for s in stocks.values():
        if is_etf_code(s["code"]):
            continue  # ETF 無分點主力/家數差來源，欄位留空標「—」
        entry = cache.get(s["code"]) or {}
        # 主力/家數差重抓時間必須分開記：舊版共用 fetchedAt，
        # 只抓家數差也會更新 fetchedAt，害主力被誤判「剛抓過」延後 1 小時
        # （7765 主力停在 12/17、家數差已 12/18 的根因之一）。
        main_at = entry.get("mainFetchedAt") or 0
        diff_at = entry.get("diffFetchedAt") or (entry.get("fetchedAt") if entry.get("brokerBuySellDiff") is not None else 0) or 0
        main_retry = (0 if s["code"] in priority3
                      else 1800 if s["code"] in preset else 3600)
        need_main = ((entry.get("brokerMainNet") is None
                      or (entry.get("brokerDate") or "") < data_date)
                     and now - main_at > main_retry)
        # 家數差落後資料日時短間隔重抓（來源公布時間不固定，公布後盡快補齊）：
        # 策略股 30 分鐘、其他 1 小時；缺值 30 分鐘。
        # 三策略（21:40 前必更新）10 分鐘重抓、其他策略 30 分鐘、其餘 1 小時
        diff_retry = (0 if s["code"] in priority3
                      else 1800 if entry.get("brokerBuySellDiff") is None
                      else 1800 if s["code"] in preset else 3600)
        need_diff = ((entry.get("brokerBuySellDiff") is None
                      or (entry.get("brokerDiffDate") or "") < data_date)
                     and now - diff_at > diff_retry)
        # 分點名稱（隔日沖/囤貨辨識）落後也要抓分點榜，即使主力已由
        # CMoney 補齊。2026-12-25 起擴到全市場（富邦主機節流 0.4 秒、
        # 16 並行，全市場約 13 分鐘在一輪上限內）；舊版只抓策略股，
        # 非策略股分點榜永遠停在舊日（華城 1519 停 12/23 被 Chia 抓到）。
        # 來源尚未更新到當日時以 branchAttemptAt 節流重抓，避免每輪
        # 排程對全市場重打一遍觸發登入牆。
        # 主力近10日歷史（mainHist）缺失/落後也要抓 CMoney 同回應補齊：
        # gg 根因修復——假日/盤後重跑時主力與家數差日期已等於 data_date，
        # need_main/need_diff 全 False，永遠不呼叫 _cmoney_diff，mainHist
        # 永遠補不進來，連三買/主力連買恆為空。缺歷史即視為待抓，
        # 以 mainHistAttemptAt 節流（6 小時）避免來源無歷史時每輪重打。
        _mh = entry.get("mainHist") or []
        _mh_max = max((d for d, _v in _mh), default="")
        need_hist = ((len(_mh) < 3 or _mh_max < (entry.get("brokerDate") or ""))
                     and now - (entry.get("mainHistAttemptAt") or 0) > 21600)
        branch_at = entry.get("branchAttemptAt") or entry.get("branchFetchedAt") or 0
        branch_retry = (0 if s["code"] in priority3
                        else 900 if s["code"] in preset else 1800)
        need_branch = ((entry.get("branchTopDate") or "") < data_date
                       and now - branch_at > branch_retry)
        if not (need_main or need_diff or need_branch or need_hist):
            continue
        score = (1000 if s["code"] in priority3 else 0) + (100 if s["code"] in preset else 0)
        # 熱門股（高周轉/爆量）分點榜排在一般股前面
        if (s.get("turnoverRate") or 0) > 5:
            score += 50
        if (s.get("volumeRatio") or 0) > 2:
            score += 20
        if entry.get("brokerMainNet") is None:
            score += 40
        if entry.get("brokerBuySellDiff") is None:
            score += 40
        if s.get("breakMa20"):
            score += 3
        if (s.get("turnoverRate") or 0) > 8:
            score += 2
        todo.append((score, s.get("volume") or 0, s, need_main, need_diff, need_branch, need_hist))
    todo.sort(key=lambda x: (-x[0], -x[1]))
    todo = todo[:cap]
    got_main = got_diff = fail_main = fail_diff = 0
    def _fetch_one(item):
        _score, _vol, s, need_main, need_diff, need_branch, need_hist = item
        code = s["code"]
        entry = dict(cache.get(code) or {})  # 保留舊值，失敗不清空
        entry["fetchDate"] = data_date
        # 節流時間戳只在成功抓到當日資料時才寫（見下方各來源）：
        # 失敗或來源回舊日就寫 fetchedAt，會把重抓鎖住 30 分~1 小時，
        # 來源公布後也補不進來。
        gm = gd = fm = fd = 0
        cm = None
        if need_diff or need_main or need_hist:
            entry["mainHistAttemptAt"] = _time.time()
            try:
                cm = _cmoney_diff(code)
                # 只進不退：來源偶爾回舊日期時，不得覆蓋已抓到的較新家數差
                # （zip 舊快取／排程重跑也不得讓日期倒退）。
                # mainHist 只進不退合併，不受家數差日期守門影響（來源回舊日
                # 時歷史仍可補；未來日期剔除不冒充）
                if cm.get("_cmoneyMainHist"):
                    _mh = {d: v for d, v in (entry.get("mainHist") or [])}
                    _mh.update({d: v for d, v in cm["_cmoneyMainHist"]
                                if d <= data_date})
                    entry["mainHist"] = sorted(_mh.items())[-10:]
                if ((cm.get("brokerDiffDate") or "") <= data_date
                        and (cm.get("brokerDiffDate") or "")
                        >= (entry.get("brokerDiffDate") or "")):
                    gd = 1
                    entry.update({k: v for k, v in cm.items()
                                  if not k.startswith("_")})
                    entry.pop("brokerDiffManual", None)
                    if cm.get("brokerDiffDate") == data_date:
                        entry["diffFetchedAt"] = _time.time()
                        entry["fetchedAt"] = _time.time()
                # 同一回應含同日主力買賣超：日期較新時必須同步更新主力，
                # 不可只更新家數差、把主力留在前一日（7765 事故主因：
                # 家數差 12/18、主力仍 12/17 的 +1,635，實際 12/18 為 -1,094）。
                if (cm.get("_cmoneyMain") is not None
                        and (cm.get("brokerDiffDate") or "") <= data_date
                        and (cm.get("brokerDiffDate") or "")
                        > (entry.get("brokerDate") or "")):
                    entry["brokerMainNet"] = cm["_cmoneyMain"]
                    entry["brokerDate"] = cm.get("brokerDiffDate")
                    entry["brokerSource"] = "CMoney主力"
                    if cm.get("brokerDiffDate") == data_date:
                        entry["mainFetchedAt"] = _time.time()
                    gm = 1
            except Exception as e:
                fd = 1
                print(f"[warn] 家數差 {code} 失敗：{e}", file=sys.stderr)
        if (need_main and (entry.get("brokerDate") or "") < data_date) or need_branch:
            entry["branchAttemptAt"] = _time.time()
            try:
                ym = _moneydj_main(code, s.get("market"))
                if (ym.get("brokerDate")
                        and ym["brokerDate"] <= data_date
                        and ym["brokerDate"]
                        >= (entry.get("brokerDate") or "")):
                    entry.update({k: v for k, v in ym.items()
                                  if not k.startswith("_")}); gm = 1
                    if ym["brokerDate"] == data_date:
                        entry["mainFetchedAt"] = _time.time()
                # 分點名稱只進不退；換日時舊買超榜存為前一日，供隔日反手偵測
                if ((ym.get("brokerDate") or "") <= data_date
                        and (ym.get("brokerDate") or "")
                        >= (entry.get("branchTopDate") or "")
                        and ym.get("_branchBuy")):
                    if ((entry.get("branchTopDate") or "")
                            and entry["branchTopDate"] < ym["brokerDate"]):
                        entry["prevBranchBuyTop"] = entry.get("branchBuyTop")
                        entry["prevBranchTopDate"] = entry["branchTopDate"]
                    entry["branchBuyTop"] = ym["_branchBuy"][:15]
                    entry["branchSellTop"] = ym["_branchSell"][:15]
                    entry["branchTopDate"] = ym["brokerDate"]
                    if ym["brokerDate"] == data_date:
                        entry["branchFetchedAt"] = _time.time()
                    # 囤貨偵測用：保存近7個揭露日買超榜（含舊前一日榜種子）
                    entry["branchBuyHistory"] = _branch_buy_history(entry)
            except Exception as e:
                fm = 1
                print(f"[warn] 主力 {code} 失敗：{e}", file=sys.stderr)
                # MoneyDJ 抓不到時以家數差同來源主力備援，日期照實標示；
                # 已有較新主力值時不覆蓋。
                if (cm and cm.get("_cmoneyMain") is not None
                        and (entry.get("brokerMainNet") is None
                             or (entry.get("brokerDate") or "")
                             <= (cm.get("brokerDiffDate") or ""))):
                    entry["brokerMainNet"] = cm["_cmoneyMain"]
                    entry["brokerDate"] = cm.get("brokerDiffDate")
                    entry["brokerSource"] = "CMoney主力"
                    gm = 1
        return code, entry, gm, gd, fm, fd
    if todo:
        from concurrent.futures import ThreadPoolExecutor, as_completed
        # 主力/家數差是當日核心資料不縮減檔數，但設時間上限：
        # 來源變慢時先存已抓到的（策略股排最前面），其餘下一輪排程續抓，
        # 不讓單一步驟拖到整輪逾時、連 commit 都沒有。
        _broker_deadline = _time.time() + _cap("BRANCH_SECONDS", 1200, 3600)
        with ThreadPoolExecutor(max_workers=16) as ex:
            futs = [ex.submit(_fetch_one, item) for item in todo]
            for fut in as_completed(futs):
                code, entry, gm, gd, fm, fd = fut.result()
                cache[code] = entry
                got_main += gm; got_diff += gd
                fail_main += fm; fail_diff += fd
                if _time.time() > _broker_deadline:
                    ex.shutdown(wait=False, cancel_futures=True)
                    print("[warn] 分點主力/家數差達本輪時間上限，已存先抓到的，其餘下輪續抓",
                          file=sys.stderr)
                    break
        save_json_compact("broker_cache.json", cache)
    # 手動補值抓取後再套一次（抓取失敗回寫舊值時不被蓋掉）
    for _code, _ov in load_json("manual_override.json", {}).items():
        _e = cache.setdefault(_code, {})
        if (_e.get("brokerDiffDate") or "") < (_ov.get("brokerDiffDate") or ""):
            _e["brokerBuySellDiff"] = _ov["brokerBuySellDiff"]
            _e["brokerDiffDate"] = _ov["brokerDiffDate"]
            # 近5日合計是舊日期的加總，補值進來後清掉重算，不混日
            _e.pop("brokerDiff5d", None); _e.pop("brokerDiffDays", None)
    # 快取套用到全市場（歷次排程抓過的股票都填值並標日期）
    for s in stocks.values():
        entry = cache.get(s["code"]) or {}
        # 快取套用同樣只進不退，避免舊 zip 快取覆蓋較新的家數差／主力。
        if (entry.get("brokerDiffDate") or "") >= (s.get("brokerDiffDate") or ""):
            for k in ("brokerBuySellDiff", "brokerDiffDate",
                      "brokerDiff5d", "brokerDiffDays"):
                if entry.get(k) is not None:
                    s[k] = entry[k]
            s.pop("brokerDiffManual", None)
        if (entry.get("brokerDate") or "") >= (s.get("brokerDate") or ""):
            if entry.get("mainHist"):
                s["mainHist"] = entry["mainHist"]
            for k in ("brokerMainNet", "brokerDate", "brokerSource"):
                if entry.get(k) is not None:
                    s[k] = entry[k]
        # 隔日沖辨識：買超榜含市場慣稱隔日沖分點；前一日買超分點今日轉賣超
        if entry.get("branchTopDate"):
            s["branchTopDate"] = entry["branchTopDate"]
            od = [{"n": n, "net": net} for n, net in (entry.get("branchBuyTop") or [])
                  if net > 0 and _is_overnight_branch(n)]
            if od:
                s["odBuy"] = od
                s["odBuyNet"] = sum(x["net"] for x in od)
            else:
                s.pop("odBuy", None); s.pop("odBuyNet", None)
            sell_map = {n: net for n, net in (entry.get("branchSellTop") or [])}
            flips = [{"n": n, "prevNet": net, "sellNet": sell_map[n]}
                     for n, net in (entry.get("prevBranchBuyTop") or [])
                     if net > 0 and sell_map.get(n, 0) < 0
                     and abs(sell_map[n]) >= net * 0.5]
            if flips and (entry.get("prevBranchTopDate") or "") < entry["branchTopDate"]:
                s["odFlip"] = flips
                s["odFlipPrevDate"] = entry.get("prevBranchTopDate")
            else:
                s.pop("odFlip", None); s.pop("odFlipPrevDate", None)
            # 主力囤貨分點：連續買超累積（已囤張數＋估計均價）
            acc = _accumulation(entry, s.get("sharesOutstanding"),
                                (history or {}).get(s["code"]),
                                s.get("volume"))
            if acc:
                s["accBuy"] = acc
            else:
                s.pop("accBuy", None)
            # 快取補歷史種子，下一輪起累積連續日
            if entry.get("branchBuyTop"):
                entry["branchBuyHistory"] = _branch_buy_history(entry)
        if s.get("brokerMainNet") is not None:
            # 分母用主力資料日當天成交量（今日量或歷史量），禁止跨日相除
            bvol = s.get("volume") if (s.get("brokerDate") or data_date) == data_date else None
            if not bvol and history:
                for h in history.get(s["code"], []):
                    if h.get("date") == s.get("brokerDate") and h.get("volume"):
                        bvol = h["volume"]; break
            if bvol:
                s["brokerConcentration"] = round(
                    s["brokerMainNet"] / bvol * 100, 2)
                # 籌碼集中度以分點主力為準（同挖土機定義），無分點時維持法人集中度
                s["chipConcentration"] = s["brokerConcentration"]
                s["chipConcSource"] = "分點主力"
                if s.get("odBuyNet") and s.get("branchTopDate") == s.get("brokerDate"):
                    s["odShare"] = round(s["odBuyNet"] / bvol * 100, 1)
                else:
                    s.pop("odShare", None)
            else:
                s["brokerConcentration"] = None
    save_json_compact("broker_cache.json", cache)
    covered_main = sum(1 for s in stocks.values()
                       if s.get("brokerMainNet") is not None)
    covered_diff = sum(1 for s in stocks.values()
                       if s.get("brokerBuySellDiff") is not None)
    branch_today = sum(1 for s in stocks.values()
                       if s.get("branchTopDate") == data_date)
    print(f"[ok] 分點本輪抓 {len(todo)} 檔（三策略 {len(priority3)} 檔最優先、策略選股 {len(preset)} 檔優先），"
          f"新抓主力 {got_main}（失敗 {fail_main}）、家數差 {got_diff}"
          f"（失敗 {fail_diff}），全市場主力涵蓋 {covered_main}／"
          f"{len(stocks)}、家數差涵蓋 {covered_diff}／{len(stocks)}、"
          f"分點榜當日 {branch_today} 檔")
    return covered_main


def export_kline(history):
    """個股詳情 K 線緊湊檔：dates 共用，per code [open,high,low,close,volume] 陣列。"""
    dates = sorted({h["date"] for hist in history.values() for h in hist if h.get("date")})[-500:]
    di = {d: i for i, d in enumerate(dates)}
    series = {}
    for code, hist in history.items():
        arr = [None] * len(dates)
        for h in hist:
            if h.get("date") in di and h.get("close") is not None:
                arr[di[h["date"]]] = [h.get("open"), h.get("high"), h.get("low"),
                                      h["close"], h.get("volume")]
        if any(arr):
            series[code] = arr
    save_json_compact("kline.json", {"dates": dates, "series": series})
    print(f"[ok] K線檔 {len(dates)} 日、{len(series)} 檔")


# --- 大戶持股變化表回補：董監（MOPS逐月）＋400張（集保查詢頁逐月） ---
# 兩者官方全市場檔都只有最新一期，歷史需逐檔查詢；每輪排程依成交熱度
# 優先補一批股票的近10個月，結果存快照，後續排程自動續補至全市場。
import http.cookiejar
import http.client
import threading
import urllib.parse
from concurrent.futures import ThreadPoolExecutor

def _post_form(url, fields, headers=None, timeout=25):
    data = urllib.parse.urlencode(fields).encode()
    last = None
    for i in range(3):
        try:
            req = urllib.request.Request(url, data=data,
                                         headers={**UA, **(headers or {})})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read().decode("utf-8", "replace")
        except http.client.IncompleteRead as e:
            return e.partial.decode("utf-8", "replace")
        except Exception as e:
            last = e; _time.sleep(2 * (i + 1))
    raise last

def _html_rows(html):
    rows = []
    for r in re.findall(r"<tr[^>]*>(.*?)</tr>", html, re.S | re.I):
        cells = [re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", c)).strip()
                 for c in re.findall(r"<t[dh][^>]*>(.*?)</t[dh]>", r, re.S | re.I)]
        if cells:
            rows.append(cells)
    return rows

def fetch_director_ratio(code, market, year, month, shares_lots):
    """MOPS董監持股餘額：全體董監持股合計÷發行股數（集保庫存總股數）。"""
    if not shares_lots:
        return None
    html = _post_form(
        "https://mopsov.twse.com.tw/mops/web/ajax_stapap1",
        {"encodeURIComponent": "1", "step": "1", "firstin": "1", "off": "1",
         "TYPEK": "sii" if market == "上市" else "otc", "co_id": code,
         "year": str(year - 1911), "month": str(month)},
        headers={"Referer": "https://mopsov.twse.com.tw/mops/web/stapap1"})
    if f"資料年月:{year - 1911}{month:02d}" not in html.replace(" ", ""):
        return None
    for cells in _html_rows(html):
        if cells and cells[0].replace(" ", "") == "全體董監持股合計" and len(cells) > 1:
            total = num(cells[1])
            if total is not None:
                return round(total / (shares_lots * 1000) * 100, 2)
    return None

class _TdccSession:
    """集保股權分散查詢頁 session（token逐次更新；每執行緒一組）。"""
    URL = "https://www.tdcc.com.tw/portal/zh/smWeb/qryStock"
    def __init__(self):
        self.opener = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        self.headers = {"User-Agent": "Mozilla/5.0", "Referer": self.URL}
        html = self._read(urllib.request.Request(self.URL, headers=self.headers))
        self.dates = sorted(set(re.findall(r'<option value="(\d{8})"', html)))
        self.fir = self.dates[-1] if self.dates else ""
        self.token = self._token(html)
    @staticmethod
    def _token(html):
        m = re.search(r'name="SYNCHRONIZER_TOKEN" value="([^"]+)"', html)
        return m.group(1) if m else ""
    def _read(self, req):
        try:
            with self.opener.open(req, timeout=35) as r:
                return r.read().decode("utf-8", "replace")
        except http.client.IncompleteRead as e:
            return e.partial.decode("utf-8", "replace")
    def query(self, code, ymd):
        data = urllib.parse.urlencode({
            "SYNCHRONIZER_TOKEN": self.token, "SYNCHRONIZER_URI": "/portal/zh/smWeb/qryStock",
            "method": "submit", "firDate": self.fir, "scaDate": ymd,
            "sqlMethod": "StockNo", "stockNo": code, "stockName": ""}).encode()
        html = self._read(urllib.request.Request(self.URL, data=data, headers=self.headers))
        self.token = self._token(html) or self.token
        big400 = big1000 = 0.0; found = False
        for cells in _html_rows(html):
            if len(cells) >= 5 and str(cells[0]).isdigit():
                level, ratio = int(cells[0]), num(cells[4])
                if ratio is None:
                    continue
                if level in TDCC_BIG400_LEVELS:
                    big400 += ratio; found = True
                if level in TDCC_BIG1000_LEVELS:
                    big1000 += ratio
        return [round(big400, 2), round(big1000, 2)] if found else None

def _target_months(data_date, count=10):
    cur = parse_iso_date(data_date) or datetime.now(TPE).date()
    out = []
    for back in range(count - 1, -1, -1):
        y, m = cur.year, cur.month - back
        while m <= 0:
            m += 12; y -= 1
        out.append((y, m))
    return out

DIRECTOR_TITLES = {"董事長本人", "副董事長本人", "常務董事本人", "董事本人",
                   "獨立董事本人", "監察人本人"}

def fetch_directors_bulk(stocks, history):
    """MOPS董監持股餘額明細全市場檔（t187ap11_L/_O，最新申報月）：
    董監本人持股去重合計÷發行股數，填入該月尚缺的公司。
    歷史月份無批次檔，仍由逐檔回補。"""
    directors = history.setdefault("directors", {})
    filled = 0
    for suffix in ("L", "O"):
        try:
            text = fetch_text(
                f"https://mopsfin.twse.com.tw/opendata/t187ap11_{suffix}.csv",
                timeout=90).lstrip("﻿")
            rows = list(csv.DictReader(io.StringIO(text)))
        except Exception as e:
            print(f"[warn] 董監批次檔 {suffix} 失敗：{e}", file=sys.stderr)
            continue
        totals, seen, ym = {}, set(), None
        for r in rows:
            ym_raw = (r.get("資料年月") or "").strip().strip('"')
            if len(ym_raw) == 5 and ym_raw.isdigit():
                ym = f"{int(ym_raw[:3]) + 1911}-{ym_raw[3:]}"
            if (r.get("職稱") or "").strip() not in DIRECTOR_TITLES:
                continue
            code = (r.get("公司代號") or "").strip().strip('"')
            key = (code, (r.get("姓名") or "").strip())
            if not code or key in seen:
                continue
            seen.add(key)
            totals[code] = totals.get(code, 0) + (num(r.get("目前持股")) or 0)
        if not ym:
            continue
        snap = directors.get(ym)
        if not isinstance(snap, dict):
            snap = directors[ym] = {}
        for code, total in totals.items():
            s = stocks.get(code)
            if code in snap or not s or not s.get("sharesOutstanding"):
                continue
            snap[code] = round(total / (s["sharesOutstanding"] * 1000) * 100, 2)
            filled += 1
    if filled:
        print(f"[ok] 董監批次填入 {filled} 筆")
    return filled

def backfill_holdings_monthly(stocks, history, data_date):
    """增量回補董監/400張近10個月。HOLDINGS_BACKFILL_STOCKS 控制每輪檔數（預設300）。"""
    months = _target_months(data_date)
    directors = history.setdefault("directors", {})
    holders = history.setdefault("holders", {})
    # 集保每月取該月最後一個可查週日期
    probe = _TdccSession()
    tdcc_date = {}
    for y, m in months:
        cand = [d for d in probe.dates if d.startswith(f"{y}{m:02d}")]
        if cand:
            tdcc_date[(y, m)] = cand[-1]
    cur = parse_iso_date(data_date)
    # 董監持股次月中才申報：當月永遠查無，不列入完成條件，
    # 否則每輪都重補同一批、永遠輪不到後面的股票。
    director_months = [(y, m) for y, m in months
                       if cur and (cur.year - y) * 12 + cur.month - m >= 1]
    def missing_count(s):
        # null 是舊版查無時寫入的毒值（寫了就被當完成、永不重補，
        # 董監 2026-09/10 覆蓋因此只剩約 650 檔）：null 一律算缺、下輪重抓。
        code = s["code"]; n = 0
        if not is_etf_code(code):  # ETF 無董監，不列入（否則永遠補不完、排擠個股）
            n += sum((directors.get(f"{y}-{m:02d}") or {}).get(code) is None
                     for y, m in director_months)
        for ymd in tdcc_date.values():
            if (holders.get(f"{ymd[:4]}-{ymd[4:6]}-{ymd[6:]}") or {}).get(code) is None:
                n += 1
        return n
    def complete(code):
        s = stocks.get(code) or {}
        if not is_etf_code(code) and any(
                (directors.get(f"{y}-{m:02d}") or {}).get(code) is None
                for y, m in director_months):
            return False
        for ym, ymd in tdcc_date.items():
            snap = holders.get(f"{ymd[:4]}-{ymd[4:6]}-{ymd[6:]}") or {}
            if snap.get(code) is None:
                return False
        return True
    budget = _cap("HOLDINGS_BACKFILL_STOCKS", 150, 1200)
    # 缺最多月份者優先（上櫃歷史整段空白先補），同缺數再依成交熱度
    ranked = sorted(stocks.values(),
                    key=lambda x: (-missing_count(x),
                                   -(x.get("turnoverValue") or x.get("volume") or 0)))
    priority = [c.strip() for c in os.environ.get("HOLDINGS_BACKFILL_CODES", "").split(",") if c.strip()]
    ranked.sort(key=lambda x: priority.index(x["code"]) if x["code"] in priority else len(priority))
    todo = [s for s in ranked if not complete(s["code"])][:budget]
    if not todo:
        print("[ok] 董監/400張近10個月已全市場補齊")
        return 0
    local = threading.local()
    def work(s):
        code = s["code"]; got_d = got_h = 0
        for y, m in months:
            key = f"{y}-{m:02d}"
            age = (cur.year - y) * 12 + cur.month - m if cur else 99
            if age >= 1 and not is_etf_code(code) and \
                    directors.setdefault(key, {}).get(code) is None:
                try:
                    ratio = fetch_director_ratio(
                        code, s.get("market"), y, m, s.get("sharesOutstanding"))
                except Exception:
                    pass  # 失敗不寫入，下輪重試
                else:
                    # 查無（含上月尚未申報）不寫 null：寫了會被當完成永不重補
                    if ratio is not None:
                        directors[key][code] = ratio
                    got_d += ratio is not None
            ymd = tdcc_date.get((y, m))
            if ymd:
                dkey = f"{ymd[:4]}-{ymd[4:6]}-{ymd[6:]}"
                if holders.setdefault(dkey, {}).get(code) is None:
                    try:
                        if not hasattr(local, "tdcc"):
                            local.tdcc = _TdccSession()
                        got = local.tdcc.query(code, ymd)
                        if got is not None:  # 查無不寫 null，下輪重試
                            holders[dkey][code] = got
                    except Exception:
                        local.tdcc = None
                        if hasattr(local, "tdcc"):
                            del local.tdcc
                    else:
                        got_h += holders[dkey].get(code) is not None
        return got_d, got_h
    # 每輪時間上限，避免回補拖住盤後資料更新排程；未補完下輪續補
    cap = _cap("HOLDINGS_BACKFILL_SECONDS", 120, 2700)
    started = _time.time(); done = 0
    results = []
    with ThreadPoolExecutor(max_workers=16) as ex:
        for i in range(0, len(todo), 16):  # 分批存檔，中斷不全失
            if i and _time.time() - started > cap:
                break
            results += list(ex.map(work, todo[i:i + 16]))
            done = min(i + 16, len(todo))
            save_json_compact("holdings_history.json", history)
    todo = todo[:done]
    prune_holdings_history(history)
    print(f"[ok] 董監/400張回補 {len(todo)} 檔（熱門優先，排程續補全市場）："
          f"董監 {sum(r[0] for r in results)} 筆、400張 {sum(r[1] for r in results)} 筆")
    return len(todo)

def export_holdings_monthly(holdings_history, data_date, stocks=None):
    """大戶持股變化表：外資/董監/400張近10個月逐月回補。"""
    foreign = holdings_history.setdefault("foreign", {})
    cur = parse_iso_date(data_date)
    if cur:
        # 上櫃外資持股逐月回補：既有快照只有上市者併入上櫃（大戶持股表同步）
        for back in range(0, 11):
            y, m = cur.year, cur.month - back
            while m <= 0:
                m += 12; y -= 1
            existing = [d for d in foreign if d.startswith(f"{y}-{m:02d}")]
            if existing and max(len(foreign[d]) for d in existing) >= 1800:
                continue
            for day in (28, 25, 20, 15, 10):
                try:
                    from datetime import date as _date
                    snap_date, otc = fetch_tpex_qfii_history(_date(y, m, day))
                except Exception:
                    continue
                if snap_date in foreign:
                    foreign[snap_date].update(otc)
                elif existing:
                    foreign[existing[0]].update(otc)
                else:
                    foreign[snap_date] = otc
                print(f"[ok] 上櫃外資持股月回補 {snap_date}（{len(otc)} 檔）")
                break
        for back in range(1, 11):
            y, m = cur.year, cur.month - back
            while m <= 0:
                m += 12; y -= 1
            if any(d.startswith(f"{y}-{m:02d}") for d in foreign):
                continue
            for day in (28, 25, 20, 15):
                try:
                    parsed = parse_qfiis(fetch_json(
                        "https://www.twse.com.tw/rwd/zh/fund/MI_QFIIS"
                        f"?date={y}{m:02d}{day:02d}&selectType=ALLBUT0999&response=json"))
                except Exception:
                    continue
                snap = {c: r for c, (r, _d) in parsed.items()}
                snap_date = next((d for _r, d in parsed.values() if d), None)
                try:
                    from datetime import date as _date
                    _d, otc = fetch_tpex_qfii_history(_date(y, m, day))
                    snap.update(otc)
                except Exception:
                    pass
                if len(snap) >= SNAPSHOT_MIN_CODES and snap_date:
                    foreign[snap_date] = snap
                    print(f"[ok] 外資持股月回補 {snap_date}")
                    break
    save_json_compact("holdings_history.json", holdings_history)
    if stocks:
        try:
            fetch_directors_bulk(stocks, holdings_history)
        except Exception as e:
            print(f"[warn] 董監批次填入失敗：{e}", file=sys.stderr)
        try:
            backfill_holdings_monthly(stocks, holdings_history, data_date)
        except Exception as e:
            print(f"[warn] 董監/400張回補失敗：{e}", file=sys.stderr)
    # 手動補董監月值（manual_override directorsMonthly）：官方/回補未到時
    # 先補上，之後回補抓到同月值不覆蓋（同值或官方為準皆可，缺值才填）。
    _dirs = holdings_history.setdefault("directors", {})
    for _code, _ov in load_json("manual_override.json", {}).items():
        for _ym, _v in ((_ov or {}).get("directorsMonthly") or {}).items():
            if isinstance(_v, (int, float)) and _dirs.setdefault(_ym, {}).get(_code) is None:
                _dirs[_ym][_code] = _v
    save_json_compact("holdings_history.json", holdings_history)
    save_json_compact("holdings_monthly.json",
                      {"foreign": foreign, "holders": holdings_history.get("holders") or {},
                       "directors": holdings_history.get("directors") or {}})

def carry_forward_previous(stocks, data_date):
    """籌碼欄位整組以日期新者為準：本輪抓到較舊日期、上一版有較新值時
    整組沿用上一版；本輪只有部分欄位時不拿舊值補缺口再標新日期
    （舊版混日：法人外資是今日、避險是昨日卻共用今日 instDate）。"""
    prev=load_json("stocks.json",{})
    prev_meta=prev.get("meta") or {}
    prev_map={str(x.get("code")):x for x in prev.get("stocks") or []}
    groups=[(["foreignNet","trustNet","dealerNet","dealerHedgeNet","instNet"],"instDate"),
            (["marginChange","shortChange","marginBalance","shortBalance","shortMarginRatio"],"marginDate"),
            (["sblNet"],"sblDate"),
            (["etfIndex","etfType","etfNav","etfPremium","etfTopHoldings","etfHoldingsDate"],"etfNavDate"),
            (["grossMarginStreak","revenueCumYoY","revenueMonthMoM","epsCumulative",
              "epsCumVsLastYearPct","operatingMargin","netMargin",
              "inventoryQoQ","grossMargin","epsQuarter","epsYoY"],"quarterLabel")]
    filled=0
    for code,s in stocks.items():
        old=prev_map.get(code)
        if not old: continue
        # 發行股數變動慢：集保本輪逾時抓不到時沿用上一版，周轉率以今日量重算，
        # 不得整欄消失害熱門籌碼（周轉率>10%）變0檔（12/29 事故）。
        if not s.get("sharesOutstanding") and old.get("sharesOutstanding"):
            s["sharesOutstanding"]=old["sharesOutstanding"]
        for fields,date_key in groups:
            old_date=old.get(date_key) or prev_meta.get("dataDate") or ""
            cur_date=s.get(date_key) or ""
            cur_any=any(s.get(f) is not None for f in fields)
            old_any=any(old.get(f) is not None for f in fields)
            if not old_any: continue
            if not cur_any:
                for f in fields: s[f]=old.get(f)
                s[date_key]=old.get(date_key) or prev_meta.get("dataDate")
                filled+=1
            elif date_key != "quarterLabel" and old_date and cur_date and old_date>cur_date:
                # 上一版整組較新（如法人快速通道先進站、完整管線這輪抓到舊日）：
                # 整組換新，不讓完整管線把法人/融資/借券日期倒退。
                for f in fields: s[f]=old.get(f)
                s[date_key]=old.get(date_key)
                filled+=1
    if filled: print(f"[ok] 前一版較新欄位整組沿用 {filled} 組")
    return filled


def refetch_lagging_margin_sbl(stocks, data_date, errors=None):
    """存檔前尾段重抓：上市融資/借券整批日期落後資料日時各重抓一次。
    根因（2026-12-22）：上市融資/借券在管線前段抓，TWSE 公布較晚就靜默
    退前一交易日，上櫃已進當日、上市整批停前日，來源晚間已公布也沒人再抓。
    重抓結果逐檔日期守門：新抓日期比現有舊的整組不覆蓋（不倒退）。"""
    twse = [s for s in stocks.values() if s.get("market") == "上市"]
    if not twse or not data_date:
        return
    groups = [
        ("融資融券", ["marginChange", "shortChange", "marginBalance",
                      "shortBalance", "shortMarginRatio"], "marginDate",
         lambda: fetch_margin(stocks, data_date)),
        ("借券賣", ["sblNet"], "sblDate",
         lambda: fetch_sbl(stocks, data_date)),
    ]
    for label, fields, date_key, fn in groups:
        cur_max = max((s.get(date_key) or "" for s in twse), default="")
        if cur_max >= data_date:
            continue
        print(f"[warn] 上市{label}日期 {cur_max or '無'} < 資料日 {data_date}，"
              "存檔前重抓一次", file=sys.stderr)
        snap = {code: (s.get(date_key), {f: s.get(f) for f in fields})
                for code, s in stocks.items()}
        try:
            fn()
        except Exception as e:
            print(f"[warn] 上市{label}尾段重抓失敗：{e}，保留現有日期",
                  file=sys.stderr)
            if errors is not None:
                errors.append(f"上市{label}尾段重抓: {e}")
            continue
        restored = 0
        for code, s in stocks.items():
            old_date, old_vals = snap[code]
            if old_date and (s.get(date_key) or "") < old_date:
                s[date_key] = old_date
                s.update(old_vals)
                restored += 1
        new_max = max((s.get(date_key) or "" for s in twse), default="")
        lagging = sum(1 for s in twse if (s.get(date_key) or "") < data_date)
        if new_max < data_date:
            print(f"[warn] 上市{label}重抓後仍落後：最新 {new_max or '無'}、"
                  f"落後 {lagging}/{len(twse)} 檔（來源尚未公布或覆蓋不足），"
                  "照實際日期標示、下一輪續抓", file=sys.stderr)
        else:
            print(f"[ok] 上市{label}尾段重抓補齊 {new_max}，"
                  f"落後 {lagging}/{len(twse)} 檔"
                  + (f"，防倒退還原 {restored} 檔" if restored else ""))


def audit_chip_data(stocks, data_date):
    """自動勾稽檢查（每輪排程執行）：
    1) 三大法人 = 外資+投信+自營自行+自營避險（四捨五入容差 2 張）
    2) 集中度 = 主力/主力日成交量（容差 0.02%）
    3) 中實戶 = 主力-三大法人（前端同日期才顯示，此處驗算可算性）
    4) 主力/家數差/法人/融資/借券日期落後資料日 -> 計數標示並靠排程短間隔重抓
       （融資/借券整批落後曾靜默發生，audit 必須看得見）
    異常寫入 s["dataAuditIssue"] 供前端標示，彙總回傳供 meta。"""
    anomalies = []
    lag = {"brokerDate": 0, "brokerDiffDate": 0, "branchTopDate": 0,
           "instDate": 0, "marginDate": 0, "sblDate": 0}
    for s in stocks.values():
        issues = []
        if is_etf_code(s["code"]):
            continue  # ETF 無分點/法人完整欄位，不計落後、不標異常
        for k in lag:
            if (s.get(k) or "") < data_date:
                lag[k] += 1
        f, tr, de = s.get("foreignNet"), s.get("trustNet"), s.get("dealerNet")
        hedge, tot = s.get("dealerHedgeNet"), s.get("instNet")
        if None not in (f, tr, de, tot):
            if abs((f + tr + de + (hedge or 0)) - tot) > 2:
                issues.append("三大法人勾稽不符")
        main, conc = s.get("brokerMainNet"), s.get("brokerConcentration")
        if main is not None and conc is not None and s.get("brokerDate") == data_date and s.get("volume"):
            if abs(main / s["volume"] * 100 - conc) > 0.02:
                issues.append("集中度勾稽不符")
        if (s.get("brokerDate") or "") < data_date and main is not None:
            issues.append(f"主力為{s.get('brokerDate')}資料")
        # 主力與家數差同屬分點資料，日期不一致代表一邊是舊值（如定穎投控
        # 3715 主力停在 12/17 的 +2,728、家數差已 12/18），標示並續抓
        if (main is not None and s.get("brokerDate") and s.get("brokerDiffDate")
                and s["brokerDate"] != s["brokerDiffDate"]):
            issues.append(f"主力{s['brokerDate']}與家數差{s['brokerDiffDate']}日期不一致")
        if issues:
            s["dataAuditIssue"] = "；".join(issues)
            anomalies.append({"code": s["code"], "issues": issues})
        else:
            s.pop("dataAuditIssue", None)
    print(f"[audit] 勾稽檢查 {len(stocks)} 檔，異常 {len(anomalies)} 檔，"
          f"日期落後 主力{lag['brokerDate']} 家數差{lag['brokerDiffDate']} "
          f"分點榜{lag['branchTopDate']} 法人{lag['instDate']} "
          f"融資{lag['marginDate']} 借券{lag['sblDate']}")
    return {"checked": len(stocks), "anomalyCount": len(anomalies),
            "anomalies": anomalies[:50], "lag": lag, "dataDate": data_date}

# --- 個股財務圖表資料：data/fin_charts.json（EPS/三率/ROE/ROA/存貨/合約負債/
#     月營收/法人每日買賣超/每年填息天數），個股頁 lazy 載入 ---
def _mops_bs_summary(year_roc, season, typek):
    """MOPS 資產負債彙總表（t163sb05）→ {code:{assets,equity}}（仟元）。"""
    url = ("https://mopsov.twse.com.tw/mops/web/ajax_t163sb05"
           f"?encodeURIComponent=1&step=1&firstin=1&off=1&TYPEK={typek}"
           f"&year={year_roc}&season={season:02d}")
    text = _fetch_retry(url, timeout=40,
                        headers={"Referer": "https://mopsov.twse.com.tw/mops/web/t163sb05"})
    out, header = {}, None
    for cells in _html_rows(text):
        cells = [c.replace(" ", "").replace("　", "") for c in cells]
        if cells and cells[0] == "公司代號" and any("資產總" in c for c in cells):
            header = {name: i for i, name in enumerate(cells)}
            continue
        if header and len(cells) > 4 and len(cells[0]) == 4 and cells[0].isdigit():
            def g(*names):
                for n in names:
                    if n in header and header[n] < len(cells):
                        return num(cells[header[n]])
                return None
            assets = g("資產總計", "資產總額")
            equity = g("權益總計", "權益總額")
            if assets or equity:
                out[cells[0]] = {"assets": assets, "equity": equity,
                                 "ca": g("流動資產"), "cliab": g("流動負債"),
                                 "liab": g("負債總計", "負債總額")}
    if len(out) < 100:
        raise ValueError(f"MOPS 資產負債彙總 {typek} {year_roc}Q{season} 僅 {len(out)} 檔")
    return out


def _mops_cf_summary(year_roc, season, typek):
    """MOPS 現金流量彙總表（t163sb20，累計數）→ {code:{ocf,icf,fin}}（仟元）。"""
    url = ("https://mopsov.twse.com.tw/mops/web/ajax_t163sb20"
           f"?encodeURIComponent=1&step=1&firstin=1&off=1&TYPEK={typek}"
           f"&year={year_roc}&season={season:02d}")
    text = _fetch_retry(url, timeout=40,
                        headers={"Referer": "https://mopsov.twse.com.tw/mops/web/t163sb20"})
    out, header = {}, None
    for cells in _html_rows(text):
        cells = [c.replace(" ", "").replace("　", "") for c in cells]
        if cells and cells[0] == "公司代號" and any("營業活動" in c for c in cells):
            header = {name: i for i, name in enumerate(cells)}
            continue
        if header and len(cells) > 4 and len(cells[0]) == 4 and cells[0].isdigit():
            def g(*names):
                for n in names:
                    if n in header and header[n] < len(cells):
                        return num(cells[header[n]])
                return None
            ocf = g("營業活動之淨現金流入（流出）", "營業活動之淨現金流入(流出)")
            if ocf is not None:
                out[cells[0]] = {"ocf": ocf,
                                 "icf": g("投資活動之淨現金流入（流出）"),
                                 "fcf": g("籌資活動之淨現金流入（流出）")}
    if len(out) < 100:
        raise ValueError(f"MOPS 現金流量彙總 {typek} {year_roc}Q{season} 僅 {len(out)} 檔")
    return out


def _mops_bs_stock(code, year_ad, season):
    """逐檔資產負債表存貨（130X）與合約負債（流動＋非流動，仟元）。
    big5 解碼後以科目名稱比對；無此科目回 None（誠實留空，不編造）。"""
    for report in ("C", "A"):
        url = ("https://mopsov.twse.com.tw/server-java/t164sb01"
               f"?step=1&CO_ID={code}&SYEAR={year_ad}&SSEASON={season}&REPORT_ID={report}")
        text = None
        for i in range(3):
            try:
                req = urllib.request.Request(url, headers=UA)
                with urllib.request.urlopen(req, timeout=40) as r:
                    text = r.read().decode("big5", "replace")
                break
            except Exception:
                _time.sleep(3 * (i + 1))
        if not text or ("130X" not in text and "合約負債" not in text
                        and "資產總" not in text):
            continue
        inv, cl, cl_found = None, 0.0, False
        for cells in _html_rows(text):
            if len(cells) < 3:
                continue
            label = cells[1].replace("　", "").replace(" ", "") if len(cells) > 1 else ""
            if cells[0].strip() == "130X" and inv is None:
                inv = num(cells[2])
            if label.startswith("合約負債") and "增加" not in label:
                v = num(cells[2])
                if v is not None:
                    cl += v
                    cl_found = True
        if inv is not None or cl_found or "資產總" in text:
            return {"inv": inv, "cl": cl if cl_found else None}
    return None


def _inst_day(day):
    """單日法人買賣超（張）：上市 T86＋上櫃 dailyTrade → {code:[外資,投信,自營]}。
    自營＝自行＋避險。非交易日/未發布回空 dict。"""
    out = {}
    try:
        data = fetch_json("https://www.twse.com.tw/rwd/zh/fund/T86"
                          f"?date={day:%Y%m%d}&selectType=ALLBUT0999&response=json",
                          timeout=40)
        if not _resp_date_ok(data, day):
            raise ValueError(f"T86 回應日期不符 {data.get('date')} != {day}")
        fields = data.get("fields") or []
        idx = {n: i for i, n in enumerate(fields)}
        def col(row, *names):
            for n in names:
                if n in idx:
                    return num(row[idx[n]])
            return None
        for row in data.get("data") or []:
            code = str(row[0]).strip()
            f = col(row, "外陸資買賣超股數(不含外資自營商)", "外資買賣超股數")
            t = col(row, "投信買賣超股數")
            d1 = col(row, "自營商買賣超股數(自行買賣)", "自營商買賣超股數")
            d2 = col(row, "自營商買賣超股數(避險)") or 0
            if f is None and t is None and d1 is None:
                continue
            lots = lambda v: int(round((v or 0) / 1000))
            out[code] = [lots(f), lots(t), lots((d1 or 0) + d2)]
    except Exception as e:
        print(f"[warn] 法人歷史 {day} 上市失敗：{e}", file=sys.stderr)
    try:
        data = fetch_json("https://www.tpex.org.tw/www/zh-tw/insti/dailyTrade"
                          f"?type=Daily&sect=EW&date={day:%Y/%m/%d}&response=json",
                          timeout=40)
        if not _resp_date_ok(data, day):
            raise ValueError(f"dailyTrade 回應日期不符 != {day}")
        tables = data.get("tables") or []
        for row in (tables[0].get("data") if tables else []) or []:
            if len(row) < 24:
                continue
            code = str(row[0]).strip()
            lots = lambda i: int(round((num(row[i]) or 0) / 1000))
            out[code] = [lots(10), lots(13), lots(16) + lots(19)]
    except Exception as e:
        print(f"[warn] 法人歷史 {day} 上櫃失敗：{e}", file=sys.stderr)
    return out


def _exdiv_events(data_date):
    """除權息事件累積 data/exdiv_history.json：上市 TWT49U 逐年回補（近 10 年，
    每輪只補缺年與當年），上櫃由除權息預告累積（calendar 來源）。
    回傳 {code: [[exDate, preClose, cashDiv], ...]}（只留含息事件）。"""
    store = load_json("exdiv_history.json", {})
    events = store.get("events") or {}
    years_done = set(store.get("yearsDone") or [])
    today = parse_iso_date(data_date) or datetime.now(TPE).date()
    for year in range(today.year - 9, today.year + 1):
        if year in years_done and year < today.year:
            continue
        try:
            data = fetch_json(
                "https://www.twse.com.tw/rwd/zh/exRight/TWT49U"
                f"?startDate={year}0101&endDate={year}1231&response=json", timeout=60)
            got = 0
            for row in data.get("data") or []:
                if len(row) < 7 or "息" not in str(row[6]):
                    continue
                m = re.match(r"(\d+)年(\d+)月(\d+)日", str(row[0]))
                if not m:
                    continue
                ex = f"{int(m.group(1)) + 1911}-{int(m.group(2)):02d}-{int(m.group(3)):02d}"
                code = str(row[1]).strip()
                pre, val = num(row[3]), num(row[5])
                if not pre:
                    continue
                lst = events.setdefault(code, [])
                if not any(e[0] == ex for e in lst):
                    lst.append([ex, pre, val])
                    got += 1
            if year < today.year:
                years_done.add(year)
            print(f"[ok] 除權息事件 {year} 新增 {got} 筆")
        except Exception as e:
            print(f"[warn] 除權息事件 {year} 失敗：{e}", file=sys.stderr)
        _time.sleep(1)
    # 上櫃：除權息預告（已除息者累積；preClose 以歷史收盤前一日補，見填息計算）
    try:
        rows = fetch_json("https://www.tpex.org.tw/openapi/v1/tpex_exright_prepost",
                          timeout=40)
        for r in rows:
            if "息" not in str(r.get("ExRrightsExDividend") or ""):
                continue
            ex = roc_date_to_iso(r.get("ExRrightsExDividendDate"))
            code = str(r.get("SecuritiesCompanyCode") or "").strip()
            cash = num(r.get("CashDividend"))
            if not ex or not code or not cash:
                continue
            lst = events.setdefault(code, [])
            if not any(e[0] == ex for e in lst):
                lst.append([ex, None, cash])
    except Exception as e:
        print(f"[warn] 上櫃除權息預告累積失敗：{e}", file=sys.stderr)
    for code in events:
        events[code] = sorted(events[code])[-60:]
    store.update({"events": events, "yearsDone": sorted(years_done)})
    save_json_compact("exdiv_history.json", store)
    return events


def _fill_from_closes(events_code, closes, today):
    """每年最後一次除息的填息天數：[[year, exDate, cash, days|null], ...] 近10年。"""
    out = []
    for ex, pre, cash in events_code or []:
        if ex > today.isoformat():
            continue
        if pre is None:
            prev = [c for dt, c in closes if dt < ex]
            pre = prev[-1] if prev else None
        if not pre:
            continue
        if not any(abs((parse_iso_date(dt) - parse_iso_date(ex)).days) <= 10
                   for dt, _c in closes):
            continue
        days, n = None, 0
        for dt, c in closes:
            if dt < ex:
                continue
            n += 1
            if c >= pre:
                days = n
                break
            if n >= 250:
                break
        out.append([int(ex[:4]), ex, cash, days])
    by_year = {}
    for r in out:
        by_year[r[0]] = r
    return [by_year[y] for y in sorted(by_year)][-10:]


def fetch_fin_charts(stocks, history, data_date):
    """彙整個股財務圖表資料 data/fin_charts.json（個股頁圖表用）。
    EPS/三率由季報累計差分；ROE/ROA＝單季淨利年化÷權益（資產）；
    存貨/合約負債逐檔輪替回補近 8 季；月營收近 12 月；
    法人每日買賣超回補近 60 交易日（data/inst_history.json 累積）；
    填息天數＝除息日起收盤價回到除息前收盤的交易日數，未填標 null。"""
    from concurrent.futures import ThreadPoolExecutor
    qcache = load_json("quarterly_history.json", {})
    quarters = _quarter_list(data_date, count=25)  # 新→舊，含差分用前一季
    qkeys = [f"{ry + 1911}Q{ss}" for ry, ss in quarters]
    show_q = list(reversed(qkeys[:24]))  # 舊→新 24 季（年顯示近6年、季顯示近8季）
    # 資產負債彙總（assets/equity）補進季報快取
    for (ry, ss), key in zip(quarters[:24], qkeys[:24]):
        entries = qcache.setdefault(key, {})
        have = sum(1 for v in entries.values() if v.get("liab") is not None)
        if have >= 500:
            continue
        for typek in ("sii", "otc"):
            try:
                for code, bs in _mops_bs_summary(ry, ss, typek).items():
                    entries.setdefault(code, {}).update(bs)
                print(f"[ok] 資產負債彙總 {key} {typek}")
            except Exception as e:
                print(f"[warn] 資產負債彙總 {key} {typek} 失敗：{e}", file=sys.stderr)
            _time.sleep(1)
    # 現金流量彙總（ocf/icf/fcf 累計）補進季報快取
    for (ry, ss), key in zip(quarters[:24], qkeys[:24]):
        entries = qcache.setdefault(key, {})
        have = sum(1 for v in entries.values() if v.get("ocf") is not None)
        if have >= 500:
            continue
        for typek in ("sii", "otc"):
            try:
                for code, cfv in _mops_cf_summary(ry, ss, typek).items():
                    entries.setdefault(code, {}).update(cfv)
                print(f"[ok] 現金流量彙總 {key} {typek}")
            except Exception as e:
                print(f"[warn] 現金流量彙總 {key} {typek} 失敗：{e}", file=sys.stderr)
            _time.sleep(1)
    save_json_compact("quarterly_history.json", qcache)
    # 存貨/合約負債逐檔輪替（近 8 季，成交值優先，每輪上限）
    todo = []
    bs_quarters = [(ry, ss, key) for (ry, ss), key in zip(quarters[:24], qkeys[:24])
                   if ss == 4 or key in qkeys[:8]]  # 近8季＋歷年年末（年顯示用）
    today_bs = parse_iso_date(data_date) or datetime.now(TPE).date()
    for qi, (ry, ss, key) in enumerate(bs_quarters):
        entries = qcache.setdefault(key, {})
        for code, s in stocks.items():
            if is_etf_code(code):
                continue
            e = entries.get(code) or {}
            stale_empty = (e.get("inv") is None and e.get("cl") is None
                           and e.get("bsAt")
                           and (today_bs - parse_iso_date(e["bsAt"])).days > 30)
            if "inv" not in e or "cl" not in e or stale_empty:
                todo.append((key, code, ry + 1911, ss, qi))
    # 近季優先（季顯示先補齊），同季成交值大優先
    todo.sort(key=lambda t: (t[4], -(stocks[t[1]].get("turnoverValue") or 0)))
    todo = [t[:4] for t in todo]
    cap = _cap("FIN_BS_CAP", 300, 2500)
    todo = todo[:cap]
    if todo:
        from concurrent.futures import as_completed as _ac
        got = 0
        deadline = _time.time() + _cap("FIN_BS_SECONDS", 120, 900)
        with ThreadPoolExecutor(max_workers=int(os.environ.get("FIN_BS_WORKERS", "12"))) as ex:
            futs = {ex.submit(_mops_bs_stock, code, yy, ss): (key, code)
                    for key, code, yy, ss in todo}
            for fut in _ac(futs):
                key, code = futs[fut]
                try:
                    r = fut.result()
                except Exception:
                    r = None
                ent = qcache[key].setdefault(code, {})
                if r:
                    ent["inv"] = r.get("inv")
                    ent["cl"] = r.get("cl")
                    ent.pop("bsAt", None)
                    got += 1
                else:
                    # 查不到/無此科目標記日期，30 天後才重試，不每輪重抓
                    ent.setdefault("inv", None)
                    ent.setdefault("cl", None)
                    ent["bsAt"] = today_bs.isoformat()
                if got % 200 == 0:
                    save_json_compact("quarterly_history.json", qcache)
                if _time.time() > deadline:
                    ex.shutdown(wait=False, cancel_futures=True)
                    break
        print(f"[ok] 存貨/合約負債逐檔補抓 {got}/{len(todo)}")
    qcache = {k: qcache[k] for k in sorted(qcache)[-26:]}
    save_json_compact("quarterly_history.json", qcache)

    def single(code, key):
        """單季數值（累計差分）；key 如 2026Q3。"""
        cur = (qcache.get(key) or {}).get(code)
        if not cur:
            return None
        y, ss = int(key[:4]), int(key[-1])
        if ss == 1:
            return cur
        prev = (qcache.get(f"{y}Q{ss - 1}") or {}).get(code)
        if not prev:
            return None
        return {k: (cur[k] - prev[k] if None not in (cur.get(k), prev.get(k)) else None)
                for k in ("rev", "gross", "op", "net", "eps", "ocf", "icf", "fcf")}

    # 月營收近 60 月（歷年單月營收疊圖用）；缺月輪替回補
    rcache = load_json("revenue_history.json", {})
    if rcache:
        ly, lm = map(int, sorted(rcache)[-1].split("-"))
        want_m, yy, mm = [], ly, lm
        for _ in range(60):
            want_m.append((yy, mm))
            mm -= 1
            if mm == 0:
                yy, mm = yy - 1, 12
        miss = [(yy, mm) for yy, mm in want_m
                if len(rcache.get(f"{yy}-{mm:02d}") or {}) < 500]
        miss = miss[:_cap("REV_HIST_CAP", 1, 6)]
        for yy, mm in miss:
            merged = dict(rcache.get(f"{yy}-{mm:02d}") or {})
            for typek in ("sii", "otc"):
                for suffix in (0, 1):
                    try:
                        merged.update(_mops_revenue_month(yy - 1911, mm, typek, suffix))
                    except Exception as e:
                        print(f"[warn] 月營收回補 {yy}-{mm:02d} {typek}_{suffix} 失敗：{e}",
                              file=sys.stderr)
                    _time.sleep(1)
            if merged:
                rcache[f"{yy}-{mm:02d}"] = merged
                print(f"[ok] 月營收回補 {yy}-{mm:02d} {len(merged)} 檔")
        rcache = {k: rcache[k] for k in sorted(rcache)[-62:]}
        save_json_compact("revenue_history.json", rcache)
    months = sorted(rcache)[-60:]
    # 法人每日買賣超近 60 交易日
    istore = load_json("inst_history.json", {})
    idates = istore.get("dates") or []
    iseries = istore.get("series") or {}
    today = parse_iso_date(data_date) or datetime.now(TPE).date()
    want, d = [], today
    while len(want) < 70 and (today - d).days < 130:
        if d.weekday() < 5:
            want.append(d)
        d -= timedelta(days=1)
    # 最近 3 個交易日每輪重抓覆寫：法人歷史可能先抓到未定版數字
    # （例：達欣工 2535 12/21 外資歷史 283 張、定版 35,587 張），
    # 只補缺日會把未定版永久留在圖表/同業近五日，與個股最新欄位不一致。
    refresh = want[:3]
    missing = [day for day in want if day.isoformat() not in idates]
    missing = refresh + [day for day in missing if day not in refresh]
    missing = missing[:_cap("INST_HIST_CAP", 3, 25) + len(refresh)]
    if missing:
        with ThreadPoolExecutor(max_workers=4) as ex:
            for day, rows in zip(missing, ex.map(_inst_day, missing)):
                if len(rows) < 300:
                    continue  # 非交易日/未發布不記，避免假日期
                iso = day.isoformat()
                idates.append(iso)
                for code, v in rows.items():
                    iseries.setdefault(code, {})[iso] = v
                print(f"[ok] 法人買賣超歷史 {iso} {len(rows)} 檔", flush=True)
                save_json_compact("inst_history.json",
                                  {"dates": sorted(set(idates))[-60:],
                                   "series": iseries})
    idates = sorted(set(idates))[-60:]
    keep = set(idates)
    iseries = {c: {k: v for k, v in m.items() if k in keep}
               for c, m in iseries.items()}
    save_json_compact("inst_history.json", {"dates": idates, "series": iseries})
    # 填息天數（近 10 年）：逐檔 10 年收盤計算，快取於 exdiv_history.json
    # fill/fillFetched，每輪輪替補缺/過期（>45 天或有新除息事件）者。
    events = _exdiv_events(data_date)
    store = load_json("exdiv_history.json", {})
    fill_cache = store.get("fill") or {}
    fill_fetched = store.get("fillFetched") or {}
    def _fill_stale(code):
        ev = [e for e in events.get(code) or [] if e[0] <= today.isoformat()]
        if not ev:
            return False
        got = fill_fetched.get(code)
        if not got or code not in fill_cache:
            return True
        if ev[-1][0] > got:  # 新除息事件在上次計算之後
            return True
        return (today - parse_iso_date(got)).days > 45
    # 除息事件：上市證交所除權息表、上櫃櫃買除權息預告累積（官方）；
    # 無事件者不推估。填息收盤價用站上累積的官方歷史日線計算。
    todo_fill = [c for c in stocks if _fill_stale(c)]
    todo_fill.sort(key=lambda c: -(stocks[c].get("turnoverValue") or 0))
    todo_fill = todo_fill[:_cap("FILL_CAP", 60, 1500)]
    if todo_fill:
        def _one_fill(code):
            closes = [(r["date"], r["close"])
                      for r in (history.get(code) or []) if r.get("close")]
            rows = _fill_from_closes(events.get(code), closes, today)
            # 與既有快取合併：舊年度填息結果保留，新算年度覆蓋
            merged = {r[0]: r for r in fill_cache.get(code) or []}
            for r in rows:
                merged[r[0]] = r
            return code, [merged[y] for y in sorted(merged)][-10:]
        got_fill = 0
        from concurrent.futures import as_completed as _ac
        with ThreadPoolExecutor(max_workers=8) as ex:
            _fill_deadline = _time.time() + _cap("FILL_SECONDS", 120, 1800)
            for fut in _ac([ex.submit(_one_fill, c) for c in todo_fill]):
                if _time.time() > _fill_deadline:
                    print("[warn] 填息天數補算達本輪時間上限，其餘下輪續補", file=sys.stderr)
                    ex.shutdown(wait=False, cancel_futures=True)
                    break
                try:
                    code, rows = fut.result()
                except Exception:
                    continue
                fill_cache[code] = rows
                fill_fetched[code] = today.isoformat()
                got_fill += 1
        store.update({"fill": fill_cache, "fillFetched": fill_fetched})
        save_json_compact("exdiv_history.json", store)
        print(f"[ok] 填息天數補算（官方歷史收盤） {got_fill}/{len(todo_fill)} 檔，"
              f"快取共 {len(fill_cache)} 檔")
    def fill_days(code):
        if code in fill_cache:
            return fill_cache[code][-10:]
        rows = history.get(code) or []
        closes = [(r["date"], r["close"]) for r in rows if r.get("close")]
        return _fill_from_closes(events.get(code), closes, today)

    out_stocks = {}
    for code, s in stocks.items():
        eps, gm, om, nm, roe, roa, inv, cl = [], [], [], [], [], [], [], []
        ocf, icf, debt_r, curr_r = [], [], [], []
        for key in show_q:
            q = single(code, key)
            ent = (qcache.get(key) or {}).get(code) or {}
            def margin(k):
                return round(q[k] / q["rev"] * 100, 2) if q and q.get(k) is not None and q.get("rev") else None
            eps.append(round(q["eps"], 2) if q and q.get("eps") is not None else None)
            gm.append(margin("gross")); om.append(margin("op")); nm.append(margin("net"))
            net_q = q.get("net") if q else None
            roe.append(round(net_q * 4 / ent["equity"] * 100, 2)
                       if net_q is not None and ent.get("equity") else None)
            roa.append(round(net_q * 4 / ent["assets"] * 100, 2)
                       if net_q is not None and ent.get("assets") else None)
            inv.append(round(ent["inv"] / 100000, 2) if ent.get("inv") is not None else None)
            cl.append(round(ent["cl"] / 100000, 2) if ent.get("cl") is not None else None)
            ocf.append(round(q["ocf"] / 100000, 2) if q and q.get("ocf") is not None else None)
            icf.append(round(q["icf"] / 100000, 2) if q and q.get("icf") is not None else None)
            debt_r.append(round(ent["liab"] / ent["assets"] * 100, 2)
                          if ent.get("liab") is not None and ent.get("assets") else None)
            curr_r.append(round(ent["ca"] / ent["cliab"], 2)
                          if ent.get("ca") is not None and ent.get("cliab") else None)
        rev = []
        for mk in months:
            e = (rcache.get(mk) or {}).get(code) or {}
            rev.append([round(e["rev"] / 100000, 2) if e.get("rev") is not None else None,
                        e.get("yoy"), e.get("mom"), e.get("cumYoy")])
        for i in range(1, len(rev)):  # 月增率缺值以營收序列計算
            if rev[i][2] is None and rev[i][0] is not None and rev[i-1][0]:
                rev[i][2] = round((rev[i][0] / rev[i-1][0] - 1) * 100, 2)
        imap = iseries.get(code) or {}
        inst = [imap.get(dt) for dt in idates]
        eps = split_adjust_eps_series(code, show_q, eps)
        entry = {"eps": eps, "gm": gm, "om": om, "nm": nm, "roe": roe,
                 "roa": roa, "inv": inv, "cl": cl, "rev": rev,
                 "ocf": ocf, "icf": icf, "debtR": debt_r, "currR": curr_r,
                 "inst": inst, "fill": fill_days(code)}
        if any(v is not None for v in eps + gm) or any(r[0] is not None for r in rev) \
                or any(inst) or entry["fill"]:
            out_stocks[code] = entry
    save_json_compact("fin_charts.json", {
        "splitAdj": 1,
        "splitApplied": {c: [e[0] for e in evs]
                         for c, evs in get_split_adj().items()},
        "updated": today.isoformat(), "quarters": show_q, "months": months,
        "instDates": idates, "stocks": out_stocks})
    cov = {k: sum(1 for e in out_stocks.values()
                  if any(v is not None for v in e[k])) for k in
           ("eps", "gm", "roe", "inv", "cl")}
    print(f"[ok] 財務圖表資料 {len(out_stocks)} 檔，覆蓋 {cov}，"
          f"法人 {len(idates)} 日")


def fetch_etf_profile(stocks):
    """ETF 基本資料（追蹤指數/類型）＋預估淨值折溢價。
    上市：證交所 OpenAPI t187ap47_L 基金基本資料彙總表；
    淨值：證交所 MIS all_etf.txt（msgArray：a代號 e市價 f預估淨值 g折溢價 i日期 j時間）。
    欄位對不上就留空，前端誠實標示，不編數字。"""
    try:
        rows = fetch_json("https://openapi.twse.com.tw/v1/opendata/t187ap47_L")
        n = 0
        for r in rows if isinstance(rows, list) else []:
            if not isinstance(r, dict):
                continue
            code = str(r.get("基金代號") or r.get("證券代號") or r.get("Code") or "").strip()
            s = stocks.get(code)
            if not s:
                continue
            for k, v in r.items():
                if v in (None, "", "-"):
                    continue
                if "追蹤指數" in k or "標的指數" in k:
                    s["etfIndex"] = str(v).strip()
                elif k in ("基金類型", "ETF類型", "類型"):
                    s["etfType"] = str(v).strip()
            if s.get("etfIndex"):
                n += 1
        print(f"[ok] ETF追蹤指數 {n} 檔")
    except Exception as e:
        print(f"[warn] ETF基本資料失敗：{e}", file=sys.stderr)
    try:
        raw = fetch_text("https://mis.twse.com.tw/stock/data/all_etf.txt")
        data = json.loads(raw)
        arr = data.get("msgArray") if isinstance(data, dict) else data
        n = 0
        for r in arr if isinstance(arr, list) else []:
            if not isinstance(r, dict):
                continue
            code = str(r.get("a") or "").strip()
            s = stocks.get(code)
            if not s:
                continue
            nav, prem = num(r.get("f")), num(r.get("g"))
            if nav:
                s["etfNav"] = round(nav, 4)
                if prem is None and num(r.get("e")):
                    prem = (num(r.get("e")) / nav - 1) * 100
                if prem is not None:
                    s["etfPremium"] = round(prem, 2)
                s["etfNavDate"] = _resp_date(r.get("i"))
                n += 1
        print(f"[ok] ETF預估淨值折溢價 {n} 檔")
    except Exception as e:
        print(f"[warn] ETF預估淨值失敗：{e}", file=sys.stderr)

INST_FIELDS = ("foreignNet", "trustNet", "dealerNet", "dealerHedgeNet", "instNet", "instDate")

def apply_inst_net_5d(stocks):
    """三大法人近5日買超（張）：法人歷史近5個交易日合計，自營含避險。
    最新一日以個股 instNet/instDate 覆寫歷史同日值（快速通道剛公布時歷史檔還沒進）。
    不足5個交易日資料者留空，不以少天數冒充近5日。"""
    store = load_json("inst_history.json", {})
    series = store.get("series") or {}
    applied = 0
    for code, s in stocks.items():
        vals = {}
        for day, v in (series.get(code) or {}).items():
            if isinstance(v, list):
                nums = [x for x in v if isinstance(x, (int, float))]
                if nums:
                    vals[day] = sum(nums)
        if s.get("instDate") and isinstance(s.get("instNet"), (int, float)):
            vals[s["instDate"]] = s["instNet"]
        days = sorted(vals)[-5:]
        if len(days) == 5:
            s["instNet5d"] = int(round(sum(vals[d] for d in days)))
            s["instNet5dDate"] = days[-1]
            applied += 1
        else:
            s["instNet5d"] = None
            s["instNet5dDate"] = days[-1] if days else None
    print(f"[ok] 三大法人近5日買超 {applied} 檔")
    return applied

def apply_triple_buy(stocks):
    """連三買：近3個交易日主力/外資/投信每日皆買超（>0）分類。
    主力歷史來自 CMoney mainforceoverbuy 近10日（mainHist，快取累積）；
    外資/投信來自 inst_history，最新日以個股欄位覆寫。
    三方日期必須一致（同3個交易日），缺任一日不判定、不冒充。
    分類：三方共振（主力+外資+投信）／主力+外資／主力+投信；僅主力不列。"""
    store = load_json("inst_history.json", {})
    series = store.get("series") or {}
    counts = {}
    for code, s in stocks.items():
        s["tripleBuyCat"] = None
        if is_etf_code(code):
            continue
        mh = {d: v for d, v in (s.get("mainHist") or [])
              if isinstance(v, (int, float))}
        if len(mh) < 3:
            continue
        days = sorted(mh)[-3:]
        if not all(mh[d] > 0 for d in days):
            continue
        hist = series.get(code) or {}
        def _inst(idx, field):
            vals = {}
            for d in days:
                v = hist.get(d)
                if isinstance(v, list) and len(v) > idx and isinstance(v[idx], (int, float)):
                    vals[d] = v[idx]
            if s.get("instDate") in days and isinstance(s.get(field), (int, float)):
                vals[s["instDate"]] = s[field]
            return len(vals) == 3 and all(vals[d] > 0 for d in days)
        f, t = _inst(0, "foreignNet"), _inst(1, "trustNet")
        cat = ("三方共振" if f and t else "主力+外資" if f
               else "主力+投信" if t else None)
        if cat:
            s["tripleBuyCat"] = cat
            s["tripleBuyDate"] = days[-1]
            s["mainBuy3"] = [mh[d] for d in days]
            counts[cat] = counts.get(cat, 0) + 1
    print(f"[ok] 連三買 {counts}")
    return counts

def apply_buy_streaks(stocks):
    """自訂連買天數（Chia 2026-12-25）：主力/外資/投信各自連續買超天數，
    供選股器勾選＋天數 1-10 日自由組合。
    主力用 mainHist（近10日，連買上限以 10 計）；外資/投信用 inst_history
    （近60日）並以個股最新欄位覆寫最新日。連買須連到各自最新資料日
    （主力=brokerDate、法人=instDate），最新日非買超或缺資料一律 0/None，
    不拿舊連買冒充今日。缺任一交易日資料即中斷連買。"""
    store = load_json("inst_history.json", {})
    series = store.get("series") or {}
    idates = sorted(store.get("dates") or [])
    applied = 0
    for code, s in stocks.items():
        for k in ("mainStreak", "foreignStreak", "trustStreak",
                  "mainStreakDate", "foreignStreakDate", "trustStreakDate"):
            s[k] = None
        if is_etf_code(code):
            continue
        # 主力：mainHist 由新到舊數連續 >0，須連到 brokerDate
        mh = {d: v for d, v in (s.get("mainHist") or [])
              if isinstance(v, (int, float))}
        if mh and s.get("brokerDate") and max(mh) == s["brokerDate"]:
            streak = 0
            for d in sorted(mh, reverse=True):
                if mh[d] > 0:
                    streak += 1
                else:
                    break
            s["mainStreak"] = streak
            s["mainStreakDate"] = s["brokerDate"]
        # 外資/投信：依 inst_history 交易日曆由新到舊，缺日中斷
        hist = series.get(code) or {}
        for idx, field, key, dkey in ((0, "foreignNet", "foreignStreak", "foreignStreakDate"),
                                      (1, "trustNet", "trustStreak", "trustStreakDate")):
            if not s.get("instDate"):
                continue
            vals = {}
            for d in idates:
                v = hist.get(d)
                if isinstance(v, list) and len(v) > idx and isinstance(v[idx], (int, float)):
                    vals[d] = v[idx]
            if isinstance(s.get(field), (int, float)):
                vals[s["instDate"]] = s[field]
            if s["instDate"] not in vals:
                continue
            cal = [d for d in idates if d <= s["instDate"]]
            if not cal or cal[-1] != s["instDate"]:
                cal.append(s["instDate"])
            streak = 0
            for d in reversed(cal):
                if vals.get(d, 0) > 0:
                    streak += 1
                else:
                    break
            s[key] = streak
            s[dkey] = s["instDate"]
        if any(isinstance(s.get(k), int) for k in
               ("mainStreak", "foreignStreak", "trustStreak")):
            applied += 1
    print(f"[ok] 連買天數 {applied} 檔")
    return applied


def apply_revenue_new_high(stocks):
    """月營收是否創近5年新高：最新月營收大於此前59個月全部月份。
    月營收歷史快取涵蓋近60個月；不足12個月資料者留空不判定。"""
    cache = load_json("revenue_history.json", {})
    months = sorted(cache)[-60:]
    applied = highs = 0
    for code, s in stocks.items():
        revs = []
        for m in months:
            entry = (cache.get(m) or {}).get(code)
            rev = entry.get("rev") if isinstance(entry, dict) else entry
            if isinstance(rev, (int, float)):
                revs.append(rev)
        if len(revs) >= 12:
            s["revenueNewHigh"] = revs[-1] > max(revs[:-1])
            applied += 1
            highs += 1 if s["revenueNewHigh"] else 0
        else:
            s["revenueNewHigh"] = None
    print(f"[ok] 月營收近5年新高判定 {applied} 檔，其中創新高 {highs} 檔")
    return applied

def main_inst():
    """法人快速通道（15:00-15:55 每5分鐘）：只更新三大法人金額與個股法人欄位。
    根因修復：原每5分鐘排程跑的是完整管線（分點續抓上限20分鐘＋多個回補步驟，
    commit 在最後），且 concurrency 串行排隊，法人公布了也要等整輪跑完才進站。
    本模式讀既有 data/*.json 只改法人欄位，公布即進；無變化不寫檔、不 commit。"""
    store = load_json("stocks.json", {})
    rows = store.get("stocks") or []
    if not rows:
        print("inst 模式：stocks.json 無資料，略過", file=sys.stderr)
        return 1
    stocks = {s["code"]: s for s in rows}
    meta = store.get("meta") or {}
    data_date = max(meta.get("dataDate") or "", datetime.now(TPE).strftime("%Y-%m-%d"))
    extra_fields = ("instNet5d", "instNet5dDate", "revenueNewHigh", "tripleBuyCat", "tripleBuyDate",
                    "mainStreak", "foreignStreak", "trustStreak",
                    "mainStreakDate", "foreignStreakDate", "trustStreakDate")
    before = {c: tuple(s.get(k) for k in INST_FIELDS + extra_fields)
              for c, s in stocks.items()}
    for name, fn in [("三大法人（上市）", lambda: fetch_institutional(stocks, data_date)),
                     ("三大法人（上櫃）", lambda: fetch_tpex_institutional(stocks, data_date))]:
        try:
            fn(); print(f"[ok] {name}")
        except Exception as e:
            print(f"[warn] {name} 失敗：{e}", file=sys.stderr)
    # 日期只進不退：抓到較舊日期不得覆蓋較新法人欄位
    for c, s in stocks.items():
        old = before[c]
        if old[5] and (not s.get("instDate") or s["instDate"] < old[5]):
            for k, v in zip(INST_FIELDS, old):
                s[k] = v
    # 營收動能策略欄位：法人近5日買超＋月營收近5年新高，隨法人公布即更新
    apply_inst_net_5d(stocks)
    apply_triple_buy(stocks)
    apply_buy_streaks(stocks)
    apply_revenue_new_high(stocks)
    changed = sum(1 for c, s in stocks.items()
                  if tuple(s.get(k) for k in INST_FIELDS + extra_fields) != before[c])
    flows, flows_date = [], None
    try:
        flows, flows_date = fetch_institutional_amount(data_date)
        print(f"[ok] 法人金額 {flows_date}")
    except Exception as e:
        print(f"[warn] 法人金額失敗：{e}", file=sys.stderr)
    market = load_json("market.json", {})
    flows_changed = bool(flows and flows_date and flows_date >= (market.get("institutionalDate") or "")
                         and (flows != market.get("institutional")
                              or flows_date != market.get("institutionalDate")))
    if not changed and not flows_changed:
        print("inst 模式：法人無新資料，不寫檔")
        return 0
    now = datetime.now(TPE).strftime("%Y-%m-%d %H:%M") + " (Asia/Taipei)"
    meta["pipelineVersion"] = PIPELINE_VERSION
    meta["instDate"] = max((s["instDate"] for s in stocks.values() if s.get("instDate")), default=None)
    meta["instDateMin"] = min((s["instDate"] for s in stocks.values() if s.get("instDate")), default=None)
    meta["updatedAt"] = now
    store["meta"] = meta
    save_json("stocks.json", store)
    if flows_changed:
        market["institutional"] = flows
        market["institutionalDate"] = flows_date
    if isinstance(market.get("meta"), dict):
        market["meta"]["instDate"] = meta["instDate"]
        market["meta"]["instDateMin"] = meta["instDateMin"]
        market["meta"]["updatedAt"] = now
    save_json("market.json", market)
    print(f"inst 模式完成：個股法人變更 {changed} 檔，金額日期 {flows_date if flows_changed else '未變'}")
    return 0


MARGIN_FIELDS = ("marginChange", "shortChange", "marginBalance",
                 "shortBalance", "shortMarginRatio", "marginDate")

def main_margin():
    """融資快速通道（交易日晚間每5分鐘）：只更新上市/上櫃融資融券欄位。
    根因（2026-12-30 Chia「更新時間可以提早嗎」）：上市融資20:42才公布、
    上櫃更晚，完整管線一輪35-60分鐘且concurrency排隊，融資要21:40-22:00
    才進站。本模式讀既有 stocks.json 只改融資欄位，上市/上櫃分開判斷、
    先公布先進站，未公布市場保留舊值與舊日期（不冒充當日）；官方未公布
    時抓到的是前一交易日、與既有相同，無變化不寫檔、不 commit，快速退出。"""
    store = load_json("stocks.json", {})
    rows = store.get("stocks") or []
    if not rows:
        print("margin 模式：stocks.json 無資料，略過", file=sys.stderr)
        return 1
    stocks = {s["code"]: s for s in rows}
    meta = store.get("meta") or {}
    data_date = max(meta.get("dataDate") or "", datetime.now(TPE).strftime("%Y-%m-%d"))
    before = {c: tuple(s.get(k) for k in MARGIN_FIELDS) for c, s in stocks.items()}
    for name, fn in [("融資融券（上市）", lambda: fetch_margin(stocks, data_date)),
                     ("融資融券（上櫃）", lambda: fetch_tpex_margin(stocks, data_date))]:
        try:
            fn(); print(f"[ok] {name}")
        except Exception as e:
            print(f"[warn] {name} 失敗：{e}", file=sys.stderr)
    # 日期只進不退：抓到較舊日期（官方未公布退前日）不得覆蓋較新融資欄位
    for c, s in stocks.items():
        old = before[c]
        if old[5] and (not s.get("marginDate") or s["marginDate"] < old[5]):
            for k, v in zip(MARGIN_FIELDS, old):
                s[k] = v
    changed = sum(1 for c, s in stocks.items()
                  if tuple(s.get(k) for k in MARGIN_FIELDS) != before[c])
    if not changed:
        print("margin 模式：融資無新資料（官方尚未公布或已是最新），不寫檔")
        return 0
    now = datetime.now(TPE).strftime("%Y-%m-%d %H:%M") + " (Asia/Taipei)"
    meta["pipelineVersion"] = PIPELINE_VERSION
    meta["marginDate"] = max((s["marginDate"] for s in stocks.values()
                              if s.get("marginDate")), default=None)
    meta["marginDateMin"] = min((s["marginDate"] for s in stocks.values()
                                 if s.get("marginDate")), default=None)
    meta["marginDateTwse"] = max((s["marginDate"] for s in stocks.values()
                                  if s.get("marginDate") and s.get("market") == "上市"), default=None)
    meta["marginDateTpex"] = max((s["marginDate"] for s in stocks.values()
                                  if s.get("marginDate") and s.get("market") == "上櫃"), default=None)
    meta["updatedAt"] = now
    store["meta"] = meta
    save_json("stocks.json", store)
    print(f"margin 模式完成：融資變更 {changed} 檔，"
          f"上市融資日 {meta['marginDateTwse']}、上櫃融資日 {meta['marginDateTpex']}")
    return 0


def main_holders():
    """集保大戶持股比快速通道（週五晚/週末）：只更新集保欄位。

    根因（2026-12-31 Chia 截圖「還沒更新」）：集保股權分散表每週一期、
    資料日為當週最後交易日（本週 12/31 封關），官方通常週五晚或週六
    才公布；完整管線排程只有週一至五，週六公布的新一期要等週一早上
    才進站，400張週增排行整個週末停在上一期。本模式讀既有 stocks.json
    只抓集保分散表：官方未公布（資料日未前進）快速退出不寫檔；公布後
    更新大戶欄位、存快照、重算週增/月增比較，約1-2分鐘 commit。
    日期只進不退，舊期不得覆蓋新期。"""
    store = load_json("stocks.json", {})
    rows = store.get("stocks") or []
    if not rows:
        print("holders 模式：stocks.json 無資料，略過", file=sys.stderr)
        return 1
    stocks = {s["code"]: s for s in rows}
    meta = store.get("meta") or {}
    old_date = max((s["holderDate"] for s in stocks.values()
                    if s.get("holderDate")), default=None)
    try:
        entries = parse_tdcc_csv(_tdcc_text())
    except Exception as e:
        print(f"[warn] 集保股權分散表失敗：{e}", file=sys.stderr)
        return 1
    new_date = max((e["holderDate"] for e in entries.values()
                    if e.get("holderDate")), default=None)
    if not new_date or (old_date and new_date <= old_date):
        print(f"holders 模式：集保最新一期 {new_date}（站上 {old_date}），"
              "官方尚未公布新一期，不寫檔")
        return 0
    changed = 0
    for code, entry in entries.items():
        if code in stocks and entry.get("holderDate") == new_date:
            stocks[code].update(entry)
            changed += 1
    history = load_json("holdings_history.json", {})
    record_holdings_snapshot(stocks, history, meta.get("dataDate") or new_date)
    save_json_compact("holdings_history.json", history)
    apply_holdings_comparison(stocks, history)
    meta["pipelineVersion"] = PIPELINE_VERSION
    meta["holderDate"] = new_date
    meta["updatedAt"] = (datetime.now(TPE).strftime("%Y-%m-%d %H:%M")
                         + " (Asia/Taipei)")
    store["meta"] = meta
    save_json("stocks.json", store)
    print(f"holders 模式完成：集保新一期 {new_date}，更新 {changed} 檔"
          f"（上一期 {old_date}）")
    return 0


def main():
    stocks = {}
    errors = []
    data_date = datetime.now(TPE).strftime("%Y-%m-%d")
    market_dates = {}  # 上市/上櫃各自實際價格日期（公布不同步時分開標示）

    steps = [
        ("上市個股", lambda: fetch_twse_stocks(stocks)),
        ("上櫃個股", lambda: fetch_tpex_stocks(stocks)),
        ("本益比/殖利率", lambda: fetch_valuation(stocks)),
        ("股利分派", lambda: fetch_dividends(stocks)),
        ("三大法人（上市）", lambda: fetch_institutional(stocks, data_date)),
        ("三大法人（上櫃）", lambda: fetch_tpex_institutional(stocks, data_date)),
        ("融資融券", lambda: fetch_margin(stocks, data_date)),
        ("外資持股比（上市）", lambda: fetch_foreign_holding_twse(stocks)),
        ("外資持股比（上櫃）", lambda: fetch_foreign_holding_tpex(stocks)),
        ("集保大戶持股比（週）", lambda: fetch_tdcc_holders(stocks)),
        ("月營收", lambda: fetch_monthly_revenue(stocks)),
    ]
    for name, fn in steps:
        try:
            result = fn()
            if name in ("上市個股", "上櫃個股") and result:
                market_dates[name] = result
                # data_date 取兩市場較新者；落後市場個股以 priceDate 標實際日期，
                # 後續法人/融資候選日由新往舊找，不會漏抓新日。第一個成功市場
                # 先定基準，避免盤前把「今天」誤當資料日。
                data_date = max(market_dates.values())
            print(f"[ok] {name}")
        except Exception as e:  # 單一來源失敗不中斷
            errors.append(f"{name}: {e}")
            print(f"[warn] {name} 失敗：{e}", file=sys.stderr)

    if not stocks:
        print("所有個股來源皆失敗，保留既有 data/*.json 不覆蓋。", file=sys.stderr)
        return 1
    # 防回退/防殘缺發布：資料日倒退、未來日期、或宇宙檔數驟減（單一市場
    # 來源失敗只剩半邊）時整輪不發布，保留站上既有完整資料等下一輪重抓。
    # 回傳非 0 讓 workflow 停在 commit 前，半成品不會進站。
    _prev = load_json("stocks.json", {})
    _prev_meta = _prev.get("meta") or {}
    _prev_count = len(_prev.get("stocks") or [])
    _today = datetime.now(TPE).strftime("%Y-%m-%d")
    if not parse_iso_date(data_date) or data_date > _today:
        print(f"資料日期異常（{data_date}，今天 {_today}），保留既有資料不覆蓋。",
              file=sys.stderr)
        return 1
    if (not _prev_meta.get("sample") and _prev_meta.get("dataDate")
            and data_date < _prev_meta["dataDate"]):
        print(f"資料日期倒退（本輪 {data_date} < 站上 {_prev_meta['dataDate']}），"
              "保留既有資料不覆蓋。", file=sys.stderr)
        return 1
    if (not _prev_meta.get("sample") and _prev_count > 1000
            and len(stocks) < _prev_count * 0.8):
        print(f"個股宇宙驟減（本輪 {len(stocks)} 檔 < 站上 {_prev_count} 檔的 80%），"
              "疑單一市場來源失敗，保留既有資料不覆蓋。", file=sys.stderr)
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
    try:
        backfill_foreign_prev_day(holdings_history, data_date)
    except Exception as e:
        errors.append(f"外資持股比前一交易日回補: {e}")
        print(f"[warn] 外資持股比前一交易日回補失敗：{e}", file=sys.stderr)
    try:
        backfill_foreign_weekly_series(holdings_history, data_date)
    except Exception as e:
        errors.append(f"外資每週序列回補: {e}")
        print(f"[warn] 外資每週序列回補失敗：{e}", file=sys.stderr)
    try:
        backfill_foreign_prev_week(holdings_history, data_date)
    except Exception as e:  # 回補失敗不中斷，週比較改靠快照累積
        errors.append(f"外資持股比上週回補: {e}")
        print(f"[warn] 外資持股比上週回補失敗：{e}", file=sys.stderr)
    save_json_compact("holdings_history.json", holdings_history)

    # 全自動欄位：發行股數/借券賣/上櫃融資融券/季財報/月營收歷史
    for name, fn in [
        ("發行股數", lambda: fetch_shares_tdcc(stocks)),
        ("借券賣", lambda: fetch_sbl(stocks, data_date)),
        ("融資融券（上櫃）", lambda: fetch_tpex_margin(stocks, data_date)),
        ("季財報", lambda: fetch_quarterly(stocks, data_date)),
        ("月營收歷史", lambda: fetch_revenue_history(stocks, data_date)),
        ("歷年股利", lambda: fetch_dividend_history(stocks, data_date)),
        ("ETF追蹤指數/淨值折溢價", lambda: fetch_etf_profile(stocks)),
    ]:
        try:
            fn()
        except Exception as e:
            errors.append(f"{name}: {e}")
            print(f"[warn] {name} 失敗：{e}", file=sys.stderr)

    carry_forward_previous(stocks, data_date)
    merge_fundamentals(stocks)
    apply_holdings_comparison(stocks, holdings_history)
    history = load_json("history.json", {})
    try:
        backfill_price_history(stocks, history, data_date, max_fetch=_cap("PRICE_HIST_DAYS", 3, 90))
    except Exception as e:
        errors.append(f"歷史K回補: {e}")
        print(f"[warn] 歷史K回補失敗：{e}", file=sys.stderr)
    compute_indicators(stocks, history, data_date)
    apply_ytd_return(stocks, history, data_date)
    save_json_compact("history.json", history)
    export_kline(history)
    try:
        fetch_fin_charts(stocks, history, data_date)
    except Exception as e:
        errors.append(f"財務圖表資料: {e}")
        print(f"[warn] 財務圖表資料失敗：{e}", file=sys.stderr)
    export_holdings_monthly(holdings_history, data_date, stocks)
    try:
        fetch_broker_candidates(stocks, data_date, cap=int(os.environ.get("BRANCH_CAP","2200")), history=history)
    except Exception as e:
        errors.append(f"分點主力/家數差: {e}")
        print(f"[warn] 分點主力/家數差失敗：{e}", file=sys.stderr)
    # 主動ETF每日持股增減（ETF主動出擊策略；失敗不中斷，欄位留空）
    active_etf_coverage = None
    try:
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        from fetch_active_etf import apply_active_etf
        active_etf_coverage = apply_active_etf(stocks, data_date)
    except Exception as e:
        errors.append(f"主動ETF持股: {e}")
        print(f"[warn] 主動ETF持股失敗：{e}", file=sys.stderr)
    branch_history = load_json("branch_history.json", {})
    branch_coverage = apply_branch_fields(stocks, branch_history, data_date)
    branch_coverage["source"] = "CMoney主力/家數差＋MoneyDJ分點榜（全市場續抓）" if branch_coverage["covered"] else None
    save_json_compact("branch_history.json", branch_history)
    # 營收動能策略欄位：法人近5日買超＋月營收近5年新高
    apply_inst_net_5d(stocks)
    triple_counts = apply_triple_buy(stocks)
    streak_applied = apply_buy_streaks(stocks)
    apply_revenue_new_high(stocks)
    # 存檔前尾段重抓：上市融資/借券前段抓取時 TWSE 可能尚未公布而退前日，
    # 管線跑到尾段來源多半已公布，落後就各重抓一次再 audit/存檔。
    refetch_lagging_margin_sbl(stocks, data_date, errors)
    data_audit = audit_chip_data(stocks, data_date)

    for s in stocks.values():
        if is_etf_code(s["code"]):
            s["isEtf"] = True
            s["industry"] = "ETF"
        s.pop("_revMonth", None)
        s.pop("_revYM", None)
        s.setdefault("industry", None)

    meta = {
        "pipelineVersion": PIPELINE_VERSION,
        "dataDate": data_date,
        # 今年以來報酬基準（hz）：基準年/基準日/涵蓋，欄位沒進站可從 meta 看出
        "ytdYear": int(data_date[:4]),
        "ytdBaseDate": max((s["ytdBaseDate"] for s in stocks.values()
                            if s.get("ytdBaseDate")), default=None),
        "ytdCoverage": sum(1 for s in stocks.values()
                           if s.get("ytdReturnPct") is not None),
        "twseDate": market_dates.get("上市個股"),
        "tpexDate": market_dates.get("上櫃個股"),
        "valuationDate": max((s["valuationDate"] for s in stocks.values()
                              if s.get("valuationDate")), default=None),
        "marginDate": max((s["marginDate"] for s in stocks.values()
                           if s.get("marginDate")), default=None),
        "marginDateMin": min((s["marginDate"] for s in stocks.values()
                              if s.get("marginDate")), default=None),
        # 上市/上櫃融資公布時間不同（2026-12-30 上市20:42才公布、上櫃更晚），分開標日期
        "marginDateTwse": max((s["marginDate"] for s in stocks.values()
                               if s.get("marginDate") and s.get("market") == "上市"), default=None),
        "marginDateTpex": max((s["marginDate"] for s in stocks.values()
                               if s.get("marginDate") and s.get("market") == "上櫃"), default=None),
        "sblDate": max((s["sblDate"] for s in stocks.values()
                        if s.get("sblDate")), default=None),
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
        # 每日/每週統計涵蓋（go/gl）：欄位沒進站要能從 meta 直接看出
        "holdingsDailyCoverage": {
            "foreignDay": sum(1 for s in stocks.values()
                              if s.get("foreignHoldingDayChangePp") is not None),
            "foreignDayPrevDate": max(
                (s["foreignHoldingDayPrevDate"] for s in stocks.values()
                 if s.get("foreignHoldingDayPrevDate")), default=None),
        },
        "holdingsWeeklyCoverage": {
            "foreignWeek": sum(1 for s in stocks.values()
                               if s.get("foreignHoldingWeekChangePp") is not None),
            "bigHolder400Week": sum(1 for s in stocks.values()
                                    if s.get("bigHolder400WeekChangePp") is not None),
            "foreignWeekPrevDate": max(
                (s["foreignHoldingWeekPrevDate"] for s in stocks.values()
                 if s.get("foreignHoldingWeekPrevDate")), default=None),
            "holderWeekPrevDate": max(
                (s["holderWeekPrevDate"] for s in stocks.values()
                 if s.get("holderWeekPrevDate")), default=None),
        },
        # 買賣家數差覆蓋範圍（無公開自動來源，僅手動維護個股；前端據此誠實標示）
        "branchCoverage": branch_coverage,
        "activeEtfCoverage": active_etf_coverage,
        # 連買/連三買涵蓋（gg：欄位沒進站要能從 meta 直接看出，不再靠猜）
        "streakCoverage": {
            "applied": streak_applied,
            "mainHist": sum(1 for s in stocks.values() if s.get("mainHist")),
            "mainStreak": sum(1 for s in stocks.values()
                              if isinstance(s.get("mainStreak"), int)),
            "foreignStreak": sum(1 for s in stocks.values()
                                 if isinstance(s.get("foreignStreak"), int)),
            "trustStreak": sum(1 for s in stocks.values()
                               if isinstance(s.get("trustStreak"), int)),
            "tripleBuy": triple_counts,
        },
        "dataAudit": data_audit,
        "instDate": max((s["instDate"] for s in stocks.values() if s.get("instDate")), default=None),
        "instDateMin": min((s["instDate"] for s in stocks.values() if s.get("instDate")), default=None),
        # 空白欄位盤點（個股）：每輪自動統計，缺口靠回補排程逐步補齊；
        # pe/股息等真無資料（虧損/未配息）維持空白誠實標示，不推估
        "blankCoverage": {
            k: sum(1 for s in stocks.values()
                   if not is_etf_code(s["code"]) and s.get(k) is not None)
            for k in ("foreignHoldingRatio", "bigHolder400Ratio", "bigHolder400PrevRatio",
                      "foreignNet", "marginBalance", "sblNet", "industry",
                      "epsQuarter", "grossMargin", "dividendCashAnnual", "pe",
                      "sharesOutstanding", "turnoverRate")
        },
    }
    try:
        update_margin_history(stocks, data_date)
    except Exception as e:
        print(f"[warn] 融資融券合計歷史失敗：{e}", file=sys.stderr)
    apply_split_adjustment(stocks)
    save_json("stocks.json", {"meta": meta,
                              "stocks": sorted(stocks.values(), key=lambda x: x["code"])})

    # 市場總覽
    indices, flows, flows_date = [], [], None
    for name, fn in [("指數", lambda: fetch_indices(data_date)), ("法人金額", lambda: fetch_institutional_amount(data_date))]:
        try:
            if name == "指數":
                indices = fn()
            else:
                flows, flows_date = fn()
            print(f"[ok] {name}")
        except Exception as e:
            errors.append(f"{name}: {e}")
            print(f"[warn] {name} 失敗：{e}", file=sys.stderr)

    # 漲跌家數只算個股（ETF 補齊後 300+ 檔會灌水家數）
    _eq = [s for s in stocks.values() if not is_etf_code(s["code"])]
    up = sum(1 for s in _eq if (s.get("changePct") or 0) > 0)
    down = sum(1 for s in _eq if (s.get("changePct") or 0) < 0)
    flat = len(_eq) - up - down
    breadth = {
        "up": up, "down": down, "flat": flat,
        "limitUp": sum(1 for s in _eq if (s.get("changePct") or 0) >= 9.5),
        "limitDown": sum(1 for s in _eq if (s.get("changePct") or 0) <= -9.5),
    }
    # 產業熱力圖：以個股產業別彙總（無產業別者歸「其他」）
    ind = {}
    for s in stocks.values():
        if is_etf_code(s["code"]):
            continue  # 產業熱力圖只算個股，ETF 另以搜尋/自選使用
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

    # 加權指數歷史序列：證交所歷史回補＋逐日累積，圖直接有線
    market = load_json("market.json", {})
    series = [p for p in market.get("taiexSeries", []) if not market.get("meta", {}).get("sample")]
    if len(series) < 520:  # 一年顯示 260 日＋MA240 前置 239 日
        try:
            hist_series = fetch_taiex_history(data_date)
            merged = {p["date"]: p for p in hist_series}
            for p in series:
                merged.setdefault(p["date"], {}).update(
                    {k: v for k, v in p.items() if v is not None})
                merged[p["date"]]["date"] = p["date"]
            series = [merged[k] for k in sorted(merged)]
            print(f"[ok] 加權指數歷史回補 {len(hist_series)} 日")
        except Exception as e:
            errors.append(f"指數歷史回補: {e}")
    if not flows and market.get("institutional"):
        flows = market["institutional"]
        flows_date = market.get("institutionalDate") or (market.get("meta") or {}).get("dataDate")
        print(f"[ok] 三大法人金額沿用最近一筆 {flows_date}")
    taiex = next((i for i in indices if i["name"] == "加權指數"), None)
    if taiex and taiex.get("value") is not None:
        if not series or series[-1]["date"] != data_date:
            series.append({"date": data_date, "close": taiex["value"]})
        else:
            series[-1]["close"] = taiex["value"]
    save_json("market.json", {
        "meta": meta, "indices": indices, "taiexSeries": series[-560:],
        "institutional": flows, "institutionalDate": flows_date,
        "breadth": breadth, "industries": industries[:24],
    })
    print(f"完成：{len(stocks)} 檔，資料日期 {data_date}，來源警告 {len(errors)} 項")
    return 0


if __name__ == "__main__":
    print(f"[pipeline] fetch_data {PIPELINE_VERSION} mode={FETCH_MODE}")
    sys.exit(main_inst() if INST_MODE else main_margin() if MARGIN_MODE
             else main_holders() if HOLDERS_MODE else main())
