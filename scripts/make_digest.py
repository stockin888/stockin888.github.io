#!/usr/bin/env python3
"""每日彙整：產生 data/digest.json（GitHub Actions 每日台灣時間 20:00 執行）。

內容：
  0. 《籌碼放大鏡》版式文章（article）：標題「MMDD籌碼放大鏡」＋一句話
     標題、開頭總結、四段盤勢（台股大盤／台指期與夜盤／外資、主力與
     內資籌碼動向／美股、全球宏觀經濟與利率消息，各帶數字小標、數據段
     與白話判讀）、今晚與明日三大觀察重點、三策略分組（熱門籌碼／轉折
     策略／營收成長+法人佈局，逐檔快照供前端籌碼白話分析）。
     依當日公開資料規則產生，不編造數字；新聞段只引用已抓到的標題。
  1. 今日盤勢彙總：由 data/market.json + data/stocks.json（15:45 盤後更新的結果）
     彙整指數、成交金額、漲跌家數、三大法人、融資融券合計、產業強弱、
     領漲／成交值／主力買超個股，並依當日資料規則產生「明日觀察」要點。
  2. 重要財經／產業新聞標題＋來源連結：抓公開 RSS（中央社、Yahoo股市、
     自由時報財經）與鉅亨網公開新聞 JSON，依關鍵字分為
     總經政策／AI半導體／台股市場／金融產業四類。
     每個來源獨立 try/except：失敗只記錄在 sources 狀態，不中斷產生，
     前端會誠實顯示哪些來源本次未取得。
  3. 歷史彙整保留最近 30 天（archive，只存盤勢摘要，不含新聞全文）。

只用 Python 標準函式庫。新聞只取標題與連結，不轉載內文。
離線測試：python3 scripts/make_digest.py --no-news（不抓新聞，只驗證彙總邏輯）。
"""
import json
import os
import re
import sys
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timezone, timedelta
from email.utils import parsedate_to_datetime

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
TPE = timezone(timedelta(hours=8))
UA = {"User-Agent": "Mozilla/5.0 (tidebot-public daily digest)"}
ARCHIVE_CAP = 30
NEWS_PER_CATEGORY = 8

# 新聞來源：公開 RSS / 公開 JSON。任一來源失效只影響該來源，前端會標示。
NEWS_SOURCES = [
    {"name": "中央社產經", "type": "rss",
     "url": "https://feeds.feedburner.com/rsscna/finance"},
    {"name": "中央社科技", "type": "rss",
     "url": "https://feeds.feedburner.com/rsscna/technology"},
    {"name": "Yahoo股市", "type": "rss",
     "url": "https://tw.stock.yahoo.com/rss?category=news"},
    {"name": "自由時報財經", "type": "rss",
     "url": "https://news.ltn.com.tw/rss/business.xml"},
    {"name": "鉅亨網台股", "type": "cnyes",
     "url": "https://api.cnyes.com/media/api/v1/newslist/category/tw_stock?page=1&limit=30"},
]

CATEGORIES = [
    ("總經政策", ["央行", "升息", "降息", "利率", "通膨", "CPI", "PPI", "GDP",
                  "聯準會", "Fed", "關稅", "匯率", "台幣", "美元", "景氣",
                  "出口", "外銷訂單", "失業", "油價", "國安基金", "金管會",
                  "政策", "預算", "稅", "貿易", "G20", "峰會"]),
    ("AI半導體", ["AI", "人工智慧", "半導體", "晶片", "台積電", "輝達", "NVIDIA",
                  "伺服器", "CoWoS", "先進封裝", "HBM", "記憶體", "DRAM",
                  "晶圓", "聯發科", "ASIC", "GPU", "資料中心", "機器人",
                  "光通訊", "CPO", "散熱", "PCB", "載板"]),
    ("金融產業", ["銀行", "金控", "保險", "證券", "投信", "ETF", "股利",
                  "配息", "壽險", "房貸", "信用卡", "金融股", "殖利率"]),
    ("台股市場", ["台股", "加權指數", "櫃買", "外資", "投信買", "法人", "漲停",
                  "跌停", "成交量", "融資", "融券", "期貨", "選擇權",
                  "除權息", "法說", "營收", "財報", "EPS", "目標價"]),
]
DEFAULT_CATEGORY = "台股市場"


