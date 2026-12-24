#!/usr/bin/env python3
"""股票面額變更（拆股）自動偵測（Chia 2026-12-24「全部有分割的公司自動處理」）。

fp 版靠手動名單 20 檔；本程式定期從官方來源自動偵測新拆股公司，
寫入 data/splits.json，前端 js/app.js 與 pipeline scripts/fetch_data.py
讀取後與內建已查證名單（seed，優先）合併，自動調整每股數據，
不再靠手動加名單。來源（各自獨立 try/except，失敗保留既有 splits.json，
不編造）：
1. data/calendar.json 重訊（MOPS 第53款面額變更公告）：變更前/後面額＋
   新股票上市(櫃)買賣日，生效前即可偵測（如騰雲6870 2026-12-28 1拆4）。
   董事會決議階段（尚無生效日）列 pending，不調整。
2. 櫃買中心「採彈性面額之上(興)櫃公司資訊」：上櫃/興櫃歷史變更日期與
   面額序列，倍數=前一面額÷新面額（首筆前一面額以10元計）。
3. 證交所「變更股票面額預告表」TWTB7U：上市即將/近期變更，含換股率。
4. 上市/上櫃公司基本資料普通股每股面額快照比對：面額與上次快照不同
   且無已知事件者，自動新增事件（倍數=舊面額÷新面額）兜底。
firstRestated（季報累計 EPS 首個已重編季度）以 quarterly_history.json
隱含股數（淨利÷EPS）跳變自動推定；尚未跳變（未生效/季報未出）先以
生效日所在季度暫定，每輪重推。divThrough 預設生效年前一年。
既有事件永不刪除（union 合併），來源暫時抓不到不會讓調整消失。
"""
import html
import json
import os
import re
import statistics
import sys
import time
import urllib.request
from datetime import datetime, timezone, timedelta

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
TPE = timezone(timedelta(hours=8))
UA = {"User-Agent": "Mozilla/5.0 (tidebot-public splits fetch)",
      "Accept-Encoding": "identity", "Connection": "close"}

# fp 已查證 20 檔（seed 在 fetch_data.py / app.js，優先於自動偵測）；
# 此處僅供覆蓋稽核列印，不參與調整。
SEED_CODES = {"2327", "3086", "3093", "4747", "4763", "5278", "5314",
              "5536", "5904", "6415", "6548", "6613", "6763", "6919",
              "6949", "7780", "8422", "8476", "8932", "8937"}


def fetch_text(url, timeout=30):
    last = None
    for i in range(3):
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read().decode("utf-8", "replace")
        except Exception as e:
            last = e
            time.sleep(2 * (i + 1))
    raise last


def fetch_json(url, timeout=30):
    return json.loads(fetch_text(url, timeout))


