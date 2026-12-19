#!/usr/bin/env python3
"""抓取重訊行事曆資料：除權息預告（上市）＋重大訊息（上市櫃）。

重大訊息雙來源合併、累積保存：
1. MOPS 即時重大訊息（ajax_t05sr01_1，上市 sii／上櫃 otc 分別抓）：
   當日盤中、盤後、假日公告即時進站（OpenAPI 批次檔只有前一日）。
2. TWSE/TPEx OpenAPI t187ap04_L/O 批次檔：隔日補齊前一日全量，
   兼供現金股利發放日解析，排程漏跑也能回補、不漏訊。
只用 Python 標準函式庫。每個來源獨立 try/except，單一來源失敗時
保留 data/calendar.json 既有內容，不中斷、不編造。
"""
import html
import json
import re
import os
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone, timedelta

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
TPE = timezone(timedelta(hours=8))
UA = {"User-Agent": "Mozilla/5.0 (tidebot-public calendar fetch)",
      "Accept-Encoding": "identity", "Connection": "close"}


def fetch_json(url, timeout=30):
    last = None
    for i in range(4):
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.loads(r.read().decode("utf-8", "replace"))
        except Exception as e:
            last = e
            time.sleep(2 * (i + 1))
    raise last


def fetch_text_post(url, form, timeout=30):
    """POST 表單抓 HTML（MOPS 即時重大訊息），失敗重試（含 307 限流）。"""
    last = None
    for i in range(4):
        try:
            headers = dict(UA)
            headers["Referer"] = "https://mopsov.twse.com.tw/mops/web/t05sr01_1"
            headers["Content-Type"] = "application/x-www-form-urlencoded"
            req = urllib.request.Request(
                url, data=urllib.parse.urlencode(form).encode(), headers=headers)
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read().decode("utf-8", "replace")
        except Exception as e:
            last = e
            time.sleep(3 * (i + 1))
    raise last


def roc_to_iso(s):
    """民國日期 1151217 -> 2026-12-17。"""
    s = str(s or "").replace("/", "").strip()
    if len(s) == 7 and s.isdigit():
        return f"{int(s[:3]) + 1911:04d}-{s[3:5]}-{s[5:7]}"
    return None


def fmt_time(s):
    """發言時間 65326 / 201119 -> 06:53 / 20:11。"""
    s = str(s or "").strip().zfill(6)
    if len(s) == 6 and s.isdigit():
        return f"{s[:2]}:{s[2:4]}"
    return ""


def num(v):
    try:
        return float(str(v).replace(",", "").strip())
    except (TypeError, ValueError):
        return None


def fetch_exdiv():
    rows = fetch_json("https://openapi.twse.com.tw/v1/exchangeReport/TWT48U_ALL")
    out = []
    for r in rows or []:
        code = str(r.get("Code") or "").strip()
        date = roc_to_iso(r.get("Date"))
        if not code or not date:
            continue
        if not re.fullmatch(r"\d{4}", code):  # ETF／受益證券不列入，照個股行事曆呈現
            continue
        kind = str(r.get("Exdividend") or "").strip()  # 息 / 權 / 權息
        cash = num(r.get("CashDividend"))
        stock_ratio = num(r.get("StockDividendRatio"))
        sub_ratio = num(r.get("SubscriptionRatio"))
        sub_price = num(r.get("SubscriptionPricePerShare"))
        parts = []
        if "息" in kind:
            parts.append("除息" + (f"・現金股利 {cash:.2f} 元" if cash else ""))
        if "權" in kind:
            seg = "除權"
            if stock_ratio:
                seg += f"・無償配股率 {stock_ratio:g}"
            if sub_ratio:
                seg += f"・現金增資配股率 {sub_ratio:g}"
                seg += f"・認購價 {sub_price:g} 元" if sub_price else "・認購價尚未公告"
            parts.append(seg)
        out.append({
            "date": date, "code": code,
            "name": str(r.get("Name") or "").strip(),
            "type": kind, "cash": cash,
            "desc": "；".join(parts) or kind,
        })
    out.sort(key=lambda x: (x["date"], x["code"]))
    return out


def roc_slash_to_iso(s):
    """民國日期 115/12/30 -> 2026-12-30。"""
    m = re.fullmatch(r"(\d{2,3})/(\d{1,2})/(\d{1,2})", str(s or "").strip())
    if not m:
        return None
    return f"{int(m.group(1)) + 1911:04d}-{int(m.group(2)):02d}-{int(m.group(3)):02d}"


def parse_dividend_pay(rows, code_key, name_key):
    """從「現金股利配發基準日」重訊說明解析除息日與現金股利發放日。

    發放日只在這類重訊公告（除權息預告表沒有），逐日累積保存，
    供現有庫存自動帶入；解析不到就不寫，不推估日期。"""
    out = []
    for r in rows or []:
        title = " ".join(str(r.get("主旨") or r.get("主旨 ") or "").split())
        body = str(r.get("說明") or "")
        if "股利" not in title or "現金股利發放日期" not in body:
            continue
        code = str(r.get(code_key) or "").strip()
        if not code:
            continue
        pay = re.search(r"現金股利發放日期[:：]?\s*(\d{2,3}/\d{1,2}/\d{1,2})", body)
        ex = re.search(r"除權（息）交易日[:：]?\s*(\d{2,3}/\d{1,2}/\d{1,2})", body)
        cash = re.search(r"每股配發\s*([\d.]+)\s*元", body)
        pay_date = roc_slash_to_iso(pay.group(1)) if pay else None
        if not pay_date:
            continue
        out.append({
            "code": code,
            "name": str(r.get(name_key) or "").strip(),
            "exDate": roc_slash_to_iso(ex.group(1)) if ex else None,
            "payDate": pay_date,
            "cash": num(cash.group(1)) if cash else None,
            "announcedAt": roc_to_iso(r.get("發言日期")),
        })
    return out


