#!/usr/bin/env python3
"""commit/push 衝突重試時的防回退合併。

各 workflow 在執行期間若有其他 bot 先 commit，舊流程是 reset 到最新
origin/main 後把本輪產出整批蓋回去——本輪 checkout 較舊時，會把別人
剛進站的新資料（法人快速通道、主動ETF快照、每日彙整、重訊）蓋回舊版，
要等下一輪排程才恢復，晚間即時性就斷在這裡。

本腳本在還原本輪產出後執行：origin 版（第一參數目錄）與還原後 data/
（第二參數）逐檔比較，日期較新的欄位組保留 origin 版：
  - origin 的 stocks dataDate 較新：整批 data/ 回到 origin（本輪作廢，
    下一輪排程以新版為基準重抓），避免整站日期倒退。
  - stocks.json：法人/融資/借券/主力/家數差/分點榜/主動ETF/外資持股/
    大戶/ETF淨值等欄位組，依各自日期新者勝。
  - market.json：法人金額依 institutionalDate 新者勝。
  - digest.json：date 較新、或同日 generatedAt 較新者勝。
  - calendar.json：重訊/除權息/股利發放日聯集合併（同鍵留全文較長者）。
  - active_etf_history.json：逐 ETF 逐揭露日聯集，同日 origin 勝
    （專用深驗證通道的修正不得被完整管線舊快取蓋回）。
  - broker_cache.json：主力/家數差/分點榜三組依各自日期新者勝。
  - derivatives/inst_history/branch_history/txf_history 逐日聯集、
    txf_intraday 新者勝，避免本輪舊快取蓋掉別人剛進站的期權/歷史資料。
  - manual_override.json 永遠以 origin 為準（輸入不是產出）。
任何一檔解析失敗就跳過該檔、不擋 commit（下一輪排程會再補）。
"""
import json
import os
import shutil
import sys

# stocks.json 欄位組：(日期欄位, 同組欄位)
STOCK_GROUPS = [
    ("instDate", ["foreignNet", "trustNet", "dealerNet", "dealerHedgeNet",
                  "instNet", "instDate"]),
    ("marginDate", ["marginChange", "shortChange", "marginBalance",
                    "shortBalance", "shortMarginRatio", "marginDate"]),
    ("sblDate", ["sblNet", "sblDate"]),
    ("brokerDate", ["brokerMainNet", "brokerDate", "brokerSource",
                    "brokerConcentration"]),
    ("brokerDiffDate", ["brokerBuySellDiff", "brokerDiffDate",
                        "brokerDiff5d", "brokerDiffDays"]),
    ("branchTopDate", ["branchTopDate", "odBuy", "odBuyNet", "odShare",
                       "odFlip", "odFlipPrevDate", "accBuy"]),
    ("activeEtfDate", ["activeEtfBuyLots", "activeEtfAdjLots",
                       "activeEtfDetail", "activeEtfDate"]),
    ("foreignHoldingDate", ["foreignHoldingRatio", "foreignHoldingDate"]),
    ("holderDate", ["bigHolder400Ratio", "bigHolder1000Ratio",
                    "smallHolder10Ratio", "shareholderCount", "holderDate"]),
    ("etfNavDate", ["etfIndex", "etfType", "etfNav", "etfPremium",
                    "etfTopHoldings", "etfHoldingsDate", "etfNavDate"]),
    ("priceDate", ["close", "changePct", "volume", "turnoverValue",
                   "open", "high", "low", "priceDate"]),
    # 連三買/自訂連買（gf）：舊版管線 run 不得把新欄位整批蓋掉
    ("tripleBuyDate", ["tripleBuyCat", "tripleBuyDate", "mainBuy3"]),
    ("mainStreakDate", ["mainStreak", "mainStreakDate"]),
    ("foreignStreakDate", ["foreignStreak", "foreignStreakDate"]),
    ("trustStreakDate", ["trustStreak", "trustStreakDate"]),
]

