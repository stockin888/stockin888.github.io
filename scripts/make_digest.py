#!/usr/bin/env python3
"""每日彙整：產生 data/digest.json（GitHub Actions 每日台灣時間 20:00 執行）。

內容：
  0. 《籌碼放大鏡》版式文章（article）：標題「MMDD籌碼放大鏡」＋一句話
     標題、開頭總結、四段盤勢（台股大盤／台指期與夜盤／外資、主力與
     內資籌碼動向／美股、全球宏觀經濟與利率消息，各帶數字小標、數據段
     與白話判讀）、今晚與明日三大觀察重點、三策略分組（熱門籌碼／轉折
     策略／營收成長及法人佈局，逐檔快照供前端籌碼白話分析）。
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
    "foreignNet", "trustNet", "dealerNet", "instNet",
    "marginChange", "shortChange", "shortMarginRatio",
    "brokerMainNet", "brokerBuySellDiff", "brokerConcentration",
    "brokerDiff5d", "brokerDiffDays", "brokerDate", "brokerSource",
    "foreignHoldingRatio", "foreignHoldingPrevRatio",
    "foreignHoldingChangePp", "bigHolder400Ratio",
    "bigHolder400PrevRatio", "bigHolder400ChangePp", "holderDate",
    "ma5", "ma20", "ma60", "ma240",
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


def _strategy_groups(stocks):
    """三策略分組（條件與前端預設策略一致），每組列前 10 檔快照。"""
    def num(s, k):
        return s.get(k) if is_num(s.get(k)) else None

    def hot(s):
        # 與前端一致：周轉率>10%＋主力買超>0（無分點主力時以三大法人合計）
        main = num(s, "brokerMainNet")
        if main is None:
            main = num(s, "instNet")
        return (num(s, "turnoverRate") or 0) > 10 and (main or 0) > 0

    def turn(s):
        # Chia 定義：1日RSI>65、近1天籌碼集中度>20%、最近1天內突破20日均線、只選所有股票
        return ((num(s, "rsi1") or 0) > 65
                and (num(s, "chipConcentration") or 0) > 20
                and s.get("breakMa20") is True)

    def rev_eps(s):
        # 與前端預設「營收EPS成長＋三率優於大盤」一致（門檻為大盤平均預設值）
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
                and (num(s, "rsi") or 0) > 60)

    defs = [
        ("熱門籌碼", "1天周轉率大於10%以上・主力買超大於0"
                     "（無分點主力時以三大法人合計判斷）", hot,
         lambda s: -(num(s, "turnoverRate") or 0)),
        ("轉折策略", "1日RSI大於65・近1天的籌碼集中度大於20%・"
                     "最近1天內的股價有突破20日均線・只選所有股票", turn,
         lambda s: (num(s, "brokerBuySellDiff") is None,
                    num(s, "brokerBuySellDiff") or 0)),
        ("營收EPS成長＋三率優於大盤",
         "單月與累月營收年增率皆大於0%・2026Q3 EPS年增率大於0%・"
         "最新單季三率分別大於大盤平均（毛利19.44%、營益12.99%、淨利10.97%）・"
         "最新季度存貨季增率大於0%", rev_eps,
         lambda s: -(num(s, "epsYoY") or 0)),
        ("營收成長及法人佈局",
         "3個月平均營收大於12個月平均營收0%以上・近1季EPS的YoY都大於100%以上・"
         "連續1季三率三升・最近1季的毛利YoY都大於0%・最近1季的毛利QoQ都大於0%・"
         "1日RSI大於60", growth,
         lambda s: -(num(s, "epsYoY") or 0)),
    ]
    intros = {
        "熱門籌碼": "周轉率衝高、主力又站在買方的股票，是今天盤面上"
                    "最熱鬧的攤位；逐檔看家數差與集中度，"
                    "分辨是真買盤還是短線沖浪。",
        "轉折策略": "RSI 轉強、籌碼集中、股價剛突破月線的股票，"
                    "像剛轉過彎的車隊；逐檔確認主力與外資"
                    "是不是站在同一邊。",
        "營收EPS成長＋三率優於大盤": "營收、EPS 一起成長，三率又贏過大盤平均、"
                    "存貨還在增加備貨的股票，是基本面全面亮燈的名單；"
                    "逐檔看籌碼有沒有跟上基本面。",
        "營收成長及法人佈局": "營收與毛利一起成長、法人又提前佈局的股票，"
                    "是基本面與籌碼面同時亮燈的名單；逐檔看"
                    "外資與大戶持股有沒有跟著增加。",
    }
    def gm2q(s):
        return s.get("grossMarginUp2Q") is True

    def grow_type(s):
        q = s.get("revenueQuarters") or []
        return (len(q) >= 3 and all(is_num(x) for x in q[-3:])
                and q[-3] < q[-2] < q[-1]
                and (num(s, "revenueMonthYoY") or 0) > 0
                and s.get("grossMarginUp2Q") is True)

    totals = {name: sum(1 for x in stocks if test(x))
              for name, _, test, _ in defs}
    totals["毛利率連續增加兩季"] = sum(1 for x in stocks if gm2q(x))
    totals["成長股類型"] = sum(1 for x in stocks if grow_type(x))
    _strategy_groups.totals = totals
    groups = []
    for name, desc, test, sort_key in defs:
        hits = sorted([s for s in stocks if test(s)], key=sort_key)
        groups.append({
            "name": name, "desc": desc, "total": len(hits),
            "intro": intros.get(name, ""),
            "stocks": [{k: s.get(k) for k in SNAPSHOT_FIELDS}
                       for s in hits[:10]],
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


def build_article(summary, stocks, news, sources, date_str):
    groups = _strategy_groups(stocks)
    taiex, otc = _idx(summary, "加權"), _idx(summary, "櫃買")
    night = _futures_night(date_str) or _idx(summary, "台指期")
    summary["futuresNight"] = night
    b = summary["breadth"] or {}
    foreign, trust = _flow(summary, "外資"), _flow(summary, "投信")
    dealer, total = _flow(summary, "自營商"), _flow(summary, "合計")
    margin = summary.get("margin")
    headline, diverge = _divergence(summary)
    mmdd = date_str[5:].replace("-", "") if len(date_str) >= 10 else date_str

    # 開頭總結：照《籌碼放大鏡》寫法——先下戲劇化主題，再給關鍵數字，
    # 最後點出籌碼背離/溫度計訊號。主題只依當天數字規則產生，不編造事件。
    chg0 = taiex.get("change") if taiex else None
    pct0 = (chg0 / (taiex["value"] - chg0) * 100
            if taiex and is_num(chg0) and is_num(taiex.get("value"))
            and taiex["value"] != chg0 else None)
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
    intro_parts = [f"今天的市場演了一齣「{theme}」的重頭戲！"]
    if taiex and is_num(taiex.get("value")):
        verb = ("直接噴出" if is_num(pct0) and pct0 >= 2 else
                "上漲" if is_num(chg0) and chg0 > 0 else
                "重挫" if is_num(pct0) and pct0 <= -2 else
                "下跌" if is_num(chg0) and chg0 < 0 else "收")
        intro_parts.append(
            f"台股加權指數{verb} "
            + (f"{_pts(chg0)} 點（{pct0:+.2f}%）、" if is_num(pct0) else "")
            + f"收在 {taiex['value']:,.2f} 點"
            + (f"，成交金額 {summary['turnover']:,.1f} 億元"
               if is_num(summary.get("turnover")) else "") + "。")
    if b.get("up") is not None and b.get("down") is not None:
        intro_parts.append(
            f"盤面上漲 {b['up']} 檔、下跌僅 {b['down']} 檔"
            if is_num(b.get("up")) and is_num(b.get("down"))
            and b["up"] > b["down"] else
            f"盤面上漲 {b['up']} 檔、下跌 {b['down']} 檔")
        intro_parts[-1] += (
            f"，上市櫃合計 {b['limitUp']} 檔亮燈漲停"
            if is_num(b.get("limitUp")) and b["limitUp"] else "") + "。"
    intro_parts.append(diverge)
    intro = "".join(intro_parts)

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
    taiex_sub = (
        f"{_tverb} {_pts(chg0)} 點收 {taiex['value']:,.0f} 點"
        + (f"，上市櫃 {b['limitUp']} 檔亮燈漲停"
           if is_num(b.get("limitUp")) and b["limitUp"] >= 20 else
           f"，上市櫃 {b['limitDown']} 檔跌停"
           if is_num(b.get("limitDown")) and b["limitDown"] >= 20 else "")
        if taiex and is_num(taiex.get("value")) and is_num(chg0)
        else "指數資料未提供")
    taiex_paras = []
    p = []
    if taiex and is_num(taiex.get("value")):
        md = date_str[5:].replace("-", "/") if len(date_str) >= 10 else date_str
        p.append(f"今日收盤與盤勢結構（{md}）加權指數終場"
                 + (f"{'大漲' if is_num(pct0) and pct0 >= 2 else '上漲' if is_num(chg0) and chg0 > 0 else '大跌' if is_num(pct0) and pct0 <= -2 else '下跌' if is_num(chg0) and chg0 < 0 else '平盤'} "
                    f"{_pts(chg0)} 點（{pct0:+.2f}%）、" if is_num(pct0) else "")
                 + f"收在 {taiex['value']:,.2f} 點"
                 + (f"，成交金額 {summary['turnover']:,.1f} 億元"
                    if is_num(summary.get("turnover")) else "") + "。")
    if b.get("up") is not None and b.get("down") is not None:
        p.append(f"收盤時上漲 {b['up']} 家、下跌 {b['down']} 家"
                 + (f"，上市櫃合計 {b['limitUp']} 檔收漲停"
                    if is_num(b.get("limitUp")) and b["limitUp"] else "")
                 + (f"、{b['limitDown']} 檔收跌停"
                    if is_num(b.get("limitDown")) and b["limitDown"] else "")
                 + "。")
    if otc and is_num(otc.get("value")):
        p.append(f"櫃買指數收 {otc['value']:,.2f} 點"
                 + (f"，{'上漲' if otc['change'] > 0 else '下跌'} "
                    f"{abs(otc['change']):,.2f} 點"
                    if is_num(otc.get("change")) else "") + "。")
    if strong:
        p.append(f"強勢產業以{strong}為主"
                 + (f"，弱勢則是{weak}" if weak else "") + "。")
    if leaders:
        p.append(f"領漲個股：{leaders}。")
    if p:
        taiex_paras.append("".join(p))
    if not taiex_paras:
        taiex_paras.append("當日指數與產業資料未提供。")
    breadth_ratio = None
    if is_num(b.get("up")) and is_num(b.get("down")) and b["up"] + b["down"]:
        breadth_ratio = b["up"] / (b["up"] + b["down"])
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

    # 二、台指期與夜盤
    if night and is_num(night.get("value")):
        nchg = night.get("change")
        npct = night.get("changePct")
        futures_sub = (f"台指期夜盤 {night['value']:,.0f} 點"
                       + (f"，{'漲' if nchg > 0 else '跌'} {_pts(nchg)} 點"
                          + (f"（{npct:+.2f}%）" if is_num(npct) else "")
                          if is_num(nchg) else ""))
        futures_paras = [
            f"台指期夜盤"
            + (f" {night['time']}" if night.get("time") else "")
            + f" 報 {night['value']:,.0f} 點"
            + (f"，較日盤收盤{'上漲' if nchg > 0 else '下跌'} "
               f"{_pts(nchg)} 點"
               + (f"（{npct:+.2f}%）" if is_num(npct) else "")
               if is_num(nchg) else "")
            + (f"，日盤收盤參考 {night['prevClose']:,.0f} 點"
               if is_num(night.get("prevClose")) else "")
            + f"（夜盤日期 {night.get('date') or summary.get('dataDate') or '—'}"
            + (f"，資料時間 {night['updatedAt']}"
               if night.get("updatedAt") else "")
            + "；與市場總覽台指期即時K線同一份資料，彙整產生時點的"
              "最新價，之後夜盤仍會變動）。"]
        futures_verdict = (
            "夜盤就像先幫隔日開盤鋪好紅毯，偏強代表開盤有機會"
            "延續買盤；但夜盤量能薄，紅毯走完還是要看現貨法人"
            "是否跟進，別把夜盤當保證。"
            if is_num(nchg) and nchg > 0 else
            "夜盤偏弱就像隔日開盤先下毛毛雨，留意賣壓，"
            "現貨法人方向確認前不要急著接。"
            if is_num(nchg) and nchg < 0 else
            "夜盤方向不明，隔日以現貨開盤與法人動向為準。")
    else:
        futures_sub = "夜盤資料未提供"
        futures_paras = ["本次彙整產生時尚無今晚夜盤資料（夜盤 15:00 開盤，"
                         "或資料暫時未更新），本段不以推估數字替代；"
                         "市場總覽台指期即時K線可看最新夜盤走勢。"]
        futures_verdict = "沒有夜盤數字就不猜方向，明日觀察重點改看法人與量能。"

    # 三、外資、主力與內資籌碼動向
    chips_sub = ("「" + headline + "」"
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
        chips_paras.append("，".join(p) + "（上市金額）。")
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
    chips_verdict = diverge

    # 四、美股、全球宏觀經濟與利率消息（只引用已抓到的新聞標題）
    macro_items = (news.get("總經政策") or [])[:4]
    any_news = any(news.get(c) for c in news)
    if macro_items:
        global_sub = "總經與利率相關新聞 " + str(len(news.get("總經政策") or [])) + " 則"
        global_paras = [
            "過去一天總經政策相關標題包括：" +
            "；".join(f"「{n['title']}」（{n.get('source') or ''}）"
                      for n in macro_items) +
            "。完整標題與連結見文末「重要金融與產業新聞」。"]
        global_verdict = ("國際消息就像派對現場的背景音樂，音量不大時"
                          "不影響跳舞，但利率與匯率一變調，外資的腳步"
                          "最先跟著換。本彙整只引用標題、不轉載內文、"
                          "不做額外推論，留意它對外資動向的影響。")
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
        "key": "calendar", "title": "重大訊息與除權息預告",
        "subtitle": (f"重訊 {len(anns)} 則・除權息預告 {len(exdiv)} 檔"
                     if anns or exdiv else "資料未提供"),
        "paragraphs": cal_paras,
        "verdict": "重訊與除權息是隔日個股波動的引線，先看有沒有持股"
                   "在名單上，再決定要不要調整。",
    }

    sections = [
        {"key": "taiex", "title": "台股大盤", "subtitle": taiex_sub,
         "paragraphs": taiex_paras, "verdict": taiex_verdict},
        {"key": "futures", "title": "台指期與夜盤", "subtitle": futures_sub,
         "paragraphs": futures_paras, "verdict": futures_verdict},
        {"key": "chips", "title": "外資、主力與內資籌碼動向",
         "subtitle": chips_sub, "paragraphs": chips_paras,
         "verdict": chips_verdict},
        {"key": "global", "title": "美股、全球宏觀經濟與利率消息",
         "subtitle": global_sub, "paragraphs": global_paras,
         "verdict": global_verdict},
        cal_section,
    ]

    # 今晚與明日三大觀察重點（恰好 3 條，依當日訊號規則產生）
    watch = []
    if is_num(foreign) and is_num(trust) and foreign * trust < 0:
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
         "body": "明日觀察熱門籌碼／轉折策略／營收成長及法人佈局"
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
        "watchPoints": watch[:3],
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
        archive.insert(0, {"date": previous["date"],
                           "generatedAt": previous.get("generatedAt"),
                           "headline": (previous.get("article") or {}).get(
                               "headline"),
                           "summary": previous["summary"]})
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