def fetch_realtime_announcements():
    """MOPS 即時重大訊息：上市(sii)/上櫃(otc)當日全量，含假日與盤後。

    OpenAPI t187ap04 批次檔出表日為今日、發言日只到前一日，
    當日重訊（如假日澄清公告）必須靠這個即時來源，否則整天漏訊。"""
    out = []
    for market, typek in (("上市", "sii"), ("上櫃", "otc")):
        try:
            page = fetch_text_post(
                "https://mopsov.twse.com.tw/mops/web/ajax_t05sr01_1",
                {"TYPEK": typek, "step": "0"})
        except Exception as e:
            print(f"即時重大訊息{market}抓取失敗：{e}")
            continue
        rows = 0
        for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", page, re.S | re.I):
            cells = re.findall(r"<td[^>]*>(.*?)</td>", tr, re.S | re.I)
            if len(cells) < 5:
                continue
            cells = [" ".join(html.unescape(re.sub(r"<[^>]+>", "", c)).split())
                     for c in cells]
            code, name, date_s, time_s, title = cells[:5]
            date = roc_slash_to_iso(date_s)
            tm = re.match(r"(\d{1,2}):(\d{2})", time_s)
            if not date or not code or not title or not tm:
                continue
            out.append({
                "date": date, "time": f"{int(tm.group(1)):02d}:{tm.group(2)}",
                "code": code, "name": name,
                "market": market, "title": title,
            })
            rows += 1
        print(f"即時重大訊息{market} {rows} 筆")
    return out


def fetch_announcements():
    out = fetch_realtime_announcements()
    dividend_pay = []
    sources = [
        ("上市", "https://openapi.twse.com.tw/v1/opendata/t187ap04_L",
         "公司代號", "公司名稱"),
        ("上櫃", "https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap04_O",
         "SecuritiesCompanyCode", "CompanyName"),
    ]
    for market, url, code_key, name_key in sources:
        try:
            rows = fetch_json(url)
        except Exception as e:
            print(f"重大訊息{market}抓取失敗：{e}")
            continue
        dividend_pay += parse_dividend_pay(rows, code_key, name_key)
        for r in rows or []:
            date = roc_to_iso(r.get("發言日期"))
            code = str(r.get(code_key) or "").strip()
            title = " ".join(str(r.get("主旨") or r.get("主旨 ") or "").split())
            if not date or not code or not title:
                continue
            out.append({
                "date": date, "time": fmt_time(r.get("發言時間")),
                "code": code, "name": str(r.get(name_key) or "").strip(),
                "market": market, "title": title,
            })
    out.sort(key=lambda x: (x["date"], x["time"]), reverse=True)
    return out[:3000], dividend_pay


def main():
    path = os.path.join(DATA, "calendar.json")
    old = {}
    try:
        with open(path, encoding="utf-8") as f:
            old = json.load(f)
    except Exception:
        pass

    try:
        exdiv = fetch_exdiv()
    except Exception as e:
        print(f"除權息預告抓取失敗，保留既有：{e}")
        exdiv = old.get("exdiv") or []
    announcements, dividend_pay = fetch_announcements()
    # 現金股利發放日累積保存（重訊只給當日，發放日常在除息前約一個月公告）；
    # 保留發放日在近180天內與未來的紀錄，同一檔同除息日只留最新公告
    pay_cutoff = (datetime.now(TPE) - timedelta(days=180)).strftime("%Y-%m-%d")
    seen = set(); merged = []
    for x in dividend_pay + (old.get("dividendPay") or []):
        k = (x.get("code"), x.get("exDate"), x.get("payDate"))
        if k in seen or (x.get("payDate") or "") < pay_cutoff:
            continue
        seen.add(k); merged.append(x)
    merged.sort(key=lambda x: (x.get("payDate", ""), x.get("code", "")))
    dividend_pay = merged
    # 累積近90天重大訊息，搜尋個股才找得到過去紀錄（來源只給最新）
    cutoff=(datetime.now(TPE)-timedelta(days=90)).strftime("%Y-%m-%d")
    seen=set(); merged=[]
    for x in announcements+(old.get("announcements") or []):
        k=(x.get("date"),x.get("time"),x.get("code"),"".join(str(x.get("title") or "").split()))
        if k in seen or (x.get("date") or "")<cutoff: continue
        seen.add(k); merged.append(x)
    merged.sort(key=lambda x:(x.get("date",""),x.get("time","")),reverse=True)
    announcements=merged[:10000]
    # 除權息同樣累積（保留近90天已除息+未來預告）
    seen=set(); merged=[]
    for x in exdiv+(old.get("exdiv") or []):
        k=(x.get("date"),x.get("code"))
        if k in seen or (x.get("date") or "")<cutoff: continue
        seen.add(k); merged.append(x)
    merged.sort(key=lambda x:(x.get("date",""),x.get("code","")))
    exdiv=merged

    obj = {
        "updatedAt": datetime.now(TPE).strftime("%Y-%m-%d %H:%M"),
        "exdiv": exdiv,
        "announcements": announcements,
        "dividendPay": dividend_pay,
    }
    os.makedirs(DATA, exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)
    print(f"除權息 {len(exdiv)} 筆、重大訊息 {len(announcements)} 筆、"
          f"股利發放日 {len(dividend_pay)} 筆，"
          f"更新時間 {obj['updatedAt']}")


if __name__ == "__main__":
    main()
