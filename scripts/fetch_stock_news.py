#!/usr/bin/env python3
"""個股新聞摘要：公開新聞 RSS 依代號+名稱查詢，累積近90天。

全市場逐檔查詢太重，排程每輪抓：彙整策略股＋成交值/漲幅/法人買超
熱門股＋重訊個股＋依日期輪替的切片，逐步累積 data/stock_news.json。
只取標題/日期/連結，不轉載內文；失敗保留既有，不編造。
用法：python3 scripts/fetch_stock_news.py [--codes 1519,2330] [--limit 160]
"""
import json, os, re, sys, time, urllib.parse, urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone, timedelta
from email.utils import parsedate_to_datetime

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
TPE = timezone(timedelta(hours=8))
UA = {"User-Agent": "Mozilla/5.0 (tidebot-public stock news)"}

def load(name, default):
    try:
        with open(os.path.join(DATA, name), encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default

def clean_title(t):
    t = " ".join(str(t or "").split())
    # 去掉標題尾端媒體名（「 - 媒體」），摘要只留新聞本身
    t = re.sub(r"\s+-\s+[^-]{2,20}$", "", t)
    return t.strip()

def fetch_one(stock):
    code, name = stock["code"], stock.get("name") or stock["code"]
    q = urllib.parse.quote(f"{name} {code}")
    url = f"https://news.google.com/rss/search?q={q}&hl=zh-TW&gl=TW&ceid=TW:zh-Hant"
    try:
        req = urllib.request.Request(url, headers=UA)
        with urllib.request.urlopen(req, timeout=20) as r:
            root = ET.fromstring(r.read())
    except Exception as e:
        return code, None, str(e)
    cutoff = datetime.now(TPE) - timedelta(days=90)
    items, seen = [], set()
    for it in root.iter("item"):
        title = clean_title(it.findtext("title"))
        link = (it.findtext("link") or "").strip()
        if not title or not link.startswith("http"):
            continue
        # 必須真的提到該股（名稱或代號），避免同名誤抓
        if name not in title and code not in title:
            continue
        try:
            pub = parsedate_to_datetime(it.findtext("pubDate")).astimezone(TPE)
        except Exception:
            continue
        if pub < cutoff or pub > datetime.now(TPE) + timedelta(days=1):
            continue
        key = re.sub(r"\s+", "", title)
        if key in seen:
            continue
        seen.add(key)
        items.append({"title": title, "link": link,
                      "publishedAt": pub.strftime("%Y-%m-%d %H:%M")})
    items.sort(key=lambda x: x["publishedAt"], reverse=True)
    return code, items[:40], None

def pick_stocks(stocks, limit):
    by = {s["code"]: s for s in stocks}
    picked = []
    def add(code):
        if code in by and code not in picked:
            picked.append(code)
    digest = load("digest.json", {})
    def walk(o):
        if isinstance(o, dict):
            if o.get("code") in by and o.get("name"):
                add(o["code"])
            for v in o.values(): walk(v)
        elif isinstance(o, list):
            for v in o: walk(v)
    walk(digest.get("article") or {})
    cal = load("calendar.json", {})
    for x in (cal.get("announcements") or [])[:80]:
        add(x.get("code"))
    for key in ("turnoverValue", "changePct", "instNet", "volume"):
        for s in sorted(stocks, key=lambda s: -(s.get(key) or -1e18))[:40]:
            add(s["code"])
    # 依日期輪替切片，逐步涵蓋全市場
    ordered = sorted(by)
    day = datetime.now(TPE).timetuple().tm_yday
    start = (day * 120) % max(1, len(ordered))
    for code in (ordered[start:] + ordered[:start])[:160]:
        add(code)
    return [by[c] for c in picked[:limit]]

def main():
    args = sys.argv[1:]
    limit = 160
    codes = None
    if "--limit" in args:
        limit = int(args[args.index("--limit") + 1])
    if "--codes" in args:
        codes = args[args.index("--codes") + 1].split(",")
    stocks = (load("stocks.json", {}).get("stocks") or [])
    if codes:
        by = {s["code"]: s for s in stocks}
        targets = [by[c] for c in codes if c in by]
    else:
        targets = pick_stocks(stocks, limit)
    old = load("stock_news.json", {})
    news = old.get("news") or {}
    ok = fail = 0
    with ThreadPoolExecutor(max_workers=8) as ex:
        for code, items, err in ex.map(fetch_one, targets):
            if items is None:
                fail += 1
                continue
            ok += 1
            merged, seen = [], set()
            for x in items + (news.get(code) or []):
                k = re.sub(r"\s+", "", x.get("title", ""))
                if k in seen:
                    continue
                seen.add(k); merged.append(x)
            cutoff = (datetime.now(TPE) - timedelta(days=90)).strftime("%Y-%m-%d")
            merged = [x for x in merged if (x.get("publishedAt") or "")[:10] >= cutoff]
            merged.sort(key=lambda x: x.get("publishedAt", ""), reverse=True)
            if merged:
                news[code] = merged[:40]
    obj = {"updatedAt": datetime.now(TPE).strftime("%Y-%m-%d %H:%M"),
           "covered": len(news), "news": news}
    with open(os.path.join(DATA, "stock_news.json"), "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)
    print(f"個股新聞：本輪成功 {ok} 檔、失敗 {fail} 檔，累積涵蓋 {len(news)} 檔，更新 {obj['updatedAt']}")

if __name__ == "__main__":
    main()
