#!/usr/bin/env python3
"""期貨多空／選擇權籌碼：期交所 OpenAPI 三大法人期貨契約、選擇權買賣權分計、Put/Call比。
每日盤後由 update-data workflow 執行，累積近120日到 data/derivatives.json（只進不退）。"""
import csv, io, json, os, sys, urllib.request
from datetime import date as _date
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
    if len(s) == 8 and s.isdigit(): s = f"{s[:4]}-{s[4:6]}-{s[6:]}"
    else: s = s[:10]
    try:
        d = _date.fromisoformat(s)
    except ValueError:
        return ""
    # 未來日期/異常日期不收，避免一筆壞資料把累積序列推到未來
    if d > datetime.now(TAIPEI).date():
        return ""
    return s

def main():
    os.makedirs(DATA, exist_ok=True)
    out_path = os.path.join(DATA, "derivatives.json")
    try:
        prev_out = json.load(open(out_path, encoding="utf-8"))
        days = prev_out.get("days") or []
    except Exception:
        prev_out, days = {}, []
    by_date = {d["date"]: d for d in days if d.get("date")}
    got = []
    errors = []  # 失敗要留下可見紀錄，不能只印 stderr 被吞掉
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
    except Exception as e:
        errors.append(f"期貨三大法人: {e}")
        print(f"[warn] 期貨三大法人失敗保留既有：{e}", file=sys.stderr)
    # 選擇權：買賣權分計
    try:
        rows = get("MarketDataOfMajorInstitutionalTradersDetailsOfCallsAndPutsBytheDate")
        for r in rows or []:
            date = norm_date(pick(r, "Date"))
            contract = str(pick(r, "ContractCode", "Contract") or "TXO").strip()
            if not date or ("TXO" not in contract and "臺指" not in contract): continue
            cp = str(pick(r, "CallPut", "Call/Put", "PutCall") or "")
            cpu = cp.upper()
            cp = "買權 Call" if ("買" in cp or "CALL" in cpu) else "賣權 Put" if ("賣" in cp or "PUT" in cpu) else cp
            day = by_date.setdefault(date, {"date": date, "futures": [], "options": [], "putCall": None})
            item = str(pick(r, "Item") or "")
            day["options"] = [x for x in day["options"] if not (x["callPut"] == cp and x["item"] == item)]
            day["options"].append({"contract": "TXO", "callPut": cp, "item": item,
                "oiNet": num(pick(r, "OpenInterest(Net)")),
                "oiValue": num(pick(r, "ContractValueofOpenInterest(Net)(Thousands)", "ContractValueOfOpenInterest(Net)(Thousands)")),
                "tradeNet": num(pick(r, "TradingVolume(Net)"))})
            got.append(date)
    except Exception as e:
        errors.append(f"選擇權買賣權分計: {e}")
        print(f"[warn] 選擇權買賣權分計失敗保留既有：{e}", file=sys.stderr)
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
    except Exception as e:
        errors.append(f"PutCallRatio: {e}")
        print(f"[warn] PutCallRatio 失敗保留既有：{e}", file=sys.stderr)

    # 選擇權大額交易人（臺指 TXO，前十大買方/賣方；999912=所有到期別合計）
    try:
        rows = get("OpenInterestOfLargeTradersOptions")
        for r in rows or []:
            if str(r.get("Contract")) != "TXO" or str(r.get("SettlementMonth")) != "999912":
                continue
            date = norm_date(r.get("Date"))
            if not date: continue
            day = by_date.setdefault(date, {"date": date, "futures": [], "options": [], "putCall": None})
            large = day.setdefault("largeOpt", {})
            side = "call" if "買" in str(r.get("CallPut")) else "put"
            key = side if str(r.get("TypeOfTraders")) == "0" else side + "Spec"
            large[key] = {"top10Buy": num(r.get("Top10Buy")), "top10Sell": num(r.get("Top10Sell")),
                          "top5Buy": num(r.get("Top5Buy")), "top5Sell": num(r.get("Top5Sell")),
                          "oi": num(r.get("OIOfMarket"))}
            got.append(date)
    except Exception as e:
        errors.append(f"選擇權大額交易人: {e}")
        print(f"[warn] 選擇權大額交易人失敗保留既有：{e}", file=sys.stderr)
    # 期貨三大法人歷史回補（期交所下載 CSV，Big5；TXF/MXF/TMF 近 120 日）
    try:
        end = datetime.now(TAIPEI).date()  # runner 是 UTC，不可用 date.today()
        while end.weekday() >= 5: end -= timedelta(days=1)
        cmap = {"TXF": "TX", "MXF": "MTX", "TMF": "TMF"}
        for cid, code in cmap.items():
         for back in (0, 30):
            start = end - timedelta(days=back + 29); chunk_end = end - timedelta(days=back)
            url = ("https://www.taifex.com.tw/cht/3/futContractsDateDown"
                   f"?queryStartDate={start:%Y/%m/%d}&queryEndDate={chunk_end:%Y/%m/%d}&commodityId={cid}")
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            text = urllib.request.urlopen(req, timeout=60).read().decode("big5", "replace")
            for row in list(csv.reader(io.StringIO(text)))[1:]:
                if len(row) < 14: continue
                date = row[0].strip().replace("/", "-"); item = row[2].strip()
                if not date or not item: continue
                day = by_date.setdefault(date, {"date": date, "futures": [], "options": [], "putCall": None})
                day["futures"] = [x for x in day["futures"]
                                  if not (x["contract"] == code and x["item"] == item)]
                day["futures"].append({"contract": code, "item": item,
                    "oiNet": num(row[13]), "tradeNet": num(row[7]),
                    "oiLong": num(row[9]), "oiShort": num(row[11])})
                got.append(date)
    except Exception as e:
        errors.append(f"期貨法人歷史回補: {e}")
        print(f"[warn] 期貨法人歷史回補失敗保留既有：{e}", file=sys.stderr)
    # 期貨總未平倉（散戶多空比分母）＋台指期近月收盤：每日行情下載 CSV
    try:
        end = datetime.now(TAIPEI).date()
        while end.weekday() >= 5: end -= timedelta(days=1)
        for cid in ["TX", "MTX", "TMF"]:
         for back in (0, 30):
            start = end - timedelta(days=back + 29); chunk_end = end - timedelta(days=back)
            url = ("https://www.taifex.com.tw/cht/3/futDataDown?down_type=1"
                   f"&commodity_id={cid}&queryStartDate={start:%Y/%m/%d}&queryEndDate={chunk_end:%Y/%m/%d}")
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            text = urllib.request.urlopen(req, timeout=60).read().decode("big5", "replace")
            best = {}; seen_oi = set()
            for row in list(csv.reader(io.StringIO(text)))[1:]:
                if len(row) < 18 or row[17].strip() != "一般": continue
                date = row[0].strip().replace("/", "-"); oi = num(row[11]); vol = num(row[9]) or 0
                if not date or oi is None: continue
                day = by_date.setdefault(date, {"date": date, "futures": [], "options": [], "putCall": None})
                if (date, cid) not in seen_oi:
                    seen_oi.add((date, cid)); day.setdefault("futOi", {})[cid] = 0
                day["futOi"][cid] += oi
                if cid == "TX" and vol >= best.get(date, -1):
                    best[date] = vol; day["txfClose"] = num(row[6])
                got.append(date)
    except Exception as e:
        errors.append(f"期貨總未平倉回補: {e}")
        print(f"[warn] 期貨總未平倉回補失敗保留既有：{e}", file=sys.stderr)
    days = [by_date[d] for d in sorted(by_date)][-120:]
    now_str = datetime.now(TAIPEI).strftime("%Y-%m-%d %H:%M")
    if not got:
        # 全失敗：保留既有 days 與原 updatedAt（不刷時間冒充更新），
        # 但把失敗寫進檔案的 errors/lastAttemptAt，事後看得到。
        print("[warn] 期權籌碼全部來源失敗，保留既有資料並記錄錯誤",
              file=sys.stderr)
        out = {"days": days,
               "updatedAt": prev_out.get("updatedAt"),
               "errors": errors or ["期權籌碼全部來源無資料"],
               "lastAttemptAt": now_str}
        with open(out_path, "w", encoding="utf-8") as f:
            json.dump(out, f, ensure_ascii=False)
        return 0
    out = {"days": days, "updatedAt": now_str,
           "errors": errors, "lastAttemptAt": now_str}
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False)
    print(f"[ok] 期權籌碼 累積{len(days)}日 最新{days[-1]['date'] if days else '無'} 本次抓到{sorted(set(got))}")
    return 0

if __name__ == "__main__":
    sys.exit(main())