def load_json(name, default):
    try:
        with open(os.path.join(DATA, name), encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default


def is_num(v):
    return isinstance(v, (int, float)) and v == v  # 排除 NaN


# ---------------- 盤勢彙總 ----------------

def summarize_market(market, stocks):
    meta = market.get("meta") or {}
    indices = market.get("indices") or []
    breadth = market.get("breadth") or {}
    flows = market.get("institutional") or []
    industries = [i for i in (market.get("industries") or [])
                  if is_num(i.get("changePct"))]
    industries_sorted = sorted(industries, key=lambda i: -i["changePct"])

    # 成交金額：優先指數卡中的「成交金額（上市）」，否則以個股成交值加總並註明
    turnover, turnover_note = None, None
    for idx in indices:
        if "成交金額" in str(idx.get("name", "")) and is_num(idx.get("value")):
            turnover, turnover_note = idx["value"], "上市成交金額"
            break
    if turnover is None and stocks:
        turnover = round(sum(s.get("turnoverValue") or 0 for s in stocks), 1)
        turnover_note = "上市＋上櫃個股成交值加總"

    # 融資融券合計（僅涵蓋有資料的個股，標示涵蓋檔數）
    margin_rows = [s for s in stocks if is_num(s.get("marginChange"))]
    margin = None
    if margin_rows:
        margin = {
            "covered": len(margin_rows),
            "marginChange": sum(s["marginChange"] for s in margin_rows),
            "shortChange": sum(s.get("shortChange") or 0 for s in margin_rows
                               if is_num(s.get("shortChange"))),
            "marginBalance": sum(s.get("marginBalance") or 0 for s in margin_rows
                                 if is_num(s.get("marginBalance"))),
            "shortBalance": sum(s.get("shortBalance") or 0 for s in margin_rows
                                if is_num(s.get("shortBalance"))),
        }

    def top_stocks(key, n=5, reverse=True):
        rows = [s for s in stocks if is_num(s.get(key))]
        rows.sort(key=lambda s: s[key], reverse=reverse)
        return [{"code": s["code"], "name": s.get("name", s["code"]),
                 "close": s.get("close"), "changePct": s.get("changePct"),
                 "turnoverValue": s.get("turnoverValue"),
                 "instNet": s.get("instNet")} for s in rows[:n]]

    summary = {
        "dataDate": meta.get("dataDate"),
        "sample": bool(meta.get("sample")),
        "indices": indices,
        "turnover": turnover,
        "turnoverNote": turnover_note,
        "breadth": breadth,
        "institutional": flows,
        "margin": margin,
        "sectorStrong": industries_sorted[:5],
        "sectorWeak": industries_sorted[-5:][::-1] if industries_sorted else [],
        "leadingByChange": top_stocks("changePct"),
        "leadingByTurnover": top_stocks("turnoverValue"),
        "leadingByInstBuy": top_stocks("instNet"),
        "stockCount": len(stocks),
    }
    # 彙整盤勢圖用當天 5 分鐘K：把同日期分時存進彙整，避免隔日被新分時覆蓋。
    intraday = load_json("taiex_intraday.json", {}) or {}
    if intraday.get("date") == summary.get("dataDate") \
            and isinstance(intraday.get("points"), list) \
            and len(intraday["points"]) >= 2:
        summary["taiexIntraday"] = {
            "date": intraday.get("date"),
            "prevClose": intraday.get("prevClose"),
            "points": intraday.get("points"),
            "updatedAt": intraday.get("updatedAt"),
        }
    summary["tomorrowWatch"] = tomorrow_watch(summary, stocks)
    summary["headline"] = headline(summary)
    return summary


def headline(summary):
    taiex = next((i for i in summary["indices"]
                  if "加權" in str(i.get("name", ""))), None)
    b = summary["breadth"]
    parts = []
    if taiex and is_num(taiex.get("value")):
        chg = taiex.get("change")
        arrow = "▲" if (chg or 0) > 0 else "▼" if (chg or 0) < 0 else "—"
        parts.append(f"加權指數 {taiex['value']:,.2f}（{arrow}{abs(chg):,.2f}）"
                     if is_num(chg) else f"加權指數 {taiex['value']:,.2f}")
    if b.get("up") is not None and b.get("down") is not None:
        parts.append(f"上漲 {b['up']} 檔／下跌 {b['down']} 檔")
    total_flow = next((f for f in summary["institutional"]
                       if f.get("name") == "合計"), None)
    if total_flow and is_num(total_flow.get("amount")):
        verb = "買超" if total_flow["amount"] >= 0 else "賣超"
        parts.append(f"三大法人{verb} {abs(total_flow['amount']):,.1f} 億元")
    return "；".join(parts) or "盤勢資料未提供"


def tomorrow_watch(summary, stocks):
    """依當日資料規則產生的明日觀察要點（非預測，僅整理當日訊號）。"""
    watch = []
    b = summary["breadth"]
    up, down = b.get("up"), b.get("down")
    if is_num(up) and is_num(down) and up + down > 0:
        ratio = up / (up + down)
        if ratio >= 0.75:
            watch.append(f"漲跌家數比偏多（上漲 {up}／下跌 {down}），"
                         "明日觀察強勢族群能否延續、追價力道是否降溫")
        elif ratio <= 0.25:
            watch.append(f"漲跌家數比偏空（上漲 {up}／下跌 {down}），"
                         "明日觀察賣壓是否收斂、權值股是否止穩")
        else:
            watch.append(f"漲跌家數接近（上漲 {up}／下跌 {down}），"
                         "盤面偏向個股表現，明日觀察資金集中族群")
    if is_num(b.get("limitUp")) and b["limitUp"] >= 20:
        watch.append(f"漲停家數 {b['limitUp']} 檔，短線情緒偏熱，"
                     "明日留意漲停股開盤承接與追高風險")
    if is_num(b.get("limitDown")) and b["limitDown"] >= 20:
        watch.append(f"跌停家數 {b['limitDown']} 檔，明日留意跌停股是否打開、"
                     "恐慌賣壓是否擴散")
    flows = {f.get("name"): f.get("amount") for f in summary["institutional"]}
    foreign, trust = flows.get("外資"), flows.get("投信")
    if is_num(foreign) and is_num(trust):
        if foreign > 0 and trust > 0:
            watch.append(f"外資買超 {foreign:,.1f} 億、投信買超 {trust:,.1f} 億，"
                         "法人同步站在買方，明日觀察是否續買")
        elif foreign < 0 and trust < 0:
            watch.append(f"外資賣超 {abs(foreign):,.1f} 億、投信賣超 {abs(trust):,.1f} 億，"
                         "法人同步調節，明日觀察賣壓是否減輕")
        elif foreign < 0 < trust:
            watch.append(f"外資賣超 {abs(foreign):,.1f} 億、投信買超 {trust:,.1f} 億，"
                         "內外資方向相反，明日觀察誰主導盤勢")
        elif trust < 0 < foreign:
            watch.append(f"外資買超 {foreign:,.1f} 億、投信賣超 {abs(trust):,.1f} 億，"
                         "法人看法分歧，明日觀察資金流向")
    margin = summary.get("margin")
    if margin and margin["marginChange"]:
        direction = "增加" if margin["marginChange"] > 0 else "減少"
        watch.append(f"融資{direction} {abs(margin['marginChange']):,} 張"
                     f"（涵蓋 {margin['covered']} 檔），"
                     + ("散戶追價進場，明日留意籌碼凌亂的震盪"
                        if margin["marginChange"] > 0
                        else "浮額退場，明日觀察籌碼沉澱後的承接"))
    if summary["sectorStrong"]:
        names = "、".join(i["name"] for i in summary["sectorStrong"][:3])
        watch.append(f"今日強勢產業：{names}，明日觀察是否續強或輪動")
    hot = [s for s in stocks if is_num(s.get("rsi")) and s["rsi"] >= 75]
    if len(hot) >= 10:
        watch.append(f"RSI 過熱（≥75）個股 {len(hot)} 檔，短線追高風險升高")
    if not watch:
        watch.append("當日資料不足以產生觀察要點，請以盤勢彙總與新聞為準")
    return watch


# ---------------- 新聞 ----------------

def fetch_url(url, timeout=20):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def parse_rss(raw, source_name):
    root = ET.fromstring(raw)
    items = []
    for item in root.iter("item"):
        title = (item.findtext("title") or "").strip()
        link = (item.findtext("link") or "").strip()
        if not title or not link.startswith("http"):
            continue
        published = None
        pub = item.findtext("pubDate")
        if pub:
            try:
                published = parsedate_to_datetime(pub).astimezone(TPE) \
                    .strftime("%Y-%m-%d %H:%M")
            except Exception:
                published = None
        items.append({"title": title, "link": link,
                      "source": source_name, "publishedAt": published})
    if not items:
        raise ValueError("RSS 無可用項目")
    return items


def parse_cnyes(raw, source_name):
    data = json.loads(raw.decode("utf-8", "replace"))
    items_raw = []
    if isinstance(data, dict):
        items_raw = data.get("items") or (data.get("data") or {}).get("items") or []
    items = []
    for it in items_raw:
        if not isinstance(it, dict):
            continue
        title = str(it.get("title") or "").strip()
        news_id = it.get("newsId") or it.get("id")
        if not title or not news_id:
            continue
        published = None
        ts = it.get("publishAt")
        if is_num(ts):
            published = datetime.fromtimestamp(ts, TPE).strftime("%Y-%m-%d %H:%M")
        items.append({"title": title,
                      "link": f"https://news.cnyes.com/news/id/{news_id}",
                      "source": source_name, "publishedAt": published})
    if not items:
        raise ValueError("鉅亨網 JSON 無可用項目")
    return items


def categorize(title):
    for category, keywords in CATEGORIES:
        if any(kw.lower() in title.lower() for kw in keywords):
            return category
    return DEFAULT_CATEGORY


def collect_news(no_news=False):
    """回傳 (依分類的新聞 dict, 各來源狀態 list)。單一來源失敗不中斷。"""
    by_category = {name: [] for name, _ in CATEGORIES}
    statuses, seen_titles = [], set()
    for src in NEWS_SOURCES:
        if no_news:
            statuses.append({"name": src["name"], "ok": False, "count": 0,
                             "note": "本次未抓取（範例／離線模式；正式站每日 20:00 自動抓取）"})
            continue
        try:
            raw = fetch_url(src["url"])
            items = (parse_cnyes(raw, src["name"]) if src["type"] == "cnyes"
                     else parse_rss(raw, src["name"]))
            added = 0
            for item in items:
                key = re.sub(r"\s+", "", item["title"])
                if key in seen_titles:
                    continue
                seen_titles.add(key)
                by_category[categorize(item["title"])].append(item)
                added += 1
            statuses.append({"name": src["name"], "ok": True, "count": added})
        except Exception as e:
            statuses.append({"name": src["name"], "ok": False, "count": 0,
                             "note": f"本次未取得（{type(e).__name__}）"})
            print(f"[warn] 新聞來源 {src['name']} 失敗：{e}", file=sys.stderr)
    for category in by_category:
        by_category[category] = by_category[category][:NEWS_PER_CATEGORY]
    return by_category, statuses



# ---------------- 籌碼放大鏡版式文章 ----------------
# 依當日公開資料規則產生（不使用 AI、不編造數字）：標題「MMDD籌碼放大鏡」
# ＋一句話標題、開頭總結、四段盤勢（各帶數字小標、數據段、白話判讀）、
# 今晚與明日三大觀察重點、三策略分組個股（快照欄位供前端籌碼白話分析）。
# 美股/全球段只引用已抓到的新聞標題；無新聞時誠實標示未取得。
# 主力（分點前15名）/家數差/集中度無自動來源，快照僅帶手動維護值。

SNAPSHOT_FIELDS = [
    "code", "name", "industry", "close", "changePct", "volume",
    "foreignNet", "trustNet", "dealerNet", "dealerHedgeNet", "instNet",
    "marginChange", "shortChange", "shortMarginRatio",
    "brokerMainNet", "brokerBuySellDiff", "brokerConcentration",
    "chipConcentration", "brokerDiffDate", "instDate", "marginDate",
    "sblNet", "sblDate", "turnoverRate",
    "brokerDiff5d", "brokerDiffDays", "brokerDate", "brokerSource",
    "foreignHoldingRatio", "foreignHoldingPrevRatio",
    "foreignHoldingChangePp", "bigHolder400Ratio",
    "bigHolder400PrevRatio", "bigHolder400ChangePp", "holderDate",
    "ma5", "ma20", "ma60", "ma240", "rsi", "rsi1", "rsi5", "prevVolume",
    "activeEtfBuyLots", "activeEtfAdjLots", "activeEtfDetail", "activeEtfDate",
]


def _idx(summary, keyword):
    return next((i for i in summary["indices"]
                 if keyword in str(i.get("name", ""))), None)


def _flow(summary, name):
    row = next((f for f in summary["institutional"]
                if f.get("name") == name), None)
    return row.get("amount") if row else None


def _pts(v):
    return f"{abs(v):,.0f}" if is_num(v) else "—"


def _yi(v):
    return f"{abs(v):,.1f}" if is_num(v) else "—"


def _buy_sell_word(v):
    if not is_num(v):
        return "資料未提供"
    return ("買超 " if v >= 0 else "賣超 ") + _yi(v) + " 億元"


def _divergence(summary):
    """指數方向 vs 外資/內資方向，回傳 (headline, intro 判讀句)。"""
    taiex = _idx(summary, "加權")
    chg = taiex.get("change") if taiex else None
    foreign, trust = _flow(summary, "外資"), _flow(summary, "投信")
    total = _flow(summary, "合計")
    if is_num(chg) and is_num(foreign):
        up = chg > 0
        if up and foreign < 0 and is_num(trust) and trust > 0:
            return (f"指數大漲 {_pts(chg)} 點，外資卻賣超 {_yi(foreign)} 億，"
                    f"投信買超 {_yi(trust)} 億撐盤",
                    "這就像一場派對，內資朋友已經衝進舞池跳舞，"
                    "外資大哥卻站在門口往外走——指數大漲、真正撐盤的"
                    "卻是內資，籌碼出現背離。漲勢能不能延續，要看外資"
                    "何時回頭、內資買盤能不能接力；狂歡中別忘了看溫度計。")
        if not up and chg < 0 and foreign > 0 and is_num(trust) and trust < 0:
            return (f"指數下跌 {_pts(chg)} 點，外資買超 {_yi(foreign)} 億，"
                    f"投信賣超 {_yi(trust)} 億殺盤",
                    "這就像下雨天外資撐著傘進場撿便宜，內資卻急著"
                    "往門外衝——指數下跌、殺盤的是內資，籌碼出現背離。"
                    "要看內資賣壓何時收斂、外資買盤能不能把地板撐住。")
        if up and foreign > 0:
            return (f"指數上漲 {_pts(chg)} 點，外資買超 {_yi(foreign)} 億，"
                    "法人站在買方",
                    "指數與外資方向一致，就像順風行船、帆跟槳一起出力，"
                    "法人站在買方，籌碼沒有明顯背離；接下來看量能"
                    "能不能跟上，不要只剩價格在跑。")
        if chg < 0 and foreign < 0:
            return (f"指數下跌 {_pts(chg)} 點，外資賣超 {_yi(foreign)} 億，"
                    "法人站在賣方",
                    "指數與外資方向一致，就像退潮時船跟水一起往外退，"
                    "法人站在賣方，賣壓還沒看到收斂訊號；先等賣壓"
                    "縮小，不要急著逆勢接刀。")
    if is_num(total):
        return (f"三大法人{_buy_sell_word(total)}",
                "法人合計方向如上，個股籌碼分歧時以策略分組逐檔判讀為準。")
    return ("盤勢資料未提供", "當日盤勢資料不足，以下僅整理已取得的數字。")


def _strategy_groups(stocks, data_date=None):
    """三策略分組（條件與前端預設策略一致），每組列前 10 檔快照。"""
    def num(s, k):
        return s.get(k) if is_num(s.get(k)) else None

    def hot(s):
        # Chia 原始定義（12/18 截圖 12 檔核對）：1天周轉率>10%＋1日RSI>70，
        # 含主力為負者（如彬台、華星光、中華資安），不以主力買超過濾。
        return (not str(s.get("code","")).startswith("00")
                and (num(s, "turnoverRate") or 0) > 10 and (num(s, "rsi1") or 0) > 70)

    def turn(s):
        # Chia 定義：1日RSI>65、近1天籌碼集中度>20%、最近1天內突破20日均線、只選所有股票
        return ((num(s, "rsi1") or 0) > 65
                and (num(s, "chipConcentration") or 0) > 20
                and s.get("breakMa20") is True)

    def rev_eps(s):
        # 與前端預設「超越大盤選股策略」一致（門檻為大盤平均預設值）
        return ((num(s, "revenueMonthYoY") or 0) > 0
                and (num(s, "revenueCumYoY") or 0) > 0
                and (num(s, "epsYoY") or 0) > 0
                and (num(s, "grossMargin") or 0) > 19.44
                and (num(s, "operatingMargin") or 0) > 12.99
                and (num(s, "netMargin") or 0) > 10.97
                and (num(s, "inventoryQoQ") or 0) > 0)

    def growth(s):
        return (is_num(s.get("rev3mAvg")) and is_num(s.get("rev12mAvg"))
                and s["rev3mAvg"] > s["rev12mAvg"]
                and (num(s, "epsYoY") or 0) > 100
                and s.get("threeRatesUp") is True
                and (num(s, "grossProfitYoY") or 0) > 0
                and (num(s, "grossProfitQoQ") or 0) > 0
                and (num(s, "rsi1") or 0) > 65)

    # 與前端 PRESETS 完全同順序、同名稱、同條件、同預設排序：
    # 轉折策略依家數差由小到大，其餘依主力買超由大到小（同 runScreen）。
    def by_main(s):
        v = num(s, "brokerMainNet")
        return (v is None, -(v or 0))

    def by_diff(s):
        v = num(s, "brokerBuySellDiff")
        return (v is None, v or 0)

    def etf_attack(s):
        # Chia 截圖定義：近1天主動ETF[26檔]買超超過400張
        return (num(s, "activeEtfBuyLots") or 0) > 400

    def by_etf(s):
        v = num(s, "activeEtfBuyLots")
        return (v is None, -(v or 0))

    def gm2q(s):
        return s.get("grossMarginUp2Q") is True

    def grow_type(s):
        q = s.get("revenueQuarters") or []
        return (len(q) >= 3 and all(is_num(x) for x in q[-3:])
                and q[-3] < q[-2] < q[-1]
                and (num(s, "revenueMonthYoY") or 0) > 0
                and s.get("grossMarginUp2Q") is True)

    # Chia 2026-12-20：三策略條件文字不顯示，彙整只留策略名＋檔數，
    # desc 留空避免條件說明再寫進 digest.json。
    defs = [
        ("熱門籌碼", "", hot, by_main),
        ("轉折策略", "", turn, by_diff),
        ("營收成長+法人佈局", "", growth, by_main),
        ("毛利率連續增加兩季", "毛利率連續增加兩季", gm2q, by_main),
        ("成長股類型", "近三季營收逐季上升＋近月營收年增＋毛利率連續兩季上揚",
         grow_type, by_main),
        ("超越大盤選股策略",
         "單月與累月營收年增率皆大於0%・2026Q3 EPS年增率大於0%・"
         "最新單季三率分別大於大盤平均（毛利19.44%、營益12.99%、淨利10.97%）・"
         "最新季度存貨季增率大於0%", rev_eps, by_main),
        ("ETF主動出擊",
         "近1天主動ETF[26檔]買超超過400張", etf_attack, by_etf),
    ]
    intros = {
        "熱門籌碼": "周轉率衝高、1日RSI轉強的股票，是今天盤面上"
                    "最熱鬧的攤位；逐檔看家數差與集中度，"
                    "分辨是真買盤還是短線沖浪。",
        "轉折策略": "RSI 轉強、籌碼集中、股價剛突破月線的股票，"
                    "像剛轉過彎的車隊；逐檔確認主力與外資"
                    "是不是站在同一邊。",
        "營收成長+法人佈局": "營收與毛利一起成長、法人又提前佈局的股票，"
                    "是基本面與籌碼面同時亮燈的名單；逐檔看"
                    "外資與大戶持股有沒有跟著增加。",
        "毛利率連續增加兩季": "毛利率連續兩季往上走的股票，代表產品組合"
                    "或定價能力正在改善；逐檔看主力與外資有沒有跟上。",
        "成長股類型": "近三季營收逐季上升、近月營收年增、毛利率連續兩季"
                    "上揚的股票，是成長動能延續中的名單；逐檔看籌碼方向。",
        "超越大盤選股策略": "營收、EPS 一起成長，三率又贏過大盤平均、"
                    "存貨還在增加備貨的股票，是基本面全面亮燈的名單；"
                    "逐檔看籌碼有沒有跟上基本面。",
        "ETF主動出擊": "近1天被主動ETF經理人合計買超超過400張的股票，"
                    "是經理人用真金白銀投票的名單；逐檔看買超來自哪幾檔ETF、"
                    "主力與外資有沒有站在同一邊。",
    }
    # Chia 2026-12-20：每日彙整策略股只留下同時符合三條件者——
    # 在20日均價以上、RSI>65、量能比前一日高。前一日量取自 kline.json
    # 最後一筆（通常落後 stocks 一天，正好是前一交易日）；若 kline 已含
    # 資料日當天，則取倒數第二筆。算不出前一日量者不留下（不猜）。
    kline = load_json("kline.json", {}) or {}
    k_dates = kline.get("dates") or []
    k_last = k_dates[-1] if k_dates else ""
    prev_vol = {}
    rsi5_map = {}
    for code, arr in (kline.get("series") or {}).items():
        closes = [k[3] for k in (arr or []) if k and is_num(k[3])]
        if len(closes) >= 6:
            gains = [max(b - a, 0) for a, b in zip(closes, closes[1:])]
            losses = [max(a - b, 0) for a, b in zip(closes, closes[1:])]
            ag, al = sum(gains[:5]) / 5, sum(losses[:5]) / 5
            for g_, l_ in zip(gains[5:], losses[5:]):
                ag, al = (ag * 4 + g_) / 5, (al * 4 + l_) / 5
            rsi5_map[code] = 100.0 if al == 0 and ag > 0 else 50.0 if al == 0 else round(100 - 100 / (1 + ag / al), 1)
        vols = [k[4] for k in (arr or []) if k and is_num(k[4])]
        if not vols:
            continue
        if data_date and k_last == data_date:
            if len(vols) >= 2:
                prev_vol[code] = vols[-2]
        elif k_last and (not data_date or k_last < data_date):
            prev_vol[code] = vols[-1]

    def signal_ok(s):
        # 股價>20日、RSI>65、量>前日（當天漲停量條件可省略）
        pv = s.get("prevVolume") if is_num(s.get("prevVolume")) else prev_vol.get(s.get("code"))
        limit_up = is_num(s.get("changePct")) and s["changePct"] >= 9.5
        return (is_num(s.get("close")) and is_num(s.get("ma20"))
                and s["close"] > s["ma20"]
                and is_num(s.get("rsi5") if is_num(s.get("rsi5")) else rsi5_map.get(s.get("code")))
                and (s["rsi5"] if is_num(s.get("rsi5")) else rsi5_map[s["code"]]) > 65
                and (limit_up or (is_num(s.get("volume")) and is_num(pv)
                                  and s["volume"] > pv)))

    # Chia 2026-12-21：全部策略挑出來不要有ETF（含ETF主動出擊的結果）
    stocks = [x for x in stocks
              if not (x.get("isEtf") or x.get("industry") == "ETF"
                      or str(x.get("code", "")).startswith("00"))]
    totals = {name: sum(1 for x in stocks if test(x))
              for name, _, test, _ in defs}
    _strategy_groups.totals = totals
    groups = []
    for name, desc, test, sort_key in defs:
        hits = sorted([s for s in stocks if test(s)], key=sort_key)
        kept = [s for s in hits if signal_ok(s)] if name in (
            "熱門籌碼", "轉折策略", "營收成長+法人佈局") else hits
        groups.append({
            "name": name, "desc": desc, "total": len(kept),
            "rawTotal": len(hits),
            "intro": intros.get(name, ""),
            "stocks": [{**{k: s.get(k) for k in SNAPSHOT_FIELDS},
                        "rsi5": (s.get("rsi5") if is_num(s.get("rsi5")) else rsi5_map.get(s.get("code"))),
                        "prevVolume": (s.get("prevVolume")
                                       if is_num(s.get("prevVolume"))
                                       else prev_vol.get(s.get("code")))}
                       for s in kept[:10]],
        })
    return groups


def _futures_night(date_str):
    """台指期夜盤最新價：讀 data/txf_intraday.json（fetch_futures.py 產生，
    與市場總覽台指期即時K線同一份資料）。僅接受夜盤且盤別日期不早於
    盤勢資料日期，避免拿舊夜盤冒充今晚。"""
    txf = load_json("txf_intraday.json", {}) or {}
    points = txf.get("points") or []
    if txf.get("session") != "夜盤" or not points:
        return None
    if str(txf.get("date") or "") < str(date_str or ""):
        return None
    last = points[-1]
    value = last.get("close")
    if not is_num(value):
        return None
    ref = txf.get("prevClose")
    change = value - ref if is_num(ref) else None
    return {
        "value": value,
        "change": change,
        "changePct": (change / ref * 100
                      if is_num(change) and is_num(ref) and ref else None),
        "prevClose": ref,
        "time": last.get("t"),
        "date": txf.get("date"),
        "updatedAt": txf.get("updatedAt"),
    }


def _taiex_structure(date_str):
    """加權指數當日開高低收/震盪/週線/月線：讀 market.json taiexSeries
    （官方盤後序列）。只取資料日期當天那一列，缺漏回 None 不推估。"""
    market = load_json("market.json", {}) or {}
    series = [r for r in (market.get("taiexSeries") or [])
              if is_num(r.get("close"))]
    if not series:
        return None
    idx = next((i for i, r in enumerate(series)
                if str(r.get("date")) == str(date_str)), None)
    if idx is None:
        return None
    row, prev = series[idx], series[idx - 1] if idx else None
    closes = [r["close"] for r in series[:idx + 1]]
    return {
        "open": row.get("open"), "high": row.get("high"),
        "low": row.get("low"), "close": row.get("close"),
        "prevClose": prev["close"] if prev else None,
        "swing": (row["high"] - row["low"]
                  if is_num(row.get("high")) and is_num(row.get("low"))
                  else None),
        "weekChange": (row["close"] - series[idx - 5]["close"]
                       if idx >= 5 else None),
        "ma20": (sum(closes[-20:]) / 20 if len(closes) >= 20 else None),
    }


def _txf_day(date_str):
    """台指期日盤收盤：讀 txf_history.json 當日列與前一列算漲跌。"""
    rows = [r for r in ((load_json("txf_history.json", {}) or {})
                        .get("rows") or []) if is_num(r.get("close"))]
    idx = next((i for i, r in enumerate(rows)
                if str(r.get("date")) == str(date_str)), None)
    if idx is None:
        return None
    row = rows[idx]
    prev = rows[idx - 1]["close"] if idx else None
    return {**row, "prevClose": prev,
            "change": row["close"] - prev if is_num(prev) else None}


def _macro_highlights(news):
    """從已抓到的新聞標題挑利率/央行/美股關鍵標題（只引用標題原文）。"""
    keys = ["日銀", "日本央行", "BOJ", "聯準會", "Fed", "升息", "降息",
            "四巫", "央行", "利率", "CPI", "PPI", "非農", "美股", "費半"]
    seen, hits = set(), []
    for cat in ("總經政策", "台股市場", "AI半導體", "金融產業"):
        for n in news.get(cat) or []:
            title = str(n.get("title") or "")
            if title and title not in seen and any(k in title for k in keys):
                seen.add(title)
                hits.append(n)
    # 升息/降息/央行決策類標題優先當焦點（範例：日銀升息壓軸）
    def score(n):
        t = str(n.get("title") or "")
        return (3 if any(k in t for k in ("升息", "降息")) else 0) + \
               (2 if any(k in t for k in ("日銀", "聯準會", "Fed", "四巫")) else 0) + \
               (1 if "央行" in t else 0)
    hits.sort(key=score, reverse=True)
    return hits


def _quad_witching(date_str):
    """四巫日：3/6/9/12 月第三個週五（美股期權結算）。當日或隔日凌晨
    巫婆時刻影響下一交易日，回傳說明句，否則 None。行事曆推算，不編造。"""
    try:
        from datetime import date as _date, timedelta
        y, m, d = (int(x) for x in str(date_str).split("-"))
        cur = _date(y, m, d)
    except Exception:
        return None
    for delta in (0, 1):
        day = cur + timedelta(days=delta)
        if day.month in (3, 6, 9, 12) and day.weekday() == 4 \
                and 15 <= day.day <= 21:
            when = "今晚" if delta == 0 else "明晚"
            return (f"{when}適逢美股四巫日（{day.month}/{day.day} 週五，"
                    "股指期貨/選擇權與個股期貨/選擇權同步結算），"
                    "台北時間約 22:30 起至隔日凌晨 04:00–05:00 巫婆時刻"
                    "波動放大，影響下一交易日台股開盤與費半走勢。")
    return None


def build_article(summary, stocks, news, sources, date_str):
    groups = _strategy_groups(stocks, summary.get("dataDate") or date_str)
    taiex, otc = _idx(summary, "加權"), _idx(summary, "櫃買")
    night = _futures_night(date_str) or _idx(summary, "台指期")
    summary["futuresNight"] = night
    b = summary["breadth"] or {}
    foreign, trust = _flow(summary, "外資"), _flow(summary, "投信")
    dealer, total = _flow(summary, "自營商"), _flow(summary, "合計")
    margin = summary.get("margin")
    headline, diverge = _divergence(summary)
    mmdd = date_str[5:].replace("-", "") if len(date_str) >= 10 else date_str

    # 開頭總結：照 Chia 範例寫法——戲劇化開場先講盤中劇情（開高低收/
    # 震盪幅度），再帶法人與國際標題焦點。數字只用抓到的資料，不編造事件；
    # 新聞只引用標題原文。
    chg0 = taiex.get("change") if taiex else None
    pct0 = (chg0 / (taiex["value"] - chg0) * 100
            if taiex and is_num(chg0) and is_num(taiex.get("value"))
            and taiex["value"] != chg0 else None)
    st = _taiex_structure(date_str)
    txf_day = _txf_day(date_str)
    macro_hits = _macro_highlights(news)
    turnover = summary.get("turnover")
    big_volume = is_num(turnover) and turnover >= 10000
    swing_day = bool(st and is_num(st.get("swing")) and st["swing"] >= 600)
    if swing_day and is_num(st.get("high")) and is_num(st.get("prevClose")):
        high_chg = st["high"] - st["prevClose"]
        low_chg = st["low"] - st["prevClose"] if is_num(st.get("low")) else None
        drama = (f"早盤衝高逾{high_chg:,.0f} 點挑戰 {st['high']:,.0f} 點，"
                 + ("隨後遇月線反壓與獲利了結賣壓"
                    if is_num(st.get("ma20")) and st["high"] > st["ma20"]
                    and taiex and is_num(taiex.get("value"))
                    and taiex["value"] < st["ma20"] else "隨後賣壓湧現")
                 + (f"爆出 {turnover / 10000:.2f} 兆元天量"
                    if big_volume else "")
                 + (f"、盤中一度{'翻黑至' if low_chg is not None and low_chg < 0 else '拉回至'} "
                    f"{st['low']:,.2f} 點" if is_num(st.get("low")) else "")
                 + (f"，高低震盪高達 {st['swing']:,.2f} 點" if is_num(st.get("swing")) else "")
                 + (f"，終場{'收漲' if is_num(chg0) and chg0 > 0 else '收跌' if is_num(chg0) and chg0 < 0 else '收'} "
                    f"{_pts(chg0)} 點（收 {taiex['value']:,.2f} 點）"
                    if taiex and is_num(taiex.get("value")) else ""))
        intro = f"今天的市場演了一齣「{drama}」的劇烈震盪秀！"
    else:
        if is_num(pct0) and pct0 >= 2:
            theme = "多頭大反攻"
        elif is_num(pct0) and pct0 >= 0.5:
            theme = "多頭穩步推進"
        elif is_num(pct0) and pct0 <= -2:
            theme = "空頭重擊"
        elif is_num(pct0) and pct0 <= -0.5:
            theme = "賣壓罩頂"
        else:
            theme = "多空拉鋸"
        if is_num(foreign) and is_num(trust) and foreign * trust < 0:
            theme += "＋內外資背離" if foreign < 0 else "＋法人看法分歧"
        elif is_num(total) and total > 0:
            theme += "＋法人站在買方"
        elif is_num(total) and total < 0:
            theme += "＋法人站在賣方"
        intro = f"今天的市場演了一齣「{theme}」的重頭戲！"
        if taiex and is_num(taiex.get("value")):
            intro += ("台股加權指數"
                      + (f"{'上漲' if is_num(chg0) and chg0 > 0 else '下跌' if is_num(chg0) and chg0 < 0 else '收'} "
                         f"{_pts(chg0)} 點（{pct0:+.2f}%）、" if is_num(pct0) else "")
                      + f"收在 {taiex['value']:,.2f} 點。")
    if big_volume and not swing_day:
        intro += f"成交金額爆量突破兆元、來到 {turnover:,.1f} 億元，換手相當激烈。"
    elif is_num(turnover) and not swing_day:
        intro += f"成交金額 {turnover:,.1f} 億元。"
    if is_num(foreign) and is_num(trust) and foreign > 0 and trust < 0:
        intro += (f"更關鍵的是，盤後籌碼揭曉大反轉：外資認錯回補"
                  f"大買 {_yi(foreign)} 億，投信小賣 {_yi(trust)} 億。")
    elif is_num(total):
        intro += (f"籌碼面三大法人合計{_buy_sell_word(total)}"
                  + (f"，其中外資{_buy_sell_word(foreign)}、投信{_buy_sell_word(trust)}"
                     if is_num(foreign) and is_num(trust) else "") + "。")
    if macro_hits:
        intro += f"國際面焦點落在「{macro_hits[0]['title']}」，接下來看今晚美股與台指期夜盤如何接招。"
    intro += diverge

    # 一、台股大盤
    strong = "、".join(i["name"] for i in summary["sectorStrong"][:3])
    weak = "、".join(i["name"] for i in summary["sectorWeak"][:3])
    leaders = "、".join(
        f"{x['name']}（{x['code']}）{x['changePct']:+.1f}%"
        for x in summary["leadingByChange"][:3]
        if is_num(x.get("changePct")))
    _tverb = ("狂飆" if is_num(pct0) and pct0 >= 2 else
              "上漲" if is_num(chg0) and chg0 > 0 else
              "重挫" if is_num(pct0) and pct0 <= -2 else
              "下跌" if is_num(chg0) and chg0 < 0 else "收")
    if swing_day and taiex and is_num(taiex.get("value")):
        taiex_sub = (f"早盤衝高後拉回、終場{'爆量' if big_volume else ''}"
                     f"{'收漲' if is_num(chg0) and chg0 > 0 else '收跌' if is_num(chg0) and chg0 < 0 else '收'} "
                     f"{_pts(chg0)} 點收 {taiex['value']:,.0f} 點")
    else:
        taiex_sub = (
            f"{_tverb} {_pts(chg0)} 點收 {taiex['value']:,.0f} 點"
            + (f"，上市櫃 {b['limitUp']} 檔亮燈漲停"
               if is_num(b.get("limitUp")) and b["limitUp"] >= 20 else
               f"，上市櫃 {b['limitDown']} 檔跌停"
               if is_num(b.get("limitDown")) and b["limitDown"] >= 20 else "")
            if taiex and is_num(taiex.get("value")) and is_num(chg0)
            else "指數資料未提供")
    taiex_paras = []
    md = date_str[5:].replace("-", "/") if len(date_str) >= 10 else date_str
    if taiex and is_num(taiex.get("value")):
        para = f"【今日收盤與盤勢結構（{md}）】"
        if st and is_num(st.get("open")):
            para += f"加權指數以 {st['open']:,.2f} 點開盤"
            if is_num(st.get("high")) and is_num(st.get("prevClose")):
                para += (f"，早盤一度{'大漲' if st['high'] - st['prevClose'] >= 500 else '衝高'} "
                         f"{st['high'] - st['prevClose']:+,.2f} 點、最高衝上 {st['high']:,.2f} 點")
            if is_num(st.get("low")):
                para += (f"；但隨後遇獲利了結賣壓，盤中一度"
                         f"{'急殺翻黑至' if is_num(st.get('prevClose')) and st['low'] < st['prevClose'] else '拉回至'} "
                         f"{st['low']:,.2f} 點")
            if is_num(st.get("swing")):
                para += f"（高低震盪高達 {st['swing']:,.2f} 點）"
            para += "，"
        para += (f"終場{'收漲' if is_num(chg0) and chg0 > 0 else '收跌' if is_num(chg0) and chg0 < 0 else '收'} "
                 + (f"{_pts(chg0)} 點（{pct0:+.2f}%）、" if is_num(pct0) else "")
                 + f"收在 {taiex['value']:,.2f} 點")
        if st and is_num(st.get("ma20")):
            para += (f"，{'站上' if taiex['value'] >= st['ma20'] else '仍在'}月線"
                     f"（20日均線 {st['ma20']:,.0f} 點）{'上方' if taiex['value'] >= st['ma20'] else '下方'}")
        para += "。"
        if b.get("up") is not None and b.get("down") is not None:
            para += (f"收盤時上漲 {b['up']} 家、下跌 {b['down']} 家"
                     + (f"，上市櫃合計 {b['limitUp']} 檔收漲停"
                        if is_num(b.get("limitUp")) and b["limitUp"] else "")
                     + (f"、{b['limitDown']} 檔收跌停"
                        if is_num(b.get("limitDown")) and b["limitDown"] else "")
                     + "。")
        taiex_paras.append(para)
        para2 = "【量能與權值表現】"
        if is_num(turnover):
            para2 += (f"今日成交金額 {turnover:,.1f} 億元"
                      + ("，爆量突破兆元、換手相當激烈" if big_volume else "") + "；")
        tsmc = next((x for x in stocks if x.get("code") == "2330"), None)
        if tsmc and is_num(tsmc.get("close")):
            para2 += (f"權王台積電（2330）"
                      + (f"盤中高 {tsmc['high']:,.0f} 元、"
                         if is_num(tsmc.get("high")) else "")
                      + f"收在 {tsmc['close']:,.0f} 元"
                      + (f"（{'上漲' if tsmc['changePct'] > 0 else '下跌'} "
                         f"{abs(tsmc['changePct']):.2f}%）"
                         if is_num(tsmc.get("changePct")) else "") + "。")
        if st and is_num(st.get("weekChange")):
            wk_base = (taiex["value"] - st["weekChange"]
                       if taiex and is_num(taiex.get("value")) else None)
            para2 += (f"綜觀本週，加權指數週線{'強彈' if st['weekChange'] >= 500 else '上漲' if st['weekChange'] > 0 else '下跌'} "
                      f"{abs(st['weekChange']):,.0f} 點"
                      + (f"（{st['weekChange'] / wk_base * 100:+.2f}%）"
                         if is_num(wk_base) and wk_base else "")
                      + ("，週線翻紅" if st["weekChange"] > 0 else "") + "。")
        limit_ups = sorted(
            (x for x in stocks if is_num(x.get("changePct"))
             and x["changePct"] >= 9.5),
            key=lambda x: -(x.get("turnoverValue") or 0))[:8]
        if limit_ups:
            para2 += ("【族群輪動】漲停亮燈以成交值計領先："
                      + "、".join(x["name"] for x in limit_ups)
                      + f" 等 {len([x for x in stocks if is_num(x.get('changePct')) and x['changePct'] >= 9.5])} 檔，"
                      "資金輪動快速、追價前先看隔日承接。")
        if strong:
            para2 += f"強勢產業以{strong}為主" + (f"，弱勢則是{weak}" if weak else "") + "。"
        if leaders:
            para2 += f"領漲個股：{leaders}。"
        if otc and is_num(otc.get("value")):
            para2 += (f"櫃買指數收 {otc['value']:,.2f} 點"
                      + (f"，{'上漲' if otc['change'] > 0 else '下跌'} {abs(otc['change']):,.2f} 點"
                         if is_num(otc.get("change")) else "") + "。")
        taiex_paras.append(para2)
    if not taiex_paras:
        taiex_paras.append("當日指數與產業資料未提供。")
    breadth_ratio = None
    if is_num(b.get("up")) and is_num(b.get("down")) and b["up"] + b["down"]:
        breadth_ratio = b["up"] / (b["up"] + b["down"])
    if swing_day:
        taiex_verdict = (
            f"今天的台股就像一場「早上一開門全軍興奮衝上 {st['high']:,.0f} 點山頭，"
            "結果才發現山上早有套牢賣壓等著，雙方在月線城門前激烈交戰，"
            f"盤中一度被打回 {st['low']:,.0f} 點"
            + ("，最後靠著權值股硬撐" if is_num(chg0) and chg0 > 0 else "")
            + (f"、爆出 {turnover:,.0f} 億元的換手巨量" if big_volume else "")
            + f"，才守住 {taiex['value']:,.0f} 點」——長上影線代表高檔賣壓不輕，"
            + (f"但本週週線大漲 {abs(st['weekChange']):,.0f} 點，"
               if is_num(st.get("weekChange")) and st["weekChange"] > 0 else "")
            + "接下來先看量能溫和整理、不要在急拉時過度追高。")
    else:
        taiex_verdict = (
            "今天的台股就像「躲在防空洞裡的部隊一聽到勝利號角，"
            "全軍一口氣衝出洞口」——漲跌家數明顯偏多，盤面不是只靠"
            "權值股撐，買盤有擴散。不過漲停家數多時短線情緒偏熱，"
            "接下來會遇到前波套牢籌碼的解套考驗，追高要留意隔日承接。"
            if breadth_ratio is not None and breadth_ratio >= 0.75 else
            "今天的台股就像「退潮的海灘，多數股票一起被水往外帶」——"
            "漲跌家數明顯偏空，賣壓擴散到多數個股。先看權值股能不能"
            "止穩、跌停家數能不能收斂，再談反彈。"
            if breadth_ratio is not None and breadth_ratio <= 0.25 else
            "今天的盤面像「各打各的巷戰」——漲跌家數接近，偏向個股"
            "表現，資金集中在哪個族群，比指數漲跌幾點更重要。")

    # 二、台指期與夜盤／盤後觀察（日盤收盤＋正逆價差＋夜盤最新價）
    basis = (txf_day["close"] - taiex["value"]
             if txf_day and taiex and is_num(taiex.get("value")) else None)
    if txf_day:
        futures_sub = (f"日盤收 {txf_day['close']:,.0f} 點"
                       + (f"{'上漲' if txf_day['change'] > 0 else '下跌'} {_pts(txf_day['change'])} 點"
                          if is_num(txf_day.get("change")) else "")
                       + (f"，期現貨維持{'正' if basis > 0 else '逆'}價差 {abs(basis):,.0f} 點"
                          if is_num(basis) else ""))
    elif night and is_num(night.get("value")):
        nchg0 = night.get("change")
        futures_sub = (f"台指期夜盤 {night['value']:,.0f} 點"
                       + (f"，{'漲' if nchg0 > 0 else '跌'} {_pts(nchg0)} 點"
                          if is_num(nchg0) else ""))
    else:
        futures_sub = "夜盤資料未提供"
    futures_paras = []
    if txf_day:
        para = f"【最新期貨日盤收盤數據（{md}）】臺指期終場收在 {txf_day['close']:,.0f} 點"
        if is_num(txf_day.get("change")):
            para += (f"，較前一交易日{'上漲' if txf_day['change'] > 0 else '下跌'} "
                     f"{_pts(txf_day['change'])} 點")
        if is_num(txf_day.get("high")) and is_num(txf_day.get("low")):
            para += f"，盤中高 {txf_day['high']:,.0f} 點、低 {txf_day['low']:,.0f} 點"
        if is_num(txf_day.get("volume")):
            para += f"，成交量 {txf_day['volume']:,} 口"
        para += "。"
        if is_num(basis) and taiex and is_num(taiex.get("value")):
            para += (f"與加權指數現貨收盤價（{taiex['value']:,.2f} 點）相比，"
                     f"臺指期維持約 {abs(basis):,.2f} 點的{'正' if basis > 0 else '逆'}價差，"
                     + ("顯示期貨市場氣氛仍比現貨略微偏多。" if basis > 0
                        else "顯示期貨市場氣氛比現貨保守。"))
        futures_paras.append(para)
    if night and is_num(night.get("value")):
        nchg = night.get("change")
        npct = night.get("changePct")
        futures_paras.append(
            "【夜盤最新】台指期夜盤"
            + (f" {night['time']}" if night.get("time") else "")
            + f" 報 {night['value']:,.0f} 點"
            + (f"，較日盤收盤{'上漲' if nchg > 0 else '下跌'} {_pts(nchg)} 點"
               + (f"（{npct:+.2f}%）" if is_num(npct) else "")
               if is_num(nchg) else "")
            + f"（夜盤日期 {night.get('date') or summary.get('dataDate') or '—'}"
            + (f"，資料時間 {night['updatedAt']}" if night.get("updatedAt") else "")
            + "）。")
        futures_verdict = (
            "台指期就像先幫隔日開盤鋪好紅毯，夜盤偏強代表開盤有機會"
            "延續買盤；但夜盤量能薄，紅毯走完還是要看現貨法人是否跟進，"
            "今晚最重要的關卡，就是觀察夜盤能不能扛住美股波動。"
            if is_num(nchg) and nchg > 0 else
            "夜盤偏弱就像隔日開盤先下毛毛雨，留意賣壓，"
            "現貨法人方向確認前不要急著接。"
            if is_num(nchg) and nchg < 0 else
            "夜盤方向不明，隔日以現貨開盤與法人動向為準。")
    else:
        if not futures_paras:
            futures_paras.append("本次彙整產生時尚無今晚夜盤資料（夜盤 15:00 開盤，"
                                 "或資料暫時未更新），本段不以推估數字替代；"
                                 "市場總覽台指期即時K線可看最新夜盤走勢。")
        futures_verdict = ("日盤期現貨價差如上，夜盤數字出來前不猜方向，"
                           "明日觀察重點改看法人與量能。")

    quad = _quad_witching(date_str)
    if quad:
        futures_paras.append("【今晚關卡】" + quad)

    # 三、外資、主力與內資籌碼動向
    chips_sub = ("「三大法人合計" + _buy_sell_word(total)
                 + (f"，外資{_buy_sell_word(foreign)}、投信{_buy_sell_word(trust)}"
                    if is_num(foreign) and is_num(trust) else "") + "」"
                 if is_num(total) else
                 "「" + headline + "」"
                 if is_num(foreign) or is_num(trust) else "法人資料未提供")
    chips_paras = []
    p = []
    if is_num(foreign):
        p.append(f"外資{_buy_sell_word(foreign)}")
    if is_num(trust):
        p.append(f"投信{_buy_sell_word(trust)}")
    if is_num(dealer):
        p.append(f"自營商{_buy_sell_word(dealer)}")
    if is_num(total):
        p.append(f"三大法人合計{_buy_sell_word(total)}")
    if p:
        chips_paras.append(f"【最新三大法人籌碼數據（{md} 盤後）】集中市場買賣超："
                           + "，".join(p) + "（上市金額）。")
    for label, key in (("外資", "foreignNet"), ("投信", "trustNet")):
        rows = sorted((x for x in stocks if is_num(x.get(key))
                       and not str(x.get("code", "")).startswith("00")),
                      key=lambda x: -x[key])[:5]
        rows = [x for x in rows if x[key] > 0]
        if rows:
            chips_paras.append(
                f"{label}買超前五（以張數計）："
                + "、".join(f"{x['name']}（{x['code']}）{x[key]:+,} 張"
                            for x in rows) + "。")
    etf_rows = [x for x in stocks if str(x.get("code", "")).startswith("00")
                and is_num(x.get("instNet"))]
    if etf_rows:
        etf_top = sorted(etf_rows, key=lambda x: -x["instNet"])[:1]
        etf_sell = sorted(etf_rows, key=lambda x: x["instNet"])[:1]
        chips_paras.append(
            "【ETF 籌碼動態】已抓到 ETF 中，三大法人合計買超最多："
            + "、".join(f"{x['name']}（{x['code']}，合計買超 {x['instNet']:+,} 張"
                        + (f"，其中外資{x['foreignNet']:+,} 張"
                           if is_num(x.get("foreignNet")) else "") + "）"
                        for x in etf_top)
            + (f"；賣超最多則為{etf_sell[0]['name']}（{etf_sell[0]['code']}，"
               f"合計賣超 {abs(etf_sell[0]['instNet']):,} 張）"
               if etf_sell and etf_sell[0]["instNet"] < 0 else "") + "。")
    if margin:
        chips_paras.append(
            f"融資{'增加' if margin['marginChange'] >= 0 else '減少'} "
            f"{abs(margin['marginChange']):,} 張"
            f"（餘額 {margin['marginBalance']:,} 張，涵蓋 {margin['covered']} 檔），"
            f"融券{'增加' if margin['shortChange'] >= 0 else '減少'} "
            f"{abs(margin['shortChange']):,} 張"
            f"（餘額 {margin['shortBalance']:,} 張）。")
    # 分點主力／家數差／借券賣：整批抓到的結果一併寫入文章（標實際日期）
    main_rows = [x for x in stocks if is_num(x.get("brokerMainNet"))]
    if main_rows:
        top_main = sorted(main_rows, key=lambda x: -x["brokerMainNet"])[:3]
        bdate = max(str(x.get("brokerDate") or "") for x in main_rows)
        chips_paras.append(
            "分點主力（買賣超前15名）買超領先："
            + "、".join(f"{x['name']}（{x['code']}）{x['brokerMainNet']:+,} 張"
                        for x in top_main)
            + f"（分點資料 {bdate or '—'}，涵蓋 {len(main_rows)} 檔）。")
    diff_rows = [x for x in stocks if is_num(x.get("brokerBuySellDiff"))]
    if diff_rows:
        top_diff = sorted(diff_rows,
                          key=lambda x: x["brokerBuySellDiff"])[:3]
        ddate = max(str(x.get("brokerDiffDate") or "") for x in diff_rows)
        chips_paras.append(
            "買賣家數差最集中："
            + "、".join(f"{x['name']}（{x['code']}）{x['brokerBuySellDiff']:+,} 間"
                        for x in top_diff)
            + f"（家數差資料 {ddate or '—'}，涵蓋 {len(diff_rows)} 檔；"
              "負值代表籌碼集中）。")
    sbl_rows = [x for x in stocks if is_num(x.get("sblNet"))]
    if sbl_rows:
        sbl_total = sum(x["sblNet"] for x in sbl_rows)
        sdate = max(str(x.get("sblDate") or "") for x in sbl_rows)
        chips_paras.append(
            f"借券賣出合計{'增加' if sbl_total >= 0 else '減少'} "
            f"{abs(sbl_total):,} 張（借券資料 {sdate or '—'}，"
            f"涵蓋 {len(sbl_rows)} 檔）。")
    buy_leaders = "、".join(
        f"{x['name']}（{x['code']}）{x['instNet']:+,} 張"
        for x in summary["leadingByInstBuy"][:3] if is_num(x.get("instNet")))
    if buy_leaders:
        chips_paras.append(f"主力（三大法人合計）買超領先：{buy_leaders}。")
    totals = getattr(_strategy_groups, "totals", {})
    if totals:
        chips_paras.append(
            "今日六大策略篩選結果："
            + "、".join(f"{k} {v} 檔" for k, v in totals.items())
            + "（逐檔名單見下方策略分組與選股器）。")
    if not chips_paras:
        chips_paras.append("當日法人與融資融券資料未提供。")
    if is_num(foreign) and is_num(trust) and foreign > 0 and trust < 0:
        chips_verdict = ("今天的盤後籌碼上演「大哥交棒秀」：外資大哥回頭買、內資先落袋！"
                         f"外資買超 {_yi(foreign)} 億元站在買方，投信卻賣超 {_yi(trust)} 億元調節；"
                         "在內外資還沒達成共識之前，盤面震盪洗刷的幅度依然會非常大，"
                         "接下來看外資買盤能不能接力、投信賣壓何時收斂。")
    elif is_num(foreign) and is_num(trust) and foreign < 0 and trust > 0:
        chips_verdict = ("今天的盤後籌碼又是熟悉的「自己人挺到底」劇本！"
                         f"投信買超 {_yi(trust)} 億元扮演護盤主力，外資卻賣超 {_yi(foreign)} 億元；"
                         "在內資與外資還沒達成共識之前，盤面震盪洗刷的幅度依然會非常大。")
    else:
        chips_verdict = diverge

    # 四、美股、全球宏觀經濟與利率消息（只引用已抓到的新聞標題原文，
    # 標題沒寫的數字/事件一律不補）
    macro_items = (news.get("總經政策") or [])[:4]
    any_news = any(news.get(c) for c in news)
    if macro_hits or macro_items:
        lead = macro_hits[0] if macro_hits else macro_items[0]
        global_sub = f"焦點標題：「{lead['title']}」"
        paras = [f"【國際焦點】過去一天最受矚目的總經標題是「{lead['title']}」"
                 f"（{lead.get('source') or ''}）。"]
        rest = [n for n in macro_hits[1:4] if n is not lead]
        if rest:
            paras.append("其他利率與國際相關標題包括：" +
                         "；".join(f"「{n['title']}」（{n.get('source') or ''}）"
                                   for n in rest) + "。")
        if macro_items:
            paras.append("總經政策類標題還包括：" +
                         "；".join(f"「{n['title']}」（{n.get('source') or ''}）"
                                   for n in macro_items
                                   if n['title'] not in {lead['title']} | {x['title'] for x in rest}) +
                         "。完整標題與連結見文末「重要金融與產業新聞」。")
        global_paras = paras + (["【四巫日行事曆】" + quad] if quad else [])
        global_verdict = ("國際消息就像派對現場的背景音樂，音量不大時不影響跳舞，"
                          "但利率與匯率一變調，外資的腳步最先跟著換。"
                          "本彙整只引用標題、不轉載內文、不做額外推論；"
                          "今晚先看美股與台指期夜盤如何反應這些消息，"
                          "隔日外資動向常先反映國際面變化。")
    elif any_news:
        global_sub = "過去一天無重大國際總經消息"
        global_paras = ["本次抓到的新聞以國內產業與市場消息為主，"
                        "總經政策類無符合標題，盤勢先以國內籌碼為主。"]
        global_verdict = "沒有國際消息就不硬湊，今晚先看國內法人與夜盤方向。"
    else:
        global_sub = "新聞來源本次未取得"
        global_paras = ["本次新聞來源未取得（見文末來源狀態），"
                        "美股與全球宏觀段不以推估內容替代。"]
        global_verdict = "國際面資訊缺漏時，先以國內盤勢與籌碼判讀為準。"

    # 五、重大訊息與除權息預告（讀重訊行事曆抓取結果）
    cal = load_json("calendar.json", {}) or {}
    anns = cal.get("announcements") or []
    exdiv = [e for e in (cal.get("exdiv") or [])
             if str(e.get("date") or "") >= str(date_str or "")]
    cal_paras = []
    if anns:
        cal_paras.append(
            f"最新重大訊息（共累積 {len(anns)} 則，更新 {cal.get('updatedAt') or '—'}）："
            + "；".join(
                f"{x.get('date','')} {x.get('time','')} {x.get('name','')}"
                f"（{x.get('code','')}）{x.get('title','')}"
                for x in anns[:5]) + "。")
    if exdiv:
        cal_paras.append(
            "近期除權息預告："
            + "；".join(
                f"{x.get('date','')} {x.get('name','')}（{x.get('code','')}）"
                f"{x.get('desc','')}" for x in exdiv[:5]) + "。")
    if not cal_paras:
        cal_paras.append("本次重訊行事曆尚無資料，排程更新後自動帶入。")
    cal_section = {
        "key": "calendar", "title": "5. 重大訊息與除權息預告",
        "subtitle": (f"重訊 {len(anns)} 則・除權息預告 {len(exdiv)} 檔"
                     if anns or exdiv else "資料未提供"),
        "paragraphs": cal_paras,
        "verdict": "重訊與除權息是隔日個股波動的引線，先看有沒有持股"
                   "在名單上，再決定要不要調整。",
    }

    sections = [
        {"key": "taiex", "title": "1. 台股大盤", "subtitle": taiex_sub,
         "paragraphs": taiex_paras, "verdict": taiex_verdict},
        {"key": "futures", "title": "2. 台指期與夜盤／盤後觀察", "subtitle": futures_sub,
         "paragraphs": futures_paras, "verdict": futures_verdict},
        {"key": "chips", "title": "3. 外資、主力與內資籌碼動向",
         "subtitle": chips_sub, "paragraphs": chips_paras,
         "verdict": chips_verdict},
        {"key": "global", "title": "4. 美股、全球宏觀經濟與利率消息",
         "subtitle": global_sub, "paragraphs": global_paras,
         "verdict": global_verdict},
        cal_section,
    ]

    # 今晚與下週/明日三大觀察重點（恰好 3 條，依當日訊號規則產生）
    watch = []
    if quad:
        watch.append({
            "title": "四巫日與費半走勢",
            "body": quad + "觀察費半與台指期夜盤是否被結算賣壓拖累，"
                    "開盤先看權值股承接。"})
    if night and is_num(night.get("value")):
        watch.append({
            "title": "今晚夜盤與美股續航力",
            "body": f"台指期夜盤最新 {night['value']:,.0f} 點"
                    + (f"（{night['change']:+,.0f} 點）" if is_num(night.get("change")) else "")
                    + "；觀察美股晶片股能否穩住戰果，不讓夜盤吐回今日漲幅，"
                    "尾盤爆量與劇烈震盪時更要留意。"})
    if swing_day and st and is_num(st.get("low")):
        watch.append({
            "title": "巨量長上影線後的換手整理",
            "body": f"今日高低震盪 {st['swing']:,.0f} 點"
                    + (f"、成交 {turnover:,.0f} 億元" if is_num(turnover) else "")
                    + f"，{st['high']:,.0f} 點上方套牢壓力不輕；"
                    f"下一個交易日需觀察能否守住 {st['low']:,.0f} 點（今日低點）"
                    "並溫和量縮整理，切忌在急拉時過度追高。"})
    if macro_hits:
        watch.append({
            "title": "國際利率消息與選股不選市",
            "body": f"焦點標題「{macro_hits[0]['title']}」；利率政策不確定性下，"
                    "高負債、純題材股將面臨考驗，建議保持適度現金彈性，"
                    "資金鎖定基本面強勁、具實質營收與獲利的標的。"})
    if is_num(foreign) and foreign > 0 and is_num(trust) and trust < 0:
        watch.append({
            "title": "外資回補延續性與月線挑戰",
            "body": f"外資今日回補大買 {_yi(foreign)} 億、投信賣超 {_yi(trust)} 億；"
                    "下一個交易日看外資買盤是否延續、指數能否站回月線"
                    "並挑戰整數關卡，投信賣壓何時收斂。"})
    elif is_num(foreign) and is_num(trust) and foreign * trust < 0:
        watch.append({
            "title": "內外資誰主導",
            "body": f"外資{_buy_sell_word(foreign)}、投信{_buy_sell_word(trust)}，"
                    "方向相反；明日看誰續買、誰先退，決定盤勢由誰主導。"})
    elif is_num(total):
        watch.append({
            "title": "法人是否續買" if total >= 0 else "法人賣壓是否收斂",
            "body": f"三大法人合計{_buy_sell_word(total)}；"
                    "明日觀察法人方向是否延續，還是單日調節。"})
    if breadth_ratio is not None and breadth_ratio >= 0.75:
        watch.append({
            "title": "強勢族群能否延續",
            "body": f"上漲 {b['up']} 檔、下跌 {b['down']} 檔"
                    + (f"，漲停 {b['limitUp']} 檔" if is_num(b.get("limitUp")) else "")
                    + "；明日看強勢族群與漲停股開盤承接，追價力道是否降溫。"})
    elif breadth_ratio is not None and breadth_ratio <= 0.25:
        watch.append({
            "title": "賣壓是否收斂",
            "body": f"上漲 {b['up']} 檔、下跌 {b['down']} 檔"
                    + (f"，跌停 {b['limitDown']} 檔" if is_num(b.get("limitDown")) else "")
                    + "；明日看跌停股是否打開、權值股是否止穩。"})
    if margin and margin["marginChange"]:
        watch.append({
            "title": "融資動向",
            "body": f"融資{'增加' if margin['marginChange'] > 0 else '減少'} "
                    f"{abs(margin['marginChange']):,} 張（涵蓋 {margin['covered']} 檔）；"
                    + ("散戶追價進場，明日留意籌碼凌亂的震盪。"
                       if margin["marginChange"] > 0
                       else "浮額退場，明日觀察籌碼沉澱後的承接。")})
    if strong:
        watch.append({
            "title": "資金輪動",
            "body": f"今日強勢產業：{strong}；明日觀察是否續強，"
                    "還是資金輪動到其他族群。"})
    hot = [s for s in stocks if is_num(s.get("rsi")) and s["rsi"] >= 75]
    if len(hot) >= 10:
        watch.append({
            "title": "短線過熱",
            "body": f"RSI 過熱（≥75）個股 {len(hot)} 檔，短線追高風險升高，"
                    "明日留意拉回。"})
    fallbacks = [
        {"title": "量能變化",
         "body": "明日觀察成交金額是否延續今日水準，量縮上漲續攻需補量。"},
        {"title": "策略個股延續性",
         "body": "明日觀察熱門籌碼／轉折策略／營收成長+法人佈局"
                 "三組個股的法人買賣超是否延續。"},
        {"title": "國際消息",
         "body": "今晚留意美股與利率相關新聞標題，"
                 "隔日外資動向常先反映國際面變化。"},
    ]
    for fb in fallbacks:
        if len(watch) >= 3:
            break
        if all(w["title"] != fb["title"] for w in watch):
            watch.append(fb)

    return {
        "title": f"{mmdd}籌碼放大鏡",
        "headline": headline,
        "intro": intro,
        "sections": sections,
        "watchPoints": sorted(
            watch,
            key=lambda w: next(
                (i for i, k in enumerate(
                    ("四巫日", "長上影線", "外資回補", "夜盤", "內外資"))
                 if k in w["title"]), 9))[:3],
        "strategyGroups": groups,
        "strategyTotals": getattr(_strategy_groups, "totals", {}),
    }


# ---------------- 主流程 ----------------

def build_digest(no_news=False):
    market = load_json("market.json", {})
    stocks = (load_json("stocks.json", {}) or {}).get("stocks") or []
    summary = summarize_market(market, stocks)
    news, statuses = collect_news(no_news=no_news)
    now = datetime.now(TPE)
    # 標題/彙整日期以盤勢資料日期為準：盤中資料還是前一交易日，
    # 開頭就寫前一天；盤後資料更新為當天後才用當天日期。
    data_date = summary.get("dataDate") or now.strftime("%Y-%m-%d")
    digest = {
        "generatedAt": now.strftime("%Y-%m-%d %H:%M") + " (Asia/Taipei)",
        "date": data_date,
        "sample": summary["sample"],
        "summary": summary,
        "article": build_article(summary, stocks, news, statuses,
                                 data_date),
        "news": news,
        "sources": statuses,
        "note": ("新聞僅取公開 RSS／公開 JSON 的標題與連結，版權屬原媒體；"
                 "盤勢彙總與明日觀察依當日公開資料自動產生，僅供研究參考，"
                 "非投資買賣建議。"),
    }
    # 歷史彙整：保留先前日期的摘要（不含新聞），上限 30 天
    previous = load_json("digest.json", {})
    archive = previous.get("archive") or []
    if previous.get("date") and previous["date"] != digest["date"] \
            and previous.get("summary"):
        archive = [a for a in archive if a.get("date") != previous["date"]]
        archived_summary = dict(previous["summary"])
        archived_summary.pop("taiexIntraday", None)
        # 前一交易日三策略名單一併保存：開盤前重點頁用它顯示
        # 「前日選出、今日表現」，名單只留代號/名稱/檔數（瘦身）。
        prev_groups = ((previous.get("article") or {})
                       .get("strategyGroups") or [])[:3]
        slim_groups = [{"name": g.get("name"), "total": g.get("total"),
                        "stocks": [{"code": s.get("code"),
                                    "name": s.get("name")}
                                   for s in (g.get("stocks") or [])]}
                       for g in prev_groups]
        archive.insert(0, {"date": previous["date"],
                           "generatedAt": previous.get("generatedAt"),
                           "headline": (previous.get("article") or {}).get(
                               "headline"),
                           "summary": archived_summary,
                           "strategyGroups": slim_groups})
    digest["archive"] = archive[:ARCHIVE_CAP]
    return digest


def main():
    no_news = "--no-news" in sys.argv or os.environ.get("DIGEST_NO_NEWS") == "1"
    digest = build_digest(no_news=no_news)
    os.makedirs(DATA, exist_ok=True)
    with open(os.path.join(DATA, "digest.json"), "w", encoding="utf-8") as f:
        json.dump(digest, f, ensure_ascii=False, indent=1)
    ok_sources = sum(1 for s in digest["sources"] if s["ok"])
    print(f"完成：data/digest.json（{digest['date']}），"
          f"新聞來源成功 {ok_sources}/{len(digest['sources'])}，"
          f"歷史彙整 {len(digest['archive'])} 天")
    return 0


if __name__ == "__main__":
    sys.exit(main())
