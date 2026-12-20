#!/usr/bin/env python3
"""期貨多空／選擇權籌碼：期交所 OpenAPI 三大法人期貨契約、選擇權買賣權分計、Put/Call比。
每日盤後由 update-data workflow 執行，累積近120日到 data/derivatives.json（只進不退）。"""
import json, os, sys, urllib.request
from datetime import datetime, timezone, timedelta
TAIPEI = timezone(timedelta(hours=8))
DATA = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data")
BASE = "https://openapi.taifex.com.tw/v1/"

def get(path):
    req = urllib.request.Request(BASE + path, headers={"User-Agent": "Mozilla/5.0", "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)

def num(v):
    try: return float(str(v).replace(",", "").strip())
    except Exception: return None

def pick(row, *names):
    for n in names:
        if n in row: return row[n]
    for k, v in row.items():
        if any(n.lower() in k.lower() for n in names): return v
    return None

def norm_date(v):
    s = str(v or "").strip().replace("/", "-")
    if len(s) == 8 and s.isdigit(): return f"{s[:4]}-{s[4:6]}-{s[6:]}"
    return s[:10]

def main():
    os.makedirs(DATA, exist_ok=True)
    out_path = os.path.join(DATA, "derivatives.json")
    try: days = json.load(open(out_path, encoding="utf-8")).get("days") or []
    except Exception: days = []
    by_date = {d["date"]: d for d in days if d.get("date")}
    got = []
    # 期貨：三大法人區分各期貨契約
    try:
        rows = get("MarketDataOfMajorInstitutionalTradersDetailsOfFuturesContractsBytheDate")
        for r in rows or []:
            date = norm_date(pick(r, "Date"))
            contract = str(pick(r, "ContractCode", "Contract") or "").strip()
            # 商品名稱可能是中文，映射台指三契約
            cmap = {"臺股期貨": "TX", "小型臺指": "MTX", "微型臺指": "TMF", "TX": "TX", "MTX": "MTX", "TMF": "TMF"}
            code = next((v for k, v in cmap.items() if k in contract), None)
            if not date or not code: continue
            day = by_date.setdefault(date, {"date": date, "futures": [], "options": [], "putCall": None})
            day["futures"] = [x for x in day["futures"] if not (x["contract"] == code and x["item"] == str(pick(r, "Item") or ""))]
            day["futures"].append({"contract": code, "item": str(pick(r, "Item") or ""),
                "oiNet": num(pick(r, "OpenInterest(Net)")), "tradeNet": num(pick(r, "TradingVolume(Net)"))})
            got.append(date)
    except Exception as e: print(f"[warn] 期貨三大法人失敗保留既有：{e}", file=sys.stderr)
    # 選擇權：買賣權分計
    try:
        rows = get("MarketDataOfMajorInstitutionalTradersDetailsOfCallsAndPutsBytheDate")
        for r in rows or []:
            date = norm_date(pick(r, "Date"))
            contract = str(pick(r, "ContractCode", "Contract") or "TXO").strip()
            if not date or ("TXO" not in contract and "臺指" not in contract): continue
            cp = str(pick(r, "CallPut", "Call/Put", "PutCall") or "")
            cp = "買權 Call" if ("買" in cp or "Call" in cp) else "賣權 Put" if ("賣" in cp or "Put" in cp) else cp
            day = by_date.setdefault(date, {"date": date, "futures": [], "options": [], "putCall": None})
            item = str(pick(r, "Item") or "")
            day["options"] = [x for x in day["options"] if not (x["callPut"] == cp and x["item"] == item)]
            day["options"].append({"contract": "TXO", "callPut": cp, "item": item,
                "oiNet": num(pick(r, "OpenInterest(Net)")),
                "oiValue": num(pick(r, "ContractValueofOpenInterest(Net)(Thousands)", "ContractValueOfOpenInterest(Net)(Thousands)")),
                "tradeNet": num(pick(r, "TradingVolume(Net)"))})
            got.append(date)
    except Exception as e: print(f"[warn] 選擇權買賣權分計失敗保留既有：{e}", file=sys.stderr)
    # Put/Call 比
    try:
        rows = get("PutCallRatio")
        for r in rows or []:
            date = norm_date(pick(r, "Date"))
            if not date: continue
            day = by_date.setdefault(date, {"date": date, "futures": [], "options": [], "putCall": None})
            day["putCall"] = {"putVol": num(pick(r, "PutVolume")), "callVol": num(pick(r, "CallVolume")),
                "volRatio": num(pick(r, "PutCallVolumeRatio%")), "putOi": num(pick(r, "PutOI")),
                "callOi": num(pick(r, "CallOI")), "oiRatio": num(pick(r, "PutCallOIRatio%"))}
            got.append(date)
    except Exception as e: print(f"[warn] PutCallRatio 失敗保留既有：{e}", file=sys.stderr)
    days = [by_date[d] for d in sorted(by_date)][-120:]
    out = {"days": days, "updatedAt": datetime.now(TAIPEI).strftime("%Y-%m-%d %H:%M")}
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False)
    print(f"[ok] 期權籌碼 累積{len(days)}日 最新{days[-1]['date'] if days else '無'} 本次抓到{sorted(set(got))}")
    return 0

if __name__ == "__main__":
    sys.exit(main())
