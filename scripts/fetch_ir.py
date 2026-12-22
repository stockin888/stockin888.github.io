#!/usr/bin/env python3
"""法人說明會（法說會）資料漸進補齊：MOPS 法人說明會一覽表 t100sb02_1。

每輪抓「本月＋下月」（即將召開與剛召開的場次不漏），再往回補
IR_BACKFILL_MONTHS 個尚未涵蓋的月份（預設 2 個月），慢慢把過去
12 個月的法說會補齊，不一次大量抓取。上市（sii）／上櫃（otc）分開抓，
單一來源失敗保留既有資料，不中斷、不編造。

輸出 data/ir_conferences.json：
  {updatedAt, monthsCovered: ["2026-10", ...], coveredCodes, totalEvents,
   stocks: {code: [{date, time, place, summary, pdf, pdfEn, video}, ...]}}
每檔保留近 400 天內與未來場次（依日期排序）。簡報檔名組官方連結
https://mopsov.twse.com.tw/nas/STR/<檔名>（前端組裝）。
只用 Python 標準函式庫。
"""
import html
import json
import os
import re
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone, timedelta

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
TPE = timezone(timedelta(hours=8))
UA = {"User-Agent": "Mozilla/5.0 (tidebot-public ir fetch)",
      "Accept-Encoding": "identity", "Connection": "close",
      "Referer": "https://mopsov.twse.com.tw/mops/web/t100sb02_1",
      "Content-Type": "application/x-www-form-urlencoded"}
BACKFILL_MONTHS = int(os.environ.get("IR_BACKFILL_MONTHS", "2"))
KEEP_MONTHS = 12  # 往回補齊目標：過去 12 個月


def month_key(y, m):
    return f"{y:04d}-{m:02d}"


def shift_month(y, m, delta):
    idx = y * 12 + (m - 1) + delta
    return idx // 12, idx % 12 + 1


def fetch_month(typek, y, m):
    """抓某市場某月全部法說會列。回傳 list of dict。"""
    form = {"encodeURIComponent": "1", "step": "1", "firstin": "1",
            "off": "1", "TYPEK": typek, "year": str(y - 1911),
            "month": str(m), "co_id": ""}
    last = None
    page = None
    for i in range(4):
        try:
            req = urllib.request.Request(
                "https://mopsov.twse.com.tw/mops/web/ajax_t100sb02_1",
                data=urllib.parse.urlencode(form).encode(), headers=UA)
            with urllib.request.urlopen(req, timeout=40) as r:
                page = r.read().decode("utf-8", "replace")
            break
        except Exception as e:
            last = e
            time.sleep(3 * (i + 1))
    if page is None:
        raise last
    out = []
    for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", page, re.S | re.I):
        cells = re.findall(r"<td[^>]*>(.*?)</td>", tr, re.S | re.I)
        if len(cells) < 6:
            continue
        txt = [" ".join(html.unescape(re.sub(r"<[^>]+>", " ", c)).split())
               for c in cells]
        code, name, date_s, time_s, place, summary = txt[:6]
        if not re.fullmatch(r"\d{4}", code):
            continue
        dm = re.match(r"(\d{2,3})/(\d{1,2})/(\d{1,2})", date_s)
        if not dm:
            continue
        date = (f"{int(dm.group(1)) + 1911:04d}-{int(dm.group(2)):02d}"
                f"-{int(dm.group(3)):02d}")
        tm = re.match(r"(\d{1,2}):(\d{2})", time_s)
        item = {"date": date,
                "time": f"{int(tm.group(1)):02d}:{tm.group(2)}" if tm else "",
                "place": place[:120], "summary": summary[:300]}
        pdf = txt[6] if len(txt) > 6 else ""
        pdf_en = txt[7] if len(txt) > 7 else ""
        if re.fullmatch(r"[\w.-]+\.(pdf|pptx?|xlsx?)", pdf, re.I):
            item["pdf"] = pdf
        if re.fullmatch(r"[\w.-]+\.(pdf|pptx?|xlsx?)", pdf_en, re.I):
            item["pdfEn"] = pdf_en
        video_cell = txt[9] if len(txt) > 9 else ""
        vm = re.search(r"https?://[^\s]+", video_cell)
        if vm and "未輸" not in vm.group(0):
            item["video"] = vm.group(0)[:300]
        out.append((code, item))
    return out