BROKER_GROUPS = [
    ("brokerDate", ["brokerMainNet", "brokerDate", "brokerSource",
                    "mainFetchedAt"]),
    ("brokerDiffDate", ["brokerBuySellDiff", "brokerDiffDate",
                        "brokerDiff5d", "brokerDiffDays", "diffFetchedAt"]),
    ("branchTopDate", ["branchBuyTop", "branchSellTop", "branchTopDate",
                       "prevBranchBuyTop", "prevBranchTopDate",
                       "branchBuyHistory", "branchFetchedAt"]),
]


def load(path):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


def save(path, obj, compact=False):
    with open(path, "w", encoding="utf-8") as f:
        if compact:
            json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))
        else:
            json.dump(obj, f, ensure_ascii=False, indent=1)


def merge_groups(cur, origin, groups):
    """cur/origin 為同一個股 dict；origin 欄位組日期較新時整組覆蓋。回傳改動數。"""
    changed = 0
    for date_key, fields in groups:
        o_date = str(origin.get(date_key) or "")
        c_date = str(cur.get(date_key) or "")
        if o_date and o_date > c_date:
            for k in fields:
                if k in origin:
                    cur[k] = origin[k]
                else:
                    cur.pop(k, None)
            changed += 1
    return changed


def main():
    if len(sys.argv) != 3:
        print("用法: merge_newer_data.py <origin-data-dir> <data-dir>",
              file=sys.stderr)
        return 2
    origin_dir, data_dir = sys.argv[1], sys.argv[2]

    def opath(name):
        return os.path.join(origin_dir, name)

    def dpath(name):
        return os.path.join(data_dir, name)

    # manual_override 永遠 origin 勝
    if os.path.exists(opath("manual_override.json")):
        shutil.copyfile(opath("manual_override.json"),
                        dpath("manual_override.json"))

    o_stocks, c_stocks = load(opath("stocks.json")), load(dpath("stocks.json"))
    o_date = ((o_stocks or {}).get("meta") or {}).get("dataDate") or ""
    c_date = ((c_stocks or {}).get("meta") or {}).get("dataDate") or ""
    if o_date and c_date and o_date > c_date:
        # origin 已是較新交易日：本輪整批作廢，data/ 回到 origin，
        # commit 步驟會判定無變動略過，下一輪以新版重抓。
        for name in os.listdir(origin_dir):
            src = opath(name)
            if os.path.isfile(src):
                shutil.copyfile(src, dpath(name))
        print(f"[merge-guard] origin 資料日 {o_date} 較新於本輪 {c_date}，"
              "整批保留 origin，本輪產出作廢")
        return 0

    # stocks.json 逐檔欄位組新者勝
    if isinstance(o_stocks, dict) and isinstance(c_stocks, dict):
        o_map = {s.get("code"): s for s in o_stocks.get("stocks") or []}
        changed = 0
        for s in c_stocks.get("stocks") or []:
            o = o_map.get(s.get("code"))
            if o:
                changed += merge_groups(s, o, STOCK_GROUPS)
        if changed:
            meta = c_stocks.setdefault("meta", {})
            dates = [s["instDate"] for s in c_stocks.get("stocks") or []
                     if s.get("instDate")]
            if dates:
                meta["instDate"] = max(dates)
                meta["instDateMin"] = min(dates)
            save(dpath("stocks.json"), c_stocks)
            print(f"[merge-guard] stocks.json 保留 origin 較新欄位組 {changed} 組")

    # market.json 法人金額新者勝
    o_mkt, c_mkt = load(opath("market.json")), load(dpath("market.json"))
    if isinstance(o_mkt, dict) and isinstance(c_mkt, dict):
        if (o_mkt.get("institutionalDate") or "") > \
                (c_mkt.get("institutionalDate") or ""):
            c_mkt["institutional"] = o_mkt.get("institutional")
            c_mkt["institutionalDate"] = o_mkt.get("institutionalDate")
            save(dpath("market.json"), c_mkt)
            print("[merge-guard] market.json 法人金額保留 origin 較新版")

    # digest.json 新者勝（日期優先，同日比產生時間）
    o_dig, c_dig = load(opath("digest.json")), load(dpath("digest.json"))
    if isinstance(o_dig, dict) and isinstance(c_dig, dict):
        o_key = (o_dig.get("date") or "", o_dig.get("generatedAt") or "")
        c_key = (c_dig.get("date") or "", c_dig.get("generatedAt") or "")
        if o_key > c_key:
            shutil.copyfile(opath("digest.json"), dpath("digest.json"))
            print(f"[merge-guard] digest.json 保留 origin 較新版 {o_key}")

    # calendar.json 聯集合併
    o_cal, c_cal = load(opath("calendar.json")), load(dpath("calendar.json"))
    if isinstance(o_cal, dict) and isinstance(c_cal, dict):
        def ann_key(x):
            return (x.get("date"), x.get("time"), x.get("code"),
                    "".join(str(x.get("title") or "").split()))
        merged = {}
        for x in (c_cal.get("announcements") or []) + \
                (o_cal.get("announcements") or []):
            k = ann_key(x)
            if k not in merged or len(x.get("body") or "") > \
                    len(merged[k].get("body") or ""):
                merged[k] = x
        anns = sorted(merged.values(),
                      key=lambda x: (x.get("date", ""), x.get("time", "")),
                      reverse=True)[:10000]
        ex = {}
        for x in (o_cal.get("exdiv") or []) + (c_cal.get("exdiv") or []):
            ex[(x.get("date"), x.get("code"))] = x  # 本輪版同鍵勝（較新抓取）
        pay = {}
        for x in (o_cal.get("dividendPay") or []) + \
                (c_cal.get("dividendPay") or []):
            pay[(x.get("code"), x.get("exDate"), x.get("payDate"))] = x
        out = {
            "updatedAt": max(c_cal.get("updatedAt") or "",
                             o_cal.get("updatedAt") or ""),
            "exdiv": sorted(ex.values(),
                            key=lambda x: (x.get("date", ""), x.get("code", ""))),
            "announcements": anns,
            "dividendPay": sorted(pay.values(),
                                  key=lambda x: (x.get("payDate", ""),
                                                 x.get("code", ""))),
        }
        if out != c_cal:
            save(dpath("calendar.json"), out)
            print("[merge-guard] calendar.json 聯集合併完成")

    # active_etf_history.json 逐日聯集，同日 origin 勝
    o_ae = load(opath("active_etf_history.json"))
    c_ae = load(dpath("active_etf_history.json"))
    if isinstance(o_ae, dict) and isinstance(c_ae, dict):
        changed = 0
        for etf, snaps in o_ae.items():
            if not isinstance(snaps, dict):
                continue
            cur = c_ae.setdefault(etf, {})
            for day, snap in snaps.items():
                if cur.get(day) != snap:
                    cur[day] = snap
                    changed += 1
        if changed:
            save(dpath("active_etf_history.json"), c_ae, compact=True)
            print(f"[merge-guard] active_etf_history 保留 origin 快照 {changed} 筆")

    # derivatives.json 逐日聯集：同日取欄位較完整者（平手 origin 勝），
    # updatedAt 取較新者，errors 跟著較新的一次嘗試走。
    o_dv, c_dv = load(opath("derivatives.json")), load(dpath("derivatives.json"))
    if isinstance(o_dv, dict) and isinstance(c_dv, dict):
        def day_rich(d):
            return sum(1 for k in ("futures", "options", "putCall",
                                   "largeOpt", "futOi", "txfClose")
                       if d.get(k))
        merged_days = {}
        for d in c_dv.get("days") or []:
            if isinstance(d, dict) and d.get("date"):
                merged_days[d["date"]] = d
        changed = 0
        for d in o_dv.get("days") or []:
            if not isinstance(d, dict) or not d.get("date"):
                continue
            cur = merged_days.get(d["date"])
            if cur is None or day_rich(d) >= day_rich(cur):
                if cur != d:
                    merged_days[d["date"]] = d
                    changed += 1
        out = dict(c_dv)
        out["days"] = [merged_days[d] for d in sorted(merged_days)][-120:]
        if (o_dv.get("updatedAt") or "") > (c_dv.get("updatedAt") or ""):
            out["updatedAt"] = o_dv.get("updatedAt")
            if "errors" in o_dv:
                out["errors"] = o_dv["errors"]
            if "lastAttemptAt" in o_dv:
                out["lastAttemptAt"] = o_dv["lastAttemptAt"]
        if out != c_dv:
            save(dpath("derivatives.json"), out, compact=True)
            print(f"[merge-guard] derivatives 逐日聯集（origin 補 {changed} 日）")

    # inst_history.json 逐股逐日聯集，同日 origin 勝
    o_ih, c_ih = load(opath("inst_history.json")), load(dpath("inst_history.json"))
    if isinstance(o_ih, dict) and isinstance(c_ih, dict):
        changed = 0
        series = c_ih.setdefault("series", {})
        for code, days_map in (o_ih.get("series") or {}).items():
            if not isinstance(days_map, dict):
                continue
            cur = series.setdefault(code, {})
            for day, val in days_map.items():
                if cur.get(day) != val:
                    cur[day] = val
                    changed += 1
        dates = sorted(set(c_ih.get("dates") or []) |
                       set(o_ih.get("dates") or []))
        if changed or dates != (c_ih.get("dates") or []):
            c_ih["dates"] = dates
            save(dpath("inst_history.json"), c_ih, compact=True)
            print(f"[merge-guard] inst_history 聯集（origin 補 {changed} 筆）")

    # branch_history.json 逐股逐日聯集，同日 origin 勝，保留近 10 日
    o_bh, c_bh = load(opath("branch_history.json")), load(dpath("branch_history.json"))
    if isinstance(o_bh, dict) and isinstance(c_bh, dict):
        changed = 0
        for code, rows in o_bh.items():
            if not isinstance(rows, list):
                continue
            by_day = {r["date"]: r for r in c_bh.get(code) or []
                      if isinstance(r, dict) and r.get("date")}
            for r in rows:
                if isinstance(r, dict) and r.get("date") and \
                        by_day.get(r["date"]) != r:
                    by_day[r["date"]] = r
                    changed += 1
            c_bh[code] = [by_day[d] for d in sorted(by_day)][-10:]
        if changed:
            save(dpath("branch_history.json"), c_bh, compact=True)
            print(f"[merge-guard] branch_history 聯集（origin 補 {changed} 筆）")

    # txf_history.json 逐日聯集，同日 origin 勝；txf_intraday 新者勝
    o_tx, c_tx = load(opath("txf_history.json")), load(dpath("txf_history.json"))
    if isinstance(o_tx, dict) and isinstance(c_tx, dict):
        by_day = {}
        for r in c_tx.get("rows") or []:
            if isinstance(r, dict) and r.get("date"):
                by_day[(r["date"], r.get("contract") or "")] = r
        changed = 0
        for r in o_tx.get("rows") or []:
            if not isinstance(r, dict) or not r.get("date"):
                continue
            key = (r["date"], r.get("contract") or "")
            if by_day.get(key) != r:
                by_day[key] = r
                changed += 1
        out = dict(c_tx)
        out["rows"] = [by_day[k] for k in sorted(by_day)]
        out["updatedAt"] = max(c_tx.get("updatedAt") or "",
                               o_tx.get("updatedAt") or "")
        if out != c_tx:
            save(dpath("txf_history.json"), out, compact=True)
            print(f"[merge-guard] txf_history 聯集（origin 補 {changed} 筆）")
    o_ti, c_ti = load(opath("txf_intraday.json")), load(dpath("txf_intraday.json"))
    if isinstance(o_ti, dict) and isinstance(c_ti, dict):
        o_key = (o_ti.get("date") or "", o_ti.get("updatedAt") or "")
        c_key = (c_ti.get("date") or "", c_ti.get("updatedAt") or "")
        if o_key > c_key:
            shutil.copyfile(opath("txf_intraday.json"),
                            dpath("txf_intraday.json"))
            print("[merge-guard] txf_intraday 保留 origin 較新版")

    # 盤中即時三檔新者勝（gm）：整批 data/ commit 的舊 checkout 不得把
    # intraday 剛進站的即時報價/分時蓋回前一交易日（庫存顯示舊價根因之一）
    for name in ("live_quotes.json",):
        o_v, c_v = load(opath(name)), load(dpath(name))
        if isinstance(o_v, dict) and isinstance(c_v, dict):
            o_key = (o_v.get("date") or "", o_v.get("updatedAt") or "")
            c_key = (c_v.get("date") or "", c_v.get("updatedAt") or "")
            if o_key > c_key:
                shutil.copyfile(opath(name), dpath(name))
                print(f"[merge-guard] {name} 保留 origin 較新版 {o_key}")
    # gq：分時檔改逐點聯集（同日）：舊 checkout 的輪次 updatedAt 較晚
    # 整檔新者勝會洗掉已累積的分時點（12/28 只剩 1~2 點根因之一）。
    # 同 bucket 以 updatedAt 較新的一方為準，缺的點互相補齊；不同日
    # 以日期新者整檔勝。
    for name, key in (("stock_intraday.json", "points"),
                      ("taiex_intraday.json", "points")):
        o_v, c_v = load(opath(name)), load(dpath(name))
        if not (isinstance(o_v, dict) and isinstance(c_v, dict)):
            continue
        if (o_v.get("date") or "") != (c_v.get("date") or ""):
            if (o_v.get("date") or "") > (c_v.get("date") or ""):
                shutil.copyfile(opath(name), dpath(name))
                print(f"[merge-guard] {name} 保留 origin 較新日 {o_v.get('date')}")
            continue
        newer, older = (o_v, c_v) if (o_v.get("updatedAt") or "") >= \
            (c_v.get("updatedAt") or "") else (c_v, o_v)
        out = dict(newer)
        if name == "stock_intraday.json":
            merged = {}
            for src in (older.get(key) or {}, newer.get(key) or {}):
                for code, lst in src.items():
                    by_t = {r[0]: r for r in merged.get(code, [])}
                    for r in lst or []:
                        by_t[r[0]] = r
                    merged[code] = [by_t[t] for t in sorted(by_t)]
            out[key] = merged
        else:
            by_t = {}
            for src in (older.get(key) or [], newer.get(key) or []):
                for r in src:
                    if isinstance(r, dict) and r.get("t"):
                        by_t[r["t"]] = r
            out[key] = [by_t[t] for t in sorted(by_t)]
        out["updatedAt"] = max(o_v.get("updatedAt") or "",
                               c_v.get("updatedAt") or "")
        if out != c_v:
            save(dpath(name), out, compact=True)
            print(f"[merge-guard] {name} 分時點聯集合併")

    # broker_cache.json 三組新者勝
    o_bc, c_bc = load(opath("broker_cache.json")), load(dpath("broker_cache.json"))
    if isinstance(o_bc, dict) and isinstance(c_bc, dict):
        changed = 0
        for code, o in o_bc.items():
            if not isinstance(o, dict):
                continue
            cur = c_bc.setdefault(code, {})
            changed += merge_groups(cur, o, BROKER_GROUPS)
        if changed:
            save(dpath("broker_cache.json"), c_bc, compact=True)
            print(f"[merge-guard] broker_cache 保留 origin 較新欄位組 {changed} 組")

    return 0


if __name__ == "__main__":
    sys.exit(main())