def load_json(name, default):
    try:
        with open(os.path.join(DATA, name), encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default


def roc_date(y, m, d):
    return f"{int(y) + 1911:04d}-{int(m):02d}-{int(d):02d}"


def quarter_of(date_iso):
    y, m = int(date_iso[:4]), int(date_iso[5:7])
    return f"{y}Q{(m - 1) // 3 + 1}"


def add_event(events, code, date, factor, source):
    """events: {code: {date: [date, factor, source]}}，同日以較可信來源覆蓋倍數。"""
    if not code or not date or not factor or factor == 1:
        return
    rank = {"mops": 3, "twse-forecast": 3, "tpex-flexible": 2, "basic-info": 1}
    cur = events.setdefault(code, {}).get(date)
    if cur is None or rank.get(source, 0) >= rank.get(cur[2], 0):
        events[code][date] = [date, round(float(factor), 6), source]


def parse_announcements(events, pending):
    """來源1：calendar.json 重訊面額變更公告。"""
    cal = load_json("calendar.json", {})
    n = 0
    for a in cal.get("announcements") or []:
        code = str(a.get("code") or "").strip()
        title = str(a.get("title") or "")
        body = str(a.get("body") or "")
        if not re.fullmatch(r"\d{4}", code):
            continue
        if "面額" not in title and "面額變更" not in body:
            continue
        before = after = None
        m = re.search(r"變更前面額[:：]\s*新台幣\s*([\d.]+)", body)
        m2 = re.search(r"變更後面額[:：]\s*新台幣\s*([\d.]+)", body)
        if m and m2:
            before, after = float(m.group(1)), float(m2.group(1))
        if before is None:
            m = re.search(r"面額由「?新台幣\s*([\d.]+)\s*元」?變更為「?新台幣\s*([\d.]+)\s*元」?",
                          title + "\n" + body)
            if m:
                before, after = float(m.group(1)), float(m.group(2))
        if before is None:
            m = re.search(r"原每股面額新台幣\s*([\d.]+)\s*元", body)
            m2 = re.search(r"新每股面額新台幣\s*([\d.]+)\s*元", body)
            if m and m2:
                before, after = float(m.group(1)), float(m2.group(1))
        if not before or not after or before == after:
            continue
        date = None
        for pat in (r"新股票上市買賣日[^民\n]*民國\s*(\d{2,3})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日",
                    r"新股票上櫃買賣日[^民\n]*民國\s*(\d{2,3})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日",
                    r"新股票上市開始買賣[^民\n]*民國\s*(\d{2,3})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日",
                    r"新股票開始櫃檯買賣[^民\n]*民國\s*(\d{2,3})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日"):
            dm = re.search(pat, body)
            if dm:
                date = roc_date(*dm.groups())
                break
        if date:
            add_event(events, code, date, before / after, "mops")
            n += 1
        else:
            pending.append({"code": code, "name": a.get("name"),
                            "factor": round(before / after, 6),
                            "announcedAt": a.get("date"),
                            "title": title[:80]})
    return n


def _cells(tr):
    return [" ".join(html.unescape(re.sub(r"<[^>]+>", " ", c)).split())
            for c in re.findall(r"<td[^>]*>(.*?)</td>", tr, re.S | re.I)]


def parse_tpex_flexible(events):
    """來源2：櫃買中心彈性面額清單（歷史變更日期＋面額序列）。"""
    page = fetch_text(
        "https://www.tpex.org.tw/zh-tw/mainboard/listed/flexible-face-value.html")
    n = 0
    for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", page, re.S | re.I):
        cells = _cells(tr)
        joined = " ".join(cells)
        if "本國企業" not in joined:  # 外國企業面額非新台幣/無變更日，不調整
            continue
        code = next((c for c in cells if re.fullmatch(r"\d{4}", c)), None)
        if not code:
            continue
        dates = [roc_date(*m) for m in
                 re.findall(r"(\d{2,3})\.(\d{2})\.(\d{2})", joined)]
        pars = [float(x) for x in re.findall(r"新台幣\s*([\d.]+)\s*元", joined)]
        # 上(興)櫃日期在變更日期之前；變更日期與面額一一對應，取最後 len(pars) 個日期
        if not pars or len(dates) < len(pars):
            continue
        dates = dates[-len(pars):]
        prev = 10.0
        for date, par in zip(dates, pars):
            if par and par != prev:
                add_event(events, code, date, prev / par, "tpex-flexible")
                n += 1
            prev = par
    if n == 0:
        raise ValueError("彈性面額清單解析不到任何變更事件（版面可能改版）")
    return n


def parse_twse_forecast(events):
    """來源3：證交所變更股票面額預告表（上市即將/近期）。"""
    page = fetch_text(
        "https://www.twse.com.tw/exchangeReport/TWTB7U?response=html")
    n = 0
    for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", page, re.S | re.I):
        cells = _cells(tr)
        if len(cells) < 7:
            continue
        code_idx = next((i for i, c in enumerate(cells)
                         if re.fullmatch(r"\d{4}", c)), None)
        code = cells[code_idx] if code_idx is not None else None
        dates = [roc_date(*m) for m in
                 re.findall(r"(\d{2,3})/(\d{1,2})/(\d{1,2})", " ".join(cells))]
        nums = []
        for c in cells[(code_idx or 0) + 1:]:  # 代號本身是數字，跳過
            if re.fullmatch(r"\d{2,3}/\d{1,2}/\d{1,2}", c):
                continue
            try:
                nums.append(float(c.replace(",", "")))
            except ValueError:
                pass
        # 欄位：停止買賣日 代號 名稱 恢復買賣日 換股率 變更前面額 變更後面額…
        if not code or len(dates) < 2 or len(nums) < 3:
            continue
        factor = nums[0]
        if factor and factor != 1:
            add_event(events, code, dates[1], factor, "twse-forecast")
            n += 1
    return n


def fetch_par_snapshot():
    """來源4：上市/上櫃基本資料普通股每股面額。"""
    par = {}
    rows = fetch_json("https://openapi.twse.com.tw/v1/opendata/t187ap03_L")
    if not isinstance(rows, list) or len(rows) < 500:
        raise ValueError(f"上市公司基本資料筆數異常：{len(rows) if isinstance(rows, list) else type(rows)}")
    for r in rows:
        code = str(r.get("公司代號") or "").strip()
        m = re.search(r"([\d.]+)", str(r.get("普通股每股面額") or ""))
        if code and m:
            par[code] = float(m.group(1))
    rows = fetch_json("https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O")
    if not isinstance(rows, list) or len(rows) < 400:
        raise ValueError(f"上櫃公司基本資料筆數異常：{len(rows) if isinstance(rows, list) else type(rows)}")
    for r in rows:
        code = str(r.get("SecuritiesCompanyCode") or r.get("公司代號") or "").strip()
        val = None
        for k, v in r.items():
            if "par" in k.lower() or "面額" in k:
                m = re.search(r"([\d.]+)", str(v or ""))
                if m:
                    val = float(m.group(1))
                    break
        if code and val:
            par[code] = val
    return par


def derive_first_restated(code, date, factor, qcache, quarters):
    """隱含股數跳變推定首個已重編季度；找不到回傳 (生效季, False 暫定)。"""
    def implied(q):
        r = (qcache.get(q) or {}).get(code) or {}
        if r.get("net") and r.get("eps"):
            return abs(r["net"] / r["eps"])
        return None
    sq = quarter_of(date)
    # 掃描生效季前3季至後2季（季報快照時點不一，如康霈生效2025-07-21但2025Q1已重編）
    idx = [i for i, q in enumerate(quarters) if q <= sq]
    start = max(0, (idx[-1] if idx else len(quarters) - 1) - 3)
    for i in range(start, min(len(quarters), start + 6)):
        cur = implied(quarters[i])
        prev = [implied(quarters[j]) for j in range(max(0, i - 4), i)]
        prev = [p for p in prev if p]
        if cur and len(prev) >= 2 and cur / statistics.median(prev) >= factor * 0.65:
            return quarters[i], True
    return sq, False


def main():
    today = datetime.now(TPE).strftime("%Y-%m-%d")
    old = load_json("splits.json", {})
    events = {}
    # 既有事件永不刪除
    for code, evs in (old.get("events") or {}).items():
        for ev in evs:
            add_event(events, code, ev[0], ev[1], ev[4] if len(ev) > 4 else "kept")
    pending, status = [], {}

    try:
        status["mops"] = parse_announcements(events, pending)
    except Exception as e:
        status["mops"] = f"失敗：{e}"
    try:
        status["tpex-flexible"] = parse_tpex_flexible(events)
    except Exception as e:
        status["tpex-flexible"] = f"失敗：{e}"
    try:
        status["twse-forecast"] = parse_twse_forecast(events)
    except Exception as e:
        status["twse-forecast"] = f"失敗：{e}"

    par_snapshot = old.get("parSnapshot") or {}
    try:
        par = fetch_par_snapshot()
        for code, new_par in par.items():
            old_par = par_snapshot.get(code)
            if old_par and new_par and old_par != new_par:
                known = any(abs((datetime.fromisoformat(d) -
                                 datetime.fromisoformat(today)).days) <= 180
                            for d in events.get(code, {}))
                if not known:
                    add_event(events, code, today, old_par / new_par, "basic-info")
        par_snapshot = par
        status["basic-info"] = len(par)
    except Exception as e:
        status["basic-info"] = f"失敗：{e}"

    if not events and old.get("events"):
        print("[warn] 拆股偵測全來源無事件，保留既有 splits.json", file=sys.stderr)
        return 1

    qcache = load_json("quarterly_history.json", {})
    quarters = sorted(qcache)
    out_events, provisional = {}, []
    for code in sorted(events):
        lst = []
        for date, factor, source in sorted(events[code].values()):
            fr, confirmed = derive_first_restated(code, date, factor,
                                                  qcache, quarters)
            if not confirmed:
                provisional.append(f"{code}@{date}")
            lst.append([date, factor, fr, int(date[:4]) - 1, source])
        out_events[code] = lst

    # pending 去重（同檔同倍數留最新公告），已有生效事件者移除
    seen, pend = {}, []
    for p in sorted(pending, key=lambda x: x.get("announcedAt") or ""):
        seen[(p["code"], p["factor"])] = p
    for p in seen.values():
        if p["code"] not in out_events:
            pend.append(p)

    out = {
        "updatedAt": today,
        "events": out_events,
        "pending": pend,
        "parSnapshot": par_snapshot,
        "parNon10": sorted(c for c, v in par_snapshot.items() if v != 10),
        "provisionalFirstRestated": provisional,
        "sourceStatus": status,
    }
    with open(os.path.join(DATA, "splits.json"), "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    auto_codes = set(out_events)
    print(f"[ok] 拆股自動偵測 {len(auto_codes)} 檔 "
          f"{sum(len(v) for v in out_events.values())} 事件，來源狀態 {status}")
    print(f"     seed20檔自動來源涵蓋 {len(SEED_CODES & auto_codes)}/20"
          f"（未涵蓋 {sorted(SEED_CODES - auto_codes)} 靠 seed 已查證名單）")
    future = [(c, e[0], e[1]) for c, evs in out_events.items()
              for e in evs if e[0] > today]
    print(f"     未來生效 {future}；pending {[(p['code'], p['factor']) for p in pend]}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