def main():
    path = os.path.join(DATA, "ir_conferences.json")
    old = {}
    try:
        with open(path, encoding="utf-8") as f:
            old = json.load(f)
    except Exception:
        pass
    stocks = old.get("stocks") or {}
    covered = set(old.get("monthsCovered") or [])

    now = datetime.now(TPE)
    # 本輪目標月份：本月、下月（新場次）＋往回未涵蓋的月份（漸進補齊）
    targets = [(now.year, now.month), shift_month(now.year, now.month, 1)]
    backfilled = 0
    for back in range(1, KEEP_MONTHS + 1):
        if backfilled >= BACKFILL_MONTHS:
            break
        y, m = shift_month(now.year, now.month, -back)
        if month_key(y, m) not in covered:
            targets.append((y, m))
            backfilled += 1

    fetched_months = []
    any_ok = False
    for (y, m) in targets:
        ok = True
        got = 0
        for typek in ("sii", "otc"):
            try:
                rows = fetch_month(typek, y, m)
            except Exception as e:
                print(f"法說會 {month_key(y, m)} {typek} 抓取失敗：{e}")
                ok = False
                continue
            for code, item in rows:
                lst = stocks.setdefault(code, [])
                key = (item["date"], item["time"], item["summary"][:40])
                for i, x in enumerate(lst):
                    if (x.get("date"), x.get("time"),
                            str(x.get("summary") or "")[:40]) == key:
                        lst[i] = {**x, **item}  # 新抓到的欄位（簡報/影音）補上
                        break
                else:
                    lst.append(item)
                got += 1
            time.sleep(0.5)
        # 過去月份抓到 0 場多半是被擋/版面變動的空頁，不得標已涵蓋後永遠不補；
        # 本月/下月可能真的還沒公告，0 場仍算抓取成功（每輪都會重抓）。
        is_past = (y, m) < (now.year, now.month)
        if ok and is_past and got == 0:
            ok = False
            print(f"法說會 {month_key(y, m)} 過去月份 0 場，疑空頁，不標涵蓋下輪續抓")
        if ok:
            any_ok = True
            covered.add(month_key(y, m))
            fetched_months.append(month_key(y, m))
        print(f"法說會 {month_key(y, m)}：{got} 場{'（已涵蓋）' if ok else '（部分失敗，下輪續抓）'}")

    # 只保留近 400 天與未來場次，控制檔案大小；空清單移除
    cutoff = (now - timedelta(days=400)).strftime("%Y-%m-%d")
    total = 0
    for code in list(stocks):
        lst = [x for x in stocks[code] if (x.get("date") or "") >= cutoff]
        lst.sort(key=lambda x: (x.get("date", ""), x.get("time", "")))
        if lst:
            stocks[code] = lst
            total += len(lst)
        else:
            del stocks[code]
    # monthsCovered 只留近 KEEP_MONTHS+1 個月，避免無限累積
    floor = month_key(*shift_month(now.year, now.month, -KEEP_MONTHS))
    covered = sorted(k for k in covered if k >= floor)

    if not any_ok and old.get("updatedAt"):
        print("法說會全部月份抓取失敗，保留既有 ir_conferences.json 不覆蓋。")
        return
    obj = {
        "updatedAt": now.strftime("%Y-%m-%d %H:%M"),
        "monthsCovered": covered,
        "coveredCodes": len(stocks),
        "totalEvents": total,
        "stocks": stocks,
    }
    os.makedirs(DATA, exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))
    print(f"法說會涵蓋 {len(stocks)} 家公司、{total} 場，"
          f"月份 {covered[0] if covered else '—'} 起共 {len(covered)} 個月，"
          f"本輪抓 {fetched_months}，更新時間 {obj['updatedAt']}")


if __name__ == "__main__":
    main()
