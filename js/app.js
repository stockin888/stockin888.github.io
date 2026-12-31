
/* 所有表格點表頭排序（再點一次反向） */
document.addEventListener("click", e => {
  const th = e.target.closest && e.target.closest("th");
  if (!th) return;
  const table = th.closest("table"); if (!table || !table.tBodies.length) return;
  if (table.classList.contains("inventory-table")) return; // 庫存表用自己的排序（重繪＋即時值）
  const idx = [...th.parentNode.children].indexOf(th);
  const dir = th.dataset.sortDir === "desc" ? 1 : -1;
  table.querySelectorAll("th").forEach(x => delete x.dataset.sortDir);
  th.dataset.sortDir = dir === -1 ? "desc" : "asc";
  const num = t => {
    const m = String(t).replace(/,/g, "").match(/-?\d+(\.\d+)?/);
    return m ? parseFloat(m[0]) : null;
  };
  const rows = [...table.tBodies[0].rows];
  rows.sort((a, b) => {
    const ta = a.cells[idx] ? a.cells[idx].textContent.trim() : "";
    const tb = b.cells[idx] ? b.cells[idx].textContent.trim() : "";
    const na = num(ta), nb = num(tb);
    if (na !== null && nb !== null) return (na - nb) * -dir;
    return ta.localeCompare(tb, "zh-Hant") * -dir;
  });
  rows.forEach(r => table.tBodies[0].appendChild(r));
});

/* 審核管理按鈕全域委派（避免重繪後綁定遺失） */
document.addEventListener("click", async e => {
  const rej = e.target.closest && e.target.closest("[data-reject]");
  const del = e.target.closest && e.target.closest("[data-delete]");
  const app = e.target.closest && e.target.closest("[data-approve]");
  if (!app && !rej && !del) return;
  if (!db || !canAdmin()) return; // 按鈕只在審核頁出現；Firestore 規則仍是最終防線
  try {
    if (app && !app.disabled) {
      app.disabled = true;
      const ref = db.collection("users").doc(app.dataset.approve);
      const snap = await ref.get();
      const u = snap.exists ? snap.data() : null;
      if (!u) { alert("找不到此帳號紀錄，請重新整理審核頁。"); renderAdmin(); return; }
      // Chia 2026-12-23：管理員/站長可決定直接核准未提供截圖的申請（截圖不再是核准門檻）
      const shotN = (Array.isArray(u.subShots) && u.subShots.length ? u.subShots : u.subShot ? [u.subShot] : [])
        .filter(x => typeof x === "string" && x).length;
      const courseN = String(u.subCourse || "").split("、").filter(Boolean).length;
      if (shotN < Math.max(courseN, 1) &&
          !confirm("此帳號未提供足夠的訂閱紀錄截圖（" + shotN + " 張）。\n確定由" + (isOwner ? "站長" : "管理員") + "直接核准？")) {
        app.disabled = false; return;
      }
      const updData = {status: "approved"};
      // 核准不得全開：無範本且 perms 未設定時，依訂閱課程寫入對應權限；
      // 課程空或對應不到就擋下，請管理員先選範本/手動勾選（既有已核准帳號不動）。
      if (!u.permTemplate && !(u.perms && typeof u.perms === "object")) {
        const alias = {"訂閱致富軌跡": "致富軌跡", "A+課程": "A+課程(尚未開課)"};
        const courses = String(u.subCourse || "").split("、")
          .map(x => alias[x.trim()] || x.trim()).filter(c => COURSE_PERMS[c]);
        if (!courses.length) {
          alert("此帳號尚未填寫可對應的訂閱課程，無法自動套用課程權限。\n請先在該帳號選會員範本（或手動勾選權限並儲存），再按核准，避免核准後全部開放。");
          app.disabled = false;
          return;
        }
        if (!isOwner && courses.includes(ASTRO_COURSE)) {
          alert("此申請含站長專屬課程，請由站長核准。");
          app.disabled = false;
          return;
        }
        updData.perms = coursePermsUnion(courses, null);
      }
      await ref.update(updData);
      renderAdmin();
    } else if (rej && !rej.disabled) {
      if (!confirm("確定拒絕此帳號？")) return;
      rej.disabled = true;
      await db.collection("users").doc(rej.dataset.reject).update({status: "rejected"});
      renderAdmin();
    } else if (del && !del.disabled) {
      if (!confirm("確定刪除 " + (del.dataset.email || "此帳號") + " 的申請/審核紀錄？\n刪除後該帳號需重新申請，重新登入會回到待審核。")) return;
      del.disabled = true;
      await db.collection("users").doc(del.dataset.delete).delete();
      renderAdmin();
    }
  } catch (err) {
    alert("操作失敗：" + err.message + "\n請確認 Firestore 規則已發布最新版。");
    renderAdmin();
  }
});

document.addEventListener("click", e => {
  const t = e.target.closest && e.target.closest(".sub-shot-thumb");
  if (!t) return;
  const ov = document.createElement("div");
  ov.style.cssText = "position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,.92);z-index:99999;display:flex;align-items:center;justify-content:center;cursor:zoom-out;padding:12px;box-sizing:border-box";
  ov.innerHTML = `<img src="${t.src}" style="width:100%;max-width:96vw;max-height:92vh;object-fit:contain;border-radius:8px;background:#fff">`;
  ov.addEventListener("click", () => ov.remove());
  document.body.appendChild(ov);
});
"use strict";
/* TideBot 潮汐機器人 — 公開版前端
   登入：Firebase Auth（Google）＋ Firestore users 集合審核
   資料：data/market.json、data/stocks.json（GitHub Actions 每日盤後更新） */

const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const isNum = (v) => typeof v === "number" && isFinite(v);
const fmt = (v, d = 2) => isNum(v) ? v.toLocaleString("zh-TW", {minimumFractionDigits: d, maximumFractionDigits: d}) : "—";
const fmtInt = (v) => isNum(v) ? Math.round(v).toLocaleString("zh-TW") : "—";
const signed = (v, d = 2) => isNum(v) ? (v > 0 ? "+" : "") + fmt(v, d) : "—";
const cls = (v) => !isNum(v) || v === 0 ? "" : (v > 0 ? "up" : "down"); // 紅漲綠跌
/* 漲停亮燈（紅底白字）／跌停亮燈（綠底白字）：台股漲跌幅限制 10%，
   因跳動單位取整，漲停實際漲幅常為 9.5%~10%（如上銀 +9.95%），
   與全站漲停家數統計同門檻（>=9.5% 漲停、<=-9.5% 跌停）。 */
const limitCls = (v) => !isNum(v) ? "" : v >= 9.5 ? "limit-up" : v <= -9.5 ? "limit-down" : "";
function pctHtml(v, d = 2, suffix = "%") {
  if (!isNum(v)) return "—";
  const lc = limitCls(v);
  const title = lc === "limit-up" ? ' title="漲停"' : lc === "limit-down" ? ' title="跌停"' : "";
  return `<span class="${lc || cls(v)}"${title}>${signed(v, d)}${suffix}</span>`;
}
const esc = (v) => String(v ?? "").replace(/[&<>"']/g,
  c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]));

/* 主力＝三大法人合計。自營商/合計欄位缺漏時以其餘欄位推算（不編造：三者缺二以上回傳 null） */
function dealerOf(s) { // 自營商(自行買賣)，避險另欄 dealerHedgeNet
  if (isNum(s.dealerNet)) return s.dealerNet;
  if (isNum(s.instNet) && isNum(s.foreignNet) && isNum(s.trustNet))
    return s.instNet - s.foreignNet - s.trustNet - (isNum(s.dealerHedgeNet) ? s.dealerHedgeNet : 0);
  return null;
}
function instOf(s) {
  if (isNum(s.instNet)) return s.instNet;
  const d = dealerOf(s);
  if (isNum(s.foreignNet) && isNum(s.trustNet) && isNum(d))
    return s.foreignNet + s.trustNet + d;
  return null;
}
function concOf(s) {
  if (isNum(s.chipConcentration)) return s.chipConcentration;
  const inst = instOf(s);
  return isNum(inst) && s.volume ? Math.round(inst / s.volume * 1000) / 10 : null;
}


/* ===== 股票面額變更（拆股）調整（Chia 2026-12-24 寶雅5904）=====
   面額變更後每股數據基準改變：歷史 EPS/現金股利若仍是拆股前每股金額，
   與拆股後股價/EPS 混算會錯（寶雅近一年每股25.5元是拆股前、殖利率
   算出43.5%、推估股息配發率106%）。統一換算為現行股數基準：
   EPS 序列中首個累計已重編季度（firstRestated）之前各季除以拆股倍數；
   該季單季值＝重編累計－拆股前累計的差分假象，須加回 cumPrev×(1-1/倍數)
   還原（寶雅2026Q3單季 -14.75 → 0.96）。歷年股利依所屬年度：拆股前
   已分派的年度（divThrough 以前）除以倍數。最新股利以董事會分派日
   在拆股前者除以倍數，殖利率重算。名單來源：櫃買中心「採彈性面額
   之上(興)櫃公司資訊」、證交所變更股票面額公告與公司重訊，倍數=
   變更前面額÷變更後面額；firstRestated 以季報累計 EPS 隱含股數跳變
   核對。pipeline 已調整的資料帶 splitAdj 標記，前端不重複調整。 */
let SPLIT_ADJ = {
  "2327": [["2025-08-25", 4, "2025Q3", 2024]],
  "3086": [["2026-04-20", 10, "2026Q1", 2025]],
  "3093": [["2022-12-12", 4, "2022Q4", 2021]],
  "4747": [["2026-08-31", 2, "2026Q3", 2025]],
  "4763": [["2025-06-30", 10, "2025Q2", 2024]],
  "5278": [["2024-12-09", 10, "2024Q4", 2024]],
  "5314": [["2025-03-31", 20, "2025Q1", 2023]],
  "5536": [["2022-09-19", 2, "2022Q3", 2021]],
  "5904": [["2026-08-10", 10, "2026Q3", 2025]],
  "6415": [["2022-05-27", 4, "2022Q2", 2021]],
  "6548": [["2022-09-05", 2.5, "2022Q3", 2021]],
  "6613": [["2022-08-29", 2, "2022Q3", 2021]],
  "6763": [["2024-09-09", 10, "2024Q3", 2023]],
  "6919": [["2024-03-01", 2, "2024Q1", 2023], ["2025-07-21", 10, "2025Q1", 2024]],
  "6949": [["2026-09-07", 20, "2026Q3", 2025]],
  "7780": [["2026-01-19", 10, "2025Q4", 2025]],
  "8422": [["2025-11-17", 10, "2025Q4", 2024]],
  "8476": [["2024-11-11", 2, "2024Q3", 2023]],
  "8932": [["2024-09-09", 2, "2024Q3", 2023], ["2026-03-09", 2, "2025Q4", 2024]],
  "8937": [["2026-04-13", 4, "2026Q1", 2025]],
};
const SPLIT_SEED_DATES = {};
for (const c in SPLIT_ADJ) SPLIT_SEED_DATES[c] = new Set(SPLIT_ADJ[c].map(e => e[0]));
/* fq：自動偵測事件（data/splits.json，scripts/fetch_splits.py 定期抓
   重訊/櫃買彈性面額/證交所預告表/基本資料面額快照）合併進 seed 名單，
   seed 同檔同日優先；未生效事件不套用（生效日後自動生效，如騰雲6870
   2026-12-28 1拆4），新拆股公司不再靠手動加名單。 */
async function loadSplits() {
  try {
    const r = await fetch("data/splits.json?t=" + Date.now(), {cache: "no-store"});
    if (!r.ok) return;
    const d = await r.json();
    const today = taipeiDateStr();
    for (const code in (d.events || {})) {
      const have = new Set((SPLIT_ADJ[code] || []).map(e => e[0]));
      for (const ev of d.events[code]) {
        if (ev.length >= 4 && ev[0] <= today && !have.has(ev[0]))
          (SPLIT_ADJ[code] = SPLIT_ADJ[code] || []).push([ev[0], ev[1], ev[2], ev[3]]);
      }
      if (SPLIT_ADJ[code]) SPLIT_ADJ[code].sort((a, b) => a[0] < b[0] ? -1 : 1);
    }
  } catch (e) {}
}

function splitAdjustEpsSeries(code, quarters, eps, events) {
  const splits = events || SPLIT_ADJ[code];
  if (!splits || !Array.isArray(eps)) return eps;
  const out = eps.slice();
  for (const [, factor, firstRestated] of splits) {
    let fi = quarters.indexOf(firstRestated);
    if (fi < 0) {
      if (quarters.length && firstRestated > quarters[quarters.length - 1])
        fi = quarters.length; // 重編季尚未入列：現有各季皆拆股前，全除
      else continue; // 重編季早於序列：已是現行基準
    }
    // 該季單季還原需用調整前同年累計（先算再除）
    let cumPrev = 0, cumOk = !firstRestated.endsWith("Q1");
    if (cumOk) {
      for (let i = fi - 1; i >= 0 && quarters[i].slice(0, 4) === firstRestated.slice(0, 4); i--) {
        if (!isNum(out[i])) { cumOk = false; break; }
        cumPrev += out[i];
      }
    }
    for (let i = 0; i < fi; i++)
      if (isNum(out[i])) out[i] = Math.round(out[i] / factor * 10000) / 10000;
    if (cumOk && fi < out.length && isNum(out[fi]))
      out[fi] = Math.round((out[fi] + cumPrev * (1 - 1 / factor)) * 10000) / 10000;
  }
  return out;
}
function splitAdjustDivHistory(code, rows, events) {
  const splits = events || SPLIT_ADJ[code];
  if (!splits || !Array.isArray(rows)) return rows;
  return rows.map(r => {
    if (!Array.isArray(r) || !isNum(r[0])) return r;
    let f = 1;
    for (const [, factor, , divThrough] of splits)
      if (r[0] <= divThrough) f *= factor;
    if (f === 1) return r;
    return [r[0],
      isNum(r[1]) ? Math.round(r[1] / f * 10000) / 10000 : r[1],
      isNum(r[2]) ? Math.round(r[2] / f * 10000) / 10000 : r[2]];
  });
}
function splitAdjustStocks(list) {
  for (const s of list || []) {
    const all = SPLIT_ADJ[s.code];
    if (!all) continue;
    // pipeline 已套用的事件不重複；舊資料只有 splitAdj 旗標時視為 seed 已套用，
    // 自動偵測的新事件仍要套用
    const applied = s.splitApplied || (s.splitAdj ? all.filter(e => SPLIT_SEED_DATES[s.code] && SPLIT_SEED_DATES[s.code].has(e[0])).map(e => e[0]) : []);
    const splits = all.filter(e => !applied.includes(e[0]));
    if (!splits.length) continue;
    let f = 1;
    for (const [date, factor] of splits)
      if (s.dividendBoardDate && s.dividendBoardDate < date) f *= factor;
    if (f !== 1) {
      for (const k of ["dividendCash", "dividendCashAnnual"])
        if (isNum(s[k])) s[k] = Math.round(s[k] / f * 10000) / 10000;
      const annual = isNum(s.dividendCashAnnual) ? s.dividendCashAnnual : s.dividendCash;
      if (isNum(annual) && isNum(s.close) && s.close > 0)
        s.dividendYieldCalc = Math.round(annual / s.close * 10000) / 100;
    }
    s.splitAdj = 1;
    s.splitApplied = [...applied, ...splits.map(e => e[0])];
  }
}
/* FIN 載入後以調整後 EPS 序列回填個股最新季 EPS/累計/年增，
   避免 stocks.json 拆股前後混算值（如寶雅單季 -14.75）留在畫面 */
function splitPatchStockEps() {
  if (typeof FIN === "undefined" || !FIN || !FIN.stocks) return;
  const quarters = FIN.quarters || [];
  // pipeline 已套用事件（FIN.splitApplied；舊資料只有 splitAdj 旗標=seed 已套用）
  // 不重複調整，自動偵測的新事件在 pipeline 重產前先由前端套用
  FIN._splitApplied = FIN._splitApplied || {};
  for (const code in SPLIT_ADJ) {
    const applied = FIN._splitApplied[code] ||
      (FIN.splitApplied && FIN.splitApplied[code]) ||
      (FIN.splitAdj && SPLIT_SEED_DATES[code] ? [...SPLIT_SEED_DATES[code]] : []);
    const todo = SPLIT_ADJ[code].filter(e => !applied.includes(e[0]));
    const fe = FIN.stocks[code];
    if (todo.length && fe && Array.isArray(fe.eps))
      fe.eps = splitAdjustEpsSeries(code, quarters, fe.eps, todo);
    FIN._splitApplied[code] = [...applied, ...todo.map(e => e[0])];
  }
  FIN.splitAdj = 1;
  for (const s of STOCKS || []) {
    if (!SPLIT_ADJ[s.code]) continue;
    const fe = FIN.stocks[s.code];
    if (!fe || !Array.isArray(fe.eps) || !quarters.length) continue;
    const li = quarters.length - 1, last = fe.eps[li];
    if (isNum(last)) s.epsQuarter = Math.round(last * 100) / 100;
    const y = quarters[li].slice(0, 4);
    const cum = fe.eps.filter((v, i) => quarters[i].slice(0, 4) === y);
    if (cum.length && cum.every(isNum))
      s.epsCumulative = Math.round(cum.reduce((a, b) => a + b, 0) * 100) / 100;
    const yoy = fe.eps[li - 4];
    if (isNum(last) && isNum(yoy) && yoy !== 0)
      s.epsYoY = Math.round((last - yoy) / yoy * 1000) / 10;
  }
}
function splitAdjustDivHist() {
  if (typeof DIV_HIST === "undefined" || !DIV_HIST || !DIV_HIST.history) return;
  DIV_HIST._splitApplied = DIV_HIST._splitApplied || {};
  for (const code in SPLIT_ADJ) {
    const applied = DIV_HIST._splitApplied[code] || [];
    const todo = SPLIT_ADJ[code].filter(e => !applied.includes(e[0]));
    if (todo.length && DIV_HIST.history[code])
      DIV_HIST.history[code] =
        splitAdjustDivHistory(code, DIV_HIST.history[code], todo);
    DIV_HIST._splitApplied[code] = [...applied, ...todo.map(e => e[0])];
  }
  DIV_HIST.splitAdj = 1;
}

let MARKET = null, STOCKS = [], META = {}, DIGEST = null, PREOPEN = null, VIDEO_MANIFEST = null, CUSTOM_VIDEO = null, VIDEO_LIST = [], SELECTED_VIDEO = null;
let currentUser = null, isOwner = false, isAdmin = false, demoMode = false;
function canAdmin() { return isOwner || isAdmin; }

/* ===== 雙專區權限：太空人 / A+，管理員逐人勾選 =====
   users/{uid}.perms = {astro:[...], aplus:[...]}；未設定（既有帳號）預設全部開放，
   設定後以勾選為準。站長/管理員/示範模式全開。此為介面控管：
   免費版 data/*.json 仍公開可讀（Chia 已接受），不等於資料隔離。 */
const ASTRO_FEATURES = [
  ["astro-home","太空人首頁"],
  ["astro-strong","籌碼強勢股"],["astro-options","選擇權籌碼"],["astro-instmargin","法人＋融資券"],
  ["astro-futures","期貨多空"],["astro-bigholder","大戶持股"],["astro-chipscreen","籌碼選股"]];
const TRACK_FEATURES = [["digest","每日彙整"]];
const APLUS_FEATURES = [
  ["overview","市場總覽"],["preopen","開盤前重點"],["digest","每日彙整"],["mainforce","主力買賣"],["screener","選股器"],
  ["activeetf","主動ETF"],["ranking","個股排行"],["watchlist","我的自選股"],["inventory","現有庫存"],["paper","模擬下單"],["calendar","重訊"],
  ["detail","個股頁（含財務圖表）"]];
const ALL_VIEWS = ["home",...ASTRO_FEATURES.map(x=>x[0]),...APLUS_FEATURES.map(x=>x[0]),"admin","changelog"];
let PERM_TEMPLATES = {
  "一般會員": {astro:ASTRO_FEATURES.map(x=>x[0]), aplus:["overview","preopen","digest","activeetf","ranking","watchlist","paper","calendar","detail"]},
  "進階會員": {astro:ASTRO_FEATURES.map(x=>x[0]), aplus:APLUS_FEATURES.map(x=>x[0])},
  "試用會員": {astro:ASTRO_FEATURES.map(x=>x[0]), aplus:["overview","preopen","digest","activeetf","calendar"]},
  "僅太空人": {astro:ASTRO_FEATURES.map(x=>x[0]), aplus:[]},
  "僅A+": {astro:[], aplus:APLUS_FEATURES.map(x=>x[0])},
  "全部關閉": {astro:[], aplus:[]}
};
let currentPerms = null; // null=未設定，全部開放
/* 太空人專區總開關（Chia 2026-12-23）：預設全部隱藏、只有站長看得到；
   站長可在審核管理切換是否顯示給有太空人權限的一般會員（存 Firestore
   config/siteSettings.astroVisible，即時同步），管理員一律看不到。
   站長另可把自己畫面的太空人入口藏起來（本機偏好，審核管理可再打開）。
   此為介面控管，免費版 data/*.json 仍公開可讀，不等於資料隔離。 */
let astroMemberVisible = false; // fail-closed：設定還沒讀到/讀不到都先隱藏
let astroOwnerShow = true;
try { astroOwnerShow = localStorage.getItem("tidebot-owner-astro-show") !== "0"; } catch (e) {}
function astroAllowed() {
  return false; // Chia 2026-12-23：相關專區全部刪除顯示，連站長也不顯示、不可達（資料權限保留）
}
let currentUserDoc = null; // 自己的 users 文件（已核准課程、加開申請狀態）
/* 課程 → 專區權限（第二次申請加開時聯集進 extraPerms，不動原 perms/範本） */
const COURSES = ["AI星際尋星令(太空人)", "A+課程(尚未開課)"]; // 致富軌跡區塊刪除（fw），COURSE_PERMS 保留舊帳號
const COURSE_PERMS = {
  "AI星際尋星令(太空人)": () => ({astro: ASTRO_FEATURES.map(x=>x[0]), aplus: []}),
  "A+課程(尚未開課)": () => ({astro: [], aplus: APLUS_FEATURES.map(x=>x[0])}),
  "致富軌跡": () => ({astro: [], aplus: ["digest"]})
};
function unionPerms(base, extra) {
  if (!base || typeof base !== "object") return null; // 未設定=全開，加開不影響
  const arr = v => Array.isArray(v) ? v.filter(x => typeof x === "string") : [];
  const u = (a,b) => [...new Set([...arr(a), ...arr(b)])];
  return {astro: u(base.astro, extra && extra.astro), aplus: u(base.aplus, extra && extra.aplus)};
}
function copyPerms(perms) {
  const arr = v => Array.isArray(v) ? v.filter(x => typeof x === "string") : [];
  return {astro: arr(perms && perms.astro), aplus: arr(perms && perms.aplus)};
}
function coursePermsUnion(courses, existing) {
  let out = copyPerms(existing);
  (courses||[]).forEach(c => { if (COURSE_PERMS[c]) out = unionPerms(out, COURSE_PERMS[c]()); });
  return out;
}
/* 管理介面太空人痕跡僅站長（Chia 2026-12-23 fh）：管理員畫面不出現太空人
   權限勾選/個數、範本太空人群組與含太空人的範本名、申請課程名稱；
   管理員儲存/套範本時保留帳號原太空人權限，不被隱藏欄位清掉。 */
const ASTRO_COURSE = "AI星際尋星令(太空人)";
function isAstroCourseName(c) { return /太空人|AI星際尋星令/.test(String(c || "")); }
/* 申請課程選項跟太空人總開關走（Chia 2026-12-23 截圖登入頁「這邊太空人的
   版面沒有刪掉」）：預設隱藏（fail-closed），登入頁/待審核頁/申請其他課程
   都不出現太空人選項；站長把專區顯示給有權限會員時，已核准會員的加開
   申請才再出現。登入前與待審核者依 Firestore 規則讀不到 siteSettings，
   所以那兩頁維持隱藏，不猜開關狀態。隱藏時一併取消勾選，避免舊勾選被送出。 */
function astroCourseOptionVisible() { return false; } // 課程選項一併刪除，不再出現
function visibleApplicationCourses(courses) {
  const list = (Array.isArray(courses) ? courses : String(courses || "").split("、"))
    .map(x => String(x).trim()).filter(Boolean);
  return astroCourseOptionVisible() ? list : list.filter(c => !isAstroCourseName(c));
}
function syncAstroCourseOptions() {
  const show = astroCourseOptionVisible();
  document.querySelectorAll("[data-astro-course-option]").forEach(el => {
    el.hidden = !show;
    const cb = el.querySelector("input[type=checkbox]");
    if (cb && !show) cb.checked = false;
  });
}
function visibleCourseList(courses) {
  const list = (Array.isArray(courses) ? courses : String(courses || "").split("、"))
    .map(x => String(x).trim()).filter(Boolean);
  return list.filter(c => !isAstroCourseName(c) && !/致富軌跡/.test(c)); // 連站長也不顯示
}
function visibleCourseText(courses, emptyText) {
  const raw = (Array.isArray(courses) ? courses : String(courses || "").split("、"))
    .map(x => String(x).trim()).filter(Boolean);
  if (!raw.length) return emptyText;
  const vis = visibleCourseList(raw);
  return vis.length ? vis.join("、") : "已填寫";
}
function visibleTemplateName(name, idx) {
  if (!/太空人|AI星際尋星令/.test(String(name || ""))) return name;
  return "範本" + (idx != null && idx >= 0 ? " " + (idx + 1) : ""); // 連站長也遮罩
}
function originalAstroPerms(u) {
  if (!u) return [];
  const tpl = u.permTemplate && PERM_TEMPLATES[u.permTemplate];
  if (tpl) return copyPerms(tpl).astro;
  if (u.perms && typeof u.perms === "object") return copyPerms(u.perms).astro;
  return ASTRO_FEATURES.map(x => x[0]); // 未設定=預設全部開放，保留原狀
}
function preserveAstroForAdmin(perms, u) {
  const out = copyPerms(perms);
  out.astro = originalAstroPerms(u); // 勾選區已刪除，任何人儲存都保留原權限不清空
  return out;
}
let currentZone = "home", currentView = "home";
function permSet() {
  if (canAdmin() || demoMode || !currentPerms) return null; // null=全開
  return new Set([...(currentPerms.astro||[]), ...(currentPerms.aplus||[])]);
}
function canView(view) {
  if (view === "home") return true;
  if (view === "admin") return canAdmin();
  if (view === "changelog") return isOwner; // 改版紀錄站長專屬（fh）
  if (view.startsWith("astro-")) {
    if (!astroAllowed()) return false;
    if (isOwner) return true;
    const set = permSet();
    return !set || set.has(view);
  }
  const set = permSet();
  return !set || set.has(view);
}
function clearAstroDom() {
  ASTRO_FEATURES.forEach(([v]) => {
    const sec = $("#view-" + v); if (sec) sec.hidden = true;
    const body = document.getElementById(v + "-body"); if (body) body.innerHTML = "";
  });
  const modal = document.getElementById("astro-member-modal");
  if (modal) { modal.hidden = true; modal.innerHTML = ""; }
  const tip = document.getElementById("bubble-tip"); if (tip) tip.style.display = "none";
  document.body.classList.remove("in-astro");
}
function updateAstroOwnerControls() {}
function zoneOf(view) {
  if (view.startsWith("astro-")) return "astro";
  if (view === "home") return "home";
  return "aplus";
}
function applyPerms() {
  $$("#tabs button[data-view]").forEach(b => {
    const v = b.dataset.view;
    const inZone = v === "digest"
      ? currentZone === "aplus"
      : zoneOf(v) === currentZone;
    b.hidden = !inZone || !canView(v) || (v === "admin" && !canAdmin()) || (v === "changelog" && !isOwner);
  });
  $$(".zone-switch button[data-zone]").forEach(b => {
    b.classList.toggle("active", b.dataset.zone === currentZone);
    if (b.dataset.zone === "astro") b.hidden = !ASTRO_FEATURES.some(([v]) => canView(v));
    if (b.dataset.zone === "aplus") b.hidden = !APLUS_FEATURES.some(([v]) => canView(v)) && !canAdmin();
    if (b.dataset.zone === "track") b.hidden = true;
  });
  const mkLinks = (el, feats) => { if (el) el.innerHTML = feats.filter(([v]) => canView(v))
    .map(([v,label]) => `<button type="button" data-go-view="${v}">${label}</button>`).join(""); };
  mkLinks($("#home-aplus-links"), APLUS_FEATURES);
  const pc = $("#home-aplus-card"), tc = $("#home-track-card");
  if (pc) pc.hidden = !APLUS_FEATURES.some(([v]) => canView(v)) && !canAdmin();
  if (tc) tc.hidden = true;
  const np = $("#home-no-perm");
  if (np) np.hidden = !(pc && pc.hidden && tc && tc.hidden);
  updateAstroOwnerControls();
  syncAstroCourseOptions();
  if (!astroAllowed()) clearAstroDom();
  if (!canView(currentView)) showView("home");
}
function taipeiDateStr(d) {
  return new Intl.DateTimeFormat("en-CA", {timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit"}).format(d || new Date());
}
function expiresDateStr(v) {
  if (!v) return "";
  if (typeof v === "string") return v.slice(0, 10);
  if (v.toDate) return taipeiDateStr(v.toDate());
  return "";
}
function isExpiredUser(u) {
  const d = expiresDateStr(u && u.expiresAt);
  return !!d && d < taipeiDateStr();
}
let watchlist = new Set(JSON.parse(localStorage.getItem("tidebot-watchlist") || "[]"));
let rankKey = "changePct", sortState = {};
/* ================= 主題（淡色系／深色系，記在 localStorage） ================= */
function currentTheme() {
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem("tidebot-theme", theme); } catch (e) {}
  $$(".theme-toggle").forEach(b => {
    b.textContent = document.body.classList.contains("in-astro")
      ? (document.body.classList.contains("astro-dark") ? "☀ 淺色" : "☾ 深色")
      : (theme === "dark" ? "淡色系" : "深色系");
    b.setAttribute("aria-label", theme === "dark" ? "切換淡色系" : "切換深色系");
  });
  if (MARKET) renderOverview(); // 圖表跟隨全畫面主題重畫
  try { if (INTRADAY) renderIntraday(); } catch (e) {}
  try { renderTxf(); renderTxfHistory(); } catch (e) {}
  try { if (STOCK_INTRADAY) renderStockIntraday(); } catch (e) {}
  try { if (detailCode) drawDetailChart(); } catch (e) {}
  try { if (STOCKS.length) renderAstroAll(); } catch (e) {}
}
try { if (localStorage.getItem("tidebot-astro-theme") === "dark")
  document.body.classList.add("astro-dark"); } catch (e) {}
$$(".theme-toggle").forEach(b => b.addEventListener("click", () => {
  if (document.body.classList.contains("in-astro")) {
    const dark = document.body.classList.toggle("astro-dark");
    try { localStorage.setItem("tidebot-astro-theme", dark ? "dark" : "light"); } catch (e) {}
    $$(".theme-toggle").forEach(x => x.textContent = dark ? "☀ 淺色" : "☾ 深色");
    if (STOCKS.length) renderAstroAll();
  } else applyTheme(currentTheme() === "dark" ? "light" : "dark");
}));
applyTheme(currentTheme());

/* ================= 選股條件定義 =================
   每個條件：id、名稱、test(stock) -> true/false（資料缺漏一律 false） */
const CONDITIONS = [
  // ---- 籌碼 ----
  {group: "籌碼", id: "foreign_buy", label: "外資買超", test: s => isNum(s.foreignNet) && s.foreignNet > 0},
  {group: "籌碼", id: "trust_buy", label: "投信買超", test: s => isNum(s.trustNet) && s.trustNet > 0},
  {group: "籌碼", id: "inst_buy", label: "三大法人合計買超", test: s => isNum(s.instNet) && s.instNet > 0},
  {group: "籌碼", id: "inst_net_5d_100", label: "三大法人近5日買超 > {v} 張", param: {def: 100, step: 50},
    test: (s, v) => isNum(s.instNet5d) && s.instNet5d > v},
  {group: "籌碼", id: "chip_conc_20", label: "籌碼集中度 > {v}%", param: {def: 20, step: 1}, test: (s, v) => isNum(s.chipConcentration) && s.chipConcentration > v},
  {group: "籌碼", id: "margin_down_short_up", label: "融資減、融券增",
    test: s => isNum(s.marginChange) && isNum(s.shortChange) && s.marginChange < 0 && s.shortChange > 0},
  {group: "籌碼", id: "short_margin_25", label: "券資比 > {v}%", param: {def: 25, step: 1}, test: (s, v) => isNum(s.shortMarginRatio) && s.shortMarginRatio > v},
  {group: "籌碼", id: "turnover_10", label: "周轉率 > {v}%", param: {def: 10, step: 0.5}, test: (s, v) => { const t = isNum(s.turnoverRate) ? s.turnoverRate : (isNum(s.volume) && isNum(s.sharesOutstanding) && s.sharesOutstanding > 0 ? s.volume / s.sharesOutstanding * 100 : null); return isNum(t) && t > v; }},
  {group: "籌碼", id: "diff_neg", label: "買賣家數差 < {v}（未維護者保留候選）", param: {def: 0, step: 10},
    test: (s, v) => !isNum(s.brokerBuySellDiff) || s.brokerBuySellDiff < v},
  {group: "籌碼", id: "active_etf_buy_400", label: "近1天主動ETF買超 > {v} 張", param: {def: 400, step: 50},
    test: (s, v) => isNum(s.activeEtfBuyLots) && s.activeEtfBuyLots > v},
  {group: "籌碼", id: "main_buy", label: "主力買超 > 0（無分點主力時以三大法人合計）",
    test: s => { const m = (isNum(s.brokerMainNet) && s.brokerDate === META.dataDate)
                   ? s.brokerMainNet : instOf(s);
                 return isNum(m) && m > 0; }},
  // ---- 技術 ----
  {group: "技術", id: "rsi_60", label: "1日RSI > {v}", param: {def: 60, step: 1}, test: (s, v) => isNum(s.rsi1) && s.rsi1 > v},
  {group: "技術", id: "rsi_65", label: "1日RSI > {v}", param: {def: 65, step: 1}, test: (s, v) => isNum(s.rsi1) && s.rsi1 > v},
  {group: "技術", id: "rsi_70", label: "1日RSI > {v}", param: {def: 70, step: 1}, test: (s, v) => isNum(s.rsi1) && s.rsi1 > v},
  {group: "技術", id: "break_ma20", label: "股價站上 20 日均線（今日突破）", test: s => s.breakMa20 === true},
  {group: "技術", id: "above_ma20", label: "股價在 20 日均價以上", hidden: true,
    test: s => isNum(s.close) && isNum(s.ma20) && s.close > s.ma20},
  {group: "技術", id: "vol_prev_or_limitup", label: "成交量比前一天大（漲停可省略）", hidden: true,
    test: s => (isNum(s.changePct) && s.changePct >= 9.5) || digestVolUp(s) === true},
  // 隱藏篩選用 RSI5（Wilder），不用 1 日 RSI——1 日 RSI 漲日必然 100。
  {group: "技術", id: "rsi5_65", label: "RSI5 > 65", hidden: true,
    test: s => { const v = stockRsi5(s); return isNum(v) && v > 65; }},
  {group: "技術", id: "ma_bull", label: "均線多頭排列（5>20>60）", test: s => s.maBull === true},
  {group: "技術", id: "volume_up", label: "量增價漲（量 > 5 日均量 {v} 倍且上漲）", param: {def: 1.5, step: 0.1},
    test: (s, v) => isNum(s.volumeRatio) && s.volumeRatio > v && isNum(s.changePct) && s.changePct > 0},
  {group: "技術", id: "kd_golden", label: "KD 黃金交叉", test: s => s.kdGolden === true},
  {group: "技術", id: "macd_golden", label: "MACD 黃金交叉", test: s => s.macdGolden === true},
  // ---- 基本面 ----
  {group: "基本面", id: "rev_3m_gt_12m", label: "3 個月平均營收 > 12 個月平均營收",
    test: s => isNum(s.rev3mAvg) && isNum(s.rev12mAvg) && s.rev3mAvg > s.rev12mAvg},
  {group: "基本面", id: "eps_yoy_100", label: "近 1 季 EPS 年增 > {v}%", param: {def: 100, step: 10}, test: (s, v) => isNum(s.epsYoY) && s.epsYoY > v},
  {group: "基本面", id: "three_rates_up", label: "連續 1 季三率三升（毛利率、營益率、淨利率同升）",
    test: s => s.threeRatesUp === true},
  {group: "基本面", id: "gross_yoy_pos", label: "最近 1 季毛利年增 > {v}%", param: {def: 0, step: 5}, test: (s, v) => isNum(s.grossProfitYoY) && s.grossProfitYoY > v},
  {group: "基本面", id: "gross_qoq_pos", label: "最近 1 季毛利季增 > {v}%", param: {def: 0, step: 5}, test: (s, v) => isNum(s.grossProfitQoQ) && s.grossProfitQoQ > v},
  {group: "基本面", id: "gross_margin_up_2q", label: "毛利率連續增加兩季", test: s => s.grossMarginUp2Q === true},
  {group: "基本面", id: "rev_3q_rising", label: "近三季營收逐季上升",
    test: s => Array.isArray(s.revenueQuarters) && s.revenueQuarters.length >= 3 &&
      s.revenueQuarters.slice(-3).every(isNum) &&
      s.revenueQuarters.at(-3) < s.revenueQuarters.at(-2) &&
      s.revenueQuarters.at(-2) < s.revenueQuarters.at(-1)},
  {group: "基本面", id: "rev_month_mom_pos", label: "月營收月增 > {v}%", param: {def: 0, step: 5}, test: (s, v) => isNum(s.revenueMonthMoM) && s.revenueMonthMoM > v},
  {group: "基本面", id: "rev_month_yoy_pos", label: "近月營收年增 > {v}%", param: {def: 0, step: 5}, test: (s, v) => isNum(s.revenueMonthYoY) && s.revenueMonthYoY > v},
  {group: "基本面", id: "rev_cum_yoy_pos", label: "累月營收年增 > {v}%", param: {def: 0, step: 5}, test: (s, v) => isNum(s.revenueCumYoY) && s.revenueCumYoY > v},
  {group: "基本面", id: "rev_new_high", label: "月營收創近5年新高", test: s => s.revenueNewHigh === true},
  {group: "基本面", id: "eps_yoy_pos", label: "最新單季 EPS 年增 > {v}%", param: {def: 0, step: 5}, test: (s, v) => isNum(s.epsYoY) && s.epsYoY > v},
  {group: "基本面", id: "gross_margin_gt_mkt", label: "最新單季毛利率 > {v}%（大盤平均，可調整）", param: {def: 19.44, step: 0.01}, test: (s, v) => isNum(s.grossMargin) && s.grossMargin > v},
  {group: "基本面", id: "operating_margin_gt_mkt", label: "最新單季營益率 > {v}%（大盤平均，可調整）", param: {def: 12.99, step: 0.01}, test: (s, v) => isNum(s.operatingMargin) && s.operatingMargin > v},
  {group: "基本面", id: "net_margin_gt_mkt", label: "最新單季淨利率 > {v}%（大盤平均，可調整）", param: {def: 10.97, step: 0.01}, test: (s, v) => isNum(s.netMargin) && s.netMargin > v},
  {group: "基本面", id: "inventory_qoq_pos", label: "最新季度存貨季增 > {v}%", param: {def: 0, step: 1}, test: (s, v) => isNum(s.inventoryQoQ) && s.inventoryQoQ > v},
  {group: "基本面", id: "yield_4", label: "殖利率 > {v}%", param: {def: 4, step: 0.5}, test: (s, v) => isNum(s.dividendYield) && s.dividendYield > v},
  {group: "籌碼", id: "triple_buy", label: "連三買（主力＋外資/投信近3日每日買超）", test: s => !!s.tripleBuyCat},
  // 自訂連買（Chia 2026-12-25）：三者各可勾選、天數 1-10 日自己設定，可自由組合。
  // 連買天數由管線計算（主力 mainHist 近10日、外資/投信 inst_history），
  // 須連到各自最新資料日，缺資料不判定。
  {group: "籌碼", id: "main_streak", label: "主力連買 {v} 日以上", param: {def: 3, step: 1, min: 1, max: 10},
    test: (s, v) => isNum(s.mainStreak) && s.mainStreak >= v},
  {group: "籌碼", id: "foreign_streak", label: "外資連買 {v} 日以上", param: {def: 3, step: 1, min: 1, max: 10},
    test: (s, v) => isNum(s.foreignStreak) && s.foreignStreak >= v},
  {group: "籌碼", id: "trust_streak", label: "投信連買 {v} 日以上", param: {def: 3, step: 1, min: 1, max: 10},
    test: (s, v) => isNum(s.trustStreak) && s.trustStreak >= v},
  {group: "基本面", id: "pe_lt_40", label: "本益比 < {v}（可調整）", param: {def: 40, step: 1}, test: (s, v) => isNum(s.pe) && s.pe > 0 && s.pe < v},
];
const COND_BY_ID = Object.fromEntries(CONDITIONS.map(c => [c.id, c]));
let COND_VALUES = {};
try { COND_VALUES = JSON.parse(localStorage.getItem("tidebot-cond-values") || "{}") || {}; } catch (e) {}
function condValue(c) {
  const v = COND_VALUES[c.id];
  if (!c.param) return undefined;
  let n = isNum(v) ? v : c.param.def;
  if (isNum(c.param.min)) n = Math.max(c.param.min, n);
  if (isNum(c.param.max)) n = Math.min(c.param.max, n);
  return n;
}

/* Chia 的預設策略 */
const PRESETS = [
  {name: "熱門籌碼",
   rules: ["1天的周轉率大於10%以上", "1日RSI大於70"],
   conds: ["turnover_10", "rsi_70"]},
  {name: "轉折策略",
   rules: ["1日RSI大於65", "近1天的籌碼集中度大於20%", "最近1天內的股價有突破20日均線", "只選所有股票"],
   conds: ["rsi_65", "chip_conc_20", "break_ma20"]},
  {name: "營收成長+法人佈局",
   rules: ["3個月平均營收大於12個月平均營收0%以上",
           "近1季EPS的YoY都大於100%以上",
           "連續1季三率三升",
           "最近1季的毛利YoY都大於0%",
           "最近1季的毛利QoQ都大於0%",
           "1日RSI大於65"],
   conds: ["rev_3m_gt_12m", "eps_yoy_100", "three_rates_up", "gross_yoy_pos", "gross_qoq_pos", "rsi_65"]},
  {name: "毛利率連續增加兩季",
   rules: "毛利率連續增加兩季",
   conds: ["gross_margin_up_2q"]},
  {name: "成長股類型",
   rules: "近三季營收逐季上升＋近月營收年增＋毛利率連續兩季上揚",
   conds: ["rev_3q_rising", "rev_month_yoy_pos", "gross_margin_up_2q"]},
  {name: "超越大盤選股策略",
   rules: ["單月營收年增率大於0%",
           "累月營收年增率大於0%",
           "2026Q3 EPS年增率大於0%",
           "最新單季毛利率大於大盤平均19.44%（門檻可手動輸入）",
           "最新單季營益率大於大盤平均12.99%（門檻可手動輸入）",
           "最新單季淨利率大於大盤平均10.97%（門檻可手動輸入）",
           "最新季度存貨季增率大於0%"],
   conds: ["rev_month_yoy_pos", "rev_cum_yoy_pos", "eps_yoy_pos",
           "gross_margin_gt_mkt", "operating_margin_gt_mkt", "net_margin_gt_mkt",
           "inventory_qoq_pos"]},
  {name: "ETF主動出擊",
   rules: ["近1天主動ETF[00400A、00401A、00402A、00403A、00404A、00405A、00406A、00407A、00408A、00409A、00410A、00411A、00412A、00413A、00415A、00416A、00418A、00419A、00420A、00421A、00422A、00980A、00981A、00982A、00983A、00984A、00985A、00986A、00987A、00988A、00989A、00990A、00991A、00992A、00993A、00994A、00995A、00996A、00997A、00998A、00999A]買超超過400張",
           "買超＝各檔主動ETF今日持股股數減前一揭露日加總"],
   conds: ["active_etf_buy_400"]},
  {name: "營收動能",
   rules: ["月營收月增大於0%",
           "月營收年增大於0%",
           "月營收累積營收年增大於0%",
           "三大法人近5日買超大於100張",
           "結果標示月營收有無創近5年新高（可再勾選「月營收創近5年新高」條件只看創新高者）"],
   conds: ["rev_month_mom_pos", "rev_month_yoy_pos", "rev_cum_yoy_pos", "inst_net_5d_100"]},
  {name: "連三買",
   rules: ["近3個交易日主力每日買超",
           "外資或投信近3個交易日每日買超",
           "分類：三方共振（主力＋外資＋投信）／主力＋外資／主力＋投信，僅主力不列",
           "結果標示分類；三方日期須一致，缺資料不判定"],
   conds: ["triple_buy"]},
];

/* ================= 登入與審核 ================= */
const configReady = window.FIREBASE_CONFIG &&
  !String(window.FIREBASE_CONFIG.apiKey || "").startsWith("REPLACE_");
let auth = null, db = null;

function updateCurrentAccount() {
  const el = $("#current-account");
  if (!el) return;
  const email = (currentUser && currentUser.email) || "";
  el.textContent = email ? "目前帳號：" + email : "";
  el.title = email ? "目前登入帳號：" + email : "目前登入帳號";
}
function showGate(which) {
  document.querySelectorAll("video").forEach(v => { try { v.pause(); } catch (e) {} });
  document.body.classList.remove("in-astro");
  $$(".theme-toggle").forEach(b => b.textContent = currentTheme() === "dark" ? "淡色系" : "深色系");
  const tip = document.getElementById("bubble-tip"); if (tip) tip.style.display = "none";
  const modal = document.getElementById("astro-member-modal"); if (modal) modal.hidden = true;
  const l = $("#auth-loading"); if (l) l.hidden = true;
  $("#gate").hidden = false; $("#app").hidden = true;
  $("#gate-login").hidden = which !== "login";
  $("#gate-pending").hidden = which !== "pending";
  $("#gate-rejected").hidden = which !== "rejected";
  const ge = $("#gate-expired"); if (ge) ge.hidden = which !== "expired";
}

/* ===== 跨裝置同步：自選股＋持股存 Firestore userData/{uid}（本人帳號下）=====
   登入核准後讀取合併（較新者勝）、變更自動寫回、onSnapshot 即時接收他裝置變更。
   Firestore 規則未發布時優雅降級：本機儲存照常，狀態顯示未啟用。 */
let syncState = "local"; // local|syncing|synced|denied|error
let syncUid = null, syncLastJson = "", syncTimer = null, syncUnsub = null;
let syncRetryTimer = null, syncInitPromise = null, syncInitUid = null, syncGen = 0, syncErrorText = "", syncNextRetryAt = 0;
function syncErrorReason(e) {
  const code = (e && e.code) || "";
  if (code === "permission-denied") return "權限不足（Firestore 規則未發布或未含 userData）";
  if (code === "unauthenticated") return "未登入或登入已過期";
  if (code === "unavailable" || code === "deadline-exceeded" || /network|offline|failed to fetch/i.test(String(e && e.message || "")))
    return "網路連線失敗";
  return "同步錯誤" + (code ? "（" + code + "）" : "");
}
function syncHint() {
  return syncState === "synced" ? "已跨裝置同步（相同帳號）"
    : syncState === "syncing" ? "同步中…"
    : (syncState === "denied" || syncState === "error")
      ? "存在此瀏覽器（跨裝置同步未啟用：" + syncErrorText + "，將自動重試，也可點頁首同步狀態立即重試）"
    : "存在此瀏覽器";
}
function setSyncState(st, err) {
  syncState = st;
  if (err) syncErrorText = syncErrorReason(err);
  if (st === "synced") syncErrorText = "";
  const el = $("#sync-status");
  if (!el) return;
  el.textContent = st === "synced" ? "☁ 已同步"
    : st === "syncing" ? "☁ 同步中"
    : st === "denied" ? "☁ 同步未啟用：權限不足（點此重試）"
    : st === "error" ? "☁ 同步失敗：" + (syncErrorText || "未知錯誤") + "（點此重試）"
    : demoMode ? "" : "☁ 同步未啟用：未登入";
  el.title = (st === "denied" || st === "error")
    ? syncErrorText + "。修正後不用重新整理，系統每 20 秒自動重試；點此可立即重試。"
    : "自選股與現有庫存跨裝置同步狀態";
  el.style.cursor = (st === "denied" || st === "error") ? "pointer" : "";
}
function scheduleSyncRetry(delayMs) {
  if (syncRetryTimer) clearTimeout(syncRetryTimer);
  syncNextRetryAt = Date.now() + (delayMs || 20000);
  syncRetryTimer = setTimeout(() => { syncRetryTimer = null; if (currentUser) initCloudSync(true); }, delayMs || 20000);
}
function localStateJson() {
  return JSON.stringify({w: [...watchlist].sort(), h: HOLDINGS, p: PAPER});
}
function applyCloudState(d) {
  watchlist = new Set(Array.isArray(d.watchlist) ? d.watchlist : []);
  HOLDINGS = (d.holdings && typeof d.holdings === "object") ? d.holdings : {};
  if (d.paper && typeof d.paper === "object" && isNum(d.paper.cash)) PAPER = d.paper;
  try {
    localStorage.setItem("tidebot-watchlist", JSON.stringify([...watchlist]));
    localStorage.setItem("tidebot-holdings", JSON.stringify(HOLDINGS));
    localStorage.setItem("tidebot-paper", JSON.stringify(PAPER));
    localStorage.setItem("tidebot-sync-ts", String(d.updatedAtMs || Date.now()));
  } catch (e) {}
  syncLastJson = localStateJson();
  if (STOCKS.length) { renderRanking(); renderWatchlist(); renderInventory(); if (currentView === "paper") renderPaper(); }
}
async function pushCloudState(force) {
  if (!db || !syncUid || !currentUser || syncUid !== currentUser.uid) return false;
  const uid = syncUid;
  if (!force && Date.now() < syncNextRetryAt) return false;
  const json = localStateJson();
  if (!force && json === syncLastJson && syncState === "synced") return true;
  const now = Date.now();
  try {
    await db.collection("userData").doc(uid).set({
      watchlist: [...watchlist], holdings: HOLDINGS, paper: PAPER, updatedAtMs: now,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    syncLastJson = json;
    try { localStorage.setItem("tidebot-sync-ts", String(now)); } catch (e) {}
    setSyncState("synced");
    return true;
  } catch (e) {
    console.warn("cloud sync push failed", e && e.code, e && e.message);
    setSyncState(e && e.code === "permission-denied" ? "denied" : "error", e);
    scheduleSyncRetry(20000);
    return false;
  }
}
async function initCloudSync(force) {
  if (demoMode || !currentUser || !db) { setSyncState("local"); return; }
  try {
    const lastUid = localStorage.getItem("tidebot-sync-uid");
    if (lastUid && lastUid !== currentUser.uid) {
      watchlist = new Set(); HOLDINGS = {}; PAPER = paperFresh(); syncLastJson = "";
      localStorage.removeItem("tidebot-watchlist");
      localStorage.removeItem("tidebot-holdings");
      localStorage.removeItem("tidebot-paper");
      localStorage.removeItem("tidebot-sync-ts");
    }
    localStorage.setItem("tidebot-sync-uid", currentUser.uid);
  } catch (e) {}
  if (syncInitPromise) {
    // 切帳號時舊帳號的初始化還在跑：等它結束（generation 已失效會自行中止）再初始化新帳號，
    // 不能把舊 promise 當新帳號的結果，否則新帳號永遠不同步、還可能寫到舊 uid。
    if (syncInitUid !== currentUser.uid)
      return syncInitPromise.catch(() => {}).then(() => { if (currentUser) return initCloudSync(true); });
    return syncInitPromise;
  }
  if (!force && syncUid === currentUser.uid && syncState === "synced") return;
  const gen = syncGen, uid = currentUser.uid;
  const stale = () => gen !== syncGen || !currentUser || currentUser.uid !== uid;
  syncInitUid = uid;
  const promise = (async () => {
    syncUid = uid;
    setSyncState("syncing");
    const ref = db.collection("userData").doc(uid);
    try {
      const snap = await ref.get();
      if (stale()) return;
      const localTs = Number(localStorage.getItem("tidebot-sync-ts") || 0);
      const localDirty = syncLastJson && localStateJson() !== syncLastJson;
      if (snap.exists && !localDirty && ((snap.data() || {}).updatedAtMs || 0) >= localTs) {
        applyCloudState(snap.data() || {});
        // 讀得到不代表寫得進去：merge 探測寫入，確認規則真的允許 userData 讀寫
        await ref.set({syncProbeAt: firebase.firestore.FieldValue.serverTimestamp()}, {merge: true});
        setSyncState("synced");
      } else {
        syncLastJson = "";
        if (!await pushCloudState(true)) return;
      }
      if (stale()) return;
    } catch (e) {
      if (stale()) return;
      console.warn("cloud sync init failed", e && e.code, e && e.message);
      setSyncState(e && e.code === "permission-denied" ? "denied" : "error", e);
      scheduleSyncRetry(20000); // 規則發布後自動恢復，不需重新整理/重新登入
      return;
    }
    if (stale()) return;
    if (syncUnsub) syncUnsub();
    syncUnsub = ref.onSnapshot(d => {
      if (stale() || !d.exists) return;
      const data = d.data() || {};
      const localTs = Number(localStorage.getItem("tidebot-sync-ts") || 0);
      if ((data.updatedAtMs || 0) > localTs) { applyCloudState(data); setSyncState("synced"); }
    }, e => {
      if (stale()) return;
      console.warn("cloud sync listen failed", e && e.code, e && e.message);
      setSyncState(e && e.code === "permission-denied" ? "denied" : "error", e);
      scheduleSyncRetry(20000);
    });
    if (syncTimer) clearInterval(syncTimer);
    syncTimer = setInterval(() => pushCloudState(false), 4000);
  })();
  syncInitPromise = promise;
  try { await promise; } finally {
    if (syncInitPromise === promise) { syncInitPromise = null; syncInitUid = null; }
  }
}
function stopCloudSync() {
  syncGen++; // 讓進行中的初始化在下一個 await 後自行中止，不復活舊帳號的 listener/timer
  if (syncUnsub) { syncUnsub(); syncUnsub = null; }
  if (syncTimer) { clearInterval(syncTimer); syncTimer = null; }
  if (syncRetryTimer) { clearTimeout(syncRetryTimer); syncRetryTimer = null; }
  syncUid = null; syncLastJson = ""; syncNextRetryAt = 0;
  setSyncState("local");
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) pushCloudState(false);
  else if (syncState === "denied" || syncState === "error") initCloudSync(true);
});
window.addEventListener("online", () => {
  if (syncState === "denied" || syncState === "error") initCloudSync(true);
});

function enterApp() {
  startPresence();
  const l = $("#auth-loading"); if (l) l.hidden = true;
  $("#gate").hidden = true; $("#app").hidden = false;
  $("#demo-banner").hidden = !demoMode;
  currentZone = "home"; currentView = "home";
  document.body.classList.remove("in-astro");
  $$(".theme-toggle").forEach(b => b.textContent = currentTheme() === "dark" ? "淡色系" : "深色系");
  ALL_VIEWS.forEach(v => { const el = $("#view-" + v); if (el) el.hidden = v !== "home"; });
  applyPerms();
  initCloudSync();
  loadData();
  // 重新整理停在當下頁面，不跳回首頁
  try {
    const saved = JSON.parse(sessionStorage.getItem("tidebot-view") || "null");
    if (saved && saved.view && saved.view !== "home" && canView(saved.view)) {
      if (saved.zone && saved.zone !== "track") currentZone = saved.zone;
      if (saved.view === "detail" && saved.code) {
        const wait = setInterval(() => {
          if (STOCKS && STOCKS.length) { clearInterval(wait); openStock(saved.code); }
        }, 300);
        setTimeout(() => clearInterval(wait), 15000);
      } else {
        showView(saved.view);
      }
    }
  } catch (e) {}
}


/* 申請帳號上傳訂閱紀錄截圖（壓縮後存使用者文件，站長審核時看） */
function bindSubShot() {
  const input = $("#sub-shot"); if (!input || input.dataset.bound) return;
  input.dataset.bound = "1";
  document.querySelectorAll(".sub-course").forEach(cb =>
    cb.addEventListener("change", async () => {
      const picked = visibleApplicationCourses([...document.querySelectorAll(".sub-course:checked")].map(x => x.value));
      try {
        await db.collection("users").doc(currentUser.uid).update({subCourse: picked.join("、")});
        const msg = $("#sub-shot-msg");
        if (msg) msg.textContent = picked.length
          ? "已記錄訂閱課程：" + picked.join("、") + "，請上傳 " + picked.length + " 張訂閱紀錄截圖。"
          : "請至少勾選一個訂閱課程。";
      } catch (e) {
        const msg = $("#sub-shot-msg");
        if (msg) msg.textContent = "記錄課程失敗：" + e.message + "（請確認 Firestore 規則已發布最新版）";
      }
    }));
  input.addEventListener("change", async () => {
    const files = [...(input.files || [])].slice(0, 3); if (!files.length) return;
    const msg = $("#sub-shot-msg");
    const shots = [];
    for (const file of files) {
      const dataUrl = await new Promise(res => {
        const img = new Image();
        img.onload = () => {
          const scale = Math.min(1, 900 / img.width);
          const cv = document.createElement("canvas");
          cv.width = Math.round(img.width * scale); cv.height = Math.round(img.height * scale);
          cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);
          res(cv.toDataURL("image/jpeg", 0.72));
        };
        img.onerror = () => res(null); // 壞圖不能讓上傳永遠卡住
        img.src = URL.createObjectURL(file);
      });
      if (dataUrl) shots.push(dataUrl);
    }
    if (!shots.length) { if (msg) msg.textContent = "截圖讀取失敗，請換一張圖片再試。"; return; }
    const prev = $("#sub-shot-preview");
    if (prev) { prev.src = shots[0]; prev.hidden = false; }
    try {
      await db.collection("users").doc(currentUser.uid).update({subShot: shots[0], subShots: shots});
      if (msg) msg.textContent = "已上傳 " + shots.length + " 張訂閱紀錄截圖，等待站長審核。";
    } catch (e) {
      if (msg) msg.textContent = "上傳失敗：" + e.message;
    }
  });
}


/* 先提供資料再登入：課程+截圖先存本機，登入後自動寫入申請文件 */
let preShots = [];
let googleBtnForced = false; // 已核准會員/切換帳號入口：不要求先上傳截圖，取消登入後按鈕也要留著
function bindPreApply() {
  const input = $("#pre-shot"); if (!input) return;
  syncAstroCourseOptions();
  if (input.dataset.bound) { // 已綁定也要刷新按鈕/連結狀態，登出後不能停在上一個帳號的畫面
    const approved0 = $("#btn-approved-login");
    if (approved0) approved0.style.display = googleBtnForced ? "none" : "";
    refreshGoogleBtn();
    return;
  }
  input.dataset.bound = "1";
  input.addEventListener("change", async () => {
    const files = [...(input.files || [])].slice(0, 3);
    preShots = [];
    for (const file of files) {
      const dataUrl = await new Promise(res => {
        const img = new Image();
        img.onload = () => {
          const scale = Math.min(1, 900 / img.width);
          const cv = document.createElement("canvas");
          cv.width = Math.round(img.width * scale); cv.height = Math.round(img.height * scale);
          cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);
          res(cv.toDataURL("image/jpeg", 0.72));
        };
        img.onerror = () => res(null); // 壞圖不能讓上傳永遠卡住
        img.src = URL.createObjectURL(file);
      });
      if (dataUrl) preShots.push(dataUrl);
    }
    try { localStorage.setItem("pre-apply", JSON.stringify({shots: preShots})); } catch (e) {}
    refreshGoogleBtn();
  });
  document.querySelectorAll(".pre-course").forEach(cb =>
    cb.addEventListener("change", () => {
      const picked = visibleApplicationCourses([...document.querySelectorAll(".pre-course:checked")].map(x => x.value));
      try {
        const cur = JSON.parse(localStorage.getItem("pre-apply") || "{}");
        cur.course = picked.join("、"); cur.shots = preShots.length ? preShots : (cur.shots || []);
        localStorage.setItem("pre-apply", JSON.stringify(cur));
      } catch (e) {}
      refreshGoogleBtn();
    }));
  refreshGoogleBtn();
  const approved = $("#btn-approved-login");
  if (approved && !approved.dataset.bound) {
    approved.dataset.bound = "1";
    approved.addEventListener("click", e => {
      e.preventDefault();
      googleBtnForced = true;
      approved.style.display = "none";
      refreshGoogleBtn();
    });
  }
}

function refreshGoogleBtn() {
  const btn = $("#btn-google"); if (!btn) return;
  if (googleBtnForced) {
    btn.style.display = "";
    const msg0 = $("#pre-shot-msg");
    if (msg0) msg0.textContent = "請按下方 Google 登入，選擇要登入的帳號。";
    return;
  }
  const picked = visibleApplicationCourses([...document.querySelectorAll(".pre-course:checked")].map(x => x.value)).length;
  let shots = preShots.length;
  if (!shots) {
    try { shots = (JSON.parse(localStorage.getItem("pre-apply") || "{}").shots || []).length; } catch (e) {}
  }
  const ok = picked > 0 && shots >= picked;
  btn.style.display = ok ? "" : "none";
  const msg = $("#pre-shot-msg");
  if (msg && !ok) msg.textContent = picked === 0
    ? "請先勾選訂閱課程並上傳訂閱紀錄截圖，完成後才會出現 Google 登入按鈕。"
    : "已勾 " + picked + " 個課程，請上傳 " + picked + " 張訂閱紀錄截圖，完成後才會出現 Google 登入按鈕。";
  if (msg && ok) msg.textContent = "資料齊全，請按下方 Google 登入送出申請。";
}
async function applyPreData(user) {
  try {
    const cur = JSON.parse(localStorage.getItem("pre-apply") || "null");
    if (!cur || (!cur.course && !(cur.shots || []).length)) return;
    const data = {};
    const courses = visibleApplicationCourses(cur.course);
    if (courses.length) data.subCourse = courses.join("、");
    if ((cur.shots || []).length) { data.subShot = cur.shots[0]; data.subShots = cur.shots; }
    await db.collection("users").doc(user.uid).update(data);
    localStorage.removeItem("pre-apply");
  } catch (e) {
    const msg = $("#sub-shot-msg");
    if (msg) msg.textContent = "申請資料寫入失敗：" + e.message + "，請在下方重新勾選課程並上傳截圖。";
  }
}


/* 線上人數：presence 心跳，2 分鐘內有心跳算線上 */
let presenceTimer = null, presenceUnsub = null, presenceUid = null, presenceRetryTimer = null;
function stopPresence() {
  if (presenceRetryTimer) { clearTimeout(presenceRetryTimer); presenceRetryTimer = null; }
  if (presenceTimer) { clearInterval(presenceTimer); presenceTimer = null; }
  if (presenceUnsub) { presenceUnsub(); presenceUnsub = null; }
  // 登出/切帳號/被撤銷時刪掉自己的心跳，不留 2 分鐘幽靈人數（auth 還在時呼叫才刪得掉）
  if (db && presenceUid && currentUser && currentUser.uid === presenceUid)
    db.collection("presence").doc(presenceUid).delete().catch(() => {});
  presenceUid = null;
}
function startPresence() {
  if (!db || !currentUser || presenceTimer) return;
  const uid = currentUser.uid;
  presenceUid = uid;
  // 只存時間戳、不存 email：線上人數需全員可讀 presence，存 email 等於公開全員信箱
  const beat = () => { if (currentUser && currentUser.uid === uid)
    db.collection("presence").doc(uid).set({ts: Date.now()}).catch(() => {}); };
  beat();
  presenceTimer = setInterval(beat, 60000);
  presenceUnsub = db.collection("presence").onSnapshot(snap => {
    const cutoff = Date.now() - 120000;
    let n = 0;
    snap.forEach(d => { if ((d.data().ts || 0) > cutoff) n++; });
    const el = $("#online-count");
    if (el) el.textContent = "線上人數：" + n;
  }, () => {
    // 監聽失敗（規則未發布等）清掉 unsub 與計時 key，20 秒後重新訂閱，
    // 規則後發布不用重新登入就能恢復線上人數。
    if (presenceUid !== uid) return;
    if (presenceUnsub) { presenceUnsub(); presenceUnsub = null; }
    if (presenceTimer) { clearInterval(presenceTimer); presenceTimer = null; }
    presenceUid = null;
    if (presenceRetryTimer) clearTimeout(presenceRetryTimer);
    presenceRetryTimer = setTimeout(() => {
      presenceRetryTimer = null;
      if (currentUser && currentUser.uid === uid) startPresence();
    }, 20000);
  });
}

/* 登入世代：切帳號/登出後，舊帳號還在飛的 checkApproval/範本讀取一律作廢，
   不能把舊帳號的權限套到新帳號身上。 */
let authGen = 0, checkSeq = 0, userDocUnsub = null;
let tplUnsub = null, tplSubKey = "", currentTplPerms = null, expiryTimer = null;
let tplRetryTimer = null, userDocRetryTimer = null;
function stopTemplateWatch() {
  if (tplRetryTimer) { clearTimeout(tplRetryTimer); tplRetryTimer = null; }
  if (tplUnsub) { tplUnsub(); tplUnsub = null; }
  tplSubKey = ""; currentTplPerms = null;
}
function storedBasePerms() {
  const d = currentUserDoc;
  return (d && d.perms && typeof d.perms === "object") ? d.perms : null;
}
/* 套範本帳號即時跟範本走：監聽 config/permTemplates，站長改範本不用會員重新整理。
   範本被刪/改名時退回帳號儲存的 perms（套用範本時已同步寫入副本，不會退回全開）。 */
function watchTemplate(uid, name) {
  const key = uid + "|" + name;
  if (tplSubKey === key && tplUnsub) return;
  stopTemplateWatch();
  tplSubKey = key;
  tplUnsub = db.collection("config").doc("permTemplates").onSnapshot(tdoc => {
    if (!currentUser || currentUser.uid !== uid || !currentUserDoc ||
        currentUserDoc.permTemplate !== name || currentUserDoc.status !== "approved") return;
    const tpls = (tdoc.exists && tdoc.data().templates) || {};
    currentTplPerms = tpls[name] ? copyPerms(tpls[name]) : null;
    // 範本讀不到且帳號無 perms 副本：fail-closed（只剩加開），不可退回全開；
    // 有副本照用副本（選範本時有同步寫入，正常範本會員不會被鎖死）。
    currentPerms = unionPerms(currentTplPerms || storedBasePerms() || {astro: [], aplus: []},
      currentUserDoc.extraPerms);
    if (!$("#app").hidden) applyPerms();
  }, () => {
    // 監聽失敗清掉 unsub 與 key 並排重訂閱，規則後發布能自動恢復；
    // 無 perms 副本時先 fail-closed（只剩加開），不全開。
    if (tplSubKey !== key) return;
    if (tplUnsub) { tplUnsub(); tplUnsub = null; }
    tplSubKey = ""; currentTplPerms = null;
    if (currentUser && currentUser.uid === uid && currentUserDoc &&
        currentUserDoc.permTemplate === name && currentUserDoc.status === "approved") {
      currentPerms = unionPerms(storedBasePerms() || {astro: [], aplus: []},
        currentUserDoc.extraPerms);
      if (!$("#app").hidden) applyPerms();
      if (tplRetryTimer) clearTimeout(tplRetryTimer);
      tplRetryTimer = setTimeout(() => {
        tplRetryTimer = null;
        if (currentUser && currentUser.uid === uid && currentUserDoc &&
            currentUserDoc.permTemplate === name &&
            currentUserDoc.status === "approved") watchTemplate(uid, name);
      }, 20000);
    }
  });
}
function scheduleExpiryCheck(user, data) {
  if (expiryTimer) { clearTimeout(expiryTimer); expiryTimer = null; }
  const d = expiresDateStr(data && data.expiresAt);
  if (!d) return;
  const delay = Date.parse(d + "T23:59:59+08:00") - Date.now() + 1000;
  if (!(delay > 0)) return;
  // 頁面開著跨過到期日也要擋下，不能等下次重新整理；setTimeout 上限約 24.8 天，到時再排一次
  expiryTimer = setTimeout(() => {
    if (currentUser && currentUser.uid === user.uid) checkApproval(currentUser);
  }, Math.min(delay, 2147483647));
}

let siteSettingsUnsub = null, siteSettingsUid = "";
function stopSiteSettingsWatch() {
  if (siteSettingsUnsub) { siteSettingsUnsub(); siteSettingsUnsub = null; }
  siteSettingsUid = "";
  astroMemberVisible = false;
  syncAstroCourseOptions();
}
function watchSiteSettings(user) {
  if (!db || !user) return;
  if (siteSettingsUid === user.uid && siteSettingsUnsub) return;
  stopSiteSettingsWatch();
  siteSettingsUid = user.uid;
  siteSettingsUnsub = db.collection("config").doc("siteSettings").onSnapshot(doc => {
    if (!currentUser || currentUser.uid !== user.uid) return;
    astroMemberVisible = !!(doc.exists && doc.data() && doc.data().astroVisible === true);
    syncAstroCourseOptions();
    if (!$("#app").hidden) {
      applyPerms();
      renderExtraApply();
      if (astroAllowed() && STOCKS.length) renderAstroAll();
    } else updateAstroOwnerControls();
  }, () => {
    // 讀不到設定就維持 fail-closed（只有站長看得到），不退回開放
    if (siteSettingsUid !== user.uid) return;
    if (siteSettingsUnsub) { siteSettingsUnsub(); siteSettingsUnsub = null; }
    siteSettingsUid = "";
    astroMemberVisible = false;
    syncAstroCourseOptions();
    if (!$("#app").hidden) { applyPerms(); renderExtraApply(); }
  });
}
async function setAstroMemberVisible(on) {
  if (!isOwner || !db) return;
  const prev = astroMemberVisible;
  astroMemberVisible = !!on;
  syncAstroCourseOptions();
  applyPerms();
  renderExtraApply();
  if (astroAllowed() && STOCKS.length) renderAstroAll();
  try {
    await db.collection("config").doc("siteSettings").set(
      {astroVisible: !!on, updatedAt: firebase.firestore.FieldValue.serverTimestamp()},
      {merge: true});
  } catch (e) {
    astroMemberVisible = prev;
    syncAstroCourseOptions();
    applyPerms();
    renderExtraApply();
    alert("太空人專區顯示設定儲存失敗：" + e.message +
      "\n請確認 Firestore 規則已發布（含 config 站台設定，站長可寫）。");
  }
}
function setAstroOwnerShow(on) {
  if (!isOwner) return;
  astroOwnerShow = !!on;
  try { localStorage.setItem("tidebot-owner-astro-show", on ? "1" : "0"); } catch (e) {}
  applyPerms();
  if (astroAllowed() && STOCKS.length) renderAstroAll();
}

async function checkApproval(user) {
  const gen = authGen, seq = ++checkSeq;
  const stale = () => gen !== authGen || seq !== checkSeq ||
    !currentUser || currentUser.uid !== user.uid;
  isOwner = !!(user.email && user.emailVerified && window.OWNER_EMAIL &&
    user.email.toLowerCase() === String(window.OWNER_EMAIL).toLowerCase());
  isAdmin = isOwner;
  if (isOwner) {
    if (userDocUnsub) { userDocUnsub(); userDocUnsub = null; }
    stopTemplateWatch();
    if (expiryTimer) { clearTimeout(expiryTimer); expiryTimer = null; }
    currentUserDoc = null; currentPerms = null;
    watchSiteSettings(user);
    enterApp();
    return;
  }
  const ref = db.collection("users").doc(user.uid);
  const snap = await ref.get();
  if (stale()) return;
  let data;
  if (!snap.exists) {
    // 首次登入：建立待審核紀錄（status 只能是 pending，見 firestore.rules）
    await ref.set({
      email: user.email, displayName: user.displayName || "",
      status: "pending",
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    if (stale()) return;
    data = {email: user.email, status: "pending"};
  } else {
    data = snap.data();
  }
  const applyDoc = (doc) => {
    if (stale()) return true;
    currentUserDoc = doc;
    isAdmin = doc.role === "admin" && doc.status === "approved" && !isExpiredUser(doc);
    const tab = $("#tab-admin"); if (tab) tab.hidden = !canAdmin();
    const ctab = $("#tab-changelog"); if (ctab) ctab.hidden = !isOwner;
    if (doc.status === "approved" && !isExpiredUser(doc)) {
      try { localStorage.removeItem("pre-apply"); } catch (e) {} // 已核准就清掉申請暫存，不留給下一個帳號
      if (doc.permTemplate) {
        watchTemplate(user.uid, doc.permTemplate);
        // 範本監聽還沒回來前先用快取/儲存副本；extraPerms 變更時也靠這行即時聯集
        const cached = (tplSubKey === user.uid + "|" + doc.permTemplate) ? currentTplPerms : null;
        // 範本還沒讀到/讀不到且無 perms 副本：先 fail-closed（只剩加開），
        // 範本監聽回來後再套範本權限；有副本照用副本。
        currentPerms = unionPerms(cached || storedBasePerms() || {astro: [], aplus: []},
          doc.extraPerms);
      } else {
        stopTemplateWatch();
        currentPerms = unionPerms(storedBasePerms(), doc.extraPerms);
      }
      scheduleExpiryCheck(user, doc);
      watchSiteSettings(user);
      if ($("#app").hidden) enterApp();
      else { applyPerms(); if (canAdmin() && currentView === "admin") renderAdmin(); }
      renderExtraApply();
      return true;
    }
    // 未核准/已拒絕/已到期（包含使用中被站長改狀態）：立刻退出主站並停同步與心跳，
    // 不能只在「進站那一刻」檢查、之後被撤銷還繼續用。
    stopTemplateWatch();
    if (expiryTimer) { clearTimeout(expiryTimer); expiryTimer = null; }
    currentPerms = {astro: [], aplus: []};
    stopCloudSync(); stopPresence();
    const panel = $("#extra-apply-panel"); if (panel) panel.hidden = true;
    if (doc.status === "approved" && isExpiredUser(doc)) {
      $("#expired-email").textContent = user.email;
      $("#expired-date").textContent = expiresDateStr(doc.expiresAt);
      showGate("expired");
    } else if (doc.status === "rejected") {
      $("#rejected-email").textContent = user.email;
      showGate("rejected");
    } else {
      $("#pending-email").textContent = user.email;
      showGate("pending"); bindSubShot();
    }
    return false;
  };
  if (userDocUnsub) userDocUnsub();
  userDocUnsub = ref.onSnapshot(d => {
    if (stale()) return;
    if (!d.exists) {
      // 使用中帳號被刪除：退出主站；不自動重建申請紀錄（按「重新檢查」才重新申請）
      currentUserDoc = null; isAdmin = false;
      currentPerms = {astro: [], aplus: []};
      stopTemplateWatch(); stopCloudSync(); stopPresence();
      $("#pending-email").textContent = user.email;
      showGate("pending"); bindSubShot();
      return;
    }
    applyDoc(d.data());
  }, () => {
    // 監聽失敗清掉 unsub，20 秒後重新確認審核狀態並重新訂閱，
    // 規則後發布不用重新登入就能恢復（被拒絕/刪除/到期也才擋得住）。
    if (stale()) return;
    if (userDocUnsub) { userDocUnsub(); userDocUnsub = null; }
    if (userDocRetryTimer) clearTimeout(userDocRetryTimer);
    userDocRetryTimer = setTimeout(() => {
      userDocRetryTimer = null;
      if (currentUser && currentUser.uid === user.uid) checkApproval(currentUser);
    }, 20000);
  });
  if (applyDoc(data)) return;
  if (data.status === "pending" || data.status === "rejected") applyPreData(user);
}


/* ===== 第二次申請：已核准會員再報名其他課程，申請加開權限 =====
   寫入 users/{uid}.extraApply={courses,shots,status:"pending",appliedAt}；
   管理員核准後把課程權限聯集進 extraPerms，原 perms/範本/到期日不動。 */
let extraShots = [];
function compressShotFiles(files) {
  return Promise.all([...files].slice(0, 3).map(file => new Promise(res => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 900 / img.width);
      const cv = document.createElement("canvas");
      cv.width = Math.round(img.width * scale); cv.height = Math.round(img.height * scale);
      cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);
      res(cv.toDataURL("image/jpeg", 0.72));
    };
    img.onerror = () => res(null);
    img.src = URL.createObjectURL(file);
  }))).then(a => a.filter(Boolean));
}
function renderExtraApply() {
  const panel = $("#extra-apply-panel"), body = $("#extra-apply-body");
  if (!panel || !body) return;
  if (demoMode || canAdmin() || !currentUser || !currentUserDoc ||
      currentUserDoc.status !== "approved") { panel.hidden = true; return; }
  const sig = [currentUser.uid, astroCourseOptionVisible() ? "astro-on" : "astro-off",
    currentUserDoc.subCourse || "",
    currentUserDoc.extraApply ? currentUserDoc.extraApply.status + "|" +
      (Array.isArray(currentUserDoc.extraApply.courses) ? currentUserDoc.extraApply.courses : []).join(",") + "|" +
      (currentUserDoc.extraApply.appliedAt || "") : ""].join("::");
  if (panel.dataset.sig === sig && body.innerHTML) { panel.hidden = false; return; }
  panel.dataset.sig = sig;
  extraShots = []; // 換帳號/狀態變更後不沿用上一輪選的截圖
  panel.hidden = false;
  const approved = (currentUserDoc.subCourse || "").split("、").filter(Boolean);
  const approvedVisible = visibleApplicationCourses(approved);
  const availableCourses = COURSES.filter(c => astroCourseOptionVisible() || !isAstroCourseName(c));
  const ex = currentUserDoc.extraApply || null;
  const pending = ex && ex.status === "pending";
  const remain = availableCourses.filter(c => !approved.includes(c));
  let html = `<p class="hint">目前已核准課程：${approvedVisible.length ? esc(approvedVisible.join("、")) : approved.length ? "（無可顯示課程）" : "（尚未記錄）"}。` +
    `之後再報名其他課程，在這裡選課程並上傳訂閱紀錄截圖送出，站長審核通過後直接加開該專區，原本的權限不受影響，不用重新申請帳號。</p>`;
  if (pending) {
    const pendingCourses = visibleApplicationCourses(ex.courses);
    html += `<p><b>⏳ 加開申請審核中${pendingCourses.length ? "：" + esc(pendingCourses.join("、")) : ""}</b>` +
      `${ex.appliedAt ? "（" + new Date(ex.appliedAt).toLocaleString("zh-TW") + " 送出）" : ""}，審核通過後重新整理即可看到新專區。</p>` +
      `<button type="button" class="btn-ghost small" id="extra-cancel">取消這次申請</button>`;
  } else if (!remain.length) {
    html += `<p class="hint">目前可申請的課程都已核准，沒有可再申請的課程。</p>`;
  } else {
    if (ex && ex.status === "rejected") {
      const rejectedCourses = visibleApplicationCourses(ex.courses);
      html += `<p class="gate-error">上次加開申請${rejectedCourses.length ? "（" + esc(rejectedCourses.join("、")) + "）" : ""}未通過，可確認訂閱後重新申請。</p>`;
    }
    if (ex && ex.status === "approved") {
      const addedCourses = visibleApplicationCourses(ex.courses);
      if (addedCourses.length) html += `<p class="hint">✅ 已加開：${esc(addedCourses.join("、"))}。</p>`;
    }
    html += `<p>要加開哪個課程？（可複選，已核准的不用再選）</p>` +
      availableCourses.map(c => approved.includes(c)
        ? `<label><input type="checkbox" disabled checked> ${esc(c)}（已核准）</label>`
        : `<label><input type="checkbox" class="extra-course" value="${esc(c)}"> ${esc(c)}</label>`).join("") +
      `<p>訂閱紀錄截圖（選幾個課程就上傳幾張）</p>
       <input id="extra-shot" type="file" accept="image/*" multiple>
       <p id="extra-msg" class="hint">請勾選要加開的課程並上傳訂閱紀錄截圖。</p>
       <button type="button" class="btn-primary" id="extra-submit" disabled>送出加開申請</button>`;
  }
  body.innerHTML = html;
  const cancel = $("#extra-cancel");
  if (cancel) cancel.addEventListener("click", async () => {
    cancel.disabled = true;
    try {
      await db.collection("users").doc(currentUser.uid)
        .update({extraApply: firebase.firestore.FieldValue.delete()});
    } catch (e) { cancel.disabled = false; alert("取消失敗：" + e.message); }
  });
  const submit = $("#extra-submit");
  if (!submit) return;
  const refresh = () => {
    const picked = visibleApplicationCourses([...document.querySelectorAll(".extra-course:checked")].map(x => x.value)).length;
    const ok = picked > 0 && extraShots.length >= picked;
    submit.disabled = !ok;
    const msg = $("#extra-msg");
    if (msg) msg.textContent = ok ? "資料齊全，按下方送出加開申請。"
      : picked === 0 ? "請勾選要加開的課程並上傳訂閱紀錄截圖。"
      : "已勾 " + picked + " 個課程，請上傳 " + picked + " 張訂閱紀錄截圖（目前 " + extraShots.length + " 張）。";
  };
  document.querySelectorAll(".extra-course").forEach(cb => cb.addEventListener("change", refresh));
  const input = $("#extra-shot");
  if (input) input.addEventListener("change", async () => {
    extraShots = await compressShotFiles(input.files || []);
    refresh();
  });
  submit.addEventListener("click", async () => {
    const picked = visibleApplicationCourses([...document.querySelectorAll(".extra-course:checked")].map(x => x.value));
    if (!picked.length || extraShots.length < picked.length) return;
    submit.disabled = true;
    try {
      await db.collection("users").doc(currentUser.uid).update({
        extraApply: {courses: picked, shots: extraShots.slice(0, picked.length),
                     status: "pending", appliedAt: Date.now()}
      });
      extraShots = [];
      const msg = $("#extra-msg");
      if (msg) msg.textContent = "已送出加開申請，等待站長審核；原權限照常使用。";
    } catch (e) {
      submit.disabled = false;
      const msg = $("#extra-msg");
      if (msg) msg.textContent = "送出失敗：" + e.message + "（請確認 Firestore 規則已發布最新版）";
    }
  });
  refresh();
}

function initAuth() {
  if (!configReady) {
    // 尚未設定 Firebase：顯示示範模式入口，正式上線填好 config 後自動改為強制登入
    $("#demo-note").hidden = false;
    $("#btn-google").disabled = true;
    $("#btn-google").style.opacity = .45;
    showGate("login"); bindPreApply();
    return;
  }
  firebase.initializeApp(window.FIREBASE_CONFIG);
  auth = firebase.auth();
  db = firebase.firestore();
  auth.onAuthStateChanged(async (user) => {
    authGen++; // 新的登入狀態作廢舊帳號還在飛的審核讀取
    currentUser = user;
    updateCurrentAccount();
    const err0 = $("#gate-error");
    if (!user) {
      stopSiteSettingsWatch();
      isOwner = false; isAdmin = false; currentUserDoc = null;
      currentPerms = {astro: [], aplus: []};
      if (userDocUnsub) { userDocUnsub(); userDocUnsub = null; }
      stopTemplateWatch(); stopCloudSync(); stopPresence();
      if (expiryTimer) { clearTimeout(expiryTimer); expiryTimer = null; }
      showGate("login"); bindPreApply(); return;
    }
    googleBtnForced = false;
    err0.hidden = false; err0.textContent = "已登入，正在確認審核狀態…";
    const gen = authGen;
    try { await checkApproval(user); }
    catch (e) {
      if (gen !== authGen || !currentUser || currentUser.uid !== user.uid) return;
      showGate("login"); bindPreApply();
      const err = $("#gate-error");
      err.hidden = false;
      err.textContent = "讀取審核狀態失敗：" + e.message + "（請確認 Firestore 已建立且規則已發布）";
    }
  });
}

function googleProvider() {
  const provider = new firebase.auth.GoogleAuthProvider();
  provider.setCustomParameters({prompt: "select_account"});
  return provider;
}
async function signInGoogle() {
  const err = $("#gate-error"); err.hidden = true;
  try {
    if (!auth) throw new Error("登入服務尚未載入，請重新整理頁面");
    err.hidden = false;
    err.textContent = "正在開啟 Google 帳號選擇…";
    try {
      await auth.signInWithPopup(googleProvider());
    } catch (e2) {
      if (e2 && (e2.code === "auth/popup-blocked" || e2.code === "auth/cancelled-popup-request")) {
        err.textContent = "彈出視窗被擋，改用跳轉登入…";
        await auth.signInWithRedirect(googleProvider());
        return;
      }
      throw e2;
    }
  } catch (e) {
    err.hidden = false;
    err.textContent = "登入失敗：" + e.message;
    refreshGoogleBtn(); // 取消選帳號後按鈕狀態要還原，不能卡在隱藏
  }
}
$("#btn-google").addEventListener("click", signInGoogle);
$("#btn-demo").addEventListener("click", () => { demoMode = true; enterApp(); });
$("#btn-recheck").addEventListener("click", () => { if (currentUser) checkApproval(currentUser); });
function resetAuthState() {
  authGen++; checkSeq++;
  stopSiteSettingsWatch();
  stopCloudSync(); stopPresence(); // presence 刪除要在 signOut 前、currentUser 還在時做
  if (userDocUnsub) { userDocUnsub(); userDocUnsub = null; }
  stopTemplateWatch();
  if (expiryTimer) { clearTimeout(expiryTimer); expiryTimer = null; }
  currentPerms = {astro: [], aplus: []}; currentUserDoc = null;
  isOwner = false; isAdmin = false;
  currentZone = "home"; currentView = "home"; demoMode = false;
  googleBtnForced = false;
  // 帳號隔離：上一帳號的申請暫存/截圖/停留頁面不能被下一個帳號沿用
  extraShots = []; preShots = [];
  try {
    localStorage.removeItem("pre-apply");
    sessionStorage.removeItem("tidebot-view");
  } catch (e) {}
  document.querySelectorAll(".pre-course, .sub-course").forEach(cb => { cb.checked = false; });
  syncAstroCourseOptions();
  ["#pre-shot", "#sub-shot"].forEach(sel => { const el = $(sel); if (el) el.value = ""; });
  const prev = $("#sub-shot-preview"); if (prev) { prev.hidden = true; prev.removeAttribute("src"); }
  const panel = $("#extra-apply-panel");
  if (panel) { panel.hidden = true; delete panel.dataset.sig; }
  const body = $("#extra-apply-body"); if (body) body.innerHTML = "";
  // 管理員登出換會員登入：審核清單/範本/改版紀錄的 email、截圖不能留在隱藏 DOM
  ["#admin-list", "#admin-templates", "#changelog-list"].forEach(sel => {
    const el = $(sel); if (el) el.innerHTML = "";
  });
  clearAstroDom();
  if (userDocRetryTimer) { clearTimeout(userDocRetryTimer); userDocRetryTimer = null; }
}
const doLogout = async () => {
  resetAuthState();
  if (auth) { try { await auth.signOut(); } catch (e) {} }
  currentUser = null; updateCurrentAccount();
  showGate("login"); bindPreApply();
};
/* 切換帳號：先登出，再跳 Google 帳號選擇選不同帳號（取消則停在登入頁可重選） */
const doSwitchAccount = async () => {
  resetAuthState();
  if (auth) { try { await auth.signOut(); } catch (e) {} }
  currentUser = null; updateCurrentAccount();
  googleBtnForced = true; // 切換帳號不要求重傳截圖；取消選帳號後按鈕仍要能再按
  showGate("login"); bindPreApply();
  signInGoogle();
};
const syncStatusEl = $("#sync-status");
if (syncStatusEl) syncStatusEl.addEventListener("click", () => initCloudSync(true));
$("#btn-logout").addEventListener("click", doLogout);
const btnSwitch = $("#btn-switch-account");
if (btnSwitch) btnSwitch.addEventListener("click", doSwitchAccount);
$("#btn-logout-pending").addEventListener("click", doSwitchAccount);
$("#btn-logout-rejected").addEventListener("click", doSwitchAccount);
const btnLogoutExpired = $("#btn-logout-expired");
if (btnLogoutExpired) btnLogoutExpired.addEventListener("click", doSwitchAccount);

/* 連買天數前端備援（gf，Chia 16:17 主力連買3+外資連買3 篩出 0 檔）：
   管線欄位未進站時（舊版管線 run 蓋掉新欄位），用已載入的
   inst_history（外資/投信）與 broker_cache mainHist（主力）在前端
   以同一定義補算，欄位已存在者不覆寫。缺歷史不判定、不編造。 */
function applyStreakFallback(stocks, bc, ih) {
  const dates = (ih && ih.dates) || [], series = (ih && ih.series) || {};
  for (const s of stocks || []) {
    if (isEtfStock(s)) continue;
    const hist = series[s.code] || {};
    [["foreignStreak", "foreignStreakDate", 0, "foreignNet"],
     ["trustStreak", "trustStreakDate", 1, "trustNet"]].forEach(([key, dkey, idx, field]) => {
      if (isNum(s[key]) || !s.instDate) return;
      const vals = {};
      for (const d of dates) {
        const v = hist[d];
        if (Array.isArray(v) && isNum(v[idx])) vals[d] = v[idx];
      }
      if (isNum(s[field])) vals[s.instDate] = s[field];
      if (!(s.instDate in vals)) return;
      const cal = dates.filter(d => d <= s.instDate);
      if (!cal.length || cal[cal.length - 1] !== s.instDate) cal.push(s.instDate);
      let streak = 0;
      for (let i = cal.length - 1; i >= 0; i--) {
        if ((vals[cal[i]] || 0) > 0) streak++; else break;
      }
      s[key] = streak; s[dkey] = s.instDate;
    });
    if (!isNum(s.mainStreak) && s.brokerDate) {
      const mh = {};
      for (const [d, v] of ((bc || {})[s.code] || {}).mainHist || []) {
        if (isNum(v)) mh[d] = v;
      }
      const ds = Object.keys(mh).sort();
      if (ds.length && ds[ds.length - 1] === s.brokerDate) {
        let streak = 0;
        for (let i = ds.length - 1; i >= 0; i--) {
          if (mh[ds[i]] > 0) streak++; else break;
        }
        s.mainStreak = streak; s.mainStreakDate = s.brokerDate;
      }
    }
  }
}

/* ================= 資料載入 ================= */
async function loadData() {
  try {
    const [m, s, bc, ih] = await Promise.all([
      fetch("data/market.json", {cache: "no-cache"}).then(r => r.json()),
      fetch("data/stocks.json", {cache: "no-cache"}).then(r => r.json()),
      fetch("data/broker_cache.json?t=" + Date.now(), {cache: "no-store"})
        .then(r => r.ok ? r.json() : {}).catch(() => ({})),
      fetch("data/inst_history.json", {cache: "no-cache"})
        .then(r => r.ok ? r.json() : {}).catch(() => ({}))
    ]);
    MARKET = m; STOCKS = s.stocks || []; META = s.meta || m.meta || {};
    await loadSplits();
    splitAdjustStocks(STOCKS);
    applyAccumulation(STOCKS, bc || {});
    applyStreakFallback(STOCKS, bc || {}, ih || {});
  } catch (e) {
    MARKET = null; STOCKS = [];
    $("#meta-line").textContent = "資料載入失敗，請確認 data/market.json 與 data/stocks.json 存在。";
  }
  $("#meta-line").textContent =
    (META.sample ? "目前為範例資料，執行 GitHub Actions 更新後會換成真實盤後資料。" : "") +
    (META.updatedAt ? " 最後更新：" + META.updatedAt : "");
  renderOverview(); renderAstroAll(); loadIntraday(); loadTxf(); renderMainForce(); renderPresets(); renderConditions(); renderRanking(); renderWatchlist();
  if (canAdmin() && currentView === "admin") renderAdmin();
  loadDigest(); loadCalendar(); loadPreopen(); loadActiveEtf();
}

/* 每日彙整（data/digest.json，每日 20:00 由 Actions 產生；缺檔時誠實標示） */
async function refreshDigest(forceRender) {
  try {
    const r = await fetch("data/digest.json?t=" + Date.now(), {cache: "no-store"});
    if (!r.ok) return false;
    const d = await r.json();
    if (DIGEST && d.date && DIGEST.date && d.date < DIGEST.date) return false; // 防回退
    const changed = !DIGEST || d.generatedAt !== DIGEST.generatedAt || d.date !== DIGEST.date;
    if (changed) DIGEST = d;
    if (changed || forceRender) { renderDigest(); renderPreopen(); }
    return changed;
  } catch (e) { return false; }
}
async function loadDigest() {
  // 每月大戶持股表要讀 holdings_monthly：與彙整平行先抓，
  // 不等 K線/財報等大檔，避免彙整先畫出全「—」的空白表（6588 截圖）。
  const holdingsReady = loadHoldingsMonthly().catch(() => null);
  await refreshDigest(true);
  await holdingsReady;
  renderDigest();
  try {
    const vr = await fetch("data/video.json", {cache: "no-cache"});
    VIDEO_MANIFEST = vr.ok ? await vr.json() : null;
  } catch (e) { VIDEO_MANIFEST = null; }
  await probeCustomVideo();
  // 策略股分析下方要畫 K 線與每月大戶持股表，先載入既有歷史資料
  try { await loadDetailData(); } catch (e) {}
  renderDigest();
  renderPreopen(); // 昨日籌碼/今日關注讀彙整，彙整到達後補上
}
/* 彙整盤後會多次重產（20:00 起至深夜補齊家數差/融資券）：
   頁面開著時每 5 分鐘自動重抓，有新版才重畫，不用手動重新整理。 */
/* 頁面開著跨日/跨改版（Chia 2026-12-22 06:50 仍看到 12/18 名單：
   線上已 dd、彙整已 12/21，是開著的舊頁面沒換新版）：每 5 分鐘與
   回到前景時重抓彙整、檢查新版並自動重載、跨日重畫開盤前重點。 */
const APP_VERSION = "20261231ic";
let lastTaipeiDate = taipeiDateStr();
async function checkAppVersion() {
  try {
    const r = await fetch("index.html?vc=" + Date.now(), {cache: "no-store"});
    const m = (await r.text()).match(/app\.js\?v=(\d{8}[a-z]+)/);
    if (m && m[1] > APP_VERSION) {
      const last = +(sessionStorage.getItem("vc-at-" + m[1]) || 0);
      if (Date.now() - last < 60000) return; // 防重載迴圈，但不永久擋換版
      sessionStorage.setItem("vc-at-" + m[1], String(Date.now()));
      location.replace(location.pathname + "?fresh=" + Date.now());
    }
  } catch (e) {}
}
/* 頁面開著時核心資料也要跟著進站：法人 15:xx、家數差/融資券晚間每 5 分鐘
   補齊，只重抓彙整會讓選股器/排行停在開頁當下、與彙整名單對不起來。
   有新版（updatedAt/dataDate/instDate 變）才重畫，保留勾選條件、排序、
   展開列；使用者正在輸入時延到下一輪，不洗掉輸入。 */
let coreRefreshing = false;
async function refreshCoreData(force) {
  if (coreRefreshing || !STOCKS.length) return false;
  const ae = document.activeElement;
  if (!force && ae && /INPUT|TEXTAREA|SELECT/.test(ae.tagName)) return false;
  coreRefreshing = true;
  try {
    const [mr, sr] = await Promise.all([
      fetch("data/market.json?t=" + Date.now(), {cache: "no-store"}),
      fetch("data/stocks.json?t=" + Date.now(), {cache: "no-store"})]);
    if (!mr.ok || !sr.ok) return false;
    const mj = await mr.json(), sj = await sr.json();
    const newMeta = sj.meta || mj.meta || {};
    if (META.dataDate && newMeta.dataDate && newMeta.dataDate < META.dataDate)
      return false; // 防回退：不接受較舊資料日
    const changed = newMeta.updatedAt !== META.updatedAt
      || newMeta.dataDate !== META.dataDate
      || newMeta.instDate !== META.instDate
      || newMeta.marginDate !== META.marginDate
      || newMeta.marginDateTwse !== META.marginDateTwse
      || newMeta.marginDateTpex !== META.marginDateTpex;
    if ((!changed && !force) || !(sj.stocks || []).length) return false;
    const checkedIds = [...$$("#condition-groups input[type=checkbox]:checked")
      .map(cb => cb.value), ...(typeof HIDDEN_ACTIVE_CONDS !== "undefined"
      ? HIDDEN_ACTIVE_CONDS : [])];
    const label = lastScreen && lastScreen.label;
    const sort = {...chipSort}, open = new Set(chipOpen);
    MARKET = mj; STOCKS = sj.stocks || []; META = newMeta;
    await loadSplits();
    splitAdjustStocks(STOCKS); splitPatchStockEps(); splitAdjustDivHist();
    if (typeof RSI5_CACHE !== "undefined") RSI5_CACHE.clear();
    $("#meta-line").textContent =
      (META.sample ? "目前為範例資料，執行 GitHub Actions 更新後會換成真實盤後資料。" : "")
      + (META.updatedAt ? " 最後更新：" + META.updatedAt : "");
    renderOverview(); renderAstroAll(); renderMainForce(); renderPresets();
    renderConditions(); setCheckedConds(checkedIds);
    renderRanking(); renderWatchlist();
    if (label && checkedIds.length) {
      runScreen(label); chipSort = sort; chipOpen = open; renderChipTable();
    }
    ACTIVE_ETF_HIST = null; loadActiveEtf(); // 主動ETF快照跟著重抓重算
    renderPreopen();
    return true;
  } catch (e) { return false; } finally { coreRefreshing = false; }
}
async function periodicRefresh() {
  const today = taipeiDateStr();
  const rolled = today !== lastTaipeiDate;
  lastTaipeiDate = today;
  await refreshCoreData();
  await refreshDigest(rolled);
  loadPreopen(); // 美股盤中/清晨每 15 分鐘更新，開著頁面也要跟上
  const {date, hour} = taipeiNowParts();
  if (rolled || (hour >= 22 && (!VIDEO_MANIFEST
      || VIDEO_MANIFEST.date !== date
      || !SELECTED_VIDEO || SELECTED_VIDEO.date !== date))) {
    try {
      const vr = await fetch("data/video.json?t=" + Date.now(), {cache: "no-store"});
      if (vr.ok) VIDEO_MANIFEST = await vr.json();
    } catch (e) {}
    await probeCustomVideo();
    renderDigest();
  }
  checkAppVersion();
}
setInterval(periodicRefresh, 5 * 60 * 1000);
checkAppVersion(); setInterval(checkAppVersion, 60 * 1000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) periodicRefresh();
});

/* ===== 每日開盤前重點（隔夜美股 data/preopen.json 平日清晨自動更新；
   台指期夜盤前端即時、昨日籌碼與今日關注讀 market/digest/calendar） ===== */
async function loadPreopen() {
  try {
    const r = await fetch("data/preopen.json?t=" + Date.now(), {cache: "no-store"});
    if (r.ok) PREOPEN = await r.json();
  } catch (e) { /* 保留舊值，缺檔時頁面誠實標示 */ }
  renderPreopen();
}
function preopenTxf() {
  const pts = (TXF && TXF.points || []).filter(p => isNum(p.close));
  if (!pts.length) return null;
  const last = pts.at(-1);
  const prev = isNum(TXF.prevClose) ? TXF.prevClose : pts[0].close;
  const hi = Math.max(...pts.map(p => isNum(p.high) ? p.high : p.close));
  const lo = Math.min(...pts.map(p => isNum(p.low) ? p.low : p.close));
  return {date: TXF.date, session: TXF.session || "", time: last.t, close: last.close,
    prev, change: last.close - prev, changePct: prev ? (last.close - prev) / prev * 100 : null,
    high: hi, low: lo, updatedAt: TXF.updatedAt || ""};
}
function renderPreopenTxf() {
  const el = $("#preopen-txf");
  if (!el) return;
  const t = preopenTxf();
  el.innerHTML = t
    ? `<div class="cards preopen-cards"><div class="card">
         <div class="label">台指期 ${esc(t.date)} ${esc(t.session)} ${esc(t.time)}</div>
         <div class="value ${cls(t.change)}">${fmt(t.close, 0)}</div>
         <div class="sub"><span class="${cls(t.change)}">${signed(t.change, 0)}（${signed(t.changePct)}%）</span>
         <span class="hint">參考 ${fmt(t.prev, 0)}・高 ${fmt(t.high, 0)}・低 ${fmt(t.low, 0)}・每 5 分鐘自動更新</span></div>
       </div></div>`
    : `<p class="hint">台指期夜盤資料累積中（夜盤 15:00–05:00，每 5 分鐘自動更新）。</p>`;
}
/* ia：下個交易日（Chia 2026-12-31 16:53「沒更新」）：封關後接元旦+週末，
   下個交易日 2027-01-04，頁面還寫「今日/明日」是錯的。休市表沿用
   PAPER_NO_SETTLE 再加僅辦交割的無交易日（2027-02-02/03）。 */
const MARKET_HOLIDAYS_EXTRA = new Set(["2027-02-02", "2027-02-03"]);
function nextTradingDay(fromStr) {
  const d = new Date(fromStr + "T12:00:00+08:00");
  for (let i = 0; i < 30; i++) {
    d.setDate(d.getDate() + 1);
    const ds = taipeiDateStr(d);
    if (d.getDay() !== 0 && d.getDay() !== 6 &&
        !PAPER_NO_SETTLE.has(ds) && !MARKET_HOLIDAYS_EXTRA.has(ds)) return ds;
  }
  return "";
}
function mdLabel(ds) { return ds ? (+ds.slice(5, 7)) + "/" + (+ds.slice(8, 10)) : ""; }
let PREOPEN_WATCH_CODES = [], preopenQuoteTryAt = 0;
function renderPreopen() {
  const box = $("#preopen-body");
  if (!box) return;
  const us = (PREOPEN && PREOPEN.us) || [];
  // gw：美股落後 >4 天（連假上限）＝尚未更新，不算氣氛、不稱隔夜
  // （Chia 12/29 截圖美股停 12/23，標題仍寫隔夜平均 +1.09%）。
  const usDate = us.map(x => String(x.date || "").slice(0, 10)).sort().pop() || "";
  const usAge = usDate ? Math.round((Date.parse(taipeiDateStr()) - Date.parse(usDate)) / 864e5) : 999;
  const usStale = usAge > 4;
  const usMainAll = us.filter(x => ["^DJI", "^GSPC", "^IXIC", "^SOX"].includes(x.symbol) && isNum(x.changePct));
  // hg：混合日期時平均只算最新日指數，落後者不混入隔夜氣氛、明講尚未更新
  const usMain = usMainAll.filter(x => String(x.date || "").slice(0, 10) === usDate);
  const usLag = usMainAll.filter(x => String(x.date || "").slice(0, 10) < usDate);
  const usAvg = !usStale && usMain.length ? usMain.reduce((a, x) => a + x.changePct, 0) / usMain.length : null;
  const txf = preopenTxf();
  const sum = (DIGEST && DIGEST.summary) || {};
  const dataDate = sum.dataDate || META.dataDate || (MARKET && MARKET.meta && MARKET.meta.dataDate) || "";
  const inst = sum.institutional || (MARKET && MARKET.institutional) || [];
  const instTotal = inst.find(x => x.name === "合計");
  const moodScore = (isNum(usAvg) ? usAvg : 0) + (txf && isNum(txf.changePct) ? txf.changePct : 0);
  const mood = !isNum(usAvg) && !txf ? "資料累積中"
    : moodScore > 0.3 ? "開盤氣氛偏多" : moodScore < -0.3 ? "開盤氣氛偏空" : "開盤氣氛中性震盪";
  const verdictParts = [];
  if (isNum(usAvg)) verdictParts.push(`隔夜美股${usLag.length ? usMain.length + "大" : "四大"}指數平均 ${signed(usAvg)}%（${usDate}）` +
    (usLag.length ? `，${usLag.map(x => x.name + " " + String(x.date || "").slice(0, 10)).join("、")} 尚未更新不計入` : ""));
  else if (usStale && usDate) verdictParts.push(`美股資料尚未更新（最新 ${usDate}）`);
  if (txf && isNum(txf.changePct)) verdictParts.push(`台指期${txf.session} ${signed(txf.changePct)}%`);
  if (instTotal && isNum(instTotal.amount))
    verdictParts.push(`${dataDate} 三大法人${instTotal.amount >= 0 ? "買超" : "賣超"} ${fmt(Math.abs(instTotal.amount), 1)} 億`);

  const usHtml = us.length
    ? `<div class="cards preopen-cards">` + us.map(x => `
        <div class="card"><div class="label">${esc(x.name)} <span class="hint">${esc(x.date || "")}</span></div>
        <div class="value ${cls(x.change)}">${fmt(x.close)}</div>
        <div class="sub"><span class="${cls(x.change)}">${signed(x.change)}（${signed(x.changePct)}%）</span></div></div>`).join("") + `</div>`
    : `<p class="hint">隔夜美股資料尚未產生（平日清晨 07:32 起自動更新）。</p>`;

  const idx = (sum.indices || (MARKET && MARKET.indices) || [])[0];
  const br = sum.breadth || (MARKET && MARKET.breadth) || {};
  const sectors = (list) => (list || []).slice(0, 3)
    .map(x => `${esc(x.name)} <span class="${cls(x.changePct)}">${signed(x.changePct)}%</span>`).join("、");
  const strong = sectors(sum.sectorStrong), weak = sectors(sum.sectorWeak);
  const margin = sum.margin || {};
  // 上市/上櫃融資公布時間不同（上市先到先進站）：日期不同分開標，不冒充同日
  const marginSplit = margin.byMarket && margin.byMarket["上市"] && margin.byMarket["上櫃"]
    && margin.byMarket["上市"].date && margin.byMarket["上櫃"].date
    && margin.byMarket["上市"].date !== margin.byMarket["上櫃"].date
    ? `上市${margin.byMarket["上市"].date.slice(5).replace("-", "/")}・上櫃${margin.byMarket["上櫃"].date.slice(5).replace("-", "/")}` : "";
  const chipRows = [
    idx ? `加權指數 <b>${fmt(idx.value)}</b> <span class="${cls(idx.change)}">${signed(idx.change)}（${signed(idx.changePct)}%）</span>` : "",
    isNum(sum.turnover) ? `成交金額 <b>${fmtInt(sum.turnover)} 億</b>` : "",
    isNum(br.up) ? `上漲 ${fmtInt(br.up)} 檔／下跌 ${fmtInt(br.down)} 檔・漲停 ${fmtInt(br.limitUp)} 檔／跌停 ${fmtInt(br.limitDown)} 檔` : "",
    inst.length ? `三大法人：` + inst.map(x =>
      `${esc(x.name)} <span class="${cls(x.amount)}">${signed(x.amount, 1)} 億</span>`).join("、") : "",
    isNum(margin.marginChange) ? `融資${marginSplit ? `（${marginSplit}）` : margin.date && dataDate && margin.date < dataDate ? `（${margin.date.slice(5).replace("-", "/")}，${dataDate.slice(5).replace("-", "/")} 尚未公布）` : ""}${margin.marginChange >= 0 ? "增加" : "減少"} ${fmtInt(Math.abs(margin.marginChange))} 張` +
      (isNum(margin.shortChange) ? `・融券${margin.shortChange >= 0 ? "增加" : "減少"} ${fmtInt(Math.abs(margin.shortChange))} 張` : "") : "",
    strong ? `強勢產業：${strong}` : "",
    weak ? `弱勢產業：${weak}` : "",
  ].filter(Boolean);

  // ia：下個交易日與假日落差（封關/連假時「明日」不存在，改實際日期）
  const digestDate = (DIGEST && DIGEST.date) || dataDate || "";
  const nextDay = digestDate ? nextTradingDay(digestDate) : "";
  const tomorrowStr = (() => { const d = new Date(taipeiDateStr() + "T12:00:00+08:00");
    d.setDate(d.getDate() + 1); return taipeiDateStr(d); })();
  const holidayGap = !!(nextDay && nextDay > tomorrowStr);
  const nextDayWord = holidayGap ? `下個交易日（${mdLabel(nextDay)}）` : "明日";
  const watch = ((DIGEST && DIGEST.article && DIGEST.article.watchPoints) || []).slice(0, 4)
    .map(w => {
      let body = String(w.body || "");
      if (w.title === "融資動向" && margin.date && DIGEST.date && margin.date < DIGEST.date
          && !body.includes("尚未公布"))
        body = `${DIGEST.date.slice(5).replace("-", "/")} 融資融券官方尚未公布（最新 ${margin.date.slice(5).replace("-", "/")} 個股融資${margin.marginChange >= 0 ? "增加" : "減少"} ${fmtInt(Math.abs(margin.marginChange))} 張、涵蓋 ${fmtInt(margin.covered)} 檔）；公布後自動更新，${nextDayWord}再看散戶動向。`;
      // ia：夜盤值是彙整產生時快照（12/31 15:27 凍結 38,707），前端以
      // 即時夜盤覆寫並標時間，不讓舊值冒充最新
      if (txf && txf.session === "夜盤" && /台指期夜盤最新/.test(body))
        body = body.replace(/台指期夜盤最新 [\d,]+ 點（[+-][\d,]+ 點）/,
          `台指期夜盤最新 ${fmtInt(txf.close)} 點（${signed(txf.change, 0)} 點，${esc(txf.date)} ${esc(txf.time)}）`);
      if (holidayGap) body = body.replaceAll("明日", nextDayWord);
      return {...w, body};
    });
  // 策略關注股（Chia 2026-12-21 澄清＋12-22 沒更新修正）：名單自動滾動到
  // 最新一期彙整（前一交易日盤後選出）；表現日是下一個交易日。
  // 資料日已進到表現日（盤中/盤後）就顯示該日漲幅；還沒開盤（例：12/22
  // 凌晨，最新彙整 12/21、資料日 12/21）顯示 12/21 名單、漲幅待開盤。
  // 當天盤後彙整已產生（例：12/24 晚間，彙整日=今天）就滾到今天選出、
  // 表現待下一個交易日，不再因「選出日 < 今天」停在前一日名單（Chia 12/24 21:54）。
  const todayStr = taipeiDateStr();
  const candidates = [
    ...((DIGEST && DIGEST.archive) || []).filter(a => a.strategyGroups && a.strategyGroups.length),
    ...(DIGEST && DIGEST.date ? [{date: DIGEST.date,
      strategyGroups: ((DIGEST.article && DIGEST.article.strategyGroups) || []).slice(0, 3)}] : []),
  ].filter(c => c.date && c.strategyGroups && c.strategyGroups.length && c.date <= todayStr)
   .sort((a, b) => a.date < b.date ? 1 : -1);
  const picked = candidates[0] || null;
  const groups = picked ? picked.strategyGroups.slice(0, 3).map(g => {
    const stocks = (g.stocks || []).filter(x => !String(x.code).startsWith("00")); // 策略關注股不含ETF
    const removed = (g.stocks || []).length - stocks.length;
    return {...g, stocks, total: Math.max(stocks.length, (g.total ?? stocks.length) - removed)};
  }) : [];
  const pickedDate = picked ? picked.date : "";
  const latestDataDate = META.dataDate || dataDate || "";
  const stockMap = new Map(STOCKS.map(s => [s.code, s]));
  // 盤中即時表現（Chia 2026-12-23 13:36 截圖仍顯示「今日表現待開盤」）：
  // 原本只認盤後資料日（dataDate 盤中停在前一交易日），開盤後整天不更新。
  // 改為即時報價日期已跨到表現日就用即時漲幅（每 5 分鐘更新、標示即時），
  // 盤後資料日進到表現日後改用收盤漲幅；兩者都沒有才顯示待開盤。
  PREOPEN_WATCH_CODES = groups.flatMap(g => (g.stocks || []).slice(0, 5).map(x => x.code));
  const livePerfDate = PREOPEN_WATCH_CODES
    .map(c => { const q = liveQuoteOf(stockMap.get(c)); return q ? q.date : ""; })
    .filter(d => d && pickedDate && d > pickedDate).sort().pop() || "";
  const closePerfReady = !!(pickedDate && latestDataDate && latestDataDate > pickedDate);
  const perfReady = closePerfReady || !!livePerfDate;
  const perfDate = closePerfReady ? latestDataDate : livePerfDate;
  const perfLive = !closePerfReady && !!livePerfDate;
  const perfPct = (s) => { if (!perfReady) return null;
    const cur = stockMap.get(s.code);
    if (!cur) return null;
    if (closePerfReady && isNum(cur.changePct)) return cur.changePct; // 收盤定版用收盤漲幅
    const q = liveQuoteOf(cur);
    if (q && q.date > pickedDate) return liveChangePctOf(cur);
    return null; };
  const today = taipeiDateStr();
  // hx：開盤後漲幅換今日即時（Chia 2026-12-31 09:10「已經開盤了，
  // 沒有更新漲幅」）：策略關注股/低調買超原顯示選出日（12/30）漲幅，
  // 開盤後看起來像今天的。盤中以 live_quotes 現價 vs 昨收顯示今日
  // 即時漲幅（標即時時間），選出日漲幅退為次要標示；即時價未進站
  // 誠實標「即時價尚未更新」，不把昨日漲幅冒充今日。隨 30 秒即時
  // 輪詢 renderPreopen 自動更新；收盤後標今日收盤與日期。
  const inSession = liveSessionNow();
  const livePctOf = (code, baseDate) => {
    const cur = stockMap.get(code); if (!cur) return null;
    const q = liveQuoteOf(cur);
    if (!q || !baseDate || q.date <= baseDate) return null;
    const pct = liveChangePctOf(cur);
    return isNum(pct) ? {pct, date: q.date, time: q.time || ""} : null;
  };
  const livePerfTime = PREOPEN_WATCH_CODES
    .map(c => { const q = liveQuoteOf(stockMap.get(c));
      return q && q.date === perfDate ? (q.time || "") : ""; })
    .filter(Boolean).sort().pop() || "";
  const perfDay = pickedDate ? nextTradingDay(pickedDate) : "";
  const perfLabel = perfReady
    ? (perfLive ? `漲幅為今日即時（${esc(perfDate)}${livePerfTime ? " " + esc(livePerfTime) : ""}，盤中每 30 秒更新）`
                : `漲幅為 ${esc(perfDate)} 收盤`)
    : (inSession && pickedDate && pickedDate < today
        ? "已開盤・即時價尚未更新，顯示選出日漲幅"
        : perfDay === today ? "今日表現待開盤"
        : perfDay === tomorrowStr ? "明日表現待開盤"
        : perfDay ? `下個交易日（${esc(perfDay)}）表現待開盤` : "表現待開盤");
  const pickedPctHtml = v => isNum(v)
    ? ` <span class="hint">選出日 ${pctHtml(v)}</span>` : "";
  // 主力+外資低調買超（Chia 2026-12-29 22:28 新規則、22:31 漲幅<=3%、
  // 22:32 修正範圍）：只在熱門籌碼／轉折策略／營收成長+法人佈局三策略
  // 抓出來的股票裡篩（同選股頁預設策略原始門檻重算全名單），不是全市場。
  // 條件＝(主力買超+外資買超) > 成交量一半、買賣家數差<0、漲幅<=3%；
  // 融資減少者另外特別說明。各欄位須同為資料日，排除ETF，依買超占量比排序。
  const quietStrategyOf = new Map();
  for (const preset of PRESETS.slice(0, 3)) {
    const conds = preset.conds.map(id => COND_BY_ID[id]).filter(Boolean);
    for (const st of STOCKS) {
      if (isEtfStock(st)) continue;
      if (conds.every(c => c.test(st, c.param ? c.param.def : undefined))) {
        if (!quietStrategyOf.has(st.code)) quietStrategyOf.set(st.code, []);
        quietStrategyOf.get(st.code).push(preset.name);
      }
    }
  }
  const quietBuy = STOCKS.filter(s =>
    quietStrategyOf.has(s.code) &&
    !String(s.code).startsWith("00") && latestDataDate &&
    s.brokerDate === latestDataDate && s.brokerDiffDate === latestDataDate &&
    s.instDate === latestDataDate &&
    isNum(s.brokerMainNet) && isNum(s.foreignNet) && isNum(s.volume) && s.volume > 0 &&
    isNum(s.brokerBuySellDiff) && s.brokerBuySellDiff < 0 &&
    isNum(s.changePct) && s.changePct <= 3 &&
    (s.brokerMainNet + s.foreignNet) > s.volume / 2)
    .map(s => ({...s, strategies: quietStrategyOf.get(s.code),
      buySum: s.brokerMainNet + s.foreignNet,
      buyRatio: (s.brokerMainNet + s.foreignNet) / s.volume * 100}))
    .sort((a, b) => b.buyRatio - a.buyRatio);
  const quietMarginDown = quietBuy.filter(s => isNum(s.marginChange) && s.marginChange < 0);
  PREOPEN_WATCH_CODES = [...new Set([...PREOPEN_WATCH_CODES,
    ...quietBuy.map(s => s.code)])]; // 低調買超即時漲幅跟著 30 秒輪詢更新
  const quietPctHtml = s => {
    const lp = livePctOf(s.code, latestDataDate);
    if (lp) return `今日 ${pctHtml(lp.pct)} <span class="hint">（${lp.date === today
      ? (inSession ? "即時 " + esc(lp.time) : esc(lp.date) + " 收盤")
      : esc(lp.date) + " 即時"}）</span>・選出日 ${pctHtml(s.changePct)}`;
    if (inSession && latestDataDate && latestDataDate < today)
      return `<span class="hint">今日即時價尚未更新</span>・選出日 ${pctHtml(s.changePct)}`;
    if (latestDataDate === today) return `今日 ${pctHtml(s.changePct)}`;
    return `選出日 ${pctHtml(s.changePct)}`;
  };
  const quietBuyHtml = `<h4 class="preopen-sub">主力＋外資低調買超（${esc(latestDataDate)} 盤後選出 ${fmtInt(quietBuy.length)} 檔）</h4>
      <p class="hint">範圍：熱門籌碼、轉折策略、營收成長+法人佈局三策略抓出來的股票。入選條件：主力買超＋外資買超 &gt; 成交量一半、買賣家數差為負、股價還沒漲（當日漲幅 ≤ 3%）。</p>` +
    (quietBuy.length
      ? `<ul class="watch-list">` + quietBuy.map(s =>
          `<li><span><button class="stock-link" data-stock="${esc(s.code)}">${esc(s.name)}（${esc(s.code)}）</button> ` +
          `<span class="hint">${esc(s.strategies.join("、"))}</span> ` +
          `${quietPctHtml(s)}・量 ${fmtInt(s.volume)} 張・主力 ${signed(s.brokerMainNet, 0)} 張＋外資 ${signed(s.foreignNet, 0)} 張` +
          `＝<b>${fmtInt(s.buySum)} 張（占量 ${fmt(s.buyRatio, 1)}%）</b>・家數差 ${fmtInt(s.brokerBuySellDiff)} 間` +
          (isNum(s.marginChange) && s.marginChange < 0
            ? `・<b>⭐ 融資減少 ${fmtInt(Math.abs(s.marginChange))} 張${s.marginDate && s.marginDate !== latestDataDate ? "（" + esc(s.marginDate) + "）" : ""}，散戶退場、籌碼更乾淨</b>`
            : isNum(s.marginChange)
              ? `・融資${s.marginChange > 0 ? "增加 " + fmtInt(s.marginChange) : "持平"} 張${s.marginDate && s.marginDate !== latestDataDate ? "（" + esc(s.marginDate) + "）" : ""}`
              : "") +
          `</span></li>`).join("") + `</ul>` +
        (quietMarginDown.length
          ? `<p class="preopen-group"><b>特別說明：</b>${quietMarginDown.map(s =>
              `${esc(s.name)}融資減少 ${fmtInt(Math.abs(s.marginChange))} 張`).join("、")}，主力與外資買超同時融資退場，籌碼相對乾淨。</p>`
          : `<p class="preopen-group"><b>特別說明：</b>本日入選股無融資減少者。</p>`)
      : (META.branchCoverage && META.branchCoverage.diffDate &&
          latestDataDate && META.branchCoverage.diffDate < latestDataDate)
        ? `<p class="hint">主力／家數差資料尚在 ${esc(META.branchCoverage.diffDate)}，${esc(latestDataDate)} 資料更新後自動重算，暫無法判定。</p>`
        : `<p class="hint">本日三策略名單中無符合條件的股票。</p>`);
  const exdivDay = holidayGap && nextDay ? nextDay : today;
  const exdiv = ((typeof CALENDAR !== "undefined" && CALENDAR && CALENDAR.exdiv) || [])
    .filter(x => x.date === exdivDay);

  box.innerHTML = `
    <div class="panel">
      <h3>🌅 開盤前重點 <span class="hint">${esc(today)}${holidayGap ? `・下個交易日 ${esc(nextDay)}` : ""}・隔夜美股平日清晨自動更新${PREOPEN && PREOPEN.generatedAt ? "（" + esc(PREOPEN.generatedAt) + "）" : ""}</span></h3>
      <p class="digest-headline">${esc(mood)}${verdictParts.length ? "：" + esc(verdictParts.join("、")) : ""}。</p>
      <p class="hint">氣氛判讀依隔夜美股與台指期夜盤方向自動產生，僅供研究參考，非投資買賣建議。</p>
    </div>
    <div class="panel"><h3>${usStale ? `美股（尚未更新，最新 ${esc(usDate)}）` : usLag.length ? `隔夜美股（${esc(usDate)}，部分尚未更新）` : "隔夜美股"}</h3>${usHtml}</div>
    <div class="panel"><h3>台指期夜盤</h3><div id="preopen-txf"></div></div>
    <div class="panel">
      <h3>${dataDate === today ? "今日" : "昨日"}籌碼重點 <span class="hint">${esc(dataDate)} 最近交易日</span></h3>
      ${chipRows.length ? `<ul class="watch-list">${chipRows.map((r, i) =>
        `<li><span class="watch-num">${i + 1}</span><span>${r}</span></li>`).join("")}</ul>`
        : `<p class="hint">盤後資料累積中。</p>`}
    </div>
    <div class="panel">
      <h3>${holidayGap ? `下個交易日（${esc(nextDay)}）關注` : "今日關注"}</h3>
      ${watch.length ? `<ul class="watch-list">${watch.map((w, i) =>
        `<li><span class="watch-num">${i + 1}</span><span><b>${esc(w.title)}</b>：${esc(w.body)}</span></li>`).join("")}</ul>`
        : `<p class="hint">每日彙整產生後自動帶入觀察重點。</p>`}
      ${groups.length ? `<h4 class="preopen-sub">策略關注股（${esc(pickedDate)} 盤後選出・${perfLabel}，點名稱看個股）</h4>` +
        groups.map(g => `<p class="preopen-group"><b>${esc(g.name)}</b>（${fmtInt(g.total ?? (g.stocks || []).length)} 檔）：` +
          (g.stocks || []).slice(0, 5).map(s =>
            `<button class="stock-link" data-stock="${esc(s.code)}">${esc(s.name)}</button>` +
            (perfReady ? ` 今日 ${pctHtml(perfPct(s))}${pickedPctHtml(s.changePct)}`
              : inSession && pickedDate && pickedDate < today
                ? ` <span class="hint">即時價尚未更新</span>${pickedPctHtml(s.changePct)}`
                : pickedPctHtml(s.changePct))).join("、") +
          `</p>`).join("")
        : `<h4 class="preopen-sub">策略關注股</h4><p class="hint">前一交易日選股名單累積中（每日盤後自動保存，下一交易日顯示表現）。</p>`}
      ${quietBuyHtml}
      ${exdiv.length ? `<h4 class="preopen-sub">${exdivDay === today ? "今日" : mdLabel(exdivDay)}除權息</h4><p class="preopen-group">` +
        exdiv.map(x => `<button class="stock-link" data-stock="${esc(x.code)}">${esc(x.name)}</button> <span class="hint">${esc(x.desc || "")}</span>`).join("、") + `</p>` : ""}
    </div>`;
  renderPreopenTxf();
  // 進頁面時即時報價還沒抓到關注股：主動抓一次（25 秒節流防迴圈），
  // 之後每 30 秒定時器續抓，不用等下一輪才顯示今日表現。
  if (currentView === "preopen" && PREOPEN_WATCH_CODES.length &&
      (!livePerfDate || (inSession && perfDate !== today))
      && Date.now() - preopenQuoteTryAt > 25000) {
    preopenQuoteTryAt = Date.now(); refreshLiveQuotes();
  }
}


/* ===== 主動ETF今日加碼排行＋個股持有明細（Chia 2026-12-21 截圖） =====
   資料：data/active_etf_history.json（各投信官網每日持股快照，盤後管線自動更新）。
   加碼金額＝可比對 ETF（有最新＋前一揭露日）持股股數增減 × 最新收盤價加總；
   持有明細含只有最新快照的 ETF。覆蓋不全誠實標示，金額為已取得檔數的低估值。 */
const ACTIVE_ETF_NAMES = {"00400A": "主動國泰動能高息", "00401A": "主動摩根台灣鑫收", "00402A": "主動安聯美國科技", "00403A": "主動統一升級50", "00404A": "主動聯博動能50", "00405A": "主動富邦台灣龍耀", "00406A": "主動中信台灣收益", "00407A": "主動凱基台灣", "00408A": "主動第一金優股息", "00409A": "主動復華全球50", "00410A": "主動永豐科技趨勢", "00411A": "主動統一前沿科技", "00412A": "主動安聯亞半導體", "00413A": "主動玉山關鍵科技", "00415A": "主動群益核心50", "00416A": "主動台新臺灣中小", "00418A": "主動復華台灣新星", "00419A": "主動施羅德AI台股", "00420A": "主動野村亞洲科技", "00421A": "主動摩根日本鑫收", "00422A": "主動摩根歐洲鑫收", "00980A": "主動野村臺灣優選", "00981A": "主動統一台股增長", "00982A": "主動群益台灣強棒", "00983A": "主動中信ARK創新", "00984A": "主動安聯台灣高息", "00985A": "主動野村台灣50", "00986A": "主動台新龍頭成長", "00987A": "主動台新優勢成長", "00988A": "主動統一全球創新", "00989A": "主動摩根美國科技", "00990A": "主動元大AI新經濟", "00991A": "主動復華未來50", "00992A": "主動群益科技創新", "00993A": "主動安聯台灣", "00994A": "主動第一金台股優", "00995A": "主動中信台灣卓越", "00996A": "主動兆豐台灣豐收", "00997A": "主動群益美國增長", "00998A": "主動復華金融股息", "00999A": "主動野村臺灣高息"};
let ACTIVE_ETF_HIST = null, ACTIVE_ETF_MODE = "add", ACTIVE_ETF_OPEN = "";
async function loadActiveEtf() {
  if (!ACTIVE_ETF_HIST) {
    try {
      const r = await fetch("data/active_etf_history.json", {cache: "no-cache"});
      if (r.ok) ACTIVE_ETF_HIST = await r.json();
    } catch (e) { /* 缺檔時頁面誠實標示 */ }
  }
  if (ACTIVE_ETF_HIST && STOCKS.length) {
    // 策略與持股頁同口徑：以 41 檔快照重算買超，不等下一輪管線
    const d = computeActiveEtf();
    const byCode = new Map(d.rows.map(r => [r.code, r]));
    for (const st of STOCKS) {
      const r = byCode.get(st.code);
      st.activeEtfBuyLots = r && r.todayComparable ? Math.round(r.netDiffLots * 10) / 10 : null;
      st.activeEtfAdjLots = null; // 前端重算無單位數調整，避免舊值誤標
      st.activeEtfDate = d.compDates.at(-1) || null;
      st.activeEtfDetail = r ? r.holders.filter(h => h.date === d.compDates.at(-1) && isNum(h.diffLots) && h.diffLots)
        .map(h => ({etf: h.etf, lots: Math.round(h.diffLots * 10) / 10}))
        .sort((a, b) => Math.abs(b.lots) - Math.abs(a.lots)).slice(0, 6) : null;
    }
    META.activeEtfCoverage = {...(META.activeEtfCoverage || {}),
      covered: d.comparable.length, total: 41, names: ACTIVE_ETF_NAMES,
      missingEtfs: d.missing, noPrevEtfs: d.noPrev};
    renderPresets();
  }
  renderActiveEtf();
  const cur = STOCKS.find(x => x.code === detailCode);
  if (cur && currentView === "detail") renderDetailActiveEtf(cur);
}
function computeActiveEtf() {
  const hist = ACTIVE_ETF_HIST || {};
  const cov = META.activeEtfCoverage || {};
  const names = {...ACTIVE_ETF_NAMES, ...(cov.names || {})};
  const stockMap = new Map(STOCKS.map(s => [s.code, s]));
  const per = new Map(), etfRows = [];
  // 最新交易日以 stocks 資料日為準；快照非當日（stale）只顯示持股與其日期，
  // 不計入當日增減總額、加減碼檔數與 covered 當日數，避免混日加總冒充今日。
  const latestDay = META.dataDate || [...Object.values(hist)]
    .flatMap(snaps => Object.keys(snaps || {})).sort().at(-1) || "";
  for (const [etf, snaps] of Object.entries(hist)) {
    const dates = Object.keys(snaps || {}).sort();
    if (!dates.length) continue;
    const cur = snaps[dates.at(-1)], prev = dates.length > 1 ? snaps[dates.at(-2)] : null;
    const curDate = cur.date || dates.at(-1);
    const isToday = !!prev && curDate === latestDay;
    etfRows.push({etf, name: names[etf] || etf, date: curDate,
      prevDate: prev ? (prev.date || dates.at(-2)) : null, comparable: isToday});
    const codes = new Set([...Object.keys(cur.holdings || {}),
      ...Object.keys((prev && prev.holdings) || {})]);
    for (const code of codes) {
      const s = stockMap.get(code);
      if (!s || isEtfStock(s)) continue; // 排行只留個股，不含ETF
      const shares = (cur.holdings || {})[code] || 0;
      const prevShares = prev ? ((prev.holdings || {})[code] || 0) : null;
      const diff = prev ? shares - prevShares : null;
      if (!shares && !diff) continue;
      const price = isNum(s.close) ? s.close : null;
      const outShares = isNum(s.sharesOutstanding) && s.sharesOutstanding > 0
        ? s.sharesOutstanding * 1000 : null; // sharesOutstanding 單位：千股
      let row = per.get(code);
      if (!row) { row = {code, name: s.name, close: price, changePct: s.changePct,
        holders: [], totalShares: 0, totalValue: 0, addCount: 0, cutCount: 0,
        netDiffShares: 0, addDiffShares: 0, cutDiffShares: 0,
        netAddValue: 0, grossAddValue: 0, comparableHolders: 0, todayComparable: false,
        outShares}; per.set(code, row); }
      // 明細列出仍持有者＋今日全數賣出者（shares=0 但 diff<0），賣光的也要看得到賣出張數
      if (shares > 0 || (diff !== null && diff < 0)) {
        const value = shares > 0 && price ? shares * price : (shares > 0 ? null : 0);
        row.holders.push({etf, name: names[etf] || etf, date: cur.date || dates.at(-1),
          prevDate: prev ? (prev.date || dates.at(-2)) : null, shares,
          lots: shares / 1000, value, exited: shares === 0,
          pctShares: shares > 0 && outShares ? shares / outShares * 100 : null,
          diffShares: diff, diffLots: diff === null ? null : diff / 1000,
          diffValue: diff === null || !price ? null : diff * price});
        row.totalShares += shares;
        if (value) row.totalValue += value;
      }
      if (isToday) row.todayComparable = true;
      if (isToday && diff !== null && diff !== 0) {
        row.comparableHolders++;
        row.netDiffShares += diff;
        if (price) {
          row.netAddValue += diff * price;
          if (diff > 0) row.grossAddValue += diff * price;
        }
        if (diff > 0) { row.addCount++; row.addDiffShares += diff; }
        else { row.cutCount++; row.cutDiffShares += -diff; }
      }
    }
  }
  const rows = [...per.values()].map(r => ({...r,
    // 持有檔數只算仍持有者，全數賣出者只進明細、不算持有
    holderCount: r.holders.filter(h => !h.exited).length,
    exitedCount: r.holders.filter(h => h.exited).length,
    totalLots: r.totalShares / 1000,
    netDiffLots: r.netDiffShares / 1000,
    addLots: r.addDiffShares / 1000, cutLots: r.cutDiffShares / 1000,
    pctShares: r.outShares ? r.totalShares / r.outShares * 100 : null,
    holders: r.holders.sort((a, b) => (b.value || 0) - (a.value || 0)
      || (a.diffLots || 0) - (b.diffLots || 0))}));
  const comparable = etfRows.filter(x => x.comparable);
  return {rows, etfRows, comparable,
    total: 41,
    // 以快照實際覆蓋為準（meta 可能是上一輪管線的舊計數）
    missing: Object.keys(ACTIVE_ETF_NAMES)
      .filter(e => !etfRows.some(x => x.etf === e)),
    missingNames: Object.keys(ACTIVE_ETF_NAMES)
      .filter(e => !etfRows.some(x => x.etf === e))
      .map(e => (names[e] || e) + " " + e),
    noPrev: etfRows.filter(x => !x.comparable).map(x => x.etf),
    dates: [...new Set(etfRows.map(x => x.date))].sort(),
    compDates: [...new Set(comparable.map(x => x.date))].sort()};
}
const aeYi = v => isNum(v) ? signed(v / 1e8) + " 億" : "—";
const aeLots = (v, sign) => isNum(v)
  ? (sign ? signed(v, Math.abs(v % 1) > 0.05 ? 1 : 0) : fmt(v, Math.abs(v % 1) > 0.05 ? 1 : 0)) + " 張"
  : "—";
function activeEtfDetailHtml(r) {
  if (!r || !r.holders.length)
    return `<p class="hint">主動ETF目前沒有持有這檔。</p>`;
  // 今日買賣＝最新揭露持股與前一揭露日的增減；揭露日不是最新交易日的檔，標該揭露日不冒充今日
  const tradeHtml = h => {
    const day = h.date && META.dataDate && h.date !== META.dataDate
      ? h.date.slice(5) : "今日";
    if (!isNum(h.diffLots))
      return `<span class="hint">${day}買賣：無前一揭露日可比</span>`;
    if (h.diffLots > 0)
      return `<span class="ae-trade up">${day}買進 ${aeLots(h.diffLots, true)}（${aeYi(h.diffValue)}）</span>`;
    if (h.diffLots < 0)
      return `<span class="ae-trade down">${day}賣出 ${aeLots(h.diffLots, true)}（${aeYi(h.diffValue)}）${h.exited ? "・已全數賣出" : ""}</span>`;
    return `<span class="hint">${day}未買賣</span>`;
  };
  const hasComparable = r.holders.some(h => isNum(h.diffLots));
  return `<div class="cards preopen-cards ae-summary">
      <div class="card"><div class="label">持有 ETF</div>
        <div class="value">${fmtInt(r.holderCount)} 檔</div></div>
      <div class="card"><div class="label">建倉數</div>
        <div class="value">${fmtInt(r.totalLots)} 張</div></div>
      <div class="card"><div class="label">持有市值</div>
        <div class="value ae-gold">${fmt(r.totalValue / 1e8)} 億</div>
        <div class="sub hint">${isNum(r.pctShares) ? "（佔股本 " + fmt(r.pctShares, 1) + "%）" : ""}</div></div>
      <div class="card"><div class="label">今日買進</div>
        <div class="value ${hasComparable && r.addLots > 0 ? "up" : ""}">${hasComparable ? aeLots(r.addLots, true) : "—"}</div>
        <div class="sub hint">${hasComparable ? fmtInt(r.addCount) + " 檔 ETF 買進" : "無前一揭露日可比"}</div></div>
      <div class="card"><div class="label">今日賣出</div>
        <div class="value ${hasComparable && r.cutLots > 0 ? "down" : ""}">${hasComparable ? (r.cutLots > 0 ? aeLots(-r.cutLots, true) : aeLots(0)) : "—"}</div>
        <div class="sub hint">${hasComparable ? fmtInt(r.cutCount) + " 檔 ETF 賣出" : "無前一揭露日可比"}</div></div>
    </div>
    <p class="hint">持有此股的 ETF・依市值排序（市值以 ${esc(META.dataDate || "")} 收盤價計算；買賣張數為與前一揭露日持股增減）</p>
    <div class="ae-holders">` + r.holders.map((h, i) => `
      <div class="ae-holder">
        <span class="ae-rank">${i + 1}</span>
        <span class="ae-holder-main"><b>${esc(h.name)}</b> <span class="hint">${esc(h.etf)}・${esc(h.date)}</span><br>
          <span class="hint">持有 ${fmt(h.lots, 3)} 張${isNum(h.pctShares) ? "・占股份 " + fmt(h.pctShares) + "%" : ""}</span><br>
          ${tradeHtml(h)}</span>
        <span class="ae-holder-value"><b class="ae-gold">${isNum(h.value) ? fmt(h.value / 1e8) + " 億" : "—"}</b><br>
          <span class="hint">持倉市值</span></span>
      </div>`).join("") + `</div>`;
}
function renderActiveEtf() {
  const box = $("#activeetf-body");
  if (!box) return;
  if (!ACTIVE_ETF_HIST) {
    box.innerHTML = `<div class="panel"><h3>主動ETF今日加碼排行</h3>
      <p class="hint">持股快照載入中或尚未產生（盤後自動更新，抓不到不編造）。</p></div>`;
    return;
  }
  const d = computeActiveEtf();
  const modes = [["add", "今日加碼"], ["cut", "今日減碼"], ["hold", "持有市值"]];
  let list = d.rows.filter(r => ACTIVE_ETF_MODE === "add" ? r.netAddValue > 0
    : ACTIVE_ETF_MODE === "cut" ? r.netAddValue < 0 : r.totalValue > 0);
  list.sort((a, b) => ACTIVE_ETF_MODE === "cut"
    ? a.netAddValue - b.netAddValue
    : ACTIVE_ETF_MODE === "hold" ? b.totalValue - a.totalValue
    : b.netAddValue - a.netAddValue);
  const shown = list.slice(0, 50);
  const dateTxt = d.compDates.length
    ? (d.compDates.length === 1 ? d.compDates[0]
      : d.compDates[0] + "～" + d.compDates.at(-1))
    : (d.dates.at(-1) || "—");
  box.innerHTML = `<div class="panel">
    <h3>主動ETF今日加碼排行 <span class="hint">最新揭露日 ${esc(dateTxt)}・主要主動式基金最新揭露</span></h3>
    <p class="hint">點個股名稱進個股分析，點卡片其他地方看持有它的 ETF 明細。</p>
    <div class="detail-periods">` + modes.map(([v, label]) =>
      `<button type="button" data-ae-mode="${v}" class="${ACTIVE_ETF_MODE === v ? "active" : ""}">${label}</button>`).join("") + `</div>
    <div class="ae-list">` + (shown.length ? shown.map((r, i) => `
      <div class="ae-row ${ACTIVE_ETF_OPEN === r.code ? "open" : ""}">
        <div class="ae-row-head" data-ae-open="${esc(r.code)}" title="點卡片看持有明細">
          <span class="ae-rank">${i + 1}</span>
          <span class="ae-row-main"><button type="button" class="stock-link ae-name" data-stock="${esc(r.code)}" title="進個股分析">${esc(r.name)}</button> <span class="hint">${esc(r.code)}</span> ${pctHtml(r.changePct)}<br>
            <span class="hint">${fmtInt(r.holderCount)} 檔持有・今日 ${fmtInt(r.addCount)} 加碼` +
            (r.cutCount ? `・${fmtInt(r.cutCount)} 減碼` : "") + `</span></span>
          <span class="ae-row-value ${cls(ACTIVE_ETF_MODE === "hold" ? 0 : r.netAddValue)}">` +
            (ACTIVE_ETF_MODE === "hold" ? fmt(r.totalValue / 1e8) + " 億" : aeYi(r.netAddValue)) +
            `<br><span class="ae-row-lots">` +
            (ACTIVE_ETF_MODE === "hold" ? "持有 " + aeLots(r.totalLots)
              : ACTIVE_ETF_MODE === "cut" ? "淨減碼 " + aeLots(r.netDiffLots, true)
              : "淨加碼 " + aeLots(r.netDiffLots, true)) + `</span></span>
        </div>` +
        (ACTIVE_ETF_OPEN === r.code
          ? `<div class="ae-detail">${activeEtfDetailHtml(r)}
               <button type="button" class="btn-primary ae-go" data-stock="${esc(r.code)}">前往個股 →</button></div>`
          : "") + `
      </div>`).join("")
      : `<p class="hint">目前沒有符合的加減碼資料（揭露日更新後自動顯示）。</p>`) + `</div>
    ${list.length > shown.length ? `<p class="hint">共 ${fmtInt(list.length)} 檔，顯示前 ${fmtInt(shown.length)} 檔。</p>` : ""}
  </div>`;
}
function renderDetailActiveEtf(s) {
  const box = $("#detail-activeetf");
  if (!box || !s) return;
  if (isEtfStock(s)) {
    box.innerHTML = `<p class="hint">這檔本身是 ETF；主動ETF加碼排行在 A+「主動ETF」頁，成分股見上方 ETF 完整分析。</p>`;
    return;
  }
  if (!ACTIVE_ETF_HIST) {
    box.innerHTML = `<p class="hint">主動ETF持有明細載入中…</p>`;
    loadActiveEtf();
    return;
  }
  const d = computeActiveEtf();
  const r = d.rows.find(x => x.code === s.code);
  box.innerHTML = activeEtfDetailHtml(r);
}
document.addEventListener("click", e => {
  const mode = e.target.closest && e.target.closest("[data-ae-mode]");
  if (mode) { ACTIVE_ETF_MODE = mode.dataset.aeMode; renderActiveEtf(); return; }
  if (e.target.closest && e.target.closest("[data-stock]")) return; // 點名稱跳個股分析，不展開明細
  const open = e.target.closest && e.target.closest("[data-ae-open]");
  if (open) {
    ACTIVE_ETF_OPEN = ACTIVE_ETF_OPEN === open.dataset.aeOpen ? "" : open.dataset.aeOpen;
    renderActiveEtf();
  }
});

/* ================= 市場總覽 ================= */

/* 圖表 hover：十字線＋tooltip（滑鼠與觸控） */
/* 事件座標 -> 畫布邏輯座標（全螢幕依螢幕重畫時邏輯尺寸≠畫布像素；
   iPhone 不支援全螢幕 API 的旋轉放大模式也要換算回來） */
function chartLocalXY(cv, e, st) {
  const rect = cv.getBoundingClientRect();
  const W = (st && st.geom && st.geom.W) || cv.width;
  const H = (st && st.geom && st.geom.H) || cv.height;
  if (cv.closest && cv.closest(".kline-rotated")) {
    return [(e.clientY - rect.top) / Math.max(1, rect.height) * W,
            (rect.right - e.clientX) / Math.max(1, rect.width) * H];
  }
  return [(e.clientX - rect.left) / Math.max(1, rect.width) * W,
          (e.clientY - rect.top) / Math.max(1, rect.height) * H];
}
function chartCssScale(cv, st) { // 1 CSS px = 幾邏輯單位（觸控容忍範圍換算）
  const rect = cv.getBoundingClientRect();
  const W = (st && st.geom && st.geom.W) || cv.width;
  const cssW = (cv.closest && cv.closest(".kline-rotated")) ? rect.height : rect.width;
  return W / Math.max(1, cssW);
}

/* ===== 線圖縮放：手機雙指捏合、電腦滾輪縮放時間範圍，拖曳平移 =====
   view = {count:顯示根數, endOffset:距最新幾根}，各圖獨立記憶。 */
const CHART_VIEW = {};
function chartView(key, total, defCount) {
  total = Math.max(1, total || 1);
  let v = CHART_VIEW[key];
  if (!v) v = CHART_VIEW[key] = {count: defCount || total, endOffset: 0};
  v.count = Math.max(Math.min(10, total), Math.min(total, Math.round(v.count) || total));
  v.endOffset = Math.max(0, Math.min(total - v.count, Math.round(v.endOffset) || 0));
  return v;
}
function chartViewReset(key, count) { CHART_VIEW[key] = {count, endOffset: 0}; }
function chartZoomAt(key, total, defCount, factor, frac) {
  const v = chartView(key, total, defCount);
  const start = total - v.endOffset - v.count;
  const anchor = start + frac * v.count;
  v.count = Math.max(Math.min(10, total), Math.min(total, Math.round(v.count * factor)));
  const newStart = Math.max(0, Math.min(total - v.count, anchor - frac * v.count));
  v.endOffset = Math.round(total - v.count - newStart);
  return chartView(key, total, defCount);
}
function attachChartZoom(cv, key, getTotal, getDefault, redraw) {
  if (!cv || cv.dataset.zoomBound === key) return;
  if (cv.dataset.zoomBound) { cv._zoomKey = key; return; } // 已綁定：只換 key（個股切換）
  cv.dataset.zoomBound = key; cv._zoomKey = key;
  const fracAt = (clientX, clientY) => {
    const rect = cv.getBoundingClientRect();
    if (cv.closest && cv.closest(".kline-rotated"))
      return Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height)));
    return Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
  };
  cv.addEventListener("wheel", (e) => {
    key = cv._zoomKey || key;
    if (cv.dataset.drawMode === "1") return;
    e.preventDefault();
    const total = getTotal(); if (!total || total < 11) return;
    chartZoomAt(key, total, getDefault(), Math.exp(e.deltaY * 0.0012), fracAt(e.clientX, e.clientY));
    redraw();
  }, {passive: false});
  const pointers = new Map();
  let pinch = null, pan = null;
  cv.addEventListener("pointerdown", (e) => {
    key = cv._zoomKey || key;
    pointers.set(e.pointerId, {x: e.clientX, y: e.clientY});
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = {dist: Math.hypot(a.x-b.x, a.y-b.y) || 1,
               frac: fracAt((a.x+b.x)/2, (a.y+b.y)/2),
               count: chartView(key, getTotal(), getDefault()).count};
      pan = null;
    } else if (pointers.size === 1 && cv.dataset.drawMode !== "1" &&
               cv.dataset.trendDragging !== "1") {
      const v = chartView(key, getTotal(), getDefault());
      pan = {x: e.clientX, y: e.clientY, endOffset: v.endOffset, moved: false, type: e.pointerType};
    }
  });
  cv.addEventListener("pointermove", (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, {x: e.clientX, y: e.clientY});
    const total = getTotal(); if (!total) return;
    if (pinch && pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const dist = Math.hypot(a.x-b.x, a.y-b.y) || 1;
      const v = chartView(key, total, getDefault());
      const start = total - v.endOffset - v.count;
      const anchor = start + pinch.frac * v.count;
      v.count = Math.max(Math.min(10, total), Math.min(total, Math.round(pinch.count * pinch.dist / dist)));
      const newStart = Math.max(0, Math.min(total - v.count, anchor - pinch.frac * v.count));
      v.endOffset = Math.round(total - v.count - newStart);
      chartView(key, total, getDefault());
      cv.dataset.panning = "1"; redraw();
      return;
    }
    if (pan && pointers.size === 1) {
      const rect = cv.getBoundingClientRect();
      const rotated = cv.closest && cv.closest(".kline-rotated");
      const dx = rotated ? (e.clientY - pan.y) : (e.clientX - pan.x);
      const dy = rotated ? (e.clientX - pan.x) : (e.clientY - pan.y);
      if (!pan.moved && Math.abs(dx) < 6) return;
      if (!pan.moved && Math.abs(dy) > Math.abs(dx) && pan.type === "touch") { pan = null; return; }
      pan.moved = true; cv.dataset.panning = "1";
      const v = chartView(key, total, getDefault());
      const w = rotated ? rect.height : rect.width;
      v.endOffset = pan.endOffset + dx / Math.max(1, w) * v.count;
      chartView(key, total, getDefault());
      redraw();
    }
  });
  const endPointer = (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
    if (!pointers.size) { pan = null; setTimeout(() => { cv.dataset.panning = ""; }, 50); }
  };
  cv.addEventListener("pointerup", endPointer);
  cv.addEventListener("pointercancel", endPointer);
  // 雙指觸控不讓瀏覽器整頁縮放（pointer 事件被取消時的後備）
  cv.addEventListener("touchmove", (e) => {
    if (e.touches.length === 2) e.preventDefault();
  }, {passive: false});
}
/* SVG 線圖（財務圖/太空人/彙整K線）：滾輪＋雙指改 viewBox 時間軸，拖曳平移，雙擊還原 */
(function bindSvgZoom() {
  const sel = "svg.fin-chart, svg.div-chart, svg.astro-svg, svg.digest-kline-svg, .digest-taiex-chart svg";
  const orig = new WeakMap();
  const vb = (svg) => {
    if (!orig.has(svg)) {
      const p = (svg.getAttribute("viewBox") || "0 0 720 260").split(/\s+/).map(Number);
      orig.set(svg, p);
    }
    return orig.get(svg);
  };
  const cur = (svg) => (svg.getAttribute("viewBox") || "").split(/\s+/).map(Number);
  const apply = (svg, x, w) => {
    const o = vb(svg);
    w = Math.max(o[2] / 12, Math.min(o[2], w));
    x = Math.max(o[0], Math.min(o[0] + o[2] - w, x));
    svg.setAttribute("viewBox", `${x} ${o[1]} ${w} ${o[3]}`);
  };
  document.addEventListener("wheel", (e) => {
    const svg = e.target.closest && e.target.closest(sel);
    if (!svg) return;
    e.preventDefault();
    const rect = svg.getBoundingClientRect(), [x, , w] = cur(svg);
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const nw = w * Math.exp(e.deltaY * 0.0012);
    apply(svg, x + frac * (w - nw), nw);
  }, {passive: false});
  const pointers = new Map(); let pinch = null, pan = null;
  document.addEventListener("pointerdown", (e) => {
    const svg = e.target.closest && e.target.closest(sel);
    if (!svg) return;
    pointers.set(e.pointerId, {x: e.clientX, y: e.clientY, svg});
    const same = [...pointers.values()].filter(p => p.svg === svg);
    if (same.length === 2) {
      pinch = {svg, dist: Math.hypot(same[0].x-same[1].x, same[0].y-same[1].y) || 1,
               vb: cur(svg),
               frac: (() => { const r = svg.getBoundingClientRect();
                 return Math.max(0, Math.min(1, ((same[0].x+same[1].x)/2 - r.left) / Math.max(1, r.width))); })()};
      pan = null;
    } else if (same.length === 1) {
      pan = {svg, x: e.clientX, y: e.clientY, vb: cur(svg), moved: false, type: e.pointerType};
    }
  });
  document.addEventListener("pointermove", (e) => {
    const rec = pointers.get(e.pointerId);
    if (!rec) return;
    rec.x = e.clientX; rec.y = e.clientY;
    const svg = rec.svg;
    const same = [...pointers.values()].filter(p => p.svg === svg);
    if (pinch && pinch.svg === svg && same.length === 2) {
      const dist = Math.hypot(same[0].x-same[1].x, same[0].y-same[1].y) || 1;
      const nw = pinch.vb[2] * pinch.dist / dist;
      apply(svg, pinch.vb[0] + pinch.frac * (pinch.vb[2] - nw), nw);
      return;
    }
    if (pan && pan.svg === svg && same.length === 1 && pan.vb[2] < vb(svg)[2] - 1) {
      const dx = e.clientX - pan.x, dy = e.clientY - pan.y;
      if (!pan.moved && Math.abs(dx) < 6) return;
      if (!pan.moved && Math.abs(dy) > Math.abs(dx) && pan.type === "touch") { pan = null; return; }
      pan.moved = true;
      const rect = svg.getBoundingClientRect();
      apply(svg, pan.vb[0] - dx / Math.max(1, rect.width) * pan.vb[2], pan.vb[2]);
    }
  });
  const endP = (e) => { pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null; if (!pointers.size) pan = null; };
  document.addEventListener("pointerup", endP);
  document.addEventListener("pointercancel", endP);
  document.addEventListener("touchmove", (e) => {
    if (e.touches.length === 2 && e.target.closest && e.target.closest(sel)) e.preventDefault();
  }, {passive: false});
  document.addEventListener("dblclick", (e) => {
    const svg = e.target.closest && e.target.closest(sel);
    if (svg) { const o = vb(svg); svg.setAttribute("viewBox", o.join(" ")); }
  });
})();

function attachChartHover(cv, tip, getState) {
  if (!cv || cv.dataset.hoverBound) return;
  cv.dataset.hoverBound = "1";
  const hide = () => { tip.hidden = true; cv._hoverIdx = -1;
    const st = getState(); if (st) st.redraw(-1); };
  const move = (e) => {
    const st = getState();
    if (!st || !st.points.length) return;
    const rect = cv.getBoundingClientRect();
    const px = chartLocalXY(cv, e, st)[0];
    let best = 0, bd = Infinity;
    st.points.forEach((pt, i) => { const d = Math.abs(pt.x - px); if (d < bd) { bd = d; best = i; } });
    const pt = st.points[best];
    cv._hoverIdx = best;
    st.redraw(best);
    if (cv.dataset.drawMode === "1" || cv.dataset.trendDragging === "1" || cv.dataset.panning === "1") { tip.hidden = true; return; }
    tip.innerHTML = pt.html;
    tip.hidden = false;
    const sx = pt.x / ((st.geom && st.geom.W) || cv.width) * rect.width, sy = pt.y / ((st.geom && st.geom.H) || cv.height) * rect.height;
    const wrap = tip.offsetParent || cv.parentElement;
    const boundsW = wrap ? wrap.clientWidth : rect.width;
    const boundsH = wrap ? wrap.clientHeight : rect.height;
    const originX = cv.offsetLeft || 0, originY = cv.offsetTop || 0;
    tip.classList.remove("tip-below");
    tip.style.cssText = "";
    tip.style.maxWidth = Math.max(120, Math.min(340, boundsW - 8, window.innerWidth - 8)) + "px";
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    if (boundsW <= 640 || th > boundsH - 8) { // 窄螢幕/框比圖高：改顯示在圖下方，不溢出不遮圖
      tip.classList.add("tip-below"); tip.style.cssText = "";
      return;
    }
    let left = originX + sx + 14;
    if (left + tw > boundsW - 4) left = originX + sx - tw - 14;
    left = Math.max(4, Math.min(Math.max(4, boundsW - tw - 4), left));
    let top = originY + sy - th - 12;
    if (top < 4) top = originY + sy + 14;
    top = Math.max(4, Math.min(Math.max(4, boundsH - th - 4), top));
    tip.style.left = left + "px";
    tip.style.top = top + "px";
  };
  cv.addEventListener("pointermove", move);
  cv.addEventListener("mousemove", move);
  cv.addEventListener("pointerdown", move);
  cv.addEventListener("pointerleave", hide);
  cv.addEventListener("pointercancel", hide);
  cv.addEventListener("pointerup", hide); // 觸控放開回最新一根，不停在碰到的舊根
}
let TAIEX_STATE = null, DETAIL_STATE = null, TXF_STATE = null;
let FS_KIND = null; // 目前全螢幕的K線："taiex" 加權 / "txf" 台指期 / "detail" 個股

/* ===== 玩股網式專業圖表：K線實體＋MA5/10/20/60/120/240＋量＋RSI5/10 ===== */
function chartPalette() {
  return currentTheme() === "light"
    ? {bg:"#ffffff", grid:"#dbe2f0", text:"#5b6785", cross:"rgba(23,32,58,.55)",
       up:"#d92344", down:"#07996a", upA:"rgba(217,35,68,.8)", downA:"rgba(7,153,106,.8)",
       ma:[[5,"#b45309"],[10,"#0369a1"],[20,"#ea580c"],[60,"#16a34a"],[120,"#7c3aed"],[240,"#db2777"]],
       rsi5:"#b45309", rsi10:"#0369a1", dot:"#b45309", dotStroke:"#ffffff", trend:"#0284c7",
       boll:"#7c3aed", bollFill:"rgba(124,58,237,.10)", kdK:"#b45309", kdD:"#0369a1",
       dif:"#b45309", macdSig:"#0369a1", wr:"#7c3aed"}
    : {bg:"#0d1117", grid:"#263041", text:"#94a3b8", cross:"rgba(226,232,240,.75)",
       up:"#f43f5e", down:"#22c55e", upA:"rgba(244,63,94,.8)", downA:"rgba(34,197,94,.8)",
       ma:[[5,"#facc15"],[10,"#38bdf8"],[20,"#fb923c"],[60,"#4ade80"],[120,"#a78bfa"],[240,"#f472b6"]],
       rsi5:"#facc15", rsi10:"#38bdf8", dot:"#facc15", dotStroke:"#ffffff", trend:"#22d3ee",
       boll:"#a78bfa", bollFill:"rgba(167,139,250,.12)", kdK:"#facc15", kdD:"#38bdf8",
       dif:"#facc15", macdSig:"#38bdf8", wr:"#a78bfa"};
}
const MA_DEFS = [[5],[10],[20],[60],[120],[240]];
const MA_LABEL = {5:"MA5",10:"MA10",20:"月線 MA20",60:"季線 MA60",120:"半年線 MA120",240:"年線 MA240"};
let MA_HIDDEN = new Set(JSON.parse(localStorage.getItem("tidebot-ma-hidden") || "[]"));
function maSeries(closes, n) {
  // 窗口內必須有連續 n 個有效收盤才有值；缺值只讓該段暫停，
  // 窗口重新累滿後自動接續，不會被 NaN 毒化而整條斷掉。
  const out = new Array(closes.length).fill(null); let sum = 0, valid = 0;
  closes.forEach((c, i) => {
    if (isNum(c)) { sum += c; valid++; }
    if (i >= n && isNum(closes[i-n])) { sum -= closes[i-n]; valid--; }
    if (valid === n) out[i] = sum / n;
  });
  return out;
}
function rsiSeries(closes, n) {
  const out = new Array(closes.length).fill(null);
  let gain = 0, loss = 0, run = 0; // run=目前連續有效收盤根數
  for (let i = 0; i < closes.length; i++) {
    if (!isNum(closes[i]) || (i > 0 && run > 0 && !isNum(closes[i-1]))) {
      gain = 0; loss = 0; run = isNum(closes[i]) ? 1 : 0; continue;
    }
    if (run === 0) { run = 1; continue; }
    const d = closes[i] - closes[i-1]; run++;
    if (run <= n + 1) {
      if (d > 0) gain += d; else loss -= d;
      if (run === n + 1) { gain /= n; loss /= n;
        out[i] = loss === 0 ? 100 : 100 - 100/(1 + gain/loss); }
    } else {
      gain = (gain*(n-1) + Math.max(d,0)) / n;
      loss = (loss*(n-1) + Math.max(-d,0)) / n;
      out[i] = loss === 0 ? 100 : 100 - 100/(1 + gain/loss);
    }
  }
  return out;
}

/* ===== 技術指標選擇：布林通道（主圖）＋KD/MACD/RSI/威廉%R/成交量（副圖）
   可開關、記住選擇（localStorage），個股/加權/台指期 K 線共用同一組。 ===== */
const IND_DEFS = [
  {id: "boll", label: "布林通道"},
  {id: "kd", label: "KD"},
  {id: "macd", label: "MACD"},
  {id: "rsi", label: "RSI"},
  {id: "wr", label: "威廉%R"},
  {id: "vol", label: "成交量"},
];
let IND_ON = new Set(["boll", "kd", "macd", "rsi", "vol"]);
try {
  const saved = JSON.parse(localStorage.getItem("tidebot-indicators") || "null");
  if (Array.isArray(saved)) IND_ON = new Set(saved.filter(id => IND_DEFS.some(d => d.id === id)));
} catch (e) {}
function bollingerSeries(closes, n = 20, k = 2) {
  const mid = maSeries(closes, n);
  const up = new Array(closes.length).fill(null), dn = new Array(closes.length).fill(null);
  for (let i = n - 1; i < closes.length; i++) {
    if (!isNum(mid[i])) continue;
    let ss = 0, ok = true;
    for (let j = i - n + 1; j <= i; j++) {
      if (!isNum(closes[j])) { ok = false; break; }
      ss += (closes[j] - mid[i]) ** 2;
    }
    if (!ok) continue;
    const sd = Math.sqrt(ss / n);
    up[i] = mid[i] + k * sd; dn[i] = mid[i] - k * sd;
  }
  return {up, mid, dn};
}
function kdSeries(rows, n = 9) {
  const K = new Array(rows.length).fill(null), D = new Array(rows.length).fill(null);
  let k = 50, d = 50;
  for (let i = n - 1; i < rows.length; i++) {
    let hi = -Infinity, lo = Infinity, ok = true;
    for (let j = i - n + 1; j <= i; j++) {
      if (!isNum(rows[j].h) || !isNum(rows[j].l) || !isNum(rows[j].c)) { ok = false; break; }
      hi = Math.max(hi, rows[j].h); lo = Math.min(lo, rows[j].l);
    }
    if (!ok) { k = 50; d = 50; continue; }
    const rsv = hi === lo ? 50 : (rows[i].c - lo) / (hi - lo) * 100;
    k = k * 2 / 3 + rsv / 3; d = d * 2 / 3 + k / 3;
    K[i] = k; D[i] = d;
  }
  return {K, D};
}
function emaSeries(values, n) {
  const a = 2 / (n + 1), out = new Array(values.length).fill(null);
  let cur = null;
  values.forEach((v, i) => {
    if (!isNum(v)) { cur = null; return; }
    cur = cur === null ? v : a * v + (1 - a) * cur;
    out[i] = cur;
  });
  return out;
}
function macdSeries(closes, fast = 12, slow = 26, sig = 9) {
  const ef = emaSeries(closes, fast), es = emaSeries(closes, slow);
  const dif = closes.map((_, i) => isNum(ef[i]) && isNum(es[i]) ? ef[i] - es[i] : null);
  const signal = emaSeries(dif, sig);
  const hist = dif.map((v, i) => isNum(v) && isNum(signal[i]) ? v - signal[i] : null);
  // 前段 EMA 尚未穩定，MACD 自 slow+sig 根後才顯示，避免假交叉
  for (let i = 0; i < Math.min(dif.length, slow + sig - 1); i++)
    dif[i] = signal[i] = hist[i] = null;
  return {dif, signal, hist};
}
function wrSeries(rows, n = 14) {
  const out = new Array(rows.length).fill(null);
  for (let i = n - 1; i < rows.length; i++) {
    let hi = -Infinity, lo = Infinity, ok = true;
    for (let j = i - n + 1; j <= i; j++) {
      if (!isNum(rows[j].h) || !isNum(rows[j].l)) { ok = false; break; }
      hi = Math.max(hi, rows[j].h); lo = Math.min(lo, rows[j].l);
    }
    if (ok && hi > lo && isNum(rows[i].c)) out[i] = (hi - rows[i].c) / (hi - lo) * -100;
  }
  return out;
}

/* ===== 自畫趨勢線：點起點→點終點成線，可多條；以「日期＋價格」錨定，
   換期間/主題/重畫都保留，存在 localStorage（加權一組、每檔個股各一組） ===== */
let TREND_LINES = {};
try { TREND_LINES = JSON.parse(localStorage.getItem("tidebot-trendlines") || "{}") || {}; } catch (e) {}
let TREND_PENDING = {}; // key -> {a:{d,p}, preview:{d,p}|null}
let TREND_SELECTED = null; // {key, idx} 點選中的趨勢線（可拖端點/刪除）
let TREND_HINT = null; // {key, angle, horizontal} 畫線/拖端點即時角度提示
const TREND_SNAP_DEG = 3; // 接近水平 ±3° 自動吸附成水平線
function trendLinesFor(key) { return Array.isArray(TREND_LINES[key]) ? TREND_LINES[key] : []; }
function saveTrendLines() {
  try { localStorage.setItem("tidebot-trendlines", JSON.stringify(TREND_LINES)); } catch (e) {}
}
function trendKeyOf(kind) { return kind === "taiex" ? "taiex" : kind === "txf" ? "txf" : "stock:" + detailCode; }
function refreshTrendUI(kind) {
  const cv = $(kind === "taiex" ? "#taiex-chart" : kind === "txf" ? "#txf-hist-chart" : "#detail-chart");
  const btn = $("#" + kind + "-trend-draw"), status = $("#" + kind + "-trend-status");
  if (!cv || !btn || !status) return;
  const key = trendKeyOf(kind), n = trendLinesFor(key).length;
  const drawing = cv.dataset.drawMode === "1";
  const pending = TREND_PENDING[key];
  btn.classList.toggle("active", drawing);
  const undoBtn2 = $("#" + kind + "-trend-undo");
  const selHere = !!(TREND_SELECTED && TREND_SELECTED.key === key);
  if (undoBtn2) undoBtn2.textContent = selHere ? "刪除選取的線" : "刪上一條";
  btn.textContent = !drawing ? "／ 畫趨勢線" : (pending && pending.a ? "／ 點選終點" : "／ 點選起點");
  status.textContent = (TREND_HINT && TREND_HINT.key === key)
    ? (TREND_HINT.horizontal
        ? "✓ 已吸附水平（0°）— 放開/點下就是水平線"
        : `目前角度 ${TREND_HINT.angle.toFixed(1)}°（接近水平 ±${TREND_SNAP_DEG}° 會自動吸附，按住 Shift 強制水平）`)
    : drawing
    ? (pending && pending.a
        ? "已選起點，移動到 B 點放開（或點下）完成；接近水平會自動吸附（Shift 強制水平，Esc 取消）"
        : "按住從 A 點直接拖到 B 點放開成線（也可點起點再點終點）；接近水平自動吸附成水平線")
    : (TREND_SELECTED && TREND_SELECTED.key === key
        ? "已選取這條趨勢線（變粗）：按「刪除選取的線」只刪這一條；拖曳端點可調整，Delete 鍵也可刪"
        : (n ? `已畫 ${n} 條趨勢線（點任一條線選取後可指定刪除，拖端點可調整）` : ""));
  { // 全螢幕內工具列同步（按鈕在全螢幕外點不到；加權/台指期/個股共用）
    const fb = $("#" + kind + "-fs-trend-draw"), fs2 = $("#" + kind + "-fs-trend-status"), fu = $("#" + kind + "-fs-trend-undo");
    if (fb) { fb.classList.toggle("active", drawing); fb.textContent = btn.textContent; }
    if (fu) fu.textContent = selHere ? "刪除選取的線" : "刪上一條";
    if (fs2) fs2.textContent = drawing
      ? (pending && pending.a ? "拖到 B 點放開完成" : "按住 A 點拖到 B 點")
      : selHere ? "已選取這條線，按「刪除選取的線」只刪它"
      : (n ? `已畫 ${n} 條（點線選取可指定刪除）` : "");
  }
}
function attachTrendDraw(cv, kind) {
  if (!cv || cv.dataset.trendBound) return;
  cv.dataset.trendBound = "1";
  const getState = () => kind === "taiex" ? TAIEX_STATE : kind === "txf" ? TXF_STATE : DETAIL_STATE;
  const redraw = () => { const st = getState(); if (st) st.redraw(cv._hoverIdx ?? -1); };
  const setMode = (on) => {
    cv.dataset.drawMode = on ? "1" : "";
    cv.classList.toggle("drawing", on);
    if (!on) { delete TREND_PENDING[trendKeyOf(kind)]; TREND_HINT = null; }
    refreshTrendUI(kind); redraw();
  };
  const drawBtn = $("#" + kind + "-trend-draw");
  if (drawBtn) drawBtn.addEventListener("click", () => setMode(cv.dataset.drawMode !== "1"));
  const clearBtn = $("#" + kind + "-trend-clear");
  if (clearBtn) clearBtn.addEventListener("click", () => {
    TREND_LINES[trendKeyOf(kind)] = []; delete TREND_PENDING[trendKeyOf(kind)]; TREND_SELECTED = null;
    saveTrendLines(); refreshTrendUI(kind); redraw();
  });
  const undoBtn = $("#" + kind + "-trend-undo");
  if (undoBtn) undoBtn.addEventListener("click", () => {
    const key = trendKeyOf(kind);
    if (TREND_SELECTED && TREND_SELECTED.key === key) {
      trendLinesFor(key).splice(TREND_SELECTED.idx, 1); TREND_SELECTED = null;
    } else if (TREND_PENDING[key] && TREND_PENDING[key].a) delete TREND_PENDING[key];
    else trendLinesFor(key).pop();
    saveTrendLines(); refreshTrendUI(kind); redraw();
  });
  // 事件座標 -> 圖表錨點（日期吸附最近一根K，價格依Y軸換算，夾在價格區內）
  const pointAt = (e, clamp=false) => {
    const st = getState(); if (!st || !st.geom) return null;
    const g = st.geom;
    let [px, py] = chartLocalXY(cv, e, st);
    if (clamp) { px = Math.max(g.left, Math.min(g.R, px)); py = Math.max(g.T, Math.min(g.T + g.priceH, py)); }
    else if (px < g.left || px > g.R || py < g.T || py > g.T + g.priceH) return null;
    const i = Math.max(0, Math.min(g.view.length - 1, Math.round((px - g.L) / g.step - .5)));
    const price = g.hi - (py - g.T) / g.priceH * (g.hi - g.lo);
    const dx = (px - (g.L + g.step * (i + .5))) / g.step;
    return {d: g.view[i].d, p: Math.round(price * 100) / 100,
            dx: Math.round(dx * 100) / 100};
  };
  const eventXY = (e) => chartLocalXY(cv, e, getState());
  // 水平吸附：終點接近起點水平（±3° 或垂直差很小）或按住 Shift，
  // 自動把價格吸附成與起點相同＝完全水平；同時記錄角度供提示顯示
  const snapHorizontal = (pt, anchor, e) => {
    const st = getState();
    if (!pt || !anchor || !st || !st.trendXY) return pt;
    const A = st.trendXY(anchor); if (!A) return pt;
    const [px, py] = eventXY(e);
    const dx = px - A[0], dy = py - A[1];
    const angle = Math.abs(Math.atan2(-dy, dx) * 180 / Math.PI);
    const norm = angle > 90 ? 180 - angle : angle;
    const scale = chartCssScale(cv, st);
    const horizontal = !!(e && e.shiftKey) || norm <= TREND_SNAP_DEG || Math.abs(dy) <= 8 * scale;
    TREND_HINT = {key: trendKeyOf(kind), angle: horizontal ? 0 : norm, horizontal};
    return horizontal ? {...pt, p: anchor.p} : pt;
  };
  const hitTest = (e) => { // 回傳 {idx, end} 拖端點 / {idx} 選線 / null
    const st = getState(); if (!st || !st.trendXY) return null;
    const [px, py] = eventXY(e), key = trendKeyOf(kind), lines = trendLinesFor(key);
    const scale = chartCssScale(cv, st);
    const endR = 24 * scale, lineR = 16 * scale;
    for (let idx = lines.length - 1; idx >= 0; idx--) {
      for (const end of ["a", "b"]) {
        const xy = st.trendXY(lines[idx][end]);
        if (xy && Math.hypot(px - xy[0], py - xy[1]) <= endR) return {idx, end};
      }
    }
    for (let idx = lines.length - 1; idx >= 0; idx--) {
      const A = st.trendXY(lines[idx].a), B = st.trendXY(lines[idx].b);
      if (!A || !B) continue;
      const dx = B[0] - A[0], dy = B[1] - A[1], len2 = dx*dx + dy*dy || 1;
      const t = Math.max(0, Math.min(1, ((px-A[0])*dx + (py-A[1])*dy) / len2));
      if (Math.hypot(px - (A[0] + t*dx), py - (A[1] + t*dy)) <= lineR) return {idx};
    }
    return null;
  };
  let dragging = null; // {idx, end} 拖端點 / {idx, move:true, start, orig} 拖整條線
  let drawDrag = null; // {xy:[x,y], moved} 按住 A 點拖到 B 點直接劃線
  cv.addEventListener("pointerdown", (e) => {
    const key = trendKeyOf(kind), hit = hitTest(e);
    if (hit) { // 拖端點或拖整條線調整（畫線模式與一般模式皆可）
      const line = trendLinesFor(key)[hit.idx];
      dragging = hit.end ? hit : {idx: hit.idx, move: true, start: pointAt(e, true),
        orig: line ? JSON.parse(JSON.stringify(line)) : null};
      TREND_SELECTED = {key, idx: hit.idx};
      cv.dataset.trendDragging = "1"; cv.style.cursor = "grabbing";
      try { cv.setPointerCapture(e.pointerId); } catch (err) {}
      if (e.preventDefault) e.preventDefault();
      refreshTrendUI(kind); redraw(); return;
    }
    if (cv.dataset.drawMode !== "1") {
      TREND_SELECTED = hit ? {key, idx: hit.idx} : null;
      refreshTrendUI(kind); redraw(); return;
    }
    let pt = pointAt(e); if (!pt) return;
    const pending = TREND_PENDING[key] || (TREND_PENDING[key] = {a: null, preview: null});
    if (!pending.a) {
      pending.a = pt; pending.preview = pt; TREND_HINT = null;
      drawDrag = {xy: eventXY(e), moved: false};
      cv.dataset.trendDragging = "1";
      try { cv.setPointerCapture(e.pointerId); } catch (err) {}
      if (e.preventDefault) e.preventDefault();
    }
    else {
      pt = snapHorizontal(pt, pending.a, e);
      (TREND_LINES[key] = trendLinesFor(key)).push({a: pending.a, b: pt});
      TREND_SELECTED = {key, idx: trendLinesFor(key).length - 1};
      saveTrendLines(); pending.a = null; pending.preview = null;
    }
    refreshTrendUI(kind); redraw();
  });
  cv.addEventListener("pointermove", (e) => {
    if (dragging) {
      const pt = pointAt(e, true); if (!pt) return;
      const line = trendLinesFor(trendKeyOf(kind))[dragging.idx];
      if (line && dragging.move && dragging.start && dragging.orig) {
        const dp = pt.p - dragging.start.p;
        // 水平位移以 dx 偏移表示（可跨日期），價格同步平移
        const st = getState(), g = st && st.geom;
        const ddx = g ? ((pt.dx || 0) - (dragging.start.dx || 0)) +
          (g.view.findIndex(r => r.d === pt.d) - g.view.findIndex(r => r.d === dragging.start.d)) : 0;
        line.a = {...dragging.orig.a, p: Math.round((dragging.orig.a.p + dp)*100)/100, dx: Math.round(((dragging.orig.a.dx||0)+ddx)*100)/100};
        line.b = {...dragging.orig.b, p: Math.round((dragging.orig.b.p + dp)*100)/100, dx: Math.round(((dragging.orig.b.dx||0)+ddx)*100)/100};
        redraw();
      } else if (line) {
        line[dragging.end] = snapHorizontal(pt, line[dragging.end === "a" ? "b" : "a"], e);
        refreshTrendUI(kind); redraw();
      }
      return;
    }
    if (cv.dataset.drawMode !== "1") return;
    const pending = TREND_PENDING[trendKeyOf(kind)];
    if (!pending || !pending.a) return;
    const pt = pointAt(e, !!drawDrag);
    if (pt) {
      if (drawDrag) {
        const [px, py] = eventXY(e), scale = chartCssScale(cv, getState());
        if (Math.hypot(px - drawDrag.xy[0], py - drawDrag.xy[1]) > 10 * scale) drawDrag.moved = true;
      }
      pending.preview = snapHorizontal(pt, pending.a, e); refreshTrendUI(kind); redraw();
    }
  });
  const endDrag = () => {
    if (drawDrag) { // 拖曳劃線放開：有拖動距離就直接成線；只是輕點則保留起點，等點 B 點
      const key = trendKeyOf(kind), pending = TREND_PENDING[key];
      if (drawDrag.moved && pending && pending.a && pending.preview &&
          (pending.preview.d !== pending.a.d || pending.preview.p !== pending.a.p)) {
        (TREND_LINES[key] = trendLinesFor(key)).push({a: pending.a, b: pending.preview});
        TREND_SELECTED = {key, idx: trendLinesFor(key).length - 1};
        saveTrendLines(); delete TREND_PENDING[key]; TREND_HINT = null;
      }
      drawDrag = null; cv.dataset.trendDragging = "";
      refreshTrendUI(kind); redraw(); return;
    }
    if (dragging) { dragging = null; cv.dataset.trendDragging = ""; cv.style.cursor = ""; saveTrendLines(); refreshTrendUI(kind); redraw(); }
  };
  cv.addEventListener("dblclick", (e) => { // 雙擊任一條線直接指定刪除該條
    const hit = hitTest(e); if (!hit) return;
    const key = trendKeyOf(kind);
    trendLinesFor(key).splice(hit.idx, 1);
    TREND_SELECTED = null; saveTrendLines(); refreshTrendUI(kind); redraw();
  });
  cv.addEventListener("pointerup", endDrag);
  cv.addEventListener("pointercancel", endDrag);
  cv.addEventListener("pointerleave", () => {
    const pending = TREND_PENDING[trendKeyOf(kind)];
    if (pending && pending.preview) { pending.preview = null; TREND_HINT = null; refreshTrendUI(kind); redraw(); }
  });
  document.addEventListener("keydown", (e) => {
    if ((e.key === "Delete" || e.key === "Backspace") && TREND_SELECTED &&
        TREND_SELECTED.key === trendKeyOf(kind)) {
      trendLinesFor(TREND_SELECTED.key).splice(TREND_SELECTED.idx, 1);
      TREND_SELECTED = null; saveTrendLines(); refreshTrendUI(kind); redraw(); return;
    }
    if (e.key !== "Escape" || cv.dataset.drawMode !== "1") return;
    const key = trendKeyOf(kind);
    if (TREND_PENDING[key] && TREND_PENDING[key].a) {
      delete TREND_PENDING[key]; refreshTrendUI(kind); redraw();
    } else setMode(false);
  });
  refreshTrendUI(kind);
}
/* rows: [{d,o,h,l,c,vol}] 全歷史；days 顯示根數；profile=左側量分布 */
function drawProChart(cv, rows, days, opts) {
  const ctx = cv.getContext("2d");
  const _end = Math.max(1, rows.length - Math.max(0, opts.endOffset || 0));
  const view = rows.slice(Math.max(0, _end - days), _end), off = _end - view.length;
  const closes = rows.map(r => r.c);
  const mas = {}; MA_DEFS.forEach(([n]) => mas[n] = maSeries(closes, n));
  const rsi5 = rsiSeries(closes, 5), rsi10 = rsiSeries(closes, 10);
  const boll = IND_ON.has("boll") ? bollingerSeries(closes) : null;
  const kd = IND_ON.has("kd") ? kdSeries(rows) : null;
  const macd = IND_ON.has("macd") ? macdSeries(closes) : null;
  const wr = IND_ON.has("wr") ? wrSeries(rows) : null;
  const hasVol = IND_ON.has("vol") && rows.some(r => isNum(r.vol) && r.vol > 0);
  // 副圖依開啟的指標動態堆疊，畫布高度跟著增減（主圖高度固定不被擠壓）
  const subKeys = ["vol", "kd", "macd", "rsi", "wr"]
    .filter(k => k === "vol" ? hasVol : IND_ON.has(k));
  /* 全螢幕（opts.fit）：邏輯座標＝螢幕 CSS 尺寸、字體維持可讀大小，
     畫布像素再乘 dpr 求清晰；一般模式維持 1180 寬 */
  const fit = opts.fit && opts.fit.w > 200 && opts.fit.h > 150 ? opts.fit : null;
  const dpr = fit ? Math.min(2, window.devicePixelRatio || 1) : 1;
  const W = fit ? Math.round(fit.w) : 1180, T = 14;
  let priceH = 308, subH = 84, subGap = 24;
  let H = T + priceH + subKeys.length * (subGap + subH) + 34;
  if (fit) {
    H = Math.round(fit.h); subGap = 20;
    const avail = H - T - 30;
    subH = subKeys.length ? Math.max(30, Math.min(84, avail * .40 / subKeys.length - subGap)) : 84;
    priceH = Math.max(110, avail - subKeys.length * (subGap + subH));
  }
  if (cv.width !== Math.round(W * dpr)) cv.width = Math.round(W * dpr);
  if (cv.height !== Math.round(H * dpr)) cv.height = Math.round(H * dpr);
  const L = opts.profile ? Math.min(170, Math.max(86, W * .16)) : 56, R = W - 64;
  const panels = {};
  subKeys.forEach((k, idx) => {
    panels[k] = {t: T + priceH + subGap + idx * (subGap + subH), h: subH};
  });
  const bottomY = subKeys.length ? panels[subKeys.at(-1)].t + subH : T + priceH;
  let hi = -Infinity, lo = Infinity;
  view.forEach(r => { hi = Math.max(hi, r.h); lo = Math.min(lo, r.l); });
  MA_DEFS.forEach(([n]) => { if (MA_HIDDEN.has(n)) return; mas[n].slice(off).forEach(v => {
    if (isNum(v)) { hi = Math.max(hi, v); lo = Math.min(lo, v); } }); });
  if (boll) [boll.up, boll.dn].forEach(s => s.slice(off).forEach(v => {
    if (isNum(v)) { hi = Math.max(hi, v); lo = Math.min(lo, v); } }));
  const pad = (hi - lo) * .06 || 1; hi += pad; lo -= pad;
  const step = (R - L) / Math.max(1, view.length);
  const X = i => L + step * (i + .5);
  const Y = v => T + (hi - v) / (hi - lo) * priceH;
  const bw = Math.max(2, Math.min(22, step * .68));
  const dateIdx = new Map(rows.map((r, i) => [r.d, i]));
  const dec = hi >= 1000 ? 0 : 2;
  function paint(hover) {
    const P = chartPalette();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = P.bg; ctx.fillRect(0, 0, W, H);
    ctx.font = "12px sans-serif";
    // 格線＋價格軸
    ctx.strokeStyle = P.grid; ctx.lineWidth = 1; ctx.fillStyle = P.text;
    for (let g = 0; g <= 4; g++) { const v = lo + (hi-lo)*g/4, y = Y(v);
      ctx.beginPath(); ctx.moveTo(L, y); ctx.lineTo(R, y); ctx.stroke();
      ctx.fillText(fmt(v, dec), R + 8, y + 4); }
    // 左側價格區間成交量分布（紅漲日量／綠跌日量）
    if (opts.profile) {
      const bins = 26, bv = Array.from({length:bins}, () => ({up:0, dn:0}));
      view.forEach((r, i) => {
        const b = Math.min(bins-1, Math.max(0, Math.floor((r.c-lo)/(hi-lo)*bins)));
        const up = r.c >= (isNum(r.o) ? r.o : (i ? view[i-1].c : r.c));
        bv[b][up ? "up" : "dn"] += r.vol || 0; });
      const mb = Math.max(1, ...bv.map(b => b.up + b.dn));
      bv.forEach((b, i) => { const y = Y(lo + (i+1)/bins*(hi-lo)), h = Math.max(1, priceH/bins - 1.5);
        const pw = Math.max(20, L - 46), wu = b.up/mb*pw, wd = b.dn/mb*pw;
        ctx.fillStyle = P.upA; ctx.fillRect(8, y, wu, h);
        ctx.fillStyle = P.downA; ctx.fillRect(8+wu, y, wd, h); });
      ctx.fillStyle = P.text; ctx.fillText("量分布", 8, T + 10);
    }
    // K線實體＋影線（open 缺漏時以昨收為實體起點，確保實體可見）
    view.forEach((r, i) => {
      const prevC = (off + i) > 0 ? closes[off+i-1] : r.c;
      const o = isNum(r.o) ? r.o : prevC;
      const up = r.c >= o, col = up ? P.up : P.down;
      ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(X(i), Y(r.h)); ctx.lineTo(X(i), Y(r.l)); ctx.stroke();
      const y1 = Y(Math.max(o, r.c)), y2 = Y(Math.min(o, r.c));
      ctx.fillRect(X(i) - bw/2, y1, bw, Math.max(2, y2 - y1));
    });
    // 均線
    P.ma.forEach(([n, col]) => { if (MA_HIDDEN.has(n)) return; ctx.strokeStyle = col; ctx.lineWidth = 1.6;
      ctx.beginPath(); let started = false;
      mas[n].slice(off).forEach((v, i) => { if (!isNum(v)) { started = false; return; }
        started ? ctx.lineTo(X(i), Y(v)) : ctx.moveTo(X(i), Y(v)); started = true; });
      ctx.stroke(); });
    // 布林通道（20 日、±2 標準差）：上下軌＋中軌＋通道填色
    if (boll) {
      const line = (s, col, width, dash) => {
        ctx.strokeStyle = col; ctx.lineWidth = width; ctx.setLineDash(dash || []);
        ctx.beginPath(); let started = false;
        s.slice(off).forEach((v, i) => { if (!isNum(v)) { started = false; return; }
          started ? ctx.lineTo(X(i), Y(v)) : ctx.moveTo(X(i), Y(v)); started = true; });
        ctx.stroke(); ctx.setLineDash([]);
      };
      ctx.fillStyle = P.bollFill; ctx.beginPath(); let started = false;
      boll.up.slice(off).forEach((v, i) => { if (!isNum(v)) return;
        started ? ctx.lineTo(X(i), Y(v)) : ctx.moveTo(X(i), Y(v)); started = true; });
      for (let i = view.length - 1; i >= 0; i--) {
        const v = boll.dn[off + i]; if (isNum(v)) ctx.lineTo(X(i), Y(v));
      }
      ctx.closePath(); ctx.fill();
      line(boll.up, P.boll, 1.6); line(boll.dn, P.boll, 1.6);
      line(boll.mid, P.boll, 1.2, [5, 4]);
      const lb = off + view.length - 1;
      ctx.fillStyle = P.boll;
      ctx.fillText(`布林(20,2) 上 ${isNum(boll.up[lb]) ? fmt(boll.up[lb], dec) : "—"}` +
        `　中 ${isNum(boll.mid[lb]) ? fmt(boll.mid[lb], dec) : "—"}` +
        `　下 ${isNum(boll.dn[lb]) ? fmt(boll.dn[lb], dec) : "—"}`, L, T + 12);
    }
    // 自畫趨勢線（日期＋價格錨定，超出目前期間的部分裁切）
    if (opts.trendKey) {
      const Xat = (pt) => { const gi = dateIdx.get(pt.d);
        return gi === undefined ? null : X(gi - off) + (pt.dx || 0) * step; };
      const plotLeft = opts.profile ? 8 : L; // 量分布區左緣
      ctx.save();
      ctx.beginPath(); ctx.rect(plotLeft, T, R - plotLeft, priceH); ctx.clip();
      ctx.strokeStyle = P.trend; ctx.fillStyle = P.trend; ctx.lineWidth = 2;
      const segLine = (a, b, dashed, selected) => {
        const x1 = Xat(a), x2 = Xat(b);
        if (x1 === null || x2 === null) return;
        // 整條線延伸貫穿量分布區＋K線區（依兩點斜率外推到圖左右緣）
        let ex1 = x1, ey1 = Y(a.p), ex2 = x2, ey2 = Y(b.p);
        if (!dashed && Math.abs(x2 - x1) > .5) {
          const slope = (ey2 - ey1) / (x2 - x1);
          ey1 = ey1 + slope * (plotLeft - x1); ex1 = plotLeft;
          ey2 = ey2 + slope * (R - x2); ex2 = R;
        }
        ctx.setLineDash(dashed ? [6, 5] : []);
        ctx.lineWidth = selected ? 3.5 : 2;
        ctx.beginPath(); ctx.moveTo(ex1, ey1); ctx.lineTo(ex2, ey2); ctx.stroke();
        ctx.lineWidth = 2;
        ctx.setLineDash([]);
        [ [x1, a.p], [x2, b.p] ].forEach(([x, v]) => {
          ctx.beginPath(); ctx.arc(x, Y(v), selected ? 8 : 6, 0, Math.PI * 2); ctx.fill();
          ctx.strokeStyle = P.dotStroke; ctx.lineWidth = 1.4; ctx.stroke();
          ctx.strokeStyle = P.trend; ctx.lineWidth = 2; });
        // 角度/水平標示：預覽中與選取中顯示角度，水平線標「水平 0°」
        const horizontal = a.p === b.p;
        if (dashed || selected || horizontal) {
          let ang = Math.abs(Math.atan2(-(Y(b.p) - Y(a.p)), x2 - x1) * 180 / Math.PI);
          if (ang > 90) ang = 180 - ang;
          const label = horizontal ? "✓ 水平 0°" : `角度 ${ang.toFixed(1)}°`;
          ctx.font = "bold 13px sans-serif";
          const tw = ctx.measureText(label).width + 16;
          const lx = Math.max(plotLeft + 4, Math.min(R - tw - 4, (x1 + x2) / 2 - tw / 2));
          const ly = Math.max(T + 4, Math.min(T + priceH - 28, (Y(a.p) + Y(b.p)) / 2 - 30));
          ctx.fillStyle = horizontal ? "#059669" : P.trend;
          ctx.beginPath();
          if (ctx.roundRect) ctx.roundRect(lx, ly, tw, 22, 11); else ctx.rect(lx, ly, tw, 22);
          ctx.fill();
          ctx.fillStyle = "#ffffff"; ctx.fillText(label, lx + 8, ly + 15);
          ctx.font = "12px sans-serif"; ctx.fillStyle = P.trend;
        }
      };
      trendLinesFor(opts.trendKey).forEach((ln, idx) => segLine(ln.a, ln.b, false,
        !!(TREND_SELECTED && TREND_SELECTED.key === opts.trendKey && TREND_SELECTED.idx === idx)));
      const pending = TREND_PENDING[opts.trendKey];
      if (pending && pending.a) {
        if (pending.preview) segLine(pending.a, pending.preview, true);
        else segLine(pending.a, pending.a, false);
      }
      ctx.restore();
    }
    // ===== 副圖面板（依開啟的指標堆疊） =====
    const subLine = (s, col, yOf) => {
      ctx.strokeStyle = col; ctx.lineWidth = 1.6; ctx.beginPath(); let started = false;
      s.slice(off).forEach((v, i) => { if (!isNum(v)) { started = false; return; }
        started ? ctx.lineTo(X(i), yOf(v)) : ctx.moveTo(X(i), yOf(v)); started = true; });
      ctx.stroke();
    };
    const subGrid = (p, ticks, yOf, fmtTick) => {
      ctx.strokeStyle = P.grid; ctx.lineWidth = 1;
      ticks.forEach(v => { const y = yOf(v);
        ctx.beginPath(); ctx.moveTo(L, y); ctx.lineTo(R, y); ctx.stroke();
        ctx.fillStyle = P.text; ctx.fillText(fmtTick ? fmtTick(v) : String(v), R + 8, y + 4); });
    };
    const lastGi = off + view.length - 1;
    if (panels.vol) {
      const p = panels.vol, maxVol = Math.max(1, ...view.map(r => r.vol || 0));
      ctx.fillStyle = P.text; ctx.fillText("成交量", L, p.t - 5);
      view.forEach((r, i) => { const prevC = (off+i) > 0 ? closes[off+i-1] : r.c;
        const o = isNum(r.o) ? r.o : prevC;
        ctx.fillStyle = r.c >= o ? P.upA : P.downA;
        const h = (r.vol || 0) / maxVol * p.h;
        ctx.fillRect(X(i) - bw/2, p.t + p.h - h, bw, Math.max(h, r.vol ? 1 : 0)); });
    }
    if (panels.kd && kd) {
      const p = panels.kd, yOf = v => p.t + (100 - v) / 100 * p.h;
      ctx.fillStyle = P.text;
      ctx.fillText(`KD(9,3,3)　K ${isNum(kd.K[lastGi]) ? fmt(kd.K[lastGi],1) : "—"}` +
        `　D ${isNum(kd.D[lastGi]) ? fmt(kd.D[lastGi],1) : "—"}` +
        (isNum(kd.K[lastGi]) && kd.K[lastGi] > 80 ? "　K 超過 80，短線偏熱" :
         isNum(kd.K[lastGi]) && kd.K[lastGi] < 20 ? "　K 低於 20，短線超跌" : ""), L, p.t - 5);
      subGrid(p, [20, 50, 80], yOf);
      subLine(kd.K, P.kdK, yOf); subLine(kd.D, P.kdD, yOf);
    }
    if (panels.macd && macd) {
      const p = panels.macd;
      let mHi = 0, mLo = 0;
      [macd.dif, macd.signal, macd.hist].forEach(s => s.slice(off).forEach(v => {
        if (isNum(v)) { mHi = Math.max(mHi, v); mLo = Math.min(mLo, v); } }));
      const mPad = (mHi - mLo) * .08 || 1; mHi += mPad; mLo -= mPad;
      const yOf = v => p.t + (mHi - v) / (mHi - mLo) * p.h;
      ctx.fillStyle = P.text;
      ctx.fillText(`MACD(12,26,9)　DIF ${isNum(macd.dif[lastGi]) ? fmt(macd.dif[lastGi],2) : "—"}` +
        `　訊號 ${isNum(macd.signal[lastGi]) ? fmt(macd.signal[lastGi],2) : "—"}` +
        `　柱 ${isNum(macd.hist[lastGi]) ? fmt(macd.hist[lastGi],2) : "—"}`, L, p.t - 5);
      subGrid(p, [0], yOf);
      macd.hist.slice(off).forEach((v, i) => { if (!isNum(v)) return;
        ctx.fillStyle = v >= 0 ? P.upA : P.downA;
        const y0 = yOf(0), y1 = yOf(v);
        ctx.fillRect(X(i) - bw/2, Math.min(y0, y1), bw, Math.max(1, Math.abs(y1 - y0))); });
      subLine(macd.dif, P.dif, yOf); subLine(macd.signal, P.macdSig, yOf);
    }
    if (panels.rsi) {
      const p = panels.rsi, yOf = v => p.t + (100 - v) / 100 * p.h;
      const lastRsi5 = rsi5[lastGi], lastRsi10 = rsi10[lastGi];
      const rsiRisk = (isNum(lastRsi5) && lastRsi5 > 90) || (isNum(lastRsi10) && lastRsi10 > 90);
      ctx.fillStyle = "rgba(244,63,94,.14)";
      ctx.fillRect(L, p.t, R - L, p.h * 0.10);
      ctx.fillStyle = P.text;
      ctx.fillText(`RSI5 ${isNum(lastRsi5) ? fmt(lastRsi5,1) : "—"}　RSI10 ${isNum(lastRsi10) ? fmt(lastRsi10,1) : "—"}`, L, p.t - 5);
      if (rsiRisk) { ctx.fillStyle = "#f43f5e"; ctx.font = "bold 13px sans-serif";
        ctx.fillText("⚠ RSI 超過 90，短線過熱風險高，追高小心", L + 170, p.t - 5);
        ctx.font = "12px sans-serif"; }
      subGrid(p, [30, 50, 70], yOf);
      const y90 = yOf(90);
      ctx.strokeStyle = "#f43f5e"; ctx.setLineDash([5,4]);
      ctx.beginPath(); ctx.moveTo(L, y90); ctx.lineTo(R, y90); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = "#f43f5e"; ctx.fillText("90", R + 8, y90 + 4);
      subLine(rsi5, P.rsi5, yOf); subLine(rsi10, P.rsi10, yOf);
    }
    if (panels.wr && wr) {
      const p = panels.wr, yOf = v => p.t + (0 - v) / 100 * p.h;
      ctx.fillStyle = P.text;
      ctx.fillText(`威廉%R(14)　${isNum(wr[lastGi]) ? fmt(wr[lastGi],1) : "—"}` +
        (isNum(wr[lastGi]) && wr[lastGi] > -20 ? "　高於 -20，短線偏熱" :
         isNum(wr[lastGi]) && wr[lastGi] < -80 ? "　低於 -80，短線超跌" : ""), L, p.t - 5);
      subGrid(p, [-20, -50, -80], yOf);
      subLine(wr, P.wr, yOf);
    }
    // 日期軸
    ctx.fillStyle = P.text;
    const tickN = Math.min(6, view.length);
    for (let t = 0; t < tickN; t++) { const i = Math.round(t*(view.length-1)/Math.max(1,tickN-1));
      const label = view[i].d.slice(2).replace(/-/g, "/");
      ctx.fillText(label, Math.min(R-56, Math.max(L, X(i)-26)), H - 8); }
    // 十字線
    if (hover >= 0 && view[hover]) { const hx = X(hover), hy = Y(view[hover].c);
      ctx.strokeStyle = P.cross; ctx.lineWidth = 1; ctx.setLineDash([4,4]);
      ctx.beginPath(); ctx.moveTo(hx, T); ctx.lineTo(hx, bottomY); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(L, hy); ctx.lineTo(R, hy); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = P.dot; ctx.beginPath(); ctx.arc(hx, hy, 4.5, 0, Math.PI*2); ctx.fill();
      ctx.strokeStyle = P.dotStroke; ctx.lineWidth = 1.6; ctx.stroke(); }
  }
  function infoHTML(i) {
    const r = view[i], gi = off + i;
    const prevC = gi > 0 ? closes[gi-1] : r.c;
    const chg = r.c - prevC, pct = prevC ? chg/prevC*100 : 0;
    const o = isNum(r.o) ? fmt(r.o, dec) : "—";
    const lc = limitCls(pct);
    return `<b>${r.d}</b>　收 <b class="${lc || cls(chg)}"${lc ? ` title="${lc === "limit-up" ? "漲停" : "跌停"}"` : ""}>${fmt(r.c, dec)}</b> ` +
      `<span class="${lc || cls(chg)}">${signed(chg, dec)}（${signed(pct)}%）</span>` +
      `　開 ${o}　高 ${fmt(r.h, dec)}　低 ${fmt(r.l, dec)}` +
      (isNum(r.vol) ? `　量 ${fmtInt(r.vol)} 張` : "") +
      (boll ? `　布林上 ${isNum(boll.up[gi]) ? fmt(boll.up[gi], dec) : "—"}／下 ${isNum(boll.dn[gi]) ? fmt(boll.dn[gi], dec) : "—"}` : "") +
      (kd ? `　K ${isNum(kd.K[gi]) ? fmt(kd.K[gi],1) : "—"}／D ${isNum(kd.D[gi]) ? fmt(kd.D[gi],1) : "—"}` : "") +
      (macd ? `　DIF ${isNum(macd.dif[gi]) ? fmt(macd.dif[gi],2) : "—"}／柱 ${isNum(macd.hist[gi]) ? fmt(macd.hist[gi],2) : "—"}` : "") +
      (IND_ON.has("rsi") ? `　RSI5 ${isNum(rsi5[gi]) ? fmt(rsi5[gi],1) : "—"}　RSI10 ${isNum(rsi10[gi]) ? fmt(rsi10[gi],1) : "—"}` : "") +
      (wr ? `　%R ${isNum(wr[gi]) ? fmt(wr[gi],1) : "—"}` : "") +
      ((IND_ON.has("rsi") && ((isNum(rsi5[gi]) && rsi5[gi] > 90) || (isNum(rsi10[gi]) && rsi10[gi] > 90)))
        ? `　<span class="rsi-risk">⚠ RSI 超過 90，短線過熱風險高，追高小心</span>` : "");
  }
  function legendHTML(i) {
    const gi = off + i;
    return chartPalette().ma.map(([n, col]) => { const v = mas[n][gi], pv = gi > 0 ? mas[n][gi-1] : null;
      const arrow = isNum(v) && isNum(pv) ? (v > pv ? "▲" : v < pv ? "▼" : "—") : "";
      const off2 = MA_HIDDEN.has(n);
      return `<button type="button" class="ma-toggle${off2 ? " ma-off" : ""}" data-ma="${n}" title="點選顯示/隱藏${MA_LABEL[n]}" style="color:${col}">— ${MA_LABEL[n]} ${isNum(v) ? fmt(v, dec) + " " + arrow : "累積中"}</button>`;
    }).join(" ");
  }
  const last = view.length - 1;
  paint(-1);
  if (opts.infoEl) opts.infoEl.innerHTML = infoHTML(last);
  if (opts.legendEl) opts.legendEl.innerHTML = legendHTML(last);
  if (opts.indEl) opts.indEl.innerHTML =
    `<span class="ind-label">技術指標</span>` + IND_DEFS.map(d =>
      `<button type="button" class="ind-toggle${IND_ON.has(d.id) ? " active" : ""}" data-ind="${d.id}" ` +
      `title="點選顯示/隱藏${d.label}">${d.label}</button>`).join("");
  return {
    geom: {L, R, T, priceH, hi, lo, step, view, W, H, left: opts.profile ? 8 : L},
    trendXY: (pt) => { const gi = dateIdx.get(pt.d);
      return gi === undefined ? null : [X(gi - off) + (pt.dx || 0) * step, Y(pt.p)]; },
    points: view.map((r, i) => ({x: X(i), y: Y(r.c),
      html: `<div class="tip-date">${r.d}</div>` + infoHTML(i).replace(/^<b>[^<]*<\/b>　/, "")})),
    redraw: (i) => { const valid = i >= 0 && i < view.length;
      paint(valid ? i : -1);
      const j = valid ? i : last;
      if (opts.infoEl) opts.infoEl.innerHTML = infoHTML(j);
      if (opts.legendEl) opts.legendEl.innerHTML = legendHTML(j); }
  };
}

/* ===== 加權當天即時K線（5分鐘K，data/taiex_intraday.json，盤中每5分鐘更新） ===== */
let INTRADAY = null, INTRADAY_STATE = null, intradayTimer = null;
async function fetchIntradayLive() {
  // 證交所即時行情由排程每 5 分鐘寫入 data/taiex_intraday.json（官方來源，
  // 無 CORS 不能前端直抓）；前端每 30 秒讀檔，時間以檔案時間戳為準。
  return null;
}
async function loadIntraday() {
  let fileData = null;
  try {
    const r = await fetch("data/taiex_intraday.json?_=" + Date.now(), {cache: "no-store"});
    fileData = r.ok ? await r.json() : null;
  } catch (e) {}
  const live = await fetchIntradayLive();
  const stamp = d => d && d.points && d.points.length ? d.date + " " + d.points.at(-1).t : "";
  INTRADAY = live && stamp(live) >= stamp(fileData) ? live : (fileData || live || INTRADAY);
  if (INTRADAY && fileData && fileData.prevClose && INTRADAY.date === fileData.date) INTRADAY.prevClose = fileData.prevClose;
  renderIntraday();
  updateIndexLive();
  if (!intradayTimer) intradayTimer = setInterval(loadIntraday, 30000);
}
/* 加權指數即時值：由當天5分鐘K合成（指數卡/歷史今日列/太空人共用，盤中每30秒跟著更新） */
function liveTaiex() {
  const pts = (INTRADAY && INTRADAY.points || []).filter(x => isNum(x.close));
  if (!INTRADAY || !INTRADAY.date || pts.length < 2) return null;
  const series = ((MARKET && MARKET.taiexSeries) || []).filter(x => isNum(x.close));
  const lastDate = series.length ? series.at(-1).date : "";
  if (lastDate && INTRADAY.date < lastDate) return null; // 盤後官方已更新，不用舊分時蓋
  const prior = series.filter(x => x.date < INTRADAY.date).at(-1);
  const prevClose = isNum(INTRADAY.prevClose) ? INTRADAY.prevClose
    : prior ? prior.close : null;
  const o = isNum(pts[0].open) ? pts[0].open : pts[0].close;
  const c = pts.at(-1).close;
  return {date: INTRADAY.date, time: pts.at(-1).t, open: o, close: c,
    high: Math.max(o, c, ...pts.map(x => isNum(x.high) ? x.high : x.close)),
    low: Math.min(o, c, ...pts.map(x => isNum(x.low) ? x.low : x.close)),
    prevClose,
    change: isNum(prevClose) ? c - prevClose : null,
    changePct: isNum(prevClose) && prevClose ? (c - prevClose) / prevClose * 100 : null};
}
function effectiveIndices() {
  const idx = ((MARKET && MARKET.indices) || []).map(i => ({...i}));
  const live = liveTaiex();
  if (live && isNum(live.change)) {
    const i = idx.find(x => String(x.name || "").includes("加權")) || idx[0];
    if (i) { i.value = live.close; i.change = live.change; i.changePct = live.changePct; i.liveAt = live.date + " " + live.time; }
  }
  return idx;
}
function indexCardsHtml() {
  return effectiveIndices().map(i => `
    <div class="card">
      <div class="label">${i.name}</div>
      <div class="value">${fmt(i.value)}</div>
      <div class="sub ${cls(i.change)}">${signed(i.change)}（${signed(i.changePct)}%）${i.liveAt ? ` <span class="hint">即時 ${i.liveAt}（盤中每 5 分鐘更新）</span>` : ""}</div>
    </div>`).join("");
}
function taiexHistoryRows() {
  const rows = ((MARKET && MARKET.taiexSeries) || []).filter(p => isNum(p.close)).map(p => ({
    d: p.date, o: isNum(p.open) ? p.open : null,
    h: isNum(p.high) ? p.high : p.close, l: isNum(p.low) ? p.low : p.close,
    c: p.close, vol: isNum(p.volume) ? p.volume : null}));
  const live = liveTaiex();
  if (live) { // 今日列以即時開高低收合成，取代盤後檔未公布前的占位列
    const row = {d: live.date, o: live.open, h: live.high, l: live.low, c: live.close, vol: null};
    if (rows.length && rows.at(-1).d === live.date) rows[rows.length - 1] = {...rows.at(-1), ...row, vol: rows.at(-1).vol};
    else if (!rows.length || rows.at(-1).d < live.date) rows.push(row);
  }
  return rows;
}
function drawTaiexHistory() {
  const rows = taiexHistoryRows();
  if (rows.length < 2) return false;
  const fsCv = $("#taiex-chart");
  const fit = (typeof FS_KIND !== "undefined" && FS_KIND === "taiex" && fsCv)
    ? {w: fsCv.clientWidth, h: fsCv.clientHeight} : null;
  const _tv = chartView("taiex", rows.length, taiexDays); taiexDays = _tv.count;
  TAIEX_STATE = drawProChart($("#taiex-chart"), rows, _tv.count,
    {profile: false, infoEl: $("#taiex-info"), legendEl: $("#taiex-legend"), indEl: $("#taiex-ind"), trendKey: "taiex", fit, endOffset: _tv.endOffset});
  attachChartHover($("#taiex-chart"), $("#taiex-tip"), () => TAIEX_STATE);
  attachChartZoom($("#taiex-chart"), "taiex", () => taiexHistoryRows().length, () => taiexDays, () => drawTaiexHistory());
  attachTrendDraw($("#taiex-chart"), "taiex"); refreshTrendUI("taiex");
  const live = liveTaiex();
  $("#taiex-hint").textContent =
    `${rows[0].d} ～ ${rows.at(-1).d}，共 ${rows.length} 個交易日（滑鼠移到圖上看當天；手機雙指/電腦滾輪縮放時間，拖曳平移）` +
    (live && rows.at(-1).d === live.date ? `；今日列為即時 ${live.date} ${live.time}（盤中每 5 分鐘更新）` : "") +
    (rows.length < taiexDays + 239 ? "；年線完整顯示需顯示天數＋239 日歷史，自動回補中" : "");
  return true;
}
function updateIndexLive() {
  if (!MARKET) return;
  const cards = $("#index-cards"); if (cards) cards.innerHTML = indexCardsHtml();
  const cv = $("#taiex-chart");
  if (cv && cv.dataset.drawMode !== "1") drawTaiexHistory(); // 畫趨勢線中不打斷
}
function renderIntraday() {
  const cv = $("#intraday-chart"); if (!cv) return;
  let ptsAll = (INTRADAY && INTRADAY.points || []).filter(p => isNum(p.close));
  // gr：加權當天K線點不足也不空白（Chia 19:02 截圖：線上僅 13:00 一點，
  // 原前端要求 >=2 點整圖空白）。1 點也畫：首點 open 為當日真實開盤，
  // 補 09:00 起點；盤後官方收盤（MARKET 加權值，日期相符）補 13:30 收盤點。
  // 中間缺點不推估，圖下明講點不足。0 點時以昨收→官方收盤畫，不空白。
  let sparseNote = "";
  const _mktIdx = ((MARKET && MARKET.indices) || []).find(x => String(x.name || "").includes("加權"));
  const _series = ((MARKET && MARKET.taiexSeries) || []).filter(x => isNum(x.close));
  const _mktDate = _series.length ? _series.at(-1).date : "";
  if (INTRADAY && INTRADAY.date && ptsAll.length && ptsAll[0].t > "09:00" && isNum(ptsAll[0].open)) {
    ptsAll = [{t: "09:00", open: ptsAll[0].open, high: ptsAll[0].open,
               low: ptsAll[0].open, close: ptsAll[0].open}, ...ptsAll];
  }
  if (INTRADAY && _mktIdx && isNum(_mktIdx.value) && _mktDate === INTRADAY.date &&
      (!ptsAll.length || ptsAll.at(-1).t < "13:30") &&
      (!ptsAll.length || Math.abs(ptsAll.at(-1).close - _mktIdx.value) > 0.005)) {
    // gu：合成收盤點 open=close 畫十字星蠟燭，不把整段漲跌塞成巨大實體
    ptsAll = [...ptsAll, {t: "13:30", open: _mktIdx.value, high: _mktIdx.value,
                           low: _mktIdx.value, close: _mktIdx.value}];
  }
  if (!ptsAll.length && _mktIdx && isNum(_mktIdx.value) && isNum(_mktIdx.change)) {
    const _pc = _mktIdx.value - _mktIdx.change;
    if (!INTRADAY) INTRADAY = {date: _mktDate, prevClose: _pc, points: []};
    ptsAll = [{t: "09:00", open: _pc, high: _pc, low: _pc, close: _pc},
              {t: "13:30", open: _mktIdx.value, high: _mktIdx.value,
               low: _mktIdx.value, close: _mktIdx.value}];
  }
  if (ptsAll.length && ptsAll.length < 54)
    sparseNote = `；分時點不足（取得 ${ptsAll.length}/54 根），缺口留空不推估`;
  const _iv = chartView("intraday", ptsAll.length, ptsAll.length);
  const pts = ptsAll.slice(Math.max(0, ptsAll.length - _iv.endOffset - _iv.count),
                           ptsAll.length - _iv.endOffset);
  if (pts.length < 1 || !INTRADAY || !INTRADAY.date) {
    $("#intraday-hint").textContent = "當天K線資料累積中（盤中每 5 分鐘自動更新）。";
    return;
  }
  const prev = isNum(INTRADAY.prevClose) ? INTRADAY.prevClose : pts[0].close;
  $("#intraday-date").textContent = INTRADAY.date + "（5 分鐘K線）";
  const W = cv.width, H = cv.height, L = 56, R = W - 76, T = 16, B = H - 34;
  const _mins0 = t => { const [a,b] = t.split(":").map(Number); return a*60+b; };
  const ohlc = pts.map((p, i) => {
    // gu：真K線蠟燭（Chia「要K線圖」不要圓點）；與前根間隔>5分鐘的
    // 缺口根 open/high/low 跨未知時段，改十字星（open=close、影線夾
    // 收盤）仍畫蠟燭，不畫巨大實體、不推估。官方回補齊全時全為真OHLC。
    const gap = i > 0 && _mins0(p.t) - _mins0(pts[i-1].t) > 5;
    if (gap) return {t: p.t, o: p.close, h: p.close, l: p.close, c: p.close};
    const o = isNum(p.open) ? p.open : (i ? pts[i-1].close : p.close);
    return {t: p.t, o, h: isNum(p.high) ? Math.max(p.high, o, p.close) : Math.max(o, p.close),
            l: isNum(p.low) ? Math.min(p.low, o, p.close) : Math.min(o, p.close), c: p.close};
  });
  let hi = Math.max(prev, ...ohlc.map(p => p.h)), lo = Math.min(prev, ...ohlc.map(p => p.l));
  const pad = (hi - lo) * .08 || 1; hi += pad; lo -= pad;
  const mins = _mins0;
  // gu：固定 09:00–13:30 連續軸（54格），燭寬固定，缺口留空
  const _t0 = 540, _t1 = 810;
  const X = t => L + (mins(t) - _t0) / (_t1 - _t0) * (R - L);
  const Y = v => T + (hi - v) / (hi - lo) * (B - T);
  const bw = Math.max(2, Math.min(14, (R - L) / 54 * .68));
  const infoHTML = i => { const p = ohlc[i], chg = p.c - prev;
    return `<b>${INTRADAY.date} ${p.t}</b>　加權 <b class="${cls(chg)}">${fmt(p.c)}</b> ` +
      `<span class="${cls(chg)}">${signed(chg)}（${signed(prev ? chg/prev*100 : 0)}%）</span>` +
      `　開 ${fmt(p.o)}　高 ${fmt(p.h)}　低 ${fmt(p.l)}　昨收 ${fmt(prev)}`; };
  function paint(hover) {
    const P = chartPalette();
    const ctx = cv.getContext("2d");
    ctx.clearRect(0,0,W,H); ctx.fillStyle = P.bg; ctx.fillRect(0,0,W,H);
    ctx.font = "12px sans-serif"; ctx.strokeStyle = P.grid; ctx.fillStyle = P.text; ctx.lineWidth = 1;
    for (let g = 0; g <= 4; g++) { const v = lo + (hi-lo)*g/4, y = Y(v);
      ctx.beginPath(); ctx.moveTo(L,y); ctx.lineTo(R,y); ctx.stroke();
      ctx.fillText(fmt(v,0), R+8, y+4); }
    ctx.strokeStyle = P.cross; ctx.setLineDash([5,5]);
    ctx.beginPath(); ctx.moveTo(L,Y(prev)); ctx.lineTo(R,Y(prev)); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = P.text; ctx.fillText("昨收 " + fmt(prev,0), L+4, Y(prev)-5);
    // 5分鐘K線實體＋影線（紅漲綠跌）
    ohlc.forEach(p => { const col = p.c >= p.o ? P.up : P.down;
      ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(X(p.t), Y(p.h)); ctx.lineTo(X(p.t), Y(p.l)); ctx.stroke();
      const y1 = Y(Math.max(p.o, p.c)), y2 = Y(Math.min(p.o, p.c));
      ctx.fillRect(X(p.t) - bw/2, y1, bw, Math.max(2, y2 - y1)); });
    // 最新價線
    const lastP = ohlc.at(-1), lcol = lastP.c >= prev ? P.up : P.down;
    ctx.strokeStyle = lcol; ctx.setLineDash([2,4]); ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(L, Y(lastP.c)); ctx.lineTo(R, Y(lastP.c)); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = P.text;
    ["09:00","10:00","11:00","12:00","13:00","13:30"].filter(t => mins(t) >= _t0 && mins(t) <= _t1).forEach(t =>
      ctx.fillText(t, Math.min(R-34, Math.max(L, X(t)-14)), H-10));
    if (hover >= 0 && ohlc[hover]) { const hx = X(ohlc[hover].t), hy = Y(ohlc[hover].c);
      ctx.strokeStyle = P.cross; ctx.setLineDash([4,4]); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(hx,T); ctx.lineTo(hx,B); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(L,hy); ctx.lineTo(R,hy); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = P.dot; ctx.beginPath(); ctx.arc(hx,hy,4.5,0,Math.PI*2); ctx.fill();
      ctx.strokeStyle = P.dotStroke; ctx.lineWidth = 1.6; ctx.stroke(); }
  }
  paint(-1);
  $("#intraday-info").innerHTML = infoHTML(ohlc.length-1);
  const delay = isNum(INTRADAY.delayMinutes) ? `行情延遲約 ${INTRADAY.delayMinutes} 分鐘` : "行情約延遲 15-20 分鐘";
  $("#intraday-hint").textContent =
    `${INTRADAY.date} 當天5分鐘K線，最後更新 ${INTRADAY.updatedAt || ""}（盤中每 5 分鐘自動更新，${delay}；滑鼠移到圖上看當時）${sparseNote}`;
  INTRADAY_STATE = {
    points: ohlc.map((p,i) => ({x: X(p.t), y: Y(p.c),
      html: `<div class="tip-date">${INTRADAY.date} ${p.t}</div>` + infoHTML(i).replace(/^<b>[^<]*<\/b>　/, "")})),
    redraw: i => { paint(i); $("#intraday-info").innerHTML = infoHTML(i >= 0 ? i : ohlc.length-1); }
  };
  attachChartHover(cv, $("#intraday-tip"), () => INTRADAY_STATE);
  attachChartZoom(cv, "intraday", () => (INTRADAY && INTRADAY.points || []).filter(p => isNum(p.close)).length,
    () => (INTRADAY && INTRADAY.points || []).length, () => renderIntraday());
  updateDigestTaiexChart();
}

/* ===== 台指期：即時5分鐘K（日盤/夜盤，前端每30秒刷新）＋歷史日K均線 ===== */
let TXF = null, TXF_HIST = null, TXF_INTRADAY_STATE = null, txfTimer = null, txfDays = 260;
async function fetchTxfLive() {
  // 期交所即時行情由排程寫入 data/txf_intraday.json（官方來源）；
  // 前端每 30 秒讀檔，時間以檔案時間戳為準。
  return null;
}
async function loadTxf() {
  try { const r=await fetch("data/txf_history.json?_="+Date.now(),{cache:"no-store"});
    if (r.ok) TXF_HIST=await r.json(); } catch(e) {}
  let fileData=null;
  try { const r=await fetch("data/txf_intraday.json?_="+Date.now(),{cache:"no-store"});
    fileData=r.ok?await r.json():null; } catch(e) {}
  const live=await fetchTxfLive();
  const stamp=d=>d&&d.points&&d.points.length?d.date+" "+d.session+" "+d.points.at(-1).t:"";
  TXF=live&&stamp(live)>=stamp(fileData)?live:(fileData||live||TXF);
  renderTxf(); renderTxfHistory(); renderPreopenTxf();
  if (!txfTimer) txfTimer=setInterval(loadTxf,30000);
}
function renderTxf() {
  const cv=$("#txf-chart"); if(!cv) return;
  const ptsAll=(TXF&&TXF.points||[]).filter(p=>isNum(p.close));
  const _xv=chartView("txf-intraday",ptsAll.length,ptsAll.length);
  const pts=ptsAll.slice(Math.max(0,ptsAll.length-_xv.endOffset-_xv.count),ptsAll.length-_xv.endOffset);
  if (pts.length<2){ $("#txf-hint").textContent="台指期即時資料累積中（日盤 08:45–13:45、夜盤 15:00–05:00，每 5 分鐘自動更新）。"; return; }
  const prev=isNum(TXF.prevClose)?TXF.prevClose:pts[0].close;
  $("#txf-date").textContent=`${TXF.date} ${TXF.session||""}（5 分鐘K線）`;
  const W=cv.width,H=cv.height,L=56,R=W-76,T=16,B=H-34;
  const ohlc=pts.map((p,i)=>{const o=isNum(p.open)?p.open:(i?pts[i-1].close:p.close);
    return {t:p.t,o,h:isNum(p.high)?Math.max(p.high,o,p.close):Math.max(o,p.close),
      l:isNum(p.low)?Math.min(p.low,o,p.close):Math.min(o,p.close),c:p.close,vol:p.volume};});
  let hi=Math.max(prev,...ohlc.map(p=>p.h)),lo=Math.min(prev,...ohlc.map(p=>p.l));
  const pad=(hi-lo)*.08||1; hi+=pad; lo-=pad;
  // 連續5分鐘時間軸（gs）：依盤別起訖排格，缺的bucket留空，
  // 不再把稀疏點等距攤滿全圖變成四根巨大蠟燭（Chia 12/28夜盤截圖）。
  const night=(TXF.session||"").includes("夜");
  const mins=t=>{const m=+t.slice(0,2)*60+ +t.slice(3,5);return night&&m<300?m+1440:m;};
  const sessStart=night?900:525;
  const firstMin=mins(ohlc[0].t), lastMin=mins(ohlc.at(-1).t);
  const axisStart=pts.length<ptsAll.length?firstMin:sessStart;
  const slots=Math.max(1,Math.round((lastMin-axisStart)/5)+1);
  const slotOf=p=>Math.round((mins(p.t)-axisStart)/5);
  ohlc.forEach((p,i)=>{p.slot=slotOf(p);
    p.gap=i===0?p.slot>0:(p.slot-ohlc[i-1].slot)>1;});
  const X=i=>L+(ohlc[i].slot+.5)/slots*(R-L), Y=v=>T+(hi-v)/(hi-lo)*(B-T);
  const bw=Math.max(2,Math.min(14,(R-L)/slots*.68));
  const infoHTML=i=>{const p=ohlc[i],chg=p.c-prev;
    return `<b>${TXF.date} ${TXF.session||""} ${p.t}</b>　台指期 <b class="${cls(chg)}">${fmt(p.c,0)}</b> `+
      `<span class="${cls(chg)}">${signed(chg,0)}（${signed(prev?chg/prev*100:0)}%）</span>`+
      `　開 ${fmt(p.o,0)}　高 ${fmt(p.h,0)}　低 ${fmt(p.l,0)}　參考 ${fmt(prev,0)}`+
      (isNum(p.vol)&&p.vol?`　量 ${fmtInt(p.vol)}口`:"");};
  function paint(hover){
    const P=chartPalette(),ctx=cv.getContext("2d");
    ctx.clearRect(0,0,W,H); ctx.fillStyle=P.bg; ctx.fillRect(0,0,W,H);
    ctx.font="12px sans-serif"; ctx.strokeStyle=P.grid; ctx.fillStyle=P.text; ctx.lineWidth=1;
    for(let g=0;g<=4;g++){const v=lo+(hi-lo)*g/4,y=Y(v);
      ctx.beginPath();ctx.moveTo(L,y);ctx.lineTo(R,y);ctx.stroke();ctx.fillText(fmt(v,0),R+8,y+4);}
    ctx.strokeStyle=P.cross;ctx.setLineDash([5,5]);
    ctx.beginPath();ctx.moveTo(L,Y(prev));ctx.lineTo(R,Y(prev));ctx.stroke();ctx.setLineDash([]);
    ctx.fillStyle=P.text;ctx.fillText("參考 "+fmt(prev,0),L+4,Y(prev)-5);
    // 真5分K（Chia 12/30「這不是5分k線」）：一律畫OHLC K棒（紅漲綠跌、
    // 影線），缺口留空不推估，但不用圓點/虛線冒充K線。
    ohlc.forEach((p,i)=>{const col=p.c>=p.o?P.up:P.down;
      ctx.strokeStyle=col;ctx.fillStyle=col;ctx.lineWidth=1.2;
      ctx.beginPath();ctx.moveTo(X(i),Y(p.h));ctx.lineTo(X(i),Y(p.l));ctx.stroke();
      const y1=Y(Math.max(p.o,p.c)),y2=Y(Math.min(p.o,p.c));
      ctx.fillRect(X(i)-bw/2,y1,bw,Math.max(2,y2-y1));});
    const lastP=ohlc.at(-1);
    ctx.strokeStyle=lastP.c>=prev?P.up:P.down;ctx.setLineDash([2,4]);ctx.lineWidth=1;
    ctx.beginPath();ctx.moveTo(L,Y(lastP.c));ctx.lineTo(R,Y(lastP.c));ctx.stroke();ctx.setLineDash([]);
    ctx.fillStyle=P.text;
    const stepSlots=slots>96?24:12; // 時間標籤每1~2小時一格（依連續軸）
    for(let sl=0;sl<slots;sl+=stepSlots){const m=(axisStart+sl*5)%1440;
      const lab=String(Math.floor(m/60)).padStart(2,"0")+":"+String(m%60).padStart(2,"0");
      ctx.fillText(lab,Math.min(R-34,L+(sl+.5)/slots*(R-L)-14),H-10);}
    if(hover>=0&&ohlc[hover]){const hx=X(hover),hy=Y(ohlc[hover].c);
      ctx.strokeStyle=P.cross;ctx.setLineDash([4,4]);ctx.lineWidth=1;
      ctx.beginPath();ctx.moveTo(hx,T);ctx.lineTo(hx,B);ctx.stroke();
      ctx.beginPath();ctx.moveTo(L,hy);ctx.lineTo(R,hy);ctx.stroke();ctx.setLineDash([]);
      ctx.fillStyle=P.dot;ctx.beginPath();ctx.arc(hx,hy,4.5,0,Math.PI*2);ctx.fill();
      ctx.strokeStyle=P.dotStroke;ctx.lineWidth=1.6;ctx.stroke();}
  }
  paint(-1);
  $("#txf-info").innerHTML=infoHTML(ohlc.length-1);
  const delay=isNum(TXF.delayMinutes)?`行情延遲約 ${TXF.delayMinutes} 分鐘`:"行情延遲以更新時間為準";
  const sparse=ohlc.length<slots*.6?`；分時點不足（取得 ${ohlc.length}/${slots} 根），缺口留空不推估`:"";
  $("#txf-hint").textContent=`${TXF.date} ${TXF.session||""} 5分鐘K線，最後更新 ${TXF.updatedAt||""}（每 5 分鐘自動更新，${delay}；滑鼠移到圖上看當時）${sparse}`;
  TXF_INTRADAY_STATE={points:ohlc.map((p,i)=>({x:X(i),y:Y(p.c),
      html:`<div class="tip-date">${TXF.date} ${p.t}</div>`+infoHTML(i).replace(/^<b>[^<]*<\/b>　/,"")})),
    redraw:i=>{paint(i);$("#txf-info").innerHTML=infoHTML(i>=0?i:ohlc.length-1);}};
  attachChartHover(cv,$("#txf-tip"),()=>TXF_INTRADAY_STATE);
  attachChartZoom(cv,"txf-intraday",()=>(TXF&&TXF.points||[]).filter(p=>isNum(p.close)).length,
    ()=>(TXF&&TXF.points||[]).length,()=>renderTxf());
}
function renderTxfHistory() {
  const cv=$("#txf-hist-chart"); if(!cv) return;
  const rows=((TXF_HIST&&TXF_HIST.rows)||[]).filter(p=>isNum(p.close)).map(p=>({
    d:p.date,o:isNum(p.open)?p.open:null,h:isNum(p.high)?p.high:p.close,
    l:isNum(p.low)?p.low:p.close,c:p.close,vol:isNum(p.volume)?p.volume:null}));
  if (rows.length<2){ $("#txf-hist-hint").textContent="台指期歷史資料累積中（每日自動更新）。"; return; }
  const fit=(typeof FS_KIND!=="undefined"&&FS_KIND==="txf"&&cv)
    ?{w:cv.clientWidth,h:cv.clientHeight}:null;
  const _hv=chartView("txf",rows.length,txfDays); txfDays=_hv.count;
  TXF_STATE=drawProChart(cv,rows,_hv.count,
    {profile:false,infoEl:$("#txf-hist-info"),legendEl:$("#txf-legend"),indEl:$("#txf-ind"),trendKey:"txf",fit,endOffset:_hv.endOffset});
  attachChartHover(cv,$("#txf-hist-tip"),()=>TXF_STATE);
  attachChartZoom(cv,"txf",()=>((TXF_HIST&&TXF_HIST.rows)||[]).filter(p=>isNum(p.close)).length,()=>txfDays,()=>renderTxfHistory());
  attachTrendDraw(cv,"txf"); refreshTrendUI("txf");
  const last=(TXF_HIST.rows||[]).at(-1);
  $("#txf-hist-hint").textContent=`${rows[0].d} ～ ${rows.at(-1).d}，共 ${rows.length} 個交易日，近月合約 ${last&&last.contract||""}（滑鼠移到圖上看當天，均線可點選顯示/隱藏）`;
}

let taiexDays = 260;
function renderOverview() {
  if (!MARKET) return;
  $("#index-cards").innerHTML = indexCardsHtml();
  if (!drawTaiexHistory()) {
    $("#taiex-hint").textContent = "歷史資料累積中（每日更新會逐日補齊）。";
  }
  const flows = MARKET.institutional || [];
  const maxAbs = Math.max(1, ...flows.map(f => Math.abs(f.amount || 0)));
  $("#inst-flow").innerHTML = flows.map(f => {
    const w = Math.abs(f.amount || 0) / maxAbs * 50;
    const left = f.amount >= 0 ? 50 : 50 - w;
    const color = f.amount >= 0 ? "var(--up)" : "var(--down)";
    return `<div class="flow-row"><span class="name">${f.name}</span>
      <div class="flow-bar-wrap"><div class="flow-bar"
        style="left:${left}%;width:${w}%;background:${color}"></div></div>
      <span class="amt ${cls(f.amount)}">${signed(f.amount, 1)} 億</span></div>`;
  }).join("") + (flows.length && MARKET.institutionalDate
    ? `<p class="hint">資料日期 ${MARKET.institutionalDate}` +
      (META.dataDate && MARKET.institutionalDate < META.dataDate
        ? `・今日（${META.dataDate}）法人尚未公布，公布後自動更新` : "") + `</p>` : "")
    || '<p class="hint">尚無資料</p>';
  const b = MARKET.breadth || {};
  const total = (b.up || 0) + (b.flat || 0) + (b.down || 0) || 1;
  $("#breadth").innerHTML = `<div class="breadth-bar">
    <div style="flex:${(b.up || 0) / total};background:#be123c">上漲 ${fmtInt(b.up)}</div>
    <div style="flex:${(b.flat || 0) / total};background:#475569">平盤 ${fmtInt(b.flat)}</div>
    <div style="flex:${(b.down || 0) / total};background:#15803d">下跌 ${fmtInt(b.down)}</div>
  </div>
  <p class="hint">漲停 ${fmtInt(b.limitUp)} 檔・跌停 ${fmtInt(b.limitDown)} 檔</p>`;
  const heat = (MARKET.industries || []).slice().sort((a, b2) => b2.turnoverValue - a.turnoverValue);
  const heatTotal = heat.reduce((t, h) => t + (h.turnoverValue || 0), 0) || 1;
  $("#heatmap").innerHTML = heat.map(h => {
    const pct = h.changePct || 0;
    const intensity = Math.min(1, Math.abs(pct) / 4);
    const bg = pct >= 0
      ? `rgba(190,18,60,${.35 + intensity * .6})`
      : `rgba(21,128,61,${.35 + intensity * .6})`;
    const basis = Math.max(11, (h.turnoverValue || 0) / heatTotal * 100 * 2.2);
    return `<button type="button" class="heat-cell${h.name === selectedIndustry ? " selected" : ""}"
      data-industry="${esc(h.name)}" title="點看${esc(h.name)}公司列表"
      style="background:${bg};flex:${basis} 1 ${basis}%">
      <span class="ind">${esc(h.name)}</span>
      <span class="pct">${signed(pct)}%・成交 ${fmt(h.turnoverValue, 0)} 億</span></button>`;
  }).join("");
  $$("#heatmap .heat-cell").forEach(cell => cell.addEventListener("click", () => {
    selectedIndustry = selectedIndustry === cell.dataset.industry
      ? null : cell.dataset.industry;
    renderOverview();
    if (selectedIndustry) {
      const box = $("#industry-stocks");
      if (box) box.scrollIntoView({behavior: "smooth", block: "nearest"});
    }
  }));
  renderIndustryStocks();
}

/* 點產業熱力圖 → 該產業公司列表（股價/漲跌/成交值，可點進個股頁） */
let selectedIndustry = null;
let industrySort = "turnoverValue";
let industrySortDir = -1; // -1 由大到小、1 由小到大
function renderIndustryStocks() {
  const box = $("#industry-stocks");
  if (!box) return;
  if (!selectedIndustry) { box.innerHTML = ""; return; }
  const rows = STOCKS.filter(s => s.industry === selectedIndustry)
    .slice().sort((a, b2) => {
      const va = a[industrySort], vb = b2[industrySort];
      if (typeof va === "string" || typeof vb === "string")
        return industrySortDir * String(va ?? "").localeCompare(String(vb ?? ""), "zh-Hant");
      if (!isNum(va) && !isNum(vb)) return 0;
      if (!isNum(va)) return 1;
      if (!isNum(vb)) return -1;
      return industrySortDir * (va - vb);
    });
  const indTh = (key, label) =>
    `<th class="industry-sort-th" data-industry-sort="${key}" title="點欄位標題排序">${label}` +
    (industrySort === key ? (industrySortDir < 0 ? " ▼" : " ▲") : "") + "</th>";
  // hx：產業公司列表漲幅接即時價（盤中現價 vs 昨收），不用昨日收盤漲幅冒充今日
  const indPct = s => liveChangePctOf(s);
  const up = rows.filter(s => isNum(indPct(s)) && indPct(s) > 0).length;
  const down = rows.filter(s => isNum(indPct(s)) && indPct(s) < 0).length;
  box.innerHTML = `
    <div class="industry-stocks-head">
      <h4>${esc(selectedIndustry)}公司列表
        <span class="hint">${rows.length} 檔・上漲 ${up}・下跌 ${down}（點公司名稱看K線與大戶持股）</span></h4>
      <label class="hint">排序（也可點欄位標題）
        <select id="industry-sort">
          <option value="turnoverValue"${industrySort === "turnoverValue" ? " selected" : ""}>成交值</option>
          <option value="changePct"${industrySort === "changePct" ? " selected" : ""}>漲跌幅</option>
          <option value="close"${industrySort === "close" ? " selected" : ""}>股價</option>
          <option value="volume"${industrySort === "volume" ? " selected" : ""}>成交量</option>
          <option value="code"${industrySort === "code" ? " selected" : ""}>代號</option>
          <option value="name"${industrySort === "name" ? " selected" : ""}>公司名稱</option>
        </select></label>
      <button type="button" id="industry-close">收起</button>
    </div>
    ${rows.length ? `<div class="table-wrap"><table class="industry-table">
      <thead><tr>${indTh("code", "代號")}${indTh("name", "公司名稱")}${indTh("close", "股價")}${indTh("changePct", "漲跌幅%")}
      ${indTh("turnoverValue", "成交值（億）")}${indTh("volume", "成交量（張）")}</tr></thead>
      <tbody>${rows.map(s => `<tr>
        <td><button class="stock-link" data-stock="${esc(s.code)}">${esc(s.code)}</button></td>
        <td><button class="stock-link" data-stock="${esc(s.code)}" title="看K線與大戶持股">${esc(s.name)}</button></td>
        <td data-live-close="${esc(s.code)}">${fmt(livePriceOf(s))}</td>
        <td data-live-chg="${esc(s.code)}">${pctHtml(liveChangePctOf(s))}</td>
        <td>${fmt(s.turnoverValue, 1)}</td>
        <td>${fmtInt(s.volume)}</td></tr>`).join("")}</tbody></table></div>`
      : '<p class="hint">此產業目前沒有對應公司資料。</p>'}`;
  $("#industry-sort").addEventListener("change", e => {
    industrySort = e.target.value;
    industrySortDir = (industrySort === "code" || industrySort === "name") ? 1 : -1;
    renderIndustryStocks();
  });
  $$("#industry-stocks .industry-sort-th").forEach(th =>
    th.addEventListener("click", () => {
      if (industrySort === th.dataset.industrySort) industrySortDir = -industrySortDir;
      else {
        industrySort = th.dataset.industrySort;
        industrySortDir = (industrySort === "code" || industrySort === "name") ? 1 : -1;
      }
      renderIndustryStocks();
    }));
  $("#industry-close").addEventListener("click", () => {
    selectedIndustry = null;
    renderOverview();
  });
}


/* ===== 概念/題材標籤（Chia 2026-12-25 華城1519截圖）：分類不同同業不同，
   個股頁顯示概念標籤、點標籤切換該概念成分股同業表；選股器可依概念篩選。
   資料用站內既有概念分類（本站自訂歸類），不冒充外部指標。 ===== */
function conceptMembersOf(c){ return astroConceptMembers(c); }
function conceptsOfStock(s){
  if(!s || isEtfStock(s)) return [];
  return ASTRO_CONCEPTS.filter(c=>c[3].length && c[3].some(k=>s.name.includes(k)))
    .map(c=>({cat:c[0],name:c[1],members:conceptMembersOf(c)}))
    .filter(c=>c.members.some(x=>x.code===s.code));
}
function conceptTagsHtml(s){
  if(isEtfStock(s)) return "";
  const cs=conceptsOfStock(s);
  const tags=cs.map(c=>`<button type="button" class="concept-tag" data-concept-tag="${esc(c.name)}" title="看${esc(c.name)}成分股同業"><span>概念</span>${esc(c.name)} <small>${c.members.length}檔</small></button>`).join("");
  const ind=s.industry?`<button type="button" class="concept-tag topic" data-industry-tag="${esc(s.industry)}" title="看${esc(s.industry)}同業"><span>題材</span>${esc(s.industry)}</button>`:"";
  if(!tags && !ind) return "";
  return `<div class="concept-tags">${tags}${ind}<span class="hint">點標籤看該分類同業，可切換比較</span></div>`;
}
function showConceptPeers(title, members, selfCode, switchers){
  let box=document.getElementById("concept-peer-modal");
  if(!box){box=document.createElement("div");box.id="concept-peer-modal";document.body.appendChild(box);}
  const rows=[...(members||[])].sort((a,b)=>(b.turnoverValue||0)-(a.turnoverValue||0));
  const turn=rows.reduce((a,x)=>a+(x.turnoverValue||0),0);
  const wchg=turn?rows.reduce((a,x)=>a+(x.turnoverValue||0)*(x.changePct||0),0)/turn:null;
  box.innerHTML=`<div class="astro-modal-backdrop" data-close-concept></div>
   <div class="astro-modal" role="dialog" aria-label="${esc(title)}同業">
    <div class="astro-modal-head"><div><h3>${esc(title)}・同業成分股</h3>
    <p>共 ${rows.length} 檔｜加權漲跌 <span class="${cls(wchg)}">${isNum(wchg)?signed(wchg)+"%":"—"}</span>｜成交值 ${fmt(turn,2)} 億（本站自訂歸類，依成交值排序，點個股開啟）</p>
    ${switchers&&switchers.length?`<p class="sub-concepts">切換分類：${switchers.map((c,i)=>`<button type="button" class="astro-btn sub-chip${c.name===title?" active":""}" data-concept-switch="${i}">${esc(c.name)} <small>${c.members.length}</small></button>`).join("")}</p>`:""}
    </div><button type="button" class="astro-btn" data-close-concept>× 關閉</button></div>
    <div class="table-wrap astro-modal-table"><table class="astro-table"><thead><tr>
    <th>代號</th><th>名稱</th><th>收盤</th><th>漲跌%</th><th>成交量（張）</th><th>成交值（億）</th><th>主力（張）</th><th>家數差</th></tr></thead><tbody>
    ${rows.map(x=>`<tr data-concept-stock="${esc(x.code)}" style="cursor:pointer" class="${x.code===selfCode?"peer-self":""}">
      <td class="as-code">${esc(x.code)}</td><td><b>${esc(x.name)}</b>${x.code===selfCode?"（本檔）":""}</td>
      <td>${fmt(x.close)}</td><td class="${x.changePct>=9.5?"as-limit-cell":cls(x.changePct)}">${isNum(x.changePct)?signed(x.changePct)+"%":"—"}</td>
      <td>${fmtInt(x.volume)}</td><td>${fmt(x.turnoverValue,2)}</td>
      <td class="${cls(x.brokerMainNet)}">${isNum(x.brokerMainNet)?signed(x.brokerMainNet,0):"—"}</td>
      <td class="${cls(x.brokerBuySellDiff)}">${isNum(x.brokerBuySellDiff)?signed(x.brokerBuySellDiff,0):"—"}</td></tr>`).join("")}
    </tbody></table></div></div>`;
  box.hidden=false;
  box.querySelectorAll("[data-close-concept]").forEach(b=>b.onclick=()=>{box.hidden=true;});
  box.querySelectorAll("[data-concept-stock]").forEach(r=>r.onclick=()=>{box.hidden=true;openStock(r.dataset.conceptStock);});
  box.querySelectorAll("[data-concept-switch]").forEach(b=>b.onclick=()=>{
    const c=switchers[+b.dataset.conceptSwitch];
    showConceptPeers(c.name,c.members,selfCode,switchers);});
}
function bindConceptTags(s){
  const head=$("#detail-head"); if(!head) return;
  const switchers=conceptsOfStock(s).map(c=>({name:c.name,members:c.members}));
  if(s.industry) switchers.push({name:s.industry,members:STOCKS.filter(x=>!isEtfStock(x)&&x.industry===s.industry&&isNum(x.changePct))});
  head.querySelectorAll("[data-concept-tag]").forEach(b=>b.onclick=()=>{
    const c=switchers.find(x=>x.name===b.dataset.conceptTag);
    if(c) showConceptPeers(c.name,c.members,s.code,switchers);});
  head.querySelectorAll("[data-industry-tag]").forEach(b=>b.onclick=()=>{
    const c=switchers.find(x=>x.name===b.dataset.industryTag);
    if(c) showConceptPeers(c.name,c.members,s.code,switchers);});
}

function relatedPeersOf(s){ /* 相關公司依概念優先（華城→重電士電/中興電/亞力），無概念才產業大類 */
  const cs=conceptsOfStock(s);
  if(cs.length){
    const score=new Map();
    cs.forEach(c=>c.members.forEach(x=>{ if(x.code!==s.code) score.set(x.code,(score.get(x.code)||0)+1); }));
    const byCode=new Map(STOCKS.map(x=>[x.code,x]));
    return [...score.entries()].map(([code,n])=>({x:byCode.get(code),n})).filter(o=>o.x)
      .sort((a,b)=>b.n-a.n||(b.x.turnoverValue||0)-(a.x.turnoverValue||0)).map(o=>o.x);
  }
  return STOCKS.filter(x=>x.industry&&x.industry===s.industry&&x.code!==s.code)
    .sort((a,b)=>(b.turnoverValue||0)-(a.turnoverValue||0));
}
function peerBasisLabel(s){
  const cs=conceptsOfStock(s);
  return cs.length?cs.map(c=>c.name).join("／"):(s.industry||"");
}
let SCREEN_CONCEPT="";
function renderConceptFilter(){
  const sel=$("#concept-filter"); if(!sel) return;
  const cur=SCREEN_CONCEPT;
  const opts=ASTRO_CONCEPTS.filter(c=>c[3].length).map(c=>({name:c[1],cat:c[0],n:conceptMembersOf(c).length}))
    .filter(c=>c.n).sort((a,b)=>a.cat.localeCompare(b.cat,"zh-Hant")||a.name.localeCompare(b.name,"zh-Hant"));
  sel.innerHTML=`<option value="">全部概念（不篩選）</option>`+opts.map(c=>
    `<option value="${esc(c.name)}">${esc(c.cat)}／${esc(c.name)}（${c.n}檔）</option>`).join("");
  sel.value=cur;
  sel.onchange=()=>{SCREEN_CONCEPT=sel.value;
    if(lastScreen) runScreen(lastScreen.label);
    else if(SCREEN_CONCEPT) runScreen("概念："+SCREEN_CONCEPT);};
}

/* ================= 選股器 ================= */
let PRESET_RULES_SHOWN = new Set();
try { PRESET_RULES_SHOWN = new Set(JSON.parse(localStorage.getItem("tidebot-preset-rules-shown-v2") || "[]")); } catch (e) {}
function savePresetRulesHidden() {
  try { localStorage.setItem("tidebot-preset-rules-shown-v2", JSON.stringify([...PRESET_RULES_SHOWN])); } catch (e) {}
}
function renderPresets() {
  $("#preset-list").innerHTML = PRESETS.map((p, i) => {
    const hidden = !PRESET_RULES_SHOWN.has(p.name);
    return `
    <div class="preset${hidden ? " rules-hidden" : ""}" data-preset-card="${i}">
      <div class="preset-card-head">
        <button class="preset-apply" type="button" data-preset="${i}" title="一鍵套用「${p.name}」"><span class="pname">${p.name}</span></button>
        <button class="preset-toggle" type="button" data-preset-toggle="${i}" aria-expanded="${!hidden}">${hidden ? "顯示條件 ▾" : "隱藏條件 ▴"}</button>
      </div>
      <div class="prules-wrap"${hidden ? " hidden" : ""}>
      ${Array.isArray(p.rules)
        ? `<ul class="prules">${p.rules.map(r => `<li>${r}</li>`).join("")}</ul>`
        : `<div class="prules">${p.rules}</div>`}
      </div>
    </div>`;
  }).join("");
  const applyPreset = i => {
    const preset = PRESETS[i];
    resetCondValues();
    setCheckedConds(preset.conds);
    runScreen(preset.name);
  };
  $$("#preset-list .preset-apply").forEach(btn => btn.addEventListener("click", () =>
    applyPreset(Number(btn.dataset.preset))));
  // 點卡片其他位置（切換鈕除外）也套用，保留原本一鍵手感
  $$("#preset-list .preset").forEach(card => card.addEventListener("click", e => {
    if (e.target.closest(".preset-toggle, .preset-apply")) return;
    applyPreset(Number(card.dataset.presetCard));
  }));
  $$("#preset-list .preset-toggle").forEach(btn => btn.addEventListener("click", e => {
    e.stopPropagation();
    const name = PRESETS[Number(btn.dataset.presetToggle)].name;
    if (PRESET_RULES_SHOWN.has(name)) PRESET_RULES_SHOWN.delete(name);
    else PRESET_RULES_SHOWN.add(name);
    savePresetRulesHidden();
    renderPresets();
  }));
  const allBtn = $("#preset-rules-toggle-all");
  if (allBtn) {
    const allHidden = PRESETS.every(p => !PRESET_RULES_SHOWN.has(p.name));
    allBtn.textContent = allHidden ? "全部顯示條件" : "全部隱藏條件";
    allBtn.onclick = () => {
      PRESET_RULES_SHOWN = allHidden ? new Set(PRESETS.map(p => p.name)) : new Set();
      savePresetRulesHidden();
      renderPresets();
    };
  }
}
let HIDDEN_ACTIVE_CONDS = [];
let COND_GROUPS_COLLAPSED = new Set();
try { COND_GROUPS_COLLAPSED = new Set(JSON.parse(localStorage.getItem("tidebot-cond-groups-collapsed") || "[]")); } catch (e) {}
function saveCondGroupsCollapsed() {
  try { localStorage.setItem("tidebot-cond-groups-collapsed", JSON.stringify([...COND_GROUPS_COLLAPSED])); } catch (e) {}
}
function updateCondGroupBadges() {
  $$("#condition-groups .cond-group").forEach(box => {
    const n = box.querySelectorAll("input[type=checkbox]:checked").length;
    const badge = box.querySelector(".cond-group-badge");
    if (badge) { badge.textContent = n ? `已勾 ${n}` : ""; badge.hidden = !n; }
  });
}
function renderConditions() {
  try { renderConceptFilter(); } catch (e) {}
  const visible = CONDITIONS.filter(c => !c.hidden);
  const groups = [...new Set(visible.map(c => c.group))];
  $("#condition-groups").innerHTML = groups.map(g => `
    <div class="cond-group${COND_GROUPS_COLLAPSED.has(g) ? " collapsed" : ""}" data-cond-group="${g}"><h4><button type="button" class="cond-group-toggle" data-cond-group-toggle="${g}" aria-expanded="${COND_GROUPS_COLLAPSED.has(g) ? "false" : "true"}"><span class="cond-group-arrow">${COND_GROUPS_COLLAPSED.has(g) ? "▸" : "▾"}</span>${g}<span class="cond-group-badge" hidden></span><span class="cond-group-hint">${COND_GROUPS_COLLAPSED.has(g) ? "展開" : "縮起"}</span></button></h4><div class="cond-list">
      ${visible.filter(c => c.group === g).map(c => {
        const label = c.param
          ? c.label.replace("{v}", `<input type="number" inputmode="numeric" class="cond-num" data-cond-num="${c.id}"
              value="${condValue(c)}" step="${c.param.step}"${isNum(c.param.min) ? ` min="${c.param.min}"` : ""}${isNum(c.param.max) ? ` max="${c.param.max}"` : ""} title="可調整數字，改了即依新數字篩選">`)
          : c.label;
        return `<label class="cond"><input type="checkbox" value="${c.id}"> ${label}</label>`;
      }).join("")}
    </div></div>`).join("");
  $$("#condition-groups [data-cond-group-toggle]").forEach(btn => btn.addEventListener("click", () => {
    const g = btn.dataset.condGroupToggle;
    if (COND_GROUPS_COLLAPSED.has(g)) COND_GROUPS_COLLAPSED.delete(g);
    else COND_GROUPS_COLLAPSED.add(g);
    saveCondGroupsCollapsed();
    const box = btn.closest(".cond-group");
    const collapsed = COND_GROUPS_COLLAPSED.has(g);
    box.classList.toggle("collapsed", collapsed);
    btn.setAttribute("aria-expanded", collapsed ? "false" : "true");
    btn.querySelector(".cond-group-arrow").textContent = collapsed ? "▸" : "▾";
    btn.querySelector(".cond-group-hint").textContent = collapsed ? "展開" : "縮起";
  }));
  $$("#condition-groups input[type=checkbox]").forEach(cb => cb.addEventListener("change", () => {
    cb.closest(".cond").classList.toggle("checked", cb.checked);
    updateCondGroupBadges();
  }));
  updateCondGroupBadges();
  $$("#condition-groups .cond-num").forEach(inp => {
    inp.addEventListener("pointerdown", e => e.stopPropagation());
    inp.addEventListener("click", e => e.stopPropagation());
    // gf 修復（Chia 16:17「不能改2」）：舊版 input 事件立刻把值寫回
    // 夾限後數字，手機先刪掉 3 想打 2 時欄位瞬間被填回 3，永遠改不了。
    // 改為輸入中不回寫（可清空重打），有效數字即更新條件；離開欄位才夾限格式化。
    inp.addEventListener("input", () => {
      const c = COND_BY_ID[inp.dataset.condNum];
      if (inp.value === "" || inp.value === "-") return; // 打字中，暫不判定
      const v = Number(inp.value);
      if (!isFinite(v)) return;
      COND_VALUES[c.id] = v;
      COND_VALUES[c.id] = condValue(c);
      try { localStorage.setItem("tidebot-cond-values", JSON.stringify(COND_VALUES)); } catch (e) {}
      const cb = inp.closest(".cond").querySelector("input[type=checkbox]");
      if (cb && cb.checked && lastScreen) runScreen(lastScreen.label);
    });
    inp.addEventListener("change", () => {
      const c = COND_BY_ID[inp.dataset.condNum];
      const v = Number(inp.value);
      COND_VALUES[c.id] = isFinite(v) && inp.value !== "" ? v : c.param.def;
      COND_VALUES[c.id] = condValue(c);
      inp.value = COND_VALUES[c.id];
      try { localStorage.setItem("tidebot-cond-values", JSON.stringify(COND_VALUES)); } catch (e) {}
      const cb = inp.closest(".cond").querySelector("input[type=checkbox]");
      if (cb && cb.checked && lastScreen) runScreen(lastScreen.label);
    });
  });
}
function setCheckedConds(ids) {
  HIDDEN_ACTIVE_CONDS = ids.filter(id => COND_BY_ID[id] && COND_BY_ID[id].hidden);
  $$("#condition-groups input[type=checkbox]").forEach(cb => {
    cb.checked = ids.includes(cb.value);
    cb.closest(".cond").classList.toggle("checked", cb.checked);
  });
  updateCondGroupBadges();
}
function checkedConds() {
  const visible = $$("#condition-groups input[type=checkbox]:checked")
    .map(cb => COND_BY_ID[cb.value]).filter(Boolean);
  const hidden = HIDDEN_ACTIVE_CONDS.map(id => COND_BY_ID[id]).filter(Boolean);
  return [...visible, ...hidden]
    .map(c => ({...c, test: s => c.test(s, condValue(c))}));
}
function resetCondValues() { // 預設策略用原始數字
  COND_VALUES = {};
  try { localStorage.removeItem("tidebot-cond-values"); } catch (e) {}
  $$("#condition-groups .cond-num").forEach(inp => {
    inp.value = COND_BY_ID[inp.dataset.condNum].param.def;
  });
}
$("#btn-screen").addEventListener("click", () => runScreen("自訂條件"));
$("#btn-clear-cond").addEventListener("click", () => {
  setCheckedConds([]); SCREEN_CONCEPT=""; renderConceptFilter(); $("#screen-summary").textContent = "";
  $("#screen-table").innerHTML = ""; lastScreen = null;
});

let lastScreen = null;                 // {rows, label} 供籌碼日報表重排序
let chipSort = {key: "main", dir: -1}; // 預設依主力買超由大到小（同籌碼日報截圖）
let chipOpen = new Set();              // 已展開籌碼白話分析的代號
function runScreen(label) {
  const conds = checkedConds();
  if (!conds.length && !SCREEN_CONCEPT) { $("#screen-summary").textContent = "請先勾選至少一個條件，或選擇概念篩選。"; return; }
  const conceptSet = SCREEN_CONCEPT ? new Set((ASTRO_CONCEPTS.filter(c=>c[1]===SCREEN_CONCEPT)
    .flatMap(c=>conceptMembersOf(c))).map(x=>x.code)) : null;
  const isPreset = PRESETS.some(p => p.name === label);
  const hits = STOCKS.filter(s => conds.every(c => c.test(s))
    && (!conceptSet || conceptSet.has(s.code))
    && !isEtfStock(s)); // 選股器只選個股，ETF 一律不入選（Chia 2026-12-21）
  const tripleCounts = label === "連三買" ? (() => { const c = {};
    hits.forEach(s => c[s.tripleBuyCat] = (c[s.tripleBuyCat] || 0) + 1);
    return `（三方共振 ${c["三方共振"] || 0}／主力＋外資 ${c["主力＋外資"] || 0}／主力＋投信 ${c["主力＋投信"] || 0}）`; })() : "";
  $("#screen-summary").textContent =
    `${label}${tripleCounts}${SCREEN_CONCEPT && !label.includes(SCREEN_CONCEPT) ? "＋概念「"+SCREEN_CONCEPT+"」" : ""}：從 ${STOCKS.length} 檔中篩出 ${hits.length} 檔` +
    (META.dataDate ? `（資料日期 ${META.dataDate}）` : "");
  lastScreen = {rows: hits, label};
  chipSort = label && label.includes("轉折策略")
    ? {key: "diff", dir: 1}
    : label && label.includes("ETF主動出擊")
    ? {key: "etf", dir: -1}
    : label === "營收動能" ? {key: "inst5", dir: -1} : {key: "main", dir: -1};
  chipOpen = new Set(hits.length <= 5 ? hits.map(s => s.code) : []);
  renderChipTable();
}

/* ================= 篩選結果：籌碼日報表格 =================
   欄位：股票名稱/代號、收盤價、漲幅、成交量、主力、家數差、籌碼集中、
   外資、投信、自營商、中實戶、融資、融券、券資比、借券賣。
   主力/家數差自動更新（家數差隔日補齊標日期），
   其餘「—」；中實戶＝主力－外資－投信－自營商（主力有值才算）；
   標籤：大買/大賣＝|買賣超|佔成交量達門檻（主力10%、法人3%）；
   融資激增＝單日增加1,000張以上；融券激增＝增加200張以上且佔量1.5%以上；
   籌碼集中 高度≥30%、中度≥1%。紅漲綠跌。 */
function chipTag(text, tone, filled, short) {
  const inner = short && short !== text
    ? `<span class="tag-full">${text}</span><span class="tag-short">${short}</span>` : text;
  return `<span class="chip-tag ${filled ? "filled-" + tone : tone}">${inner}</span>`;
}
function buySellTag(net, volume, bigRatio) {
  if (!isNum(net)) return '<span class="chip-missing">—</span>';
  const lots = Math.round(net);
  if (lots === 0) return chipTag("中立0張", "flat", false, "0");
  const big = isNum(volume) && volume > 0 && Math.abs(lots) / volume >= bigRatio;
  const word = lots > 0 ? (big ? "大買" : "小買") : (big ? "大賣" : "小賣");
  return chipTag(`${word}${fmtInt(Math.abs(lots))}張`, lots > 0 ? "up" : "down", big,
    `${word}${fmtInt(Math.abs(lots))}`);
}
function inOutTag(net) { // 中實戶：買進X張/賣出-X張/中立0張
  if (!isNum(net)) return '<span class="chip-missing">—</span>';
  const lots = Math.round(net);
  if (lots === 0) return chipTag("中立0張", "flat", false, "0");
  return lots > 0 ? chipTag(`買進${fmtInt(lots)}張`, "up", false, `+${fmtInt(lots)}`)
                  : chipTag(`賣出${fmtInt(lots)}張`, "down", false, `${fmtInt(lots)}`);
}
function changeTag(change, volume, kind) { // 融資/融券/借券賣增減
  if (!isNum(change)) return '<span class="chip-missing">—</span>';
  const lots = Math.round(change);
  if (lots === 0) return chipTag("中立0張", "flat", false, "0");
  const bearish = kind !== "margin"; // 融券/借券增加＝空方（綠）
  const tone = lots > 0 ? (bearish ? "down" : "up") : (bearish ? "up" : "down");
  const surge = kind === "margin" ? lots >= 1000
    : kind === "short" ? lots >= 200 && isNum(volume) && volume > 0 && lots / volume >= 0.015
    : false;
  const word = surge ? "激增" : lots > 0 ? "增加" : "減少";
  return chipTag(`${word}${fmtInt(lots)}張`, tone, surge,
    surge ? `${word}${fmtInt(lots)}` : `${lots > 0 ? "+" : ""}${fmtInt(lots)}`);
}
function concTag(pct) {
  if (!isNum(pct)) return '<span class="chip-missing">—</span>';
  const level = pct >= 30 ? "高度" : pct >= 1 ? "中度" : pct <= -1 ? "賣超" : "低度";
  return chipTag(`${level}${fmt(pct, 2)}%`, pct > 0 ? "up" : pct < 0 ? "down" : "flat",
    false, `${fmt(pct, 1)}%`);
}
function dateSub(d) { // 欄位日期與資料日期不同時標示（如前一日資料）
  return d && META.dataDate && d !== META.dataDate
    ? `<span class="cell-sub">${esc(d.slice(5).replace("-","/"))} 資料</span>` : "";
}
function midHolderOf(s) { // 中實戶＝主力－外資－投信－自營商（必須同日期，禁止跨日相減）
  const tot = instOf(s);
  return isNum(s.brokerMainNet) && isNum(tot)
    && s.brokerDate && s.instDate && s.brokerDate === s.instDate
    ? s.brokerMainNet - tot : null;
}
function chipRowHtml(s, opts = {}) {
  const open = !!opts.open;
  const diffCell = isNum(s.brokerBuySellDiff)
    ? chipTag(`${fmtInt(s.brokerBuySellDiff)}間`,
        s.brokerBuySellDiff < 0 ? "down" : s.brokerBuySellDiff > 0 ? "up" : "flat",
        false, `${fmtInt(s.brokerBuySellDiff)}`) +
      `<span class="cell-sub diff-sub">${s.brokerBuySellDiff < 0 ? "集中" : s.brokerBuySellDiff > 0 ? "分散" : "持平"}` +
      (s.brokerDiffDate ? `・${esc(s.brokerDiffDate)}` : "") + "</span>"
    : '<span class="chip-missing">—</span>';
  return `<tr>
    <td><button class="star ${watchlist.has(s.code) ? "on" : ""}" data-star="${esc(s.code)}"
          title="加入/移除自選股">${watchlist.has(s.code) ? "★" : "☆"}</button>
      <button class="chip-name stock-link" data-stock="${esc(s.code)}" title="看技術面">${esc(s.name)}</button>
      ${opts.analysis ? `<button class="btn-analysis" data-analysis="${esc(s.code)}"
        aria-label="${open ? "收合" : "展開"} ${esc(s.code)} ${esc(s.name)} 籌碼白話分析">${open ? "收合" : "分析"}</button>` : ""}
      <div class="chip-code">${esc(s.code)}${s.industry ? `<span class="chip-industry">・${esc(s.industry)}</span>` : ""}${s.dataAuditIssue ? ` <span class="down" title="${esc(s.dataAuditIssue)}">⚠</span>` : ""}</div>
      ${s.tripleBuyCat ? `<div>${chipTag("連三買・" + s.tripleBuyCat, "up", s.tripleBuyCat === "三方共振")}</div>` : ""}
      ${[["主力", s.mainStreak], ["外資", s.foreignStreak], ["投信", s.trustStreak]]
          .filter(([, n]) => isNum(n) && n >= 2).length
        ? `<div>${[["主力", s.mainStreak], ["外資", s.foreignStreak], ["投信", s.trustStreak]]
            .filter(([, n]) => isNum(n) && n >= 2)
            .map(([who, n]) => chipTag(`${who}連買${n}日`, "up")).join(" ")}</div>` : ""}
      ${opts.showRevHigh ? `<div>${s.revenueNewHigh === true
        ? chipTag("營收創近5年新高", "up", true)
        : s.revenueNewHigh === false ? chipTag("營收未創新高", "flat")
        : chipTag("營收新高資料不足", "flat")}</div>` : ""}</td>
    <td data-live-close="${esc(s.code)}"><strong>${fmt(s.close)}</strong>${dateSub(s.priceDate)}</td>
    <td data-live-chg="${esc(s.code)}"><strong>${pctHtml(s.changePct)}</strong></td>
    <td>${isNum(s.volume) ? chipTag(fmtInt(s.volume) + "張", "flat", false, fmtInt(s.volume)) : '<span class="chip-missing">—</span>'}</td>
    <td>${buySellTag(s.brokerMainNet, s.volume, 0.10)}${dateSub(s.brokerDate)}</td>
    <td>${diffCell}</td>
    <td>${concTag(isNum(s.brokerConcentration) ? s.brokerConcentration : s.chipConcentration)}${dateSub(s.brokerDate)}</td>
    <td>${buySellTag(s.foreignNet, s.volume, 0.03)}${dateSub(s.instDate)}</td>
    <td>${buySellTag(s.trustNet, s.volume, 0.03)}${dateSub(s.instDate)}</td>
    <td>${buySellTag(dealerOf(s), s.volume, 0.03)}${dateSub(s.instDate)}</td>
    <td>${isNum(s.activeEtfBuyLots)
      ? chipTag(`${s.activeEtfBuyLots > 0 ? "買超" : s.activeEtfBuyLots < 0 ? "賣超" : "中立"}${fmtInt(Math.abs(s.activeEtfBuyLots))}張`,
          s.activeEtfBuyLots > 400 ? "up" : s.activeEtfBuyLots > 0 ? "up"
          : s.activeEtfBuyLots < 0 ? "down" : "flat", s.activeEtfBuyLots > 400,
          s.activeEtfBuyLots === 0 ? "0" : `${s.activeEtfBuyLots > 0 ? "+" : "-"}${fmtInt(Math.abs(s.activeEtfBuyLots))}`) +
        ((s.activeEtfDetail || []).length
          ? `<span class="cell-sub">${s.activeEtfDetail.slice(0, 2).map(x =>
              `${esc(x.etf)} ${x.lots > 0 ? "+" : ""}${fmtInt(x.lots)}`).join("・")}</span>` : "") + dateSub(s.activeEtfDate)
      : '<span class="chip-missing">—</span>'}</td>
    <td>${inOutTag(midHolderOf(s))}${dateSub(s.brokerDate)}</td>
    <td>${changeTag(s.marginChange, s.volume, "margin")}${dateSub(s.marginDate)}</td>
    <td>${changeTag(s.shortChange, s.volume, "short")}${dateSub(s.marginDate)}</td>
    <td class="${isNum(s.shortMarginRatio) && s.shortMarginRatio >= 30 ? "down" : ""}">${
      isNum(s.shortMarginRatio) ? fmt(s.shortMarginRatio, 1) + "%" : "—"}</td>
    <td>${changeTag(s.sblNet, s.volume, "sbl")}${dateSub(s.sblDate)}</td>
  </tr>`;
}
function renderChipTable() {
  const box = $("#screen-table");
  if (!box || !lastScreen) return;
  const {rows, label} = lastScreen;
  const sortVal = (s) => ({
    close: s.close, main: s.brokerMainNet, changePct: s.changePct,
    volume: s.volume, foreign: s.foreignNet, trust: s.trustNet,
    dealer: dealerOf(s), diff: s.brokerBuySellDiff,
    conc: isNum(s.brokerConcentration) ? s.brokerConcentration : s.chipConcentration,
    etf: s.activeEtfBuyLots, inst5: s.instNet5d, mid: midHolderOf(s), margin: s.marginChange,
    short: s.shortChange, ratio: s.shortMarginRatio, sbl: s.sblNet,
  })[chipSort.key] ?? s.brokerMainNet;
  const sorted = rows.slice().sort((a, b) => {
    const va = sortVal(a), vb = sortVal(b);
    if (!isNum(va) && !isNum(vb)) return 0;
    if (!isNum(va)) return 1;   // 無主力資料者排最後
    if (!isNum(vb)) return -1;
    return (va - vb) * chipSort.dir;
  });
  const coveredDiff = STOCKS.filter(s => isNum(s.brokerBuySellDiff)).length;
  const coveredMain = STOCKS.filter(s => isNum(s.brokerMainNet)).length;
  const rowsMain = rows.filter(s => isNum(s.brokerMainNet)).length;
  const rowsDiff = rows.filter(s => isNum(s.brokerBuySellDiff)).length;
  // 涵蓋日期以個股實際最新日期為準（逐檔公布時不被舊 meta 日期誤標）
  const latestOf = (key, valKey) => {
    let d = "";
    for (const s of STOCKS) if (isNum(s[valKey]) && s[key] && s[key] > d) d = s[key];
    return d ? `${d}・${STOCKS.filter(s => isNum(s[valKey]) && s[key] === d).length} 檔` : "—";
  };
  const brokerLatest = latestOf("brokerDate", "brokerMainNet").split("・")[0];
  const dateRange = (META.dataDate ? `資料日期 ${esc(META.dataDate)}` : "資料日期 —") +
    (brokerLatest && brokerLatest !== META.dataDate ? `（主力資料 ${esc(brokerLatest)}）` : "") +
    `・主力／家數差涵蓋 ${fmtInt(Math.min(coveredMain, coveredDiff))}／${fmtInt(STOCKS.length)} 檔` +
    (META.activeEtfCoverage
      ? `・主動ETF ${META.activeEtfCoverage.covered}／${META.activeEtfCoverage.total} 檔` +
        (META.activeEtfCoverage.covered < META.activeEtfCoverage.total ? "（部分涵蓋）" : "")
      : "");
  const sortHead = (key, text) =>
    `<th class="chip-sort" data-chip-sort="${key}" title="點欄位標題排序">${text}` +
    (chipSort.key === key ? (chipSort.dir < 0 ? " ↓" : " ↑") : "") + "</th>";
  const body = sorted.map(s => chipRowHtml(s, {analysis: true, open: chipOpen.has(s.code),
      showRevHigh: label === "營收動能"}) +
    (chipOpen.has(s.code)
      ? `<tr class="interp-row"><td colspan="16">${interpretStock(s)}</td></tr>` : "")).join("");
  box.innerHTML = `
    <p class="hint" style="margin:0 0 8px"><strong style="color:var(--text)">${rows.length} 筆${label ? "，" + esc(label) : ""}</strong>
      ・籌碼日報・${chipSort.key === "diff" ? "依家數差由小到大排序" : chipSort.key === "inst5" ? "依三大法人近5日買超排序" : "依主力排序"}（點任一欄位標題可排序）・點「分析」看籌碼白話分析
      <span class="chip-sort-mobile"><label for="chip-sort-key">排序</label>
        <select id="chip-sort-key">${[["main","主力"],["diff","家數差"],["close","收盤價"],["changePct","漲幅(%)"],
          ["volume","成交量"],["conc","籌碼集中"],["foreign","外資"],["trust","投信"],["dealer","自營商"],
          ["etf","主動ETF"],["mid","中實戶"],["margin","融資"],["short","融券"],["ratio","券資比"],["sbl","借券賣"]]
          .map(([k,t]) => `<option value="${k}"${chipSort.key===k?" selected":""}>${t}</option>`).join("")}</select>
        <button type="button" id="chip-sort-dir" class="btn-ghost small">${chipSort.dir<0?"由大到小":"由小到大"}</button>
      </span></p>
    <div class="chip-table-wrap"><table class="chip-table"><colgroup><col style="width:12%"><col style="width:5.5%"><col style="width:5.5%"><col style="width:6.5%"><col style="width:7%"><col style="width:5%"><col style="width:6%"><col style="width:7%"><col style="width:5.5%"><col style="width:5.5%"><col style="width:5%"><col style="width:6.5%"><col style="width:6%"><col style="width:6%"><col style="width:5%"><col style="width:6%"></colgroup>
      <thead>
        <tr class="chip-date-row"><th></th>
          <th colspan="15">${dateRange}</th></tr>
        <tr class="chip-col-row"><th>股票名稱<br>股票代號</th>${sortHead("close", "收盤價")}
          ${sortHead("changePct", "漲幅(%)")}${sortHead("volume", "成交量")}
          ${sortHead("main", "主力")}${sortHead("diff", "家數差")}${sortHead("conc", "籌碼集中")}
          ${sortHead("foreign", "外資")}${sortHead("trust", "投信")}${sortHead("dealer", "自營商")}${sortHead("etf", "主動ETF")}${sortHead("mid", "中實戶")}
          ${sortHead("margin", "融資")}${sortHead("short", "融券")}${sortHead("ratio", "券資比")}${sortHead("sbl", "借券賣")}</tr>
      </thead>
      <tbody>${body || '<tr><td colspan="16" class="hint">無符合條件的股票。</td></tr>'}</tbody>
    </table></div>`;
  box.querySelectorAll("[data-chip-sort]").forEach(th =>
    th.addEventListener("click", () => {
      const key = th.dataset.chipSort;
      chipSort = chipSort.key === key
        ? {key, dir: chipSort.dir < 0 ? 1 : -1}
        : {key, dir: key === "diff" ? 1 : -1};
      renderChipTable();
    }));
  const sortSel = box.querySelector("#chip-sort-key");
  if (sortSel) sortSel.addEventListener("change", () => {
    const key = sortSel.value;
    chipSort = {key, dir: key === "diff" ? 1 : -1};
    renderChipTable();
  });
  const sortDir = box.querySelector("#chip-sort-dir");
  if (sortDir) sortDir.addEventListener("click", () => {
    chipSort = {key: chipSort.key, dir: chipSort.dir < 0 ? 1 : -1};
    renderChipTable();
  });
  box.querySelectorAll("[data-analysis]").forEach(btn =>
    btn.addEventListener("click", () => {
      const code = btn.dataset.analysis;
      chipOpen.has(code) ? chipOpen.delete(code) : chipOpen.add(code);
      renderChipTable();
    }));
  box.querySelectorAll("[data-star]").forEach(btn =>
    btn.addEventListener("click", () => {
      const code = btn.dataset.star;
      watchlist.has(code) ? watchlist.delete(code) : watchlist.add(code);
      localStorage.setItem("tidebot-watchlist", JSON.stringify([...watchlist]));
      renderRanking(); renderWatchlist(); renderChipTable();
    }));
}

/* ================= 表格（排行／結果／自選） ================= */
/* 持股比欄位（gl 每週統計）：本週% ＋ 上週比較小字（增紅減綠，百分點 pp）；
   週值未到時退回上月比較並誠實標「上月」，兩者皆無標「週比較累積中」 */
function holdingCell(cur, weekPrev, weekChangePp, monthPrev, monthChangePp, prevLabel,
                     curDate, prevDate) {
  if (!isNum(cur)) return "—";
  const lab = prevLabel || "上週";
  const md = d => d ? String(d).slice(5) + " " : "";
  let sub;
  if (isNum(weekPrev))
    sub = `<span class="cell-sub">${md(curDate)}・${lab} ${md(prevDate)}${fmt(weekPrev)}% ` +
      `<span class="${cls(weekChangePp)}">${isNum(weekChangePp) ? signed(weekChangePp) + "pp" : ""}</span></span>`;
  else if (isNum(monthPrev))
    sub = `<span class="cell-sub">上月 ${fmt(monthPrev)}% ` +
      `<span class="${cls(monthChangePp)}">${isNum(monthChangePp) ? signed(monthChangePp) + "pp" : ""}</span></span>`;
  else
    sub = `<span class="cell-sub">${lab === "昨日" ? "日" : "週"}比較累積中</span>`;
  return `${fmt(cur)}%${sub}`;
}
/* 外資日增減優先（go 每日統計）、週/月備援；400張週優先、月備援。
   回傳值與正確標籤，不拿週/月冒充昨日。 */
/* gp：管線日/週欄位未進站時（私人同步待落地），前端直接以
   holdings_monthly 快照自算，避免拿月增冒充日增（中磊 +12.83pp
   實為 vs 上月，日增應 +1.01pp）。curDate 為個股持股比實際日期，
   取其前一期快照（外資間隔1~7天、400張4~14天）比較。 */
function snapshotChangeOf(s, kind) {
  if (typeof HOLDINGS_M === "undefined" || !HOLDINGS_M) return null;
  const isF = kind === "foreign";
  const snaps = (isF ? HOLDINGS_M.foreign : HOLDINGS_M.holders) || {};
  const cur = isF ? s.foreignHoldingRatio : s.bigHolder400Ratio;
  const curDate = isF ? s.foreignHoldingDate : s.holderDate;
  const valOf = v => Array.isArray(v) ? v[0]
    : (v && typeof v === "object") ? (v.big400 ?? v.ratio400 ?? null) : v;
  const dates = Object.keys(snaps)
    .filter(d => isNum(valOf(snaps[d] && snaps[d][s.code]))).sort().reverse();
  if (!dates.length) return null;
  const gap = (a, b) => (new Date(a) - new Date(b)) / 864e5;
  const [minGap, maxGap] = isF ? [1, 7] : [4, 14];
  if (isNum(cur) && curDate) {
    const prevDate = dates.find(d => d < curDate &&
      gap(curDate, d) >= minGap && gap(curDate, d) <= maxGap);
    if (prevDate) return {v: Math.round((cur - valOf(snaps[prevDate][s.code])) * 100) / 100,
      label: isF ? "昨日" : "上週", prev: valOf(snaps[prevDate][s.code]),
      prevDate, curDate};
    return null;
  }
  const [d0, d1] = dates;
  if (d0 && d1 && gap(d0, d1) >= minGap && gap(d0, d1) <= maxGap)
    return {v: Math.round((valOf(snaps[d0][s.code]) - valOf(snaps[d1][s.code])) * 100) / 100,
      label: isF ? "昨日" : "上週", prev: valOf(snaps[d1][s.code]),
      prevDate: d1, curDate: d0};
  return null;
}
/* 排行專用：只准日增（外資）/週增（400張），無值就不上榜，
   絕不以週/月備援冒充（gp 修中磊日增排行 +12.83pp 錯誤）。 */
function holdRankChangeOf(s, kind) {
  if (kind === "foreign") {
    if (isNum(s.foreignHoldingDayChangePp)) return s.foreignHoldingDayChangePp;
  } else if (isNum(s.bigHolder400WeekChangePp)) {
    return s.bigHolder400WeekChangePp;
  }
  const snap = snapshotChangeOf(s, kind);
  return snap ? snap.v : null;
}
/* 排行每檔的實際比較日期：上市 MI_QFIIS 與上櫃公布時間不同，
   傍晚常上市停前一交易日、上櫃已到當日（2026-12-30 實查：上市
   1,103 檔 12/29 vs 12/28、上櫃 904 檔 12/30 vs 12/29），排行
   標題與每列必須標各自日期，不可用全市場最新日期冒充全部。 */
function holdRankInfoOf(s, kind) {
  if (kind === "foreign" && isNum(s.foreignHoldingDayChangePp))
    return {v: s.foreignHoldingDayChangePp, curDate: s.foreignHoldingDate,
            prevDate: s.foreignHoldingDayPrevDate};
  if (kind !== "foreign" && isNum(s.bigHolder400WeekChangePp))
    return {v: s.bigHolder400WeekChangePp, curDate: s.holderDate,
            prevDate: s.holderWeekPrevDate};
  const snap = snapshotChangeOf(s, kind);
  return snap ? {v: snap.v, curDate: snap.curDate, prevDate: snap.prevDate} : null;
}
function holdRankDateNote(kind) {
  const groups = new Map();
  for (const s of STOCKS) {
    const info = holdRankInfoOf(s, kind);
    if (!info || !info.curDate || !info.prevDate) continue;
    const key = info.curDate + "|" + info.prevDate;
    const g = groups.get(key) || {markets: new Set(), n: 0};
    if (s.market) g.markets.add(s.market);
    g.n++;
    groups.set(key, g);
  }
  if (!groups.size) return kind === "foreign" ? "vs 昨日" : "vs 上週";
  return [...groups.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 3)
    .map(([key, g]) => {
      const [cur, prev] = key.split("|");
      const m = g.markets.size === 1 ? [...g.markets][0] + " " : "";
      return m + cur + " vs " + prev;
    }).join("・");
}
function holdChangeOf(s, kind) {
  if (kind === "foreign") {
    if (isNum(s.foreignHoldingDayChangePp))
      return {v: s.foreignHoldingDayChangePp, label: "昨日",
              prev: s.foreignHoldingDayPrevRatio, prevDate: s.foreignHoldingDayPrevDate,
              curDate: s.foreignHoldingDate};
    const snapDay = snapshotChangeOf(s, "foreign");
    if (snapDay) return snapDay;
    if (isNum(s.foreignHoldingWeekChangePp))
      return {v: s.foreignHoldingWeekChangePp, label: "上週",
              prev: s.foreignHoldingWeekPrevRatio, prevDate: s.foreignHoldingWeekPrevDate,
              curDate: s.foreignHoldingDate};
    if (isNum(s.foreignHoldingChangePp))
      return {v: s.foreignHoldingChangePp, label: "上月",
              prev: s.foreignHoldingPrevRatio, prevDate: s.foreignHoldingPrevDate,
              curDate: s.foreignHoldingDate};
  } else {
    const snapWeek = snapshotChangeOf(s, "big400");
    if (!isNum(s.bigHolder400WeekChangePp) && snapWeek) return snapWeek;
    if (isNum(s.bigHolder400WeekChangePp))
      return {v: s.bigHolder400WeekChangePp, label: "上週",
              prev: s.bigHolder400WeekPrevRatio, prevDate: s.holderWeekPrevDate,
              curDate: s.holderDate};
    if (isNum(s.bigHolder400ChangePp))
      return {v: s.bigHolder400ChangePp, label: "上月",
              prev: s.bigHolder400PrevRatio, prevDate: s.holderPrevDate,
              curDate: s.holderDate};
  }
  return {v: null, label: "上週", prev: null, prevDate: null};
}
const COLUMNS = [
  {key: "star", label: "☆", sortable: false},
  {key: "code", label: "代號"},
  {key: "name", label: "名稱"},
  {key: "close", label: "收盤", num: true, f: s => fmt(s.close)},
  {key: "changePct", label: "漲跌%", num: true, f: s => pctHtml(s.changePct, 2, "")},
  {key: "turnoverValue", label: "成交值(億)", num: true, f: s => fmt(s.turnoverValue, 1)},
  {key: "turnoverRate", label: "周轉率%", num: true, f: s => fmt(s.turnoverRate, 1)},
  {key: "rsi", label: "RSI", num: true, f: s => fmt(s.rsi, 0)},
  {key: "foreignNet", label: "外資(張)", num: true, f: s => `<span class="${cls(s.foreignNet)}">${signed(s.foreignNet, 0)}</span>`},
  {key: "trustNet", label: "投信(張)", num: true, f: s => `<span class="${cls(s.trustNet)}">${signed(s.trustNet, 0)}</span>`},
  {key: "dealerNet", label: "自營(張)", num: true, f: s => `<span class="${cls(dealerOf(s))}">${signed(dealerOf(s), 0)}</span>`},
  {key: "instNet", label: "主力合計(張)", num: true, f: s => `<span class="${cls(instOf(s))}">${signed(instOf(s), 0)}</span>`},
  {key: "chipConcentration", label: "籌碼集中%", num: true, f: s => fmt(concOf(s), 1)},
  {key: "brokerBuySellDiff", label: "買賣家數差", num: true,
   f: s => isNum(s.brokerBuySellDiff)
     ? `<span class="${s.brokerBuySellDiff < 0 ? "up" : s.brokerBuySellDiff > 0 ? "down" : ""}">${signed(s.brokerBuySellDiff, 0)}</span>` +
       `<span class="cell-sub">${s.brokerBuySellDiff < 0 ? "集中" : s.brokerBuySellDiff > 0 ? "分散" : "持平"}` +
       (isNum(s.brokerDiff5d) ? `・近${s.brokerDiffDays || 5}日 ${signed(s.brokerDiff5d, 0)}` : "") + "</span>"
     : "—"},
  {key: "brokerMainNet", label: "主力買賣超(分點前15,張)", num: true,
   f: s => `<span class="${cls(s.brokerMainNet)}">${signed(s.brokerMainNet, 0)}</span>`},
  {key: "brokerConcentration", label: "分點集中度%", num: true,
   f: s => isNum(s.brokerConcentration)
     ? `<span class="${cls(s.brokerConcentration)}">${signed(s.brokerConcentration, 1)}</span>` : "—"},
  {key: "foreignHoldingRatio", label: "外資持股%(vs昨日)", num: true,
   f: s => { const h = holdChangeOf(s, "foreign");
     return holdingCell(s.foreignHoldingRatio, h.prev, h.v, null, null,
       h.label, h.curDate, h.prevDate); }},
  {key: "bigHolder400Ratio", label: "400張大戶%(vs上週)", num: true,
   f: s => { const h = holdChangeOf(s, "big400");
     return holdingCell(s.bigHolder400Ratio, h.prev, h.v, null, null,
       h.label, h.curDate, h.prevDate); }},
  {key: "grossMargin", label: "最新單季毛利率%", num: true, f: s => fmt(s.grossMargin, 1)},
  {key: "revenueMonthYoY", label: "單月營收年增%", num: true,
   f: s => `<span class="${cls(s.revenueMonthYoY)}">${signed(s.revenueMonthYoY, 1)}</span>`},
  /* 自選股基本面（截圖欄位）：缺值顯示「—」，不推估 */
  {key: "grossMarginStreak", label: "毛利率連續增減季數", num: true,
   f: s => isNum(s.grossMarginStreak)
     ? `<span class="${cls(s.grossMarginStreak)}">${signed(s.grossMarginStreak, 0)}</span>` : "—"},
  {key: "revenueCumYoY", label: "累月營收年增%", num: true,
   f: s => isNum(s.revenueCumYoY)
     ? `<span class="${cls(s.revenueCumYoY)}">${signed(s.revenueCumYoY, 1)}</span>` : "—"},
  {key: "epsQuarter", label: "最新單季每股盈餘(元)", num: true, f: s => fmt(s.epsQuarter)},
  {key: "epsCumulative", label: "最新累季每股盈餘(元)", num: true, f: s => fmt(s.epsCumulative)},
  {key: "epsYoY", label: "最新單季每股盈餘年增%", num: true,
   f: s => isNum(s.epsYoY) ? `<span class="${cls(s.epsYoY)}">${signed(s.epsYoY, 1)}</span>` : "—"},
  {key: "epsCumVsLastYearPct", label: "最新累季EPS達去年全年%", num: true,
   f: s => fmt(s.epsCumVsLastYearPct, 0)},
  {key: "operatingMargin", label: "最新單季營益率%", num: true, f: s => fmt(s.operatingMargin, 1)},
  {key: "netMargin", label: "最新單季淨利率%", num: true, f: s => fmt(s.netMargin, 1)},
  {key: "dividendCash", label: "配發現金股利(元)", num: true,
   f: s => isNum(s.dividendCash)
     ? fmt(s.dividendCash) + (s.dividendFreq ? ` <span class="tag">${esc(s.dividendFreq)}${s.dividendPeriod && s.dividendFreq !== "年配" ? "・" + esc(s.dividendPeriod) : ""}</span>` : "")
     : "—"},
  {key: "dividendStock", label: "配發股票股利(元)", num: true, f: s => fmt(s.dividendStock)},
  {key: "dividendYield", label: "殖利率%", num: true, f: s => fmt(isNum(s.dividendYield) ? s.dividendYield : s.dividendYieldCalc, 2)},
  {key: "exDividendDate", label: "預計除權息/配發時間", f: s => esc(s.exDividendDate || (s.dividendBoardDate ? "董事會分派 " + s.dividendBoardDate : "—"))},
  {key: "inventoryQoQ", label: "最新季度存貨季增%", num: true,
   f: s => isNum(s.inventoryQoQ)
     ? `<span class="${cls(s.inventoryQoQ)}">${signed(s.inventoryQoQ, 1)}</span>` : "—"},
];
/* 自選股欄位順序：星號/代號/名稱固定欄後，先基本面（截圖順序），再籌碼欄 */
const FUND_KEYS = ["grossMarginStreak", "revenueMonthYoY", "revenueCumYoY",
  "epsQuarter", "epsCumulative", "epsYoY", "epsCumVsLastYearPct",
  "grossMargin", "operatingMargin", "netMargin", "inventoryQoQ",
  "dividendCash", "dividendStock", "dividendYield", "exDividendDate"];

const RANK_KEYS = ["star", "code", "name", "close", "changePct", "turnoverValue",
  "turnoverRate", "rsi", "foreignNet", "trustNet", "dealerNet", "instNet"];
function renderStockTable(table, rows, opts = {}) {
  const cols = opts.extra
    ? ["star", "code", "name", "close", "changePct", ...FUND_KEYS]
        .map(k => COLUMNS.find(c => c.key === k))
        .concat(COLUMNS.filter(c => !["star", "code", "name", "close", "changePct", ...FUND_KEYS].includes(c.key)))
    : COLUMNS.filter(c => RANK_KEYS.includes(c.key));
  table.innerHTML =
    "<thead><tr>" + cols.map(c =>
      `<th data-key="${c.key}">${c.label}${sortState[table.id] && sortState[table.id].key === c.key
        ? (sortState[table.id].dir > 0 ? " ▲" : " ▼") : ""}</th>`).join("") +
      (opts.remove ? "<th>移除</th>" : "") + "</tr></thead>" +
    "<tbody>" + rows.map(s => "<tr>" + cols.map(c => {
      if (c.key === "star")
        return `<td><button class="star ${watchlist.has(s.code) ? "on" : ""}"
          data-star="${s.code}" title="加入/移除自選股">${watchlist.has(s.code) ? "★" : "☆"}</button></td>`;
      if (c.key === "code") return `<td><button class="stock-link" data-stock="${esc(s.code)}" title="看K線與大戶持股">${esc(s.code)}</button></td>`;
      if (c.key === "name") return `<td><button class="stock-link" data-stock="${esc(s.code)}" title="看K線與大戶持股">${esc(s.name)}</button> <span class="tag">${esc(s.industry || "")}</span></td>`;
      return `<td>${c.f(s)}</td>`;
    }).join("") + (opts.remove
      ? `<td><button class="watch-remove" data-remove="${esc(s.code)}"
           title="從自選股移除 ${esc(s.code)} ${esc(s.name)}">移除</button></td>` : "") +
      "</tr>" + (opts.interpret
      ? `<tr class="interp-row"><td colspan="${cols.length + (opts.remove ? 1 : 0)}">
           <details class="interp" ${rows.length <= 5 ? "open" : ""}>
             <summary>📝 ${esc(s.code)} ${esc(s.name)} 籌碼白話分析</summary>
             ${interpretStock(s)}
           </details></td></tr>`
      : "")).join("") + "</tbody>";
  table.querySelectorAll("th[data-key]").forEach(th => th.addEventListener("click", () => {
    const key = th.dataset.key;
    if (key === "star") return;
    const prev = sortState[table.id] || {};
    const dir = prev.key === key ? -prev.dir : -1;
    sortState[table.id] = {key, dir};
    const valOf = (s) => key === "dealerNet" ? dealerOf(s)
      : key === "instNet" ? instOf(s)
      : key === "chipConcentration" ? concOf(s) : s[key];
    const sorted = rows.slice().sort((a, b) => {
      const va = valOf(a), vb = valOf(b);
      if (!isNum(va) && !isNum(vb)) return String(va || "").localeCompare(String(vb || "")) * dir;
      if (!isNum(va)) return 1;
      if (!isNum(vb)) return -1;
      return (va - vb) * dir;
    });
    renderStockTable(table, sorted, opts);
  }));
  table.querySelectorAll("[data-star]").forEach(btn => btn.addEventListener("click", () => {
    const code = btn.dataset.star;
    watchlist.has(code) ? watchlist.delete(code) : watchlist.add(code);
    localStorage.setItem("tidebot-watchlist", JSON.stringify([...watchlist]));
    renderRanking(); renderWatchlist();
    btn.textContent = watchlist.has(code) ? "★" : "☆";
    btn.classList.toggle("on", watchlist.has(code));
  }));
  table.querySelectorAll("[data-remove]").forEach(btn => btn.addEventListener("click", () => {
    watchlist.delete(btn.dataset.remove);
    try { localStorage.setItem("tidebot-watchlist", JSON.stringify([...watchlist])); } catch (err) {}
    renderRanking(); renderWatchlist(); renderWatchSuggest();
  }));
}

let ytdDir = "desc", ytdSort = null;
function renderRanking() {
  const table = $("#rank-table");
  const ytdBox = $("#ytd-controls");
  if (rankKey !== "ytdReturnPct") {
    if (ytdBox) ytdBox.hidden = true;
    table.classList.remove("ytd-table");
    const rows = STOCKS.filter(s => isNum(s[rankKey]))
      .slice().sort((a, b) => b[rankKey] - a[rankKey]).slice(0, 50);
    renderStockTable(table, rows);
    return;
  }
  /* 今年以來報酬榜（hz）：個股（不含 ETF，比照策略規則）；價格漲幅
     未含股息，年初價＝去年最後交易日收盤（分割已換算現行基準），
     管線 apply_ytd_return 計算，基準年自動跟資料年份走。 */
  if (ytdBox) ytdBox.hidden = false;
  table.classList.add("ytd-table");
  const all = STOCKS.filter(s => !s.isEtf && isNum(s.ytdReturnPct));
  const year = (META && META.ytdYear) || (META && META.dataDate || "").slice(0, 4);
  const baseDate = (META && META.ytdBaseDate) ||
    all.map(s => s.ytdBaseDate).filter(Boolean).sort().pop() || "";
  const note = $("#ytd-note");
  if (note) note.textContent = all.length
    ? `${year} 年以來・收盤日 ${META.dataDate || ""}・年初價為 ${baseDate} 收盤・價格漲幅，未含股息・個股不含 ETF・共 ${all.length.toLocaleString("zh-TW")} 檔（今年新掛牌無年初價不列入）・點欄位標題排序`
    : "今年以來報酬資料產生中（等盤後管線更新）";
  let rows = all.slice();
  if (ytdSort) {
    const {key, dir} = ytdSort;
    rows.sort((a, b) => {
      const va = a[key], vb = b[key];
      if (!isNum(va) && !isNum(vb)) return String(va || "").localeCompare(String(vb || "")) * dir;
      if (!isNum(va)) return 1;
      if (!isNum(vb)) return -1;
      return (va - vb) * dir;
    });
  } else {
    rows.sort((a, b) => ytdDir === "desc"
      ? b.ytdReturnPct - a.ytdReturnPct : a.ytdReturnPct - b.ytdReturnPct);
  }
  rows = rows.slice(0, 100);
  const cols = [
    ["rank", "名次"], ["name", "股票"], ["ytdReturnPct", "今年以來報酬率"],
    ["close", "收盤價"], ["ytdBaseClose", "年初價"], ["volume", "成交量(張)"],
    ["industry", "產業"],
  ];
  const medals = ["🥇", "🥈", "🥉"];
  table.innerHTML =
    "<thead><tr>" + cols.map(([k, label]) =>
      `<th data-ytd-key="${k}">${label}${ytdSort && ytdSort.key === k
        ? (ytdSort.dir > 0 ? " ▲" : " ▼") : ""}</th>`).join("") + "</tr></thead>" +
    "<tbody>" + rows.map((s, i) => {
      const top = !ytdSort && i < 3;
      return `<tr class="${top ? "ytd-top" : ""}">
        <td data-label="名次">${top ? medals[i] + " " : ""}${i + 1}</td>
        <td data-label="股票"><button class="stock-link" data-stock="${esc(s.code)}" title="看K線與大戶持股">${esc(s.name)}</button> <span class="hint">${esc(s.code)}</span></td>
        <td data-label="今年以來報酬率"><span class="${cls(s.ytdReturnPct)}"><strong>${signed(s.ytdReturnPct)}%</strong></span></td>
        <td data-label="收盤價">${fmt(s.close)}</td>
        <td data-label="年初價">${fmt(s.ytdBaseClose)}</td>
        <td data-label="成交量(張)">${fmtInt(s.volume)}</td>
        <td data-label="產業">${esc(s.industry || "—")}</td>
      </tr>`;
    }).join("") + "</tbody>";
  table.querySelectorAll("th[data-ytd-key]").forEach(th =>
    th.addEventListener("click", () => {
      const key = th.dataset.ytdKey;
      if (key === "rank") { ytdSort = null; renderRanking(); return; }
      const dir = ytdSort && ytdSort.key === key ? -ytdSort.dir : -1;
      ytdSort = {key, dir};
      renderRanking();
    }));
}
document.addEventListener("click", (e) => {
  const btn = e.target.closest && e.target.closest("button[data-ytd-dir]");
  if (!btn) return;
  ytdDir = btn.dataset.ytdDir;
  ytdSort = null;
  $$("#ytd-controls button[data-ytd-dir]").forEach(b =>
    b.classList.toggle("active", b === btn));
  renderRanking();
});
$("#rank-switch").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-rank]");
  if (!btn) return;
  rankKey = btn.dataset.rank;
  $$("#rank-switch button").forEach(b => b.classList.toggle("active", b === btn));
  renderRanking();
});


/* ===== 盤中即時報價（庫存/自選市值損益報酬即時更新） =====
   批次報價一次抓自選＋庫存全部代號（上市/上櫃/ETF 同格式，CORS 開放，
   與個股分時同一即時來源）；欄位 6=最新價、21=前一交易日收盤/參考價、
   200007=行情時間戳。漲跌與較前一交易日增減一律以最新價對前收自行計算，
   不用來源的漲跌欄位（除權息日口徑可能不同）。盤中每 30 秒自動刷新，
   只更新數字 DOM、不重繪整頁，備註/表單輸入不會被洗掉。 */
let LIVE_QUOTES = {}, LIVE_QUOTES_AT = null, liveQuoteTimer = null, liveQuoteBusy = false;
function twNowParts() {
  const nowTw = new Date(Date.now() + 8 * 3600e3);
  return {date: nowTw.toISOString().slice(0, 10),
    hhmm: nowTw.toISOString().slice(11, 16), dow: nowTw.getUTCDay()};
}
function liveSessionNow() { // 台股盤中（含收盤後5分鐘緩衝）
  const n = twNowParts();
  return n.dow >= 1 && n.dow <= 5 && n.hhmm >= "09:00" && n.hhmm <= "13:35";
}
function liveQuoteRawOf(s) {
  const q = s && LIVE_QUOTES[s.code];
  return q && isNum(q.price) ? q : null;
}
function liveQuoteStaleOf(s) { // gx：盤中報價日期不是今天＝未更新，昨收不得冒充即時
  const q = liveQuoteRawOf(s);
  return !!(liveSessionNow() && (!q || q.date < twNowParts().date));
}
function liveQuoteOf(s) {
  const q = liveQuoteRawOf(s);
  if (!q) return null;
  if (META.dataDate && q.date < META.dataDate) return null; // 比站上資料舊不用
  if (liveSessionNow() && q.date < twNowParts().date) return null;
  return q;
}
function livePriceOf(s) { const q = liveQuoteOf(s); return q ? q.price : s.close; }
function livePrevCloseOf(s) {
  const q = liveQuoteOf(s);
  if (q && isNum(q.prev) && q.prev > 0) return q.prev;
  // gx：盤中即時未到時，昨收＝站上最新收盤（dataDate 為前一交易日），
  // 不可再用 changePct 反推前前日收盤（和碩 89.20 昨收被算成 83.80、
  // 漲停誤判 92.10 的根因）。
  if (liveSessionNow() && META.dataDate && META.dataDate < twNowParts().date &&
      isNum(s.close) && s.close > 0) return s.close;
  if (isNum(s.close) && isNum(s.changePct) && s.changePct !== -100)
    return s.close / (1 + s.changePct / 100);
  return null;
}
function liveChangePctOf(s) {
  if (liveQuoteStaleOf(s)) return null; // 盤中未更新不顯示昨日的漲跌幅
  const q = liveQuoteOf(s), prev = livePrevCloseOf(s);
  if (q && isNum(prev) && prev > 0) return (q.price / prev - 1) * 100;
  return s.changePct;
}
function liveQuoteLabelOf(s) {
  const q = liveQuoteOf(s);
  if (q) return `即時 ${q.date} ${q.time || ""}（約5分鐘）`.trim();
  if (liveQuoteStaleOf(s))
    return `⚠️ 即時價尚未更新，顯示 ${META.dataDate || "前一交易日"} 收盤`;
  return "收盤 " + (META.dataDate || "");
}
function liveQuoteHint() {
  if (!LIVE_QUOTES_AT) return "即時價載入中（盤中每 5 分鐘自動更新）";
  const q = Object.values(LIVE_QUOTES).sort((a, b) => b.ts - a.ts)[0];
  const delay = q ? Math.max(0, Math.round(Date.now() / 1000 - q.ts) / 60) : null;
  // gm：盤中即時檔仍停在前一交易日（管線未進站）時明講，不讓舊收盤價冒充即時價
  const nowTw = new Date(Date.now() + 8 * 3600e3);
  const todayTw = nowTw.toISOString().slice(0, 10);
  const hhmm = nowTw.toISOString().slice(11, 16);
  const stale = q && q.date < todayTw && nowTw.getUTCDay() >= 1 && nowTw.getUTCDay() <= 5 &&
    hhmm >= "09:00" && hhmm <= "13:35";
  if (stale) return `⚠️ 即時價尚未更新（最後 ${LIVE_QUOTES_AT}，顯示為 ${q.date} 收盤價；盤中每 5 分鐘自動重試）`;
  return `即時價 ${LIVE_QUOTES_AT} 更新（盤中每 5 分鐘自動更新` +
    (delay != null ? `，行情延遲約 ${delay < 1 ? "1 分鐘內" : Math.round(delay) + " 分鐘"}` : "") + "）";
}
/* hm：庫存損益標籤依實際價格日期——盤中即時價未進站時顯示的是
   前一交易日收盤，漲幅是那一天的，不可標「今日損益」冒充今日
   （12/30 09:10 截圖：今日損益+82,162其實是12/29漲幅）。
   有效價格日＝即時報價最新日期與站上收盤日取新者；等於今天才
   標今日，否則標實際日期（如「12/29 損益」）。 */
function invDayProfitLabel() {
  const today = twNowParts().date;
  let eff = META.dataDate || "";
  for (const q of Object.values(LIVE_QUOTES))
    if (q && q.date > eff) eff = q.date;
  if (!eff || eff >= today) return "今日損益";
  return eff.slice(5).replace("-", "/") + " 損益";
}
function invDayProfitStaleNote() {
  return invDayProfitLabel() === "今日損益" ? "" : "・即時價尚未更新";
}
let liveQuoteLastFetchAt = 0;
async function refreshLiveQuotes(force) {
  if ((liveQuoteBusy && !force) || !STOCKS.length) return;
  liveQuoteLastFetchAt = Date.now();
  liveQuoteBusy = true;
  try {
    const r = await fetch("data/live_quotes.json?_=" + Date.now(), {cache: "no-store"});
    if (r.ok) {
      const d = await r.json();
      Object.entries(d.quotes || {}).forEach(([code, q]) => {
        if (!isNum(q.p) || q.p <= 0 || !q.d) return;
        const ts = Math.floor(new Date(`${q.d}T${q.t || "13:30"}:00+08:00`).getTime() / 1000);
        const oldQ = LIVE_QUOTES[code];
        if (!oldQ || ts >= oldQ.ts)
          LIVE_QUOTES[code] = {price: q.p, prev: isNum(q.y) && q.y > 0 ? q.y : null,
            ts, date: q.d, time: q.t || "",
            // hw：最佳五檔與最近一筆成交（下單彈窗五檔區）
            bid5: Array.isArray(q.b5) ? q.b5 : [], ask5: Array.isArray(q.a5) ? q.a5 : [],
            tv: isNum(q.tv) ? q.tv : null, tt: q.tt || q.t || ""};
      });
      LIVE_QUOTES_AT = d.updatedAt || LIVE_QUOTES_AT;
    }
    applyLiveQuotesToDom();
  } catch (e) { /* 即時檔讀不到保留收盤價，下輪再試 */ }
  liveQuoteBusy = false;
}
function ensureLiveQuoteTimer() {
  if (liveQuoteTimer) return;
  // gn：模擬下單頁每 10 秒輪詢即時檔（原地更新數字）；其他頁維持約 30 秒
  liveQuoteTimer = setInterval(() => {
    if (currentView === "paper") refreshLiveQuotes();
    else if (["inventory", "watchlist", "detail", "preopen", "overview"].includes(currentView) &&
             Date.now() - liveQuoteLastFetchAt >= 25000) refreshLiveQuotes();
  }, 10000);
}
function applyLiveQuotesToDom() {
  if (currentView === "paper") paperApplyLive();
  if (currentView === "preopen") renderPreopen(); // 策略關注股即時漲幅跟著更新
  // 自選股：卡片現價/漲跌＋持股試算結果
  $$("[data-live-price]").forEach(el => {
    const s = STOCKS.find(x => x.code === el.dataset.livePrice);
    if (!s) return;
    const price = livePriceOf(s), prev = livePrevCloseOf(s);
    const ch = isNum(price) && isNum(prev) ? price - prev : null;
    el.innerHTML = `${fmt(price)} ` +
      (isNum(ch) ? `<span class="${cls(ch)}">${signed(ch, 2)}</span> ` : "") +
      pctHtml(liveChangePctOf(s), 2);
  });
  $$("[data-holding-result]").forEach(el => {
    const s = STOCKS.find(x => x.code === el.dataset.holdingResult);
    if (!s) return;
    el.innerHTML = holdingResultHtml(s);
    // 自動帶入的成本跟即時價走：成本欄位與試算存值同步，不讓欄位停在舊價
    const h = trialOf(s.code);
    if (h.costAuto) {
      const ac = autoCostOf(s);
      const inp = document.querySelector(`[data-holding="cost"][data-code="${s.code}"]`);
      if (ac && inp && document.activeElement !== inp) inp.value = ac;
      if (ac && TRIAL[s.code] && TRIAL[s.code].cost !== ac) {
        TRIAL[s.code] = {...TRIAL[s.code], cost: ac, costAuto: true}; saveTrial();
      }
    }
  });
  // 個股頁：標題即時價＋漲幅（盤中每 30 秒），標示行情日期時間，不冒充收盤
  $$("[data-live-detail]").forEach(el => {
    const s = STOCKS.find(x => x.code === el.dataset.liveDetail);
    const q = s && liveQuoteOf(s);
    if (!q) return;
    el.className = "detail-price " + cls(liveChangePctOf(s));
    el.innerHTML = `${fmt(q.price)} 元 ${pctHtml(liveChangePctOf(s))}`;
    const dh = $("#detail-live-hint");
    if (dh) dh.textContent = `即時價 ${q.date} ${q.time}（盤中每 5 分鐘自動更新，行情可能延遲；籌碼為盤後資料，日期標在各欄下方）`;
  });
  $$("[data-live-close]").forEach(el => {
    const s = STOCKS.find(x => x.code === el.dataset.liveClose);
    if (s && liveQuoteOf(s)) el.innerHTML = `<strong>${fmt(livePriceOf(s))}</strong>`;
  });
  $$("[data-live-chg]").forEach(el => {
    const s = STOCKS.find(x => x.code === el.dataset.liveChg);
    if (s && liveQuoteOf(s)) el.innerHTML = `<strong>${pctHtml(liveChangePctOf(s))}</strong>`;
  });
  const wh = $("#watch-live-hint");
  if (wh) wh.textContent = liveQuoteHint();
  // 庫存：統計卡＋明細列＋合計列（只改數字，不動備註/表單）
  const st = window.__invLiveState;
  if (document.querySelector("#inventory-chart") && window.__invChartRows)
    drawInventoryChart(window.__invChartRows); // 今日點跟即時價重畫（hover 重新綁定）
  const ih = $("#inv-live-hint");
  if (ih) ih.textContent = liveQuoteHint();
  if (!st || !document.querySelector("[data-inv-live]")) return;
  const money = v => Math.round(v).toLocaleString("zh-TW");
  const signedMoney = v => (v >= 0 ? "+" : "−") + money(Math.abs(v));
  let totValue = 0, totPrev = 0, prevOk = true, livePrevDate = null;
  const per = st.rows.map(r => {
    const s = STOCKS.find(x => x.code === r.code) || {code: r.code, close: r.close};
    const price = livePriceOf(s);
    const prevInfo = invPrevInfoOf(s);
    if (prevInfo.date && (!livePrevDate || prevInfo.date > livePrevDate))
      livePrevDate = prevInfo.date;
    const prev = prevInfo.close ?? r.prevClose;
    const value = r.shares * price;
    totValue += value;
    if (isNum(prev)) totPrev += r.shares * prev; else prevOk = false;
    const tc = tradeCosts(s, r.shares, r.cost, price);
    return {...r, price, prev, value, sellCost: tc.sellFee + tc.tax,
      profit: value - tc.sellFee - tc.tax - r.costAmt,
      ret: r.costAmt ? (value - tc.sellFee - tc.tax - r.costAmt) / r.costAmt * 100 : null,
      todayChange: isNum(prev) ? r.shares * (price - prev) : null,
      todayPct: isNum(prev) && prev > 0 ? (price / prev - 1) * 100 : null};
  });
  const profit = totValue - per.reduce((a, r) => a + (r.sellCost || 0), 0) - st.totCost;
  const ret = st.totCost ? profit / st.totCost * 100 : null;
  const dayChange = prevOk ? totValue - totPrev : null;
  const dayPct = prevOk && totPrev ? dayChange / totPrev * 100 : null;
  const set = (key, html, tone) => {
    const el = document.querySelector(`[data-inv-live="${key}"]`);
    if (!el) return;
    el.innerHTML = html;
    if (tone !== undefined) el.className = el.className.replace(/\b(up|down)\b/g, "").trim() +
      (tone ? " " + tone : "");
  };
  set("totValue", money(totValue) + " 元");
  set("profit", signedMoney(profit) + " 元", cls(profit));
  set("retSub", "報酬率 " + (isNum(ret) ? signed(ret, 2) + "%" : "—"));
  set("dayChange", isNum(dayChange) ? signedMoney(dayChange) + " 元" : "—", cls(dayChange));
  if (livePrevDate) st.prevDate = livePrevDate; // 即時價跨日後基準日跟著滾
  set("dayChangeSub", (isNum(dayPct) ? signed(dayPct, 2) + "%" : "") +
    (st.prevDate ? `・較 ${st.prevDate}` : "") + invDayProfitStaleNote());
  document.querySelectorAll("[data-inv-day-label]").forEach(el => {
    el.textContent = invDayProfitLabel();
  });
  set("footValue", `<b>${money(totValue)}</b>`);
  set("footProfit", `<b>${signedMoney(profit)}</b>` +
    `<span class="cell-sub ${cls(ret)}" data-inv-live="footRet">${isNum(ret) ? signed(ret, 2) + "%" : "—"}</span>`,
    cls(profit));
  set("footTodayProfit", `<b>${isNum(dayChange) ? signedMoney(dayChange) : "—"}</b>`,
    cls(dayChange));
  set("footTodayPct", `<b>${isNum(dayPct) ? signed(dayPct, 2) + "%" : "—"}</b>`,
    cls(dayChange));
  per.forEach(r => {
    set(`todayProfit:${r.code}`,
      isNum(r.todayChange) ? signedMoney(r.todayChange) : "—", cls(r.todayChange));
    const lc = limitCls(r.todayPct);
    set(`pricePct:${r.code}`,
      `<span class="inv-price ${lc || cls(r.todayPct)}">${fmt(r.price)}</span>` +
      `<span class="inv-pct">${pctHtml(r.todayPct)}</span>`);
    set(`value:${r.code}`, money(r.value));
    set(`profit:${r.code}`, signedMoney(r.profit) +
      `<span class="cell-sub ${cls(r.ret)}" data-inv-live="ret:${r.code}">${isNum(r.ret) ? signed(r.ret, 2) + "%" : "—"}</span>`,
      cls(r.profit));
    set(`weight:${r.code}`, (totValue ? fmt(r.value / totValue * 100, 1) : "—") + "%");
  });
  const pieEl = document.querySelector("#inv-pie");
  if (pieEl) pieEl.innerHTML = invPieHtml(per.map(r => ({name: r.name || r.code, value: r.value})));
  const riskEl = document.querySelector("#inv-risk");
  if (riskEl) riskEl.innerHTML = invRiskHtml(per.map(r => ({code: r.code, name: r.name || r.code, value: r.value})));
}

/* 自選股持股試算：張數/股數＋成本價，存 localStorage；算報酬率與預估股息 */
let HOLDINGS = {};
try { HOLDINGS = JSON.parse(localStorage.getItem("tidebot-holdings") || "{}") || {}; } catch (e) {}
function saveHoldings() {
  try { localStorage.setItem("tidebot-holdings", JSON.stringify(HOLDINGS)); } catch (e) {}
}
/* 自選股持股試算與現有庫存解耦：試算輸入存 tidebot-trial，
   按「加入庫存」才寫入 HOLDINGS；刪自選股不刪庫存、刪庫存不動自選股。 */
let TRIAL = {};
try { TRIAL = JSON.parse(localStorage.getItem("tidebot-trial") || "{}") || {}; } catch (e) {}
function saveTrial() {
  try { localStorage.setItem("tidebot-trial", JSON.stringify(TRIAL)); } catch (e) {}
}
function trialOf(code) { return TRIAL[code] || HOLDINGS[code] || {}; }
function inInventory(code) {
  const h = HOLDINGS[code] || {};
  return ((Number(h.lots) || 0) * 1000 + (Number(h.shares) || 0)) > 0 && (Number(h.cost) || 0) > 0;
}
/* 交易成本估算：手續費 0.1425%（未折讓、最低 20 元，元以下捨去）、
   證券交易稅賣出時課（元以下捨去）：一般股票 0.3%、ETF 0.1%；
   被動式債券 ETF（代號 B 結尾）證交稅停徵 0%（延長至 2036 年底），
   主動式債券 ETF（代號 D 結尾）2026 年仍 0.1%、2027/1/1 起停徵；
   槓桿/反向債券 ETF（L/R 結尾）不適用停徵、照 0.1%。
   以非當沖稅率估算（現股當沖 0.15% 未計）。 */
function tradeCosts(s, shares, cost, price) {
  const fee = amt => Math.max(20, Math.floor(amt * 0.001425));
  const code = String((s && s.code) || "");
  const bondExempt = /B$/.test(code) ||
    (/D$/.test(code) && taipeiNowParts().date >= "2027-01-01");
  const taxRate = bondExempt ? 0 : isEtfStock(s) ? 0.001 : 0.003;
  const buyFee = fee(shares * cost);
  const value = shares * price;
  const sellFee = fee(value), tax = Math.floor(value * taxRate);
  const costAmt = shares * cost + buyFee;
  const netValue = value - sellFee - tax;
  const profit = netValue - costAmt;
  // 損益兩平價要把賣出手續費最低 20 元算進去：小額/零股時比例公式會低估
  let breakeven = null;
  if (shares > 0) {
    breakeven = costAmt / (shares * (1 - 0.001425 - taxRate));
    if (shares * breakeven * 0.001425 < 20)
      breakeven = (costAmt + 20) / (shares * (1 - taxRate));
  }
  return {buyFee, sellFee, tax, taxRate, value, costAmt, netValue, profit,
    ret: costAmt ? profit / costAmt * 100 : null, breakeven};
}
function autoCostOf(s) {
  const price = livePriceOf(s);
  return isNum(price) && price > 0 ? Math.round(price * 100) / 100 : null;
}
function holdingResultHtml(s) {
  const h = trialOf(s.code);
  const shares = Math.max(0, (Number(h.lots) || 0) * 1000 + (Number(h.shares) || 0));
  const price = livePriceOf(s);
  const autoCost = !(Number(h.cost) > 0) || h.costAuto;
  const cost = autoCost ? autoCostOf(s) : Number(h.cost);
  if (!shares || !cost || !isNum(price))
    return `<span class="holding-hint">輸入張數/股數後，成本自動以當下股價計算（含手續費與交易稅），也可自行修改成本價</span>`;
  const tc = tradeCosts(s, shares, cost, price);
  const {costAmt, value, profit, ret} = tc;
  const annualCash = isNum(s.dividendCashAnnual) ? s.dividendCashAnnual : s.dividendCash;
  const estCash = isNum(annualCash) ? shares * annualCash : null;
  const estStockShares = !isEtfStock(s) && isNum(s.dividendStock) ? shares * s.dividendStock / 10 : null;
  const money = v => Math.round(v).toLocaleString("zh-TW");
  return `持股 <b>${money(shares)} 股</b>・成本價 <b>${fmt(cost)} 元</b>${autoCost ? "（當下股價自動帶入）" : ""}` +
    `<br>成本金額 <b>${money(costAmt)} 元</b>（含買進手續費 ${money(tc.buyFee)} 元）・市值 <b>${money(value)} 元</b>` +
    `<br>賣出預估手續費 <b>${money(tc.sellFee)} 元</b>・交易稅 <b>${money(tc.tax)} 元</b>（${tc.taxRate ? fmt(tc.taxRate * 100, 2) + "%" : "債券ETF停徵"}）` +
    `<br>含費稅損益 <span class="${cls(profit)}"><b>${profit >= 0 ? "+" : ""}${money(profit)} 元</b></span>` +
    `・報酬率 <span class="${cls(ret)}"><b>${signed(ret, 2)}%</b></span>` +
    `・損益兩平價約 <b>${fmt(tc.breakeven)} 元</b>` +
    `<br><span class="holding-hint">手續費以 0.1425% 未折讓、最低 20 元估算，交易稅以非當沖稅率估算（現股當沖 0.15% 未計）；實際依券商折讓為準</span>` +
    (estCash != null
      ? `<br>${isEtfStock(s) ? "預估配息" : "預估配發股息"} <b>${money(estCash)} 元</b>（每股 ${fmt(annualCash)} 元${s.dividendFreq ? "・" + esc(s.dividendFreq) : ""}，近一年合計）` +
        (estStockShares ? `・預估股票股利約 <b>${money(estStockShares)} 股</b>` : "")
      : `<br>${isEtfStock(s) ? "預估配息：尚無配息資料" : "預估配發股息：尚無股利資料"}`);
}
function holdingHtml(s) {
  const h = {...trialOf(s.code)};
  const shares0 = Math.max(0, (Number(h.lots) || 0) * 1000 + (Number(h.shares) || 0));
  if (shares0 > 0 && (!(Number(h.cost) > 0) || h.costAuto)) {
    const ac = autoCostOf(s);
    if (ac) {
      h.cost = ac;
      // 自動成本跟當下股價走：同步存回試算，欄位/結果/加入庫存用同一個價
      if (TRIAL[s.code]) { TRIAL[s.code] = {...TRIAL[s.code], cost: ac, costAuto: true}; saveTrial(); }
    }
  }
  const inp = (field, label, step) =>
    `<label class="holding-field">${label}<input type="number" min="0" step="${step}" inputmode="decimal"
      data-holding="${field}" data-code="${esc(s.code)}" value="${h[field] ?? ""}" placeholder="0"></label>`;
  return `<div class="watch-group holding-group">
    <div class="watch-group-title">我的持股試算</div>
    <div class="holding-inputs">${inp("lots", "張數", "1")}${inp("shares", "股數（零股）", "1")}${inp("cost", "成本價（元）", "0.01")}</div>
    <div class="holding-result" data-holding-result="${esc(s.code)}">${holdingResultHtml(s)}</div>
    <div class="holding-actions">
      <button type="button" class="btn-primary small" data-add-inventory="${esc(s.code)}"
        ${inInventory(s.code) ? "disabled" : ""}>${inInventory(s.code) ? "✓ 已在庫存" : "加入庫存"}</button>
      <span class="hint">輸入張數/股數，成本自動以當下股價帶入（可自行修改）；自選股與庫存分開管理，刪除互不影響。</span>
    </div>
  </div>`;
}

/* 自選股卡片式排版：欄位格子依螢幕寬度自動換列，不用橫向捲軸 */
let watchSort = {key: "", dir: -1};
function watchSortVal(s, key) {
  return key === "dealerNet" ? dealerOf(s)
    : key === "instNet" ? instOf(s)
    : key === "chipConcentration" ? concOf(s) : s[key];
}
/* ETF 自選卡欄位：無月營收/EPS/毛利率/存貨/股票股利，改規模/淨值/折溢價/配息 */
function etfWatchFields(s) {
  const mcap = isNum(s.close) && isNum(s.sharesOutstanding) ? s.close * s.sharesOutstanding / 1e5 : null;
  const prem = isNum(s.etfPremium) ? s.etfPremium
    : (isNum(s.close) && isNum(s.etfNav) && s.etfNav ? (s.close / s.etfNav - 1) * 100 : null);
  const yld = isNum(s.dividendYieldCalc) ? s.dividendYieldCalc : s.dividendYield;
  return [
    {label: "規模約(億元)", f: () => mcap ? fmtInt(mcap) : "—"},
    {label: "預估淨值(元)", f: () => isNum(s.etfNav) ? fmt(s.etfNav) : "—"},
    {label: "折溢價%", f: () => isNum(prem) ? `<span class="${cls(prem)}">${signed(prem)}</span>` : "—"},
    {label: "殖利率%", f: () => isNum(yld) ? fmt(yld) : "—"},
    {label: "近一年配息(元)", f: () => isNum(s.dividendCashAnnual) ? fmt(s.dividendCashAnnual) : "—"},
    {label: "最近配息(元)", f: () => isNum(s.dividendCash) ? fmt(s.dividendCash) : "—"},
    {label: "配息頻率", f: () => esc(s.dividendFreq || "—")},
    {label: "除息日", f: () => esc(s.exDividendDate || "—")},
  ];
}
function renderWatchCards(box, rows) {
  if (!box) return;
  const fieldKeys = [...FUND_KEYS].concat(COLUMNS.map(c => c.key)
    .filter(k => !["star", "code", "name", "close", "changePct", ...FUND_KEYS].includes(k)));
  const fields = fieldKeys.map(k => COLUMNS.find(c => c.key === k));
  const allEtf = rows.length > 0 && rows.every(x => isEtfStock(x));
  const sortCols = COLUMNS.filter(c => c.key !== "star" &&
    !(allEtf && ["grossMarginStreak", "revenueMonthYoY", "revenueCumYoY",
      "epsQuarter", "epsCumulative", "epsYoY", "epsCumVsLastYearPct",
      "grossMargin", "operatingMargin", "netMargin", "inventoryQoQ",
      "dividendStock"].includes(c.key)));
  let sorted = rows.slice();
  if (watchSort.key) {
    const {key, dir} = watchSort;
    sorted.sort((a, b) => {
      const va = watchSortVal(a, key), vb = watchSortVal(b, key);
      if (!isNum(va) && !isNum(vb)) return String(va || "").localeCompare(String(vb || "")) * dir;
      if (!isNum(va)) return 1;
      if (!isNum(vb)) return -1;
      return (va - vb) * dir;
    });
  }
  box.innerHTML = !rows.length ? "" :
    `<div class="watch-sort"><label for="watch-sort-key">排序</label>
       <select id="watch-sort-key">
         <option value="">加入順序</option>` +
       sortCols.map(c => `<option value="${c.key}"${watchSort.key === c.key ? " selected" : ""}>${c.label}</option>`).join("") +
    `</select>
       <button type="button" id="watch-sort-dir" class="btn-ghost small"
         title="切換排序方向">${watchSort.dir > 0 ? "由小到大 ▲" : "由大到小 ▼"}</button>
     </div>` +
    sorted.map(s => `<article class="watch-card">
      <div class="watch-card-head">
        <button class="star ${watchlist.has(s.code) ? "on" : ""}" data-star="${esc(s.code)}"
          title="加入/移除自選股">${watchlist.has(s.code) ? "★" : "☆"}</button>
        <button class="stock-link watch-card-name" data-stock="${esc(s.code)}"
          title="看K線與大戶持股">${esc(s.name)} ${esc(s.code)}</button>
        <span class="tag">${esc(s.industry || "")}</span>
        <span class="watch-card-price" data-live-price="${esc(s.code)}">${fmt(livePriceOf(s))} ${(() => { const p = livePriceOf(s), pv = livePrevCloseOf(s); const ch = isNum(p) && isNum(pv) ? p - pv : null; return isNum(ch) ? `<span class="${cls(ch)}">${signed(ch, 2)}</span> ` : ""; })()}${pctHtml(liveChangePctOf(s), 2)}</span>
        <button class="watch-remove" data-remove="${esc(s.code)}"
          title="從自選股移除 ${esc(s.code)} ${esc(s.name)}">移除</button>
      </div>${stockHeadMetaHtml(s, META.dataDate || "")}` +
      ((isEtfStock(s)
        ? [["ETF欄位", etfWatchFields(s)],
           ["籌碼與技術", fields.filter(c => !FUND_KEYS.includes(c.key))]]
        : [["基本面", fields.filter(c => FUND_KEYS.includes(c.key))],
           ["籌碼與技術", fields.filter(c => !FUND_KEYS.includes(c.key))]])
      .filter(([, fs]) => fs.length)
      .map(([title, fs]) => `<div class="watch-group">
        <div class="watch-group-title">${title}</div>
        <div class="watch-fields">` +
        fs.map(c => `<div class="watch-field">
          <span class="watch-field-label">${c.label}</span>
          <span class="watch-field-value">${c.f(s)}</span>
        </div>`).join("") +
      `</div></div>`).join("")) +
      holdingHtml(s) +
      watchAnalysis(s) +
    `</article>`).join("");
  const sel = box.querySelector("#watch-sort-key");
  if (sel) sel.addEventListener("change", () => { watchSort.key = sel.value; renderWatchlist(); });
  const dirBtn = box.querySelector("#watch-sort-dir");
  if (dirBtn) dirBtn.addEventListener("click", () => { watchSort.dir = -watchSort.dir; renderWatchlist(); });
  box.querySelectorAll("[data-star]").forEach(btn => btn.addEventListener("click", () => {
    const code = btn.dataset.star;
    watchlist.has(code) ? watchlist.delete(code) : watchlist.add(code);
    try { localStorage.setItem("tidebot-watchlist", JSON.stringify([...watchlist])); } catch (err) {}
    renderRanking(); renderWatchlist();
  }));
  box.querySelectorAll("[data-remove]").forEach(btn => btn.addEventListener("click", () => {
    watchlist.delete(btn.dataset.remove);
    try { localStorage.setItem("tidebot-watchlist", JSON.stringify([...watchlist])); } catch (err) {}
    renderRanking(); renderWatchlist(); renderWatchSuggest();
  }));
  box.querySelectorAll("[data-holding]").forEach(inp => inp.addEventListener("input", () => {
    const code = inp.dataset.code;
    const s = STOCKS.find(x => x.code === code);
    TRIAL[code] = {...trialOf(code)};
    TRIAL[code][inp.dataset.holding] = inp.value === "" ? "" : Number(inp.value);
    if (inp.dataset.holding === "cost") {
      TRIAL[code].costAuto = false; // 手動改成本後不再自動覆蓋
    } else if (s && (!(Number(TRIAL[code].cost) > 0) || TRIAL[code].costAuto)) {
      const ac = autoCostOf(s);
      if (ac) {
        TRIAL[code].cost = ac;
        TRIAL[code].costAuto = true;
        const costInp = box.querySelector(`[data-holding="cost"][data-code="${code}"]`);
        if (costInp) costInp.value = ac;
      }
    }
    saveTrial();
    const out = box.querySelector(`[data-holding-result="${code}"]`);
    if (s && out) out.innerHTML = holdingResultHtml(s);
  }));
  box.querySelectorAll("[data-add-inventory]").forEach(btn =>
    btn.addEventListener("click", () => {
      const code = btn.dataset.addInventory;
      const h = trialOf(code);
      const lots = Math.max(0, Number(h.lots) || 0), shares = Math.max(0, Number(h.shares) || 0);
      const s = STOCKS.find(x => x.code === code);
      // 用畫面上顯示/已同步的成本價加入，不在按下瞬間換成另一個價
      const cost = Number(h.cost) > 0 ? Number(h.cost)
        : (s ? autoCostOf(s) : null) || 0;
      if (lots * 1000 + shares <= 0 || cost <= 0) {
        alert("請先填張數/股數，再加入庫存。");
        return;
      }
      HOLDINGS[code] = {lots: lots || "", shares: shares || "", cost, note: (HOLDINGS[code] && HOLDINGS[code].note) || ""};
      saveHoldings();
      renderWatchlist(); renderInventory();
    }));
}

function renderWatchlist() {
  ensureLiveQuoteTimer();
  if (currentView === "watchlist") refreshLiveQuotes();
  const rows = STOCKS.filter(s => watchlist.has(s.code));
  $("#watch-empty").hidden = rows.length > 0;
  renderWatchCards($("#watch-cards"), rows);
  if (rows.length && typeof KLINE !== "undefined" && !KLINE && typeof loadDetailData === "function")
    loadDetailData().then(() => renderWatchlist());
}

/* 自選股每檔四面白話分析：只用站上已有公開資料，缺值誠實標示、不推估 */
function watchAnalysis(s) {
  const isEtf = isEtfStock(s);
  const peers = !isEtf && s.industry ? STOCKS.filter(x => x.industry === s.industry && isNum(x.changePct)) : [];
  const peerAvg = peers.length ? peers.reduce((a, x) => a + x.changePct, 0) / peers.length : null;
  const peerRank = peers.length && isNum(s.changePct)
    ? peers.slice().sort((a, b) => b.changePct - a.changePct).findIndex(x => x.code === s.code) + 1 : null;
  const etfMcap = isNum(s.close) && isNum(s.sharesOutstanding) ? s.close * s.sharesOutstanding / 1e5 : null;
  const etfPrem = isNum(s.etfPremium) ? s.etfPremium
    : (isNum(s.close) && isNum(s.etfNav) && s.etfNav ? (s.close / s.etfNav - 1) * 100 : null);
  const industry = isEtf
    ? `${esc(s.name)}是${etfKind(s)[0]}，${etfKind(s)[1]}。` +
      (s.etfIndex ? `追蹤標的：${esc(s.etfIndex)}。` : "") +
      `槓桿倍數：${etfLeverage(s)}。` +
      (etfMcap ? `目前規模約 ${fmtInt(etfMcap)} 億元。` : "") +
      (isNum(s.changePct) ? `今天${s.changePct >= 0 ? "上漲" : "下跌"} ${fmt(Math.abs(s.changePct), 2)}%。` : "")
    : s.industry && peers.length
    ? `今天${esc(s.industry)}共 ${peers.length} 檔，平均${peerAvg >= 0 ? "上漲" : "下跌"} ${fmt(Math.abs(peerAvg), 2)}%。` +
      `${esc(s.name)}今天${s.changePct >= 0 ? "上漲" : "下跌"} ${fmt(Math.abs(s.changePct), 2)}%，在同產業排第 ${peerRank} 名。` +
      (s.changePct > peerAvg
        ? `也就是說，它今天比大多數同業還強，買盤有往這檔集中。`
        : `它今天沒有比同業突出，要先看整個產業的資金有沒有回來。`)
    : "產業分類資料不足，無法做同業比較。";
  const fund = [];
  if (isEtf) {
    if (isNum(s.etfNav)) fund.push(`預估淨值 ${fmt(s.etfNav)} 元、市價 ${isNum(s.close) ? fmt(s.close) : "—"} 元` +
      (isNum(etfPrem) ? `，折溢價 ${etfPrem >= 0 ? "+" : ""}${fmt(etfPrem)}%` : ""));
    else if (isNum(etfPrem)) fund.push(`折溢價 ${etfPrem >= 0 ? "+" : ""}${fmt(etfPrem)}%`);
    if (etfMcap) fund.push(`規模約 ${fmtInt(etfMcap)} 億元`);
    const yld = isNum(s.dividendYieldCalc) ? s.dividendYieldCalc : s.dividendYield;
    if (isNum(s.dividendCashAnnual) && s.dividendCashAnnual > 0)
      fund.push(`近一年配息合計 ${fmt(s.dividendCashAnnual)} 元` +
        (s.dividendFreq ? `（${esc(s.dividendFreq)}）` : "") +
        (isNum(yld) ? `，現金殖利率約 ${fmt(yld)}%` : ""));
    else if (isNum(yld)) fund.push(`現金殖利率約 ${fmt(yld)}%`);
    const tops = Array.isArray(s.etfTopHoldings) ? s.etfTopHoldings : [];
    if (tops.length) fund.push(`前十大成分股以 ${tops.slice(0, 3).map(h => esc(h.name || h.code)).join("、")} 為主`);
  }
  if (!isEtf && isNum(s.revenueMonthYoY))
    fund.push(`最新一個月營收比去年同月${s.revenueMonthYoY >= 0 ? "成長" : "衰退"} ${fmt(Math.abs(s.revenueMonthYoY), 1)}%` +
      (isNum(s.revenueCumYoY) ? `，今年累計營收比去年同期${s.revenueCumYoY >= 0 ? "成長" : "衰退"} ${fmt(Math.abs(s.revenueCumYoY), 1)}%` : ""));
  if (!isEtf && isNum(s.epsQuarter))
    fund.push(`最新一季每股賺 ${fmt(s.epsQuarter)} 元` +
      (isNum(s.epsYoY) ? `，比去年同季${s.epsYoY >= 0 ? "多賺" : "少賺"} ${fmt(Math.abs(s.epsYoY), 1)}%` : "") +
      (isNum(s.epsCumulative) ? `；今年累計每股賺 ${fmt(s.epsCumulative)} 元` +
        (isNum(s.epsCumVsLastYearPct) ? `，已經達到去年全年的 ${fmt(s.epsCumVsLastYearPct, 0)}%` : "") : ""));
  if (!isEtf && isNum(s.grossMargin))
    fund.push(`毛利率 ${fmt(s.grossMargin, 1)}%（賣 100 元的東西，扣掉成本先賺 ${fmt(s.grossMargin, 1)} 元）` +
      (isNum(s.grossMarginStreak) && s.grossMarginStreak !== 0
        ? `，已經連續 ${Math.abs(s.grossMarginStreak)} 季${s.grossMarginStreak > 0 ? "變好" : "變差"}` : "") +
      (isNum(s.operatingMargin) ? `，營益率 ${fmt(s.operatingMargin, 1)}%、淨利率 ${fmt(s.netMargin, 1)}%` : ""));
  if (!isEtf && isNum(s.pe))
    fund.push(`本益比 ${fmt(s.pe, 1)} 倍，意思是照現在的獲利速度，股價大約要 ${fmt(s.pe, 0)} 年才回本，數字越低通常越便宜`);
  const fundJudge = isEtf
    ? (isNum(etfPrem) && etfPrem > 1 ? "溢價偏高，買進等於買貴，先等折溢價收斂再考慮。"
      : /L$|R$/.test(s.code) ? "槓桿/反向每日再平衡有複利耗損，適合短線、不適合長期抱。"
      : "看 ETF 先看追蹤標的、折溢價與規模，配息不保證每次一樣多。")
    : isNum(s.revenueMonthYoY) && isNum(s.epsYoY) && s.revenueMonthYoY > 0 && s.epsYoY > 0
    ? "營收和獲利一起成長，公司是真的有在賺錢，不是只有股價在漲。"
    : isNum(s.revenueMonthYoY) && s.revenueMonthYoY > 0
      ? "營收有成長，但獲利還沒完全跟上，要看毛利率能不能改善。"
      : "營收動能還不明顯，先等下個月營收和下一季財報出來再判斷。";
  const fundamental = fund.length ? fund.join("。") + "。" + fundJudge
    : isEtf ? "淨值、折溢價與配息資料每日盤後自動更新，更新後顯示。" + fundJudge
    : "基本面資料累積中，暫未提供。";
  const closes = ((typeof KLINE !== "undefined" && KLINE && KLINE.series && KLINE.series[s.code]) || [])
    .map(a => a && a[3]).filter(isNum);
  const maOf = (n, fallback) => closes.length >= n
    ? closes.slice(-n).reduce((a, b) => a + b, 0) / n : fallback;
  const maList = [["5 日線（短線）", maOf(5, s.ma5)], ["月線", maOf(20, s.ma20)],
    ["季線", maOf(60, s.ma60)], ["半年線", maOf(120, s.ma120)], ["年線（長線）", maOf(240, s.ma240)]]
    .filter(([, v]) => isNum(v) && isNum(s.close));
  const above = maList.filter(([, v]) => s.close > v);
  const tech = [];
  if (maList.length)
    tech.push(`股價 ${fmt(s.close, 1)} 元，站在 ${maList.length} 條平均線中的 ${above.length} 條上面` +
      (above.length === maList.length ? "，短線到長線方向一致，趨勢偏強"
        : above.length === 0 ? "，短線到長線都還沒轉強"
        : `；還沒站上的有${maList.filter(([,v]) => s.close <= v).map(([l]) => l).join("、")}`) +
      `（月線在 ${fmt(maOf(20, s.ma20), 1)} 元，是短線重要的防守位置）`);
  if (isNum(s.rsi))
    tech.push(`RSI ${fmt(s.rsi, 0)}` + (s.rsi > 90 ? "，已經超過 90，短線漲太快、容易回檔，追高要小心"
      : s.rsi >= 70 ? "，偏熱，短線漲勢強但也比較容易震盪"
      : s.rsi <= 30 ? "，偏冷，短線跌深" : "，在中間範圍，沒有過熱也沒有過冷"));
  if (isNum(s.volumeRatio))
    tech.push(`今天成交量是平常的 ${fmt(s.volumeRatio, 2)} 倍` +
      (s.volumeRatio >= 1.5 ? "，量有放大，代表今天有人積極進場" : s.volumeRatio < 0.7 ? "，量縮，觀望氣氛濃" : "，量能正常"));
  if (s.breakMa20) tech.push("今天剛突破月線，是短線轉強的訊號");
  if (s.kdGolden) tech.push("KD 出現黃金交叉，短線動能轉強");
  const technical = tech.length ? tech.join("。") + "。" : "技術面資料累積中，暫未提供。";
  const chip = [];
  if (isNum(s.brokerMainNet) || isNum(s.foreignNet)) {
    const who = [];
    if (isNum(s.brokerMainNet)) who.push(`主力（大戶券商）${s.brokerMainNet >= 0 ? "買超" : "賣超"} ${fmtInt(Math.abs(s.brokerMainNet))} 張`);
    if (isNum(s.foreignNet)) who.push(`外資${s.foreignNet >= 0 ? "買超" : "賣超"} ${fmtInt(Math.abs(s.foreignNet))} 張`);
    if (isNum(s.trustNet) && Math.abs(s.trustNet) >= 1) who.push(`投信${s.trustNet >= 0 ? "買超" : "賣超"} ${fmtInt(Math.abs(s.trustNet))} 張`);
    chip.push("今天" + who.join("、"));
  }
  if (isNum(s.brokerBuySellDiff))
    chip.push(`買賣家數差 ${signed(s.brokerBuySellDiff, 0)} 間` +
      (s.brokerBuySellDiff < 0 ? "，負數代表籌碼集中到少數大戶手上，通常是有人在默默收集"
        : s.brokerBuySellDiff > 0 ? "，正數代表籌碼分散到很多散戶手上，要小心大戶出貨" : "，籌碼集中度持平"));
  if (isNum(s.marginChange) && s.marginChange !== 0)
    chip.push(`融資${s.marginChange > 0 ? "增加" : "減少"} ${fmtInt(Math.abs(s.marginChange))} 張` +
      (s.marginChange > 0 ? "（散戶借錢買進變多）" : "（散戶借錢買的部位在退場）"));
  if (isNum(s.foreignHoldingRatio) || isNum(s.bigHolder400Ratio)) {
    const hold = [];
    if (isNum(s.foreignHoldingRatio)) hold.push(`外資持有 ${fmt(s.foreignHoldingRatio, 2)}%`);
    if (isNum(s.bigHolder400Ratio)) hold.push(`400 張以上大戶持有 ${fmt(s.bigHolder400Ratio, 2)}%`);
    chip.push(hold.join("、"));
  }
  const chipJudge = isNum(s.brokerMainNet) && isNum(s.foreignNet) && s.brokerMainNet > 0 && s.foreignNet > 0
    ? "主力跟外資站在同一邊買，籌碼面偏多。"
    : isNum(s.brokerMainNet) && isNum(s.foreignNet) && s.brokerMainNet < 0 && s.foreignNet < 0
      ? "主力跟外資站在同一邊賣，籌碼面偏空，先看賣壓什麼時候停。"
      : "主力跟外資方向不一致，還看不出誰在主導，先觀察幾天。";
  const chipText = chip.length ? chip.join("。") + "。" + chipJudge : "籌碼資料未提供，不推估。";
  const good = [], risk = [];
  if (!isEtf && isNum(s.changePct) && isNum(peerAvg) && s.changePct > peerAvg) good.push("今天比同產業大多數股票還強");
  else if (!isEtf && isNum(s.changePct) && isNum(peerAvg)) risk.push("今天沒有比同產業突出");
  if (!isEtf && isNum(s.revenueMonthYoY) && s.revenueMonthYoY > 0 && isNum(s.epsYoY) && s.epsYoY > 0)
    good.push("營收和獲利都在成長，公司有真本事");
  else if (!isEtf && isNum(s.revenueMonthYoY) && s.revenueMonthYoY <= 0) risk.push("營收成長慢下來了");
  if (isEtf && isNum(etfPrem) && etfPrem > 1) risk.push(`折溢價 +${fmt(etfPrem)}%，溢價偏高`);
  if (isEtf && etfMcap && etfMcap < 20) risk.push("規模偏小，留意流動性與折溢價");
  if (maList.length && above.length >= Math.ceil(maList.length * 0.6))
    good.push(`股價站在 ${maList.length} 條平均線中的 ${above.length} 條上面，趨勢方向一致`);
  else if (maList.length)
    risk.push(`股價只站在 ${maList.length} 條平均線中的 ${above.length} 條上面，還沒真正轉強`);
  if (isNum(s.rsi) && s.rsi > 90) risk.push("短線漲太快（RSI 超過 90），容易回檔");
  if (isNum(s.brokerMainNet) && isNum(s.foreignNet) && s.brokerMainNet > 0 && s.foreignNet > 0)
    good.push("主力跟外資都在買");
  else if (isNum(s.brokerMainNet) && isNum(s.foreignNet) && s.brokerMainNet < 0 && s.foreignNet < 0)
    risk.push("主力跟外資都在賣");
  else risk.push("主力跟外資方向不一樣，還看不出誰在主導");
  if (isNum(s.brokerBuySellDiff) && s.brokerBuySellDiff < 0) good.push("籌碼集中在大戶手上");
  const verdict = good.length >= 3 && good.length > risk.length ? "整體偏多"
    : risk.length >= 3 && risk.length > good.length ? "整體先保守看待" : "好壞都有，先不要急著下結論";
  // 綜合整理照阿嘉文章範例：籌碼開頭→估值→風險→接下來看什麼
  const composite = (() => {
    const parts = [];
    const _fc2 = holdChangeOf(s, "foreign"), _bc2 = holdChangeOf(s, "big400");
    if (isNum(s.foreignHoldingRatio))
      parts.push(`外資持股 ${fmt(s.foreignHoldingRatio)}%` +
        (isNum(_fc2.v) ? `，較${_fc2.label}${_fc2.v>=0?"增加":"減少"} ${fmt(Math.abs(_fc2.v))} 個百分點` : "") +
        `，${isNum(_fc2.v) && _fc2.v > 0 ? "外資買盤是近期主要支撐力量" : "外資動向要持續觀察"}`);
    if (isNum(s.bigHolder400Ratio))
      parts.push(`400 張以上大戶持股 ${fmt(s.bigHolder400Ratio)}%` +
        (isNum(_bc2.v) ? `，較${_bc2.label}${_bc2.v>=0?"回升":"退潮"} ${fmt(Math.abs(_bc2.v))} 個百分點，${_bc2.v>=0?"籌碼不再單邊流失":"籌碼有鬆動跡象"}` : ""));
    parts.push(`${esc(s.name)}${verdict}` +
      (good.length ? `，好的地方：${good.join("；")}` : "，目前還看不到明顯的好消息"));
    if (isNum(s.pe) && isNum(s.close))
      parts.push(`股價 ${fmt(s.close)} 元，本益比約 ${fmt(s.pe,1)} 倍` +
        (s.pe < 12 ? "，落在相對便宜區間，便宜有它的理由，要看獲利能不能延續" :
         s.pe > 30 ? "，評價不便宜，市場已把成長算進去，容錯率低" : "，評價中性"));
    if (risk.length) parts.push(`要注意的地方：${risk.join("；")}`);
    parts.push(isEtf
      ? `接下來看三件事：一、折溢價有沒有收斂，溢價太高不要追；二、股價能不能守住月線 ${isNum(maOf(20, s.ma20)) ? fmt(maOf(20, s.ma20),1) + " 元" : ""}；三、主力跟外資是不是連續幾天站在同一邊。訊號變強再積極一點，變弱就先保守`
      : `接下來看三件事：一、營收和獲利能不能繼續成長；二、股價能不能帶量站穩月線 ${isNum(maOf(20, s.ma20)) ? fmt(maOf(20, s.ma20),1) + " 元" : ""}；三、400 張大戶持股是否延續回升、主力跟外資是不是站在同一邊。訊號變強再積極一點，變弱就先保守`);
    return parts.join("。") + "。";
  })();
  /* 各段配圖、講一段接一張圖（Chia 2026-12-22「都要搭配圖表」「講一段一個
     圖表」）：只用已載入的 STOCKS 數字，缺資料不畫、不編造；ETF 不配
     營收/EPS/本益比/同業圖。文字與數字不變，只交錯插入圖表。 */
  const nm = `${esc(s.name)}（${esc(s.code)}）`;
  const pctRow = (label, v, dec) => ({label, value: isNum(v) ? v : null,
    text: isNum(v) ? signed(v, dec === undefined ? 1 : dec) + "%" : ""});
  const lotsRow = (label, v) => ({label, value: isNum(v) ? v : null,
    text: isNum(v) ? signed(v, 0) + " 張" : ""});
  let industryChart = "";
  if (isEtf) {
    industryChart = anaEtfScaleChart(s);
  } else if (peers.length >= 2) {
    const topPeers = peers.slice()
      .sort((a, b) => (b.turnoverValue || 0) - (a.turnoverValue || 0)).slice(0, 6);
    if (!topPeers.some(x => x.code === s.code)) topPeers.push(s);
    industryChart = anaBars(
      `圖：${nm}與同業今日漲跌（${esc(s.industry || "")}，%）`,
      topPeers.map(x => pctRow(x.name, x.changePct, 2)),
      `紅柱上漲、綠柱下跌，依成交值取同業前幾名；${esc(s.name)}今天` +
      `${isNum(s.changePct) ? signed(s.changePct, 2) + "%" : "—"}，` +
      `在同產業排第 ${peerRank === null ? "—" : peerRank} 名。`);
  }
  const fundChartOf = t => {
    /* 財報指標統一用歷史走勢、跟個股頁下方財務圖表同一種表示，不再上面
       快照橫條、下面線圖（Chia 2026-12-22）；歷史未載入才退回快照橫條。 */
    const fe = (typeof FIN !== "undefined" && FIN && FIN.stocks) ? FIN.stocks[s.code] : null;
    const fq = (typeof FIN !== "undefined" && FIN && FIN.quarters) || [];
    if (/^最新一個月營收/.test(t)) return anaLongShortRev(s, fe, 205,
      anaVertical(`圖：${nm}營收成長（%）`,
      [pctRow("月營收年增", s.revenueMonthYoY),
       pctRow("累計營收年增", s.revenueCumYoY)],
      "紅柱成長、綠柱衰退；單月與累計都為紅柱時，營收動能比較扎實，一紅一綠時要看哪個先轉向。",
      v => fmt(v) + "%"));
    if (/^最新一季每股賺/.test(t)) return (fe && anaQyChart({key: `watch:${s.code}:eps`,
      quarters: fq,
      title: m => `圖：${nm}${m === "y" ? "年" : "單季"} EPS（${m === "y" ? "近6年" : "近3年12季"}，元）`,
      series: [{name: "EPS", color: "#f59e0b", type: "bar", colorBySign: true,
        values: fe.eps, fmt: v => fmt(v) + " 元", how: "sum"}],
      note: "每一根柱子是一季賺的錢（紅正綠負）；柱子逐季變高時獲利在成長，變矮或轉綠時獲利在退步。"})) ||
      anaVertical(`圖：${nm}每股盈餘 EPS（元）`,
      [{label: "最新單季", value: isNum(s.epsQuarter) ? s.epsQuarter : null,
        text: isNum(s.epsQuarter) ? fmt(s.epsQuarter) + " 元" : ""},
       {label: "今年累計", value: isNum(s.epsCumulative) ? s.epsCumulative : null,
        text: isNum(s.epsCumulative) ? fmt(s.epsCumulative) + " 元" : ""}],
      "柱子是每股賺的錢（紅正綠負）；累計 EPS 越接近去年全年，獲利進度越超前。",
      v => fmt(v) + " 元");
    if (/^毛利率/.test(t)) return (fe && anaQyChart({key: `watch:${s.code}:rates`,
      quarters: fq,
      title: m => `圖：${nm}三率走勢（${m === "y" ? "近6年平均" : "近3年12季"}，%）`,
      series: [
        {name: "毛利率", color: "#38bdf8", type: "line", values: fe.gm, fmt: v => fmt(v) + "%", how: "avg"},
        {name: "營業利益率", color: "#f59e0b", type: "line", values: fe.om, fmt: v => fmt(v) + "%", how: "avg"},
        {name: "淨利率", color: "#34d399", type: "line", values: fe.nm, fmt: v => fmt(v) + "%", how: "avg"}],
      note: "賣 100 元最後留下多少：毛利率看產品賺不賺錢，淨利率看扣完所有費用剩多少；三條線一起往上時賺的比例在變好，一起往下時在變差。"})) ||
      anaVertical(`圖：${nm}三率（%）`,
      [{label: "毛利率", value: isNum(s.grossMargin) ? s.grossMargin : null, color: "#38bdf8"},
       {label: "營業利益率", value: isNum(s.operatingMargin) ? s.operatingMargin : null, color: "#f59e0b"},
       {label: "淨利率", value: isNum(s.netMargin) ? s.netMargin : null, color: "#34d399"}],
      "賣 100 元最後留下多少：毛利率看產品賺不賺錢，淨利率看扣完所有費用剩多少。",
      v => fmt(v) + "%");
    if (/^本益比/.test(t)) {
      const peChart = anaPeChart(s, "watch", 205,
        "跟自己過去比：本益比在低檔相對便宜、在高檔相對昂貴，要搭配獲利能不能延續一起看。");
      if (peChart) return peChart;
      return anaVertical(`圖：${nm}本益比（倍）`,
      [{label: "本益比", value: isNum(s.pe) ? s.pe : null, color: "#a78bfa"}],
      "照現在獲利速度約幾年回本；數字越低通常越便宜，但要搭配獲利能不能延續。",
      v => fmt(v, 1) + " 倍");
    }
    if (/^(預估淨值|折溢價)/.test(t)) return anaEtfNavChart(s);
    if (/^規模約/.test(t)) return anaBars(`圖：${nm}折溢價（%）`,
      [pctRow("折溢價", etfPrem, 2)],
      "正值是溢價（市價比淨值貴）、負值是折價；溢價太高不要追。");
    if (/配息|殖利率/.test(t))
      return anaDividend8y(s, anaEtfDividendFallback(s));
    if (/^前十大成分股/.test(t)) return anaEtfHoldingsChart(s);
    return "";
  };
  const techChartOf = t => {
    if (/^股價 /.test(t)) return anaBars(`圖：${nm}股價相對各均線位置（%）`,
      maList.map(([label, v]) => {
        const dev = isNum(s.close) && v ? (s.close / v - 1) * 100 : null;
        return {label: label.replace(/（.*?）/g, ""), value: dev,
          text: isNum(dev) ? signed(dev, 1) + "%（" + fmt(v, 1) + " 元）" : ""};
      }),
      "紅柱代表股價在該均線之上、綠柱在之下；站上的均線越多，趨勢越整齊。");
    if (/^RSI /.test(t)) return anaBars(`圖：${nm}RSI`,
      [{label: "RSI", value: isNum(s.rsi) ? s.rsi : null,
        text: isNum(s.rsi) ? fmt(s.rsi, 0) : "", color: "#f59e0b"},
       {label: "偏熱參考", value: 70, text: "70", color: "#64748b"},
       {label: "偏冷參考", value: 30, text: "30", color: "#64748b"}],
      "RSI 越接近 70 以上越偏熱、越接近 30 以下越偏冷；灰柱是參考門檻，不是這檔的數字。",
      {positive: true});
    if (/^今天成交量/.test(t)) return anaBars(`圖：${nm}今日量比（倍）`,
      [{label: "今天", value: isNum(s.volumeRatio) ? s.volumeRatio : null,
        text: isNum(s.volumeRatio) ? fmt(s.volumeRatio, 2) + " 倍" : "",
        color: "#f59e0b"},
       {label: "平常", value: 1, text: "1.00 倍", color: "#64748b"}],
      "今天成交量是平常的幾倍；灰柱是平常水準（1 倍），橘柱高於灰柱時量有放大，低於灰柱時量縮。",
      {positive: true});
    if (/^今天剛突破月線/.test(t)) return anaBars(`圖：${nm}股價 vs 月線（元）`, [
      {label: "股價", value: isNum(s.close) ? s.close : null,
       text: isNum(s.close) ? fmt(s.close) + " 元" : "", color: "#f59e0b"},
      {label: "月線", value: isNum(maOf(20, s.ma20)) ? maOf(20, s.ma20) : null,
       text: isNum(maOf(20, s.ma20)) ? fmt(maOf(20, s.ma20), 1) + " 元" : "",
       color: "#38bdf8"}],
      "股價剛站上月線，是短線轉強訊號；守得住月線，訊號才算成立。",
      {positive: true});
    if (/^KD /.test(t)) return anaBars(`圖：${nm}KD 指標`, [
      {label: "K值", value: isNum(s.kdK) ? s.kdK : null,
       text: isNum(s.kdK) ? fmt(s.kdK, 1) : "", color: "#f59e0b"},
      {label: "D值", value: isNum(s.kdD) ? s.kdD : null,
       text: isNum(s.kdD) ? fmt(s.kdD, 1) : "", color: "#38bdf8"}],
      "K 線由下往上穿過 D 線是黃金交叉，短線動能轉強。", {positive: true});
    return "";
  };
  const holdingsRows = () => [
    {label: "外資持股", value: isNum(s.foreignHoldingRatio) ? s.foreignHoldingRatio : null,
     text: isNum(s.foreignHoldingRatio) ? fmt(s.foreignHoldingRatio) + "%" : "",
     color: "#38bdf8"},
    {label: "400張大戶", value: isNum(s.bigHolder400Ratio) ? s.bigHolder400Ratio : null,
     text: isNum(s.bigHolder400Ratio) ? fmt(s.bigHolder400Ratio) + "%" : "",
     color: "#f59e0b"}];
  const chipChartOf = t => {
    if (/^今天/.test(t)) return anaBars(`圖：${nm}今日誰在買、誰在賣（張）`,
      [lotsRow("主力", s.brokerMainNet), lotsRow("外資", s.foreignNet),
       lotsRow("投信", isNum(s.trustNet) && Math.abs(s.trustNet) >= 1 ? s.trustNet : null)],
      "紅柱買超、綠柱賣超；主力跟外資同向時籌碼方向比較明確，反向時先看誰續買、誰續賣。");
    if (/^買賣家數差/.test(t)) return anaBars(`圖：${nm}買賣家數差（間）`,
      [{label: "家數差", value: isNum(s.brokerBuySellDiff) ? s.brokerBuySellDiff : null,
        text: isNum(s.brokerBuySellDiff) ? signed(s.brokerBuySellDiff, 0) + " 間" : ""}],
      "負值（綠柱往左）代表籌碼集中到少數大戶手上；正值代表分散到很多散戶手上。");
    if (/^融資/.test(t)) return anaBars(`圖：${nm}融資增減（張）`,
      [lotsRow("融資增減", s.marginChange)],
      "紅柱是融資增加（散戶借錢買進變多）、綠柱是融資減少（借錢買的部位在退場）。");
    if (/持有/.test(t)) return anaHoldingsTable(s, anaBars(`圖：${nm}持股結構（%）`, holdingsRows(),
      "外資與 400 張以上大戶各持有多少比例；大戶占比越高，籌碼越集中在大戶手上。",
      {positive: true}));
    return "";
  };
  const mixSentences = (sentences, chartOf, tail) => {
    const parts = [];
    sentences.forEach(t => parts.push(t.endsWith("。") ? t : t + "。", chartOf(t)));
    if (tail) parts.push(tail);
    return anaMix(...parts);
  };
  const [indA, indB] = anaSplitBefore(industry, isEtf
    ? ["目前規模約", "今天上漲", "今天下跌"]
    : ["也就是說", "它今天沒有比同業突出"]);
  const _fc = holdChangeOf(s, "foreign"), _bc = holdChangeOf(s, "big400");
  const compositeChart = anaBars(`圖：${nm}持股變化（較${_fc.label}，百分點）`,
    [{label: "外資持股", value: isNum(_fc.v) ? _fc.v : null,
      text: isNum(_fc.v) ? signed(_fc.v) + " pp" : ""},
     {label: "400張大戶", value: isNum(_bc.v) ? _bc.v : null,
      text: isNum(_bc.v) ? signed(_bc.v) + " pp" : ""}],
    "紅柱代表持股比增加、綠柱代表減少（外資較昨日、400張較上週；日/週值未到時以較舊比較備援，標籤如實顯示）；外資與大戶同向增減時籌碼訊號比較明確，反向時訊號互相抵銷。");
  // 缺持股變化資料時不畫（籌碼面已有持股結構圖，不重複同一張）
  const [compA, compB] = anaSplitBefore(composite, `${esc(s.name)}${verdict}`);
  const sec = (title, bodyHtml) =>
    `<div class="watch-analysis-sec plain-sec"><h4>${title}</h4>${bodyHtml}</div>`;
  return `<div class="watch-analysis-in-card">
    <div class="watch-group-title">${isEtf ? "分析（ETF面／規模與配息／技術面／籌碼面）" : "分析（產業面／基本面／技術面／籌碼面）"}</div>
    <div class="watch-analysis-grid">
      ${sec(isEtf ? "ETF面" : "產業面", anaMix(indA, industryChart, indB))}
      ${sec(isEtf ? "規模與配息" : "基本面",
        fund.length ? mixSentences(fund, fundChartOf, fundJudge) : anaList(fundamental))}
      ${sec("技術面", tech.length ? mixSentences(tech, techChartOf) : anaList(technical))}
      ${sec("籌碼面", chip.length ? mixSentences(chip, chipChartOf, chipJudge) : anaList(chipText))}
    </div>
    <div class="watch-composite plain-sec plain-key"><h4>📌 綜合整理</h4>${anaMix(compA, compositeChart, compB)}</div>
    <p class="hint">依公開資料規則生成，僅供研究參考，非投資買賣建議。</p>
  </div>`;
}

/* 自選股：輸入股號或名稱搜尋加入（建議清單點選、Enter 或按鈕加入第一筆符合） */
function watchSearch(q) {
  q = String(q || "").trim().toLowerCase();
  if (!q) return [];
  const exact = [], starts = [], includes = [];
  STOCKS.forEach(s => {
    const code = String(s.code).toLowerCase(), name = String(s.name || "").toLowerCase();
    if (code === q || name === q) exact.push(s);
    else if (code.startsWith(q) || name.startsWith(q)) starts.push(s);
    else if (code.includes(q) || name.includes(q)) includes.push(s);
  });
  return exact.concat(starts, includes).slice(0, 12);
}
function addToWatchlist(code) {
  const s = STOCKS.find(x => x.code === code);
  const msg = $("#watch-add-msg");
  if (!s) { if (msg) msg.textContent = "找不到這個股號或名稱"; return false; }
  if (watchlist.has(code)) {
    if (msg) msg.textContent = `${s.code} ${s.name} 已在自選股`;
    return false;
  }
  watchlist.add(code);
  try { localStorage.setItem("tidebot-watchlist", JSON.stringify([...watchlist])); } catch (err) {}
  if (msg) msg.textContent = `已加入 ${s.code} ${s.name}`;
  renderRanking(); renderWatchlist();
  return true;
}
function renderWatchSuggest() {
  const box = $("#watch-suggest"), input = $("#watch-search");
  if (!box || !input) return;
  const q = input.value.trim();
  if (!q) { box.hidden = true; box.innerHTML = ""; return; }
  const hits = watchSearch(q);
  box.innerHTML = hits.length ? hits.map(s =>
    `<button type="button" class="watch-suggest-item" data-watch-add="${esc(s.code)}">
       <span>${esc(s.name)}</span><span class="code">${esc(s.code)}${s.industry ? "・" + esc(s.industry) : ""}</span>
       <span class="state${watchlist.has(s.code) ? " added" : ""}">${watchlist.has(s.code) ? "已加入" : "＋加入"}</span>
     </button>`).join("")
    : `<div class="watch-suggest-item">找不到「${esc(q)}」，請確認股號或名稱</div>`;
  box.hidden = false;
  box.querySelectorAll("[data-watch-add]").forEach(btn => btn.addEventListener("click", () => {
    if (addToWatchlist(btn.dataset.watchAdd)) {
      input.value = ""; renderWatchSuggest(); input.focus();
    } else renderWatchSuggest();
  }));
}
function submitWatchAdd() {
  const input = $("#watch-search"), msg = $("#watch-add-msg");
  const q = input.value.trim();
  if (!q) { if (msg) msg.textContent = "請先輸入股號或名稱"; input.focus(); return; }
  const hits = watchSearch(q);
  if (!hits.length) { if (msg) msg.textContent = `找不到「${q}」，請確認股號或名稱`; renderWatchSuggest(); return; }
  if (addToWatchlist(hits[0].code)) { input.value = ""; renderWatchSuggest(); }
  else renderWatchSuggest();
  input.focus();
}
$("#watch-search").addEventListener("input", () => {
  $("#watch-add-msg").textContent = ""; renderWatchSuggest();
});
$("#watch-search").addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); submitWatchAdd(); }
  if (e.key === "Escape") { $("#watch-suggest").hidden = true; }
});
$("#watch-add-btn").addEventListener("click", submitWatchAdd);
document.addEventListener("click", (e) => {
  if (!e.target.closest(".watch-add")) $("#watch-suggest").hidden = true;
});

/* ================= 籌碼白話分析 =================
   只講籌碼重點、不複雜：主力／外資買賣超、融資融券增減（附券資比）、
   家數差、成交量、籌碼集中度、外資持股比與 400 張大戶持股比（含與上月
   增減）、技術面五日線／月線／季線／年線站上或跌破，最後一句白話判讀。
   主力（分點前15名）、家數差、集中度自動更新
   有值，缺漏誠實註明、不推估。 */
function buySell(v) { // 買超/賣超 + 張數
  if (!isNum(v)) return "資料未提供";
  if (v === 0) return "持平";
  return (v > 0 ? "買超 " : "賣超 ") + fmtInt(Math.abs(v)) + " 張";
}
function lotsWord(v) { // 大買/大賣（>=1,000 張）/買超/賣超
  if (!isNum(v)) return null;
  const a = Math.abs(v);
  if (v === 0) return "持平";
  return (v > 0 ? (a >= 1000 ? "大買 " : "買超 ") : (a >= 1000 ? "大賣 " : "賣超 ")) +
    fmtInt(a) + " 張";
}
function holdWord(cur, prev, changePp, label) {
  label = label || "上週";
  if (!isNum(cur)) return "尚無資料";
  if (!isNum(prev)) return `${fmt(cur)}%（週比較累積中）`;
  const d = isNum(changePp) ? changePp : cur - prev;
  const word = Math.abs(d) < 0.005 ? `與${label}持平`
    : `比${label}${d > 0 ? "增加" : "減少"} ${fmt(Math.abs(d))} 個百分點`;
  return `${fmt(cur)}%（${label} ${fmt(prev)}%，${word}）`;
}
/* 隔日沖分點說明：買超榜含市場慣稱隔日沖分點（無官方名單）＋
   前一交易日買超分點今日轉賣超（隔日反手模式），誠實標示判斷依據 */
/* 主力囤貨分點（Chia 2026-12-22：12/21 籌碼立即顯示前三名；
   幾天算囤貨每家不同、由系統判斷）：直接讀分點快取的歷史買超榜
   （前一交易日＋當日、之後累積近7日）即時計算，不等下一輪管線。
   自適應門檻：所需累計張數依股本（0.1%）與當日成交量（5%）取較小者，
   夾在 30～300 張之間——小股本/低量股門檻低、大股本/高量股門檻高；
   累計達門檻連續2日即初步跡象、3日以上主力囤貨；累計未達門檻但
   連續3日以上也列初步觀察（慢速囤貨）。非隔日沖分點、連續交易日
   進買超榜前15名才算，缺榜即中斷、不推估榜外買賣。取前三名。 */
const OVERNIGHT_BRANCHES = new Set(["凱基台北","凱基松山","富邦建國",
  "元大土城永寧","元大土城永","國票敦北法人","統一士林","群益金鼎大安",
  "中國信託忠孝","永豐金匯立"]);
function isOvernightBranch(n) {
  return OVERNIGHT_BRANCHES.has(n) || /(嘉義|虎尾)$/.test(n || "");
}
function accThreshold(s) {
  const cap = isNum(s.sharesOutstanding) && s.sharesOutstanding > 0
    ? s.sharesOutstanding * 0.001 : 200;
  const vol = isNum(s.volume) && s.volume > 0 ? s.volume * 0.05 : 200;
  return Math.max(30, Math.min(300, cap, vol));
}
function computeAccumulation(s, entry) {
  if (!entry || !entry.branchTopDate || !Array.isArray(entry.branchBuyTop)) return [];
  const hist = {};
  for (const item of entry.branchBuyHistory || [])
    if (Array.isArray(item) && item[0]) hist[item[0]] = item[1] || [];
  if (entry.prevBranchTopDate && entry.prevBranchBuyTop)
    hist[entry.prevBranchTopDate] = entry.prevBranchBuyTop;
  hist[entry.branchTopDate] = entry.branchBuyTop;
  const dates = Object.keys(hist).sort().slice(-7);
  if (dates.length < 2 || dates[dates.length - 1] !== entry.branchTopDate) return [];
  const byDate = {};
  for (const d of dates) {
    byDate[d] = {};
    for (const row of hist[d] || [])
      if (Array.isArray(row) && row[1] > 0) byDate[d][row[0]] = row[1];
  }
  // 均價：當日收盤＋前一交易日收盤（由漲跌幅回推）；更早日期無收盤就不給均價
  const closes = {};
  if (isNum(s.close)) {
    closes[entry.branchTopDate] = s.close;
    if (isNum(s.changePct) && s.changePct > -100)
      closes[dates[dates.length - 2]] = s.close / (1 + s.changePct / 100);
  }
  const thresh = accThreshold(s), out = [];
  for (const [name, todayNet] of Object.entries(byDate[entry.branchTopDate])) {
    if (isOvernightBranch(name)) continue;
    let days = 0, cum = 0, weighted = 0, priced = 0; const daily = [];
    for (let i = dates.length - 1; i >= 0; i--) {
      const net = byDate[dates[i]][name];
      if (!net) break;
      if (i < dates.length - 1) { // 與前一榜日期間隔過大視為不連續
        const gap = (Date.parse(dates[i + 1]) - Date.parse(dates[i])) / 86400000;
        if (gap > 4) break;
      }
      days++; cum += net; daily.unshift([dates[i], net]);
      if (isNum(closes[dates[i]])) { weighted += closes[dates[i]] * net; priced += net; }
    }
    if (days < 2) continue;
    // 前三名都顯示；自適應門檻決定標「主力囤貨」或「初步跡象」
    const item = {n: name, days, net: cum, todayNet,
      from: dates[dates.length - days], to: entry.branchTopDate,
      strong: days >= 3 && cum >= thresh, daily};
    if (isNum(s.sharesOutstanding) && s.sharesOutstanding > 0)
      item.sharePct = Math.round(cum / s.sharesOutstanding * 10000) / 100;
    if (priced === cum && cum > 0)
      item.avgPrice = Math.round(weighted / cum * 100) / 100;
    out.push(item);
  }
  out.sort((a, b) => (b.net / thresh - a.net / thresh) || (b.days - a.days));
  return out.slice(0, 3);
}

/* 囤貨估算均價：囤貨期間每日收盤價以當日買超張數加權（K線收盤優先，
   當日/前一日以現價與漲跌幅補）；缺任一日收盤就不給均價、不推估。 */
function accAvgPrice(s, x) {
  if (!Array.isArray(x.daily) || !x.daily.length)
    return isNum(x.avgPrice) ? x.avgPrice : null;
  const closes = {};
  if (typeof KLINE !== "undefined" && KLINE && KLINE.dates && KLINE.series) {
    const arr = KLINE.series[s.code] || [];
    KLINE.dates.forEach((d, i) => { if (arr[i] && isNum(arr[i][3])) closes[d] = arr[i][3]; });
  }
  if (isNum(s.close)) {
    closes[x.to] = s.close;
    if (isNum(s.changePct) && s.changePct > -100 && x.daily.length >= 2)
      closes[x.daily[x.daily.length - 2][0]] = s.close / (1 + s.changePct / 100);
  }
  let w = 0, t = 0;
  for (const [d, net] of x.daily) {
    if (!isNum(closes[d])) return isNum(x.avgPrice) ? x.avgPrice : null;
    w += closes[d] * net; t += net;
  }
  return t > 0 ? Math.round(w / t * 100) / 100 : null;
}
function accAvgText(s, x) {
  const avg = accAvgPrice(s, x);
  if (!isNum(avg)) return "";
  const vs = isNum(s.close) && avg ? (s.close / avg - 1) * 100 : null;
  return `估算均價 ${fmt(avg)} 元` +
    (isNum(vs) ? `（現價${vs >= 0 ? "高於" : "低於"}均價 ${fmt(Math.abs(vs), 1)}%）` : "");
}
function applyAccumulation(stocks, cache) {
  for (const s of stocks || []) {
    const acc = computeAccumulation(s, cache[s.code]);
    if (acc.length) s.accBuy = acc;
    else if (!Array.isArray(s.accBuy) || !s.accBuy.length) delete s.accBuy;
  }
}
function overnightNoteParts(s) {
  const parts = [];
  const branchDate = s.branchTopDate || "";
  const dataDate = (typeof META !== "undefined" && META && META.dataDate) || "";
  const isToday = branchDate && (!dataDate || branchDate === dataDate);
  const dayLabel = branchDate
    ? (isToday ? `當日（${esc(branchDate)}）` : `${esc(branchDate)}（分點資料尚未更新到 ${esc(dataDate)}）`)
    : "";
  if (Array.isArray(s.odBuy) && s.odBuy.length && isNum(s.odBuyNet) && s.odBuyNet > 0) {
    const names = s.odBuy.map(x => `${esc(x.n)}買超 ${fmtInt(x.net)} 張`).join("、");
    const share = isNum(s.odShare) ? `，合計占成交量 ${fmt(s.odShare, 1)}%` : "";
    const risk = isNum(s.odShare) && s.odShare >= 10
      ? "占比不低，這批買盤很可能隔天就走，追高要小心隔日賣壓"
      : "這類分點常隔天反手賣出，隔天要留意賣壓";
    parts.push(`${dayLabel}買盤有隔日沖分點：${names}${share}（隔日沖為市場慣稱、無官方名單，僅供風險提示），${risk}。`);
  } else if (branchDate) {
    parts.push(`${dayLabel}買超榜分點未見已知隔日沖分點，隔日沖賣壓相對低（隔日沖為市場慣稱、無官方名單；買超榜外無法判斷）。`);
  } else {
    parts.push(`${dataDate ? esc(dataDate) + " " : ""}分點資料尚未取得，無法判斷當日買盤是否為隔日沖分點。`);
  }
  if (Array.isArray(s.accBuy) && s.accBuy.length) {
    const names = s.accBuy.map(x =>
      `${esc(x.n)}連續 ${fmtInt(x.days)} 個交易日買超、已囤貨 ${fmtInt(x.net)} 張` +
      (accAvgText(s, x) ? `（${accAvgText(s, x)}，估算均價以每日收盤加權、非實際成交均價）` : "") +
      (isNum(x.sharePct) ? `，約占股本 ${fmt(x.sharePct)}%` : "") +
      `（${esc(x.from || "")}～${esc(x.to || branchDate)}，當日再買 ${fmtInt(x.todayNet)} 張）`).join("、");
    const strong = s.accBuy.some(x => x.strong || x.days >= 3);
    parts.push(`${strong ? "主力囤貨提醒" : "初步囤貨跡象"}（前${s.accBuy.length}名）：`);
    for (const n of names.split("、")) parts.push(n + "。");
    parts.push("同一分點持續收籌碼、不是一日買盤，後續看是否續買；分點不等於單一主力，轉賣超時要留意。");
  } else if (branchDate) {
    parts.push(`${dayLabel}未見主力囤貨分點（無非隔日沖分點連續買超達自適應門檻；門檻依股本與成交量調整）。`);
  }
  if (Array.isArray(s.odFlip) && s.odFlip.length) {
    const names = s.odFlip.map(x =>
      `${esc(x.n)}（${esc(s.odFlipPrevDate || "前一交易日")}買超 ${fmtInt(x.prevNet)} 張、${esc(branchDate || "當日")}賣超 ${fmtInt(Math.abs(x.sellNet))} 張）`).join("、");
    parts.push(`隔日反手跡象：${names}，前一交易日進場的短線買盤當日在出貨，籌碼穩定度要打折看。`);
  }
  return parts;
}
function overnightNote(s){return overnightNoteParts(s).join("");}
/* 分析文字共用版面（Chia 2026-12-22：完整分析一樣很亂）：整段文字拆句條列、
   長句再依逗號分段，關鍵數字金色粗體；日期不凸顯。輸入為已 esc 的文字/簡單 HTML。 */
function anaHi(t) {
  const dates = [];
  return String(t).split(/(<[^>]+>)/g).map(part => part.startsWith("<") ? part : part
    .replace(/(\d{4}-\d{2}-\d{2})/g, m => "\u0001" + "abcdefghij"[dates.push(m) - 1] + "\u0002")
    .replace(/([+-]?[\d,]+(?:\.\d+)?\s*(?:%|張|間|元|倍|億元|億|個百分點)?)/g,
      '<b class="plain-num">$1</b>')
    .replace(/\u0001([a-j])\u0002/g, (m, i) => dates["abcdefghij".indexOf(i)])).join("");
}
function anaList(text) {
  const raw = String(text || "").trim();
  if (!raw) return "";
  let items = raw.split(/(?<=[。；])\s*/).map(x => x.trim()).filter(Boolean);
  const out = [];
  for (const it of items) {
    if (it.replace(/<[^>]+>/g, "").length <= 72 || !it.includes("，")) { out.push(it); continue; }
    let buf = "";
    for (const part of it.split("，")) {
      buf = buf ? buf + "，" + part : part;
      if (buf.replace(/<[^>]+>/g, "").length >= 42) { out.push(buf); buf = ""; }
    }
    if (buf) out.push(buf);
  }
  return `<ul class="plain-list ana-list">${out.map(x =>
    `<li>${anaHi(x.replace(/[；]$/, "。"))}</li>`).join("")}</ul>`;
}
/* 講一段、一個圖表（Chia 2026-12-22）：文字與圖交錯，不要文字全在前、圖全在後。
   anaSplitBefore 把內文在指定關鍵字前拆開；anaMix 依序交錯渲染 文字/圖/文字/圖… */
function anaSplitBefore(body, needles) {
  const t = String(body || "");
  for (const n of (Array.isArray(needles) ? needles : [needles])) {
    const i = t.indexOf(n);
    if (i > 0) return [t.slice(0, i).replace(/[；。]$/, "。"), t.slice(i)];
  }
  return [t, ""];
}
function anaMix(...parts) {
  return parts.map((part, i) => !part ? "" : (i % 2 ? part : anaList(part))).join("");
}
/* 輕量橫條圖（講一段、一個圖表）：只用該股/該段已載入的數字，不另外抓資料；
   rows=[{label,value,text,color,cls}]，缺值列自動略過、全部缺值不畫、不編造。
   預設零軸置中（紅右買超/上漲、綠左賣超/下跌）；opts.positive 時由左起算
   （持股%、規模、配息等只有正值的比較）。標題由呼叫端帶公司名與代號。 */
function anaBars(title, rows, note, opts) {
  const list = (rows || []).filter(r => r && isNum(r.value));
  if (!list.length) return "";
  const positive = !!(opts && opts.positive);
  const maxAbs = Math.max(1e-9, ...list.map(r => Math.abs(r.value)));
  const body = list.map(r => {
    const w = Math.abs(r.value) / maxAbs * (positive ? 100 : 50);
    const left = positive || r.value >= 0 ? (positive ? 0 : 50) : 50 - w;
    const color = r.color || (positive ? "#38bdf8"
      : r.value >= 0 ? "var(--up)" : "var(--down)");
    const amtCls = r.cls !== undefined ? r.cls : (positive ? "" : cls(r.value));
    return `<div class="flow-row"><span class="name">${esc(r.label)}</span>` +
      `<div class="flow-bar-wrap"><div class="flow-bar" style="left:${left}%;` +
      `width:${Math.max(w, r.value ? 1.2 : 0)}%;background:${color}"></div></div>` +
      `<span class="amt ${amtCls}">${esc(r.text !== undefined ? r.text : signed(r.value, 1))}</span></div>`;
  }).join("");
  return `<div class="fin-box ana-bars"><h4>${title}</h4>${body}` +
    (note ? `<p class="hint">${note}</p>` : "") + `</div>`;
}


/* 財報圖一律直立式直柱（Chia 2026-12-22「所有的財務報表都要是直立式
   的圖」）：快照/退回圖不再用橫條，改 finChart 直柱，數值由下往上、
   負值在零軸下方；rows 同 anaBars，fmt 由呼叫端給，缺值略過不編造。 */
function anaVertical(title, rows, note, fmtFn, height) {
  const list = (rows || []).filter(r => r && isNum(r.value));
  if (!list.length) return "";
  return finChart({title, labels: list.map(r => r.label), height: height || 205,
    series: [{name: "數值", color: "#38bdf8", type: "bar",
      values: list.map(r => r.value),
      colors: list.map(r => r.color ||
        (r.value >= 0 ? "#e11d48" : "#16a34a")),
      fmt: fmtFn || (v => fmt(v))}],
    note});
}

/* ETF 同一指標全站同一種表示（Chia 2026-12-22「不要上面畫一種下面又用
   不同方式表示，統一」）：規模／市價 vs 淨值／成分股權重／配息退回圖，
   自選股分析與 ETF 完整分析共用同一批產生器（直柱 finChart，與下方
   股息政策直柱同型），不再自選股橫條、完整分析直柱。缺資料不畫。 */
function anaEtfMcap(x) {
  return isNum(x.close) && isNum(x.sharesOutstanding)
    ? Math.round(x.close * x.sharesOutstanding / 1e5) : null;
}
function anaEtfScaleChart(s) {
  const peers = (typeof STOCKS !== "undefined" ? STOCKS : [])
    .filter(x => isEtfStock(x) && isNum(anaEtfMcap(x)))
    .sort((a, b) => anaEtfMcap(b) - anaEtfMcap(a)).slice(0, 6);
  if (isNum(anaEtfMcap(s)) && !peers.some(x => x.code === s.code)) peers.push(s);
  if (peers.length < 2) return "";
  return finChart({
    title: `圖：${esc(s.name)}（${s.code}）規模與大型 ETF 比較（億元）`,
    labels: peers.map(x => x.name), height: 200,
    series: [{name: "規模（億）", color: "#38bdf8", type: "bar",
      values: peers.map(anaEtfMcap),
      colors: peers.map(x => x.code === s.code ? "#f59e0b" : "#38bdf8"),
      fmt: v => fmtInt(v) + " 億"}],
    note: `橘色是${esc(s.name)}，目前約 ${isNum(anaEtfMcap(s)) ? fmtInt(anaEtfMcap(s)) : "—"} 億元；規模越大通常流動性越好、折溢價越穩定。`});
}
function anaEtfNavChart(s) {
  if (!isNum(s.etfNav) || !isNum(s.close)) return "";
  const prem = isNum(s.etfPremium) ? s.etfPremium
    : (s.etfNav ? (s.close / s.etfNav - 1) * 100 : null);
  const dir = s.close > s.etfNav ? "市價高於預估淨值，是溢價（買貴）"
    : s.close < s.etfNav ? "市價低於預估淨值，是折價"
    : "市價等於預估淨值";
  return finChart({
    title: `圖：${esc(s.name)}（${s.code}）市價 vs 預估淨值（元）`,
    labels: ["市價", "預估淨值"], height: 200,
    series: [{name: "價格", color: "#f59e0b", type: "bar",
      values: [s.close, s.etfNav], colors: ["#f59e0b", "#38bdf8"],
      fmt: v => fmt(v) + " 元"}],
    note: `目前${dir}${isNum(prem) ? `，折溢價 ${prem >= 0 ? "+" : ""}${fmt(prem)}%` : ""}；差距越大越要小心。`});
}
function anaEtfHoldingsChart(s) {
  const tops = Array.isArray(s.etfTopHoldings) ? s.etfTopHoldings : [];
  if (!tops.some(h => isNum(h.weight))) return "";
  return finChart({
    title: `圖：${esc(s.name)}（${s.code}）前十大成分股權重（%）`,
    labels: tops.map(h => h.name || h.code), height: 200,
    series: [{name: "權重%", color: "#34d399", type: "bar",
      values: tops.map(h => isNum(h.weight) ? h.weight : null),
      fmt: v => fmt(v, 1) + "%"}],
    note: "權重越高的成分股，對這檔 ETF 漲跌影響越大。"});
}
function anaEtfDividendFallback(s) {
  if (!isNum(s.dividendCashAnnual) || s.dividendCashAnnual <= 0) return "";
  const hasLast = isNum(s.dividendCash);
  return finChart({
    title: `圖：${esc(s.name)}（${s.code}）配息（元）`,
    labels: hasLast ? ["近一年合計", "最近一次"] : ["近一年合計"], height: 200,
    series: [{name: "配息", color: "#a78bfa", type: "bar",
      values: hasLast ? [s.dividendCashAnnual, s.dividendCash]
        : [s.dividendCashAnnual],
      colors: hasLast ? ["#a78bfa", "#38bdf8"] : ["#a78bfa"],
      fmt: v => fmt(v) + " 元"}],
    note: "配息不保證每次一樣多，也要看除息後有沒有填息。"});
}
/* 殖利率（%）與配息（元）不同單位不放同一刻度：退回圖拆兩張各用各的
   刻度（阿嘉式文章／完整分析共用；近6年圖+表仍是主要表示）。 */
function anaYieldDividendFallback(s) {
  return anaVertical(`圖：${esc(s.name)}（${s.code}）殖利率（%）`, [
      {label: "殖利率", value: isNum(s.dividendYield) ? s.dividendYield : null,
       color: "#a78bfa"}],
      "殖利率是配息占股價的比例；配息不保證每次一樣多，也要看除息後有沒有填息。",
      v => fmt(v) + "%") +
    anaVertical(`圖：${esc(s.name)}（${s.code}）近一年配息（元）`, [
      {label: "近一年配息",
       value: isNum(s.dividendCashAnnual) && s.dividendCashAnnual > 0
         ? s.dividendCashAnnual : null, color: "#38bdf8"}],
      "配息不保證每次一樣多，也要看除息後有沒有填息。",
      v => fmt(v) + " 元");
}

/* 持股結構改與個股頁「大戶持股變化」同一張歷月表（Chia 2026-12-22
   截圖：這個要跟第二張一樣）：年度/月份｜外資｜董監｜400張以上，
   月份新到舊、缺值「—」不推估。歷月資料未載入/全缺時退回原橫條圖，
   ETF 無董監不套用（維持原圖）。 */
function anaHoldingsTable(s, fallback) {
  try {
    if (!s || isEtfStock(s)) return fallback || "";
    const h = monthlyHoldings(s.code, META.dataDate);
    const has = [...h.foreign, ...h.directors, ...h.big400].some(isNum);
    if (!has) return fallback || "";
    const cell = v => isNum(v) ? fmt(v) + "%" : "—";
    const order = h.months.map((m, i) => i).reverse();
    return `<div class="fin-box ana-holdings"><h4>圖：${esc(s.name)}（${s.code}）大戶持股變化（每週＋歷月，%）</h4>` +
      weeklyHoldingsTableHtml(s.code) +
      `<div class="table-wrap strategy-holdings-wrap">` +
      `<table class="detail-holdings strategy-holdings">` +
      `<thead><tr><th>年度/月份</th><th>外資持股比率</th><th>董監持股比率</th><th>400張以上持股比率</th></tr></thead>` +
      `<tbody>${order.map(i => `<tr><td>${h.months[i]}</td><td>${cell(h.foreign[i])}</td>` +
        `<td>${cell(h.directors[i])}</td><td>${cell(h.big400[i])}</td></tr>`).join("")}</tbody>` +
      `</table></div>` +
      (h.directors.at(-1) == null
        ? `<p class="hint">當月董監持股尚未申報公布（次月中申報），顯示「—」。</p>` : "") +
      `<p class="hint">上表每週外資與 400 張以上大戶持股比率（近12週）；下表歷月外資、董監與 400 張以上（近10個月）。大戶占比越高，籌碼越集中在大戶手上。</p></div>`;
  } catch (e) { return fallback || ""; }
}

/* 配息用近6年資料、有圖也有表（Chia 2026-12-22 截圖啟碁殖利率與配息
   兩根橫條：配息用近8年資料有圖也有表）：資料同個股頁「股息政策」
   的 dividend_history（年度｜現金｜股票），取最近6個年度連續軸，
   缺年寫 0 不跳年（上市未滿6年只畫有資料的年份、不補假的早年）。
   上圖柱狀（現金/股票，ETF 只有配息）、下表逐年數字；歷年資料
   未載入/全缺時退回原橫條圖不留空白。 */
function anaDividend8y(s, fallback) {
  try {
    const raw = ((typeof DIV_HIST !== "undefined" && DIV_HIST &&
      DIV_HIST.history && DIV_HIST.history[s.code]) || [])
      .filter(r => Array.isArray(r) && isNum(r[0]));
    if (!raw.length) return fallback || "";
    const isEtf = isEtfStock(s);
    const byYear = {};
    raw.forEach(r => { byYear[r[0]] = r; });
    const endYear = Math.max(...raw.map(r => r[0]));
    const startYear = Math.max(endYear - 5, Math.min(...raw.map(r => r[0])));
    const rows = [];
    for (let y = startYear; y <= endYear; y++) {
      const r = byYear[y];
      rows.push([y, r && isNum(r[1]) ? r[1] : 0, r && isNum(r[2]) ? r[2] : 0]);
    }
    if (!rows.some(r => r[1] > 0 || r[2] > 0)) return fallback || "";
    const yld = isNum(s.dividendYieldCalc) ? s.dividendYieldCalc : s.dividendYield;
    const cell = v => isNum(v) && v !== 0 ? fmt(v) : "0";
    const hasStock = !isEtf && rows.some(r => r[2] > 0);
    const table = `<div class="table-wrap div-table-wrap"><table class="div-table">` +
      `<thead><tr><th>年度</th>${rows.map(r => `<th>${r[0]}</th>`).join("")}</tr></thead>` +
      `<tbody><tr><td>${isEtf ? "配息(元)" : "現金股利(元)"}</td>` +
      `${rows.map(r => `<td>${cell(r[1])}</td>`).join("")}</tr>` +
      (isEtf ? "" : `<tr><td>股票股利(元)</td>${rows.map(r => `<td>${cell(r[2])}</td>`).join("")}</tr>`) +
      (hasStock ? `<tr><td>合計(元)</td>${rows.map(r => `<td>${cell(r[1] + r[2])}</td>`).join("")}</tr>` : "") +
      (isEtf ? "" : `<tr><td>發放率(%)</td>${rows.map(r => { const pr = payoutRatio(s.code, r[0], r[1]); return `<td>${isNum(pr) ? fmt(pr, 1) : "—"}</td>`; }).join("")}</tr>`) +
      `</tbody></table></div>`;
    return finChart({
      title: `圖：${esc(s.name)}（${s.code}）近6年${isEtf ? "配息" : "現金股息發放率"}（${startYear}–${endYear}）`,
      labels: rows.map(r => r[0] + "年"),
      series: [{name: isEtf ? "現金配息" : "現金股利", color: "#f59e0b", type: "bar",
                values: rows.map(r => r[1]), fmt: v => fmt(v) + " 元"},
               ...(isEtf ? [] : [{name: "股票股利", color: "#22c55e", type: "bar",
                values: rows.map(r => r[2]), fmt: v => fmt(v) + " 元"}])],
      note: (isNum(yld) ? `目前殖利率 ${fmt(yld)}%；` : "") +
        "每一根柱子是一年配的錢，下表是逐年數字；配息不保證每次一樣多，也要看除息後有沒有填息。",
      foot: table, height: 230});
  } catch (e) { return fallback || ""; }
}

function interpretStock(s, peers) {
  const sampleTag = META.sample ? "（範例資料）" : "";
  const cp = s.changePct;
  const move = !isNum(cp) ? ""
    : cp >= 9.5 ? `攻上漲停、大漲 ${fmt(cp, 1)}%`
    : cp <= -9.5 ? `跌停、大跌 ${fmt(Math.abs(cp), 1)}%`
    : cp > 5 ? `大漲 ${fmt(cp, 1)}%`
    : cp > 2 ? `上漲 ${fmt(cp, 1)}%`
    : cp > 0 ? `小漲 ${fmt(cp, 1)}%`
    : cp < -5 ? `大跌 ${fmt(Math.abs(cp), 1)}%`
    : cp < -2 ? `下跌 ${fmt(Math.abs(cp), 1)}%`
    : cp < 0 ? `小跌 ${fmt(Math.abs(cp), 1)}%` : "平盤";
  const volWord = isNum(s.volumeRatio) && s.volumeRatio >= 2 ? "爆出"
    : isNum(s.turnoverRate) && s.turnoverRate >= 20 ? "爆出" : "成交量";
  const conc = isNum(s.brokerConcentration) ? s.brokerConcentration : s.chipConcentration;
  // 同組相對標註（有才寫）：家數差全場負值最深／集中度全場最高
  const peerList = (peers && peers.length > 1) ? peers : null;
  const diffs = peerList ? peerList.map(x => x.brokerBuySellDiff).filter(isNum) : [];
  const concs = peerList ? peerList.map(x =>
    isNum(x.brokerConcentration) ? x.brokerConcentration : x.chipConcentration).filter(isNum) : [];
  let diffNote = "";
  if (isNum(s.brokerBuySellDiff)) {
    if (s.brokerBuySellDiff < 0 && diffs.length && s.brokerBuySellDiff === Math.min(...diffs))
      diffNote = "（全場負值最深，籌碼高度集中）";
    else if (s.brokerBuySellDiff < 0) diffNote = "（負值，籌碼集中）";
    else if (s.brokerBuySellDiff > 0) diffNote = "（正值，籌碼分散）";
    else diffNote = "（持平）";
  }
  const concNote = isNum(conc) && concs.length && conc === Math.max(...concs) && conc > 0
    ? "（集中度全場最高）" : "";
  const head = `${esc(s.name)}（${esc(s.code)}）：收盤 ${fmt(s.close)} 元` +
    (move ? `、${move}` : "") +
    (isNum(s.volume) ? `，${volWord} ${fmtInt(s.volume)} 張` : "") +
    (isNum(s.brokerBuySellDiff)
      ? `，買賣家數差 ${fmtInt(s.brokerBuySellDiff)} 間${diffNote}` : "") +
    (isNum(conc) ? `，籌碼集中度 ${fmt(conc, 1)}%${concNote}` : "") + "。";

  // 五路資金：主力／中實戶／外資／投信／自營商
  const mid = midHolderOf(s), dealer = dealerOf(s);
  const routes = [
    ["主力", s.brokerMainNet, v => lotsWord(v)],
    ["中實戶", mid, v => !isNum(v) ? null : v === 0 ? "持平"
      : (v > 0 ? "買進 " : "賣出 ") + fmtInt(Math.abs(v)) + " 張"],
    ["外資", s.foreignNet, v => lotsWord(v)],
    ["投信", s.trustNet, v => lotsWord(v)],
    ["自營商", dealer, v => lotsWord(v)],
    ["自營避險", isNum(s.dealerHedgeNet) && s.dealerHedgeNet !== 0 ? s.dealerHedgeNet : null,
     v => lotsWord(v)],
  ];
  const routeParts = routes.filter(([, v]) => isNum(v))
    .map(([name, v, f]) => `${name}${f(v)}`);
  const known = routes.filter(([, v]) => isNum(v));
  const buyers = known.filter(([, v]) => v > 0).map(([n]) => n);
  const sellers = known.filter(([, v]) => v < 0).map(([n]) => n);
  const instBuy = ["外資", "投信", "自營商"].every(n =>
    known.some(([name, v]) => name === n && v > 0));
  let summary = "";
  if (known.length === 5 && buyers.length === 5) summary = "五路齊買";
  else if (known.length === 5 && sellers.length === 5) summary = "五路齊賣";
  else if (instBuy && isNum(s.brokerMainNet) && s.brokerMainNet > 0)
    summary = "主力帶頭、三大法人齊買";
  else if (instBuy) summary = "三大法人齊買";
  else if (isNum(s.brokerMainNet) && s.brokerMainNet > 0 && sellers.length)
    summary = `主力吃下${sellers.join("、")}的調節`;
  else if (isNum(s.brokerMainNet) && s.brokerMainNet < 0 && buyers.length)
    summary = `${buyers.join("、")}低接主力調節`;
  const chip = routeParts.length
    ? routeParts.join("、") + (summary ? `，${summary}` : "") + "。" + sampleTag
    : "主力、外資等籌碼資料未提供，不推估。";
  const etfNote = isNum(s.activeEtfBuyLots) && s.activeEtfBuyLots !== 0
    ? `主動ETF近1天${s.activeEtfBuyLots > 0 ? "買超" : "賣超"} ${fmtInt(Math.abs(s.activeEtfBuyLots))} 張` +
      ((s.activeEtfDetail || []).length
        ? `（${s.activeEtfDetail.slice(0, 3).map(x =>
            `${esc(x.etf)} ${x.lots > 0 ? "+" : ""}${fmtInt(x.lots)} 張`).join("、")}）` : "") +
      (isNum(s.activeEtfAdjLots) &&
       Math.abs(s.activeEtfAdjLots - s.activeEtfBuyLots) >= 50
        ? `，扣除申贖單位數變動後約 ${s.activeEtfAdjLots >= 0 ? "買超" : "賣超"} ${fmtInt(Math.abs(s.activeEtfAdjLots))} 張` : "") +
      "。"
    : "";
  const instNote = isNum(s.foreignNet) && s.instDate && META.dataDate &&
    s.instDate !== META.dataDate
    ? `（法人買賣超為 ${esc(s.instDate)} 資料）` : "";
  const brokerNote = isNum(s.brokerMainNet) && s.brokerDate && META.dataDate &&
    s.brokerDate !== META.dataDate
    ? `（主力為 ${esc(s.brokerDate)} 資料）` : "";

  // 融資／融券（券資比）／借券賣出
  const marginParts = [];
  if (isNum(s.marginChange))
    marginParts.push(`融資${s.marginChange > 0 ? "增加" : s.marginChange < 0 ? "減少" : "持平"} ${fmtInt(Math.abs(s.marginChange))} 張`);
  if (isNum(s.shortChange))
    marginParts.push(`融券${s.shortChange > 0 ? "增加" : s.shortChange < 0 ? "減少" : "持平"} ${fmtInt(Math.abs(s.shortChange))} 張` +
      (isNum(s.shortMarginRatio) ? `（券資比 ${fmt(s.shortMarginRatio, 1)}%）` : ""));
  else if (isNum(s.shortMarginRatio)) marginParts.push(`券資比 ${fmt(s.shortMarginRatio, 1)}%`);
  if (isNum(s.sblNet))
    marginParts.push(`借券賣出${s.sblNet > 0 ? "增加" : s.sblNet < 0 ? "減少" : "持平"} ${fmtInt(Math.abs(s.sblNet))} 張`);
  const margin = marginParts.length ? marginParts.join("、") + "。" : "";

  // 持股比：外資每日統計（較昨日）、400 張大戶每週統計（較上週），備援標籤如實
  const _fh = holdChangeOf(s, "foreign"), _bh = holdChangeOf(s, "big400");
  const holds = `外資持股比 ${holdWord(s.foreignHoldingRatio, _fh.prev, _fh.v, _fh.label)}` +
    (s.foreignHoldingDate ? `（${esc(s.foreignHoldingDate)}）` : "") + "，" +
    `400張以上大戶持股比 ${holdWord(s.bigHolder400Ratio, _bh.prev, _bh.v, _bh.label)}` +
    (s.holderDate ? `（週資料 ${esc(s.holderDate)}）` : sampleTag) + "。";

  // 判斷句：量能背景＋法人主力行為＋融資融券＋結論比喻（規則式，僅供參考）
  const judge = [];
  if (isNum(s.volumeRatio) && s.volumeRatio >= 2)
    judge.push(`量能放大到平常 ${fmt(s.volumeRatio, 1)} 倍，換手相當激烈`);
  else if (isNum(s.turnoverRate) && s.turnoverRate >= 10)
    judge.push(`周轉率 ${fmt(s.turnoverRate, 1)}% 偏高，盤面熱度不低`);
  if (isNum(s.brokerBuySellDiff) && s.brokerBuySellDiff < 0 &&
      isNum(s.brokerMainNet) && s.brokerMainNet > 0)
    judge.push("賣的人多、買的人少，籌碼被少數主力收走");
  else if (isNum(s.brokerBuySellDiff) && s.brokerBuySellDiff > 0 &&
           isNum(s.brokerMainNet) && s.brokerMainNet < 0)
    judge.push("家數差為正、主力又在賣，籌碼趨於分散");
  else if (isNum(s.brokerBuySellDiff) && s.brokerBuySellDiff < 0 &&
           isNum(s.brokerMainNet) && s.brokerMainNet < 0)
    judge.push("家數差為負但主力在賣，少數分點集中出貨，留意賣壓");
  if (isNum(s.marginChange) && s.marginChange < 0 && isNum(cp) && cp > 0)
    judge.push("融資退場、散戶下車");
  else if (isNum(s.marginChange) && s.marginChange > 0 && isNum(cp) && cp > 3)
    judge.push("融資跟著增加，散戶開始追價，短線震盪會變大");
  if (isNum(s.shortChange) && s.shortChange > 0 && isNum(s.shortMarginRatio) &&
      s.shortMarginRatio >= 25)
    judge.push(`融券續增、券資比 ${fmt(s.shortMarginRatio, 1)}% 偏高，空方還沒退，軋空火種還在`);
  else if (isNum(s.shortChange) && s.shortChange < 0 && isNum(s.shortMarginRatio) &&
           s.shortMarginRatio >= 25 && isNum(cp) && cp > 0)
    judge.push(`融券回補、券資比 ${fmt(s.shortMarginRatio, 1)}% 偏高，軋空力道推升股價`);
  // 結論比喻
  let verdict = "";
  if (isNum(cp) && cp >= 9.5 && isNum(s.brokerMainNet) && s.brokerMainNet > 0 &&
      isNum(s.marginChange) && s.marginChange < 0)
    verdict = "結構最紮實、籌碼最乾淨的領頭羊";
  else if (isNum(s.brokerBuySellDiff) && s.brokerBuySellDiff <= -100 &&
           isNum(conc) && conc >= 20 && isNum(s.brokerMainNet) && s.brokerMainNet > 0)
    verdict = "大戶鎖碼、散戶下車的高鎖碼穩健盤";
  else if (isNum(cp) && Math.abs(cp) < 2 && isNum(s.brokerMainNet) &&
           s.brokerMainNet > 0 && isNum(s.foreignNet) && s.foreignNet > 0)
    verdict = "股價低調、法人默默吸籌的大換手盤";
  else if (isNum(s.marginChange) && s.marginChange < 0 &&
           isNum(s.shortChange) && s.shortChange > 0 && isNum(cp) && cp > 0)
    verdict = "浮額消化力道極強，後勢看空方何時認輸";
  else if (buyers.length >= 4 && isNum(cp) && cp > 0)
    verdict = "買盤同向、籌碼面站在多方這邊";
  else if (sellers.length >= 4)
    verdict = "賣壓同向，先等賣盤消化再說";
  else if (isNum(s.brokerMainNet) && isNum(s.foreignNet) &&
           Math.sign(s.brokerMainNet) !== Math.sign(s.foreignNet) &&
           s.brokerMainNet !== 0 && s.foreignNet !== 0)
    verdict = "主力與外資方向不一致，先看接下來誰續買、誰續賣";
  if (!judge.length && !verdict)
    verdict = "主力與外資方向還不明顯，先觀察買賣超是否延續";
  const judgeText = judge.slice(0, 3).join("，") +
    (verdict ? (judge.length ? "，" : "") + verdict : "") + "。";

  // 技術面：五日線／月線／季線／年線站上或跌破
  const maLines = [
    {label: "五日線", value: s.ma5},
    {label: "月線", value: s.ma20},
    {label: "季線", value: s.ma60},
    {label: "年線", value: s.ma240},
  ];
  const above = maLines.filter(l => isNum(l.value) && isNum(s.close) && s.close > l.value);
  const below = maLines.filter(l => isNum(l.value) && isNum(s.close) && s.close <= l.value);
  const missing = maLines.filter(l => !isNum(l.value));
  const fmtLine = l => `${l.label}（${fmt(l.value, 1)}）`;
  const techParts = [];
  if (above.length) techParts.push(`站上${above.map(fmtLine).join("、")}`);
  if (below.length) techParts.push(`跌破${below.map(fmtLine).join("、")}`);
  if (missing.length)
    techParts.push(`${missing.map(l => l.label).join("、")}資料累積中` +
      (missing.some(l => l.label === "年線") ? "（年線需累積約 240 個交易日）" : ""));
  const techVerdict = below.length === 0 && above.length >= 3 ? "短中長期趨勢都偏多"
    : above.length === 0 && below.length >= 3 ? "短中長期趨勢都偏弱"
    : "趨勢還在整理，方向未明";
  const tech = techParts.length
    ? `技術面：股價${techParts.join("，")}，${techVerdict}。`
    : "技術面：均線資料累積中，暫未提供。";

  const hi = t => String(t)
    .replace(/(\d{4}-\d{2}-\d{2})/g, "\u0001$1\u0002")
    .replace(/([+-]?[\d,]+(?:\.\d+)?\s*(?:%|張|間|元|倍|個百分點)?)/g,
      '<b class="plain-num">$1</b>')
    .replace(/\u0001([\d-]+)\u0002/g, "$1");
  const sec = (icon, title, body, cls="") => body
    ? `<section class="plain-sec ${cls}"><h4>${icon} ${title}</h4>${body}</section>` : "";
  const li = items => `<ul class="plain-list">${items.filter(Boolean)
    .map(x => `<li>${hi(x)}</li>`).join("")}</ul>`;
  const routeItems = routeParts.length ? routeParts.map(x => x + "。") : [chip];
  const routeTail = [];
  if (summary) routeTail.push(`小結：${summary}。`);
  if (etfNote) routeTail.push(etfNote);
  if (brokerNote || instNote) routeTail.push(`${brokerNote}${instNote}`);
  /* 講一段、一個圖表（Chia 2026-12-22）：籌碼白話出現在選股器/每日彙整/
     主力買賣多檔列表展開處，圖用輕量橫條、只用該股已載入數字、不另外抓
     資料，缺資料不畫。重點判讀是結論句，圖放在下面各段對應位置。 */
  const nm = `${esc(s.name)}（${esc(s.code)}）`;
  const lotsRow = (label, v) => ({label, value: isNum(v) ? v : null,
    text: isNum(v) ? signed(v, 0) + " 張" : ""});
  const headChart = anaBars(`圖：${nm}買賣家數差（間）`,
    [{label: "家數差", value: isNum(s.brokerBuySellDiff) ? s.brokerBuySellDiff : null,
      text: isNum(s.brokerBuySellDiff) ? signed(s.brokerBuySellDiff, 0) + " 間" : ""}],
    "負值（綠柱往左）代表籌碼集中到少數大戶手上；正值代表分散到很多散戶手上。");
  const routeChart = anaBars(`圖：${nm}誰在買、誰在賣（張）`,
    routes.map(([name, v]) => lotsRow(name, v)),
    "紅柱買超、綠柱賣超；幾路資金同向時籌碼方向比較明確，反向時先看誰續買、誰續賣。");
  const marginChart = anaBars(`圖：${nm}融資融券增減（張）`,
    [lotsRow("融資增減", s.marginChange), lotsRow("融券增減", s.shortChange),
     lotsRow("借券賣出增減", s.sblNet)],
    "融資增加是散戶借錢買進變多、減少是退場；融券/借券增加代表空方部位變多。") ||
    anaBars(`圖：${nm}券資比（%）`,
      [{label: "券資比", value: isNum(s.shortMarginRatio) ? s.shortMarginRatio : null,
        text: isNum(s.shortMarginRatio) ? fmt(s.shortMarginRatio, 1) + "%" : "",
        color: "#f59e0b"}],
      "券資比越高，融券相對融資越多，空方還沒退、軋空火種還在。", {positive: true});
  const branchChart = (Array.isArray(s.accBuy) && s.accBuy.length)
    ? anaBars(`圖：${nm}主力囤貨分點累計買超（張）`,
        s.accBuy.map(x => ({label: x.n, value: isNum(x.net) ? x.net : null,
          text: isNum(x.net) ? fmtInt(x.net) + " 張・" + fmtInt(x.days) + "日" +
            (accAvgText(s, x) ? "・" + accAvgText(s, x) : "") : ""})),
        "同一分點連續多日買超累計的張數；柱子越長、連續天數越多，囤貨跡象越明確。估算均價（以每日收盤加權，非實際成交均價），現價高於均價代表這批買盤目前帳面獲利。")
    : (Array.isArray(s.odBuy) && s.odBuy.length)
    ? anaBars(`圖：${nm}隔日沖分點買超（張）`,
        s.odBuy.map(x => ({label: x.n, value: isNum(x.net) ? x.net : null,
          text: isNum(x.net) ? fmtInt(x.net) + " 張" : ""})),
        "已知隔日沖分點（市場慣稱、無官方名單）當日買超張數；這批買盤常隔天反手賣出。")
    : "";
  const holdChart = anaHoldingsTable(s, anaBars(`圖：${nm}持股結構（%）`,
    [{label: "外資持股", value: isNum(s.foreignHoldingRatio) ? s.foreignHoldingRatio : null,
      text: isNum(s.foreignHoldingRatio) ? fmt(s.foreignHoldingRatio) + "%" : "",
      color: "#38bdf8"},
     {label: "外資" + _fh.label, value: isNum(_fh.prev) ? _fh.prev : null,
      text: isNum(_fh.prev) ? fmt(_fh.prev) + "%" : "",
      color: "#64748b"},
     {label: "400張大戶", value: isNum(s.bigHolder400Ratio) ? s.bigHolder400Ratio : null,
      text: isNum(s.bigHolder400Ratio) ? fmt(s.bigHolder400Ratio) + "%" : "",
      color: "#f59e0b"},
     {label: "大戶" + _bh.label, value: isNum(_bh.prev) ? _bh.prev : null,
      text: isNum(_bh.prev) ? fmt(_bh.prev) + "%" : "",
      color: "#64748b"}],
    "彩色柱是目前持股比、灰柱是上週（週值未到時上月備援）；彩色比灰色長，代表持股在增加。",
    {positive: true}));
  const techChart = anaBars(`圖：${nm}股價相對各均線位置（%）`,
    maLines.map(l => {
      const dev = isNum(s.close) && isNum(l.value) && l.value
        ? (s.close / l.value - 1) * 100 : null;
      return {label: l.label, value: dev,
        text: isNum(dev) ? signed(dev, 1) + "%（" + fmt(l.value, 1) + "）" : ""};
    }),
    "紅柱代表股價在該均線之上、綠柱在之下；站上的均線越多，趨勢越整齊。");
  return `<div class="plain-body">
    ${sec("📌", "重點判讀", `<p class="plain-judge">${hi(judgeText)}</p>`, "plain-key")}
    ${sec("📊", "今日概況", li([head]) + headChart)}
    ${sec("💰", "誰在買、誰在賣", li(routeItems) + routeChart +
      (routeTail.length ? li(routeTail) : ""))}
    ${sec("🏦", "融資融券", margin
      ? li(margin.replace(/。$/, "").split("、").map(x => x + "。")) + marginChart : "")}
    ${sec("⚠️", "隔日沖與囤貨分點", li(overnightNoteParts(s)) + branchChart)}
    ${sec("👥", "持股結構", li(holds.replace(/。$/, "").split("，400張").map((x, i) =>
      (i ? "400張" + x : x) + "。")) + holdChart)}
    ${sec("📈", "技術面", `<p class="plain-tech">${hi(tech.replace(/^技術面：/, ""))}</p>` + techChart)}
  </div>`;
}

/* ================= 主力買賣頁 ================= */
function mfRankPanel(title, rows, valueFn, formatFn) {
  const body = rows.length ? rows.map(s => `
    <tr class="mf-row" data-mf-code="${esc(s.code)}" title="點看籌碼白話分析">
      <td data-label="代號">${esc(s.code)}</td>
      <td data-label="名稱"><button class="stock-link" data-stock="${esc(s.code)}">${esc(s.name)}</button></td>
      <td data-label="數值" class="${cls(valueFn(s))}">${formatFn(valueFn(s), s)}</td>
      <td data-label="漲跌%">${pctHtml(s.changePct)}</td>
    </tr>`).join("")
    : '<tr><td colspan="4" class="hint">目前資料未提供</td></tr>';
  return `<div class="panel mf-panel"><h3>${title}</h3>
    <div class="table-wrap"><table class="mf-table">
    <thead><tr><th>代號</th><th>名稱</th><th>數值</th><th>漲跌%</th></tr></thead>
    <tbody>${body}</tbody></table></div></div>`;
}
/* 買賣家數差／分點主力排行：自動抓取候選股，面板標示覆蓋範圍 */
function branchPanels(top) {
  const covered = STOCKS.filter(s => isNum(s.brokerBuySellDiff));
  // 誠實顯示：涵蓋總檔數含落後日期，當日檔數與落後檔數分開寫，
  // 不用眾數日期宣稱全部涵蓋都是當日。
  const today = META.dataDate || "";
  const todayN = today ? covered.filter(s => s.brokerDiffDate === today).length : 0;
  const lagN = covered.length - todayN;
  const dateNote = today
    ? `，其中 ${esc(today)} 當日 ${fmtInt(todayN)} 檔、落後 ${fmtInt(lagN)} 檔`
    : "";
  const head = `<div class="panel mf-panel mf-branch-head"><h3>買賣家數差／分點主力</h3>
    <p class="hint" style="font-size:13px;line-height:1.8">
    家數差（負＝集中、正＝分散）、主力買賣超（分點前 15 名）、
    集中度（主力買賣超÷成交量）自動更新：
    目前涵蓋 ${fmtInt(covered.length)}／${fmtInt(STOCKS.length)} 檔${dateNote}。</p></div>`;
  if (!covered.length) return head;
  return head +
    mfRankPanel("買賣家數差排行（負＝最集中）", top(s => s.brokerBuySellDiff, 1),
      s => s.brokerBuySellDiff, v => signed(v, 0)) +
    mfRankPanel("分點主力買超排行（前 15 名合計）", top(s => s.brokerMainNet),
      s => s.brokerMainNet, v => signed(v, 0) + " 張") +
    mfRankPanel("分點集中度排行（主力買賣超÷成交量）", top(s => s.brokerConcentration),
      s => s.brokerConcentration, v => signed(v, 1) + "%");
}
function foreignRankDateNote() {
  return holdRankDateNote("foreign");
}
const holdRankFmt = kind => (v, s) => {
  const info = holdRankInfoOf(s, kind);
  return signed(v) + "pp" + (info && info.curDate
    ? `<span class="cell-sub">${esc(info.curDate)} vs ${esc(info.prevDate || "")}</span>`
    : "");
};
function renderMainForce() {
  const cardsBox = $("#mf-cards"), flowBox = $("#mf-flow"),
        rankBox = $("#mf-rankings"), detail = $("#mf-detail");
  if (!cardsBox) return;
  if (!STOCKS.length) {
    cardsBox.innerHTML = ""; flowBox.innerHTML = "";
    rankBox.innerHTML = '<div class="panel"><p class="hint">尚無個股資料。</p></div>';
    return;
  }
  if ((typeof HOLDINGS_M === "undefined" || !HOLDINGS_M) &&
      typeof loadHoldingsMonthly === "function" && !renderMainForce._holdingsLoading) {
    renderMainForce._holdingsLoading = true;
    loadHoldingsMonthly().then(() => {
      renderMainForce._holdingsLoading = false; renderMainForce();
    }).catch(() => { renderMainForce._holdingsLoading = false; });
  }
  const count = (fn) => STOCKS.filter(s => { const v = fn(s); return isNum(v) && v > 0; }).length;
  const countNeg = (fn) => STOCKS.filter(s => { const v = fn(s); return isNum(v) && v < 0; }).length;
  cardsBox.innerHTML = [
    ["主力買超家數", count(instOf), "三大法人合計買超"],
    ["主力賣超家數", countNeg(instOf), "三大法人合計賣超"],
    ["外資買超家數", count(s => s.foreignNet), "外資買超"],
    ["投信買超家數", count(s => s.trustNet), "投信買超"],
  ].map(([label, v, sub]) => `<div class="card"><div class="label">${label}</div>
    <div class="value">${fmtInt(v)}</div><div class="sub">${sub}（共 ${STOCKS.length} 檔）</div></div>`).join("");

  // 金額總覽：優先市場總覽的上市法人金額；缺漏時以個股張數×收盤估算並註明
  let flows = (MARKET && MARKET.institutional) || [];
  let flowNote = "金額為上市三大法人買賣超（億元）。";
  if (!flows.length) {
    const amt = (fn) => STOCKS.reduce((t, s) => {
      const v = fn(s);
      return t + (isNum(v) && isNum(s.close) ? v * 1000 * s.close / 1e8 : 0);
    }, 0);
    flows = [["外資", amt(s => s.foreignNet)], ["投信", amt(s => s.trustNet)],
             ["自營商", amt(dealerOf)], ["合計", amt(instOf)]]
      .map(([name, amount]) => ({name, amount: Math.round(amount * 100) / 100}));
    flowNote = "市場金額資料未提供，以下以個股買賣超張數 × 收盤價估算（億元）。";
  }
  const maxAbs = Math.max(1, ...flows.map(f => Math.abs(f.amount || 0)));
  flowBox.innerHTML = flows.map(f => {
    const w = Math.abs(f.amount || 0) / maxAbs * 50;
    const left = f.amount >= 0 ? 50 : 50 - w;
    const color = f.amount >= 0 ? "var(--up)" : "var(--down)";
    return `<div class="flow-row"><span class="name">${esc(f.name)}</span>
      <div class="flow-bar-wrap"><div class="flow-bar"
        style="left:${left}%;width:${w}%;background:${color}"></div></div>
      <span class="amt ${cls(f.amount)}">${signed(f.amount, 1)} 億</span></div>`;
  }).join("");
  $("#mf-flow-note").textContent = flowNote +
    (META.sample ? " 目前為範例資料。" : "");

  const top = (fn, dir = -1, n = 10) => STOCKS.filter(s => isNum(fn(s)))
    .slice().sort((a, b) => (fn(a) - fn(b)) * dir).slice(0, n);
  const lots = v => signed(v, 0) + " 張";
  const pct2 = v => fmt(v) + "%";
  rankBox.innerHTML =
    mfRankPanel("主力買超排行（三大法人合計）", top(instOf), instOf, lots) +
    mfRankPanel("主力賣超排行（三大法人合計）", top(instOf, 1), instOf, lots) +
    mfRankPanel("籌碼集中度排行", top(concOf), concOf, v => fmt(v, 1) + "%") +
    mfRankPanel("外資買超排行", top(s => s.foreignNet), s => s.foreignNet, lots) +
    mfRankPanel("外資持股比排行", top(s => s.foreignHoldingRatio),
      s => s.foreignHoldingRatio, pct2) +
    mfRankPanel("400 張大戶持股比排行（週資料）", top(s => s.bigHolder400Ratio),
      s => s.bigHolder400Ratio, pct2) +
    mfRankPanel("外資持股比日增排行（" + foreignRankDateNote() + "，百分點）",
      top(s => holdRankChangeOf(s, "foreign")),
      s => holdRankChangeOf(s, "foreign"), holdRankFmt("foreign")) +
    mfRankPanel("400 張大戶持股比週增排行（" + holdRankDateNote("big400") + "，百分點）",
      top(s => holdRankChangeOf(s, "big400")),
      s => holdRankChangeOf(s, "big400"), holdRankFmt("big400")) +
    branchPanels(top);

  const showDetail = (code) => {
    const s = STOCKS.find(x => x.code === code);
    if (s) detail.innerHTML = interpretStock(s);
  };
  rankBox.querySelectorAll("[data-mf-code]").forEach(row =>
    row.addEventListener("click", (e) => {
      if (e.target.closest("[data-stock]")) return; // 點名稱跳個股詳情
      showDetail(row.dataset.mfCode);
    }));
  const first = top(instOf, -1, 1)[0];
  if (first) showDetail(first.code);
}

/* ================= 每日彙整（籌碼放大鏡版式） =================
   標題「MMDD籌碼放大鏡」＋一句話標題、開頭總結、四段盤勢（台股大盤／
   台指期與夜盤／外資、主力與內資籌碼動向／美股與國際市場，各帶數字
   小標、數據段與白話判讀）、今晚與明日三大觀察重點、三策略分組
   （熱門籌碼／轉折策略／營收成長及法人佈局，逐檔籌碼白話分析）。
   文章由 scripts/make_digest.py 依當日
   公開資料規則產生（data/digest.json 的 article）；舊格式彙整走備援版面。 */
function digestArchiveHtml(d) {
  const archiveHtml = (d.archive || []).length
    ? '<ul class="news-list">' + d.archive.map(a => `<li>
        <strong>${esc(a.date)}</strong> ${esc(a.headline || (a.summary && a.summary.headline) || "")}
        <span class="hint">產生於 ${esc(a.generatedAt || "")}</span></li>`).join("") + "</ul>"
    : '<p class="hint">尚無歷史彙整（每日 20:00 產生後逐日累積，保留最近 30 天）。</p>';
  return `<div class="panel"><h3>歷史彙整（最近 30 天）</h3>${archiveHtml}
    <p class="hint">${esc(d.note || "")}</p></div>`;
}

/* 每日彙整圖表（SVG，顏色走 CSS 變數自動配合淡/深主題） */
function digestTaiexIntradayData(s) {
  const date = s && s.dataDate;
  const embedded = s && s.taiexIntraday;
  const src = embedded && embedded.date === date ? embedded
    : (INTRADAY && INTRADAY.date === date ? INTRADAY : null);
  if (!src || !Array.isArray(src.points)) return null;
  const points = src.points.filter(p => p && p.t && isNum(p.close)).map(p => ({...p}));
  if (points.length < 2) return null;
  const series = ((MARKET && MARKET.taiexSeries) || []).filter(p => p && p.date);
  const official = series.find(p => p.date === date);
  const prior = series.filter(p => p.date < date).at(-1);
  // 分時來源首根開盤與收盤競價可能落差；以官方日線開盤/收盤校正首尾，
  // 中間 5 分鐘K維持分時資料，圖上開高低收才與彙整數字一致。
  if (official && isNum(official.open)) {
    points[0].open = official.open;
    points[0].high = Math.max(points[0].high || official.open, official.open, points[0].close);
    points[0].low = Math.min(points[0].low || official.open, official.open, points[0].close);
  }
  if (official && isNum(official.close)) {
    const last = points.at(-1);
    last.close = official.close;
    last.high = Math.max(last.high || official.close, last.open || official.close, official.close);
    last.low = Math.min(last.low || official.close, last.open || official.close, official.close);
  }
  const index = ((s && s.indices) || []).find(i => String(i.name || "").includes("加權"));
  const prevClose = isNum(src.prevClose) ? src.prevClose
    : prior && isNum(prior.close) ? prior.close
    : index && isNum(index.value) && isNum(index.change) ? index.value - index.change
    : points[0].open;
  return {date, points, prevClose, official};
}
function digestTaiexChartInner(s) {
  const data = digestTaiexIntradayData(s);
  if (!data) return `<p class="hint">當天K線資料載入中，取得 ${esc((s && s.dataDate) || "")} 5 分鐘K後自動顯示。</p>`;
  const {date, points, prevClose, official} = data;
  const ohlc = points.map((p, i) => {
    const o = isNum(p.open) ? p.open : (i ? points[i - 1].close : p.close);
    return {t: p.t, o, c: p.close,
      h: isNum(p.high) ? Math.max(p.high, o, p.close) : Math.max(o, p.close),
      l: isNum(p.low) ? Math.min(p.low, o, p.close) : Math.min(o, p.close)};
  });
  const dayOpen = official && isNum(official.open) ? official.open : ohlc[0].o;
  const dayHigh = official && isNum(official.high) ? official.high : Math.max(...ohlc.map(p => p.h));
  const dayLow = official && isNum(official.low) ? official.low : Math.min(...ohlc.map(p => p.l));
  const dayClose = official && isNum(official.close) ? official.close : ohlc.at(-1).c;
  const change = dayClose - prevClose;
  const W = 980, H = 470, L = 18, R = W - 82, T = 24, B = H - 42;
  let hi = Math.max(prevClose, dayHigh, ...ohlc.map(p => p.h));
  let lo = Math.min(prevClose, dayLow, ...ohlc.map(p => p.l));
  const pad = (hi - lo) * .07 || 1; hi += pad; lo -= pad;
  const mins = t => { const [a, b] = String(t).split(":").map(Number); return a * 60 + b; };
  const X = t => L + (Math.min(810, Math.max(540, mins(t))) - 540 + 2.5) / 270 * (R - L);
  const Y = v => T + (hi - v) / (hi - lo) * (B - T);
  const bw = Math.max(5, Math.min(18, (R - L) / Math.max(54, ohlc.length) * .68));
  const grid = Array.from({length: 6}, (_, g) => {
    const v = lo + (hi - lo) * g / 5, y = Y(v);
    return `<line x1="${L}" y1="${y.toFixed(1)}" x2="${R}" y2="${y.toFixed(1)}" class="dc-grid"/>
      <text x="${R + 10}" y="${(y + 4).toFixed(1)}" class="dc-label">${fmt(v, 0)}</text>`;
  }).join("");
  const candles = ohlc.map(p => {
    const col = p.c >= p.o ? "var(--up)" : "var(--down)";
    const x = X(p.t), y1 = Y(Math.max(p.o, p.c)), y2 = Y(Math.min(p.o, p.c));
    return `<g><title>${esc(date)} ${esc(p.t)}　開 ${fmt(p.o)}　高 ${fmt(p.h)}　低 ${fmt(p.l)}　收 ${fmt(p.c)}</title>
      <line x1="${x.toFixed(1)}" y1="${Y(p.h).toFixed(1)}" x2="${x.toFixed(1)}" y2="${Y(p.l).toFixed(1)}" stroke="${col}" stroke-width="1.6"/>
      <rect x="${(x - bw / 2).toFixed(1)}" y="${y1.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(2.5, y2 - y1).toFixed(1)}" fill="${col}"/></g>`;
  }).join("");
  const xLabels = ["09:00", "10:00", "11:00", "12:00", "13:00", "13:30"].map(t =>
    `<text x="${Math.min(R - 38, Math.max(L, X(t) - 18)).toFixed(1)}" y="${H - 12}" class="dc-label">${t}</text>`).join("");
  return `<div class="digest-taiex-info"><b>${esc(date)}</b>
      <span>開 ${fmt(dayOpen)}</span><span>高 ${fmt(dayHigh)}</span>
      <span>低 ${fmt(dayLow)}</span><span>收 <b>${fmt(dayClose)}</b></span>
      <span class="${cls(change)}">${signed(change)}（${signed(prevClose ? change / prevClose * 100 : 0)}%）</span>
      <span class="hint">昨收 ${fmt(prevClose)}</span></div>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="加權指數當天5分鐘K線圖">
      ${grid}
      <line x1="${L}" y1="${Y(prevClose).toFixed(1)}" x2="${R}" y2="${Y(prevClose).toFixed(1)}" class="dc-prev-line"/>
      <text x="${L + 4}" y="${(Y(prevClose) - 7).toFixed(1)}" class="dc-label">昨收 ${fmt(prevClose, 0)}</text>
      ${candles}
      <line x1="${L}" y1="${Y(dayClose).toFixed(1)}" x2="${R}" y2="${Y(dayClose).toFixed(1)}" stroke="${change >= 0 ? "var(--up)" : "var(--down)"}" stroke-width="1.2" stroke-dasharray="3 5"/>
      ${xLabels}
    </svg>`;
}
function updateDigestTaiexChart() {
  const el = $("#digest-taiex-chart");
  if (el && DIGEST && DIGEST.summary) el.innerHTML = digestTaiexChartInner(DIGEST.summary);
}
function digestChartParts(s) {
  const b = s.breadth || {};
  // 加權指數當天 5 分鐘K線（彙整內嵌當日分時，缺檔時用總覽即時資料補上）
  const taiex = `<div class="digest-chart digest-taiex-chart">
    <h4>加權指數當天K線圖（5分鐘K）</h4>
    <div id="digest-taiex-chart">${digestTaiexChartInner(s)}</div></div>`;
  // 三大法人買賣超橫條
  const flows = (s.institutional || []).filter(f => isNum(f.amount));
  let flowHtml = "";
  if (flows.length) {
    const maxAbs = Math.max(1, ...flows.map(f => Math.abs(f.amount)));
    flowHtml = `<div class="digest-chart"><h4>三大法人買賣超（億元）</h4>` +
      flows.map(f => {
        const w = Math.abs(f.amount) / maxAbs * 50;
        const left = f.amount >= 0 ? 50 : 50 - w;
        return `<div class="flow-row"><span class="name">${esc(f.name)}</span>
          <div class="flow-bar-wrap"><div class="flow-bar" style="left:${left}%;width:${w}%;
            background:${f.amount >= 0 ? "var(--up)" : "var(--down)"}"></div></div>
          <span class="amt ${cls(f.amount)}">${signed(f.amount, 1)} 億</span></div>`;
      }).join("") + `</div>`;
  }
  // 漲跌家數比例條
  const total = (b.up || 0) + (b.flat || 0) + (b.down || 0);
  const breadthHtml = total ? `<div class="digest-chart"><h4>漲跌家數</h4>
    <div class="breadth-bar">
      <div style="flex:${(b.up||0)/total};background:#be123c">上漲 ${fmtInt(b.up)}</div>
      <div style="flex:${(b.flat||0)/total};background:#475569">平盤 ${fmtInt(b.flat)}</div>
      <div style="flex:${(b.down||0)/total};background:#15803d">下跌 ${fmtInt(b.down)}</div>
    </div><p class="hint">漲停 ${fmtInt(b.limitUp)} 檔・跌停 ${fmtInt(b.limitDown)} 檔</p></div>` : "";
  // 產業強弱（成交值前段產業漲跌）
  const inds = ((MARKET && MARKET.industries) || []).filter(i => isNum(i.changePct)).slice(0, 8);
  let indHtml = "";
  if (inds.length) {
    const maxAbs = Math.max(1, ...inds.map(i => Math.abs(i.changePct)));
    indHtml = `<div class="digest-chart"><h4>產業強弱（成交值主要產業漲跌%）</h4>` +
      inds.map(i => {
        const w = Math.abs(i.changePct) / maxAbs * 50;
        const left = i.changePct >= 0 ? 50 : 50 - w;
        return `<div class="flow-row"><span class="name">${esc(i.name)}</span>
          <div class="flow-bar-wrap"><div class="flow-bar" style="left:${left}%;width:${w}%;
            background:${i.changePct >= 0 ? "var(--up)" : "var(--down)"}"></div></div>
          <span class="amt ${cls(i.changePct)}">${signed(i.changePct)}%</span></div>`;
      }).join("") + `</div>`;
  }
  return {taiex, spark: taiex, flow: flowHtml, breadth: breadthHtml, industry: indHtml};
}
function digestMarketChartsHtml(c) {
  const side = [c.breadth, c.industry].filter(Boolean).join("");
  if (!c.taiex && !side) return "";
  return `<div class="digest-market-charts">
    ${c.taiex || ""}
    ${side ? `<div class="digest-market-side">${side}</div>` : ""}
  </div>`;
}
function digestChartsHtml(s) {
  const c = digestChartParts(s);
  const market = digestMarketChartsHtml(c);
  if (!market && !c.flow) return "";
  return `<div class="panel"><h3>盤勢圖表</h3>
    ${market}
    ${c.flow ? `<div class="digest-charts digest-charts-single digest-flow-chart">${c.flow}</div>` : ""}
  </div>`;
}
const SECTION_ICONS = [
  '<svg viewBox="0 0 24 24" class="sec-icon"><polyline points="3,17 8,10 12,13 21,4" fill="none" stroke="currentColor" stroke-width="2.2"/><polyline points="15,4 21,4 21,10" fill="none" stroke="currentColor" stroke-width="2.2"/></svg>',
  '<svg viewBox="0 0 24 24" class="sec-icon"><circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="2.2"/><polyline points="12,7 12,12 16,14" fill="none" stroke="currentColor" stroke-width="2.2"/></svg>',
  '<svg viewBox="0 0 24 24" class="sec-icon"><rect x="4" y="10" width="4" height="9" fill="currentColor"/><rect x="10" y="5" width="4" height="14" fill="currentColor"/><rect x="16" y="13" width="4" height="6" fill="currentColor"/></svg>',
  '<svg viewBox="0 0 24 24" class="sec-icon"><circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="2.2"/><ellipse cx="12" cy="12" rx="4" ry="8.5" fill="none" stroke="currentColor" stroke-width="1.8"/><line x1="3.5" y1="12" x2="20.5" y2="12" stroke="currentColor" stroke-width="1.8"/></svg>',
];

function digestStockChipHtml(st) {
  const conc = isNum(st.brokerConcentration) ? st.brokerConcentration : st.chipConcentration;
  const items = [];
  if (isNum(conc)) items.push(`<span class="dc-chip">集中度
    <span class="dc-meter"><span style="width:${Math.min(100, Math.abs(conc))}%;
      background:${conc >= 0 ? "var(--up)" : "var(--down)"}"></span></span>${fmt(conc,1)}%</span>`);
  if (isNum(st.brokerBuySellDiff)) items.push(
    `<span class="dc-chip ${st.brokerBuySellDiff < 0 ? "down" : "up"}">家數差 ${fmtInt(st.brokerBuySellDiff)}間 ${st.brokerBuySellDiff < 0 ? "集中" : "分散"}</span>`);
  if (isNum(st.brokerMainNet)) items.push(
    `<span class="dc-chip ${cls(st.brokerMainNet)}">主力 ${signed(st.brokerMainNet,0)}張</span>`);
  if (isNum(st.foreignNet)) items.push(
    `<span class="dc-chip ${cls(st.foreignNet)}">外資 ${signed(st.foreignNet,0)}張</span>`);
  return items.length ? `<div class="dc-chips">${items.join("")}</div>` : "";
}

/* 每日彙整策略股籌碼日報整排：同選股結果欄位與彩色標籤，名稱/代號固定欄。 */
function digestChipTableHtml(st) {
  return `<div class="chip-table-wrap digest-chip-wrap"><table class="chip-table digest-chip-table"><colgroup><col style="width:12%"><col style="width:5.5%"><col style="width:5.5%"><col style="width:6.5%"><col style="width:7%"><col style="width:5%"><col style="width:6%"><col style="width:7%"><col style="width:5.5%"><col style="width:5.5%"><col style="width:5%"><col style="width:6.5%"><col style="width:6%"><col style="width:6%"><col style="width:5%"><col style="width:6%"></colgroup>
    <thead><tr class="chip-col-row"><th>股票名稱<br>股票代號</th><th>收盤價</th>
      <th>漲幅(%)</th><th>成交量</th><th>主力</th><th>家數差</th><th>籌碼集中</th>
      <th>外資</th><th>投信</th><th>自營商</th><th>主動ETF</th><th>中實戶</th>
      <th>融資</th><th>融券</th><th>券資比</th><th>借券賣</th></tr></thead>
    <tbody>${chipRowHtml(st)}</tbody>
  </table></div>`;
}

/* 每月大戶持股（外資／董監／400張以上），個股詳情表與彙整大戶表共用。
   只取既有快照：外資與400張取該月最後一期，董監取該月申報值；缺漏回 null 不推估。 */
function monthlyHoldings(code, baseDate) {
  const months = [];
  const base = baseDate || (DIGEST && DIGEST.summary && DIGEST.summary.dataDate) || META.dataDate || "2026-12-17";
  const now = new Date(base + "T00:00:00");
  for (let i = 9; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    months.push(`${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, "0")}`);
  }
  const pick = (snaps, conv) => months.map(mo => {
    // 同月多個快照（週資料/回補中）由新到舊找第一個有該股值的，
    // 避免最新快照尚缺該股時整月變「—」。
    const keys = Object.keys(snaps || {})
      .filter(d => d.replace("-", "/").startsWith(mo)).sort().reverse();
    for (const key of keys) {
      const v = snaps[key] ? snaps[key][code] : null;
      const out = conv ? conv(v) : v;
      if (isNum(out)) return out;
    }
    return null;
  });
  return {
    months,
    foreign: pick(HOLDINGS_M && HOLDINGS_M.foreign),
    directors: months.map(mo => {
      const snap = (HOLDINGS_M && HOLDINGS_M.directors || {})[mo.replace("/", "-")];
      const v = snap && code in snap ? snap[code] : null;
      return isNum(v) ? v : null;
    }),
    big400: pick(HOLDINGS_M && HOLDINGS_M.holders,
      v => Array.isArray(v) ? (v[0] ?? null)
        : (v && typeof v === "object") ? (v.big400 ?? v.ratio400 ?? null) : v),
  };
}


/* 每週大戶持股（gl，Chia 2026-12-28「外資持股跟400張大戶持股比
   能每週統計嗎」）：以集保每週一期日期為列（間隔>=5天取一期，
   近12週新到舊），外資取該日或前7日內最近快照，週增減為與
   下一列（上一週）差（pp）；缺值「—」不推估。集保期數不足時
   改以外資每週快照為列、400張取14日內最近一期。 */
function weeklyHoldings(code) {
  if (!HOLDINGS_M) return [];
  const bigOf = v => Array.isArray(v) ? (v[0] ?? null)
    : (v && typeof v === "object") ? (v.big400 ?? v.ratio400 ?? null) : v;
  const holders = HOLDINGS_M.holders || {}, foreign = HOLDINGS_M.foreign || {};
  const gapDays = (a, b) => (new Date(a) - new Date(b)) / 864e5;
  const pickWeekly = dates => {
    const out = [];
    for (const d of dates) {
      if (!out.length || gapDays(out[out.length - 1], d) >= 5) out.push(d);
      if (out.length >= 13) break;
    }
    return out;
  };
  const foreignDates = Object.keys(foreign)
    .filter(d => isNum(foreign[d] && foreign[d][code])).sort().reverse();
  const holderDates = Object.keys(holders)
    .filter(d => isNum(bigOf(holders[d] && holders[d][code]))).sort().reverse();
  const foreignAt = date => {
    for (const d of foreignDates)
      if (d <= date && gapDays(date, d) <= 7) return foreign[d][code];
    return null;
  };
  const bigAt = date => {
    for (const d of holderDates)
      if (d <= date && gapDays(date, d) <= 14) return bigOf(holders[d][code]);
    return null;
  };
  let rows = pickWeekly(holderDates)
    .map(d => ({date: d, foreign: foreignAt(d), big400: bigOf(holders[d][code])}));
  if (rows.length < 2)
    rows = pickWeekly(foreignDates)
      .map(d => ({date: d, foreign: foreign[d][code], big400: bigAt(d)}));
  rows.forEach((r, i) => {
    const o = rows[i + 1];
    // 期距超過14天（舊期只有月回補）不算週增減，顯示「—」不冒充
    const weekly = o && gapDays(r.date, o.date) <= 14;
    r.foreignChange = weekly && isNum(r.foreign) && isNum(o.foreign)
      ? Math.round((r.foreign - o.foreign) * 100) / 100 : null;
    r.big400Change = weekly && isNum(r.big400) && isNum(o.big400)
      ? Math.round((r.big400 - o.big400) * 100) / 100 : null;
  });
  return rows.slice(0, 12);
}
function dailyForeignHoldingsTableHtml(code) {
  if (!HOLDINGS_M) return "";
  const foreign = HOLDINGS_M.foreign || {};
  const dates = Object.keys(foreign)
    .filter(d => isNum(foreign[d] && foreign[d][code])).sort().reverse().slice(0, 13);
  if (dates.length < 2) return "";
  const gapDays = (a, b) => (new Date(a) - new Date(b)) / 864e5;
  const pp = v => isNum(v)
    ? `<span class="${cls(v)}">${signed(v)}pp</span>` : "—";
  const rows = dates.slice(0, 12).map((d, i) => {
    const prevD = dates[i + 1];
    const ch = prevD && gapDays(d, prevD) <= 7
      ? Math.round((foreign[d][code] - foreign[prevD][code]) * 100) / 100 : null;
    return `<tr><td>${esc(d)}</td><td>${fmt(foreign[d][code])}%</td><td>${pp(ch)}</td></tr>`;
  }).join("");
  return `<div class="table-wrap strategy-holdings-wrap">` +
    `<table class="detail-holdings strategy-holdings">` +
    `<thead><tr><th>日期（日）</th><th>外資持股比率</th><th>日增減（vs 前一交易日）</th></tr></thead>` +
    `<tbody>${rows}</tbody></table></div>` +
    `<p class="hint">外資持股每日統計（近12個交易日快照，最新一期 ${esc(dates[0])}）；上市/上櫃公布時間不同，未公布市場停在前一交易日，不冒充當日。日增減紅增綠減（百分點），期距超過7天顯示「—」不冒充昨日。</p>`;
}
function weeklyHoldingsTableHtml(code) {
  const rows = weeklyHoldings(code);
  const daily = dailyForeignHoldingsTableHtml(code);
  if (!rows.length) return daily;
  const cell = v => isNum(v) ? fmt(v) + "%" : "—";
  const pp = v => isNum(v)
    ? `<span class="${cls(v)}">${signed(v)}pp</span>` : "—";
  return daily + `<div class="table-wrap strategy-holdings-wrap">` +
    `<table class="detail-holdings strategy-holdings">` +
    `<thead><tr><th>日期（週）</th><th>外資持股比率</th><th>週增減</th>` +
    `<th>400張以上持股比率</th><th>週增減</th></tr></thead><tbody>` +
    rows.map(r => `<tr><td>${esc(r.date)}</td><td>${cell(r.foreign)}</td>` +
      `<td>${pp(r.foreignChange)}</td><td>${cell(r.big400)}</td>` +
      `<td>${pp(r.big400Change)}</td></tr>`).join("") +
    `</tbody></table></div>` +
    `<p class="hint">每週統計：400張為集保股權分散表每週一期（維持每週）；外資另有上方每日表，本表外資取該日（或前7日內最近）持股比供週對照。週增減紅增綠減（百分點）；較舊期距超過14天者週增減顯示「—」，每週快照累積後自動補齊。</p>`;
}

/* 彙整策略股 K 線均線開關：月線/季線/半年線/年線可點選顯示/隱藏（同個股頁），
   狀態存 localStorage；資料不足該線不畫、圖例標「資料累積中」，不推估。 */
const DIGEST_MA_DEFS = [20, 60, 120, 240];
let DIGEST_MA_HIDDEN = new Set();
try { DIGEST_MA_HIDDEN = new Set(JSON.parse(localStorage.getItem("tidebot-digest-ma-hidden") || "[]")); } catch (e) {}
function digestMaColor(n) {
  const hit = chartPalette().ma.find(([m]) => m === n);
  return hit ? hit[1] : "#f59e0b";
}
function digestKlineRows(code) {
  const dates = (KLINE && KLINE.dates) || [];
  const arr = (KLINE && KLINE.series && KLINE.series[code]) || [];
  let rows = dates.map((d, i) => ({d, v: arr[i]}))
    .filter(r => r.v && isNum(r.v[3]))
    .map(r => ({d: r.d, o: isNum(r.v[0]) ? r.v[0] : null,
      h: isNum(r.v[1]) ? r.v[1] : r.v[3], l: isNum(r.v[2]) ? r.v[2] : r.v[3],
      c: r.v[3], vol: isNum(r.v[4]) ? r.v[4] : null}));
  let segStart = 0;
  for (let i = 1; i < rows.length; i++)
    if ((new Date(rows[i].d) - new Date(rows[i - 1].d)) / 864e5 > 14) segStart = i;
  return rows.slice(segStart);
}
function digestMaLegendHtml(code) {
  const rows = digestKlineRows(code);
  const closes = rows.map(r => r.c);
  return `<div class="digest-ma-legend">` + DIGEST_MA_DEFS.map(n => {
    const series = maSeries(closes, n);
    const latest = series.length ? series.at(-1) : null;
    const off = DIGEST_MA_HIDDEN.has(n);
    const label = isNum(latest) ? `${MA_LABEL[n]} ${fmt(latest)}`
      : `${MA_LABEL[n]} 資料累積中（需 ${n} 日）`;
    return `<button type="button" class="ma-toggle${off ? " ma-off" : ""}" data-digest-ma="${n}" ` +
      `title="點選顯示/隱藏${MA_LABEL[n]}" style="color:${digestMaColor(n)}">— ${label}</button>`;
  }).join("") + `</div>`;
}

function digestRsiLatest(code) {
  const rows = digestKlineRows(code), closes = rows.map(r => r.c);
  const r5 = rsiSeries(closes, 5).at(-1), r10 = rsiSeries(closes, 10).at(-1);
  return {r5, r10, risk: (isNum(r5) && r5 > 90) || (isNum(r10) && r10 > 90)};
}
function digestRsiHtml(code) {
  const {r5, r10, risk} = digestRsiLatest(code);
  const P = chartPalette();
  return `<div class="digest-rsi-legend"><span style="color:${P.rsi5}">— RSI5 ${isNum(r5) ? fmt(r5,1) : "—"}</span>` +
    `<span style="color:${P.rsi10}">— RSI10 ${isNum(r10) ? fmt(r10,1) : "—"}</span>` +
    (risk ? `<span class="rsi-risk">⚠ RSI 超過 90，短線過熱風險高，追高小心</span>` : "") + `</div>`;
}

/* 彙整 K 線圖幾何（繪圖與滑鼠十字線共用，確保座標一致） */
function digestKlineGeom(code) {
  const rows = digestKlineRows(code);
  const view = rows.slice(-66);
  if (view.length < 2) return null;
  const W = 560, H = 378, L = 96, R = 58, T = 14, priceH = 196, volT = 226, volH = 34, rsiT = 286, rsiH = 62;
  const closes = rows.map(r => r.c), offset = rows.length - view.length;
  const maByN = {};
  DIGEST_MA_DEFS.forEach(n => { maByN[n] = maSeries(closes, n); });
  const maVals = DIGEST_MA_DEFS.filter(n => !DIGEST_MA_HIDDEN.has(n))
    .flatMap(n => maByN[n].slice(offset).filter(isNum));
  const hi = Math.max(...view.map(r => r.h), ...maVals),
        lo = Math.min(...view.map(r => r.l), ...maVals);
  const pad = (hi - lo) * 0.06 || 1, top = hi + pad, bot = lo - pad;
  const step = (W - L - R) / view.length;
  const X = i => L + step * (i + 0.5);
  const Y = v => T + (top - v) / (top - bot) * priceH;
  const rsiByN = {5: rsiSeries(closes, 5), 10: rsiSeries(closes, 10)};
  return {rows, view, closes, offset, W, H, L, R, T, priceH, volT, volH, rsiT, rsiH,
    top, bot, step, X, Y, maByN, rsiByN};
}
/* 彙整 K 線資訊列：滑鼠移動/點選日期顯示當天情況（預設最後一天） */
function digestKlineInfoHtml(code, idx) {
  const g = digestKlineGeom(code);
  if (!g) return "";
  const i = (idx === undefined || idx === null)
    ? g.view.length - 1 : Math.max(0, Math.min(g.view.length - 1, idx));
  const r = g.view[i], gi = g.offset + i;
  const prevC = gi > 0 ? g.closes[gi - 1] : r.c;
  const chg = r.c - prevC, pct = prevC ? chg / prevC * 100 : 0;
  const dec = r.c >= 100 ? 1 : 2;
  const lc = limitCls(pct);
  /* 均線/RSI 數值與過熱提醒已在上方圖例列顯示，資訊列只留當天開高低收量，不重複 */
  return `<b>${esc(r.d)}</b>　開 ${isNum(r.o) ? fmt(r.o, dec) : "—"}　高 ${fmt(r.h, dec)}　低 ${fmt(r.l, dec)}　` +
    `收 <b class="${lc || cls(chg)}"${lc ? ` title="${lc === "limit-up" ? "漲停" : "跌停"}"` : ""}>${fmt(r.c, dec)}</b> ` +
    `<span class="${lc || cls(chg)}">${signed(chg, dec)}（${signed(pct)}%）</span>` +
    (isNum(r.vol) ? `　量 ${fmtInt(r.vol)} 張` : "");
}

/* 彙整策略股：左 K 線圖（近 66 個交易日＋月/季/半年/年線可開關＋成交量＋RSI副圖） */
function digestKlineSvg(code) {
  const g = digestKlineGeom(code);
  if (!g)
    return '<p class="hint">K線歷史資料累積中。</p>';
  const {rows, view, closes, offset, W, H, L, R, T, priceH, volT, volH, rsiT, rsiH,
    top, bot, step, X, Y, maByN} = g;
  const maxVol = Math.max(1, ...view.map(r => r.vol || 0));
  const bw = Math.max(2, Math.min(9, step * 0.62));
  let grid = "", candles = "", vols = "";
  for (let g = 0; g <= 4; g++) {
    const v = bot + (top - bot) * g / 4, y = Y(v);
    grid += `<line x1="${L}" y1="${y.toFixed(1)}" x2="${W - R}" y2="${y.toFixed(1)}" class="dsc-grid"/>` +
      `<text x="${W - R + 6}" y="${(y + 4).toFixed(1)}" class="dc-label">${fmt(v, v >= 100 ? 0 : 2)}</text>`;
  }
  view.forEach((r, i) => {
    const prevC = i ? view[i - 1].c : r.c;
    const open = isNum(r.o) ? r.o : prevC;
    const up = r.c >= open, color = up ? "var(--up)" : "var(--down)";
    const y1 = Y(Math.max(open, r.c)), y2 = Y(Math.min(open, r.c));
    candles += `<line x1="${X(i).toFixed(1)}" y1="${Y(r.h).toFixed(1)}" x2="${X(i).toFixed(1)}" y2="${Y(r.l).toFixed(1)}" stroke="${color}" stroke-width="1.2"/>` +
      `<rect x="${(X(i) - bw / 2).toFixed(1)}" y="${y1.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(1.6, y2 - y1).toFixed(1)}" fill="${color}"/>`;
    if (isNum(r.vol)) {
      const vh = r.vol / maxVol * volH;
      vols += `<rect x="${(X(i) - bw / 2).toFixed(1)}" y="${(volT + volH - vh).toFixed(1)}" width="${bw.toFixed(1)}" height="${vh.toFixed(1)}" fill="${color}" opacity="0.55"/>`;
    }
  });
  // 月/季/半年/年線（用顯示區間之前的收盤一起算；缺值段斷開，不推估）
  let ma = "";
  DIGEST_MA_DEFS.forEach(n => {
    if (DIGEST_MA_HIDDEN.has(n)) return;
    let pts = [];
    const flush = () => {
      if (pts.length > 1)
        ma += `<polyline points="${pts.join(" ")}" fill="none" stroke="${digestMaColor(n)}" stroke-width="1.8"/>`;
      pts = [];
    };
    view.forEach((r, i) => {
      const v = maByN[n][offset + i];
      if (isNum(v)) pts.push(`${X(i).toFixed(1)},${Y(v).toFixed(1)}`); else flush();
    });
    flush();
  });
  // RSI5/RSI10 副圖（90 以上紅色風險區＋紅虛線）
  const P = chartPalette();
  const rsiByN = g.rsiByN;
  const rsiY = v => rsiT + (100 - v) / 100 * rsiH;
  let rsiSvg = `<rect x="${L}" y="${rsiT}" width="${W - L - R}" height="${(rsiH * 0.10).toFixed(1)}" fill="rgba(244,63,94,.14)"/>`;
  [30, 50, 70].forEach(v => {
    rsiSvg += `<line x1="${L}" y1="${rsiY(v).toFixed(1)}" x2="${W - R}" y2="${rsiY(v).toFixed(1)}" class="dsc-grid"/>` +
      `<text x="${W - R + 6}" y="${(rsiY(v) + 4).toFixed(1)}" class="dc-label">${v}</text>`;
  });
  rsiSvg += `<line x1="${L}" y1="${rsiY(90).toFixed(1)}" x2="${W - R}" y2="${rsiY(90).toFixed(1)}" stroke="#f43f5e" stroke-width="1.4" stroke-dasharray="5 4"/>` +
    `<text x="${W - R + 6}" y="${(rsiY(90) + 4).toFixed(1)}" fill="#f43f5e" font-size="11" font-weight="700">90</text>`;
  [[5, P.rsi5], [10, P.rsi10]].forEach(([n, col]) => {
    let pts = [];
    const flush = () => { if (pts.length > 1)
      rsiSvg += `<polyline points="${pts.join(" ")}" fill="none" stroke="${col}" stroke-width="1.8"/>`; pts = []; };
    view.forEach((r, i) => { const v = rsiByN[n][offset + i];
      if (isNum(v)) pts.push(`${X(i).toFixed(1)},${rsiY(v).toFixed(1)}`); else flush(); });
    flush();
  });
  // 左側成交量分布（價格區間量，紅漲日量／綠跌日量，向右延伸，同個股頁）
  const bins = 26, bv = Array.from({length:bins}, () => ({up:0, dn:0}));
  view.forEach((r, i) => {
    const b = Math.min(bins-1, Math.max(0, Math.floor((r.c-bot)/(top-bot)*bins)));
    const prevC = i ? view[i-1].c : r.c;
    const open = isNum(r.o) ? r.o : prevC;
    bv[b][r.c >= open ? "up" : "dn"] += r.vol || 0;
  });
  const mb = Math.max(1, ...bv.map(b => b.up + b.dn));
  let profile = `<text x="8" y="${T + 10}" class="dc-label">量分布</text>`;
  bv.forEach((b, i) => {
    const y = Y(bot + (i+1)/bins*(top-bot)), h = Math.max(1, priceH/bins - 1.5);
    const wu = b.up/mb*(L-16), wd = b.dn/mb*(L-16);
    if (wu > 0) profile += `<rect x="8" y="${y.toFixed(1)}" width="${wu.toFixed(1)}" height="${h.toFixed(1)}" fill="var(--up)" opacity="0.8"/>`;
    if (wd > 0) profile += `<rect x="${(8+wu).toFixed(1)}" y="${y.toFixed(1)}" width="${wd.toFixed(1)}" height="${h.toFixed(1)}" fill="var(--down)" opacity="0.8"/>`;
  });
  const last = view.at(-1);
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(code)} K線圖" class="digest-kline-svg">
    ${profile}${grid}${vols}${candles}${ma}${rsiSvg}
    <g class="digest-cross" style="display:none">
      <line class="dc-cross-v" x1="0" y1="${T}" x2="0" y2="${rsiT + rsiH}"/>
      <line class="dc-cross-h" x1="${L}" y1="0" x2="${W - R}" y2="0"/>
      <circle class="dc-cross-dot" cx="0" cy="0" r="4.5"/>
    </g>
    <text x="${L}" y="${volT - 6}" class="dc-label">成交量</text>
    <text x="${L}" y="${rsiT - 6}" class="dc-label">RSI</text>
    <text x="${L}" y="${H - 6}" class="dc-label">${esc(view[0].d)}</text>
    <text x="${W - R}" y="${H - 6}" text-anchor="end" class="dc-label">${esc(last.d)}　收 ${fmt(last.c)}</text>
  </svg>`;
}

/* 彙整策略股：右 每月大戶持股直立式表格（照截圖：年度/月份｜外資｜董監｜400張以上，
   月份新到舊逐列；缺值顯示「—」，不推估補值） */
function digestHoldingsTableHtml(code) {
  if (!HOLDINGS_M) {
    loadHoldingsMonthly().catch(() => {});
    return '<p class="hint">每週大戶持股載入中…</p>';
  }
  const h = monthlyHoldings(code);
  const etf = isEtfStock(STOCKS.find(x => x.code === code) || {code});
  const cell = v => isNum(v) ? fmt(v) + "%" : "—";
  const order = h.months.map((m, i) => i).reverse();
  return weeklyHoldingsTableHtml(code) +
  `<div class="table-wrap strategy-holdings-wrap">
    <table class="detail-holdings strategy-holdings">
      <thead><tr><th>年度/月份</th><th>外資持股比率</th>${etf ? "" : "<th>董監持股比率</th>"}<th>400張以上持股比率</th></tr></thead>
      <tbody>
      ${order.map(i => `<tr><td>${h.months[i]}</td><td>${cell(h.foreign[i])}</td>` +
        (etf ? "" : `<td>${cell(h.directors[i])}</td>`) + `<td>${cell(h.big400[i])}</td></tr>`).join("")}
      </tbody>
    </table>
  </div>`;
}

/* 個股標題格式（彙整/個股頁共用）：★名稱 代號 收盤價 漲幅%
   次行：日期收盤｜上市/上櫃｜股本｜產業｜最新財報｜月營收｜法說會｜逐字稿日期
   缺資料欄位誠實省略不編造（法說會/逐字稿目前無資料來源，有欄位才顯示）。
   sharesOutstanding 單位為張，股本（面額10元）= 張×1000股×10元 = 張/10000 億。 */
function stockCapitalText(s) {
  return isNum(s.sharesOutstanding) ? "股本 " + fmt(s.sharesOutstanding / 10000) + " 億" : "";
}
function stockHeadMetaHtml(s, dateStr) {
  const parts = [];
  if (dateStr) parts.push(esc(dateStr) + " 收盤");
  if (s.market) parts.push(esc(s.market));
  if (isEtfStock(s)) {
    /* ETF 無股本/財報/月營收/法說，改規模/淨值/折溢價/配息 */
    const mcap = isNum(s.close) && isNum(s.sharesOutstanding) ? s.close * s.sharesOutstanding / 1e5 : null;
    if (mcap) parts.push("規模約 " + fmtInt(mcap) + " 億");
    if (s.industry) parts.push(esc(s.industry));
    if (isNum(s.etfNav)) parts.push("預估淨值 " + fmt(s.etfNav) + " 元");
    const prem = isNum(s.etfPremium) ? s.etfPremium
      : (isNum(s.close) && isNum(s.etfNav) && s.etfNav ? (s.close / s.etfNav - 1) * 100 : null);
    if (isNum(prem)) parts.push("折溢價 " + (prem >= 0 ? "+" : "") + fmt(prem) + "%");
    const yld = isNum(s.dividendYieldCalc) ? s.dividendYieldCalc : s.dividendYield;
    if (isNum(yld)) parts.push("殖利率 " + fmt(yld) + "%");
    if (s.dividendFreq) parts.push(esc(s.dividendFreq));
    return parts.length ? `<div class="s-meta hint">${parts.join("｜")}</div>` : "";
  }
  const cap = stockCapitalText(s); if (cap) parts.push(cap);
  if (s.industry) parts.push(esc(s.industry));
  if (s.quarterLabel) parts.push("最新財報 " + esc(s.quarterLabel) +
    (isNum(s.epsQuarter) ? "・EPS " + fmt(s.epsQuarter) + " 元" : ""));
  if (s.revenueMonthLabel) {
    const rev = [];
    if (isNum(s.revenueMonthMoM)) rev.push("月增率 " + signed(s.revenueMonthMoM, 1) + "%");
    if (isNum(s.revenueMonthYoY)) rev.push("年增率 " + signed(s.revenueMonthYoY, 1) + "%");
    if (isNum(s.revenueCumYoY)) rev.push("累積年增率 " + signed(s.revenueCumYoY, 1) + "%");
    parts.push("月營收 " + esc(s.revenueMonthLabel) + (rev.length ? " " + rev.join("・") : ""));
  }
  if (s.investorConferenceDate) parts.push("法說會 " + esc(s.investorConferenceDate));
  if (s.transcriptDate) parts.push("逐字稿 " + esc(s.transcriptDate));
  return parts.length ? `<div class="s-meta hint">${parts.join("｜")}</div>` : "";
}
function stockStarHtml(code) {
  const on = watchlist.has(code);
  return `<button type="button" class="star ${on ? "on" : ""}" data-star-head="${esc(code)}" ` +
    `title="加入/移除自選股">${on ? "★" : "☆"}</button>`;
}

function digestStockChartsHtml(st) {
  return `<div class="strategy-charts">
    <div class="digest-chart strategy-chart" data-digest-kline="${esc(st.code)}">
      <h4>${esc(st.name || "")}（${esc(st.code)}）K線圖 <span class="hint">近 66 個交易日・均線可點選顯示/隱藏・滑鼠移動/點選看當天</span></h4>
      ${digestMaLegendHtml(st.code)}
      ${digestRsiHtml(st.code)}
      <div class="chart-info digest-kline-info">${digestKlineInfoHtml(st.code)}</div>
      ${digestKlineSvg(st.code)}
    </div>
    <div class="digest-chart strategy-chart">
      <h4>${esc(st.name || "")}（${esc(st.code)}）每週大戶持股 <span class="hint">近 12 週＋近 10 個月・缺值顯示「—」</span></h4>
      ${digestHoldingsTableHtml(st.code)}
    </div>
  </div>`;
}
/* ================= 每日彙整：手寫市場筆記圖（4 頁） =================
   依當天彙整重點自動產生 4 頁筆記本風格圖片（canvas），可逐頁下載 PNG：
   (1/4) 台股盤勢與週線 (2/4) 國際市場與事件 (3/4) 外資與法人籌碼
   (4/4) 展望與投資策略。內容只取當日彙整/站內資料，數字與彙整內文同口徑；
   沒有的資料不編造，只用抓到的盤勢與國際市場數據。 */
function noteLineText(line) {
  return (line.parts || []).map(x => x[0]).join("");
}
function digestNotePages() {
  const d = DIGEST, s = d.summary, a = d.article || {};
  const dateStr = s.dataDate || d.date || "";
  const md = dateStr.slice(5).replace("-", "/");
  const idx = (s.indices || []).find(x => String(x.name).includes("加權")) || (s.indices || [])[0] || {};
  const b = s.breadth || {}, m = s.margin || {};
  const inst = Object.fromEntries((s.institutional || []).map(f => [f.name, f.amount]));
  const sec = k => (a.sections || []).find(x => x.key === k) || {};
  const paras = k => (sec(k).paragraphs || []).join(" ");
  const taiexText = paras("taiex"), chipsText = paras("chips"),
        futuresText = paras("futures"), globalText = paras("global");
  const allText = [a.intro || "", taiexText, futuresText, chipsText, globalText].join(" ");
  const grab = (re, text) => { const mm = String(text || "").match(re); return mm ? mm[1] : null; };
  const num = t => t == null ? null : parseFloat(String(t).replace(/,/g, ""));
  const buySell = v => !isNum(v) || v === 0 ? "持平" : (v > 0 ? "買超" : "賣超");
  // parts: [文字, 螢光色 yellow|pink|blue|green|null]
  const L = (parts, doodle) => ({parts: parts.filter(x => x[0]), doodle: doodle || "star"});

  /* ---- (1/4) 台股盤勢與週線 ---- */
  const open = grab(/以\s*([\d,]+\.?\d*)\s*點開盤/, taiexText);
  const high = grab(/最高衝上\s*([\d,]+\.?\d*)\s*點/, taiexText);
  const surge = grab(/大漲\s*\+?([\d,]+\.?\d*)\s*點/, taiexText);
  const low = grab(/翻黑至\s*([\d,]+\.?\d*)\s*點/, taiexText) ||
              grab(/低點\s*([\d,]+\.?\d*)\s*點/, taiexText);
  const monthLine = grab(/月線（20日均線\s*([\d,]+)\s*點）/, taiexText);
  const weekly = grab(/週線(?:強彈|大漲|上漲|下跌|重挫)\s*([\d,]+)\s*點（([+-]?[\d.]+)%）/, taiexText);
  const weeklyPct = grab(/週線(?:強彈|大漲|上漲|下跌|重挫)\s*[\d,]+\s*點（([+-]?[\d.]+)%）/, taiexText);
  const tsmc = taiexText.match(/台積電（2330）[^。]*?收在\s*([\d,]+)\s*元（(上漲|下跌)\s*([\d.]+)%）/);
  const limitNames = grab(/漲停亮燈以成交值計領先：([^等。]+)等/, taiexText);
  const strong = (s.sectorStrong || []).slice(0, 2).map(x => x.name).filter(Boolean);
  const chg = idx.change, up = isNum(chg) && chg > 0;
  const p1 = [];
  if (high && surge) p1.push(L([
    ["加權指數早盤衝高逾 ", null], [fmtInt(num(surge)) + " 點", "yellow"],
    ["至 ", null], [fmtInt(num(high)) + " 點", "yellow"],
    ...(low ? [["，隨後賣壓", null], ["翻黑至 " + fmtInt(num(low)) + " 點", "pink"]] : [])
  ], low ? "down" : "up"));
  else if (isNum(idx.value)) p1.push(L([
    ["加權指數", null], [up ? "上漲" : "下跌", up ? "pink" : "green"],
    [" " + fmtInt(Math.abs(chg || 0)) + " 點", "yellow"]], up ? "up" : "down"));
  if (isNum(idx.value)) {
    const kCross = high && num(high) >= Math.ceil(idx.value / 1000) * 1000 &&
      idx.value < Math.ceil(idx.value / 1000) * 1000;
    p1.push(L([
      ["終場" + (up ? "收漲 " : "收跌 "), null],
      [fmt(Math.abs(chg || 0)) + " 點", up ? "pink" : "green"],
      ["，收 " + fmt(idx.value) + " 點", null],
      ...(kCross ? [["，" + Math.ceil(idx.value / 1000) + "K 得而復失", "pink"]] : []),
      ...(monthLine ? [["，月線 " + monthLine + " 點", "blue"]] : [])
    ], up ? "up" : "down"));
  }
  if (isNum(s.turnover)) p1.push(L([
    ["成交值 ", null],
    [(s.turnover >= 10000 ? "突破兆元天量（" + fmt(s.turnover / 10000) + " 兆元）"
                           : fmt(s.turnover, 1) + " 億元"), "blue"],
    ["，換手" + (s.turnover >= 8000 ? "激烈" : "溫和"), null]
  ], "money"));
  if (weekly) p1.push(L([
    ["本週週線", null],
    [(num(weeklyPct) >= 0 ? "強彈 " : "下跌 ") + fmtInt(num(weekly)) + " 點（" +
      weeklyPct.replace(/^\+/, num(weeklyPct) >= 0 ? "+" : "") + "%）", "yellow"],
    ["，週線" + (num(weeklyPct) >= 0 ? "順利翻紅" : "收黑整理"), null]
  ], "chart"));
  else if (isNum(b.up)) p1.push(L([
    ["上漲 ", null], [fmtInt(b.up) + " 檔", "pink"], ["、下跌 ", null],
    [fmtInt(b.down) + " 檔", "green"], ["，漲停 " + fmtInt(b.limitUp) + " 檔", null]
  ], "chart"));
  if (tsmc || strong.length || limitNames) p1.push(L([
    ["領軍：", null],
    ...(tsmc ? [["台積電收 " + tsmc[1] + " 元（" + (tsmc[2] === "上漲" ? "+" : "-") + tsmc[3] + "%）",
                  tsmc[2] === "上漲" ? "pink" : "green"], ["，", null]] : []),
    ...(limitNames ? [[limitNames.trim().split("、").slice(0, 3).join("、") + " 等漲停亮燈", "pink"]]
                    : strong.length ? [[strong.join("、") + " 族群撐場", "pink"]] : [])
  ], "chip"));
  const page1 = {title: `${md} 市場筆記（1/4）：台股${isNum(s.turnover) && s.turnover >= 10000 ? "爆兆元天量" : "盤勢重點"}${weekly ? "與週線" + (num(weeklyPct) >= 0 ? "反彈" : "整理") : ""}`,
                 lines: p1};

  /* ---- (2/4) 國際市場與事件 ---- */
  const p2 = [], usedTitles = new Set();
  const quad = /四巫日/.test(allText);
  if (quad) p2.push(L([
    ["今晚迎美股", null], ["「四巫日」終極結算", "yellow"],
    ["（期貨、選擇權同日到期）", null]], "warn"));
  const night = s.futuresNight || {};
  if (isNum(night.value)) p2.push(L([
    ["台指期夜盤" + (night.time ? " " + night.time : "") + " 報 ", null],
    [fmtInt(night.value) + " 點", isNum(night.change) && night.change < 0 ? "green" : "pink"],
    ...(isNum(night.change) ? [["，" + (night.change >= 0 ? "上漲 " : "下跌 ") +
      fmtInt(Math.abs(night.change)) + " 點", null]] : [])
  ], isNum(night.change) && night.change < 0 ? "down" : "up"));
  if (quad) p2.push(L([
    ["結算影響將直接反映於", null], ["下一個交易日開盤", "blue"]], "calendar"));
  else if (sec("futures").subtitle) p2.push(L([
    ["台指期：", null], [sec("futures").subtitle, "blue"]], "chart"));
  if (p2.length < 3 && sec("global").verdict) p2.push(L([
    ["利率與匯率一變調，", null], ["外資腳步最先跟著換", "pink"]], "warn"));
  const page2 = {title: `${md} 市場筆記（2/4）：${quad ? "國際市場與四巫日結算" : "國際市場與事件焦點"}`,
                 lines: p2.slice(0, 5)};

  /* ---- (3/4) 外資與法人籌碼 ---- */
  const p3 = [];
  const amt = (label, v, note, doodle) => isNum(v) ? L([
    [label, null],
    [buySell(v) + " " + fmt(Math.abs(v), 1) + " 億元", v > 0 ? "pink" : v < 0 ? "green" : "yellow"],
    ...(note ? [["，" + note, null]] : [])
  ], doodle) : null;
  const totalLine = amt("集中市場三大法人合計", inst["合計"], null, "star");
  if (totalLine) p3.push(totalLine);
  const fLine = amt("外資", inst["外資"],
    isNum(inst["外資"]) ? (inst["外資"] > 0 ? "站在買方回補" : "站在賣方調節") : null,
    isNum(inst["外資"]) && inst["外資"] < 0 ? "down" : "smile");
  if (fLine) p3.push(fLine);
  const tLine = amt("投信", inst["投信"],
    isNum(inst["投信"]) ? (inst["投信"] > 0 ? "內資撐盤" : "內資先落袋休息") : null, "star");
  if (tLine) p3.push(tLine);
  const dLine = amt("自營商", inst["自營商"], null, "chart");
  if (dLine) p3.push(dLine);
  const fFocus = grab(/外資買超前五（以張數計）：([^。]+)。/, chipsText);
  if (fFocus) {
    const names = [...fFocus.matchAll(/([^\s、（]+)（\d+）/g)].map(x => x[1]).slice(0, 3);
    if (names.length) p3.push(L([
      ["外資回補焦點：", null], [names.join("、"), "green"],
      ["，顯示認同台灣基本面", null]], "chip"));
  }
  if (isNum(m.marginChange)) p3.push(L([
    ["融資", null],
    [(m.marginChange >= 0 ? "增加 " : "減少 ") + fmtInt(Math.abs(m.marginChange)) + " 張",
     m.marginChange >= 0 ? "pink" : "green"],
    ...(isNum(m.shortChange) ? [["，融券" + (m.shortChange >= 0 ? "增加 " : "減少 ") +
      fmtInt(Math.abs(m.shortChange)) + " 張", null]] : []),
    ["，留意追價風險", null]
  ], "warn"));
  const page3 = {title: `${md} 市場筆記（3/4）：外資${isNum(inst["外資"]) && inst["外資"] < 0 ? "調節" : "回補"}與法人籌碼`,
                 lines: p3.slice(0, 6)};

  /* ---- (4/4) 展望與投資策略 ---- */
  let nextLabel = "下一個交易日";
  const dm = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dm) {
    const nd = new Date(Date.UTC(+dm[1], +dm[2] - 1, +dm[3]));
    let gap = 0;
    do { nd.setUTCDate(nd.getUTCDate() + 1); gap++; } while ([0, 6].includes(nd.getUTCDay()));
    nextLabel = (gap > 1 ? "下週" + "日一二三四五六"[nd.getUTCDay()] : "明日") +
      "（" + (nd.getUTCMonth() + 1) + "/" + nd.getUTCDate() + "）";
  }
  const watch = a.watchPoints || [];
  const p4 = [];
  if (watch[0]) p4.push(L([
    [nextLabel + "觀察重點：", null], [watch[0].title, "pink"]], "warn"));
  if (low) p4.push(L([
    ["守住今日低點 ", null], [fmtInt(num(low)) + " 點", "blue"],
    ["，量縮整理消化上方賣壓", null]], "chart"));
  else if (watch[1]) p4.push(L([[watch[1].title, "blue"]], "chart"));
  if (isNum(inst["外資"])) p4.push(L([
    ["外資買盤延續性為關鍵", "pink"],
    ...(monthLine ? [["，能否連續買超挑戰月線 " + monthLine + " 點", null]]
                   : [["，法人方向是否一致", null]])
  ], "up"));
  p4.push(L([
    ["策略：", null], ["選股不選市", "blue"],
    ["，聚焦具實質營收支撐之權值股、高息防禦標的", null]], "chip"));
  p4.push(L([
    ["避開：", null], ["急拉追高、純題材炒作股", "pink"],
    ["，留意利率變化後資金環境", null]], "warn"));
  p4.push(L([
    ["保持彈性、", "blue"], ["嚴控風險", "blue"], ["，迎接後續行情", null]], "star"));
  const page4 = {title: `${md} 市場筆記（4/4）：${nextLabel}展望與投資策略`, lines: p4.slice(0, 6)};

  return [page1, page2, page3, page4].map((p, i) => ({...p, idx: i}))
    .filter(p => p.lines.length);
}

/* 筆記圖依段落分散放置（不集中一開始放四張）：
   1/4 台股大盤段、2/4 美股宏觀段、3/4 外資法人籌碼段、4/4 觀察重點段 */
function digestNotePageHtml(idx) {
  if (!DIGEST || !DIGEST.summary) return "";
  const page = digestNotePages().find(p => p.idx === idx);
  if (!page) return "";
  return `<figure class="note-fig note-single">
        <canvas class="note-canvas" id="digest-note-${idx}" width="1200" height="1100"
          role="img" aria-label="${esc(page.title)}"></canvas>
      </figure>`;
}

function drawNoteStar(ctx, x, y, r, color) {
  ctx.save(); ctx.strokeStyle = color; ctx.lineWidth = 2.4; ctx.lineJoin = "round";
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const ang = -Math.PI / 2 + i * Math.PI / 5, rad = i % 2 ? r * 0.45 : r;
    const px = x + Math.cos(ang) * rad, py = y + Math.sin(ang) * rad;
    i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
  }
  ctx.closePath(); ctx.stroke(); ctx.restore();
}
let noteHandFontKey = ""; // 已載入子集字型的字元集合
function ensureNoteHandFont(pages) {
  // 手寫字型完整檔約 12MB、載入太慢，canvas 先畫會變系統字。
  // 改用 Google Fonts text 子集：只下載筆記實際用到的字（小很多），載入完成後重畫。
  try {
    const chars = [...new Set(pages.map(p => p.title + p.lines.map(noteLineText).join("")).join("") +
      "致富軌跡機器人每日彙整0123456789.,%+-()（）「」：・")].join("");
    if (!chars || chars === noteHandFontKey) return;
    noteHandFontKey = chars;
    const cssUrl = "https://fonts.googleapis.com/css2?family=LXGW+WenKai+TC:wght@700&text=" +
      encodeURIComponent(chars);
    fetch(cssUrl).then(r => r.text()).then(css => {
      const m = css.match(/url\((https:[^)]+)\)/);
      if (!m) throw new Error("no font url");
      return new FontFace("LXGW WenKai TC", `url(${m[1]})`, {weight: "700"}).load();
    }).then(face => {
      document.fonts.add(face);
      drawDigestNotes();
    }).catch(() => {
      // 子集失敗時退回完整字型載入，載入後同樣重畫
      if (document.fonts && document.fonts.load)
        document.fonts.load('700 37px "LXGW WenKai TC"', chars)
          .then(() => drawDigestNotes()).catch(() => {});
    });
  } catch (e) { /* 字型載入失敗不影響筆記圖繪製 */ }
}
function drawDigestNotes() {
  if (!DIGEST || !DIGEST.summary) return;
  const pages = digestNotePages();
  ensureNoteHandFont(pages);
  const HAND = '"LXGW WenKai TC","DFKai-SB","BiauKai","KaiTi","Noto Serif TC",serif';
  const HL = {yellow: "rgba(250,224,110,.65)", pink: "rgba(246,170,190,.60)",
              blue: "rgba(150,205,240,.60)", green: "rgba(150,225,180,.60)"};
  pages.forEach((page) => {
    const cv = document.getElementById("digest-note-" + page.idx);
    if (!cv) return;
    const W = 1200, MARGIN = 118, TEXT_X = 168, TEXT_W = W - TEXT_X - 150;
    const FONT = `700 41px ${HAND}`, LINE_H = 56, GAP = 34;
    const ctx0 = cv.getContext("2d");
    // 先量測換行（逐字保留螢光色），再決定畫布高度
    const wrapParts = (parts) => {
      ctx0.font = FONT;
      const rows = []; let row = [], rowW = 0;
      for (const [text, hl] of parts) for (const ch of text) {
        const w = ctx0.measureText(ch).width;
        if (rowW + w > TEXT_W && row.length) { rows.push(row); row = []; rowW = 0; }
        row.push({ch, hl, w}); rowW += w;
      }
      if (row.length) rows.push(row);
      return rows;
    };
    const wrapped = page.lines.map(l => wrapParts(l.parts));
    const titleRows = (() => {
      ctx0.font = `700 44px ${HAND}`;
      const rows = []; let cur = "";
      for (const ch of page.title) {
        if (ctx0.measureText(cur + ch).width > W - 220 && cur) { rows.push(cur); cur = ch; }
        else cur += ch;
      }
      if (cur) rows.push(cur);
      return rows;
    })();
    const bodyH = wrapped.reduce((n, r) => n + r.length * LINE_H + GAP, 0);
    cv.width = W;
    cv.height = 96 + titleRows.length * 58 + 46 + bodyH + 92;
    const ctx = cv.getContext("2d"), H = cv.height, ink = "#23262b";
    // 桌面底＋單頁方格筆記本
    ctx.fillStyle = "#e9e2d2"; ctx.fillRect(0, 0, W, H);
    ctx.save();
    ctx.shadowColor = "rgba(60,45,20,.35)"; ctx.shadowBlur = 26; ctx.shadowOffsetY = 10;
    ctx.fillStyle = "#fdfaf0"; ctx.fillRect(34, 28, W - 68, H - 56);
    ctx.restore();
    ctx.strokeStyle = "rgba(120,140,170,.20)"; ctx.lineWidth = 1;
    for (let x = 74; x < W - 36; x += 40) { ctx.beginPath(); ctx.moveTo(x, 28); ctx.lineTo(x, H - 28); ctx.stroke(); }
    for (let y = 68; y < H - 28; y += 40) { ctx.beginPath(); ctx.moveTo(34, y); ctx.lineTo(W - 34, y); ctx.stroke(); }
    // 左側裝訂孔＋紅邊線
    for (let y = 110; y < H - 60; y += 150) {
      ctx.beginPath(); ctx.arc(72, y, 12, 0, Math.PI * 2);
      ctx.fillStyle = "#efe8d8"; ctx.fill();
      ctx.strokeStyle = "rgba(150,130,100,.55)"; ctx.lineWidth = 2; ctx.stroke();
    }
    ctx.strokeStyle = "rgba(220,90,90,.45)"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(MARGIN, 28); ctx.lineTo(MARGIN, H - 28); ctx.stroke();

    const doodle = (type, x, y) => {
      ctx.save(); ctx.lineCap = "round"; ctx.lineJoin = "round";
      const arrow = (color, upDir) => {
        ctx.strokeStyle = color; ctx.lineWidth = 6;
        const d = upDir ? -1 : 1;
        ctx.beginPath(); ctx.moveTo(x - 34, y + 22 * d);
        ctx.quadraticCurveTo(x, y + 6 * d, x + 30, y - 18 * d); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(x + 6, y - 22 * d); ctx.lineTo(x + 34, y - 20 * d);
        ctx.lineTo(x + 30, y + 6 * d); ctx.stroke();
      };
      if (type === "up") arrow("#d92b3a", true);
      else if (type === "down") arrow("#159947", false);
      else if (type === "star") drawNoteStar(ctx, x, y, 24, "#e8a13a");
      else if (type === "warn") {
        ctx.strokeStyle = "#d92b3a"; ctx.lineWidth = 4;
        ctx.beginPath(); ctx.moveTo(x, y - 30); ctx.lineTo(x + 30, y + 24); ctx.lineTo(x - 30, y + 24);
        ctx.closePath(); ctx.stroke();
        ctx.fillStyle = "#d92b3a"; ctx.font = `700 38px ${HAND}`; ctx.textAlign = "center";
        ctx.fillText("!", x, y + 18);
      } else if (type === "smile") {
        ctx.strokeStyle = ink; ctx.lineWidth = 3.5;
        ctx.beginPath(); ctx.arc(x, y, 26, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = ink;
        ctx.beginPath(); ctx.arc(x - 9, y - 8, 3.2, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(x + 9, y - 8, 3.2, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(x, y + 2, 14, 0.15 * Math.PI, 0.85 * Math.PI); ctx.stroke();
      } else if (type === "money") {
        ctx.strokeStyle = "#8a6d1f"; ctx.lineWidth = 3.5;
        ctx.beginPath(); ctx.arc(x, y + 8, 26, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(x - 10, y - 24); ctx.lineTo(x + 10, y - 24);
        ctx.lineTo(x + 4, y - 12); ctx.lineTo(x - 4, y - 12); ctx.closePath(); ctx.stroke();
        ctx.fillStyle = "#8a6d1f"; ctx.font = `700 34px ${HAND}`; ctx.textAlign = "center";
        ctx.fillText("$", x, y + 20);
      } else if (type === "clock") {
        ctx.strokeStyle = ink; ctx.lineWidth = 3.5;
        ctx.beginPath(); ctx.arc(x, y, 27, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, y - 17);
        ctx.moveTo(x, y); ctx.lineTo(x + 13, y + 6); ctx.stroke();
      } else if (type === "calendar") {
        ctx.strokeStyle = "#2b6cb0"; ctx.lineWidth = 3.5;
        ctx.strokeRect(x - 28, y - 24, 56, 50);
        ctx.beginPath(); ctx.moveTo(x - 28, y - 8); ctx.lineTo(x + 28, y - 8); ctx.stroke();
        ctx.fillStyle = "#d92b3a";
        ctx.beginPath(); ctx.arc(x, y + 10, 5, 0, Math.PI * 2); ctx.fill();
      } else if (type === "chart") {
        ctx.strokeStyle = "#d92b3a"; ctx.lineWidth = 5;
        [[-26, 8], [-8, -8], [10, -20]].forEach(([dx, dy]) => {
          ctx.beginPath(); ctx.moveTo(x + dx, y + 26); ctx.lineTo(x + dx, y + dy); ctx.stroke();
        });
        arrow("#159947", true);
      } else if (type === "chip") {
        ctx.strokeStyle = ink; ctx.lineWidth = 3.5;
        ctx.strokeRect(x - 22, y - 22, 44, 44);
        ctx.strokeRect(x - 10, y - 10, 20, 20);
        for (let i = -14; i <= 14; i += 14) {
          ctx.beginPath();
          ctx.moveTo(x + i, y - 22); ctx.lineTo(x + i, y - 32);
          ctx.moveTo(x + i, y + 22); ctx.lineTo(x + i, y + 32);
          ctx.moveTo(x - 22, y + i); ctx.lineTo(x - 32, y + i);
          ctx.moveTo(x + 22, y + i); ctx.lineTo(x + 32, y + i);
          ctx.stroke();
        }
      } else drawNoteStar(ctx, x, y, 24, "#57a773");
      ctx.restore();
    };

    // 標題框
    let y = 92;
    ctx.save();
    ctx.strokeStyle = "rgba(35,38,43,.75)"; ctx.lineWidth = 2.5;
    ctx.strokeRect(TEXT_X - 26, 56, W - TEXT_X - 44, titleRows.length * 58 + 30);
    ctx.font = `700 44px ${HAND}`; ctx.fillStyle = ink;
    titleRows.forEach((ln, i) => ctx.fillText(ln, TEXT_X, y + i * 58));
    ctx.restore();
    y += titleRows.length * 58 + 78;

    // 條列：螢光色塊標關鍵詞＋塗鴉
    page.lines.forEach((line, li) => {
      const rows = wrapped[li];
      ctx.fillStyle = ink;
      ctx.beginPath(); ctx.arc(TEXT_X - 30, y - 13, 7, 0, Math.PI * 2); ctx.fill();
      rows.forEach(row => {
        let x = TEXT_X;
        // 螢光底（同色連續段合併成一塊，略帶手繪傾斜）
        let runStart = null, runHl = null, runX = x;
        const flush = (endX) => {
          if (runHl && HL[runHl]) {
            ctx.fillStyle = HL[runHl];
            ctx.beginPath();
            ctx.moveTo(runX - 3, y - 34); ctx.lineTo(endX + 4, y - 37);
            ctx.lineTo(endX + 3, y + 12); ctx.lineTo(runX - 3, y + 14);
            ctx.closePath(); ctx.fill();
          }
        };
        for (const c of row) {
          if (c.hl !== runHl) { flush(x); runHl = c.hl; runX = x; }
          x += c.w;
        }
        flush(x);
        ctx.font = FONT; ctx.fillStyle = ink;
        x = TEXT_X;
        for (const c of row) { ctx.fillText(c.ch, x, y); x += c.w; }
        y += LINE_H;
      });
      doodle(line.doodle, W - 104, y - LINE_H - 8);
      y += GAP;
    });
    // 品牌
    ctx.save();
    ctx.font = `700 29px ${HAND}`; ctx.fillStyle = "#8a7a5c"; ctx.textAlign = "right";
    ctx.fillText("A+股票研究室・每日彙整", W - 76, H - 58);
    drawNoteStar(ctx, TEXT_X - 6, H - 74, 17, "#e8a13a");
    ctx.restore();
  });
}


/* 今日重點短片：台北 22:00 自動產生。登入且核准用戶可線上播放，
   下載按鈕僅管理員顯示（介面層控管：GitHub Pages 檔案公開可直連，
   真正存取控制需付費後端；未登入/未核准被登入牆擋住、看不到播放器） */
function taipeiNowParts() {
  const parts = new Intl.DateTimeFormat("en-CA", {timeZone: "Asia/Taipei",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", hour12: false}).formatToParts(new Date());
  const g = t => (parts.find(x => x.type === t) || {}).value || "";
  return {date: `${g("year")}-${g("month")}-${g("day")}`, hour: parseInt(g("hour"), 10) % 24};
}
/* 管理員自製版：Firebase Storage 尚未啟用（新專案啟用需 Blaze 付費方案），
   改走免費替代——管理員把影片上傳到 GitHub repo 的 videos/ 資料夾，
   檔名 custom-YYYYMMDD.mp4，站上自動偵測並取代當日自動版播放；
   刪除該檔即回復自動版。核准用戶播放、管理員下載（介面層控管，
   GitHub Pages 檔案公開可直連，真正存取控制需付費後端）。 */
const CUSTOM_VIDEO_REPO = "https://github.com/stockin888/stockin888.github.io";
function customVideoName(date) { return `custom-${String(date).replace(/-/g, "")}.mp4`; }
async function probeCustomVideo() {
  CUSTOM_VIDEO = null; VIDEO_LIST = []; SELECTED_VIDEO = null;
  const {date} = taipeiNowParts();
  // gj（Chia 21:24 改留3天、休市不產片）：只顯示最近交易日（含）以前
  // 最新 3 支，休市日誤產的影片（如 1225）不顯示；往前探 14 天找滿 3 支
  const tradeDate = (DIGEST && DIGEST.summary && DIGEST.summary.dataDate) || "";
  const anchor = tradeDate || [date, DIGEST && DIGEST.date,
    VIDEO_MANIFEST && VIDEO_MANIFEST.date].filter(Boolean).sort().pop();
  const base = new Date(anchor + "T12:00:00+08:00");
  const dates = [];
  for (let i = 0; i < 14; i++) {
    const d = new Date(base.getTime() - i * 86400000);
    dates.push(new Intl.DateTimeFormat("en-CA", {timeZone: "Asia/Taipei",
      year: "numeric", month: "2-digit", day: "2-digit"}).format(d));
  }
  const found = await Promise.all(dates.map(async d => {
    const compact = d.replace(/-/g, "");
    for (const file of [`videos/custom-${compact}.mp4`, `videos/${compact}-digest.mp4`]) {
      try {
        const r = await fetch(file, {method: "HEAD", cache: "no-cache"});
        if (r.ok) return {date: d, file};
      } catch (e) {}
    }
    return null;
  }));
  VIDEO_LIST = found.filter(Boolean).slice(0, 3);
  const digestDate = (DIGEST && DIGEST.date) || anchor;
  CUSTOM_VIDEO = VIDEO_LIST.find(v => v.date === digestDate && v.file.includes("/custom-")) || null;
  SELECTED_VIDEO = VIDEO_LIST[0] || null;
}
window.switchDigestVideo = function(btn) {
  const file = btn.dataset.file || "";
  const v = VIDEO_LIST.find(x => x.file === file);
  if (!v) return;
  SELECTED_VIDEO = v;
  const player = document.getElementById("digest-video-player-el");
  if (player) { player.src = file; player.load(); }
  const dl = document.getElementById("digest-video-download");
  if (dl) dl.href = file;
  document.querySelectorAll(".digest-video-link").forEach(el =>
    el.classList.toggle("active", el.dataset.file === file));
};
window.copyCustomVideoName = async function(btn) {
  const name = btn.dataset.name || "";
  try { await navigator.clipboard.writeText(name); btn.textContent = "已複製檔名 ✓"; }
  catch (e) { btn.textContent = name; }
  setTimeout(() => { btn.textContent = "複製檔名"; }, 2500);
};
window.previewCustomVideo = function(input) {
  const f = input.files && input.files[0];
  const box = document.getElementById("custom-video-preview");
  if (!f || !box) return;
  const mb = f.size / 1024 / 1024;
  const warn = mb > 25
    ? `<p class="hint">⚠️ 檔案 ${mb.toFixed(1)}MB，超過 GitHub 網頁上傳 25MB 上限，請先壓縮或改用 Codespaces 上傳。</p>`
    : `<p class="hint">檔案 ${mb.toFixed(1)}MB，可用 GitHub 網頁上傳（上限 25MB）。上傳前請把檔名改成上方指定檔名。</p>`;
  box.innerHTML = `<div class="digest-video-player"><video controls playsinline src="${URL.createObjectURL(f)}"></video></div>${warn}`;
};
function customVideoAdminHtml(date) {
  if (!isOwner) return "";
  const name = customVideoName(date);
  const cur = CUSTOM_VIDEO;
  return `
    <details class="custom-video-admin">
      <summary>🛠 管理員：上傳自己的版本取代自動版</summary>
      ${cur ? `<p class="hint">目前播放的是你上傳的版本（${esc(cur.date)}）。
        要回復自動版：到 <a href="${CUSTOM_VIDEO_REPO}/blob/main/${esc(cur.file)}" target="_blank" rel="noopener">GitHub 該檔案頁</a>
        點右上「…」→ Delete file → Commit changes，約 1–2 分鐘後重新整理即回復自動版。</p>` : ""}
      <ol class="hint custom-video-steps">
        <li>先在下方選你的影片檔預覽確認（只在本機預覽，還沒上傳）。</li>
        <li>把影片檔名改成 <b>${esc(name)}</b>
          <button type="button" class="btn" data-name="${esc(name)}" onclick="copyCustomVideoName(this)">複製檔名</button></li>
        <li>點 <a href="${CUSTOM_VIDEO_REPO}/upload/main/videos" target="_blank" rel="noopener">上傳到 GitHub videos 資料夾</a>，
          把改好檔名的影片拖進去 → 按 Commit changes。</li>
        <li>等 1–2 分鐘回本站重新整理，播放器會自動換成你的版本；核准用戶可播放，下載仍只有管理員。</li>
      </ol>
      <p><input type="file" accept="video/mp4,video/*" onchange="previewCustomVideo(this)"></p>
      <div id="custom-video-preview"></div>
      <p class="hint">說明：站內直接上傳需要 Firebase Storage，本站免費方案尚未啟用（啟用需升級付費方案），所以用 GitHub 上傳替代；影片檔放在公開 repo，知道連結的人可直連觀看。</p>
      <p class="hint">容量管理：影片只保留最新 3 支，自動版與自製版超過 3 支會在每日 22:00 產片時自動刪除，避免佔用網站容量；想留存的影片請及早下載保存。休市日不產新影片。</p>
    </details>`;
}
function digestVideoHtml() {
  const {date, hour} = taipeiNowParts();
  const m = VIDEO_MANIFEST;
  const canPlay = !!currentUser && !demoMode; // 已登入且核准（或管理員）才進得來
  let body = "";
  if (hour < 22)
    body += `<p class="hint">預計 22:00 發布新影片（${esc(date)} 台北時間）</p>`;
  const sel = (canPlay && SELECTED_VIDEO) ? SELECTED_VIDEO : null;
  if (sel) {
    const links = VIDEO_LIST.map(v => {
      const mmdd = v.date.slice(5).replace("-", "");
      return `<button type="button" class="digest-video-link${v.file === sel.file ? " active" : ""}"
        data-file="${esc(v.file)}" onclick="switchDigestVideo(this)">▶ ${esc(v.date)}《${mmdd}籌碼放大鏡》</button>`;
    }).join("");
    body += `
      <div class="digest-video-player">
        <video id="digest-video-player-el" controls playsinline preload="metadata"
          ${canAdmin() ? "" : 'controlsList="nodownload"'}
          src="${esc(sel.file)}"></video>
      </div>
      <div class="digest-video-links">${links}</div>
      ${canAdmin()
        ? `<p><a id="digest-video-download" class="btn digest-video-dl" href="${esc(sel.file)}" download>⬇ 下載影片</a></p>`
        : `<p class="hint">可線上播放，下載僅限管理員。</p>`}`;
    if (sel.date !== date && hour >= 22)
      body += (m && m.date === date && m.status === "skipped")
        ? `<p class="hint">今日無新影片：${esc(m.reason || "休市")}</p>`
        : `<p class="hint">今日新影片產生中，請稍後重新整理。</p>`;
  } else if (m && m.date === date && m.status === "skipped") {
    body += `<p class="hint">今日無新影片：${esc(m.reason || "休市或彙整尚未更新")}</p>`;
  } else if (hour >= 22) {
    body += `<p class="hint">影片產生中，請稍後重新整理。</p>`;
  }
  body += customVideoAdminHtml((DIGEST && DIGEST.date) || (m && m.date) || date);
  return `<div class="digest-video"><h3>🎬 今日重點短片</h3>${body}</div>`;
}


const RSI5_CACHE = new Map();
function stockRsi5(st) {
  if (isNum(st.rsi5)) return st.rsi5;
  if (RSI5_CACHE.has(st.code)) return RSI5_CACHE.get(st.code);
  let v = null;
  const kArr = (typeof KLINE !== "undefined" && KLINE && KLINE.series) ? KLINE.series[st.code] : null;
  if (kArr && kArr.length) {
    const closes = kArr.map(k => k && k[3]).filter(isNum);
    const kLast = (KLINE.dates || [])[(KLINE.dates || []).length - 1] || "";
    const dataDate = (typeof META !== "undefined" && META && META.dataDate) || "";
    if (kLast && dataDate && kLast < dataDate && isNum(st.close)) closes.push(st.close);
    v = rsiSeries(closes, 5).at(-1);
  }
  RSI5_CACHE.set(st.code, v);
  return v;
}
function digestVolUp(st) {
  // 量能比前一日高：必須用「資料日當天量 vs 前一交易日量」。
  // KLINE 常落後 stocks 一天（例：stocks 12/18、KLINE 只到 12/17），
  // 這時要用 st.volume（12/18）比 KLINE 最後一筆（12/17），
  // 不能拿 KLINE 最後兩筆互比，那會變成比前兩天。
  if (isNum(st.volume) && isNum(st.prevVolume))
    return st.volume > st.prevVolume;
  const kArr = (typeof KLINE !== "undefined" && KLINE && KLINE.series) ? KLINE.series[st.code] : null;
  if (!kArr || !kArr.length) return null;
  const vols = kArr.filter(k => k && isNum(k[4])).map(k => k[4]);
  if (!vols.length) return null;
  const kLast = (KLINE.dates || [])[(KLINE.dates || []).length - 1] || "";
  const dataDate = (typeof META !== "undefined" && META && META.dataDate) || "";
  if (kLast && dataDate && kLast === dataDate) {
    return vols.length >= 2 ? vols[vols.length-1] > vols[vols.length-2] : null;
  }
  if (kLast && dataDate && kLast < dataDate && isNum(st.volume)) {
    const gapDays = (new Date(dataDate) - new Date(kLast)) / 86400000;
    if (gapDays <= 4) return st.volume > vols[vols.length-1];
    return null;
  }
  return vols.length >= 2 ? vols[vols.length-1] > vols[vols.length-2] : null;
}
function digestSignalOk(st) {
  // 隱藏篩選（不顯示）：股價>20日、RSI5>65、量>前日（漲停可省略）。
  // RSI5 用 Wilder 公式（盟立 12/17=66.9、12/18=77.3），不用 1 日 rsi1（漲日必然 100）。
  const r5 = stockRsi5(st);
  return isNum(st.close) && isNum(st.ma20) && st.close > st.ma20
    && isNum(r5) && r5 > 65
    && ((isNum(st.changePct) && st.changePct >= 9.5) || digestVolUp(st) === true);
}
function renderDigest() {
  const box = $("#digest-body");
  if (!box) return;
  if (!DIGEST || !DIGEST.summary) {
    box.innerHTML = digestVideoHtml() + '<p class="hint">每日彙整尚未產生。正式站由 GitHub Actions ' +
      '每日台灣時間 20:00 自動產生 data/digest.json（籌碼放大鏡版式盤勢彙整＋策略個股），' +
      '也可到 Actions 手動執行「每日彙整（盤勢＋策略）」立即產生。</p>';
    return;
  }
  if (!DIGEST.article) { renderDigestLegacy(box); return; }
  const d = DIGEST, s = d.summary, a = d.article;
  const b = s.breadth || {};
  const inst = Object.fromEntries((s.institutional || []).map(f => [f.name, f.amount]));
  const statCard = (label, value, sub, valueCls) => `<div class="card">
    <div class="label">${label}</div>
    <div class="value ${valueCls || ""}">${value}</div>
    <div class="sub">${sub || ""}</div></div>`;
  const idxCard = (name) => {
    const i = (s.indices || []).find(x => String(x.name).includes(name));
    return i ? statCard(esc(i.name), fmt(i.value),
      isNum(i.change) ? `<span class="${cls(i.change)}">${signed(i.change)}（${signed(i.changePct)}%）</span>` : "")
      : "";
  };
  const chartParts = digestChartParts(s);
  /* 講一段、一個圖表（Chia 2026-12-22）：盤勢圖拆開穿插到對應段落後，
     不再整塊放在文字之前；法人段每段配對應圖（三大法人用現有橫條圖，
     前五/領先/最集中用彙整內文同一組數字畫橫條，數字與內文一致）；
     期貨、美股段用內文/summary 已有數字補圖。解析不到或沒資料就不畫、
     不編造（ETF籌碼動態、策略篩選結果、重訊與除權息段維持文字）。 */
  const illus = (title, inner) => inner
    ? `<div class="digest-illustration"><h4>${title}</h4>${inner}</div>` : "";
  const parseLeaders = t => {
    const rows = [], re = /([^\s、：；]+)（([0-9A-Za-z]+)）([+-]?[\d,]+)\s*(張|間)/g;
    let m;
    while ((m = re.exec(t))) {
      const v = parseFloat(m[3].replace(/,/g, ""));
      if (isNum(v)) rows.push({label: m[1], value: v,
        text: signed(v, 0) + " " + m[4]});
    }
    return rows;
  };
  const digestParaChart = (key, p) => {
    const t = String(p || "");
    if (key === "chips") {
      if (/最新三大法人/.test(t)) return illus("法人買賣超圖表",
        chartParts.flow
          ? `<div class="digest-charts digest-charts-single">${chartParts.flow}</div>`
          : "");
      const top5 = t.match(/^(外資|投信)買超前五/);
      if (top5) return anaBars(`圖：${top5[1]}買超前五（張）`, parseLeaders(t),
        "紅柱是買超張數，柱子越長買得越多；與上方內文同一組數字。");
      if (/^融資(增加|減少)/.test(t)) {
        const mg = s.margin || {};
        return anaBars("圖：融資融券增減（張）",
          [{label: "融資增減", value: isNum(mg.marginChange) ? mg.marginChange : null,
            text: isNum(mg.marginChange) ? signed(mg.marginChange, 0) + " 張" : ""},
           {label: "融券增減", value: isNum(mg.shortChange) ? mg.shortChange : null,
            text: isNum(mg.shortChange) ? signed(mg.shortChange, 0) + " 張" : ""}],
          "融資減少代表散戶借錢買的部位退場、籌碼沉澱；融券增加代表空方部位變多。");
      }
      if (/^買賣家數差最集中/.test(t)) return anaBars(
        "圖：買賣家數差最集中（間）", parseLeaders(t),
        "負值（綠柱往左）代表籌碼集中到少數大戶手上，負得越深集中度越高。");
      if (/^分點主力/.test(t)) return anaBars(
        "圖：分點主力買超領先（張）", parseLeaders(t),
        "分點前 15 名合計買超領先的個股；與上方內文同一組數字。");
      if (/^主力（三大法人合計）買超領先/.test(t)) return anaBars(
        "圖：主力（三大法人合計）買超領先（張）", parseLeaders(t),
        "三大法人合計買超領先的個股；與上方內文同一組數字。");
      const sbl = t.match(/^借券賣出合計(增加|減少)\s*([\d,]+)\s*張/);
      if (sbl) {
        const v = parseFloat(sbl[2].replace(/,/g, "")) * (sbl[1] === "減少" ? -1 : 1);
        return anaBars("圖：借券賣出增減（張）",
          [{label: "借券賣出", value: v, text: signed(v, 0) + " 張"}],
          "借券賣出減少代表空方回補、賣壓減輕；增加代表空方部位變多。");
      }
      return "";
    }
    if (key === "global") {
      const rows = [], re = /([^；：]+?)\s+([\d,]+\.\d+)（([+-][\d.]+)%）/g;
      let m;
      while ((m = re.exec(t))) {
        const v = parseFloat(m[3]);
        if (isNum(v)) rows.push({label: m[1].trim(), value: v,
          text: signed(v) + "%"});
      }
      return anaBars("圖：隔夜美股漲跌（%）", rows,
        "紅柱上漲、綠柱下跌；費城半導體與台積電 ADR 方向，常先反映隔日外資動向。");
    }
    return "";
  };
  const futuresChart = paras => {
    const dayM = paras.join(" ").match(/較前一交易日(上漲|下跌)\s*([\d,]+)\s*點/);
    const night = s.futuresNight || {};
    const nightM = paras.join(" ").match(/較日盤收盤(上漲|下跌)\s*([\d,]+)\s*點/);
    const dayV = dayM ? parseFloat(dayM[2].replace(/,/g, "")) *
      (dayM[1] === "下跌" ? -1 : 1) : null;
    const nightV = isNum(night.change) ? night.change
      : nightM ? parseFloat(nightM[2].replace(/,/g, "")) *
        (nightM[1] === "下跌" ? -1 : 1) : null;
    return anaBars("圖：臺指期日盤與夜盤漲跌（點）",
      [{label: "日盤", value: dayV,
        text: isNum(dayV) ? signed(dayV, 0) + " 點" : ""},
       {label: "夜盤", value: nightV,
        text: isNum(nightV) ? signed(nightV, 0) + " 點" : ""}],
      "紅柱上漲、綠柱下跌；夜盤方向先看開盤氣氛，量能薄、還是要看現貨法人是否跟進。");
  };
  const NOTE_BY_SECTION = {taiex: 0, global: 1, chips: 2};
  const placedNotes = new Set();
  const sectionsHtml = (a.sections || []).map((sec, si) => {
    const key = sec.key || ["taiex", "futures", "chips", "global"][si];
    const noteIdx = NOTE_BY_SECTION[key];
    if (noteIdx !== undefined) placedNotes.add(noteIdx);
    const paras = sec.paragraphs || [];
    let bodyHtml = "";
    if (key === "taiex" && paras.length) {
      // 收盤段接加權K線、漲跌家數句接漲跌家數圖、量能族群段接產業強弱圖
      const [p1a, p1b] = anaSplitBefore(paras[0], ["收盤時上漲", "收盤時下跌"]);
      bodyHtml = anaList(esc(p1a)) + illus("盤勢圖表", chartParts.taiex) +
        (p1b ? anaList(esc(p1b)) : "") + illus("漲跌家數圖表", chartParts.breadth) +
        paras.slice(1).map(p => anaList(esc(p))).join("") +
        illus("產業強弱圖表", chartParts.industry);
    } else {
      bodyHtml = paras.map(p => anaList(esc(p)) + digestParaChart(key, p)).join("");
      if (key === "futures") bodyHtml += futuresChart(paras);
    }
    const textHtml = bodyHtml +
      (sec.verdict ? `<div class="digest-verdict"><span class="v-label">小結：</span>
        ${anaList(esc(sec.verdict))}</div>` : "");
    return `
    <section class="digest-section">
      <h3>${SECTION_ICONS[si % SECTION_ICONS.length]} ${esc(sec.title)}<span class="hint">：</span><span class="sec-sub">${esc(sec.subtitle || "")}</span></h3>
      ${noteIdx !== undefined
        ? `<div class="digest-note-layout"><div class="digest-note-col">${digestNotePageHtml(noteIdx)}</div><div class="digest-text-col">${textHtml}</div></div>`
        : textHtml}
    </section>`;
  }).join("");
  const nextDayLabel = (() => {
    const base = new Date((s.dataDate || d.date || "") + "T00:00:00+08:00");
    if (isNaN(base)) return "今晚與明日三大觀察重點";
    const nd = new Date(base);
    do { nd.setDate(nd.getDate() + 1); } while ([0, 6].includes(nd.getDay()));
    const gap = Math.round((nd - base) / 86400000);
    return gap > 1
      ? `今晚與下週（${nd.getMonth() + 1}/${nd.getDate()} 起）三大觀察重點`
      : `今晚與明日（${nd.getMonth() + 1}/${nd.getDate()} 週${"日一二三四五六"[nd.getDay()]}）三大觀察重點`;
  })();
  const watchHtml = (a.watchPoints || []).length ? `
    <section class="digest-section"><h3>${esc(nextDayLabel)}</h3>
      <div class="digest-note-layout"><div class="digest-note-col">${digestNotePageHtml(3)}</div>
      <div class="digest-text-col"><ol class="watch-list">${a.watchPoints.map((w, i) => `<li>
        <span class="watch-num">${i + 1}</span>
        <span><strong>${esc(w.title)}：</strong>${esc(w.body)}</span></li>`).join("")}
      </ol></div></div></section>` : digestNotePageHtml(3);
  // 策略分組與選股頁同一份資料：彙整日期與選股資料日期相同時，
  // 直接用 STOCKS 以預設策略原始門檻重算（同定義、同排序），
  // 避免彙整快照生成後資料續抓（家數差/主力補齊）造成兩處不一致。
  const digestGroups = (() => {
    const snapGroups = a.strategyGroups || [];
    if (!STOCKS.length || !META.dataDate ||
        META.dataDate !== (s.dataDate || d.date)) return snapGroups;
    const byName = Object.fromEntries(snapGroups.map(g =>
      [String(g.name).replace("營收成長及法人佈局", "營收成長+法人佈局"), g]));
    return PRESETS.map(preset => {
      const conds = preset.conds.map(id => COND_BY_ID[id]).filter(Boolean);
      const hits = STOCKS.filter(st => !isEtfStock(st) &&
        conds.every(c => c.test(st, c.param ? c.param.def : undefined))); // 策略結果不含ETF
      const key = preset.name.includes("轉折策略")
        ? "brokerBuySellDiff"
        : preset.name.includes("ETF主動出擊")
        ? "activeEtfBuyLots" : "brokerMainNet";
      const dir = preset.name.includes("轉折策略") ? 1 : -1;
      hits.sort((x, y) => {
        const vx = x[key], vy = y[key];
        if (!isNum(vx) && !isNum(vy)) return 0;
        if (!isNum(vx)) return 1;
        if (!isNum(vy)) return -1;
        return (vx - vy) * dir;
      });
      const snap = byName[preset.name] || {};
      return {name: preset.name, desc: snap.desc || "",
              intro: snap.intro || "", total: hits.length,
              stocks: hits.slice(0, 10), peers: hits};
    });
  })();
  const groupsHtml = digestGroups.map(g => {
    // 只留下同時符合三條件者：先對完整名單（peers）過濾，再列前 10 檔，
    // 檔數也改顯示符合三條件的檔數，避免標題與實際顯示不一致。
    const pool = ((g.peers && g.peers.length) ? g.peers : (g.stocks || []))
      .filter(x => !isEtfStock(STOCKS.find(y => y.code === x.code) || x)); // 策略結果不含ETF（含舊快照）
    const isThree = ["熱門籌碼", "轉折策略", "營收成長+法人佈局"].includes(g.name);
    const filtered = isThree ? pool.filter(snap =>
      digestSignalOk(STOCKS.find(x => x.code === snap.code) || snap)) : pool;
    const shown = filtered.slice(0, 10);
    return `
    <div class="panel">
      <h3>${esc(g.name)}（${filtered.length} 檔）${isThree || g.name === "營收成長及法人佈局" ? "" : ` <span class="hint">${esc(g.desc || "")}</span>`}</h3>
      ${g.intro ? `<p class="digest-intro">${esc(g.intro)}</p>` : ""}
      ${(() => { const f = shown; return f.length ? f.map(snap => {
        const live = STOCKS.find(x => x.code === snap.code);
        const st = live || snap;
        return `<article class="strategy-stock">
          <div class="s-head">${stockStarHtml(st.code)}<span class="s-name"><button class="stock-link" data-stock="${esc(st.code)}" title="看K線與大戶持股">${esc(st.name)}</button>
            <span class="hint">${esc(st.code)}</span></span>
            <span class="s-price">${fmt(st.close)} 元
              ${isNum(st.changePct) ? pctHtml(st.changePct) : ""}</span>
          </div>${stockHeadMetaHtml(st, s.dataDate || d.date || "")}${digestChipTableHtml(st)}${interpretStock(st, g.peers || g.stocks)}${digestStockChartsHtml(st)}</article>`;
      }).join("") : `<p class="hint">今日無符合的股票。</p>`; })()}
      ${filtered.length > shown.length
        ? `<p class="hint">共 ${filtered.length} 檔，僅列前 ${shown.length} 檔；完整名單可在選股器套用對應策略查看。</p>` : ""}
    </div>`; }).join("");
  box.innerHTML = `
    <div class="panel">
      ${d.sample ? '<p class="hint" style="margin:0"><span class="tag">範例資料</span></p>' : ""}
      <h2 class="digest-title">${esc(((s.dataDate || d.date || "").slice(5).replace("-", "")) + "籌碼放大鏡")}</h2>
      <p class="digest-subtitle">${esc(a.headline || s.headline || "")}</p>
      ${digestVideoHtml()}
      <p class="hint">盤勢資料日期 ${esc(s.dataDate || d.date || "—")}・產生時間 ${esc(d.generatedAt || "")}</p>
      ${a.intro ? `<p class="digest-intro">${esc(a.intro)}</p>` : ""}
    </div>
    <div class="panel"><h3>盤勢數據 <span class="hint">盤勢資料 ${esc(s.dataDate || "—")} 盤後</span></h3>
      <div class="cards">
        ${idxCard("加權")}${idxCard("櫃買")}${idxCard("台指期")}
        ${statCard("成交金額（億元）", fmt(s.turnover, 1), esc(s.turnoverNote || ""))}
        ${statCard("漲跌家數",
          `<span class="up">${fmtInt(b.up)}</span>／<span class="down">${fmtInt(b.down)}</span>`,
          `平盤 ${fmtInt(b.flat)}・漲停 ${fmtInt(b.limitUp)}・跌停 ${fmtInt(b.limitDown)}`)}
        ${isNum(inst["外資"]) ? statCard("外資買賣超（上市）",
          `<span class="${cls(inst["外資"])}">${signed(inst["外資"], 1)} 億</span>`,
          inst["外資"] >= 0 ? "買超" : "賣超") : ""}
        ${isNum(inst["投信"]) ? statCard("投信買賣超（上市）",
          `<span class="${cls(inst["投信"])}">${signed(inst["投信"], 1)} 億</span>`,
          inst["投信"] >= 0 ? "買超" : "賣超") : ""}
        ${isNum(inst["合計"]) ? statCard("三大法人合計（上市）",
          `<span class="${cls(inst["合計"])}">${signed(inst["合計"], 1)} 億</span>`,
          inst["合計"] >= 0 ? "買超" : "賣超") : ""}
      </div>
    </div>
    <div class="panel">${sectionsHtml}${watchHtml}${[0, 1, 2]
      .filter(i => !placedNotes.has(i)).map(i => digestNotePageHtml(i)).join("")}</div>
    ${groupsHtml}
    <p class="hint chip-note">策略個股的主力（分點前15名）、買賣家數差與籌碼集中度自動更新並標示日期，未抓到者於白話分析中註明未提供。</p>
    ${digestArchiveHtml(d)}`;
  updateDigestTaiexChart();
  drawDigestNotes();
}

/* 舊格式彙整（無 article 欄位）備援版面 */
function renderDigestLegacy(box) {
  const d = DIGEST, s = d.summary;
  const stockRows = (rows, valFn) => (rows || []).map(x => `<tr>
      <td>${esc(x.code)}</td><td><button class="stock-link" data-stock="${esc(x.code)}">${esc(x.name)}</button></td>
      <td>${fmt(x.close)}</td>
      <td>${pctHtml(x.changePct)}</td>
      <td>${valFn(x)}</td></tr>`).join("") ||
    '<tr><td colspan="5" class="hint">資料未提供</td></tr>';
  const sectorList = (rows) => (rows || []).map(i =>
    `<div class="flow-row"><span class="name" style="width:130px">${esc(i.name)}</span>
     <span class="amt ${cls(i.changePct)}" style="width:auto">${signed(i.changePct)}%</span>
     <span class="hint">成交 ${fmt(i.turnoverValue, 0)} 億</span></div>`).join("") ||
    '<p class="hint">資料未提供</p>';
  const b = s.breadth || {}, m = s.margin;
  box.innerHTML = `${digestVideoHtml()}
    <div class="panel">
      <h3>${esc(d.date || "")} 每日彙整 ${d.sample ? '<span class="tag">範例資料</span>' : ""}
        <span class="hint">產生時間 ${esc(d.generatedAt || "")}・盤勢資料日期 ${esc(s.dataDate || "—")}</span></h3>
      <p class="digest-headline">${esc(s.headline || "")}</p>
      <div class="cards">
        ${(s.indices || []).map(i => `<div class="card">
          <div class="label">${esc(i.name)}</div>
          <div class="value">${fmt(i.value)}</div>
          <div class="sub ${cls(i.change)}">${isNum(i.change) ? signed(i.change) + "（" + signed(i.changePct) + "%）" : ""}</div>
        </div>`).join("")}
        <div class="card"><div class="label">成交金額（億元）</div>
          <div class="value">${fmt(s.turnover, 1)}</div>
          <div class="sub">${esc(s.turnoverNote || "")}</div></div>
        <div class="card"><div class="label">漲跌家數</div>
          <div class="value"><span class="up">${fmtInt(b.up)}</span>／<span class="down">${fmtInt(b.down)}</span></div>
          <div class="sub">平盤 ${fmtInt(b.flat)}・漲停 ${fmtInt(b.limitUp)}・跌停 ${fmtInt(b.limitDown)}</div></div>
      </div>
      <div class="grid-2">
        <div><h3>三大法人買賣超（上市，億元）</h3>
          ${(s.institutional || []).map(f =>
            `<div class="flow-row"><span class="name">${esc(f.name)}</span>
             <span class="amt ${cls(f.amount)}" style="width:auto">${signed(f.amount, 1)} 億</span></div>`).join("") ||
            '<p class="hint">資料未提供</p>'}
          <h3 style="margin-top:16px">融資融券（涵蓋 ${m ? m.covered : 0} 檔${m && m.byMarket && m.byMarket["上市"] && m.byMarket["上櫃"] && m.byMarket["上市"].date !== m.byMarket["上櫃"].date ? `・上市${esc(String(m.byMarket["上市"].date || "").slice(5).replace("-", "/"))}／上櫃${esc(String(m.byMarket["上櫃"].date || "").slice(5).replace("-", "/"))}` : m && m.date ? "・" + esc(m.date) : ""}）</h3>
          ${m ? `<p>融資${m.marginChange >= 0 ? "增加" : "減少"} ${fmtInt(Math.abs(m.marginChange))} 張
                 （餘額 ${fmtInt(m.marginBalance)} 張）；融券${m.shortChange >= 0 ? "增加" : "減少"}
                 ${fmtInt(Math.abs(m.shortChange))} 張（餘額 ${fmtInt(m.shortBalance)} 張）</p>`
              : '<p class="hint">資料未提供</p>'}
        </div>
        <div><h3>產業強勢</h3>${sectorList(s.sectorStrong)}
          <h3 style="margin-top:16px">產業弱勢</h3>${sectorList(s.sectorWeak)}</div>
      </div>
    </div>
    ${digestNotePageHtml(0)}
    <div class="mf-grid">
      <div class="panel mf-panel"><h3>領漲個股</h3><div class="table-wrap">
        <table class="mf-table"><thead><tr><th>代號</th><th>名稱</th><th>收盤</th><th>漲跌%</th><th>成交值(億)</th></tr></thead>
        <tbody>${stockRows(s.leadingByChange, x => fmt(x.turnoverValue, 1))}</tbody></table></div></div>
      <div class="panel mf-panel"><h3>成交值排行</h3><div class="table-wrap">
        <table class="mf-table"><thead><tr><th>代號</th><th>名稱</th><th>收盤</th><th>漲跌%</th><th>成交值(億)</th></tr></thead>
        <tbody>${stockRows(s.leadingByTurnover, x => fmt(x.turnoverValue, 1))}</tbody></table></div></div>
      <div class="panel mf-panel"><h3>主力買超排行（三大法人合計）</h3><div class="table-wrap">
        <table class="mf-table"><thead><tr><th>代號</th><th>名稱</th><th>收盤</th><th>漲跌%</th><th>主力(張)</th></tr></thead>
        <tbody>${stockRows(s.leadingByInstBuy, x =>
          `<span class="${cls(x.instNet)}">${signed(x.instNet, 0)}</span>`)}</tbody></table></div></div>
    </div>
    ${digestNotePageHtml(2)}
    <div class="panel"><h3>明日觀察 <span class="hint">依當日資料自動整理，非預測、非投資建議</span></h3>
      <ul class="news-list">${(s.tomorrowWatch || []).map(w => `<li>${esc(w)}</li>`).join("")}</ul>
      ${digestNotePageHtml(3)}
    </div>
    ${digestChartsHtml(s)}
    ${digestNotePageHtml(1)}
    ${digestArchiveHtml(d)}`;
  updateDigestTaiexChart();
  drawDigestNotes();
}

/* ================= 審核管理（站長／管理員） ================= */
function permBoxHtml(u, disabled) {
  const has = u.perms && typeof u.perms === "object";
  const tpl = u.permTemplate && PERM_TEMPLATES[u.permTemplate];
  // 有套範本時顯示範本的實際權限（會員看到的），不是帳號裡舊的勾選副本
  const cur = tpl ? copyPerms(tpl)
    : has ? copyPerms(u.perms)
    : {astro:ASTRO_FEATURES.map(x=>x[0]), aplus:APLUS_FEATURES.map(x=>x[0])};
  const group = (zone, label, feats) => `<div class="perm-group"><b>${label}</b><div class="perm-checks">` +
    feats.map(([v,name]) => `<label><input type="checkbox" data-perm-zone="${zone}" value="${v}"` +
      `${(cur[zone]||[]).includes(v) ? " checked" : ""} ${disabled ? "disabled" : ""}>${name}</label>`).join("") +
    `</div></div>`;
  const tplNames = Object.keys(PERM_TEMPLATES);
  const tplValue = n => "__tpl:" + tplNames.indexOf(n); // 範本原名不進 DOM
  const extra = copyPerms(u.extraPerms);
  const showClearExtra = !disabled && u.extraPerms && extra.aplus.length;
  return `<div class="perm-box"><h4>可觀看功能${has ? "" : "（未設定，預設全部開放；儲存後以勾選為準）"}</h4>
    <div class="perm-template"><span>會員範本</span>
      <select data-perm-template ${disabled ? "disabled" : ""}>
        <option value="">選擇範本…</option>
        ${tplNames.map((n, i) => `<option value="${esc(tplValue(n))}" ${u.permTemplate===n?"selected":""}>${esc(visibleTemplateName(n, i))}</option>`).join("")}
        ${u.permTemplate && !PERM_TEMPLATES[u.permTemplate] ? `<option value="__tpl-missing" selected>${esc(visibleTemplateName(u.permTemplate))}（範本已不存在，改選其他範本或改回手動勾選）</option>` : ""}
      </select>
</div>
    <div data-perm-checks ${u.permTemplate ? 'style="display:none"' : ""}>
    ${group("aplus","A+",APLUS_FEATURES)}
    </div>
    <p class="hint">${tpl ? "範本實際權限" : "目前儲存的權限"}：A+ ${(cur.aplus||[]).length} 個${u.extraPerms && extra.aplus.length ? `；另加開 A+ ${extra.aplus.length} 個（第二次申請核准，儲存範本/勾選不影響加開）` : ""}${u.role === "admin" ? "；此帳號是管理員，範本不限制管理員的 A+ 功能" : ""}</p>
    <p class="hint" data-perm-tpl-note ${u.permTemplate ? "" : 'style="display:none"'}>已用範本「${esc(visibleTemplateName(u.permTemplate || "", tplNames.indexOf(u.permTemplate)))}」設定權限，下面的勾選已收起；要自己勾選，把範本改回「選擇範本…」。</p>
    ${showClearExtra
      ? `<div class="admin-actions"><button type="button" class="btn btn-reject" data-clear-extra="${esc(u.id)}">清除加開</button></div>` : ""}
  </div>`;
}
function renderChangelog() {
  const box = $("#changelog-list");
  if (!box) return;
  if (!isOwner) { box.innerHTML = ""; return; } // 改版紀錄站長專屬，管理員不繪製
  const rows = (window.CHANGELOG || [])
    .map(e => ({...e, items: (e.items || []).filter(t => !/太空人|AI星際尋星令|致富軌跡/.test(t))}))
    .filter(e => e.items.length).map(e => `
    <div class="changelog-entry">
      <div class="changelog-when">${esc(e.at)}${e.ver ? ` <span class="changelog-ver">版本 ${esc(e.ver)}</span>` : ""}</div>
      <ul>${(e.items || []).map(t => `<li>${esc(t)}</li>`).join("")}</ul>
    </div>`).join("");
  box.innerHTML = rows || '<p class="hint">尚無改版紀錄。</p>';
}
function bindAdminTabs() {
  document.querySelectorAll("[data-admin-tab]").forEach(tab => tab.onclick = () => {
    document.querySelectorAll("[data-admin-tab]").forEach(t => t.classList.toggle("active", t === tab));
    $("#admin-users-pane").hidden = tab.dataset.adminTab !== "users";
    $("#admin-templates-pane").hidden = tab.dataset.adminTab !== "templates";
  });
}
let renderAdminSeq = 0;
async function renderAdmin() {
  const box = $("#admin-list");
  if (!box) return;
  if (!db) { box.innerHTML = '<p class="hint">示範模式無審核資料。</p>'; return; }
  const seq = ++renderAdminSeq;
  const scrollY = window.scrollY;
  box.innerHTML = '<p class="hint">載入中…</p>';
  try {
    // 不用 orderBy：缺 createdAt 的文件（舊帳號/手動建立）會被 orderBy 整筆排除、審核頁看不到
    const snap = await db.collection("users").get();
    if (seq !== renderAdminSeq) return; // 較慢的舊讀取不能蓋掉新畫面
    if (snap.empty) { box.innerHTML = '<p class="hint">尚無任何登入申請。</p>'; return; }
    const label = {pending: "待審核", approved: "已核准", rejected: "已拒絕"};
    const today = taipeiDateStr();
    const soon = taipeiDateStr(new Date(Date.now() + 30 * 864e5));
    const users = snap.docs.map(doc => ({id: doc.id, ...doc.data()}))
      .sort((a, b) => ((b.createdAt && b.createdAt.toMillis ? b.createdAt.toMillis() : 0) -
                       (a.createdAt && a.createdAt.toMillis ? a.createdAt.toMillis() : 0)));
    const stats = {
      total: users.length,
      approved: users.filter(u => u.status === "approved").length,
      pending: users.filter(u => u.status === "pending").length,
      rejected: users.filter(u => u.status === "rejected").length,
      admins: users.filter(u => u.role === "admin").length,
      expiring: users.filter(u => { const d = expiresDateStr(u.expiresAt); return d && d >= today && d <= soon; }).length,
      expired: users.filter(u => isExpiredUser(u)).length,
      extraPending: users.filter(u => u.extraApply && u.extraApply.status === "pending").length
    };
    const searchHtml = `<div class="admin-search">
      <input type="search" id="admin-email-search" placeholder="搜尋 Email、姓名或備註…" autocomplete="off">
      <span class="hint" data-search-note></span>
    </div>`;
    const statCard = (key, label2, n) => `<button type="button" class="admin-stat" data-stat-filter="${key}" title="點一下只看${label2}"><span>${label2}</span><b>${n}</b></button>`;
    const statsHtml = `<div class="admin-stats">
      ${statCard("all", "總使用者", stats.total)}
      ${statCard("approved", "已核准", stats.approved)}
      ${statCard("pending", "待審核", stats.pending)}
      ${statCard("rejected", "已拒絕", stats.rejected)}
      ${statCard("admin", "管理員", stats.admins)}
      ${statCard("expiring", "30天內到期", stats.expiring)}
      ${statCard("expired", "已到期", stats.expired)}
      ${statCard("extra", "加開待審", stats.extraPending)}
    </div>
    <p class="hint" data-stat-note style="display:none"></p>
    <p class="hint">${isOwner ? "站長可指定/取消管理員與刪除帳號。" : "管理員可核准/拒絕、編輯備註與到期日；指定管理員與刪除僅限站長。"}到期日空白＝不限期，到期當天仍可使用，隔天起無法進入。</p>`;
    // 會員範本（可自訂名稱與權限，存 Firestore config/permTemplates）
    let tplLoadError = false;
    try {
      const tdoc = await db.collection("config").doc("permTemplates").get();
      if (seq !== renderAdminSeq) return;
      if (tdoc.exists && tdoc.data().templates && typeof tdoc.data().templates === "object")
        PERM_TEMPLATES = tdoc.data().templates;
    } catch (e) { tplLoadError = true; /* 讀不到就不能存，否則會用預設範本蓋掉雲端自訂範本 */ }
    const tplGroup = (idx, zone, label, feats, tpl) => `<div class="perm-group"><b>${label}</b><div class="perm-checks">` +
      feats.map(([v,name]) => `<label><input type="checkbox" data-tpl-zone="${zone}" value="${v}"` +
        `${((tpl && tpl[zone])||[]).includes(v) ? " checked" : ""} ${isOwner && !tplLoadError ? "" : "disabled"}>${name}</label>`).join("") + `</div></div>`;
    const tplEditor = `<div class="panel"><h3>會員範本管理</h3>
      <p class="hint">範本名稱和權限內容都可以自己改，也可以新增/刪除；改完按「儲存全部範本」，套用此範本的會員會即時跟著新版走。${isOwner ? "" : "（只有站長能修改範本）"}${tplLoadError ? "⚠️ 範本讀取失敗（Firestore 規則未發布最新版？），為避免蓋掉雲端範本，已停用儲存/新增/刪除。" : ""}</p>` +
      Object.entries(PERM_TEMPLATES).map(([name, tpl], idx) => `
      <div class="perm-box" data-tpl-row="${idx}" data-tpl-orig="${esc(isOwner ? name : "")}">
        <div class="perm-template"><span>範本名稱</span>
          <input type="text" data-tpl-name value="${esc(visibleTemplateName(name, idx))}" ${isOwner && !tplLoadError ? "" : "disabled"}>
          ${isOwner ? `<button type="button" class="btn btn-reject" data-tpl-delete ${tplLoadError ? "disabled" : ""}>刪除此範本</button>` : ""}
        </div>
        ${tplGroup(idx, "aplus", "A+", APLUS_FEATURES, tpl)}
      </div>`).join("") +
      (isOwner ? `<div class="admin-actions">
        <button type="button" class="btn" id="tpl-add" ${tplLoadError ? "disabled" : ""}>＋ 新增範本</button>
        <button type="button" class="btn btn-approve" id="tpl-save" ${tplLoadError ? "disabled" : ""}>儲存全部範本</button>
      </div>` : "") + `</div>`;
    const tplBox = $("#admin-templates");
    if (tplBox) tplBox.innerHTML = tplEditor;
    bindAdminTabs();
    box.innerHTML = statsHtml + searchHtml + users.map(u => {
      const when = u.createdAt && u.createdAt.toDate ? u.createdAt.toDate().toLocaleString("zh-TW") : "";
      const exp = expiresDateStr(u.expiresAt);
      const expired = isExpiredUser(u);
      const isSelfRow = currentUser && u.id === currentUser.uid;
      const isOwnerRow = (u.email || "").toLowerCase() === String(window.OWNER_EMAIL || "").toLowerCase();
      const rowDisabled = (isOwnerRow && !isOwner) || (!isOwner && isSelfRow); // 管理員不能改站長列、也不能改自己；站長可改自己的備註
      const expiring = exp && exp >= today && exp <= soon;
      const shotList = (Array.isArray(u.subShots) && u.subShots.length ? u.subShots : u.subShot ? [u.subShot] : [])
        .filter(x => typeof x === "string" && x);
      const courseCount = (u.subCourse || "").split("、").filter(Boolean).length;
      return `<div class="admin-row" data-row="${esc(u.id)}" data-status="${esc(u.status || "")}" data-role="${esc(u.role || "user")}" data-expired="${expired ? 1 : 0}" data-expiring="${expiring ? 1 : 0}" data-extra="${u.extraApply && u.extraApply.status === "pending" ? 1 : 0}" data-search="${esc(((u.email || "") + " " + (u.displayName || "") + " " + (u.note || "")).toLowerCase())}">
        <div class="who"><div class="em">${esc(u.email || "")} ${u.displayName ? "（" + esc(u.displayName) + "）" : ""}</div>
        <div class="meta">訂閱課程：${esc(visibleCourseText(u.subCourse, "尚未填寫"))}</div>
        ${shotList.length
          ? `<div class="meta">訂閱紀錄截圖 ${shotList.length} 張（點圖放大）：<br>` +
            shotList.map(x =>
              `<img src="${esc(x)}" alt="訂閱紀錄截圖" title="點圖放大" class="sub-shot-thumb${u.status === "pending" ? "" : " sub-shot-small"}">`).join("") + `</div>`
          : `<div class="meta">尚未上傳訂閱紀錄截圖</div>`}
        <div class="meta">申請時間：${when}${u.role === "admin" ? '・<b class="admin-badge">管理員</b>' : ""}${exp ? `・到期日：${exp}${expired ? "（已到期）" : ""}` : "・不限期"}</div></div>
        <span class="status ${expired ? "rejected" : esc(u.status || "")}">${expired ? "已到期" : esc(label[u.status] || u.status || "")}</span>
        <div class="admin-fields">
          <label>角色
            <select data-field="role" ${isOwner && !isOwnerRow ? "" : "disabled"}>
              <option value="user" ${u.role !== "admin" ? "selected" : ""}>一般</option>
              <option value="admin" ${u.role === "admin" ? "selected" : ""}>管理員</option>
            </select>
          </label>
          <label class="admin-note">備註
            <input type="text" data-field="note" value="${esc(u.note || "")}" placeholder="帳號備註" ${rowDisabled ? "disabled" : ""}>
          </label>
          <label>可使用到期日
            <input type="date" data-field="expiresAt" value="${exp}" ${rowDisabled ? "disabled" : ""}>
          </label>
          ${(isOwnerRow && !isOwner) ? '<span class="hint">站長帳號不可在此修改</span>' : (isOwner || !isSelfRow) ? `<button class="btn" data-save="${esc(u.id)}">儲存</button>` : '<span class="hint">自己的帳號不可自行修改</span>'}
        </div>
        ${permBoxHtml(u, rowDisabled)}
        ${u.extraApply ? `<div class="perm-box extra-apply-box"><h4>第二次申請（加開課程）</h4>
          <div class="meta">申請課程：${esc(visibleCourseText(u.extraApply.courses, "尚未填寫"))}・狀態：${{pending:"待審核",approved:"已核准加開",rejected:"已拒絕"}[u.extraApply.status] || esc(u.extraApply.status || "")}${u.extraApply.appliedAt ? "・" + new Date(u.extraApply.appliedAt).toLocaleString("zh-TW") + " 送出" : ""}</div>
          ${(Array.isArray(u.extraApply.shots) ? u.extraApply.shots.filter(x => typeof x === "string" && x) : []).length ? `<div class="meta">訂閱紀錄截圖 ${u.extraApply.shots.filter(x => typeof x === "string" && x).length} 張（點圖放大）：<br>` +
            u.extraApply.shots.filter(x => typeof x === "string" && x).map(x => `<img src="${esc(x)}" alt="加開申請截圖" title="點圖放大" class="sub-shot-thumb${u.extraApply.status === "pending" ? "" : " sub-shot-small"}">`).join("") + `</div>`
            : `<div class="meta">尚未上傳訂閱紀錄截圖</div>`}
          ${u.extraApply.status === "pending" && !rowDisabled && !isOwnerRow ? `<div class="admin-actions">
            ${(Array.isArray(u.extraApply.courses) ? u.extraApply.courses.length : 0)
              ? `<button class="btn-approve" data-extra-approve="${esc(u.id)}">${(Array.isArray(u.extraApply.shots) ? u.extraApply.shots.filter(x => typeof x === "string" && x).length : 0) >= u.extraApply.courses.length ? "核准加開（原權限不變）" : "直接核准加開（未提供截圖）"}</button>`
              : `<button class="btn-approve" disabled title="加開申請未填寫課程，無法核准">未填課程，不能核准</button>`}
            <button class="btn-reject" data-extra-reject="${esc(u.id)}">拒絕加開</button></div>` : ""}
        </div>` : ""}
        <div class="admin-actions">
          ${u.status !== "approved" && !rowDisabled && !isOwnerRow
            ? `<button class="btn-approve" data-approve="${esc(u.id)}">${courseCount > 0 && shotList.length >= courseCount ? "核准" : "直接核准（未提供截圖）"}</button>`
            : ""}
          ${u.status !== "rejected" && !rowDisabled && !isOwnerRow ? `<button class="btn-reject" data-reject="${esc(u.id)}">拒絕</button>` : ""}
          ${isOwner && !isOwnerRow ? `<button class="btn-delete" data-delete="${esc(u.id)}" data-email="${esc(u.email || "")}">刪除</button>` : ""}
        </div>
      </div>`;
    }).join("");
    if (scrollY) window.scrollTo(0, scrollY);
    const upd = async (id, data, btn, redrawOnFail) => {
      if (btn) btn.disabled = true;
      try { await db.collection("users").doc(id).update(data); renderAdmin(); }
      catch (e) {
        if (btn) btn.disabled = false;
        alert("更新失敗：" + e.message + "\n請確認已發布新版 Firestore 規則（管理員權限/備註/到期日/功能權限）。");
        if (redrawOnFail) renderAdmin(); // 畫面已先變（選範本收勾選）時重繪與資料一致
      }
    };
    updateAstroOwnerControls();
    const searchInput = box.querySelector("#admin-email-search");
    if (searchInput) searchInput.addEventListener("input", () => {
      const q = searchInput.value.trim().toLowerCase();
      let shown = 0;
      box.querySelectorAll(".admin-row").forEach(row => {
        const show = !q || (row.dataset.search || "").includes(q);
        row.style.display = show ? "" : "none";
        if (show) shown++;
      });
      const note = box.querySelector("[data-search-note]");
      if (note) note.textContent = q ? `找到 ${shown} 個帳號` : "";
    });
    box.querySelectorAll("[data-stat-filter]").forEach(card => card.addEventListener("click", () => {
      const key = card.dataset.statFilter;
      const wasActive = card.classList.contains("active");
      box.querySelectorAll("[data-stat-filter]").forEach(c => c.classList.remove("active"));
      const match = row => key === "all" ? true
        : key === "admin" ? row.dataset.role === "admin"
        : key === "expired" ? row.dataset.expired === "1"
        : key === "expiring" ? row.dataset.expiring === "1"
        : key === "extra" ? row.dataset.extra === "1"
        : row.dataset.status === key;
      let shown = 0;
      box.querySelectorAll(".admin-row").forEach(row => {
        const show = wasActive || match(row);
        row.style.display = show ? "" : "none";
        if (show) shown++;
      });
      const note = box.querySelector("[data-stat-note]");
      if (wasActive) { if (note) note.style.display = "none"; }
      else {
        card.classList.add("active");
        if (note) {
          note.style.display = "";
          note.textContent = `目前只顯示「${card.querySelector("span").textContent}」共 ${shown} 個帳號，再點一次卡片顯示全部。`;
        }
      }
    }));
    const tplSave = (tplBox || box).querySelector("#tpl-save");
    if (tplSave) tplSave.addEventListener("click", async () => {
      const templates = {}, renames = [];
      let invalid = "";
      (tplBox || box).querySelectorAll("[data-tpl-row]").forEach((row, rowIdx) => {
        let name = row.querySelector("[data-tpl-name]").value.trim();
        const orig = row.dataset.tplOrig || "";
        if (orig && name === visibleTemplateName(orig, rowIdx)) name = orig; // 遮罩名未改動=保留原名
        if (!name) { invalid = "範本名稱不能空白（要刪範本請按「刪除此範本」）。"; return; }
        if (templates[name]) { invalid = `範本名稱「${name}」重複，請改名。`; return; }
        // 範本管理已刪除太空人勾選區（連站長也不顯示，Chia 2026-12-23 12:03）：
        // 儲存時原樣保留該範本原有太空人權限（改名用原名查），不被隱藏欄位清空。
        const origTpl = PERM_TEMPLATES[orig] || PERM_TEMPLATES[name] || {};
        templates[name] = {
          astro: Array.isArray(origTpl.astro) ? origTpl.astro.filter(x => typeof x === "string") : [],
          aplus: [...row.querySelectorAll('[data-tpl-zone="aplus"]:checked')].map(x => x.value)
        };
        if (orig && orig !== name) renames.push([orig, name]);
      });
      if (invalid) { alert(invalid); return; }
      tplSave.disabled = true;
      try {
        await db.collection("config").doc("permTemplates").set({templates});
        PERM_TEMPLATES = templates;
        // 改名要同步套用中的會員，否則 permTemplate 指向不存在的範本、權限退回舊副本
        let failed = 0;
        for (const [orig, name] of renames) {
          const affected = users.filter(u => u.permTemplate === orig);
          const results = await Promise.allSettled(affected.map(u =>
            db.collection("users").doc(u.id).update({permTemplate: name, perms: copyPerms(templates[name])})));
          failed += results.filter(r => r.status === "rejected").length;
        }
        alert("範本已儲存。" + (failed ? `\n但有 ${failed} 個會員的範本改名同步失敗，請重新整理後檢查。` : ""));
        renderAdmin();
      } catch (e) {
        tplSave.disabled = false;
        alert("儲存範本失敗：" + e.message + "\n請確認已發布新版 Firestore 規則（含 config 範本權限）。");
      }
    });
    const tplAdd = (tplBox || box).querySelector("#tpl-add");
    if (tplAdd) tplAdd.addEventListener("click", async () => {
      let n = Object.keys(PERM_TEMPLATES).length + 1;
      while (PERM_TEMPLATES["新範本" + n]) n++; // 不能撞名覆蓋既有範本
      const templates = {...PERM_TEMPLATES, ["新範本" + n]: {astro: [], aplus: []}};
      tplAdd.disabled = true;
      try {
        await db.collection("config").doc("permTemplates").set({templates});
        PERM_TEMPLATES = templates;
      } catch (e) { alert("新增失敗：" + e.message + "\n請確認已發布新版 Firestore 規則（含 config 範本權限）。"); }
      renderAdmin();
    });
    (tplBox || box).querySelectorAll("[data-tpl-delete]").forEach(b => b.addEventListener("click", async () => {
      const row = b.closest("[data-tpl-row]");
      const name = row.dataset.tplOrig || row.querySelector("[data-tpl-name]").value.trim();
      const affected = users.filter(u => u.permTemplate === name);
      if (!confirm(`確定刪除範本「${visibleTemplateName(name, Number(row.dataset.tplRow))}」？` +
        (affected.length ? `\n有 ${affected.length} 個會員套用中，刪除後他們會改為手動權限（保留目前範本的權限內容）。` : ""))) return;
      const templates = {...PERM_TEMPLATES};
      const tplCopy = copyPerms(templates[name]);
      delete templates[name];
      b.disabled = true;
      try {
        await db.collection("config").doc("permTemplates").set({templates});
        PERM_TEMPLATES = templates;
        const results = await Promise.allSettled(affected.map(u =>
          db.collection("users").doc(u.id).update({permTemplate: "", perms: tplCopy})));
        const failed = results.filter(r => r.status === "rejected").length;
        if (failed) alert(`範本已刪除，但有 ${failed} 個會員同步失敗，他們會暫時用帳號儲存的權限副本，請重新整理後檢查。`);
      } catch (e) { alert("刪除範本失敗：" + e.message); }
      renderAdmin();
    }));
    // 核准/拒絕/刪除只走檔頭的全域委派；這裡再綁一次會讓 confirm 跳兩次、
    // 第一次按取消第二次還能執行（審核按鈕異常的根源），所以不要在這裡重綁。
    // 選範本即套用即儲存：勾選收起，perms 同步寫入範本副本（範本讀不到時不會退回舊勾選/全開），
    // extraPerms 不動。改回「選擇範本…」則以目前勾選為手動權限儲存。
    box.querySelectorAll("[data-perm-template]").forEach(sel => sel.addEventListener("change", () => {
      const row = sel.closest(".admin-row");
      if (!row || sel.disabled) return;
      let name = sel.value;
      if (name.startsWith("__tpl:")) name = Object.keys(PERM_TEMPLATES)[Number(name.slice(6))] || "";
      if (name === "__tpl-missing") return; // 範本已不存在，維持原狀
      const rowUser = users.find(x => x.id === row.dataset.row);
      const checks = row.querySelector("[data-perm-checks]");
      const note = row.querySelector("[data-perm-tpl-note]");
      if (checks) checks.style.display = name ? "none" : "";
      if (note) {
        note.style.display = name ? "" : "none";
        if (name) note.textContent = `已用範本「${visibleTemplateName(name, Object.keys(PERM_TEMPLATES).indexOf(name))}」設定權限，下面的勾選已收起；要自己勾選，把範本改回「選擇範本…」。`;
      }
      const perms = preserveAstroForAdmin(name && PERM_TEMPLATES[name] ? copyPerms(PERM_TEMPLATES[name]) : {
        astro: [...row.querySelectorAll('[data-perm-zone="astro"]:checked')].map(x => x.value),
        aplus: [...row.querySelectorAll('[data-perm-zone="aplus"]:checked')].map(x => x.value)
      }, rowUser);
      sel.disabled = true;
      upd(row.dataset.row, {permTemplate: name, perms}, sel, true);
    }));
    box.querySelectorAll("[data-save]").forEach(b => b.addEventListener("click", () => {
      const row = b.closest(".admin-row");
      const get = f => row.querySelector(`[data-field="${f}"]`);
      const data = {
        role: get("role") ? get("role").value : "user",
        note: get("note") ? get("note").value : "",
        perms: {
          astro: [...row.querySelectorAll('[data-perm-zone="astro"]:checked')].map(x => x.value),
          aplus: [...row.querySelectorAll('[data-perm-zone="aplus"]:checked')].map(x => x.value)
        }
      };
      const exp = get("expiresAt") ? get("expiresAt").value : "";
      // 到期日以台北時間當天 23:59:59 為準，不受管理員瀏覽器時區影響
      data.expiresAt = exp ? firebase.firestore.Timestamp.fromDate(new Date(exp + "T23:59:59+08:00")) : null;
      const tpl = row.querySelector("[data-perm-template]");
      data.permTemplate = tpl ? tpl.value : "";
      const rowUser = users.find(x => x.id === b.dataset.save);
      if (data.permTemplate.startsWith("__tpl:"))
        data.permTemplate = Object.keys(PERM_TEMPLATES)[Number(data.permTemplate.slice(6))] || "";
      if (data.permTemplate === "__tpl-missing")
        data.permTemplate = (rowUser && rowUser.permTemplate) || ""; // 維持原範本，不因名稱隱藏被清掉
      if (data.permTemplate && PERM_TEMPLATES[data.permTemplate])
        data.perms = copyPerms(PERM_TEMPLATES[data.permTemplate]); // 隱藏的勾選是舊值，不能蓋掉範本
      data.perms = preserveAstroForAdmin(data.perms, rowUser); // 管理員儲存保留原太空人權限
      upd(b.dataset.save, data, b);
    }));
    box.querySelectorAll("[data-clear-extra]").forEach(b => b.addEventListener("click", () => {
      const u = users.find(x => x.id === b.dataset.clearExtra);
      if (!u) return;
      if (confirm("確定清除此帳號的加開權限？原範本/手動權限不受影響，加開的專區會立刻關閉。")) {
        const extra = copyPerms(u.extraPerms);
        // 清除加開只清 A+ 部分，保留原加開權限（勾選區已刪除）
        if (extra.astro.length)
          upd(u.id, {extraPerms: {astro: extra.astro, aplus: []}}, b, true);
        else
          upd(u.id, {extraPerms: firebase.firestore.FieldValue.delete()}, b, true);
      }
    }));
    box.querySelectorAll("[data-extra-approve]").forEach(b => b.addEventListener("click", () => {
      const u = users.find(x => x.id === b.dataset.extraApprove);
      if (!u || !u.extraApply) return;
      if (u.status !== "approved" || isExpiredUser(u)) {
        alert("此帳號目前不是已核准且未到期狀態（" +
          (u.status !== "approved" ? "狀態：" + (u.status || "未知") : "已到期") +
          "），不能核准加開。請先核准帳號或延長到期日，再核准加開。");
        return;
      }
      const courses = (Array.isArray(u.extraApply.courses) ? u.extraApply.courses : [])
        .filter(c => COURSES.includes(c));
      if (!courses.length) { alert("加開申請的課程不正確，無法核准。"); return; }
      if (!isOwner && courses.includes(ASTRO_COURSE)) {
        alert("此加開申請含站長專屬課程，請由站長核准。"); return;
      }
      const extraShotN = (Array.isArray(u.extraApply.shots) ? u.extraApply.shots.filter(x => typeof x === "string" && x) : []).length;
      if (extraShotN < courses.length &&
          !confirm("此加開申請未提供足夠的訂閱紀錄截圖（" + extraShotN + " 張）。\n確定由" + (isOwner ? "站長" : "管理員") + "直接核准加開？原權限不變。")) return;
      const merged = [...new Set([...(u.subCourse || "").split("、").filter(Boolean), ...courses])];
      upd(u.id, {
        subCourse: merged.join("、"),
        extraPerms: coursePermsUnion(courses, u.extraPerms),
        extraApply: {...u.extraApply, status: "approved", decidedAt: Date.now()}
      }, b);
    }));
    box.querySelectorAll("[data-extra-reject]").forEach(b => b.addEventListener("click", () => {
      const u = users.find(x => x.id === b.dataset.extraReject);
      if (!u || !u.extraApply) return;
      if (confirm("確定拒絕這次加開申請？原權限不受影響。"))
        upd(u.id, {extraApply: {...u.extraApply, status: "rejected", decidedAt: Date.now()}}, b);
    }));
  } catch (e) {
    box.innerHTML = '<p class="hint">讀取失敗：' + esc(e.message) + "。請到 Firebase 主控台 → Firestore Database → 規則，貼上修正版規則全文並按「發布」，發布後點重新讀取（站長讀取不依賴管理員權限，發布修正版即可）。</p>"
      + '<button class="btn" id="admin-retry">重新讀取</button>';
    const rb = box.querySelector("#admin-retry");
    if (rb) rb.addEventListener("click", renderAdmin);
  }
}


/* ================= 公司營運重點（公開資料＋財報整理） ================= */
function renderIntel(s) {
  const box = $("#detail-intel"); if (!box) return;
  const peers = relatedPeersOf(s).slice(0, 6);
  const num = (label, v, suffix = "") => `<div><span class="hint">${label}</span> <b>${isNum(v) ? fmt(v) + suffix : "資料不足"}</b></div>`;
  const cards = [];
  if (isEtfStock(s)) { /* ETF 無營收/EPS/同業，改 ETF 專屬欄位 */
    const [kind, kindNote] = etfKind(s);
    const mcap = isNum(s.close) && isNum(s.sharesOutstanding) ? s.close * s.sharesOutstanding / 1e5 : null;
    const prem = isNum(s.etfPremium) ? s.etfPremium
      : (isNum(s.close) && isNum(s.etfNav) && s.etfNav ? (s.close / s.etfNav - 1) * 100 : null);
    const yld = isNum(s.dividendYieldCalc) ? s.dividendYieldCalc : s.dividendYield;
    const rsi5 = isNum(s.rsi5) ? s.rsi5 : s.rsi;
    cards.push(`<div class="intel-card"><h4>ETF 概覽</h4><p>${esc(s.name)}（${esc(s.code)}）・${esc(s.market || "")}・${kind}，${kindNote}。` +
      `${s.etfIndex ? "追蹤標的：" + esc(s.etfIndex) + "。" : ""}槓桿倍數：${etfLeverage(s)}。` +
      `${mcap ? "目前規模約 " + fmtInt(mcap) + " 億元。" : ""}</p></div>`);
    cards.push(`<div class="intel-card"><h4>重要數字</h4>` +
      num("市價", s.close, " 元") + num("預估淨值", s.etfNav, " 元") +
      `<div><span class="hint">折溢價</span> <b>${isNum(prem) ? (prem >= 0 ? "+" : "") + fmt(prem) + "%" : "更新中"}</b></div>` +
      `<div><span class="hint">規模</span> <b>${mcap ? fmtInt(mcap) + " 億元" : "資料不足"}</b></div>` +
      num("殖利率", yld, "%") +
      `<div><span class="hint">近一年配息</span> <b>${isNum(s.dividendCashAnnual) && s.dividendCashAnnual > 0 ? fmt(s.dividendCashAnnual) + " 元" + (s.dividendFreq ? "（" + esc(s.dividendFreq) + "）" : "") : "無配息紀錄"}</b></div>` +
      `<div><span class="hint">成交量</span> <b>${isNum(s.volume) ? fmtInt(s.volume) + " 張" : "資料不足"}</b></div>` +
      `<div><span class="hint">成交值</span> <b>${isNum(s.turnoverValue) ? fmt(s.turnoverValue, 1) + " 億元" : "資料不足"}</b></div></div>`);
    cards.push(`<div class="intel-card"><h4>觀察重點</h4><p>折溢價是否過高（目前 ${isNum(prem) ? (prem >= 0 ? "+" : "") + fmt(prem) + "%" : "更新中"}，溢價太高不要追）；` +
      `${/L$|R$/.test(s.code) ? "槓桿/反向每日再平衡的複利耗損，適合短線不適合長期抱；" : ""}` +
      `法人買賣超與 400張大戶持股變化；RSI5 是否過熱（目前 ${isNum(rsi5) ? fmt(rsi5, 1) : "資料不足"}${isNum(rsi5) && rsi5 > 80 ? "，短線漲太快容易回檔" : ""}）。</p></div>`);
    const tops = Array.isArray(s.etfTopHoldings) ? s.etfTopHoldings : [];
    cards.push(`<div class="intel-card"><h4>前十大成分股</h4>` + (tops.length
      ? tops.map(h => `<p><button class="cal-name" data-stock="${esc(h.code)}">${esc(h.code)} ${esc(h.name || "")}</button> <span class="hint">${isNum(h.weight) ? "占比 " + fmt(h.weight, 1) + "%" : ""}</span></p>`).join("") +
        (s.etfHoldingsDate ? `<p class="hint">${esc(s.etfHoldingsDate)}</p>` : "")
      : `<p class="hint">成分股資料更新後顯示${/^主動/.test(s.name || "") || /A$/.test(s.code) ? "（主動式 ETF 每日揭露）" : "；依追蹤指數規則定期調整"}。</p>`) + `</div>`);
    box.innerHTML = `<div class="intel-grid">${cards.join("")}</div>`;
    return;
  }
  cards.push(`<div class="intel-card"><h4>公司概覽</h4><p>${esc(s.name)}（${esc(s.code)}）・${esc(s.market || "")}・${esc(s.industry || "產業資料不足")}` +
    `${isNum(s.sharesOutstanding) ? "・股本約 " + fmt(s.sharesOutstanding / 10000) + " 億元" : ""}</p></div>`);
  cards.push(`<div class="intel-card"><h4>重要數字</h4>` +
    num("收盤價", s.close, " 元") + num("本益比", s.pe) + num("股價淨值比", s.pb) +
    num("殖利率", s.dividendYield, "%") +
    `<div><span class="hint">月營收年增</span> <b>${isNum(s.revenueMonthYoY) ? signed(s.revenueMonthYoY, 1) + "%" : "資料不足"}${s.revenueMonthLabel ? "（" + esc(s.revenueMonthLabel) + "）" : ""}</b></div>` +
    `<div><span class="hint">季毛利率</span> <b>${isNum(s.grossMargin) ? fmt(s.grossMargin, 1) + "%" : "資料不足"}${s.quarterLabel ? "（" + esc(s.quarterLabel) + "）" : ""}</b></div>` +
    `<div><span class="hint">季 EPS</span> <b>${isNum(s.epsQuarter) ? fmt(s.epsQuarter) + " 元" : "資料不足"}</b></div></div>`);
  cards.push(`<div class="intel-card"><h4>觀察重點</h4><p>月營收年增、季毛利率與 EPS 是否延續；法人買賣超與籌碼集中度；RSI 是否過熱（目前 ${isNum(s.rsi) ? fmt(s.rsi, 1) : "資料不足"}${isNum(s.rsi) && s.rsi > 90 ? "，超過90風險高" : ""}）。</p></div>`);
  cards.push(`<div class="intel-card"><h4>相關公司／同業競爭（${esc(peerBasisLabel(s))}）</h4>` + (peers.length
    ? peers.map(p => `<p><button class="cal-name" data-stock="${esc(p.code)}">${esc(p.code)} ${esc(p.name)}</button> <span class="hint">收盤 ${fmt(p.close)}・漲幅 ${isNum(p.changePct) ? signed(p.changePct) + "%" : "—"}</span></p>`).join("")
    : `<p class="hint">同產業資料不足。</p>`) + `</div>`);
  box.innerHTML = `<div class="intel-grid">${cards.join("")}</div>`;
}
/* ================= 重訊行事曆：除權息預告＋重大訊息 ================= */
let CALENDAR = null, calendarLoadedAt = 0, calMonths = 3; // 預設3個月內，0=全部
const calOpen = new Set(); // 已展開全文的重訊（自動重抓時保持展開）
const calKey = x => [x.date, x.time, x.code, x.title].join("|");
async function loadCalendar(force = false) {
  if (!force && CALENDAR && Date.now() - calendarLoadedAt < 2 * 60 * 1000) {
    renderCalendar(); return;
  }
  try {
    const r = await fetch("data/calendar.json", {cache: "no-cache"});
    CALENDAR = r.ok ? await r.json() : null;
    calendarLoadedAt = Date.now();
  } catch (e) { CALENDAR = CALENDAR || null; }
  renderCalendar();
}
function calNameHtml(code, name) {
  const known = STOCKS.some(x => x.code === code);
  return known
    ? `<button class="cal-name" data-stock="${esc(code)}" title="看技術面">${esc(name)}</button>`
    : `<span class="cal-name">${esc(name)}</span>`;
}
function renderCalendar() {
  const exBox = $("#cal-exdiv"), annBox = $("#cal-ann");
  if (!exBox || !annBox) return;
  if (!CALENDAR) {
    exBox.innerHTML = annBox.innerHTML = '<p class="hint">資料載入中或尚未產生，稍後自動更新。</p>';
    return;
  }
  $("#cal-updated").textContent = CALENDAR.updatedAt ? "最後更新 " + CALENDAR.updatedAt + "（每15分鐘自動更新）" : "";
  const q = ($("#cal-search").value || "").trim().toLowerCase();
  const match = x => !q || x.code.toLowerCase().includes(q) || (x.name || "").toLowerCase().includes(q);
  const slash = d => (d || "").replaceAll("-", "/");
  // 時間篩選：除權息看未來N個月內，重大訊息看近N個月；全部不篩
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const limit = new Date(today); limit.setMonth(limit.getMonth() + calMonths);
  const since = new Date(today); since.setMonth(since.getMonth() - calMonths);
  const inFuture = x => !calMonths || (new Date(x.date + "T00:00:00") >= today && new Date(x.date + "T00:00:00") <= limit);
  const inPast = x => !calMonths || new Date(x.date + "T00:00:00") >= since;
  const hint = $("#cal-range-hint");
  if (hint) hint.textContent = calMonths
    ? `除權息：未來${calMonths}個月內（至 ${limit.getFullYear()}/${limit.getMonth() + 1}/${limit.getDate()}）・重大訊息：近${calMonths}個月`
    : "顯示全部";
  const ex = (CALENDAR.exdiv || []).filter(match).filter(inFuture);
  exBox.innerHTML = ex.length ? ex.map(x =>
    `<div class="cal-row"><span class="cal-date">${slash(x.date)}</span>` +
    `${calNameHtml(x.code, x.name)}<span class="cal-code">${esc(x.code)}</span>` +
    `<span class="cal-desc">${esc(x.desc)}</span></div>`).join("")
    : `<p class="hint">${q?esc(q)+' 近期沒有除權息預告':'查無符合的除權息預告'}（資料更新 ${esc(CALENDAR.updatedAt||'')}）。</p>`;
  const ann = (CALENDAR.announcements || []).filter(match).filter(inPast).slice(0, 200);
  annBox.innerHTML = ann.length ? ann.map(x => {
    const k = calKey(x), open = calOpen.has(k);
    return `<div class="cal-ann-row"><div class="cal-ann-head">` +
    `<span class="cal-date">${slash(x.date)} ${esc(x.time)}</span>` +
    `${calNameHtml(x.code, x.name)}<span class="cal-code">${esc(x.code)}</span>` +
    `<span class="cal-market">${esc(x.market)}</span></div>` +
    `<button type="button" class="cal-ann-title cal-ann-toggle" data-cal-key="${esc(k)}" aria-expanded="${open}">` +
    `<span>${esc(x.title)}</span><span class="cal-ann-more">${open ? "收合 ▴" : "看全文 ▾"}</span></button>` +
    (open ? `<div class="cal-ann-body">${x.body ? esc(x.body)
      : "全文尚未抓取完成，稍後自動補齊（全文保留近14天，較早公告僅保留標題）。"}</div>` : "") +
    `</div>`;
  }).join("")
    : `<p class="hint">${q?esc(q)+' 近3個月沒有重大訊息紀錄':'查無符合的重大訊息'}（資料更新 ${esc(CALENDAR.updatedAt||'')}，每日自動累積）。</p>`;
}
$("#cal-search").addEventListener("input", renderCalendar);
$("#cal-ann").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-cal-key]");
  if (!btn) return;
  const k = btn.dataset.calKey;
  calOpen.has(k) ? calOpen.delete(k) : calOpen.add(k);
  renderCalendar();
});
// 重訊頁停留時每5分鐘自動重抓最新重訊
setInterval(() => {
  const v = document.querySelector("#view-calendar");
  if (v && !v.hidden && document.visibilityState === "visible") loadCalendar(true);
}, 5 * 60 * 1000);
$("#cal-range").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-months]");
  if (!btn) return;
  calMonths = +btn.dataset.months;
  $$("#cal-range button").forEach(b => b.classList.toggle("active", b === btn));
  renderCalendar();
});



/* ===== 模擬下單（虛擬資金 100 萬，規則比照實際）=====
   整股（張）/零股（股）、市價/限價、漲跌停 ±10% 檢查、跳動單位、
   手續費 0.1425%（整股最低 20 元、零股最低 1 元）、證交稅賣出課
   （股票 0.3%、ETF 0.1%、債券 ETF 停徵同 tradeCosts）、T+2 交割
   （買進應付/賣出應收，交割日自動入帳；依證交所交割日曆，跳過週末與國定假日，
   春節前僅辦結算交割日如 2027-02-02/02-03 計入）。
   帳戶存 localStorage tidebot-paper 並同步 Firestore userData.paper；
   排行榜摘要寫 paperBoard/{uid}（全班可讀，含下單分析統計），
   課程結束日由站長設定 config/paperSettings，結算日＝結束後一個月，
   結算後停止下單、排名定版。價格以站內即時價（盤中約 5 分鐘）或收盤價成交，
   非即時撮合，僅供練習。 */
const PAPER_INIT_CASH = 1000000;
let PAPER = null;
try { PAPER = JSON.parse(localStorage.getItem("tidebot-paper") || "null"); } catch (e) {}
function paperFresh() {
  return {cash: PAPER_INIT_CASH, positions: {}, pending: [], orders: [], orderLog: [],
    trades: [], realized: 0, createdAt: Date.now()};
}
if (!PAPER || typeof PAPER !== "object" || !isNum(PAPER.cash)) PAPER = paperFresh();
let PAPER_FORM = {code: "", side: "buy", unit: "lot", qty: 1, type: "limit", price: "", tif: "ROD", session: "regular", kind: "cash", confirm: true, note: ""};
let PAPER_HIST = {range: "all", from: "", to: "", q: "", side: "all", sort: "desc"}; // hy 成交歷史查詢條件
let PAPER_TAB = "order", PAPER_SET_OPEN = false, PAPER_SUMMARY_OPEN = false; // he 台新證券交易下單頁籤/下單設定
let PAPER_MODAL = null; // hf 模擬交易彈出視窗目前畫面（null=主頁選單）
let PAPER_BOARD = null, PAPER_SETTINGS = null, paperBoardAt = 0;
let PAPER_MENU = "order"; // gz 台新交易功能選單目前項目
function savePaper() {
  try { localStorage.setItem("tidebot-paper", JSON.stringify(PAPER)); } catch (e) {}
}
function paperToday() { return taipeiDateStr(new Date()); }
/* 不辦交割日（證交所市場開休市公告）：國定假日/補假，週末另行跳過。
   2027-02-02、02-03 市場無交易但僅辦理結算交割，計入 T+2，不列入此表。
   颱風等臨時休市未含；新年度公告後須更新此表（目前至 2027 年底）。 */
const PAPER_NO_SETTLE = new Set([
  "2026-12-25",
  "2027-01-01", "2027-02-04", "2027-02-05", "2027-02-08", "2027-02-09",
  "2027-02-10", "2027-03-01", "2027-04-05", "2027-04-06", "2027-04-30",
  "2027-06-09", "2027-09-15", "2027-09-28", "2027-10-11", "2027-10-25",
  "2027-12-24", "2027-12-31"]);
function paperSettleDate(fromDate) { // T+2 個交割日（依證交所交割日曆）
  const d = new Date(fromDate + "T12:00:00+08:00"); let n = 0;
  while (n < 2) { d.setDate(d.getDate() + 1);
    if (d.getDay() !== 0 && d.getDay() !== 6 &&
        !PAPER_NO_SETTLE.has(taipeiDateStr(d))) n++; }
  return taipeiDateStr(d);
}
function paperSettleDue() { // 到期交割入帳
  const today = paperToday(); let changed = false;
  PAPER.pending = (PAPER.pending || []).filter(p => {
    if (p.settleDate <= today) { PAPER.cash += p.amount; changed = true; return false; }
    return true;
  });
  if (changed) savePaper();
  return changed;
}
function paperPendingBuy() {
  return (PAPER.pending || []).filter(p => p.amount < 0)
    .reduce((a, p) => a - p.amount, 0);
}
function paperPendingSell() {
  return (PAPER.pending || []).filter(p => p.amount > 0)
    .reduce((a, p) => a + p.amount, 0);
}
function paperAvailCash() { return PAPER.cash - paperPendingBuy(); }
function paperTick(price) { // 台股跳動單位
  if (price < 10) return 0.01; if (price < 50) return 0.05;
  if (price < 100) return 0.1; if (price < 500) return 0.5;
  if (price < 1000) return 1; return 5;
}
function paperTaxRate(s) {
  const code = String((s && s.code) || "");
  const bondExempt = /B$/.test(code) ||
    (/D$/.test(code) && paperToday() >= "2027-01-01");
  return bondExempt ? 0 : isEtfStock(s) ? 0.001 : 0.003;
}
function paperFee(amount, odd) {
  return Math.max(odd ? 1 : 20, Math.floor(amount * 0.001425));
}
function paperStock(code) { return STOCKS.find(x => x.code === code) || null; }
function paperPrice(s) { const p = livePriceOf(s); return isNum(p) && p > 0 ? p : null; }
function paperBookHtml(s) {
  // hw：比照台新下單畫面下方——最近一筆成交（時間/價/漲跌/量）
  // ＋買賣五檔（買量 買價｜賣價 賣量）。資料來自 MIS 五檔欄位
  // （b/g/a/f）隨即時價快照進站，非逐筆；抓不到顯示「-」不編造。
  const q = s ? liveQuoteOf(s) : null;
  const prev = s ? livePrevCloseOf(s) : null;
  const px = v => isNum(v) && v > 0
    ? `<span class="${isNum(prev) ? cls(v - prev) : ""}">${fmt(v)}</span>` : "-";
  const vol = v => isNum(v) && v > 0 ? `${fmtInt(v)} 張` : "-";
  const chg = q && isNum(prev) && prev > 0 ? q.price - prev : null;
  const tradeRow = q
    ? `<div class="ts-book-row ts-trade"><span>${esc(q.tt || q.time || "-")}</span>` +
      `<span>${px(q.price)}</span>` +
      `<span class="${isNum(chg) ? cls(chg) : ""}">${isNum(chg) ? signed(chg, 2) : "-"}</span>` +
      `<span>${vol(q.tv)}</span></div>`
    : `<div class="ts-book-row ts-trade"><span>-</span><span>-</span><span>-</span><span>-</span></div>`;
  const bid = (q && q.bid5) || [], ask = (q && q.ask5) || [];
  let rows = "";
  for (let i = 0; i < 5; i++) {
    const b = bid[i], a = ask[i];
    rows += `<div class="ts-book-row ts-five"><span>${b ? vol(b[1]) : "-"}</span>` +
      `<span>${b ? px(b[0]) : "-"}</span><span>${a ? px(a[0]) : "-"}</span>` +
      `<span>${a ? vol(a[1]) : "-"}</span></div>`;
  }
  return tradeRow + rows;
}
/* ho：限價可委託範圍（昨收±10% 依跳動單位取整）與試算明示。
   Chia 10:04 截圖全球傳動現價74.50、價格欄7.37、10張試算73,700（少一位）：
   程式無除以10路徑，防呆改為換商品重置舊價＋試算明示每股/一張/總金額＋
   超出漲跌停範圍即時警告、送出擋下並提示正確範圍。 */
function paperLimitRange(s) {
  const prev = s ? livePrevCloseOf(s) : null;
  if (!isNum(prev) || !(prev > 0)) return null;
  const up = Math.floor(prev * 1.1 / paperTick(prev * 1.1)) * paperTick(prev * 1.1);
  const down = Math.ceil(prev * 0.9 / paperTick(prev * 0.9)) * paperTick(prev * 0.9);
  return {prev, up: Math.round(up * 100) / 100, down: Math.round(down * 100) / 100};
}
function paperLimitOutText(s, limitPrice) {
  const r = paperLimitRange(s);
  if (!r || !(limitPrice > 0)) return "";
  const range = `可委託範圍 ${fmt(r.down)}–${fmt(r.up)} 元（昨收 ${fmt(r.prev)}）`;
  if (limitPrice < r.down - 1e-9) {
    const x10 = Math.round(limitPrice * 10 * 100) / 100;
    return `限價 ${fmt(limitPrice)} 元低於跌停價 ${fmt(r.down)} 元（${range}）` +
      (x10 >= r.down && x10 <= r.up ? `；${fmt(x10)} 元才在範圍內，請確認是否少打一位` : "");
  }
  if (limitPrice > r.up + 1e-9) {
    const d10 = Math.round(limitPrice / 10 * 100) / 100;
    return `限價 ${fmt(limitPrice)} 元超過漲停價 ${fmt(r.up)} 元（${range}）` +
      (d10 >= r.down && d10 <= r.up ? `；${fmt(d10)} 元才在範圍內，請確認是否多打一位` : "");
  }
  return "";
}
function paperEstHtml() {
  const s = paperStock(PAPER_FORM.code);
  const price = s ? paperPrice(s) : null;
  const qty = Math.floor(Number(PAPER_FORM.qty) || 0);
  const odd = PAPER_FORM.unit === "odd";
  const shares = odd ? qty : qty * 1000;
  const estPrice = PAPER_FORM.type === "limit" && Number(PAPER_FORM.price) > 0
    ? Number(PAPER_FORM.price) : price;
  if (!isNum(estPrice) || !(shares > 0)) return "-";
  const estAmt = Math.round(estPrice * shares);
  const per = odd
    ? `${fmt(estPrice)} 元/股・${fmtInt(shares)} 股共 ${paperMoney(estAmt)} 元`
    : `${fmt(estPrice)} 元/股・一張 ${paperMoney(estPrice * 1000)} 元・${qty} 張共 ${paperMoney(estAmt)} 元`;
  const out = PAPER_FORM.type === "limit" ? paperLimitOutText(s, Number(PAPER_FORM.price)) : "";
  return `${per}＋手續費 ${paperMoney(paperFee(estAmt, odd))} 元` +
    (PAPER_FORM.side === "sell" && s ? `＋證交稅 ${paperMoney(Math.floor(estAmt * paperTaxRate(s)))} 元` : "") +
    `・T+2 交割 ${paperSettleDate(paperToday())}` +
    (out ? `<br><span class="down">⚠ ${esc(out)}，送出會被擋下。</span>` : "");
}
function paperSummary() {
  paperSettleDue();
  let mv = 0, cost = 0, unreal = 0; const rows = [];
  Object.entries(PAPER.positions || {}).forEach(([code, pos]) => {
    if (!pos || !(pos.shares > 0)) return;
    const s = paperStock(code);
    const price = s ? paperPrice(s) : null;
    const value = isNum(price) ? price * pos.shares : 0;
    const sellFee = isNum(price) ? paperFee(value, pos.shares % 1000 !== 0) : 0;
    const tax = isNum(price) && s ? Math.floor(value * paperTaxRate(s)) : 0;
    const profit = isNum(price) ? value - sellFee - tax - pos.costAmt : null;
    mv += value; cost += pos.costAmt; if (isNum(profit)) unreal += profit;
    rows.push({code, name: s ? s.name : code, shares: pos.shares, costAmt: pos.costAmt,
      book: isNum(price) ? value - sellFee - tax : null,
      breakeven: pos.shares ? pos.costAmt / (pos.shares * (1 - 0.001425 - (s ? paperTaxRate(s) : 0.003))) : null,
      avgCost: pos.shares ? pos.costAmt / pos.shares : 0, price, value,
      profit, ret: pos.costAmt && isNum(profit) ? profit / pos.costAmt * 100 : null,
      chg: s ? liveChangePctOf(s) : null});
  });
  rows.sort((a, b) => b.value - a.value);
  rows.forEach(r => r.weight = mv ? r.value / mv * 100 : 0);
  const total = PAPER.cash + paperPendingSell() - paperPendingBuy() + mv;
  return {rows, mv, cost, unreal, total,
    profit: total - PAPER_INIT_CASH,
    ret: (total / PAPER_INIT_CASH - 1) * 100};
}
/* 下單分析：勝率、追高殺低、集中度、持有天數、費用等自動判讀 */
function paperAnalysis() {
  const trades = PAPER.trades || [];
  const buys = trades.filter(t => t.side === "buy");
  const sells = trades.filter(t => t.side === "sell");
  const wins = sells.filter(t => (t.realized || 0) > 0).length;
  const winRate = sells.length ? wins / sells.length * 100 : null;
  const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
  const buyChg = avg(buys.map(t => t.chgPct).filter(isNum));
  const sellChg = avg(sells.map(t => t.chgPct).filter(isNum));
  const chase = buys.filter(t => isNum(t.chgPct) && t.chgPct >= 5).length;
  const panic = sells.filter(t => isNum(t.chgPct) && t.chgPct <= -5).length;
  const holdDays = avg(sells.map(t => t.holdDays).filter(isNum));
  const fees = trades.reduce((a, t) => a + (t.fee || 0) + (t.tax || 0), 0);
  const worst = sells.length ? Math.min(...sells.map(t => t.realized || 0)) : null;
  const best = sells.length ? Math.max(...sells.map(t => t.realized || 0)) : null;
  const sum = paperSummary();
  const maxWeight = sum.rows.length ? sum.rows[0].weight : 0;
  const hhi = sum.rows.reduce((a, r) => a + Math.pow(r.weight / 100, 2), 0);
  const advice = [];
  if (!trades.length) advice.push("尚未下單：先用小張數練習，熟悉整股/零股與 T+2 交割再放大。");
  if (winRate != null && sells.length >= 3)
    advice.push(winRate >= 60 ? `勝率 ${fmt(winRate, 0)}% 不錯，維持紀律、別因連勝放大張數。`
      : winRate >= 40 ? `勝率 ${fmt(winRate, 0)}% 中等，檢討虧損單是否進場理由不足。`
      : `勝率僅 ${fmt(winRate, 0)}%，先降張數，進場前寫下理由與停損價。`);
  if (isNum(buyChg) && buyChg >= 3)
    advice.push(`買進當下平均已漲 ${fmt(buyChg, 1)}%，有追高傾向（漲幅≥5%買進 ${chase} 次）；試著等回檔或分批。`);
  else if (buys.length >= 3)
    advice.push(`買進時點平均漲幅 ${fmt(buyChg, 1)}%，未明顯追高。`);
  if (isNum(sellChg) && sellChg <= -3)
    advice.push(`賣出當下平均已跌 ${fmt(Math.abs(sellChg), 1)}%，有殺低傾向（跌幅≥5%賣出 ${panic} 次）；停損應在進場時先設好。`);
  if (maxWeight >= 50)
    advice.push(`單檔集中度 ${fmt(maxWeight, 0)}% 過高，一檔跳空就傷總資產；建議單檔不超過 30%。`);
  else if (sum.rows.length >= 3)
    advice.push(`持股 ${sum.rows.length} 檔、最大單檔 ${fmt(maxWeight, 0)}%，分散度尚可。`);
  if (isNum(holdDays) && holdDays < 3 && sells.length >= 3)
    advice.push(`平均持有僅 ${fmt(holdDays, 1)} 天，進出太頻繁，費用累計 ${fmtInt(fees)} 元侵蝕獲利。`);
  if (isNum(worst) && worst < -30000)
    advice.push(`最大單筆虧損 ${fmtInt(worst)} 元，單筆風險偏大，考慮設單筆虧損上限。`);
  if (!advice.length && trades.length) advice.push("目前下單紀錄未見明顯追高殺低或過度集中，維持紀律並記錄每筆進出理由。");
  if (paperAvailCash() < PAPER_INIT_CASH * 0.05 && sum.rows.length)
    advice.push("可用資金幾乎用完，留意 T+2 交割與保留加碼/應變現金。");
  return {trades: trades.length, buys: buys.length, sells: sells.length,
    winRate, buyChg, sellChg, chase, panic, holdDays, fees, worst, best,
    maxWeight, hhi, advice};
}
function paperSettleInfo() {
  const end = PAPER_SETTINGS && PAPER_SETTINGS.courseEnd;
  if (!end) return {end: "", settle: "", settled: false};
  const d = new Date(end + "T12:00:00+08:00");
  d.setMonth(d.getMonth() + 1);
  const settle = taipeiDateStr(d);
  return {end, settle, settled: paperToday() > settle};
}
async function paperLoadSettings() {
  if (!db || demoMode) return;
  try {
    const snap = await db.collection("config").doc("paperSettings").get();
    PAPER_SETTINGS = snap.exists ? snap.data() : null;
  } catch (e) { /* 規則未發布時略過 */ }
}
async function paperPublishBoard(force) {
  if (!db || demoMode || !currentUser) return;
  if (!force && Date.now() - paperBoardAt < 60000) return;
  paperBoardAt = Date.now();
  const sum = paperSummary(), ana = paperAnalysis();
  const name = (currentUser.displayName || "").trim() ||
    String(currentUser.email || "").split("@")[0] || "同學";
  try {
    await db.collection("paperBoard").doc(currentUser.uid).set({
      name, total: Math.round(sum.total), profit: Math.round(sum.profit),
      ret: Math.round(sum.ret * 100) / 100, realized: Math.round(PAPER.realized || 0),
      unreal: Math.round(sum.unreal), cash: Math.round(paperAvailCash()),
      positions: sum.rows.length, trades: ana.trades,
      winRate: ana.winRate == null ? null : Math.round(ana.winRate),
      buyChg: ana.buyChg == null ? null : Math.round(ana.buyChg * 10) / 10,
      sellChg: ana.sellChg == null ? null : Math.round(ana.sellChg * 10) / 10,
      chase: ana.chase, panic: ana.panic,
      maxWeight: Math.round(ana.maxWeight),
      holdDays: ana.holdDays == null ? null : Math.round(ana.holdDays * 10) / 10,
      fees: ana.fees, advice: ana.advice.slice(0, 4),
      updatedAtMs: Date.now()
    });
  } catch (e) { console.warn("paperBoard publish failed", e && e.code); }
}
async function paperLoadBoard() {
  if (!db || demoMode) { PAPER_BOARD = []; return; }
  try {
    const snap = await db.collection("paperBoard").get();
    PAPER_BOARD = snap.docs.map(d => ({uid: d.id, ...d.data()}))
      .filter(x => isNum(x.total))
      .sort((a, b) => b.total - a.total);
  } catch (e) { PAPER_BOARD = null; }
}
function paperExec(side, s, shares, price, odd, note) {
  const amount = Math.round(price * shares);
  const fee = paperFee(amount, odd);
  const tax = side === "sell" ? Math.floor(amount * paperTaxRate(s)) : 0;
  const today = paperToday(), settleDate = paperSettleDate(today);
  const pos = PAPER.positions[s.code] ||
    (PAPER.positions[s.code] = {shares: 0, costAmt: 0, lots: []});
  let realized = null, holdDays = null;
  if (side === "buy") {
    pos.shares += shares; pos.costAmt += amount + fee;
    pos.lots = pos.lots || [];
    pos.lots.push({shares, costAmt: amount + fee, date: today});
    PAPER.pending.push({settleDate, amount: -(amount + fee),
      label: `買進 ${s.name} ${fmtInt(shares)} 股`});
  } else {
    const basis = pos.shares ? pos.costAmt * shares / pos.shares : 0;
    realized = amount - fee - tax - basis;
    PAPER.realized = (PAPER.realized || 0) + realized;
    let left = shares, days = 0, dn = 0;
    pos.lots = pos.lots || [];
    while (left > 0 && pos.lots.length) {
      const lot = pos.lots[0], take = Math.min(left, lot.shares);
      const dd = Math.max(0, (new Date(today) - new Date(lot.date)) / 86400000);
      days += dd * take; dn += take; left -= take;
      lot.costAmt -= lot.costAmt * take / lot.shares; lot.shares -= take;
      if (lot.shares <= 0) pos.lots.shift();
    }
    holdDays = dn ? Math.round(days / dn * 10) / 10 : null;
    pos.shares -= shares; pos.costAmt -= basis;
    if (pos.shares <= 0) delete PAPER.positions[s.code];
    PAPER.pending.push({settleDate, amount: amount - fee - tax,
      label: `賣出 ${s.name} ${fmtInt(shares)} 股`});
  }
  PAPER.trades.unshift({at: Date.now(), date: today, side, code: s.code,
    name: s.name, shares, price, amount, fee, tax, settleDate,
    note: String(note || "").trim().slice(0, 200), // hy 下單備注帶入成交紀錄
    chgPct: isNum(liveChangePctOf(s)) ? Math.round(liveChangePctOf(s) * 100) / 100 : null,
    realized: realized == null ? null : Math.round(realized), holdDays});
  if (PAPER.trades.length > 2000) PAPER.trades.length = 2000; // hy 成交紀錄保留2000筆（原500）供歷史查詢
  savePaper();
}
function paperCheckLimitOrders() { // 限價單到價成交（以現價檢查）
  paperExpireOrders();
  let changed = false;
  PAPER.orders = (PAPER.orders || []).filter(o => {
    const s = paperStock(o.code); if (!s) return true;
    if (liveQuoteStaleOf(s)) return true; // gx：盤中即時未到不以昨收誤觸發限價成交
    const price = paperPrice(s); if (!isNum(price)) return true;
    const nowSess = paperSessionNow();
    const inSess = (o.session === "afterOdd" || o.session === "fixed")
      ? nowSess === "after" : nowSess === "regular";
    if (o.reserve && !inSess) return true;
    if (o.reserve && inSess && !liveQuoteStaleOf(s)) { o.reserve = false; o.date = paperToday(); changed = true; }
    const hit = o.price == null ? !liveQuoteStaleOf(s)
      : o.side === "buy" ? price <= o.price : price >= o.price;
    if (!hit) return true;
    const pos = PAPER.positions[o.code];
    if (o.side === "sell" && (!pos || pos.shares < o.shares)) return false;
    if (o.side === "buy" &&
        o.price * o.shares + paperFee(o.price * o.shares, o.odd) > paperAvailCash())
      return false; // 資金不足自動取消
    paperExec(o.side, s, o.shares, o.price == null ? price : o.price, o.odd, o.note);
    paperOrderLog({status: "已成交", side: o.side, code: o.code, name: o.name,
      shares: o.shares, price: o.price == null ? price : o.price, tif: o.tif || "ROD", session: o.session || "regular", note: o.note || ""});
    changed = true; return false;
  });
  if (changed) { savePaper(); paperPublishBoard(true); }
  return changed;
}

/* gy 台新式委託：盤別（整股/盤中零股/盤後零股/盤後定價）、價格別（限價/市價）、
   有效別 ROD/IOC/FOK（零股與定價僅 ROD）、預約單、改價/減量/刪單、委託查詢。
   撮合以站內報價（約5分鐘）為準，非逐筆；IOC/FOK 未達價即取消、不部分成交。 */
function paperSessionNow() {
  const now = new Date(new Date().toLocaleString("en-US", {timeZone: "Asia/Taipei"}));
  const mins = now.getHours() * 60 + now.getMinutes(), day = now.getDay();
  if (day === 0 || day === 6) return "closed";
  if (mins >= 510 && mins < 810) return "regular";       // 08:30-13:30 整股
  if (mins >= 820 && mins < 870) return "after";          // 13:40-14:30 盤後零股/定價
  return "closed";
}
function paperOrderLog(entry) {
  PAPER.orderLog = PAPER.orderLog || [];
  PAPER.orderLog.unshift(Object.assign({at: Date.now(), date: paperToday()}, entry));
  if (PAPER.orderLog.length > 200) PAPER.orderLog.length = 200;
}
function paperExpireOrders() { // ROD 當日有效：跨日未成交自動失效（預約單除外）
  const today = paperToday(); let changed = false;
  PAPER.orders = (PAPER.orders || []).filter(o => {
    if (!o.reserve && o.date && o.date < today) {
      paperOrderLog({status: "已失效", side: o.side, code: o.code, name: o.name,
        shares: o.shares, price: o.price, tif: o.tif || "ROD", session: o.session || "regular"});
      changed = true; return false;
    }
    return true;
  });
  if (changed) savePaper();
  return changed;
}
function paperSessionLabel(v) {
  return {regular: "整股", odd: "盤中零股", afterOdd: "盤後零股", fixed: "盤後定價"}[v] || "整股";
}
function paperSubmitOrder() {
  const msg = $("#paper-msg");
  const fail = t => { if (msg) { msg.textContent = t; msg.className = "hint down"; } };
  if (paperSettleInfo().settled) return fail("已結算，停止下單，排名定版。");
  if (PAPER_FORM.kind && PAPER_FORM.kind !== "cash")
    return fail("模擬帳戶僅提供現股，不含融資融券；請切回「現股」再下單（不假裝成交）。");
  const s = paperStock(PAPER_FORM.code);
  if (!s) return fail("請先輸入股號或名稱選擇股票。");
  const price = paperPrice(s);
  if (!isNum(price)) return fail("目前無報價，無法下單。");
  if (PAPER_FORM.type === "market" && liveQuoteStaleOf(s))
    return fail("即時價尚未更新（目前顯示昨收），市價單先不成交，避免用舊價成交；可改限價委託或等即時價進站（盤中每5分鐘重試）。");
  const qty = Math.floor(Number(PAPER_FORM.qty) || 0);
  const odd = PAPER_FORM.unit === "odd";
  const shares = odd ? qty : qty * 1000;
  if (shares <= 0) return fail(odd ? "零股股數至少 1 股。" : "張數至少 1 張。");
  if (odd && shares >= 1000) return fail("零股須小於 1,000 股，整股請用張數下單。");
  const sess = PAPER_FORM.session || (odd ? "odd" : "regular");
  const tif = (sess === "regular") ? (PAPER_FORM.tif || "ROD") : "ROD";
  if (sess !== "regular" && PAPER_FORM.type === "market")
    return fail("零股與盤後定價只能限價 ROD 委託（比照台新/證交所規則）。");
  const nowSess = paperSessionNow();
  const inSession = (sess === "regular" || sess === "odd") ? nowSess === "regular"
    : nowSess === "after";
  const reserve = !inSession; // 非該盤別時段＝預約委託，次一交易時段送出
  const prev = livePrevCloseOf(s);
  let limitPrice = null;
  if (PAPER_FORM.type === "limit") {
    limitPrice = Number(PAPER_FORM.price);
    if (!(limitPrice > 0)) return fail("請輸入限價。");
    const tick = paperTick(limitPrice);
    if (Math.abs(limitPrice / tick - Math.round(limitPrice / tick)) > 1e-6)
      return fail(`限價須符合跳動單位 ${tick} 元。`);
    const outText = paperLimitOutText(s, limitPrice);
    if (outText) return fail(outText + "。");
  }
  const execPrice = PAPER_FORM.type === "market" ? price : limitPrice;
  const amount = Math.round(execPrice * shares);
  const fee = paperFee(amount, odd);
  if (PAPER_FORM.side === "buy" && amount + fee > paperAvailCash())
    return fail(`可用資金不足：需 ${fmtInt(amount + fee)} 元，可用 ${fmtInt(paperAvailCash())} 元（含未交割買進）。`);
  if (PAPER_FORM.side === "sell") {
    const pos = PAPER.positions[s.code];
    const held = pos ? pos.shares : 0;
    const reserved = (PAPER.orders || []).filter(o => o.side === "sell" && o.code === s.code)
      .reduce((a, o) => a + o.shares, 0);
    if (shares > held - reserved)
      return fail(`持股不足：持有 ${fmtInt(held)} 股（委託中賣出 ${fmtInt(reserved)} 股）。`);
  }
  const sideTxt = PAPER_FORM.side === "buy" ? "買進" : "賣出";
  const note = String(PAPER_FORM.note || "").trim().slice(0, 200); // hy 備注：注記當下買賣情況/理由
  if (PAPER_FORM.confirm !== false && !confirm(`${reserve ? "預約委託" : "委託"} ${paperSessionLabel(sess)}・現股${sideTxt} ${s.name}（${s.code}）${odd ? fmtInt(shares) + " 股" : qty + " 張"}` +
      `・${PAPER_FORM.type === "market" ? "市價" : "限價"} ${tif}\n` +
      `${PAPER_FORM.type === "market" ? "市價約 " + fmt(price) : "限價 " + fmt(limitPrice)} 元\n` +
      `金額約 ${fmtInt(amount)} 元＋手續費 ${fmtInt(fee)} 元` +
      (PAPER_FORM.side === "sell" ? `，證交稅約 ${fmtInt(Math.floor(amount * paperTaxRate(s)))} 元` : "") +
      `\nT+2 交割（${paperSettleDate(paperToday())}）` + (note ? `\n備注：${note}` : ""))) return;
  const crosses = PAPER_FORM.type === "market" ||
    (PAPER_FORM.side === "buy" ? price <= limitPrice : price >= limitPrice);
  if (reserve || (PAPER_FORM.type === "limit" && (liveQuoteStaleOf(s) || !crosses))) {
    if (!reserve && tif !== "ROD") { // IOC/FOK 未立即成交全數取消
      paperOrderLog({status: "已取消", side: PAPER_FORM.side, code: s.code, name: s.name,
        shares, price: limitPrice, tif, session: sess, note});
      savePaper();
      if (msg) { msg.textContent = `${tif} 未達限價，委託已全數取消。`; msg.className = "hint"; }
    } else {
      PAPER.orders.unshift({id: Date.now(), at: Date.now(), date: paperToday(),
        side: PAPER_FORM.side, code: s.code, name: s.name, shares,
        price: PAPER_FORM.type === "market" ? null : limitPrice, odd,
        tif, session: sess, reserve, note});
      paperOrderLog({status: reserve ? "預約委託" : "委託中", side: PAPER_FORM.side,
        code: s.code, name: s.name, shares, price: limitPrice, tif, session: sess, note});
      savePaper();
      if (msg) { msg.textContent = reserve
        ? "預約委託已受理，次一交易時段送出；可在委託查詢改價/減量/刪單。"
        : "限價 ROD 委託已送出，當日有效，到價自動成交；可在委託查詢改價/減量/刪單。";
        msg.className = "hint"; }
    }
  } else {
    paperExec(PAPER_FORM.side, s, shares, execPrice, odd, note);
    paperOrderLog({status: "已成交", side: PAPER_FORM.side, code: s.code, name: s.name,
      shares, price: execPrice, tif, session: sess, note});
    savePaper();
    if (msg) { msg.textContent = `已成交：${sideTxt} ${s.name} ${fmtInt(shares)} 股 @ ${fmt(execPrice)} 元，T+2 交割。`; msg.className = "hint"; }
    paperPublishBoard(true);
  }
  PAPER_FORM.note = ""; // hy 送出後清空備注，避免下一筆誤帶
  const doneMsg = msg ? msg.textContent : "", doneCls = msg ? msg.className : "hint";
  renderPaper();
  const msg2 = $("#paper-msg");
  if (msg2 && doneMsg) { msg2.textContent = doneMsg; msg2.className = doneCls; }
}
function paperMoney(v) { return isNum(v) ? fmtInt(v) : "—"; }
function paperSignedMoney(v) {
  return isNum(v) ? `<span class="${cls(v)}">${v >= 0 ? "+" : "−"}${fmtInt(Math.abs(v))}</span>` : "—";
}
function paperApplyLive() {
  // gn：即時價到達時只更新數字 DOM，不重繪整頁（捲動位置與輸入中的表單不被洗掉）；
  // 限價單到價成交才整頁重繪讓持股/委託清單同步。
  const before = (PAPER.orders || []).length;
  paperCheckLimitOrders();
  if ((PAPER.orders || []).length !== before) { renderPaper(); return; }
  const sum = paperSummary();
  const setCard = (hook, val, subHtml) => {
    const el = document.querySelector(`[data-paper-card="${hook}"]`);
    if (el) el.innerHTML = val;
    if (subHtml != null) {
      const s2 = document.querySelector(`[data-paper-card-sub="${hook}"]`);
      if (s2) s2.innerHTML = subHtml;
    }
  };
  setCard("total", paperMoney(sum.total),
    `報酬 <span class="${cls(sum.ret)}">${signed(sum.ret)}%</span>`);
  setCard("avail", paperMoney(paperAvailCash()), `交割戶餘額 ${paperMoney(PAPER.cash)}`);
  setCard("mv", paperMoney(sum.mv), `${sum.rows.length} 檔`);
  setCard("unreal", paperSignedMoney(sum.unreal));
  sum.rows.forEach(r => {
    const put = (attr, html) => {
      const el = document.querySelector(`[data-paper-${attr}="${r.code}"]`);
      if (el && el.innerHTML !== html) el.innerHTML = html;
    };
    put("price", fmt(r.price)); put("value", paperMoney(r.book));
    put("profit", paperSignedMoney(r.profit));
    put("ret", `<span class="${cls(r.ret)}">${signed(r.ret)}%</span>`);
    put("weight", `${fmt(r.weight, 1)}%`);
  });
  // hb：未實現損益摘要列也要跟著即時更新。初次渲染時報價常未到（price=null），
  // 只更新列、不更新總計會讓總損益/總帳面收入永遠停在 +0/0（Chia 10:56 截圖）。
  const priced = sum.rows.some(r => isNum(r.book));
  const putSum = (attr, html) => {
    const el = document.querySelector(`[data-paper-sum="${attr}"]`);
    if (el && el.innerHTML !== html) el.innerHTML = html;
  };
  putSum("unreal", priced ? paperSignedMoney(sum.unreal) : "—");
  putSum("rate", priced && sum.cost ? `${fmt(sum.unreal / sum.cost * 100, 2)}%` : "—");
  putSum("cost", paperMoney(sum.cost));
  putSum("book", priced ? paperMoney(sum.rows.reduce((a, r) => a + (r.book || 0), 0)) : "—");
  // he 摘要彈窗開啟期間同步即時總計
  const putModal = (attr, html) => {
    const el = document.querySelector(`[data-paper-modal="${attr}"]`);
    if (el && el.innerHTML !== html) el.innerHTML = html;
  };
  putModal("cost", paperMoney(sum.cost));
  putModal("book", priced ? paperMoney(sum.rows.reduce((a, r) => a + (r.book || 0), 0)) : "—");
  putModal("unreal", priced ? paperSignedMoney(sum.unreal) : "—");
  putModal("rate", priced && sum.cost
    ? `<span class="${cls(sum.unreal)}">${fmt(sum.unreal / sum.cost * 100, 2)}%</span>` : "—");
  const hint = $("#paper-live-hint");
  if (hint) hint.textContent = `${liveQuoteHint()}・本頁每 10 秒自動更新`;
  const s = paperStock(PAPER_FORM.code), q = $("#paper-quote");
  if (s && q) q.innerHTML = `${esc(s.name)} 現價 ${fmt(paperPrice(s))} 元 ${pctHtml(liveChangePctOf(s))}（${esc(liveQuoteLabelOf(s))}）`;
  // hw：五檔區隨即時價更新；價格欄自動帶入跟著即時價走
  // （開盤前帶的是昨收，開盤即時價進站要換成盤中價，
  // Chia 12/31 09:01 截圖價格停昨收94.5、台新已94.10）；
  // 使用者手改/取價/加減過（priceEdited）不覆寫。
  const book = $("#paper-book");
  if (book && s) book.innerHTML = paperBookHtml(s);
  if (s && PAPER_FORM.type === "limit" && !PAPER_FORM.priceEdited &&
      PAPER_FORM.priceCode === s.code) {
    const live = liveQuoteOf(s);
    const inp = $("#paper-price");
    if (live && isNum(live.price) && Number(PAPER_FORM.price) !== live.price) {
      PAPER_FORM.price = live.price;
      if (inp && document.activeElement !== inp) inp.value = live.price;
      const est = $("#paper-est"); if (est) est.innerHTML = paperEstHtml();
    }
  }
}

/* hy 成交歷史查詢：日期區間/代號名稱/備注關鍵字/買賣篩選與合計（純函數供實測） */
function paperHistRangeDates(hist, today) {
  if (hist.range === "today") return {from: today, to: today};
  if (hist.range === "week" || hist.range === "month") {
    const d = new Date(today + "T12:00:00+08:00");
    d.setDate(d.getDate() - (hist.range === "week" ? 6 : 29)); // 近一週7天/近一個月30天（含今日）
    return {from: taipeiDateStr(d), to: today};
  }
  if (hist.range === "custom") return {from: hist.from || "", to: hist.to || ""};
  return {from: "", to: ""};
}
function paperHistFilter(trades, hist, today) {
  const {from, to} = paperHistRangeDates(hist, today);
  const q = String(hist.q || "").trim().toLowerCase();
  const rows = (trades || []).map((t, i) => ({t, i})).filter(({t}) => {
    const date = t.date || (t.at ? taipeiDateStr(new Date(t.at)) : "");
    if (from && (!date || date < from)) return false;
    if (to && (!date || date > to)) return false;
    if (hist.side && hist.side !== "all" && t.side !== hist.side) return false;
    if (q && !((t.code || "") + " " + (t.name || "") + " " + (t.note || "")).toLowerCase().includes(q)) return false;
    return true;
  });
  rows.sort((a, b) => {
    const ka = a.t.at || Date.parse((a.t.date || "") + "T00:00:00+08:00") || 0;
    const kb = b.t.at || Date.parse((b.t.date || "") + "T00:00:00+08:00") || 0;
    return hist.sort === "asc" ? ka - kb : kb - ka;
  });
  const sum = f => rows.reduce((a, {t}) => a + (isNum(f(t)) ? f(t) : 0), 0);
  return {rows, totals: {count: rows.length,
    buyAmt: sum(t => t.side === "buy" ? t.amount : 0),
    sellAmt: sum(t => t.side === "sell" ? t.amount : 0),
    feeTax: sum(t => (isNum(t.fee) ? t.fee : 0) + (isNum(t.tax) ? t.tax : 0)),
    realized: sum(t => t.realized)}};
}
function paperHistResultsHtml() {
  const {rows, totals} = paperHistFilter(PAPER.trades || [], PAPER_HIST, paperToday());
  const timeOf = t => t.at ? new Date(t.at).toLocaleTimeString("zh-TW",
    {timeZone: "Asia/Taipei", hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit"}) : "-";
  const sharesTxt = t => !isNum(t.shares) ? "-"
    : t.shares >= 1000 && t.shares % 1000 === 0 ? `${fmtInt(t.shares / 1000)} 張（${fmtInt(t.shares)} 股）`
    : `${fmtInt(t.shares)} 股`;
  return `<p class="hint paper-hist-total">查詢結果 ${totals.count} 筆・買進總額 ${paperMoney(totals.buyAmt)} 元・賣出總額 ${paperMoney(totals.sellAmt)} 元・手續費+證交稅 ${paperMoney(totals.feeTax)} 元・已實現損益合計 ${paperSignedMoney(totals.realized)} 元</p>` +
    (rows.length ? `<div class="table-wrap"><table><thead><tr><th>成交日期時間</th><th>買/賣</th><th>股票</th><th>單位/股數</th><th>成交價</th><th>金額</th><th>手續費</th><th>證交稅</th><th>已實現損益</th><th>交割日</th><th>備注</th></tr></thead><tbody>
      ${rows.map(({t, i}) => `<tr><td>${esc(t.date || "-")}<div class="cell-sub">${esc(timeOf(t))}</div></td>
        <td class="${t.side === "buy" ? "up" : "down"}">${t.side === "buy" ? "買進" : t.side === "sell" ? "賣出" : "-"}</td>
        <td>${esc(t.name || "-")} ${esc(t.code || "")}</td><td class="num">${sharesTxt(t)}</td>
        <td class="num">${isNum(t.price) ? fmt(t.price) : "-"}</td><td class="num">${isNum(t.amount) ? paperMoney(t.amount) : "-"}</td>
        <td class="num">${isNum(t.fee) ? paperMoney(t.fee) : "-"}</td><td class="num">${isNum(t.tax) ? paperMoney(t.tax) : "-"}</td>
        <td class="num">${t.realized == null ? "-" : paperSignedMoney(t.realized)}</td>
        <td>${esc(t.settleDate || "-")}</td>
        <td class="paper-note-cell">${t.note ? esc(t.note) : "-"} <button type="button" class="btn-ghost small" data-paper-note-edit="${i}">${t.note ? "編輯" : "加備注"}</button></td></tr>`).join("")}
      </tbody></table></div>`
    : `<p class="hint">查無符合條件的成交紀錄。</p>`);
}
function bindPaperHistResults() {
  $$("[data-paper-note-edit]").forEach(b => b.onclick = () => {
    const t = (PAPER.trades || [])[Number(b.dataset.paperNoteEdit)]; if (!t) return;
    const v = prompt(`備注（${t.name || ""} ${t.code || ""} ${t.side === "buy" ? "買進" : "賣出"}，注記當下買賣情況/理由）`, t.note || "");
    if (v == null) return;
    t.note = String(v).trim().slice(0, 200);
    savePaper(); pushCloudState(false); renderPaper();
  });
}
async function renderPaper() {
  const box = $("#paper-body"); if (!box) return;
  paperSettleDue(); paperCheckLimitOrders();
  const sum = paperSummary(), ana = paperAnalysis(), si = paperSettleInfo();
  const s = paperStock(PAPER_FORM.code);
  const price = s ? paperPrice(s) : null;
  const qty = Math.floor(Number(PAPER_FORM.qty) || 0);
  const shares = PAPER_FORM.unit === "odd" ? qty : qty * 1000;
  const estPrice = PAPER_FORM.type === "limit" && Number(PAPER_FORM.price) > 0
    ? Number(PAPER_FORM.price) : price;
  const estAmt = isNum(estPrice) && shares > 0 ? Math.round(estPrice * shares) : null;
  const card = (label, val, sub, hook) =>
    `<div class="card"><div class="card-label">${label}</div><div class="card-value"${hook ? ` data-paper-card="${hook}"` : ""}>${val}</div>${sub ? `<div class="hint"${hook ? ` data-paper-card-sub="${hook}"` : ""}>${sub}</div>` : ""}</div>`;
  const boardRows = (PAPER_BOARD || []).map((b, i) => {
    const me = currentUser && b.uid === currentUser.uid;
    const tags = [];
    if (isNum(b.winRate)) tags.push(`勝率 ${b.winRate}%`);
    if (isNum(b.buyChg) && b.buyChg >= 3) tags.push("偏追高");
    if (isNum(b.sellChg) && b.sellChg <= -3) tags.push("偏殺低");
    if (isNum(b.maxWeight) && b.maxWeight >= 50) tags.push(`集中 ${b.maxWeight}%`);
    return `<tr${me ? ' class="paper-me"' : ""}><td>${i + 1}</td>
      <td>${esc(b.name)}${me ? "（我）" : ""}</td>
      <td class="num">${paperMoney(b.total)}</td>
      <td class="num">${paperSignedMoney(b.profit)}</td>
      <td class="num"><span class="${cls(b.ret)}">${signed(b.ret)}%</span></td>
      <td class="num">${paperSignedMoney(b.realized)}</td>
      <td class="num">${b.trades || 0}</td>
      <td>${tags.join("・") || "—"}${(b.advice || []).length ? `<div class="cell-sub">${esc(b.advice[0])}</div>` : ""}</td></tr>`;
  }).join("");
  const prevSheet = box.querySelector(".paper-sheet-body");
  const prevSheetView = prevSheet ? prevSheet.dataset.paperSheetView : null;
  const prevSheetScroll = prevSheet ? prevSheet.scrollTop : 0;
  const menuHtml = `
  <div class="panel paper-taishin"><h3>交易功能 <span class="hint">模擬帳戶・虛擬資金 100 萬</span></h3>
    <div class="paper-tabs"><button type="button" class="btn-ghost active">證券</button>
      <button type="button" class="btn-ghost" disabled title="模擬帳戶僅提供證券">期權</button>
      <button type="button" class="btn-ghost" disabled title="模擬帳戶僅提供證券">海外期貨</button>
      <button type="button" class="btn-ghost" disabled title="模擬帳戶僅提供證券">複委託</button></div>
    <h4 class="paper-menu-head">交易功能</h4>
    <div class="paper-menu">
      ${[["order","1","證券下單"],["odd","2","零股下單"],["ipo","3","股票申購"],["flash","4","證券閃電下單"]].map(([v,n,l]) =>
        `<button type="button" class="paper-menu-item ${PAPER_MENU===v?"active":""}" data-paper-menu="${v}"><span class="paper-menu-num">${n}</span>${l}</button>`).join("")}
    </div>
    <h4 class="paper-menu-head acct">帳務</h4>
    <div class="paper-menu">
      ${[["orders","5","證券-委託回報"],["trades","6","證券-成交回報"],["inventory","7","證券-庫存查詢"],["daytrade","8","證券-信用當沖"],["unreal","9","證券-未實現損益查詢"]].map(([v,n,l]) =>
        `<button type="button" class="paper-menu-item acct ${PAPER_MENU===v?"active":""}" data-paper-menu="${v}"><span class="paper-menu-num">${n}</span>${l}</button>`).join("")}
    </div>
    <p class="hint" id="paper-menu-msg">照台新證券選單：點項目以彈出視窗開啟下單/帳務畫面；撮合以站內報價（盤中約5分鐘）為準、非逐筆。</p>
    <div class="paper-extra">
      <button type="button" class="btn-ghost" data-paper-menu="analysis">我的下單分析</button>
      <button type="button" class="btn-ghost" data-paper-menu="board">同學獲利排行榜</button>
    </div>
  </div>`;
  const summaryHtml = `
  <div class="panel"><h3>帳戶摘要 <span class="hint">虛擬資金 100 萬・${syncHint()}</span></h3>
    ${si.end ? `<p class="hint">課程結束 ${si.end}・結算日 ${si.settle}（結束後一個月）${si.settled ? "・<b>已結算，排名定版</b>" : ""}</p>` : ""}
    <p class="hint"><span id="paper-live-hint">${liveQuoteHint()}・本頁每 10 秒自動更新</span>
      <button type="button" class="btn-ghost small" id="paper-refresh">立即更新價格</button></p>
    <div class="cards">
      ${card("總資產", paperMoney(sum.total), `報酬 <span class="${cls(sum.ret)}">${signed(sum.ret)}%</span>`, "total")}
      ${card("可用資金", paperMoney(paperAvailCash()), `交割戶餘額 ${paperMoney(PAPER.cash)}`, "avail")}
      ${card("持股市值", paperMoney(sum.mv), `${sum.rows.length} 檔`, "mv")}
      ${card("未實現損益", paperSignedMoney(sum.unreal), "含賣出費稅估算", "unreal")}
      ${card("已實現損益", paperSignedMoney(PAPER.realized || 0), "")}
      ${card("未交割", `買 ${paperMoney(paperPendingBuy())}`, `賣 ${paperMoney(paperPendingSell())}（T+2 入帳）`)}
    </div>
  </div>`;
  const orderHtml = `
  <div class="panel" id="paper-order-panel"><h3>模擬下單 <span class="hint">台新式下單：整股/盤中零股/盤後零股/盤後定價・限價/市價・ROD/IOC/FOK・預約/改價/減量/刪單・漲跌停檢查・手續費與證交稅・T+2 交割</span></h3>
    <div class="paper-order ts-order">
      <div class="ts-head"><div class="ts-title">證券交易<span>模擬帳戶</span></div>
        <button type="button" class="ts-set" id="paper-setting">下單設定</button></div>
      ${PAPER_SET_OPEN ? `<div class="ts-setbox"><label><input type="checkbox" id="paper-set-confirm" ${PAPER_FORM.confirm !== false ? "checked" : ""}> 下單前跳出確認視窗</label><span>模擬帳戶僅現股；撮合以站內報價（盤中約5分鐘）為準、非逐筆。</span></div>` : ""}
      <div class="ts-tabs">
        ${[["order","下單","#paper-order-panel"],["orders","委回","#paper-orders"],["trades","成回","#paper-trades"],["inventory","庫存","#paper-inventory"]].map(([v,l]) =>
          `<button type="button" class="ts-tab ${PAPER_TAB===v?"active":""}" data-paper-tab="${v}">${l}</button>`).join("")}
      </div>
      <div class="ts-daytrade">模擬帳戶可現股當沖</div>
      <div class="ts-row"><span class="ts-label">商品</span>
        <input id="paper-code" class="ts-code" list="paper-stock-list" placeholder="請選擇" value="${esc(PAPER_FORM.code)}" autocomplete="off">
        <datalist id="paper-stock-list">${STOCKS.map(x => `<option value="${esc(x.code)}">${esc(x.name)}</option>`).join("")}</datalist>
        <span class="ts-pick">${s ? esc(s.name) : "選擇商品"}</span>
        <button type="button" class="ts-search" id="paper-search" aria-label="搜尋商品">⌕</button></div>
      <p class="ts-quote" id="paper-quote">${s ? `${esc(s.name)} 現價 ${fmt(price)} 元 ${pctHtml(liveChangePctOf(s))}（${esc(liveQuoteLabelOf(s))}）` : "輸入股號或名稱後按搜尋選擇商品"}</p>
      <div class="ts-row"><span class="ts-label">交易</span><div class="ts-seg">
        ${[["regular","整股"],["fixed","盤後"],["afterOdd","盤後零股"]].map(([v,l]) =>
          `<button type="button" class="${(PAPER_FORM.session || "regular") === v ? "active" : ""}" data-paper-session="${v}">${l}</button>`).join("")}
      </div></div>
      ${(PAPER_FORM.session || "regular") === "odd" ? `<p class="ts-note">目前為盤中零股（由選單「2零股下單」進入）；交易列選整股/盤後/盤後零股可切換盤別。</p>` : ""}
      ${(PAPER_FORM.session || "regular") === "fixed" ? `<p class="ts-note">盤後＝盤後定價（整股、限價 ROD，13:40–14:30；非時段為預約委託）。</p>` : ""}
      <div class="ts-row"><span class="ts-label">種類</span><div class="ts-seg">
        ${[["cash","現股"],["margin","融資"],["short","融券"]].map(([v,l]) =>
          `<button type="button" class="${(PAPER_FORM.kind || "cash") === v ? "active" : ""}" data-paper-kind="${v}">${l}</button>`).join("")}
      </div></div>
      ${(PAPER_FORM.kind || "cash") !== "cash" ? `<p class="ts-note warn">模擬帳戶僅提供現股，不含融資融券；選融資/融券不會成交，請切回現股。</p>` : ""}
      <div class="ts-row"><span class="ts-label">條件</span><div class="ts-seg">
        ${["ROD","IOC","FOK"].map(v =>
          `<button type="button" class="${(PAPER_FORM.tif || "ROD") === v ? "active" : ""}" data-paper-tif="${v}" ${(PAPER_FORM.session || "regular") !== "regular" && v !== "ROD" ? "disabled" : ""}>${v}</button>`).join("")}
      </div></div>
      <div class="ts-row"><span class="ts-label">類別</span><div class="ts-seg ts-seg2">
        <button type="button" class="${PAPER_FORM.type === "limit" ? "active" : ""}" data-paper-type="limit">限價</button>
        <button type="button" class="${PAPER_FORM.type === "market" ? "active" : ""}" data-paper-type="market" ${(PAPER_FORM.session || "regular") !== "regular" ? "disabled" : ""}>市價</button>
      </div>
      <select id="paper-take" class="ts-take" aria-label="取價">
        <option value="">取價</option><option value="now">現價</option><option value="prev">昨收</option>
        <option value="up">漲停</option><option value="down">跌停</option>
      </select></div>
      <div class="ts-row"><span class="ts-label">買賣</span><div class="ts-seg ts-seg2">
        <button type="button" class="${PAPER_FORM.side === "buy" ? "active buy" : ""}" data-paper-side="buy">買進</button>
        <button type="button" class="${PAPER_FORM.side === "sell" ? "active sell" : ""}" data-paper-side="sell">賣出</button>
      </div></div>
      <div class="ts-row"><span class="ts-label">單位</span>
        <input id="paper-qty" class="ts-num" type="number" min="1" inputmode="numeric" placeholder="輸入單位" value="${qty || ""}">
        <button type="button" class="ts-step" data-paper-qty-step="-1">－</button>
        <button type="button" class="ts-step" data-paper-qty-step="1">＋</button></div>
      <p class="ts-note">單位：${PAPER_FORM.unit === "odd" ? "股（零股）" : "張（整股）"}・${paperSessionNow() === "regular" ? "盤中" : paperSessionNow() === "after" ? "盤後" : "非交易時段（預約委託）"}</p>
      <div class="ts-row"><span class="ts-label">價格</span>
        <input id="paper-price" class="ts-num" type="number" step="any" inputmode="decimal" placeholder="輸入價格" value="${esc(PAPER_FORM.price)}">
        <button type="button" class="ts-step" data-paper-price-step="-1">－</button>
        <button type="button" class="ts-step" data-paper-price-step="1">＋</button></div>
      <div class="ts-row"><span class="ts-label">備注</span>
        <input id="paper-note" class="ts-note-input" type="text" maxlength="200" placeholder="注記當下買賣情況/理由（如突破月線、籌碼集中）" value="${esc(PAPER_FORM.note || "")}" autocomplete="off"></div>
      <div class="ts-row"><span class="ts-label">試算</span>
        <div class="ts-est" id="paper-est">${paperEstHtml()}</div></div>
      <div class="ts-book-head">${paperSessionLabel(PAPER_FORM.session || "regular")}</div>
      <div class="ts-book" id="paper-book">${paperBookHtml(s)}</div>
      <div class="ts-book-side"><span>買</span><span>賣</span></div>
      <p class="ts-note">五檔與最近成交隨即時價快照更新（盤中約4分鐘一輪），非逐筆；抓不到顯示「-」不編造。</p>
      <div class="ts-actions">
        <button type="button" class="ts-submit" id="paper-submit" ${si.settled ? "disabled" : ""}>下單</button>
        <button type="button" class="ts-cancel" id="paper-cancel-form">取消</button>
      </div>
      <div class="paper-row">
        <button type="button" class="btn-ghost" id="paper-reset">重置帳戶（回到100萬）</button>
        ${isOwner ? `<span class="paper-admin"><label>課程結束日 <input id="paper-course-end" type="date" value="${esc(si.end)}"></label><button type="button" class="btn-ghost" id="paper-save-end">設定結算</button></span>` : ""}
      </div>
      <p class="hint" id="paper-msg" role="status"></p>
    </div>
  </div>`;
  const inventoryHtml = `
  <div class="panel paper-unreal" id="paper-inventory">
    <div class="pu-title">證券-未實現損益查詢<span>模擬帳戶</span></div>
    <div class="pu-toolbar"><button type="button" id="paper-requery">重新查詢</button><button type="button" id="paper-summary-toggle">摘要</button></div>
    <div class="pu-body">
    ${sum.rows.length ? `<p class="pu-sum">筆數:${sum.rows.length}(頁次 1/1) ${paperToday()}<br>未實現總損益:<b data-paper-sum="unreal">${sum.rows.some(r => isNum(r.book)) ? paperSignedMoney(sum.unreal) : "—"}</b>　未實現總損益率:<b data-paper-sum="rate">${sum.rows.some(r => isNum(r.book)) && sum.cost ? fmt(sum.unreal/sum.cost*100,2) + "%" : "—"}</b>　總投資成本:<span data-paper-sum="cost">${paperMoney(sum.cost)}</span>　總帳面收入:<span data-paper-sum="book">${sum.rows.some(r => isNum(r.book)) ? paperMoney(sum.rows.reduce((a,r)=>a+(r.book||0),0)) : "—"}</span></p>
    <div class="pu-wrap"><table class="pu-table"><thead><tr><th>下單</th><th>明細</th><th>股名</th><th>種類</th><th>股數</th><th>成本均價</th><th>投資成本</th><th>現價</th><th>帳面收入</th><th>損益</th><th>損益率</th><th>損益平衡價</th><th>功能</th></tr></thead><tbody>
      ${sum.rows.map(r => `<tr><td><button type="button" class="pu-order" data-paper-sell="${esc(r.code)}">下單</button></td>
        <td><button type="button" class="pu-order" data-paper-open="${esc(r.code)}">明細</button></td>
        <td class="pu-name">${esc(r.name)}</td><td class="pu-kind">現股</td>
        <td class="num">${fmtInt(r.shares)}</td><td class="num">${fmt(r.avgCost)}</td>
        <td class="num">${paperMoney(r.costAmt)}</td>
        <td class="num" data-paper-price="${esc(r.code)}">${fmt(r.price)}</td>
        <td class="num" data-paper-value="${esc(r.code)}">${paperMoney(r.book)}</td>
        <td class="num ${cls(r.profit)}" data-paper-profit="${esc(r.code)}">${paperSignedMoney(r.profit)}</td>
        <td class="num" data-paper-ret="${esc(r.code)}"><span class="${cls(r.ret)}">${signed(r.ret)}%</span></td>
        <td class="num">${fmt(r.breakeven)}</td>
        <td><button type="button" class="pu-trial" data-paper-trial="${esc(r.code)}">試算損益</button></td></tr>`).join("")}
      </tbody></table></div>
    <p class="pu-notes">注意事項：<br>1.此為模擬帳戶試算，現價以站內報價（盤中約5分鐘）或收盤價為準，非逐筆即時。<br>2.帳面收入已扣賣出手續費與證交稅估算，僅供參考。<br>3.庫存、未實現損益不提供已下市櫃股票查詢。</p>` : `<p class="pu-sum">筆數:0(頁次 1/1) ${paperToday()}<br>尚無持股，下單買進後顯示。</p>`}
    </div>
  </div>`;
  const summaryModalHtml = PAPER_SUMMARY_OPEN ? `<div class="pu-modal-mask" id="paper-summary-mask"><div class="pu-modal" role="dialog" aria-label="摘要">
    <div class="pu-modal-title">摘要</div>
    <table class="pu-modal-table"><thead><tr><th>項目</th><th>資料</th></tr></thead><tbody>
      <tr><td>總投資成本</td><td class="num" data-paper-modal="cost">${paperMoney(sum.cost)}</td></tr>
      <tr><td>總帳面收入</td><td class="num" data-paper-modal="book">${sum.rows.some(r => isNum(r.book)) ? paperMoney(sum.rows.reduce((a,r)=>a+(r.book||0),0)) : "—"}</td></tr>
      <tr><td>未實現總損益</td><td class="num" data-paper-modal="unreal">${sum.rows.some(r => isNum(r.book)) ? paperSignedMoney(sum.unreal) : "—"}</td></tr>
      <tr><td>未實現總損益率</td><td class="num" data-paper-modal="rate">${sum.rows.some(r => isNum(r.book)) && sum.cost ? `<span class="${cls(sum.unreal)}">${fmt(sum.unreal/sum.cost*100,2)}%</span>` : "—"}</td></tr>
    </tbody></table>
    <button type="button" class="pu-modal-ok" id="paper-summary-ok">確定</button>
  </div></div>` : "";
  const ordersHtml = `
  <div class="panel"><h4 id="paper-orders">證券-委託回報（委託查詢）</h4>
    ${(PAPER.orders || []).length ? `<div class="table-wrap"><table><thead><tr><th>狀態</th><th>盤別</th><th>買/賣</th><th>股票</th><th>股數</th><th>委託價</th><th>有效別</th><th>備注</th><th>改單</th></tr></thead><tbody>
      ${PAPER.orders.map(o => `<tr><td>${o.reserve ? "預約委託" : "委託中"}</td><td>${paperSessionLabel(o.session)}</td>
        <td>${o.side === "buy" ? "現買" : "現賣"}</td><td>${esc(o.name)} ${esc(o.code)}</td>
        <td class="num">${fmtInt(o.shares)}</td><td class="num">${o.price == null ? "市價" : fmt(o.price)}</td>
        <td>${esc(o.tif || "ROD")}</td><td class="paper-note-cell">${o.note ? esc(o.note) : "-"}</td>
        <td>${o.price != null ? `<button type="button" class="btn-ghost small" data-paper-reprice="${o.id}">改價</button>` : ""}
        <button type="button" class="btn-ghost small" data-paper-reduce="${o.id}">減量</button>
        <button type="button" class="btn-ghost small" data-paper-cancel="${o.id}">刪單</button></td></tr>`).join("")}
      </tbody></table></div>
      <button type="button" class="btn-ghost small" id="paper-cancel-all">全部刪單</button>`
      : `<p class="hint">目前無委託中單。</p>`}
    ${(PAPER.orderLog || []).length ? `<h4>委託/成交回報</h4><p class="hint">${PAPER.orderLog.slice(0, 20).map(o =>
      `${esc(o.date || "")} ${esc(o.status)} ${paperSessionLabel(o.session)} ${o.side === "buy" ? "現買" : "現賣"} ${esc(o.name)} ${esc(o.code)} ${fmtInt(o.shares)} 股 ${o.price == null ? "市價" : fmt(o.price) + " 元"} ${esc(o.tif || "ROD")}${o.note ? "・備注：" + esc(o.note) : ""}`).join("<br>")}</p>` : ""}
    ${(PAPER.pending || []).length ? `<h4>未交割（T+2）</h4><p class="hint">${PAPER.pending.map(p =>
      `${esc(p.settleDate)} ${esc(p.label)} ${p.amount >= 0 ? "入帳" : "扣款"} ${paperMoney(Math.abs(p.amount))} 元`).join("<br>")}</p>` : ""}
  </div>`;
  const analysisHtml = `
  <div class="panel"><h3>我的下單分析</h3>
    <p class="hint">交易 ${ana.trades} 次（買 ${ana.buys}／賣 ${ana.sells}）・勝率 ${ana.winRate == null ? "—（尚無賣出）" : fmt(ana.winRate, 0) + "%"}` +
    `・買進平均漲幅 ${isNum(ana.buyChg) ? signed(ana.buyChg, 1) + "%" : "—"}・賣出平均漲幅 ${isNum(ana.sellChg) ? signed(ana.sellChg, 1) + "%" : "—"}` +
    `・平均持有 ${isNum(ana.holdDays) ? fmt(ana.holdDays, 1) + " 天" : "—"}・最大單檔集中 ${fmt(ana.maxWeight, 0)}%・累計費稅 ${paperMoney(ana.fees)} 元</p>
    <ul class="paper-advice">${ana.advice.map(a => `<li>${esc(a)}</li>`).join("")}</ul>
  </div>`;
  const boardHtml = `
  <div class="panel"><h3>同學獲利排行榜 <span class="hint">${si.settled ? "已結算定版" : "即時排名，課程結束後一個月結算"}</span></h3>
    ${PAPER_BOARD == null ? `<p class="hint">排行榜讀取失敗（Firestore 規則未發布 paperBoard 時會如此），發布新版規則後自動恢復。</p>`
      : PAPER_BOARD.length ? `<div class="table-wrap"><table><thead><tr><th>名次</th><th>同學</th><th>總資產</th><th>獲利</th><th>報酬率</th><th>已實現</th><th>交易次數</th><th>下單分析</th></tr></thead><tbody>${boardRows}</tbody></table></div>`
      : `<p class="hint">尚無同學上榜，交易後自動上榜。</p>`}
  </div>`;
  const tradesHtml = `
  <div class="panel" id="paper-trades"><h3>證券-成交回報（成交歷史查詢）</h3>
    <div class="paper-hist-ctl">
      <div class="paper-hist-ranges">${[["today","今日"],["week","近一週"],["month","近一個月"],["all","全部"],["custom","自訂區間"]].map(([v,l]) =>
        `<button type="button" class="btn-ghost small ${PAPER_HIST.range === v ? "active" : ""}" data-paper-hist-range="${v}">${l}</button>`).join("")}</div>
      <label>起 <input type="date" id="paper-hist-from" value="${esc(PAPER_HIST.from)}"></label>
      <label>訖 <input type="date" id="paper-hist-to" value="${esc(PAPER_HIST.to)}"></label>
      <input type="search" id="paper-hist-q" placeholder="股票代號/名稱/備注關鍵字" value="${esc(PAPER_HIST.q)}" autocomplete="off">
      <select id="paper-hist-side" aria-label="買賣別">
        <option value="all" ${PAPER_HIST.side === "all" ? "selected" : ""}>買賣全部</option>
        <option value="buy" ${PAPER_HIST.side === "buy" ? "selected" : ""}>只看買進</option>
        <option value="sell" ${PAPER_HIST.side === "sell" ? "selected" : ""}>只看賣出</option>
      </select>
      <select id="paper-hist-sort" aria-label="排序">
        <option value="desc" ${PAPER_HIST.sort === "desc" ? "selected" : ""}>新到舊</option>
        <option value="asc" ${PAPER_HIST.sort === "asc" ? "selected" : ""}>舊到新</option>
      </select>
    </div>
    <div id="paper-hist-results">${paperHistResultsHtml()}</div>
    <p class="hint">成交紀錄保留最近 2,000 筆並跨裝置同步；下單時填的備注會帶入成交紀錄，也可在此逐筆新增/編輯。模擬練習：以站內即時價（盤中約 5 分鐘更新）或收盤價成交，非即時撮合；T+2 交割依證交所交割日曆（跳過週末與國定假日，春節前僅辦交割日計入）；不含當沖稅率、借券與融資融券。非投資建議。</p>
  </div>`;
  // hf：模擬交易點下去全部彈出視窗（Chia 16:04），主頁只留選單與帳戶摘要
  const ipoHtml = `<div class="panel"><h3>股票申購</h3>
    <p class="hint">股票申購：模擬帳戶不提供申購（無申購款扣繳與抽籤），不編造申購結果；請用證券下單練習買賣。</p>
    <button type="button" class="btn-ghost" data-paper-goto="order">前往證券下單</button></div>`;
  const daytradeHtml = `<div class="panel"><h3>證券-信用當沖</h3>
    <p class="hint">證券-信用當沖：模擬帳戶為現股帳戶，不含融資融券；下方成交回報可查今日同股買賣（現股當沖試算以成交紀錄為準）。</p></div>` + tradesHtml;
  const sheetTitles = {order: {order: "證券下單", odd: "零股下單", flash: "證券閃電下單"}[PAPER_MENU] || "證券下單",
    ipo: "股票申購", orders: "證券-委託回報", trades: "證券-成交回報",
    inventory: PAPER_MENU === "unreal" ? "證券-未實現損益查詢" : "證券-庫存查詢",
    daytrade: "證券-信用當沖", analysis: "我的下單分析", board: "同學獲利排行榜"};
  const sheetBodies = {order: orderHtml, ipo: ipoHtml, orders: ordersHtml, trades: tradesHtml,
    inventory: inventoryHtml, daytrade: daytradeHtml, analysis: analysisHtml, board: boardHtml};
  const sheetHtml = PAPER_MODAL && sheetBodies[PAPER_MODAL] ? `
  <div class="paper-sheet-mask" id="paper-sheet-mask">
    <div class="paper-sheet" role="dialog" aria-modal="true" aria-label="${esc(sheetTitles[PAPER_MODAL] || "模擬交易")}">
      <div class="paper-sheet-head"><button type="button" class="paper-sheet-back" id="paper-sheet-close" aria-label="關閉">‹ 返回</button>
        <span class="paper-sheet-title">${esc(sheetTitles[PAPER_MODAL] || "模擬交易")}</span>
        <button type="button" class="paper-sheet-x" id="paper-sheet-x" aria-label="關閉">✕</button></div>
      <div class="paper-sheet-body" data-paper-sheet-view="${esc(PAPER_MODAL)}">${sheetBodies[PAPER_MODAL]}</div>
    </div>
  </div>` : "";
  box.innerHTML = menuHtml + summaryHtml + sheetHtml + summaryModalHtml;
  document.body.classList.toggle("paper-modal-open", !!sheetHtml);
  const sheetBody = box.querySelector(".paper-sheet-body");
  if (sheetBody && prevSheetView === PAPER_MODAL && prevSheetScroll > 0)
    sheetBody.scrollTop = prevSheetScroll;
  bindPaper();
}
function bindPaper() {
  $$("[data-paper-menu]").forEach(b => b.onclick = () => {
    PAPER_MENU = b.dataset.paperMenu;
    if (PAPER_MENU === "order") { PAPER_FORM.session = "regular"; PAPER_FORM.unit = "lot"; }
    if (PAPER_MENU === "odd") { PAPER_FORM.session = "odd"; PAPER_FORM.unit = "odd"; PAPER_FORM.type = "limit"; PAPER_FORM.tif = "ROD"; }
    if (PAPER_MENU === "flash") { PAPER_FORM.session = "regular"; PAPER_FORM.unit = "lot"; PAPER_FORM.type = "market"; PAPER_FORM.tif = "IOC"; }
    PAPER_MODAL = {order:"order", odd:"order", flash:"order", ipo:"ipo", orders:"orders",
      trades:"trades", daytrade:"daytrade", inventory:"inventory", unreal:"inventory",
      analysis:"analysis", board:"board"}[PAPER_MENU] || null;
    PAPER_TAB = {order:"order", orders:"orders", trades:"trades", inventory:"inventory"}[PAPER_MODAL] || PAPER_TAB;
    renderPaper();
  });
  const closeSheet = () => { PAPER_MODAL = null; PAPER_SUMMARY_OPEN = false; renderPaper(); };
  const sheetClose = $("#paper-sheet-close"); if (sheetClose) sheetClose.onclick = closeSheet;
  const sheetX = $("#paper-sheet-x"); if (sheetX) sheetX.onclick = closeSheet;
  const sheetMask = $("#paper-sheet-mask");
  if (sheetMask) sheetMask.onclick = e => { if (e.target === sheetMask) closeSheet(); };
  $$("[data-paper-goto]").forEach(b => b.onclick = () => {
    PAPER_MENU = b.dataset.paperGoto; PAPER_MODAL = "order"; PAPER_TAB = "order"; renderPaper();
  });
  const rq = $("#paper-requery");
  if (rq) rq.onclick = () => refreshLiveQuotes(true).finally(() => renderPaper());
  const st = $("#paper-summary-toggle");
  if (st) st.onclick = () => { PAPER_SUMMARY_OPEN = true; renderPaper(); };
  const sok = $("#paper-summary-ok");
  if (sok) sok.onclick = () => { PAPER_SUMMARY_OPEN = false; renderPaper(); };
  const smask = $("#paper-summary-mask");
  if (smask) smask.onclick = e => {
    if (e.target === smask) { PAPER_SUMMARY_OPEN = false; renderPaper(); }
  };
  $$("[data-paper-trial]").forEach(b => b.onclick = () => {
    const pos = PAPER.positions[b.dataset.paperTrial]; if (!pos) return;
    const s = paperStock(b.dataset.paperTrial);
    const v = Number(prompt(`試算損益：${s ? s.name : b.dataset.paperTrial} 假設賣出價（元）`, paperPrice(s) || ""));
    if (!(v > 0)) return;
    const amt = v * pos.shares, fee = paperFee(amt, pos.shares % 1000 !== 0);
    const tax = s ? Math.floor(amt * paperTaxRate(s)) : 0;
    alert(`試算損益：帳面收入 ${fmtInt(amt - fee - tax)} 元，損益 ${fmtInt(amt - fee - tax - pos.costAmt)} 元（手續費 ${fmtInt(fee)}、證交稅 ${fmtInt(tax)}，僅供參考）。`);
  });
  const codeInp = $("#paper-code");
  if (codeInp) codeInp.addEventListener("input", () => { PAPER_FORM.code = codeInp.value.trim(); });
  if (codeInp) codeInp.addEventListener("change", () => {
    const v = codeInp.value.trim();
    const hit = paperStock(v) || STOCKS.find(x => x.name === v) ||
      STOCKS.find(x => x.name.includes(v) && v.length >= 2);
    PAPER_FORM.code = hit ? hit.code : v;
    if (hit && PAPER_FORM.priceCode !== hit.code) {
      // ho：換商品不可殘留上一檔價格（舊價7.37帶到74.5的股票會少一位）
      PAPER_FORM.price = PAPER_FORM.type === "limit" ? (paperPrice(hit) || "") : "";
      PAPER_FORM.priceCode = hit.code; PAPER_FORM.priceEdited = false;
    }
    renderPaper();
  });
  const qtyInp = $("#paper-qty");
  if (qtyInp) qtyInp.addEventListener("input", () => {
    PAPER_FORM.qty = Math.max(0, Math.floor(Number(qtyInp.value) || 0));
    const est = $("#paper-est"); if (est) est.innerHTML = paperEstHtml();
  });
  if (qtyInp) qtyInp.addEventListener("change", () => {
    PAPER_FORM.qty = Math.max(0, Math.floor(Number(qtyInp.value) || 0)); renderPaper();
  });
  const priceInp = $("#paper-price");
  if (priceInp) priceInp.addEventListener("input", () => {
    PAPER_FORM.price = priceInp.value; PAPER_FORM.priceCode = PAPER_FORM.code;
    PAPER_FORM.priceEdited = true; // hw：手改過的價格不被即時價覆寫
    const est = $("#paper-est"); if (est) est.innerHTML = paperEstHtml();
  });
  if (priceInp) priceInp.addEventListener("change", () => {
    PAPER_FORM.price = priceInp.value;
    if (Number(priceInp.value) > 0) PAPER_FORM.type = "limit";
    renderPaper();
  });
  const noteInp = $("#paper-note");
  if (noteInp) noteInp.addEventListener("input", () => { PAPER_FORM.note = noteInp.value; });
  // hy 成交歷史查詢控制：改條件只更新結果區（搜尋輸入不失焦）
  const histRefresh = () => { const r = $("#paper-hist-results");
    if (r) { r.innerHTML = paperHistResultsHtml(); bindPaperHistResults(); } };
  $$("[data-paper-hist-range]").forEach(b => b.onclick = () => {
    PAPER_HIST.range = b.dataset.paperHistRange; renderPaper(); });
  const histFrom = $("#paper-hist-from"), histTo = $("#paper-hist-to");
  if (histFrom) histFrom.addEventListener("change", () => {
    PAPER_HIST.from = histFrom.value; PAPER_HIST.range = "custom"; renderPaper(); });
  if (histTo) histTo.addEventListener("change", () => {
    PAPER_HIST.to = histTo.value; PAPER_HIST.range = "custom"; renderPaper(); });
  const histQ = $("#paper-hist-q");
  if (histQ) histQ.addEventListener("input", () => { PAPER_HIST.q = histQ.value; histRefresh(); });
  const histSide = $("#paper-hist-side");
  if (histSide) histSide.addEventListener("change", () => { PAPER_HIST.side = histSide.value; histRefresh(); });
  const histSort = $("#paper-hist-sort");
  if (histSort) histSort.addEventListener("change", () => { PAPER_HIST.sort = histSort.value; histRefresh(); });
  bindPaperHistResults();
  // he 台新下單畫面：頁籤/設定/搜尋/種類/取價/加減鈕/取消
  $$("[data-paper-tab]").forEach(b => b.onclick = () => {
    PAPER_TAB = b.dataset.paperTab;
    PAPER_MODAL = PAPER_TAB; // 頁籤切換彈窗內容，不捲頁
    if (PAPER_TAB === "order" && !["order","odd","flash"].includes(PAPER_MENU)) PAPER_MENU = "order";
    if (PAPER_TAB === "orders") PAPER_MENU = "orders";
    if (PAPER_TAB === "trades") PAPER_MENU = "trades";
    if (PAPER_TAB === "inventory") PAPER_MENU = "inventory";
    renderPaper();
  });
  const setBtn = $("#paper-setting");
  if (setBtn) setBtn.onclick = () => { PAPER_SET_OPEN = !PAPER_SET_OPEN; renderPaper(); };
  const setConfirm = $("#paper-set-confirm");
  if (setConfirm) setConfirm.onchange = () => { PAPER_FORM.confirm = setConfirm.checked; };
  const searchBtn = $("#paper-search");
  if (searchBtn) searchBtn.onclick = () => {
    const inp = $("#paper-code"); if (!inp) return;
    inp.dispatchEvent(new Event("change"));
  };
  $$("[data-paper-kind]").forEach(b => b.onclick = () => {
    PAPER_FORM.kind = b.dataset.paperKind; renderPaper();
  });
  const take = $("#paper-take");
  if (take) take.onchange = () => {
    const s = paperStock(PAPER_FORM.code), msg = $("#paper-msg");
    const failTake = txt => { if (msg) { msg.textContent = txt; msg.className = "hint down"; } take.value = ""; };
    if (!s) return failTake("請先選擇商品再取價。");
    const prev = livePrevCloseOf(s); let v = null;
    if (take.value === "now") v = paperPrice(s);
    else if (take.value === "prev") v = isNum(prev) && prev > 0 ? prev : null;
    else if (take.value === "up" && isNum(prev) && prev > 0)
      v = Math.floor(prev * 1.1 / paperTick(prev * 1.1)) * paperTick(prev * 1.1);
    else if (take.value === "down" && isNum(prev) && prev > 0)
      v = Math.ceil(prev * 0.9 / paperTick(prev * 0.9)) * paperTick(prev * 0.9);
    if (!isNum(v) || !(v > 0)) return failTake("目前無此價格資料，未帶入（不亂填）。");
    PAPER_FORM.type = "limit";
    PAPER_FORM.price = Math.round(v * 100) / 100; PAPER_FORM.priceCode = PAPER_FORM.code;
    PAPER_FORM.priceEdited = true;
    renderPaper();
  };
  $$("[data-paper-qty-step]").forEach(b => b.onclick = () => {
    const cur = Math.floor(Number(PAPER_FORM.qty) || 0);
    PAPER_FORM.qty = Math.max(1, cur + Number(b.dataset.paperQtyStep));
    renderPaper();
  });
  $$("[data-paper-price-step]").forEach(b => b.onclick = () => {
    const s = paperStock(PAPER_FORM.code);
    let cur = Number(PAPER_FORM.price);
    if (!(cur > 0)) cur = s ? paperPrice(s) : null;
    if (!isNum(cur) || !(cur > 0)) {
      const msg = $("#paper-msg");
      if (msg) { msg.textContent = "請先選擇商品或輸入價格，再用加減鈕調整。"; msg.className = "hint down"; }
      return;
    }
    const tick = paperTick(cur);
    cur = Math.round((cur + Number(b.dataset.paperPriceStep) * tick) * 100) / 100;
    if (!(cur > 0)) return;
    PAPER_FORM.type = "limit"; PAPER_FORM.price = cur; PAPER_FORM.priceCode = PAPER_FORM.code;
    PAPER_FORM.priceEdited = true; renderPaper();
  });
  const cancelForm = $("#paper-cancel-form");
  if (cancelForm) cancelForm.onclick = () => {
    const keepConfirm = PAPER_FORM.confirm;
    PAPER_FORM = {code: "", side: "buy", unit: "lot", qty: 1, type: "limit",
      price: "", priceCode: "", tif: "ROD", session: "regular", kind: "cash", confirm: keepConfirm};
    PAPER_TAB = "order"; renderPaper();
  };
  $$("[data-paper-side]").forEach(b => b.onclick = () => { PAPER_FORM.side = b.dataset.paperSide; renderPaper(); });
  $$("[data-paper-unit]").forEach(b => b.onclick = () => { PAPER_FORM.unit = b.dataset.paperUnit; renderPaper(); });
  $$("[data-paper-type]").forEach(b => b.onclick = () => {
    PAPER_FORM.type = b.dataset.paperType;
    const s = paperStock(PAPER_FORM.code);
    if (PAPER_FORM.type === "limit" && s && PAPER_FORM.priceCode !== s.code) {
      PAPER_FORM.price = paperPrice(s) || ""; PAPER_FORM.priceCode = s.code;
      PAPER_FORM.priceEdited = false;
    }
    renderPaper();
  });
  const sub = $("#paper-submit"); if (sub) sub.onclick = paperSubmitOrder;
  const prf = $("#paper-refresh");
  if (prf) prf.onclick = () => { prf.disabled = true; prf.textContent = "更新中…";
    refreshLiveQuotes(true).finally(() => { const b = $("#paper-refresh");
      if (b) { b.disabled = false; b.textContent = "立即更新價格"; } }); };
  const rst = $("#paper-reset");
  if (rst) rst.onclick = () => {
    if (!confirm("重置模擬帳戶？持股、委託、交易紀錄全部清除，回到 100 萬虛擬資金。")) return;
    PAPER = paperFresh(); savePaper(); paperPublishBoard(true); renderPaper();
  };
  $$("[data-paper-session]").forEach(b => b.onclick = () => {
    PAPER_FORM.session = b.dataset.paperSession;
    PAPER_FORM.unit = (PAPER_FORM.session === "regular" || PAPER_FORM.session === "fixed") ? "lot" : "odd";
    if (PAPER_FORM.session !== "regular") { PAPER_FORM.type = "limit"; PAPER_FORM.tif = "ROD"; }
    renderPaper();
  });
  $$("[data-paper-tif]").forEach(b => b.onclick = () => { PAPER_FORM.tif = b.dataset.paperTif; renderPaper(); });
  $$("[data-paper-cancel]").forEach(b => b.onclick = () => {
    const o = PAPER.orders.find(x => String(x.id) === b.dataset.paperCancel);
    if (!o || !confirm(`刪單：${o.name} ${fmtInt(o.shares)} 股？`)) return;
    PAPER.orders = PAPER.orders.filter(x => x !== o);
    paperOrderLog({status: "已刪單", side: o.side, code: o.code, name: o.name,
      shares: o.shares, price: o.price, tif: o.tif || "ROD", session: o.session});
    savePaper(); renderPaper();
  });
  const ca = $("#paper-cancel-all");
  if (ca) ca.onclick = () => {
    if (!confirm("全部刪單？")) return;
    PAPER.orders.forEach(o => paperOrderLog({status: "已刪單", side: o.side, code: o.code,
      name: o.name, shares: o.shares, price: o.price, tif: o.tif || "ROD", session: o.session}));
    PAPER.orders = []; savePaper(); renderPaper();
  };
  $$("[data-paper-reprice]").forEach(b => b.onclick = () => {
    const o = PAPER.orders.find(x => String(x.id) === b.dataset.paperReprice); if (!o) return;
    const v = Number(prompt(`改價：${o.name} 原委託價 ${fmt(o.price)} 元，新價格（須符合跳動單位）`, o.price));
    if (!(v > 0)) return;
    const tick = paperTick(v);
    if (Math.abs(v / tick - Math.round(v / tick)) > 1e-6) return alert(`價格須符合跳動單位 ${tick} 元。`);
    const outText = paperLimitOutText(paperStock(o.code), v);
    if (outText) return alert(outText + "。");
    o.price = v; o.at = Date.now();
    paperOrderLog({status: "已改價", side: o.side, code: o.code, name: o.name,
      shares: o.shares, price: v, tif: o.tif || "ROD", session: o.session});
    savePaper(); renderPaper();
  });
  $$("[data-paper-reduce]").forEach(b => b.onclick = () => {
    const o = PAPER.orders.find(x => String(x.id) === b.dataset.paperReduce); if (!o) return;
    const v = Math.floor(Number(prompt(`減量：${o.name} 原 ${fmtInt(o.shares)} 股，改為多少股（只能減少）`, o.shares)));
    if (!(v > 0 && v < o.shares)) return alert("只能減量，且至少保留 1 股；要全刪請用刪單。");
    if (!o.odd && v % 1000 !== 0) return alert("整股減量須以張（1,000 股）為單位。");
    o.shares = v;
    paperOrderLog({status: "已減量", side: o.side, code: o.code, name: o.name,
      shares: v, price: o.price, tif: o.tif || "ROD", session: o.session});
    savePaper(); renderPaper();
  });
  $$("[data-paper-sell]").forEach(b => b.onclick = () => {
    const pos = PAPER.positions[b.dataset.paperSell];
    PAPER_FORM = {code: b.dataset.paperSell, side: "sell",
      unit: pos && pos.shares % 1000 === 0 ? "lot" : "odd",
      qty: pos ? (pos.shares % 1000 === 0 ? pos.shares / 1000 : pos.shares) : 1,
      type: "market", price: "", priceCode: b.dataset.paperSell, tif: "ROD", session: "regular", kind: "cash",
      confirm: PAPER_FORM.confirm};
    PAPER_MENU = "order"; PAPER_TAB = "order"; PAPER_MODAL = "order";
    PAPER_SUMMARY_OPEN = false;
    renderPaper();
  });
  $$("[data-paper-open]").forEach(b => b.onclick = () => {
    PAPER_MODAL = null; PAPER_SUMMARY_OPEN = false;
    document.body.classList.remove("paper-modal-open");
    openStock(b.dataset.paperOpen);
  });
  const saveEnd = $("#paper-save-end");
  if (saveEnd) saveEnd.onclick = async () => {
    const v = $("#paper-course-end").value;
    if (!db) return;
    try {
      await db.collection("config").doc("paperSettings").set(
        {courseEnd: v, updatedAtMs: Date.now()}, {merge: true});
      PAPER_SETTINGS = {courseEnd: v}; renderPaper();
      alert(v ? "已設定課程結束日，結算日為結束後一個月。" : "已清除課程結束日。");
    } catch (e) { alert("設定失敗（Firestore 規則未發布 paperSettings 時會如此）。"); }
  };
}
async function loadPaper() {
  await paperLoadSettings();
  paperPublishBoard(false);
  await paperLoadBoard();
  if (currentView === "paper") renderPaper();
}
function paperGoOrder(code) {
  PAPER_FORM.code = code; PAPER_FORM.side = "buy";
  if (PAPER_FORM.priceCode !== code) { // ho：個股頁入口換股不殘留上一檔價格
    const s = paperStock(code);
    PAPER_FORM.price = PAPER_FORM.type === "limit" && s ? (paperPrice(s) || "") : "";
    PAPER_FORM.priceCode = code;
  }
  PAPER_MENU = "order"; PAPER_TAB = "order"; PAPER_MODAL = "order";
  showView("paper");
}

/* ================= 現有庫存 =================
   彙總自選股「我的持股試算」已輸入張數/股數與成本價的股票（localStorage
   tidebot-holdings，沿用既有機制）。昨日市值以昨日收盤價計算；近30日
   市值曲線以目前持股回推歷史收盤價（假設持股不變，不含配息/手續費）。 */
function inventoryRows() {
  return Object.entries(HOLDINGS).map(([code, h]) => {
    const s = STOCKS.find(x => x.code === code);
    const shares = (Number(h && h.lots) || 0) * 1000 + (Number(h && h.shares) || 0);
    const cost = Number(h && h.cost) || 0;
    if (!s || !shares || !cost || !isNum(livePriceOf(s))) return null;
    const tc = tradeCosts(s, shares, cost, livePriceOf(s));
    return {s, shares, cost, costAmt: tc.costAmt, value: tc.value,
      sellCost: tc.sellFee + tc.tax, tc};
  }).filter(Boolean).sort((a, b) => b.value - a.value);
}
/* 持股佔比甜甜圈圖（Chia 截圖：前4大＋其他）：以市值占比排序，
   圖例列名稱與百分比（一位小數）；即時價刷新時同步重算 */
const INV_PIE_COLORS = ["#38bdf8", "#f59e0b", "#f43f5e", "#f5e6d3", "#9ca3af"];
function invPieHtml(items) {
  const sorted = items.filter(x => isNum(x.value) && x.value > 0)
    .sort((a, b) => b.value - a.value);
  const tot = sorted.reduce((t, x) => t + x.value, 0);
  if (!tot) return "";
  const parts = sorted.slice(0, 4).map(x => ({name: x.name, value: x.value}));
  const rest = sorted.slice(4).reduce((t, x) => t + x.value, 0);
  if (rest > 0) parts.push({name: "其他", value: rest});
  const R = 70, C = 2 * Math.PI * R;
  let acc = 0;
  const segs = parts.map((x, i) => {
    const frac = x.value / tot;
    const seg = `<circle cx="90" cy="90" r="${R}" fill="none" stroke="${INV_PIE_COLORS[i]}"
      stroke-width="34" stroke-dasharray="${(frac * C).toFixed(2)} ${C.toFixed(2)}"
      stroke-dashoffset="${(-acc * C).toFixed(2)}" transform="rotate(-90 90 90)"/>`;
    acc += frac;
    return seg;
  }).join("");
  const legend = parts.map((x, i) =>
    `<div class="inv-pie-row"><span class="inv-pie-swatch" style="background:${INV_PIE_COLORS[i]}"></span>
     <span class="inv-pie-name">${esc(x.name)}</span>
     <span class="inv-pie-pct">${fmt(x.value / tot * 100, 1)}%</span></div>`).join("");
  return `<div class="inv-pie-wrap">
    <svg class="inv-pie-svg" viewBox="0 0 180 180" role="img" aria-label="持股佔比">${segs}
      <text x="90" y="90" text-anchor="middle" dominant-baseline="middle"
        class="inv-pie-center">持股佔比</text></svg>
    <div class="inv-pie-legend">${legend}</div></div>`;
}
/* 持股總風險（Beta）：個股近250個交易日日報酬對加權指數日報酬迴歸
   beta=cov(個股,大盤)/var(大盤)；組合beta=市值權重加權。組合年化波動
   以目前權重回推每日組合報酬（假設每日再平衡、持股不變）標準差×√252。
   收盤價未還原權息，為估算；歷史不足60日不算、不編造。 */
const INV_BETA_CACHE = {};
function invBetaOf(code, idxRet) {
  // 快取鍵含 K 線最後日期：資料刷新換了 KLINE 後不能沿用舊 Beta/舊空值
  const cacheKey = code + "|" + (((KLINE && KLINE.dates) || []).at(-1) || "");
  if (cacheKey in INV_BETA_CACHE) return INV_BETA_CACHE[cacheKey];
  const dates = (KLINE && KLINE.dates) || [];
  const arr = (KLINE && KLINE.series && KLINE.series[code]) || [];
  const xs = [], ys = [];
  for (let i = 1; i < dates.length; i++) {
    const ir = idxRet.get(dates[i]);
    const c0 = arr[i-1] && arr[i-1][3], c1 = arr[i] && arr[i][3];
    if (!isNum(ir) || !isNum(c0) || !isNum(c1) || c0 <= 0) continue;
    xs.push(ir); ys.push(c1 / c0 - 1);
  }
  const x = xs.slice(-250), y = ys.slice(-250);
  let out = null;
  if (x.length >= 60) {
    const mx = x.reduce((a,b)=>a+b,0)/x.length, my = y.reduce((a,b)=>a+b,0)/y.length;
    let cov = 0, varx = 0, vary = 0;
    for (let i = 0; i < x.length; i++) { cov += (x[i]-mx)*(y[i]-my); varx += (x[i]-mx)**2; vary += (y[i]-my)**2; }
    if (varx > 0) out = {beta: cov/varx, vol: Math.sqrt(vary/(x.length-1))*Math.sqrt(252)*100,
      obs: x.length, rets: new Map(dates.slice(1).map((d,i)=>[d, null]))};
    if (out) { // 每日報酬對照表（組合波動用），只留近250筆
      out.rets = new Map();
      const allD = [], allR = [];
      for (let i = 1; i < dates.length; i++) {
        const c0 = arr[i-1] && arr[i-1][3], c1 = arr[i] && arr[i][3];
        if (isNum(c0) && isNum(c1) && c0 > 0) { allD.push(dates[i]); allR.push(c1/c0-1); }
      }
      allD.slice(-250).forEach((d,i,aa)=>out.rets.set(d, allR.slice(-250)[i]));
    }
  }
  INV_BETA_CACHE[cacheKey] = out;
  return out;
}
function invRiskStats(items) {
  const tot = items.reduce((a,x)=>a+(x.value||0),0);
  if (!tot || !KLINE || !MARKET) return null;
  const series = ((MARKET.taiexSeries)||[]).filter(p=>p && p.date && isNum(p.close) &&
    (!META.dataDate || p.date <= META.dataDate));
  if (series.length < 61) return null;
  const idxRet = new Map(), idxRets = [];
  for (let i = 1; i < series.length; i++) {
    const r = series[i].close/series[i-1].close - 1;
    idxRet.set(series[i].date, r); idxRets.push(r);
  }
  const idxWin = idxRets.slice(-250);
  const mi = idxWin.reduce((a,b)=>a+b,0)/idxWin.length;
  const idxVol = Math.sqrt(idxWin.reduce((a,b)=>a+(b-mi)**2,0)/(idxWin.length-1))*Math.sqrt(252)*100;
  const rows = items.map(x=>{
    const b = invBetaOf(x.code, idxRet);
    if (b) return {...x, weight: x.value/tot, beta: b.beta, vol: b.vol,
      obs: b.obs, rets: b.rets, est: false};
    // 槓桿/反向 ETF 多數不在 K 線歷史檔：只有追蹤台股指數（台灣50/臺灣加權）
    // 的才能以每日倍數推估對加權指數的 Beta；美債/美股/黃金/原油等
    // 槓桿 ETF 的標的不是台股，不能把 Beta 編成 2 或 -1，不納入計算。
    const twIndex = /台灣50|臺灣加權|台灣加權/.test(x.name || "");
    const mult = twIndex && /L$/.test(x.code) ? 2
      : twIndex && /R$/.test(x.code) ? -1 : null;
    if (mult === null) return {...x, weight: x.value/tot, beta: null, vol: null,
      obs: 0, rets: null, est: false};
    const rets = new Map([...idxRet].slice(-250).map(([d,r])=>[d, mult*r]));
    return {...x, weight: x.value/tot, beta: mult, vol: Math.abs(mult)*idxVol,
      obs: 0, rets, est: true};
  });
  const covered = rows.filter(r=>isNum(r.beta));
  const covW = covered.reduce((a,r)=>a+r.weight,0);
  if (!covered.length || covW <= 0) return {rows, coverage:0, idxVol, obs: idxWin.length,
    from: series[Math.max(0,series.length-idxWin.length-1)].date, to: series.at(-1).date};
  const beta = covered.reduce((a,r)=>a+r.weight*r.beta,0)/covW;
  // 貢獻＝佔比×Beta（對整體市值的實際貢獻），不做涵蓋正規化，
  // 否則佔 50% 的持股會顯示貢獻 0.97、比佔比還大
  covered.forEach(r=>r.contrib = r.weight*r.beta);
  // 組合每日報酬（目前權重、涵蓋持股正規化）→ 年化波動
  const portRets = [];
  for (const d of [...idxRet.keys()].slice(-250)) {
    let pr = 0, ok = true;
    for (const r of covered) {
      const rr = r.rets && r.rets.get(d);
      if (!isNum(rr)) { ok = false; break; }
      pr += r.weight/covW*rr;
    }
    if (ok) portRets.push(pr);
  }
  let portVol = null;
  if (portRets.length >= 60) {
    const mp = portRets.reduce((a,b)=>a+b,0)/portRets.length;
    portVol = Math.sqrt(portRets.reduce((a,b)=>a+(b-mp)**2,0)/(portRets.length-1))*Math.sqrt(252)*100;
  }
  const sorted = [...rows].sort((a,b)=>b.weight-a.weight);
  const hhi = rows.reduce((a,r)=>a+r.weight*r.weight,0);
  const obsMin = Math.min(...covered.filter(r=>r.obs>0).map(r=>r.obs), idxWin.length);
  return {rows, beta, portVol, idxVol, coverage: covW*100, covW, obs: idxWin.length, obsMin,
    from: series[Math.max(0,series.length-idxWin.length-1)].date, to: series.at(-1).date,
    top1: sorted[0], top4w: sorted.slice(0,4).reduce((a,r)=>a+r.weight,0)*100,
    effN: hhi ? 1/hhi : null, totValue: tot};
}
function invRiskHtml(items) {
  const st = invRiskStats(items);
  if (!st) return `<p class="hint">歷史資料不足，暫時無法計算 Beta（需至少 60 個交易日）。</p>`;
  const money = v => Math.round(v).toLocaleString("zh-TW");
  if (!isNum(st.beta)) return `<p class="hint">持股不在歷史價格檔或歷史不足 60 個交易日（多數 ETF 尚未納入歷史檔），暫時無法計算 Beta，不以估計值代替。</p>`;
  const b = st.beta;
  const level = b < 0 ? "與大盤反向" : b >= 1.3 ? "明顯比大盤更會晃" : b >= 1.1 ? "比大盤略為積極"
    : b >= 0.9 ? "跟大盤差不多" : b >= 0.6 ? "比大盤穩一些" : "明顯比大盤穩";
  const card = (label, value, sub) => `<div class="card"><div class="label">${label}</div>
    <div class="value">${value}</div><div class="sub">${sub||""}</div></div>`;
  // 情境金額只算涵蓋部分市值（涵蓋率<100% 時不能拿全市值乘涵蓋 Beta），
  // 符號照實際方向：負 Beta 時大盤跌反而是賺，不能一律顯示「−」
  const scen = mv => st.totValue * (st.covW ?? 1) * b * mv;
  const scenTxt = mv => { const v = scen(mv);
    return "約 " + (v >= 0 ? "+" : "−") + money(Math.abs(v)) + " 元"; };
  const covNote = st.coverage < 99.95 ? `・僅涵蓋市值 ${fmt(st.coverage,1)}% 推估` : "";
  const advice = [];
  advice.push(`${st.coverage < 99.95 ? "涵蓋部分" : ""}組合 Beta ${fmt(b)}，${level}：大盤漲跌 1%，${st.coverage < 99.95 ? "已涵蓋的持股" : "持股"}大約跟著${b>=0?"同方向":"反方向"}動 ${fmt(Math.abs(b))}% 左右。`);
  if (isNum(st.portVol) && isNum(st.idxVol))
    advice.push(st.portVol > st.idxVol * 1.15
      ? `年化波動 ${fmt(st.portVol,1)}%，比大盤 ${fmt(st.idxVol,1)}% 高，帳面起伏會比大盤大，心臟要比較大顆。`
      : st.portVol < st.idxVol * 0.85
      ? `年化波動 ${fmt(st.portVol,1)}%，低於大盤 ${fmt(st.idxVol,1)}%，整體相對平穩。`
      : `年化波動 ${fmt(st.portVol,1)}%，與大盤 ${fmt(st.idxVol,1)}% 接近。`);
  if (st.top1 && st.top1.weight >= 0.2)
    advice.push(`最大持股「${esc(st.top1.name)}」佔 ${fmt(st.top1.weight*100,1)}%，單一檔就牽動兩成以上市值，建議留意它的消息與停損紀律，避免一檔出事整體受傷。`);
  else if (st.top4w >= 60)
    advice.push(`前 4 大持股合計佔 ${fmt(st.top4w,1)}%，集中度偏高，建議新資金優先補不同產業或分散檔數。`);
  else
    advice.push(`前 4 大持股合計佔 ${fmt(st.top4w,1)}%，等效分散約 ${fmt(st.effN,1)} 檔，集中度尚可。`);
  const hi = [...st.rows].filter(r=>isNum(r.contrib)).sort((a,b2)=>Math.abs(b2.contrib)-Math.abs(a.contrib))[0];
  if (hi && Math.abs(hi.contrib) >= 0.25)
    advice.push(`風險貢獻最大的是「${esc(hi.name)}」（Beta ${fmt(hi.beta)}、佔 ${fmt(hi.weight*100,1)}%，貢獻組合 Beta ${fmt(hi.contrib)}），想降風險先從這一檔的比重下手最有效。`);
  const lev = st.rows.filter(r=>/[LR]$/.test(r.code || ""));
  if (lev.length)
    advice.push(`持有槓桿/反向 ETF（${lev.map(r=>esc(r.name)).join("、")}），是每日倍數追蹤、不是長期倍數，盤整震盪時會有耗損，不適合放著不管。`);
  if (b < 0)
    advice.push(`整體與大盤反向：大盤上漲時持股反而容易下跌，這是避險/看空部位的特性，不要用「穩不穩」來看它。`);
  else if (b >= 1.2)
    advice.push(`整體偏積極：若近期大盤轉弱，跌幅可能放大，建議預留現金部位或降低高 Beta 持股比重，而不是在急跌時被迫賣。`);
  else if (b <= 0.7)
    advice.push(`整體偏保守：大盤大漲時可能跟不上，若目標是跟上大盤，可考慮適度提高股票型部位；若以守成為主，維持現況即可。`);
  const trs = [...st.rows].sort((a,b2)=>(Math.abs(b2.contrib||0)-Math.abs(a.contrib||0)) || b2.weight-a.weight)
    .map(r=>`<tr><td>${esc(r.name)}<span class="cell-sub">${esc(r.code)}</span></td>
      <td>${fmt(r.weight*100,1)}%</td>
      <td>${isNum(r.beta)?fmt(r.beta)+(r.est?"（推估）":""):"—"}</td>
      <td>${isNum(r.contrib)?fmt(r.contrib):"—"}</td>
      <td>${isNum(r.vol)?fmt(r.vol,1)+"%":"—"}</td></tr>`).join("");
  return `<div class="cards inv-summary-cards">
      ${card("組合 Beta", fmt(b), level)}
      ${card("持股年化波動", isNum(st.portVol)?fmt(st.portVol,1)+"%":"—",
        "大盤 " + fmt(st.idxVol,1) + "%" + covNote)}
      ${card("大盤跌 5% 情境", scenTxt(-0.05),
        "依 Beta 推估・市值 " + money(st.totValue) + " 元" + covNote)}
      ${card("大盤跌 10% 情境", scenTxt(-0.10),
        "前4大佔 " + fmt(st.top4w,1) + "%・等效 " + fmt(st.effN,1) + " 檔")}
    </div>
    <ul class="inv-risk-advice">${advice.map(a=>`<li>${a}</li>`).join("")}</ul>
    <div class="table-wrap"><table class="inv-risk-table">
      <thead><tr><th>持股</th><th>佔比</th><th>Beta</th><th>貢獻組合 Beta</th><th>年化波動</th></tr></thead>
      <tbody>${trs}</tbody></table></div>
    <p class="hint">算法：近 ${st.obs} 個交易日（${esc(st.from)}～${esc(st.to)}）個股日報酬對加權指數日報酬迴歸${isNum(st.obsMin) && st.obsMin < st.obs ? `（部分持股歷史較短，實際配對最少 ${st.obsMin} 個交易日）` : ""}，組合 Beta 以市值權重加權，涵蓋市值 ${fmt(st.coverage,1)}%${st.coverage<99.95?"（不在歷史價格檔或歷史不足的持股未納入，情境金額只算涵蓋部分）":""}，追蹤台股指數的槓桿/反向 ETF 無歷史序列者以每日倍數推估 Beta 並標示、其他標的槓桿 ETF 不推估；貢獻組合 Beta＝佔比×Beta；收盤價未還原權息、假設持股不變，為風險估算不是預測，建議僅供參考、非投資買賣建議。</p>`;
}
function prevCloseFromKline(code, beforeDate) {
  const dates = (KLINE && KLINE.dates) || [];
  const arr = (KLINE && KLINE.series && KLINE.series[code]) || [];
  const target = beforeDate || META.dataDate || dates.at(-1);
  for (let i = dates.length - 1; i >= 0; i--) {
    if (dates[i] < target && arr[i] && isNum(arr[i][3]))
      return {date: dates[i], close: arr[i][3]};
  }
  return null;
}
/* 庫存「今日損益」統一基準：彙總卡、明細合計、每日市值圖今日點共用同一套
   即時價與昨收，避免圖表用 K 線檔舊收盤快照、彙總用即時價而數字不同。
   昨收優先序：即時來源參考價（除權息日已調整）→ K 線前一交易日收盤（精確值）
   → 由收盤/漲跌幅反推。 */
/* 基準日與基準價必須同源：盤中即時價日期（q.date）已跨到新交易日、
   站上收盤資料還停在前一交易日（META.dataDate）時，今日損益是對
   META.dataDate 收盤比較，標籤就要寫 META.dataDate；舊版標籤固定取
   K 線中 dataDate 的前一筆（12/22 盤中寫成較 12/18），金額卻用即時
   參考價（12/21 收盤），日期與金額對不上。 */
function invPrevInfoOf(s) {
  const q = liveQuoteOf(s);
  if (q && META.dataDate && q.date > META.dataDate) {
    // 即時價是新交易日：基準＝最近收盤日。K 線日期若比 dataDate 新
    // （管線先更新 K 線）也納入候選，取 q.date 之前最近的交易日。
    const kPrev = prevCloseFromKline(s.code, q.date);
    const date = kPrev && kPrev.date > META.dataDate ? kPrev.date : META.dataDate;
    const close = isNum(q.prev) && q.prev > 0 ? q.prev
      : date === META.dataDate && isNum(s.close) ? s.close
      : kPrev ? kPrev.close : livePrevCloseOf(s);
    return {date, close: isNum(close) ? close : null};
  }
  // 無即時價或即時價與收盤資料同日：現價是 dataDate 收盤，
  // 基準＝dataDate 的前一交易日。
  const prev = prevCloseFromKline(s.code);
  if (q && isNum(q.prev) && q.prev > 0)
    return {date: prev ? prev.date : null, close: q.prev};
  if (prev) return prev;
  const close = livePrevCloseOf(s);
  return {date: null, close: isNum(close) ? close : null};
}
function invPrevCloseOf(s) { return invPrevInfoOf(s).close; }
function invTodayTotals(rows) {
  let value = 0, prevValue = 0, prevOk = true;
  for (const r of rows) {
    const price = livePriceOf(r.s);
    if (!isNum(price)) return null;
    value += r.shares * price;
    const prev = invPrevCloseOf(r.s);
    if (isNum(prev)) prevValue += r.shares * prev; else prevOk = false;
  }
  return {value, prevValue: prevOk ? prevValue : null,
    diff: prevOk ? value - prevValue : null,
    pct: prevOk && prevValue ? (value - prevValue) / prevValue * 100 : null};
}
/* 手動新增/編輯持股表單狀態（與自選股持股試算共用 tidebot-holdings） */
let invForm = {code: "", editing: ""};
/* 庫存明細橫式表排序：預設照截圖以股價漲跌幅由大到小，點表頭切換 */
let invSort = {key: "changePct", dir: -1};
function inventoryFormHtml() {
  const sel = invForm.code ? STOCKS.find(x => x.code === invForm.code) : null;
  const h = invForm.editing ? (HOLDINGS[invForm.editing] || {}) : {};
  return `<div class="panel"><h3>${invForm.editing ? "編輯持股" : "新增持股"}</h3>
    <div class="inv-form">
      <div class="inv-search-wrap">
        <label class="holding-field">代號／名稱
          <input id="inv-search" type="search" autocomplete="off"
            placeholder="輸入股號或名稱，例如2330或台積電"
            value="${sel ? esc(sel.code + " " + sel.name) : ""}"></label>
        <div id="inv-suggest" class="watch-suggest" hidden></div>
      </div>
      <label class="holding-field">張數
        <input id="inv-lots" type="number" min="0" step="1" inputmode="numeric"
          placeholder="0" value="${h.lots ?? ""}"></label>
      <label class="holding-field">股數（零股）
        <input id="inv-shares" type="number" min="0" step="1" inputmode="numeric"
          placeholder="0" value="${h.shares ?? ""}"></label>
      <label class="holding-field">成本價（元）
        <input id="inv-cost" type="number" min="0" step="0.01" inputmode="decimal"
          placeholder="0" value="${h.cost ?? ""}"></label>
      <label class="holding-field inv-note-field">備註
        <textarea id="inv-note" rows="2" placeholder="記錄自己想寫的東西，例如買進理由、目標價、停損點">${esc(h.note || "")}</textarea></label>
      <div class="inv-form-btns">
        <button id="inv-submit" class="btn-primary" type="button">${invForm.editing ? "更新持股" : "加入庫存"}</button>
        ${invForm.editing ? `<button id="inv-cancel" type="button">取消編輯</button>` : ""}
      </div>
    </div>
    <p class="hint" id="inv-msg" role="status"></p>
  </div>`;
}
function bindInventoryForm() {
  const input = $("#inv-search"), box = $("#inv-suggest"), msg = $("#inv-msg");
  if (!input || !box) return;
  const pickStock = (s) => {
    if (!s) return;
    invForm.code = s.code;
    input.value = s.code + " " + s.name;
    box.hidden = true;
    if (HOLDINGS[s.code] && invForm.editing !== s.code) {
      const h = HOLDINGS[s.code];
      $("#inv-lots").value = h.lots ?? "";
      $("#inv-shares").value = h.shares ?? "";
      $("#inv-cost").value = h.cost ?? "";
      // 帶入原持股成本後清掉上一檔的自動帶入旗標，
      // 否則 autoFillCost 會把原成本覆蓋成當下股價
      const costEl = $("#inv-cost");
      if (costEl) { delete costEl.dataset.auto; delete costEl.dataset.autoCode; }
      const noteEl = $("#inv-note"); if (noteEl) noteEl.value = h.note || "";
      if (msg) msg.textContent = `${s.code} ${s.name} 已在庫存，已帶入原持股，修改後按「加入庫存」即更新。`;
    }
    autoFillCost();
  };
  const showSuggest = () => {
    const q = input.value.trim();
    if (!q) { box.hidden = true; box.innerHTML = ""; return; }
    const hits = watchSearch(q);
    box.innerHTML = hits.length ? hits.map(s =>
      `<button type="button" class="watch-suggest-item" data-inv-pick="${esc(s.code)}">
         <span>${esc(s.name)}</span><span class="code">${esc(s.code)}${s.industry ? "・" + esc(s.industry) : ""}</span>
         <span class="state${HOLDINGS[s.code] ? " added" : ""}">${HOLDINGS[s.code] ? "已在庫存" : "＋選取"}</span>
       </button>`).join("")
      : `<div class="watch-suggest-item">找不到「${esc(q)}」，請確認股號或名稱</div>`;
    box.hidden = false;
    box.querySelectorAll("[data-inv-pick]").forEach(btn =>
      btn.addEventListener("click", () => {
        pickStock(STOCKS.find(x => x.code === btn.dataset.invPick));
        $("#inv-lots").focus();
      }));
  };
  const autoFillCost = () => {
    const s = STOCKS.find(x => x.code === invForm.code);
    const costEl = $("#inv-cost");
    if (!s || !costEl || invForm.editing) return;
    const lots = Number($("#inv-lots").value) || 0;
    const shares = Number($("#inv-shares").value) || 0;
    if (lots * 1000 + shares <= 0) return;
    if (Number(costEl.value) > 0 && !costEl.dataset.auto) return;
    const ac = autoCostOf(s);
    if (ac) { costEl.value = ac; costEl.dataset.auto = "1"; costEl.dataset.autoCode = s.code; }
  };
  ["#inv-lots", "#inv-shares"].forEach(sel => {
    const el = $(sel); if (el) el.addEventListener("input", autoFillCost);
  });
  const costEl0 = $("#inv-cost");
  if (costEl0) costEl0.addEventListener("input", () => {
    delete costEl0.dataset.auto; delete costEl0.dataset.autoCode;
  });
  input.addEventListener("input", () => { invForm.code = ""; showSuggest(); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); const hits = watchSearch(input.value); if (hits.length) pickStock(hits[0]); }
    if (e.key === "Escape") box.hidden = true;
  });
  const cancel = $("#inv-cancel");
  if (cancel) cancel.addEventListener("click", () => {
    invForm = {code: "", editing: ""}; renderInventory();
  });
  $("#inv-submit").addEventListener("click", () => {
    let code = invForm.code;
    if (!code) {
      const hits = watchSearch(input.value);
      if (hits.length) code = hits[0].code;
    }
    const s = STOCKS.find(x => x.code === code);
    const lots = Math.max(0, Number($("#inv-lots").value) || 0);
    const shares = Math.max(0, Number($("#inv-shares").value) || 0);
    let cost = Number($("#inv-cost").value) || 0;
    if (!s) { msg.textContent = "請先輸入代號／名稱並選取股票。"; input.focus(); return; }
    if (lots * 1000 + shares <= 0) { msg.textContent = "請輸入張數或股數。"; $("#inv-lots").focus(); return; }
    // 用畫面上顯示的成本價存入；只有沒填、或自動成本是上一檔股票的才重新帶入
    if (cost <= 0 || ($("#inv-cost").dataset.auto && $("#inv-cost").dataset.autoCode !== s.code))
      cost = autoCostOf(s) || cost;
    if (cost <= 0) { msg.textContent = "請輸入成本價。"; $("#inv-cost").focus(); return; }
    const note = ($("#inv-note") ? $("#inv-note").value.trim() : "");
    HOLDINGS[s.code] = {lots: lots || "", shares: shares || "", cost, note};
    saveHoldings();
    invForm = {code: "", editing: ""};
    renderWatchlist();
    renderInventory().then(() => {
      const m2 = $("#inv-msg");
      if (m2) m2.textContent = `已加入庫存：${s.code} ${s.name}（自選股不受影響）。`;
    });
  });
}
/* 股息明細顯示開關（Chia 2026-12-30）：預設隱藏只留推估股息一行，
   選擇記 localStorage；切換只改 class 不重繪，未儲存備註不遺失。 */
function invDivDetailShown() {
  try { return localStorage.getItem("tidebot-inv-div-detail") === "1"; }
  catch (e) { return false; }
}
function setInvDivDetailShown(show) {
  try { localStorage.setItem("tidebot-inv-div-detail", show ? "1" : "0"); }
  catch (e) {}
}
function bindInventoryRows(box) {
  box.querySelectorAll("[data-inv-div-detail]").forEach(btn =>
    btn.addEventListener("click", () => {
      const show = btn.dataset.invDivDetail === "1";
      setInvDivDetailShown(show);
      const panel = btn.closest(".inv-detail-panel");
      if (panel) panel.classList.toggle("inv-div-detail-hidden", !show);
      box.querySelectorAll("[data-inv-div-detail]").forEach(b => {
        const on = (b.dataset.invDivDetail === "1") === show;
        b.classList.toggle("active", on);
        b.setAttribute("aria-pressed", on ? "true" : "false");
      });
    }));
  box.querySelectorAll("[data-inv-sort]").forEach(th =>
    th.addEventListener("click", () => {
      const key = th.dataset.invSort;
      if (invSort.key === key) invSort.dir = -invSort.dir;
      else invSort = {key, dir: key === "name" ? 1 : -1};
      // 排序重繪前先收好未儲存的備註，不洗掉輸入
      box.querySelectorAll("[data-inv-note]").forEach(ta => {
        const c = ta.dataset.invNote;
        if (HOLDINGS[c]) HOLDINGS[c] = {...HOLDINGS[c], note: ta.value.trim()};
      });
      saveHoldings();
      renderInventory();
    }));
  box.querySelectorAll("[data-inv-edit]").forEach(btn =>
    btn.addEventListener("click", () => {
      invForm = {code: btn.dataset.invEdit, editing: btn.dataset.invEdit};
      renderInventory().then(() => {
        const el = $("#inv-lots"); if (el) el.focus();
        const form = $("#inv-search");
        if (form) form.scrollIntoView({behavior: "smooth", block: "center"});
      });
    }));
  box.querySelectorAll("[data-inv-note-save]").forEach(btn =>
    btn.addEventListener("click", () => {
      const code = btn.dataset.invNoteSave;
      const ta = box.querySelector(`[data-inv-note="${code}"]`);
      if (!HOLDINGS[code] || !ta) return;
      HOLDINGS[code] = {...HOLDINGS[code], note: ta.value.trim()};
      saveHoldings();
      if (typeof pushCloudState === "function") pushCloudState(false);
      const st = box.querySelector(`[data-inv-note-status="${code}"]`);
      if (st) st.textContent = "✓ 已儲存並同步";
      btn.textContent = "已儲存";
      setTimeout(() => { btn.textContent = "儲存備註"; }, 1500);
    }));
  box.querySelectorAll("[data-inv-del]").forEach(btn =>
    btn.addEventListener("click", () => {
      const code = btn.dataset.invDel;
      const s = STOCKS.find(x => x.code === code);
      if (!confirm(`刪除庫存持股 ${code}${s ? " " + s.name : ""}？自選股不受影響。`)) return;
      delete HOLDINGS[code];
      saveHoldings();
      if (invForm.editing === code) invForm = {code: "", editing: ""};
      renderWatchlist();
      renderInventory();
    }));
}
/* 每檔可領股息：近一年現金股利合計×持股為預估年領；最近一次配發、股票股利、
   殖利率、除息日（預告表）與現金股利發放日（基準日重訊累積）自動帶入，
   未公布誠實標示，不推估日期 */
/* 推估股息（Chia 2026-12-24）：近四季 EPS 合計 × 近五年平均現金股息
   配發率。配發率逐年＝該年度現金股利÷同年度全年 EPS（四季合計；股利年度為所屬年度），
   取最近五年平均；股票股利不計。ETF 無 EPS 不適用、維持近一年配息。
   近四季 EPS 缺季/非正、或可算配發率少於三年 → 資料不足不推估，
   不編造。結果一律標「推估」，實際以公司公告為準。 */
/* 現金股息發放率：股利年度＝所屬年度（MOPS 股利分派情形），
   發放率＝該年度現金股利÷同年度全年 EPS（四季合計）。
   東陽1319驗證：2025股利5÷2025 EPS6.43=77.8%、2024 5.3÷7.40=71.6%，
   與參考圖一致；fn版誤用前一年 EPS 錯位一年，fo版修正。
   EPS 缺季/非正 → null 顯示「—」，不編造。 */
function annualEpsMap(code) {
  const fin = (typeof FIN !== "undefined" && FIN) || null;
  const epsArr = fin && fin.stocks && fin.stocks[code] && fin.stocks[code].eps;
  const quarters = (fin && fin.quarters) || [];
  const map = {};
  if (!Array.isArray(epsArr)) return map;
  quarters.forEach((q, i) => {
    const y = parseInt(String(q).slice(0, 4), 10), v = epsArr[i];
    if (isNum(y) && isNum(v)) (map[y] = map[y] || []).push(v);
  });
  Object.keys(map).forEach(y => {
    map[y] = map[y].length === 4 ? map[y].reduce((a, b) => a + b, 0) : null;
  });
  return map;
}
function payoutRatio(code, year, cash) {
  const eps = annualEpsMap(code)[year];
  return isNum(cash) && isNum(eps) && eps > 0 ? cash / eps * 100 : null;
}
function dividendForecast(s, shares) {
  if (isEtfStock(s)) return {etf: true};
  const fin = (typeof FIN !== "undefined" && FIN) || null;
  const epsArr = fin && fin.stocks && fin.stocks[s.code] && fin.stocks[s.code].eps;
  const quarters = (fin && fin.quarters) || [];
  if (!Array.isArray(epsArr) || epsArr.length < 4 || quarters.length < 4)
    return {insufficient: "尚無近四季 EPS 資料"};
  const last4 = epsArr.slice(-4);
  if (!last4.every(isNum)) return {insufficient: "近四季 EPS 有缺季"};
  const ttmEps = last4.reduce((a, b) => a + b, 0);
  if (ttmEps <= 0) return {insufficient: "近四季 EPS 合計非正，不推估", ttmEps};
  const annualEps = annualEpsMap(s.code);
  const hist = ((typeof DIV_HIST !== "undefined" && DIV_HIST &&
    DIV_HIST.history && DIV_HIST.history[s.code]) || [])
    .filter(r => Array.isArray(r) && isNum(r[0]) && isNum(r[1]))
    .sort((a, b) => a[0] - b[0]);
  const ratios = [];
  hist.forEach(r => {
    const yrEps = annualEps[r[0]];
    if (isNum(yrEps) && yrEps > 0)
      ratios.push({year: r[0], ratio: r[1] / yrEps});
  });
  const used = ratios.slice(-5);
  if (used.length < 3)
    return {insufficient: "可算配發率的年度少於三年", ttmEps};
  const avgRatio = used.reduce((a, b) => a + b.ratio, 0) / used.length;
  const perShare = ttmEps * avgRatio;
  return {ttmEps, avgRatio, years: used.length,
    yearFrom: used[0].year, yearTo: used[used.length - 1].year,
    perShare, total: shares * perShare};
}
function inventoryDividend(s, shares) {
  const annualCash = isNum(s.dividendCashAnnual) ? s.dividendCashAnnual : s.dividendCash;
  const today = taipeiNowParts().date;
  const exFuture = [s.exDividendDate]
    .concat(((CALENDAR && CALENDAR.exdiv) || [])
      .filter(x => x.code === s.code).map(x => x.date))
    .filter(d => d && d >= today).sort()[0] || null;
  const pay = ((CALENDAR && CALENDAR.dividendPay) || [])
    .filter(x => x.code === s.code && x.payDate && x.payDate >= today)
    .sort((a, b) => a.payDate.localeCompare(b.payDate))[0] || null;
  return {
    annualCash: isNum(annualCash) ? annualCash : null,
    estAnnual: isNum(annualCash) ? shares * annualCash : null,
    latestCash: isNum(s.dividendCash) ? s.dividendCash : null,
    estLatest: isNum(s.dividendCash) ? shares * s.dividendCash : null,
    estStockShares: isNum(s.dividendStock) && s.dividendStock
      ? shares * s.dividendStock / 10 : null,
    stockPerShare: isNum(s.dividendStock) && s.dividendStock ? s.dividendStock : null,
    yieldPct: isNum(s.dividendYieldCalc) ? s.dividendYieldCalc
      : isNum(s.dividendYield) ? s.dividendYield : null,
    freq: s.dividendFreq || null,
    period: s.dividendPeriod || null,
    exDate: exFuture,
    payDate: pay ? pay.payDate : (s.dividendPayDate && s.dividendPayDate >= today ? s.dividendPayDate : null),
    payCash: pay && isNum(pay.cash) ? pay.cash : null,
    boardDate: s.dividendBoardDate || null,
    none: !!s.dividendNone,
    forecast: dividendForecast(s, shares),
  };
}
async function renderInventory() {
  const box = $("#inventory-body");
  if (!box) return;
  const rows = inventoryRows();
  if (!rows.length) {
    box.innerHTML = inventoryFormHtml() + `<div class="panel"><h3>現有庫存</h3>
      <p class="hint">尚無持股資料。用上方表單手動新增持股，或到「我的自選股」
      在股票卡片填張數/股數與成本價後按「加入庫存」，這裡會彙總成本、
      市值、損益、報酬率、可領股息與每日漲跌圖（資料${syncHint()}）。</p></div>`;
    bindInventoryForm();
    return;
  }
  await loadDetailData();
  try { await loadCalendar(); } catch (e) {}
  ensureLiveQuoteTimer();
  refreshLiveQuotes();
  const money = v => Math.round(v).toLocaleString("zh-TW");
  const signedMoney = v => (v >= 0 ? "+" : "−") + money(Math.abs(v));
  let prevDate = null;
  for (const r of rows) {
    const prev = invPrevInfoOf(r.s);
    r.prevClose = prev.close;
    if (prev.date && (!prevDate || prev.date > prevDate)) prevDate = prev.date;
    r.prevValue = isNum(r.prevClose) ? r.shares * r.prevClose : null;
    r.todayChange = isNum(r.prevValue) ? r.value - r.prevValue : null;
  }
  const totCost = rows.reduce((t, r) => t + r.costAmt, 0);
  const totValue = rows.reduce((t, r) => t + r.value, 0);
  const totSellCost = rows.reduce((t, r) => t + (r.sellCost || 0), 0);
  const totPrev = rows.every(r => isNum(r.prevValue))
    ? rows.reduce((t, r) => t + r.prevValue, 0) : null;
  const profit = totValue - totSellCost - totCost;
  const ret = totCost ? profit / totCost * 100 : null;
  const dayChange = isNum(totPrev) ? totValue - totPrev : null;
  const dayPct = isNum(totPrev) && totPrev ? dayChange / totPrev * 100 : null;
  for (const r of rows) r.div = inventoryDividend(r.s, r.shares);
  const totDiv = rows.some(r => isNum(r.div.estAnnual))
    ? rows.reduce((t, r) => t + (r.div.estAnnual || 0), 0) : null;
  const nextPay = rows.map(r => r.div.payDate).filter(Boolean).sort()[0] || null;
  const nextPayRow = rows.filter(r => r.div.payDate)
    .sort((a, b) => a.div.payDate.localeCompare(b.div.payDate))[0] || null;
  const nextExRow = rows.filter(r => r.div.exDate)
    .sort((a, b) => a.div.exDate.localeCompare(b.div.exDate))[0] || null;
  const divCount = rows.filter(r => isNum(r.div.estAnnual) && r.div.estAnnual > 0).length;
  const fcRows = rows.filter(r => r.div.forecast && isNum(r.div.forecast.total));
  const totForecast = fcRows.length
    ? fcRows.reduce((t, r) => t + r.div.forecast.total, 0) : null;
  /* 累計（Chia 2026-12-24 13:18）：整個累計用推估股息計算。
     ETF 無 EPS 無法推估，以近一年配息計入並標示；資料不足者不計入
     累計（不用去年股息冒充推估），檔數標示清楚。 */
  const etfDivRows = rows.filter(r => isEtfStock(r.s) && isNum(r.div.estAnnual));
  const totEtfDiv = etfDivRows.length
    ? etfDivRows.reduce((t, r) => t + r.div.estAnnual, 0) : null;
  const divInsufficientRows = rows.filter(r => !isEtfStock(r.s) &&
    !(r.div.forecast && isNum(r.div.forecast.total)));
  const totForecastAll = (isNum(totForecast) || isNum(totEtfDiv))
    ? (totForecast || 0) + (totEtfDiv || 0) : null;
  const divYieldValue = isNum(totForecastAll) && totValue ? totForecastAll / totValue * 100 : null;
  const divYieldCost = isNum(totForecastAll) && totCost ? totForecastAll / totCost * 100 : null;
  const divCell = r => {
    const d = r.div, etf = isEtfStock(r.s);
    const fc = d.forecast || {};
    const lines = [], detail = [];
    /* 最上面永遠保留：推估股息一行（Chia 2026-12-30：除了推估股息
       其他可以選擇要不要隱藏，欄位才不會太長）；ETF 無 EPS，以近一年
       配息置頂並標示計入累計；資料不足置頂短標示不計入累計。
       其餘明細進 detail，由「股息明細」開關顯示/隱藏，數字不變。 */
    if (!etf && isNum(fc.total)) {
      lines.push(`<b>推估股息 ${money(fc.total)} 元</b>`);
      detail.push(`每股 ${fmt(fc.perShare)} 元・近四季 EPS ${fmt(fc.ttmEps)} × 近${fc.years}年平均配發率 ${fmt(fc.avgRatio * 100, 1)}%（${fc.yearFrom}–${fc.yearTo}）`);
    } else if (etf && isNum(d.estAnnual)) {
      lines.push(`<b>預估配息 ${money(d.estAnnual)} 元</b>`);
      detail.push(`ETF 不適用 EPS 推估，依近一年配息計入累計`);
    } else if (!etf)
      lines.push(`<span class="cell-sub">推估股息：資料不足（${esc(fc.insufficient || "無資料")}），未計入累計</span>`);
    else
      lines.push(`<span class="cell-sub">ETF 尚無配息資料，未計入累計</span>`);
    /* 明細：去年股息（近一年實際配發）等 */
    if (isNum(d.estAnnual))
      detail.push(`去年股息 ${money(d.estAnnual)} 元・近一年每股 ${fmt(d.annualCash)} 元${d.freq ? "・" + esc(d.freq) : ""}${d.period && d.freq !== "年配" ? "・最近" + esc(d.period) : ""}`);
    else if (!isNum(d.latestCash))
      detail.push(`${d.none ? "最近年度未配息" : etf ? "尚無配息資料" : "尚無股利資料"}`);
    if (isNum(d.latestCash) && d.latestCash !== d.annualCash)
      detail.push(`最近一次每股 ${fmt(d.latestCash)} 元・可領 ${money(d.estLatest)} 元`);
    if (!etf && d.estStockShares)
      detail.push(`股票股利每股 ${fmt(d.stockPerShare)} 元・約 ${money(d.estStockShares)} 股`);
    if (isNum(d.yieldPct))
      detail.push(`近一年殖利率 ${fmt(d.yieldPct)}%`);
    detail.push(`除息日 ${d.exDate || "尚未公告"}`);
    detail.push(`${etf ? "配息發放日" : "現金股利發放日"} ${d.payDate || "尚未公告"}`);
    if (!etf && !d.exDate && !d.payDate && d.boardDate)
      detail.push(`董事會分派日 ${esc(d.boardDate)}`);
    return lines.join("") + detail.map(x =>
      `<span class="cell-sub inv-div-detail">${x}</span>`).join("");
  };
  const divDetailShown = invDivDetailShown();
  const card = (label, value, sub, tone, liveKey, subKey) => `<div class="card">
    <div class="label">${label}</div>
    <div class="value ${tone || ""}"${liveKey ? ` data-inv-live="${liveKey}"` : ""}>${value}</div>
    <div class="sub"${subKey ? ` data-inv-live="${subKey}"` : ""}>${sub || ""}</div></div>`;
  for (const r of rows) {
    r.profit = r.value - (r.sellCost || 0) - r.costAmt;
    r.ret = r.costAmt ? r.profit / r.costAmt * 100 : null;
    r.price = livePriceOf(r.s);
    r.changePct = liveChangePctOf(r.s);
    r.weight = totValue ? r.value / totValue * 100 : null;
    r.divEst = r.div.forecast && isNum(r.div.forecast.total) ? r.div.forecast.total
      : isEtfStock(r.s) && isNum(r.div.estAnnual) ? r.div.estAnnual : null;
  }
  const invSortVal = r => invSort.key === "name" ? r.s.name : r[invSort.key];
  const sortedRows = [...rows].sort((a, b) => {
    const va = invSortVal(a), vb = invSortVal(b);
    if (typeof va === "string" || typeof vb === "string")
      return String(va || "").localeCompare(String(vb || ""), "zh-TW") * invSort.dir;
    if (!isNum(va) && !isNum(vb)) return b.value - a.value;
    if (!isNum(va)) return 1;
    if (!isNum(vb)) return -1;
    return (va - vb) * invSort.dir || b.value - a.value;
  });
  const invTh = (key, label) => `<th class="sortable-th inv-sort-th${invSort.key === key ? " active" : ""}"
    data-inv-sort="${key}" title="點一下排序">${label}<span class="inv-sort-mark">${invSort.key === key ? (invSort.dir < 0 ? "▼" : "▲") : "⇅"}</span></th>`;
  const body = sortedRows.map(r => {
    const lots = Math.floor(r.shares / 1000), odd = r.shares % 1000;
    const lc = limitCls(r.changePct);
    return `<tr>
      <td data-label="庫存股" class="inv-stock-cell"><button class="stock-link" data-stock="${esc(r.s.code)}">${esc(r.s.name)}</button>
        <span class="cell-sub"><span class="inv-badge">現</span> ${esc(r.s.code)}</span></td>
      <td data-label="今日損益" data-inv-live="todayProfit:${esc(r.s.code)}" class="inv-today-cell ${cls(r.todayChange)}">${isNum(r.todayChange) ? signedMoney(r.todayChange) : "—"}</td>
      <td data-label="股價漲跌幅" data-inv-live="pricePct:${esc(r.s.code)}" class="inv-price-cell"><span class="inv-price ${lc || cls(r.changePct)}">${fmt(r.price)}</span><span class="inv-pct">${pctHtml(r.changePct)}</span></td>
      <td data-label="總損益" data-inv-live="profit:${esc(r.s.code)}" class="inv-profit-cell ${cls(r.profit)}">${signedMoney(r.profit)}<span class="cell-sub ${cls(r.ret)}" data-inv-live="ret:${esc(r.s.code)}">${signed(r.ret, 2)}%</span></td>
      <td data-label="持股">${lots ? fmtInt(lots) + " 張" : ""}${odd ? (lots ? " " : "") + fmtInt(odd) + " 股" : ""}</td>
      <td data-label="成本價">${fmt(r.cost)}</td>
      <td data-label="成本金額">${money(r.costAmt)}</td>
      <td data-label="市值" data-inv-live="value:${esc(r.s.code)}">${money(r.value)}</td>
      <td data-label="占庫存比重" data-inv-live="weight:${esc(r.s.code)}">${isNum(r.weight) ? fmt(r.weight, 1) : "—"}%</td>
      <td data-label="預估股息">${divCell(r)}</td>
      <td data-label="備註"><div class="inv-note-cell">
        <textarea data-inv-note="${esc(r.s.code)}" rows="2" placeholder="寫備註：買進理由、目標價、停損點…">${esc((HOLDINGS[r.s.code] && HOLDINGS[r.s.code].note) || "")}</textarea>
        <span class="inv-note-actions"><button type="button" data-inv-note-save="${esc(r.s.code)}">儲存備註</button>
        <span class="cell-sub" data-inv-note-status="${esc(r.s.code)}"></span></span></div></td>
      <td data-label="操作"><span class="inv-ops">
        <button type="button" data-inv-edit="${esc(r.s.code)}">編輯</button>
        <button type="button" data-inv-del="${esc(r.s.code)}">刪除</button></span></td>
    </tr>`;
  }).join("");
  box.innerHTML = inventoryFormHtml() + `
    <div class="panel"><h3>現有庫存 <span class="hint">資料日期 ${esc(META.dataDate || "—")}・共 ${rows.length} 檔・持股輸入${syncHint()}・<span id="inv-live-hint">${esc(liveQuoteHint())}</span></span></h3>
      <div class="cards inv-summary-cards">
        ${card(`<span data-inv-day-label>${invDayProfitLabel()}</span>`,
          isNum(dayChange) ? signedMoney(dayChange) + " 元" : "—",
          (isNum(dayPct) ? signed(dayPct, 2) + "%" : "") +
          (prevDate ? `・較 ${prevDate}` : "") + invDayProfitStaleNote(), cls(dayChange), "dayChange", "dayChangeSub")}
        ${card("累積損益", signedMoney(profit) + " 元",
          "報酬率 " + (isNum(ret) ? signed(ret, 2) + "%" : "—"), cls(profit), "profit", "retSub")}
        ${card("股票市值", money(totValue) + " 元",
          "成本 " + money(totCost) + " 元", "", "totValue")}
        ${card("預估股息（年）",
          isNum(totForecastAll) ? money(totForecastAll) + " 元" : "—",
          (isNum(totForecastAll) ? `平均每月 ${money(totForecastAll / 12)} 元` : "尚無可推估持股") +
          (isNum(divYieldValue) ? `<br>推估殖利率 ${fmt(divYieldValue)}%（對市值）` : "") +
          (isNum(divYieldCost) ? `・${fmt(divYieldCost)}%（對成本）` : "") +
          `<br>累計＝推估股息（近四季 EPS×近五年平均配發率，${fcRows.length} 檔）` +
          (etfDivRows.length ? `＋ETF 近一年配息（${etfDivRows.length} 檔）` : "") +
          (divInsufficientRows.length ? `<br>資料不足 ${divInsufficientRows.length} 檔未計入累計` : "") +
          (isNum(totDiv) ? `<br>去年股息合計 ${money(totDiv)} 元（近一年實際配發，${divCount} 檔）` : "") +
          `<br>最近除息日 ${nextExRow ? `${esc(nextExRow.div.exDate)}（${esc(nextExRow.s.name)}）` : "尚未公告"}` +
          `<br>最近發放日 ${nextPayRow ? `${esc(nextPayRow.div.payDate)}（${esc(nextPayRow.s.name)}）` : "尚未公告"}`)}
      </div>
      <div id="inv-pie">${invPieHtml(rows.map(r => ({name: r.s.name, value: r.value})))}</div>
    </div>
    <div class="panel"><h3>持股總風險（Beta） <span class="hint">對加權指數・近250個交易日</span></h3>
      <div id="inv-risk">${invRiskHtml(rows.map(r => ({code: r.s.code, name: r.s.name, value: r.value})))}</div>
    </div>
    <div class="panel inv-detail-panel${divDetailShown ? "" : " inv-div-detail-hidden"}"><h3>庫存明細 <span class="hint">點欄位名稱可排序，手機可左右滑看其他欄位</span></h3>
      <div class="inv-div-toolbar"><span>股息明細：</span><span class="inv-div-toggle" role="group" aria-label="股息明細顯示"><button type="button" data-inv-div-detail="0" class="${divDetailShown ? "" : "active"}" aria-pressed="${divDetailShown ? "false" : "true"}">隱藏</button><button type="button" data-inv-div-detail="1" class="${divDetailShown ? "active" : ""}" aria-pressed="${divDetailShown ? "true" : "false"}">顯示</button></span><span class="hint">隱藏時預估股息欄只留推估股息一行</span></div>
      <div class="table-wrap inventory-wrap"><table class="inventory-table">
        <thead><tr>${invTh("name", "庫存股")}${invTh("todayChange", `<span data-inv-day-label>${invDayProfitLabel()}</span>`)}${invTh("changePct", "股價<br>漲跌幅")}${invTh("profit", "總損益")}
        ${invTh("shares", "持股")}${invTh("cost", "成本價")}${invTh("costAmt", "成本金額")}
        ${invTh("value", "市值")}${invTh("weight", "占庫存比重")}
        ${invTh("divEst", "預估股息")}<th>備註</th><th>操作</th></tr></thead>
        <tbody>${body}</tbody>
        <tfoot><tr><td data-label="合計"><b>合計</b></td>
        <td data-label="今日損益" data-inv-live="footTodayProfit" class="${cls(dayChange)}"><b>${isNum(dayChange) ? signedMoney(dayChange) : "—"}</b></td>
        <td data-label="股價漲跌幅" data-inv-live="footTodayPct" class="${cls(dayChange)}"><b>${isNum(dayPct) ? signed(dayPct, 2) + "%" : "—"}</b></td>
        <td data-label="總損益" data-inv-live="footProfit" class="${cls(profit)}"><b>${signedMoney(profit)}</b>
          <span class="cell-sub ${cls(ret)}" data-inv-live="footRet">${isNum(ret) ? signed(ret, 2) + "%" : "—"}</span></td>
        <td data-label="持股"></td><td data-label="成本價"></td>
        <td data-label="成本金額"><b>${money(totCost)}</b></td>
        <td data-label="市值" data-inv-live="footValue"><b>${money(totValue)}</b></td>
        <td data-label="占庫存比重">100%</td>
        <td data-label="預估股息"><b>${isNum(totForecastAll) ? money(totForecastAll) + " 元" : "—"}</b>
          <span class="cell-sub inv-div-detail">累計＝推估股息${etfDivRows.length ? "＋ETF近一年配息" : ""}${divInsufficientRows.length ? `・資料不足${divInsufficientRows.length}檔未計入` : ""}${isNum(totDiv) ? `<br>去年股息合計 ${money(totDiv)} 元` : ""}</span></td>
        <td data-label="備註"></td><td data-label="操作"></td></tr></tfoot>
      </table></div>
      <p class="hint">金額單位：元。盤中現價、市值、損益、報酬率與較前一交易日增減以即時價計算（每 5 分鐘自動更新，行情延遲以標示為準）；今日增減以昨日收盤價計算昨日市值比較；
      總損益與報酬率含估算買進手續費、賣出手續費與證券交易稅（手續費 0.1425% 未折讓、最低 20 元；交易稅一般股票 0.3%、ETF 0.1%、債券 ETF 停徵，以非當沖稅率估算）。每檔最上面為「推估股息」＝近四季 EPS 合計 × 近五年平均現金股息配發率（逐年配發率＝該年度現金股利÷同年度全年 EPS，股票股利不計），股息明細顯示時下面為去年股息（近一年實際配發），可用上方「股息明細」開關隱藏明細、只留推估股息一行（預設隱藏，選擇會記住）；彙總與合計列累計用推估股息計算，ETF 無 EPS 以近一年配息計入並標示，資料不足者不計入累計並標示檔數（不用去年股息冒充推估），僅供參考，實際以公司公告為準；
      除息日來自除權息預告、現金股利發放日來自配發基準日重訊，未公告者標示尚未公告。</p>
    </div>
    <div class="panel"><h3>每日庫存市值與漲跌幅 <span class="hint">近 30 個交易日・以目前持股回推（假設持股不變）</span></h3>
      <div class="chart-info" id="inventory-chart-info"></div>
      <div class="chart-wrap"><canvas id="inventory-chart" width="1180" height="380"></canvas><div class="chart-tip" id="inventory-tip" hidden></div></div>
      <p class="hint">折線＝庫存市值（左軸，元）；長條＝當日庫存漲跌幅（右軸，%，紅漲綠跌）。滑鼠移到或點選任何一天，可看該日市值與增減金額、增減幅。</p>
    </div>`;
  window.__invLiveState = {totCost, prevDate,
    rows: rows.map(r => ({code: r.s.code, name: r.s.name, shares: r.shares, cost: r.cost,
      costAmt: r.costAmt, close: r.s.close, prevClose: r.prevClose}))};
  bindInventoryForm();
  bindInventoryRows(box);
  drawInventoryChart(rows);
  applyLiveQuotesToDom();
}
let INV_CHART_STATE = null;
function drawInventoryChart(rows) {
  window.__invChartRows = rows;
  const cv = $("#inventory-chart"), info = $("#inventory-chart-info");
  if (!cv) return;
  const datesAll = (KLINE && KLINE.dates) || [];
  const target = META.dataDate || datesAll.at(-1);
  const idx = datesAll.filter(d => d <= target).length;
  // 盤中即時價已跨新交易日：圖表補上今日點（日期＝即時價日期），
  // 不把今日市值掛在前一交易日日期下。
  const liveDate = rows.map(r => { const q = liveQuoteOf(r.s); return q ? q.date : null; })
    .filter(d => d && d > target).sort().at(-1) || null;
  const dates = datesAll.slice(Math.max(0, idx - (liveDate ? 119 : 120)), idx)
    .concat(liveDate ? [liveDate] : []);
  let series = dates.map((d, di) => {
    const i = datesAll.indexOf(d);
    let value = 0, ok = true;
    for (const r of rows) {
      const arr = (KLINE.series || {})[r.s.code] || [];
      let close = arr[i] && isNum(arr[i][3]) ? arr[i][3] : null;
      if (di === dates.length - 1 && (d === target || d === liveDate) && isNum(livePriceOf(r.s))) {
        // 今日點與彙總卡同一即時價（livePriceOf），不用 K 線檔裡
        // 盤中某輪抓取的舊收盤快照，兩處今日市值/增減才會一致
        close = livePriceOf(r.s);
      }
      if (!isNum(close)) {
        if (di === dates.length - 1) { ok = false; break; } // 今日無收盤也無即時價：不冒充
        // 缺當日收盤時往前找最近一筆（停牌等），找不到則該日不畫
        for (let j = i; j >= 0; j--) {
          if (arr[j] && isNum(arr[j][3])) { close = arr[j][3]; break; }
        }
      }
      if (!isNum(close)) { ok = false; break; }
      value += r.shares * close;
    }
    return ok ? {date: d, value} : null;
  }).filter(Boolean);
  if (series.length < 2) {
    if (info) info.textContent = "歷史收盤價資料不足，暫無法繪製每日庫存圖。";
    return;
  }
  series.forEach((p, i) => {
    p.diff = i ? p.value - series[i - 1].value : null;
    p.pct = i ? p.diff / series[i - 1].value * 100 : null;
  });
  // 今日增減改用與彙總卡相同的昨收基準（即時參考價優先），
  // 除權息日也不會與彙總「今日損益」金額/幅度不同
  const lastP = series[series.length - 1];
  if (lastP && (lastP.date === target || lastP.date === liveDate)) {
    const tot = invTodayTotals(rows);
    if (tot && isNum(tot.diff)) {
      lastP.value = tot.value;
      lastP.diff = tot.diff;
      lastP.pct = tot.pct;
    }
  }
  const money0 = v => Math.round(v).toLocaleString("zh-TW");
  const infoHtml = p =>
    `${esc(p.date)} 庫存市值 <b>${money0(p.value)} 元</b>` +
    (isNum(p.diff)
      ? `・較前一交易日 <span class="${cls(p.diff)}">` +
        `${p.diff >= 0 ? "+" : "−"}${money0(Math.abs(p.diff))} 元（${signed(p.pct, 2)}%）</span>`
      : `・<span class="hint">區間第一天，無前一日可比</span>`);
  const _nv = chartView("inventory", series.length, Math.min(30, series.length));
  const seriesAll = series;
  series = seriesAll.slice(Math.max(0, seriesAll.length - _nv.endOffset - _nv.count),
                           seriesAll.length - _nv.endOffset);
  let pinnedIdx = series.findIndex(p => p.date === window.__invChartPinnedDate);
  if (pinnedIdx < 0) pinnedIdx = series.length - 1;
  if (info) info.innerHTML = infoHtml(series[pinnedIdx]);
  const redraw = (hoverIdx) => {
    if (isNum(hoverIdx) && hoverIdx >= 0) pinnedIdx = hoverIdx;
    const selIdx = pinnedIdx;
    window.__invChartPinnedDate = series[selIdx].date;
    if (info) info.innerHTML = infoHtml(series[selIdx]);
    const dpr = window.devicePixelRatio || 1;
    const W = Math.max(320, cv.parentElement.clientWidth || 900), H = 380;
    cv.width = W * dpr; cv.height = H * dpr;
    cv.style.width = W + "px"; cv.style.height = H + "px";
    const ctx = cv.getContext("2d");
    ctx.scale(dpr, dpr);
    const dark = currentTheme() !== "light";
    const axis = dark ? "#94a3b8" : "#64748b";
    const grid = dark ? "rgba(148,163,184,.18)" : "rgba(100,116,139,.18)";
    const L = 78, R = 52, T = 16, B = 34, pw = W - L - R, ph = H - T - B;
    const values = series.map(p => p.value);
    let vMin = Math.min(...values), vMax = Math.max(...values);
    const pad = (vMax - vMin) * 0.12 || vMax * 0.02 || 1;
    vMin -= pad; vMax += pad;
    const pctMax = Math.max(1, ...series.map(p => Math.abs(p.pct || 0))) * 1.25;
    const X = i => L + (series.length === 1 ? pw / 2 : i / (series.length - 1) * pw);
    const Yv = v => T + (vMax - v) / (vMax - vMin) * ph;
    const Yp = p => T + ph / 2 - p / pctMax * (ph / 2);
    ctx.font = "11px sans-serif"; ctx.fillStyle = axis; ctx.strokeStyle = grid;
    for (let g = 0; g <= 4; g++) {
      const v = vMin + (vMax - vMin) * g / 4, y = Yv(v);
      ctx.beginPath(); ctx.moveTo(L, y); ctx.lineTo(L + pw, y); ctx.stroke();
      ctx.textAlign = "right";
      ctx.fillText(Math.round(v).toLocaleString("zh-TW"), L - 6, y + 4);
    }
    ctx.textAlign = "left";
    [-pctMax, 0, pctMax].forEach(p => {
      ctx.fillText(signed(p, 1) + "%", L + pw + 6, Yp(p) + 4);
    });
    // 每日漲跌幅長條
    const bw = Math.max(2, pw / series.length * 0.55);
    series.forEach((p, i) => {
      if (!i) return;
      ctx.fillStyle = p.pct >= 0 ? (i === selIdx ? "rgba(244,63,94,1)" : "rgba(244,63,94,.75)") : (i === selIdx ? "rgba(34,197,94,1)" : "rgba(34,197,94,.75)");
      const y0 = Yp(0), y1 = Yp(p.pct);
      ctx.fillRect(X(i) - bw / 2, Math.min(y0, y1), bw, Math.max(1, Math.abs(y1 - y0)));
    });
    // 市值折線
    ctx.strokeStyle = dark ? "#38bdf8" : "#0284c7"; ctx.lineWidth = 2.2;
    ctx.beginPath();
    series.forEach((p, i) => i ? ctx.lineTo(X(i), Yv(p.value))
                                : ctx.moveTo(X(i), Yv(p.value)));
    ctx.stroke();
    ctx.fillStyle = dark ? "#38bdf8" : "#0284c7";
    series.forEach((p, i) => {
      ctx.beginPath(); ctx.arc(X(i), Yv(p.value), i === selIdx ? 5 : 2.4, 0, Math.PI * 2); ctx.fill();
    });
    // 日期標籤（避免重疊，每 5 日一標，首尾必標）
    ctx.fillStyle = axis; ctx.textAlign = "center";
    series.forEach((p, i) => {
      if (i % 5 && i !== series.length - 1) return;
      ctx.fillText(p.date.slice(5).replace("-", "/"), X(i), H - 12);
    });
    // 十字線：選取日垂直線＋市值點外圈
    ctx.strokeStyle = dark ? "rgba(226,232,240,.75)" : "rgba(23,32,58,.55)";
    ctx.lineWidth = 1; ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(X(selIdx), T); ctx.lineTo(X(selIdx), T + ph); ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = dark ? "#facc15" : "#b45309"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(X(selIdx), Yv(series[selIdx].value), 7, 0, Math.PI * 2); ctx.stroke();
    const dpr2 = window.devicePixelRatio || 1;
    INV_CHART_STATE = {points: series.map((p, i) => ({
      x: X(i) * dpr2, y: Yv(p.value) * dpr2,
      html: `<div class="tip-date">${esc(p.date)}</div>` +
        `庫存市值 <b>${money0(p.value)} 元</b><br>` +
        (isNum(p.diff)
          ? `增減 <span class="${cls(p.diff)}">${p.diff >= 0 ? "+" : "−"}${money0(Math.abs(p.diff))} 元（${signed(p.pct, 2)}%）</span>`
          : `區間第一天，無前一日可比`)
    })), redraw};
  };
  redraw(-1);
  attachChartHover(cv, $("#inventory-tip"), () => INV_CHART_STATE);
  window.__invSeriesLen = seriesAll.length;
  attachChartZoom(cv, "inventory", () => window.__invSeriesLen || seriesAll.length, () => 30,
    () => drawInventoryChart(window.__invChartRows));
}


/* ================= 太空人專區（自建盤後雷達，資料用本站全市場資料） ================= */
let astroChartCode = ""; // ""=加權指數
function astroStocks() {
  return STOCKS.filter(x => !isEtfStock(x) && x.industry && x.industry !== "ETF" && !String(x.code).startsWith("00") && isNum(x.changePct));
}
function astroOrdinary() {
  // 普通股母體：四位數還不夠，0050 等 8 檔四位數 ETF 必須排除
  return STOCKS.filter(x => /^\d{4}$/.test(String(x.code)) && !isEtfStock(x) && isNum(x.changePct));
}
function astroIndustries() {
  const map = new Map();
  astroStocks().forEach(x => {
    if (!isNum(x.turnoverValue) || x.turnoverValue <= 0) return;
    const a = map.get(x.industry) || {name:x.industry, turnover:0, wsum:0, count:0, up:0, down:0, leader:null, members:[]};
    a.members.push(x);
    a.turnover += x.turnoverValue; a.wsum += x.turnoverValue * x.changePct; a.count++;
    if (x.changePct > 0) a.up++; else if (x.changePct < 0) a.down++;
    if (!a.leader || x.changePct > a.leader.changePct) a.leader = x;
    map.set(x.industry, a);
  });
  return [...map.values()].map(a => ({...a, changePct: a.turnover ? a.wsum / a.turnover : 0}))
    .sort((a,b) => b.turnover - a.turnover);
}
function astroDateLabel() { return META.dataDate ? `資料日期 ${META.dataDate}` : ""; }
/* 「⟳ 更新」真重抓：重抓 market/stocks（force，不因未變就跳過）＋K線後重繪，
   不是只重繪舊資料。K線只進不退，抓失敗保留舊資料照常重繪。 */
async function astroManualRefresh(btn, renderFn) {
  if (btn) { btn.disabled = true; btn.textContent = "⟳ 更新中…"; }
  try {
    await refreshCoreData(true);
    try {
      const r = await fetch("data/kline.json?t=" + Date.now(), {cache: "no-store"});
      if (r.ok) {
        const k = await r.json();
        const nd = ((k && k.dates) || []).at(-1) || "";
        const od = ((KLINE && KLINE.dates) || []).at(-1) || "";
        if (nd && nd >= od) KLINE = k;
      }
    } catch (e) {}
    ASTRO_PREV_TURN = null;
  } finally {
    if (renderFn) renderFn();
  }
}

/* ===== 太空人：籌碼強勢股／法人＋融資券／大戶持股／籌碼選股／期權籌碼 ===== */
let ASTRO_STRONG = {turn: 10, vol: 10000, pct: 3, date: "", q: "", showAll: false};
function astroStrongRows() {
  // 盤後報告查詢：指定日期時以日K回算（成交量/漲幅/周轉率），否則用最新盤後資料
  const ordinary = STOCKS.filter(s => /^\d{4}$/.test(s.code) && !isEtfStock(s));
  if (!ASTRO_STRONG.date || ASTRO_STRONG.date === (MARKET.meta || {}).dataDate) {
    return ordinary.map(s => ({...s, _turn: s.turnoverRate, _vol: s.volume, _pct: s.changePct,
      _close: s.close, _chg: isNum(s.close) && isNum(s.changePct) && s.changePct > -100
        ? s.close - s.close / (1 + s.changePct / 100) : null, _val: s.turnoverValue}));
  }
  const out = [];
  for (const s of ordinary) {
    const kd = (KLINE && KLINE.dates) || [], k = (KLINE && KLINE.series && KLINE.series[s.code]) || [];
    const i = kd.indexOf(ASTRO_STRONG.date);
    if (i < 1 || !k[i] || !k[i - 1]) continue;
    const close = k[i][3], prev = k[i - 1][3], vol = k[i][4];
    if (!isNum(close) || !isNum(prev) || !prev) continue;
    const turn = isNum(s.sharesOutstanding) && s.sharesOutstanding > 0 && isNum(vol)
      ? vol / s.sharesOutstanding * 100 : null;
    out.push({...s, _turn: turn, _vol: vol, _pct: (close / prev - 1) * 100,
      _close: close, _chg: close - prev, _val: isNum(vol) ? close * vol / 100000 : null});
  }
  return out;
}
function renderAstroStrong() {
  const el = $("#astro-strong-body"); if (!el || !STOCKS.length) return;
  const dates = ((KLINE && KLINE.dates) || []).slice(-20).reverse();
  const all = astroStrongRows();
  const met = s => isNum(s._turn) && s._turn >= ASTRO_STRONG.turn
    && isNum(s._vol) && s._vol >= ASTRO_STRONG.vol && isNum(s._pct) && s._pct >= ASTRO_STRONG.pct;
  let rows = all.filter(met);
  if (ASTRO_STRONG.q) rows = rows.filter(s => s.code.includes(ASTRO_STRONG.q) || s.name.includes(ASTRO_STRONG.q));
  rows.sort((a, b) => b._turn - a._turn);
  const avg = rows.length ? rows.reduce((a, s) => a + s._pct, 0) / rows.length : null;
  const locked = rows.filter(s => s._pct >= 9.5).length;
  const totVol = rows.reduce((a, s) => a + (s._vol || 0), 0);
  let shown = rows;
  if (ASTRO_STRONG.showAll) {
    shown = all.filter(s => isNum(s._turn) && (!ASTRO_STRONG.q || s.code.includes(ASTRO_STRONG.q) || s.name.includes(ASTRO_STRONG.q)))
      .sort((a, b) => b._turn - a._turn).slice(0, 60);
  }
  const dataDate = ASTRO_STRONG.date || META.dataDate || "";
  let metRank = 0;
  const shownRanks = shown.map(s => met(s) ? ++metRank : null);
  const tags = s => `<span class="as-tags">${[["周轉", isNum(s._turn) && s._turn >= ASTRO_STRONG.turn],
    ["量能", isNum(s._vol) && s._vol >= ASTRO_STRONG.vol],
    ["漲幅", isNum(s._pct) && s._pct >= ASTRO_STRONG.pct]]
    .map(([t, ok]) => `<i class="${ok ? "on" : ""}">${t}</i>`).join("")}</span>`;
  el.innerHTML = `
    <div class="panel astro-panel">
    <div class="astro-head"><h2><span class="astro-kicker">TARGET</span>籌碼強勢股鎖定</h2>
      <div class="astro-head-right"><span class="astro-datetime">資料時間 <b>${esc(dataDate.replaceAll("-", "/"))}</b> 盤後</span>
      <button class="astro-btn" id="as-refresh" type="button">⟳ 更新</button></div></div>
    <p class="astro-desc">上市＋上櫃普通股中，「周轉率、量能、漲幅」三項同時達標的個股</p>
    <div class="astro-statgrid">
      <div class="astro-stat"><span>鎖定目標</span><b>${rows.length}<small> 檔</small></b></div>
      <div class="astro-stat"><span>平均漲幅</span><b class="${cls(avg)}">${isNum(avg) ? signed(avg) : "—"}<small> %</small></b></div>
      <div class="astro-stat"><span>漲停鎖死</span><b class="up">${locked}<small> 檔</small></b></div>
      <div class="astro-stat"><span>合計成交量</span><b>${fmtInt(totVol)}<small> 張</small></b></div>
    </div>
    <div class="astro-query">
      <label class="astro-query-label" for="as-q">盤後報告查詢</label>
      <input id="as-q" type="search" placeholder="輸入代號或名稱，例如 6213 或 聯茂" value="${esc(ASTRO_STRONG.q)}">
      <select id="as-date" aria-label="查詢日期"><option value="">最新盤後</option>
        ${dates.map(d => `<option value="${d}" ${ASTRO_STRONG.date === d ? "selected" : ""}>${d}</option>`).join("")}</select>
      <button class="astro-btn" id="as-go" type="button">查看報告</button>
      <div class="astro-query-meta">共 ${all.length} 檔，資料日 ${esc(dataDate.replaceAll("-", "/"))} 盤後</div>
    </div>
    <div class="astro-controls">
      <label>周轉率 ≥ <input id="as-turn" type="number" min="0" step="1" value="${ASTRO_STRONG.turn}"> %</label>
      <label>成交量 ≥ <input id="as-vol" type="number" min="0" step="1000" value="${ASTRO_STRONG.vol}"> 張</label>
      <label>漲幅 ≥ <input id="as-pct" type="number" step="0.5" value="${ASTRO_STRONG.pct}"> %</label>
      <label class="as-check"><input id="as-all" type="checkbox" ${ASTRO_STRONG.showAll ? "checked" : ""}> 顯示未達標個股</label>
      <button class="astro-btn ghost" id="as-reset" type="button">回復預設</button>
    </div>
    ${shown.length ? `<div class="table-wrap"><table class="astro-table as-table"><thead><tr>
      <th>#</th><th>代碼 / 股票</th><th>產業</th><th>狀態</th><th>收盤價</th><th>漲跌</th><th>漲跌%</th><th>成交量(張)</th><th>成交值(億)</th><th>周轉率%</th><th>報告</th>
      </tr></thead><tbody>
      ${shown.map((s, i) => `<tr><td class="as-rank">${shownRanks[i] ? String(shownRanks[i]).padStart(2, "0") : "—"}</td>
        <td class="as-name"><span class="as-code">${esc(s.code)}</span> <b>${esc(s.name)}</b></td>
        <td class="as-ind">${esc((s.industry || "—").replace(/業$/, "").replace("電腦及週邊設備", "電腦週邊"))} <small>${esc(s.market || "")}</small></td>
        <td>${met(s) ? '<span class="as-locked">LOCKED</span>' : tags(s)}</td>
        <td class="${cls(s._pct)}">${fmt(s._close)}</td>
        <td class="${cls(s._chg)}">${isNum(s._chg) ? (s._chg > 0 ? "▲" : s._chg < 0 ? "▼" : "") + fmt(Math.abs(s._chg)) : "—"}</td>
        <td class="${s._pct >= 9.5 ? "as-limit-cell" : cls(s._pct)}">${isNum(s._pct) ? signed(s._pct) + "%" : "—"}</td>
        <td>${fmtInt(s._vol)}</td><td>${fmt(s._val)}</td>
        <td class="as-turn">${fmt(s._turn)}</td>
        <td><button type="button" class="astro-btn report-btn" data-report="${esc(s.code)}">盤後報告</button></td></tr>`).join("")}
      </tbody></table></div>`
      : '<p class="hint">目前門檻下沒有三項同時達標的股票，可放寬門檻再看。</p>'}
    <p class="astro-foot">周轉率＝當日成交股數 ÷ 已發行股數。排序：達標個股依周轉率由高到低。三個小標籤依序代表「周轉 / 量能 / 漲幅」是否達標。</p>
    </div>`;
  const bind = (id, key, num) => { const n = $(id); if (n) n.onchange = () => {
    ASTRO_STRONG[key] = num ? (parseFloat(n.value) || 0) : n.value; renderAstroStrong(); }; };
  bind("#as-turn", "turn", 1); bind("#as-vol", "vol", 1); bind("#as-pct", "pct", 1); bind("#as-date", "date");
  const q = $("#as-q");
  const go = () => {
    const v = q.value.trim();
    const hit = STOCKS.find(x => x.code === v) || STOCKS.find(x => x.name === v) ||
      STOCKS.find(x => x.name.includes(v));
    if (v && hit) { showStockReport(hit.code); return; }
    ASTRO_STRONG.q = v; renderAstroStrong();
  };
  if (q) q.onkeydown = e => { if (e.key === "Enter") go(); };
  const gb = $("#as-go"); if (gb) gb.onclick = go;
  const rf = $("#as-refresh"); if (rf) rf.onclick = () => astroManualRefresh(rf, renderAstroStrong);
  const al = $("#as-all"); if (al) al.onchange = () => { ASTRO_STRONG.showAll = al.checked; renderAstroStrong(); };
  el.querySelectorAll("[data-report]").forEach(b => b.onclick = () => showStockReport(b.dataset.report));
  const rs = $("#as-reset"); if (rs) rs.onclick = () => { ASTRO_STRONG = {turn: 10, vol: 10000, pct: 3, date: "", q: "", showAll: false}; renderAstroStrong(); };
}

/* ===== 盤後報告浮動視窗（自建公式，依日K計算） ===== */
function showStockReport(code, tab) {
  tab = tab || "short";
  const s = STOCKS.find(x => x.code === code);
  if (!s) return;
  let box = document.getElementById("astro-member-modal");
  if (!box) { box = document.createElement("div"); box.id = "astro-member-modal"; document.body.appendChild(box); }
  const dates = (KLINE && KLINE.dates) || [];
  const rows = ((KLINE && KLINE.series && KLINE.series[code]) || [])
    .map((k, i) => k ? {date: dates[i], o: k[0], h: k[1], l: k[2], c: k[3], v: k[4]} : null)
    .filter(r => r && isNum(r.c));
  const last = rows.at(-1), prev = rows.at(-2);
  const ma = n => rows.length >= n ? rows.slice(-n).reduce((a, r) => a + r.c, 0) / n : null;
  const win = n => rows.slice(-n);
  const hi = n => Math.max(...win(n).map(r => r.h));
  const lo = n => Math.min(...win(n).map(r => r.l));
  const chg = last && prev ? last.c - prev.c : null;
  const chgPct = last && prev && prev.c ? (last.c / prev.c - 1) * 100 : null;
  const vol5 = rows.length >= 6 ? rows.slice(-6, -1).reduce((a, r) => a + (r.v || 0), 0) / 5 : null;
  const volRatio = last && vol5 ? last.v / vol5 : null;
  // KD(9)
  let K = 50, D = 50;
  rows.forEach((r, i) => {
    const w = rows.slice(Math.max(0, i - 8), i + 1);
    const hh = Math.max(...w.map(x => x.h)), ll = Math.min(...w.map(x => x.l));
    const rsv = hh > ll ? (r.c - ll) / (hh - ll) * 100 : 50;
    K = K * 2 / 3 + rsv / 3; D = D * 2 / 3 + K / 3;
  });
  const days = tab === "wave" ? 20 : 10;
  const boxLo = rows.length ? lo(days) : null, boxHi = rows.length ? hi(days) : null;
  const boxPos = last && boxHi > boxLo ? (last.c - boxLo) / (boxHi - boxLo) * 100 : null;
  const starLo = rows.length >= 5 ? Math.min(...rows.slice(-5).map(r => r.l)) : null;
  const starHi = rows.length >= 5 ? Math.max(...rows.slice(-5, -1).map(r => r.h)) : null;
  const pStarLo = rows.length >= 6 ? Math.min(...rows.slice(-6, -1).map(r => r.l)) : null;
  const pStarHi = rows.length >= 6 ? Math.max(...rows.slice(-6, -1).map(r => r.h)) : null;
  const aboveStar = last && isNum(starHi) && last.c > starHi;
  const ma5 = ma(5), ma12 = ma(12), ma30 = ma(30);
  const bull = Math.max(0, Math.min(100,
    (boxPos || 50) * 0.6 + (ma5 && last.c > ma5 ? 15 : 0) + (ma12 && last.c > ma12 ? 15 : 0) +
    (ma30 && last.c > ma30 ? 10 : 0)));
  const money = Math.max(0, Math.min(100,
    50 + (isNum(chgPct) ? chgPct * 3 : 0) + (isNum(volRatio) ? (volRatio - 1) * 18 : 0)));
  const histPerf = n => {
    const rets = [];
    for (let i = n; i < rows.length - 5; i++) {
      const w = rows.slice(i - n, i);
      const hh = Math.max(...w.map(r => r.h));
      if (rows[i].c > hh) rets.push((rows[i + 5].c / rows[i].c - 1) * 100);
    }
    return {n: rets.length,
      avg: rets.length ? rets.reduce((a, b) => a + b, 0) / rets.length : null,
      win: rets.length ? rets.filter(r => r > 0).length / rets.length * 100 : null};
  };
  const bar = v => `<div class="report-bar"><i style="width:${fmt(v, 1)}%"></i></div>`;
  const cell = (label, val, sub) => `<div class="report-cell"><span>${label}</span><b>${val}</b>${sub ? `<small>${sub}</small>` : ""}</div>`;
  box.innerHTML = `<div class="astro-modal-backdrop" data-close-members></div>
    <div class="astro-modal report-modal" role="dialog" aria-label="${esc(s.name)}盤後報告">
      <div class="astro-modal-head"><div>
        <h3><span class="as-code">${esc(s.code)}</span> ${esc(s.name)} <small>${esc(s.market || "")}</small></h3>
        <p>${last ? esc(last.date.replaceAll("-", "/")) : ""} 盤後　開 ${fmt(last && last.o)}　高 ${fmt(last && last.h)}　低 ${fmt(last && last.l)}
          收 <b class="${cls(chg)}">${fmt(last && last.c)}</b>
          <span class="${cls(chg)}">${isNum(chg) ? (chg > 0 ? "▲" : chg < 0 ? "▼" : "") + fmt(Math.abs(chg)) : ""} (${isNum(chgPct) ? signed(chgPct) + "%" : "—"})</span><br>
          今量 ${fmtInt(last && last.v)} 張　5日均量 ${fmtInt(vol5)} 張　量比 ${fmt(volRatio)}</p></div>
        <button type="button" class="astro-btn" data-close-members>× 關閉</button></div>
      <div class="chip-tabs">
        <button type="button" class="${tab === "short" ? "active" : ""}" data-report-tab="short">短線盤後報告</button>
        <button type="button" class="${tab === "wave" ? "active" : ""}" data-report-tab="wave">波段報告（20 日）</button>
      </div>
      <div class="report-grid">
        ${cell("支撐壓力（S1 - R1）", `${fmt(last && last.l)} - ${fmt(last && last.h)}`,
          `樞紐 ${fmt(last && last.c)}　續強點 ${fmt(last && last.h)}`)}
        ${cell("星托星網（今日）", `${fmt(starLo)} - ${fmt(starHi)}`,
          aboveStar ? '<span class="up">▲ 星網</span>' : "星網")}
        ${cell("前日星托星網", `${fmt(pStarLo)} - ${fmt(pStarHi)}`, "星網")}
        ${cell(`股票箱（${days} 日）`, isNum(boxLo) ? `${fmt(boxLo)} - ${fmt(boxLo + (boxHi - boxLo) * .25)} - ${fmt(boxLo + (boxHi - boxLo) * .75)} - ${fmt(boxHi)}` : "—")}
        <div class="report-cell"><span>多方強度</span><b>${fmt(bull)}%</b>${bar(bull)}</div>
        <div class="report-cell"><span>資金動能</span><b>${fmt(money)}%</b>${bar(money)}</div>
        ${cell("均線 MA5 / MA12 / MA30", `${fmt(ma5)} / ${fmt(ma12)} / ${fmt(ma30)}`)}
        ${cell("KD（9 日）", `K ${fmt(K)} / D ${fmt(D)}`)}
      </div>
      <h4>[反轉分析]</h4>
      <ul class="report-list">
        <li>收盤 ${fmt(last && last.c)} ${aboveStar ? `站上星網 ${fmt(starHi)}，屬星網格局` : `未站上星網 ${fmt(starHi)}，仍在星托星網區間內`}。</li>
        <li>未來兩個交易日若有一日收盤站上續強點 ${fmt(last && last.h)}，強勢可望延續；若未站上，可能先回到盤整。</li>
      </ul>
      <h4>[${tab === "wave" ? "波段" : "短線"}技術觀察]</h4>
      <ul class="report-list">
        <li>股價位於股票箱${boxPos >= 66 ? "上半部" : boxPos >= 33 ? "中段" : "下半部"}（箱內位置 ${fmt(boxPos, 0)}%），須有效突破箱頂 ${fmt(boxHi)} 並守穩三日，才有機會挑戰上延 ${fmt(isNum(boxHi) && isNum(boxLo) ? boxHi + (boxHi - boxLo) * .25 : null)}。</li>
        <li>隔日收盤若跌破支撐 ${fmt(last && last.l)}，短線轉弱；站上壓力 ${fmt(last && last.h)}，延續強勢。</li>
      </ul>
      <details class="report-note"><summary>▶ 報告說明</summary>
        <p>支撐壓力＝當日低點／高點，樞紐＝收盤價；星托星網＝近 5 日低點與前 4 日高點區間；
        股票箱＝近 ${days} 日高低區間四分位；多方強度＝箱內位置與均線站上情形合成；
        資金動能＝漲幅與量比合成；KD 為 9 日隨機指標。以上為本站自建公式。</p></details>
      <p class="hint">本報告由程式依證交所、櫃買中心公開盤後資料以固定公式自動產生，僅描述技術面狀態，供研究參考，不構成任何投資建議、買賣推介或獲利保證。投資人應自行判斷並承擔風險。</p>
    </div>`;
  box.hidden = false;
  box.querySelectorAll("[data-close-members]").forEach(b => b.onclick = () => { box.hidden = true; });
  box.querySelectorAll("[data-report-tab]").forEach(b => b.onclick = () => showStockReport(code, b.dataset.reportTab));
}

function astroMiniTable(title, rows, cols) {
  return `<div class="panel"><h3>${title}</h3>${rows.length
    ? `<div class="table-wrap"><table class="data-table"><thead><tr>${cols.map(c => `<th>${c[0]}</th>`).join("")}</tr></thead>
       <tbody>${rows.map(s => `<tr>${cols.map(c => `<td>${c[1](s)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`
    : '<p class="hint">尚無資料</p>'}</div>`;
}
const astroName = s => `${esc(s.code)} <b>${esc(s.name)}</b>`; // 太空人名稱不連結
function renderAstroInstMargin() {
  const el = $("#astro-instmargin-body"); if (!el || !STOCKS.length) return;
  const ord = STOCKS.filter(s => /^\d{4}$/.test(s.code) && !isEtfStock(s));
  const sum = k => ord.reduce((a, s) => a + (isNum(s[k]) ? s[k] : 0), 0);
  const top = (k, n, dir) => ord.filter(s => isNum(s[k])).sort((a, b) => dir * (b[k] - a[k])).slice(0, n);
  const inst = MARKET.institutional || [];
  const amt = name => { const r = inst.find(x => x.name === name); return r ? r.amount : null; };
  el.innerHTML = `<div class="panel"><h2><span class="astro-kicker">FLOW</span>法人＋融資券</h2>
    <div class="astro-statgrid">
      <div class="astro-stat"><span>外資買賣超（上市）</span><b class="${cls(amt("外資"))}">${signed(amt("外資"))} 億</b></div>
      <div class="astro-stat"><span>投信買賣超</span><b class="${cls(amt("投信"))}">${signed(amt("投信"))} 億</b></div>
      <div class="astro-stat"><span>自營商買賣超</span><b class="${cls(amt("自營商"))}">${signed(amt("自營商"))} 億</b></div>
      <div class="astro-stat"><span>三大法人合計</span><b class="${cls(amt("合計"))}">${signed(amt("合計"))} 億</b></div>
      <div class="astro-stat"><span>融資餘額增減</span><b class="${cls(sum("marginChange"))}">${signed(sum("marginChange"), 0)} 張</b></div>
      <div class="astro-stat"><span>融券餘額增減</span><b class="${cls(sum("shortChange"))}">${signed(sum("shortChange"), 0)} 張</b></div>
    </div></div>
    <div class="astro-grid2">
    ${astroMiniTable("外資買超前 15", top("foreignNet", 15, 1), [["股票", astroName], ["外資(張)", s => `<span class="${cls(s.foreignNet)}">${signed(s.foreignNet, 0)}</span>`], ["漲跌%", s => pctHtml(s.changePct)]])}
    ${astroMiniTable("外資賣超前 15", top("foreignNet", 15, -1), [["股票", astroName], ["外資(張)", s => `<span class="${cls(s.foreignNet)}">${signed(s.foreignNet, 0)}</span>`], ["漲跌%", s => pctHtml(s.changePct)]])}
    ${astroMiniTable("投信買超前 15", top("trustNet", 15, 1), [["股票", astroName], ["投信(張)", s => `<span class="${cls(s.trustNet)}">${signed(s.trustNet, 0)}</span>`], ["漲跌%", s => pctHtml(s.changePct)]])}
    ${astroMiniTable("融資增加前 15（散戶追高）", top("marginChange", 15, 1), [["股票", astroName], ["融資增減(張)", s => `<span class="${cls(s.marginChange)}">${signed(s.marginChange, 0)}</span>`], ["融資餘額", s => fmtInt(s.marginBalance)], ["漲跌%", s => pctHtml(s.changePct)]])}
    ${astroMiniTable("融券增加前 15（空方布局）", top("shortChange", 15, 1), [["股票", astroName], ["融券增減(張)", s => `<span class="${cls(s.shortChange)}">${signed(s.shortChange, 0)}</span>`], ["券資比%", s => fmt(s.shortMarginRatio)], ["漲跌%", s => pctHtml(s.changePct)]])}
    ${astroMiniTable("券資比前 15（軋空潛力）", top("shortMarginRatio", 15, 1), [["股票", astroName], ["券資比%", s => fmt(s.shortMarginRatio)], ["融券餘額", s => fmtInt(s.shortBalance)], ["漲跌%", s => pctHtml(s.changePct)]])}
    </div>`;
}
function renderAstroBigHolder() {
  const el = $("#astro-bigholder-body"); if (!el || !STOCKS.length) return;
  const ord = STOCKS.filter(s => /^\d{4}$/.test(s.code) && !isEtfStock(s));
  const top = (k, n, dir) => ord.filter(s => isNum(s[k])).sort((a, b) => dir * (b[k] - a[k])).slice(0, n);
  const cols = k => [["股票", astroName], ["400張大戶%", s => fmt(s.bigHolder400Ratio)],
    ["月增減(pp)", s => `<span class="${cls(s.bigHolder400ChangePp)}">${signed(s.bigHolder400ChangePp)}</span>`],
    ["1000張大戶%", s => fmt(s.bigHolder1000Ratio)],
    ["外資持股%", s => fmt(s.foreignHoldingRatio)], ["外資月增減(pp)", s => `<span class="${cls(s.foreignHoldingChangePp)}">${signed(s.foreignHoldingChangePp)}</span>`]];
  el.innerHTML = `<div class="panel"><h2><span class="astro-kicker">HOLDERS</span>大戶持股</h2>
    <p class="hint">400 張以上大戶持股比率與外資持股比率的月變化：比率上升代表籌碼往大戶集中。</p></div>
    <div class="astro-grid2">
    ${astroMiniTable("大戶持股增加前 20（籌碼集中）", top("bigHolder400ChangePp", 20, 1), cols())}
    ${astroMiniTable("大戶持股減少前 20（籌碼鬆動）", top("bigHolder400ChangePp", 20, -1), cols())}
    ${astroMiniTable("外資持股增加前 20", top("foreignHoldingChangePp", 20, 1), cols())}
    ${astroMiniTable("外資持股比率前 20", top("foreignHoldingRatio", 20, 1), cols())}
    </div>`;
}
const ASTRO_CHIP_PRESETS = [
  ["主力買超＋家數差為負＋集中度高", s => isNum(s.brokerMainNet) && s.brokerMainNet > 0 && isNum(s.brokerBuySellDiff) && s.brokerBuySellDiff < 0 && isNum(s.chipConcentration) && s.chipConcentration >= 5],
  ["外資投信同買", s => isNum(s.foreignNet) && s.foreignNet > 0 && isNum(s.trustNet) && s.trustNet > 0],
  ["法人買＋融資減（籌碼乾淨）", s => isNum(s.instNet) && s.instNet > 0 && isNum(s.marginChange) && s.marginChange < 0],
  ["大戶增＋外資增", s => isNum(s.bigHolder400ChangePp) && s.bigHolder400ChangePp > 0 && isNum(s.foreignHoldingChangePp) && s.foreignHoldingChangePp > 0],
  ["量增價漲＋站上月線", s => isNum(s.volumeRatio) && s.volumeRatio >= 2 && isNum(s.changePct) && s.changePct >= 3 && s.aboveMa20],
  ["融券大增＋股價強勢（軋空）", s => isNum(s.shortChange) && s.shortChange > 0 && isNum(s.shortMarginRatio) && s.shortMarginRatio >= 20 && isNum(s.changePct) && s.changePct > 0],
];
let ASTRO_CHIP_SEL = 0;
function renderAstroChipScreen() {
  const el = $("#astro-chipscreen-body"); if (!el || !STOCKS.length) return;
  const [label, fn] = ASTRO_CHIP_PRESETS[ASTRO_CHIP_SEL];
  const rows = STOCKS.filter(s => /^\d{4}$/.test(s.code) && !isEtfStock(s) && fn(s)) // 策略結果不含ETF
    .sort((a, b) => (b.turnoverValue || 0) - (a.turnoverValue || 0)).slice(0, 60);
  el.innerHTML = `<div class="panel"><h2><span class="astro-kicker">SCREEN</span>籌碼選股</h2>
    <div class="astro-controls">${ASTRO_CHIP_PRESETS.map((p, i) =>
      `<button class="btn ${i === ASTRO_CHIP_SEL ? "btn-primary" : ""}" data-chip-preset="${i}" type="button">${p[0]}</button>`).join("")}</div>
    <p class="hint">「${label}」符合 ${rows.length} 檔（依成交值排序，最多顯示 60 檔）。點股票名稱看個股頁。</p>
    ${rows.length ? `<div class="table-wrap"><table class="data-table"><thead><tr>
      <th>股票</th><th>產業</th><th>收盤</th><th>漲跌%</th><th>成交量(張)</th><th>主力(張)</th><th>家數差</th><th>集中度%</th><th>外資(張)</th><th>投信(張)</th><th>融資增減</th><th>融券增減</th>
      </tr></thead><tbody>${rows.map(s => `<tr><td>${astroName(s)}</td><td>${esc(s.industry || "—")}</td>
      <td>${fmt(s.close)}</td><td>${pctHtml(s.changePct)}</td><td>${fmtInt(s.volume)}</td>
      <td class="${cls(s.brokerMainNet)}">${signed(s.brokerMainNet, 0)}</td>
      <td class="${cls(s.brokerBuySellDiff)}">${signed(s.brokerBuySellDiff, 0)}</td>
      <td>${fmt(s.chipConcentration)}</td>
      <td class="${cls(s.foreignNet)}">${signed(s.foreignNet, 0)}</td>
      <td class="${cls(s.trustNet)}">${signed(s.trustNet, 0)}</td>
      <td class="${cls(s.marginChange)}">${signed(s.marginChange, 0)}</td>
      <td class="${cls(s.shortChange)}">${signed(s.shortChange, 0)}</td></tr>`).join("")}
      </tbody></table></div>` : '<p class="hint">目前沒有符合的股票。</p>'}
    </div>`;
  el.querySelectorAll("[data-chip-preset]").forEach(b => b.onclick = () => {
    ASTRO_CHIP_SEL = +b.dataset.chipPreset; renderAstroChipScreen(); });
}
let DERIV = null, DERIV_LOADING = false;
async function renderAstroDerivatives() {
  const optEl = $("#astro-options-body"), futEl = $("#astro-futures-body");
  if (!optEl && !futEl) return;
  if (!DERIV && !DERIV_LOADING) {
    DERIV_LOADING = true;
    try { DERIV = await (await fetch("data/derivatives.json", {cache: "no-cache"})).json(); }
    catch (e) { DERIV = {days: []}; }
    DERIV_LOADING = false;
  }
  const days = (DERIV && DERIV.days) || [];
  const last = days[days.length - 1], prev = days[days.length - 2];
  const empty = what => `<div class="panel"><h2>${what}</h2>
    <p class="hint">期權籌碼資料將於下一個交易日盤後自動更新後顯示（每日自動抓取，之後每天更新）。</p></div>`;
  if (futEl) {
    if (!last || !(last.futures || []).length) futEl.innerHTML = empty("📈 期貨多空");
    else {
      const nameMap = {TX: "臺股期貨（大台）", MTX: "小型臺指（小台）", TMF: "微型臺指（微台）"};
      const rows = last.futures.filter(r => nameMap[r.contract]);
      const prevNet = (c, item) => { const r = ((prev || {}).futures || []).find(x => x.contract === c && x.item === item); return r ? r.oiNet : null; };
      const foreignTx = rows.find(r => r.contract === "TX" && /外資/.test(r.item));
      const equiv = rows.filter(r => /外資/.test(r.item)).reduce((a, r) =>
        a + (isNum(r.oiNet) ? r.oiNet * (r.contract === "TX" ? 1 : r.contract === "MTX" ? 0.25 : 0.05) : 0), 0);
      futEl.innerHTML = `<div class="panel"><h2><span class="astro-kicker">FUTURES</span>期貨多空</h2>
        <p class="hint">${esc(last.date)} 三大法人未平倉淨口數：正值淨多單、負值淨空單。</p>
        <div class="astro-statgrid">
          <div class="astro-stat"><span>外資大台未平倉淨額</span><b class="${cls(foreignTx && foreignTx.oiNet)}">${foreignTx ? signed(foreignTx.oiNet, 0) + " 口" : "—"}</b></div>
          <div class="astro-stat"><span>外資換算大台等值</span><b class="${cls(equiv)}">${signed(Math.round(equiv), 0)} 口</b></div>
        </div>
        <div class="table-wrap"><table class="data-table"><thead><tr>
          <th>契約</th><th>身份別</th><th>未平倉淨口數</th><th>較前日增減</th><th>當日交易淨口數</th></tr></thead><tbody>
          ${rows.map(r => { const p = prevNet(r.contract, r.item);
            const d = isNum(r.oiNet) && isNum(p) ? r.oiNet - p : null;
            return `<tr><td>${nameMap[r.contract]}</td><td>${esc(r.item)}</td>
              <td class="${cls(r.oiNet)}"><b>${signed(r.oiNet, 0)}</b></td>
              <td class="${cls(d)}">${signed(d, 0)}</td>
              <td class="${cls(r.tradeNet)}">${signed(r.tradeNet, 0)}</td></tr>`; }).join("")}
          </tbody></table></div></div>`;
    }
  }
  if (optEl) {
    if (!last || (!last.putCall && !(last.options || []).length)) optEl.innerHTML = empty("🎲 選擇權籌碼");
    else {
      const pc = last.putCall || {};
      const rows = (last.options || []).filter(r => /TXO|臺指/.test(r.contract || ""));
      optEl.innerHTML = `<div class="panel"><h2><span class="astro-kicker">OPTIONS</span>選擇權籌碼</h2>
        <p class="hint">${esc(last.date)} 臺指選擇權 Put/Call 與三大法人買賣權未平倉。</p>
        <div class="astro-statgrid">
          <div class="astro-stat"><span>Put/Call 未平倉比</span><b>${fmt(pc.oiRatio)}%</b></div>
          <div class="astro-stat"><span>Put 未平倉</span><b>${fmtInt(pc.putOi)} 口</b></div>
          <div class="astro-stat"><span>Call 未平倉</span><b>${fmtInt(pc.callOi)} 口</b></div>
          <div class="astro-stat"><span>Put/Call 成交量比</span><b>${fmt(pc.volRatio)}%</b></div>
        </div>
        ${rows.length ? `<div class="table-wrap"><table class="data-table"><thead><tr>
          <th>買賣權</th><th>身份別</th><th>未平倉淨口數</th><th>未平倉淨金額(億)</th><th>當日交易淨口數</th></tr></thead><tbody>
          ${rows.map(r => `<tr><td>${esc(r.callPut || "")}</td><td>${esc(r.item)}</td>
            <td class="${cls(r.oiNet)}"><b>${signed(r.oiNet, 0)}</b></td>
            <td class="${cls(r.oiValue)}">${isNum(r.oiValue) ? signed(r.oiValue / 100000) : "—"}</td>
            <td class="${cls(r.tradeNet)}">${signed(r.tradeNet, 0)}</td></tr>`).join("")}
          </tbody></table></div>` : ""}
        <p class="hint">判讀：外資買 Call 偏多、買 Put 偏空或避險；Put/Call 比上升代表避險/看空部位增加。</p></div>`;
    }
  }
}

function renderAstroAll() {
  if (!astroAllowed()) { clearAstroDom(); return; }
  setTimeout(() => bindCrossHover(document), 0);
  if (!STOCKS.length) return;
  // 大盤戰況/盤後看盤/雷達/流向/領漲只在太空人首頁內嵌顯示，不另繪 hidden section
  renderAstroHome();
  renderAstroStrong(); renderAstroInstMargin(); renderAstroBigHolder(); renderAstroChipScreen(); renderAstroDerivatives();
  if (!KLINE) loadDetailData().then(() => renderAstroAll());
}
function renderAstroHome() {
  const el = $("#astro-home-body"); if (!el) return;
  const idx = effectiveIndices()[0] || {};
  const b = (MARKET && MARKET.breadth) || {};
  const inds = astroIndustries();
  const top = [...inds].sort((a,b2) => b2.changePct - a.changePct)[0];
  const links = ASTRO_FEATURES.filter(([v]) => v !== "astro-home" && canView(v))
    .map(([v,label]) => `<button type="button" data-go-view="${v}">${label}</button>`).join("");
  el.innerHTML = `<div class="panel"><h3><span class="astro-kicker">RADAR</span>太空人首頁 <span class="hint">${astroDateLabel()}</span></h3>
    <div class="cards">
      <div class="card"><div class="label">加權指數</div><div class="value">${fmt(idx.value)}</div>
        <div class="sub">${isNum(idx.changePct) ? pctHtml(idx.changePct) : "—"}</div></div>
      <div class="card"><div class="label">漲跌家數（上市＋上櫃）</div>
        <div class="value"><span class="up">${fmtInt(b.up)}</span> / <span class="down">${fmtInt(b.down)}</span></div>
        <div class="sub">平盤 ${fmtInt(b.flat)}・漲停 ${fmtInt(b.limitUp)}・跌停 ${fmtInt(b.limitDown)}</div></div>
      <div class="card"><div class="label">今日領漲產業</div><div class="value" style="font-size:24px">${top ? esc(top.name) : "—"}</div>
        <div class="sub">${top ? pctHtml(top.changePct) + "・成交值 " + fmt(top.turnover,0) + " 億" : ""}</div></div>
      <div class="card"><div class="label">資金最大產業</div><div class="value" style="font-size:24px">${inds[0] ? esc(inds[0].name) : "—"}</div>
        <div class="sub">${inds[0] ? fmt(inds[0].turnover,0) + " 億・" + pctHtml(inds[0].changePct) : ""}</div></div>
    </div>
    <div class="zone-links">${links}</div>
    <p class="hint">盤後雷達：太空人首頁、大盤戰況、盤後看盤、產業資金雷達、細產業資金流向、今日領漲產業、籌碼強勢股、選擇權籌碼、法人＋融資券、期貨多空、大戶持股、籌碼選股。</p></div>`;
}
function renderAstroBattle() {
  const el = $("#astro-battle-body"); if (!el) return;
  const rows = astroOrdinary();
  const buckets = [
    ["漲停（≥9.5%）", x => x.changePct >= 9.5, "#f43f5e"],
    ["漲 5～9.5%", x => x.changePct >= 5 && x.changePct < 9.5, "#fb7185"],
    ["漲 2～5%", x => x.changePct >= 2 && x.changePct < 5, "#fda4af"],
    ["漲 0～2%", x => x.changePct > 0 && x.changePct < 2, "#fecdd3"],
    ["平盤", x => x.changePct === 0, "#94a3b8"],
    ["跌 0～2%", x => x.changePct < 0 && x.changePct > -2, "#bbf7d0"],
    ["跌 2～5%", x => x.changePct <= -2 && x.changePct > -5, "#86efac"],
    ["跌 5～9.5%", x => x.changePct <= -5 && x.changePct > -9.5, "#4ade80"],
    ["跌停（≤-9.5%）", x => x.changePct <= -9.5, "#16a34a"]];
  const counts = buckets.map(([label,test,color]) => ({label,color,n:rows.filter(test).length}));
  const max = Math.max(1, ...counts.map(c => c.n));
  const up = rows.filter(x => x.changePct > 0).length, down = rows.filter(x => x.changePct < 0).length;
  const turn = rows.reduce((a,x) => a + (x.turnoverValue || 0), 0);
  el.innerHTML = `<div class="panel"><h3><span class="astro-kicker">BATTLE</span>大盤戰況 <span class="hint">上市＋上櫃普通股漲跌分布・${astroDateLabel()}</span></h3>
    <div class="cards">
      <div class="card"><div class="label">上漲 / 下跌</div><div class="value"><span class="up">${up}</span> / <span class="down">${down}</span></div>
      <div class="sub">${up > down ? "全面進攻" : up < down ? "賣壓較重" : "多空拉鋸"}</div></div>
      <div class="card"><div class="label">普通股成交值合計</div><div class="value">${fmt(turn,0)} 億</div><div class="sub">涵蓋 ${rows.length} 檔</div></div>
    </div>
    ${counts.map(c => `<div class="astro-bucket"><span>${c.label}</span>
      <span class="bar"><i style="width:${(c.n/max*100).toFixed(1)}%;background:${c.color}"></i></span>
      <b>${c.n} 檔</b></div>`).join("")}
    <p class="hint">先看今天是全面進攻還是局部突襲：漲停家數與跌停家數差距越大，方向越明確。</p></div>`;
}
function astroMA(arr, n) {
  return arr.map((_,i) => i + 1 < n ? null :
    arr.slice(i+1-n, i+1).reduce((a,b) => a+b, 0) / n);
}
function astroKD(rows) {
  let k = 50, d = 50; const out = [];
  rows.forEach((r,i) => {
    const win = rows.slice(Math.max(0,i-8), i+1);
    const hi = Math.max(...win.map(x => x.high)), lo = Math.min(...win.map(x => x.low));
    const rsv = hi === lo ? 50 : (r.close - lo) / (hi - lo) * 100;
    k = k * 2/3 + rsv / 3; d = d * 2/3 + k / 3;
    out.push({k, d});
  });
  return out;
}
function astroRSI(closes, n) {
  const out = Array(closes.length).fill(null);
  if (closes.length <= n) return out;
  let gain = 0, loss = 0;
  for (let i = 1; i <= n; i++) { const ch = closes[i] - closes[i-1];
    if (ch > 0) gain += ch; else loss -= ch; }
  gain /= n; loss /= n;
  out[n] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  for (let i = n + 1; i < closes.length; i++) {
    const ch = closes[i] - closes[i-1];
    gain = (gain * (n - 1) + Math.max(ch, 0)) / n;
    loss = (loss * (n - 1) + Math.max(-ch, 0)) / n;
    out[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  }
  return out;
}
function astroSeries() {
  if (!astroChartCode) {
    const rows = ((MARKET && MARKET.taiexSeries) || []).slice(-260)
      .map(r => ({date:r.date, open:r.open, high:r.high, low:r.low, close:r.close, volume:null}));
    return {name:"加權指數", rows};
  }
  const s = STOCKS.find(x => x.code === astroChartCode);
  const dates = (KLINE && KLINE.dates) || [], arr = (KLINE && KLINE.series && KLINE.series[astroChartCode]) || [];
  const rows = dates.map((date,i) => arr[i] ? {date, open:arr[i][0], high:arr[i][1], low:arr[i][2], close:arr[i][3], volume:arr[i][4]} : null)
    .filter(Boolean).slice(-400);
  return {name: s ? `${s.name}（${s.code}）` : astroChartCode, rows};
}
function drawAstroChart() {
  const cv = $("#astro-chart-canvas"); if (!cv || !MARKET) return;
  const list = $("#astro-stock-list");
  if (list && !list.options.length)
    list.innerHTML = STOCKS.map(x => `<option value="${esc(x.code)} ${esc(x.name)}"></option>`).join("");
  const {name, rows} = astroSeries();
  const info = $("#astro-chart-info");
  if (!rows.length) { if (info) info.textContent = "K線資料載入中…"; return; }
  const last = rows.at(-1), prev = rows.at(-2);
  const chg = prev && prev.close ? (last.close / prev.close - 1) * 100 : null;
  const closes = rows.map(r => r.close);
  const ma5 = astroMA(closes,5), ma10 = astroMA(closes,10), ma20 = astroMA(closes,20);
  const kd = astroKD(rows), rsi6 = astroRSI(closes,6), rsi12 = astroRSI(closes,12);
  if (info) info.innerHTML = `<b>${esc(name)}</b> ${last.date} 收 ${fmt(last.close)} ${isNum(chg) ? pctHtml(chg) : ""}` +
    `・MA5 ${fmt(ma5.at(-1))}・MA10 ${fmt(ma10.at(-1))}・MA20 ${fmt(ma20.at(-1))}` +
    `・K ${fmt(kd.at(-1).k,1)}・D ${fmt(kd.at(-1).d,1)}・RSI6 ${fmt(rsi6.at(-1),1)}・RSI12 ${fmt(rsi12.at(-1),1)}` +
    (isNum(last.volume) ? `・量 ${fmtInt(last.volume)} 張` : "");
  const ctx = cv.getContext("2d"), W = cv.width, H = cv.height;
  const dark = currentTheme() === "dark";
  const axis = dark ? "#93a1bd" : "#5b6785", grid = dark ? "rgba(148,163,184,.18)" : "rgba(100,116,139,.22)";
  ctx.clearRect(0,0,W,H); ctx.font = "15px sans-serif";
  const L = 78, R = 24, pw = W - L - R;
  const panels = [{y:26,h:330,label:"K線＋MA5/10/20"},{y:386,h:92,label:"成交量"},
                  {y:506,h:82,label:"KD"},{y:616,h:82,label:"RSI 6/12"}];
  const X = i => L + (rows.length === 1 ? pw/2 : i / (rows.length - 1) * pw);
  const drawPanel = (p, min, max, fmtY) => {
    ctx.strokeStyle = grid; ctx.fillStyle = axis; ctx.textAlign = "left";
    ctx.fillText(p.label, L, p.y - 6);
    [0,.5,1].forEach(t => { const y = p.y + p.h * t;
      ctx.beginPath(); ctx.moveTo(L,y); ctx.lineTo(L+pw,y); ctx.stroke();
      ctx.textAlign = "right"; ctx.fillText(fmtY(max - (max-min)*t), L-8, y+5); ctx.textAlign = "left"; });
    return v => p.y + (max - v) / (max - min || 1) * p.h;
  };
  let hi = Math.max(...rows.map(r => r.high)), lo = Math.min(...rows.map(r => r.low));
  const pad = (hi-lo) * .06 || 1; hi += pad; lo -= pad;
  const Y = drawPanel(panels[0], lo, hi, v => fmt(v,0));
  const bw = Math.max(1.5, pw / rows.length * .62);
  rows.forEach((r,i) => {
    const up = r.close >= r.open, c = up ? "#f43f5e" : "#22c55e";
    ctx.strokeStyle = c; ctx.fillStyle = c;
    ctx.beginPath(); ctx.moveTo(X(i), Y(r.high)); ctx.lineTo(X(i), Y(r.low)); ctx.stroke();
    const y1 = Y(Math.max(r.open,r.close)), y2 = Y(Math.min(r.open,r.close));
    ctx.fillRect(X(i)-bw/2, y1, bw, Math.max(1.5, y2-y1));
  });
  [[ma5,"#f59e0b"],[ma10,"#38bdf8"],[ma20,"#a78bfa"]].forEach(([ma,c]) => {
    ctx.strokeStyle = c; ctx.lineWidth = 1.8; ctx.beginPath(); let started = false;
    ma.forEach((v,i) => { if (!isNum(v)) return;
      if (!started) { ctx.moveTo(X(i),Y(v)); started = true; } else ctx.lineTo(X(i),Y(v)); });
    ctx.stroke(); ctx.lineWidth = 1;
  });
  const vols = rows.map(r => r.volume || 0), vmax = Math.max(1, ...vols);
  const Yv = drawPanel(panels[1], 0, vmax, v => fmtInt(v));
  rows.forEach((r,i) => { if (!r.volume) return;
    ctx.fillStyle = r.close >= r.open ? "rgba(244,63,94,.75)" : "rgba(34,197,94,.75)";
    ctx.fillRect(X(i)-bw/2, Yv(r.volume), bw, panels[1].y + panels[1].h - Yv(r.volume)); });
  const line = (vals, p, min, max, c) => {
    const Yp = drawPanel(p, min, max, v => fmt(v,0));
    ctx.strokeStyle = c; ctx.lineWidth = 1.8; ctx.beginPath(); let started = false;
    vals.forEach((v,i) => { if (!isNum(v)) return;
      if (!started) { ctx.moveTo(X(i),Yp(v)); started = true; } else ctx.lineTo(X(i),Yp(v)); });
    ctx.stroke(); ctx.lineWidth = 1;
  };
  line(kd.map(x => x.k), panels[2], 0, 100, "#38bdf8");
  // D 線同面板疊加（不重畫格線）
  (() => { const p = panels[2], Yp = v => p.y + (100-v)/100*p.h;
    ctx.strokeStyle = "#f59e0b"; ctx.lineWidth = 1.8; ctx.beginPath();
    kd.forEach((x,i) => i ? ctx.lineTo(X(i),Yp(x.d)) : ctx.moveTo(X(i),Yp(x.d))); ctx.stroke(); ctx.lineWidth = 1; })();
  line(rsi6, panels[3], 0, 100, "#f43f5e");
  (() => { const p = panels[3], Yp = v => p.y + (100-v)/100*p.h;
    ctx.strokeStyle = "#2dd4bf"; ctx.lineWidth = 1.8; ctx.beginPath(); let started = false;
    rsi12.forEach((v,i) => { if (!isNum(v)) return;
      if (!started) { ctx.moveTo(X(i),Yp(v)); started = true; } else ctx.lineTo(X(i),Yp(v)); });
    ctx.stroke(); ctx.lineWidth = 1; })();
  ctx.fillStyle = axis; ctx.textAlign = "center";
  [0, Math.floor(rows.length/2), rows.length-1].forEach(i =>
    ctx.fillText(rows[i].date.slice(5).replace("-","/"), X(i), H - 6));
}
function drawBubble3D(ctx, x, y, r, up) {
  // 立體圓滑泡泡：底部陰影＋球面漸層＋左上高光＋邊緣反光
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(x, y + r * 0.92, r * 0.82, r * 0.22, 0, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(15,23,42,.18)"; ctx.fill();
  const g = ctx.createRadialGradient(x - r * 0.38, y - r * 0.42, r * 0.12, x, y, r * 1.05);
  if (up) {
    g.addColorStop(0, "rgba(255,214,221,.96)");
    g.addColorStop(0.35, "rgba(251,113,133,.82)");
    g.addColorStop(0.75, "rgba(225,29,72,.72)");
    g.addColorStop(1, "rgba(159,18,57,.78)");
  } else {
    g.addColorStop(0, "rgba(209,250,229,.96)");
    g.addColorStop(0.35, "rgba(74,222,128,.80)");
    g.addColorStop(0.75, "rgba(22,163,74,.70)");
    g.addColorStop(1, "rgba(21,101,52,.78)");
  }
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = g; ctx.fill();
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = up ? "rgba(159,18,57,.65)" : "rgba(21,101,52,.65)";
  ctx.stroke();
  const hg = ctx.createRadialGradient(x - r * 0.4, y - r * 0.48, 1, x - r * 0.4, y - r * 0.48, r * 0.55);
  hg.addColorStop(0, "rgba(255,255,255,.85)");
  hg.addColorStop(1, "rgba(255,255,255,0)");
  ctx.beginPath();
  ctx.ellipse(x - r * 0.38, y - r * 0.46, r * 0.42, r * 0.26, -0.6, 0, Math.PI * 2);
  ctx.fillStyle = hg; ctx.fill();
  ctx.restore();
}
function renderAstroRadar() {
  const el = $("#astro-radar-body"); if (!el) return;
  const inds = astroIndustries();
  el.innerHTML = `<div class="panel"><h3><span class="astro-kicker">RADAR</span>產業資金雷達 <span class="hint">橫軸＝成交值加權漲跌幅，縱軸＝資金規模（億，對數），泡泡越大資金越多・${astroDateLabel()}</span></h3>
    <div class="chart-wrap"><canvas id="astro-bubble" width="1180" height="620"></canvas></div>
    <div class="table-wrap"><table class="astro-table"><thead><tr><th>產業</th><th>漲跌家數</th><th>漲跌%</th><th>成交值（億）</th><th>占比</th><th>領頭股</th><th>領頭股漲幅</th></tr></thead>
    <tbody>${inds.map((a,i) => `<tr><td><button class="stock-link" data-members="${i}"><b>${esc(a.name)}</b></button>${a.category?` <span class="hint">${esc(a.category)}</span>`:""}</td><td>${pctHtml(a.changePct)}</td><td>${fmt(a.turnover,0)}</td>
      <td><span class="up">${a.up}</span> / <span class="down">${a.down}</span></td>
      <td>${a.leader ? `<b>${esc(a.leader.name)}</b> ${pctHtml(a.leader.changePct)}` : "—"}</td></tr>`).join("")}</tbody></table></div></div>`;
  const cv = $("#astro-bubble"); if (!cv || !inds.length) return;
  const ctx = cv.getContext("2d"), W = cv.width, H = cv.height;
  const dark = currentTheme() === "dark", axis = dark ? "#93a1bd" : "#5b6785";
  const L = 92, R = 36, T = 34, B = 58, pw = W-L-R, ph = H-T-B;
  const xs = inds.map(a => a.changePct);
  let xmin = Math.min(-1, ...xs), xmax = Math.max(1, ...xs);
  const xpad = (xmax-xmin)*.12; xmin -= xpad; xmax += xpad;
  const logs = inds.map(a => Math.log10(Math.max(1,a.turnover)));
  let ymin = Math.min(...logs), ymax = Math.max(...logs);
  const ypad = (ymax-ymin)*.15 || .2; ymin -= ypad; ymax += ypad;
  const X = v => L + (v-xmin)/(xmax-xmin)*pw;
  const Y = v => T + (ymax-Math.log10(Math.max(1,v)))/(ymax-ymin)*ph;
  ctx.clearRect(0,0,W,H); ctx.font = "15px sans-serif";
  ctx.strokeStyle = dark ? "rgba(148,163,184,.25)" : "rgba(100,116,139,.3)";
  ctx.fillStyle = axis; ctx.textAlign = "center";
  for (let i = 0; i <= 4; i++) { const v = xmin + (xmax-xmin)*i/4, x = X(v);
    ctx.beginPath(); ctx.moveTo(x,T); ctx.lineTo(x,T+ph); ctx.stroke();
    ctx.fillText(signed(v,1)+"%", x, H-28); }
  ctx.textAlign = "right";
  for (let i = 0; i <= 4; i++) { const lv = ymin + (ymax-ymin)*i/4, y = T + (ymax-lv)/(ymax-ymin)*ph;
    ctx.beginPath(); ctx.moveTo(L,y); ctx.lineTo(L+pw,y); ctx.stroke();
    ctx.fillText(fmt(Math.pow(10,lv),0)+"億", L-8, y+5); }
  ctx.strokeStyle = axis; ctx.beginPath(); ctx.moveTo(X(0),T); ctx.lineTo(X(0),T+ph); ctx.stroke();
  const tmax = Math.max(...inds.map(a => a.turnover));
  [...inds].sort((a,b) => b.turnover-a.turnover).forEach(a => {
    const r = 12 + 44 * Math.sqrt(a.turnover/tmax);
    drawBubble3D(ctx, X(a.changePct), Y(a.turnover), r, a.changePct >= 0);
    ctx.fillStyle = dark ? "#e8edf7" : "#17203a"; ctx.textAlign = "center";
    ctx.font = (r > 30 ? "bold 16px" : "13px") + " sans-serif";
    ctx.fillText(a.name.replace(/業$/,""), X(a.changePct), Y(a.turnover)+5);
    ctx.font = "15px sans-serif";
  });
}
function renderAstroFlow() {
  const el = $("#astro-flow-body"); if (!el) return;
  if (!KLINE) { el.innerHTML = '<div class="panel"><h3><span class="astro-kicker">FLOW</span>細產業資金流向排行</h3><p class="hint">前一交易日成交值載入中…</p></div>'; return; }
  const dates = KLINE.dates || [];
  const prevTurn = new Map(); let prevTotal = 0;
  astroStocks().forEach(x => {
    const arr = (KLINE.series || {})[x.code] || [];
    const prev = arr.length >= 2 ? arr[arr.length-2] : null;
    if (!prev || !isNum(prev[3]) || !isNum(prev[4])) return;
    const v = prev[4] * prev[3] / 100000; // 張×收盤價→億（估算）
    prevTurn.set(x.industry, (prevTurn.get(x.industry) || 0) + v); prevTotal += v;
  });
  const inds = astroIndustries();
  const total = inds.reduce((a,x) => a+x.turnover, 0);
  const rows = inds.map(a => {
    const share = total ? a.turnover/total*100 : 0;
    const pshare = prevTotal ? (prevTurn.get(a.name)||0)/prevTotal*100 : 0;
    return {...a, share, pp: share-pshare};
  }).sort((a,b) => b.pp-a.pp);
  el.innerHTML = `<div class="panel"><h3><span class="astro-kicker">FLOW</span>細產業資金流向排行 <span class="hint">成交占比變化（pp，紅流入、綠流出）・${astroDateLabel()}；前日成交值以量×收盤估算</span></h3>
    <div class="table-wrap"><table class="astro-table"><thead><tr><th>產業</th><th>占比變化</th><th>今日占比</th><th>成交值（億）</th><th>加權漲跌幅</th></tr></thead>
    <tbody>${rows.map(a => `<tr><td>${esc(a.name)}</td>
      <td><span class="flow-pp ${cls(a.pp)}">${signed(a.pp,2)} pp</span></td>
      <td>${fmt(a.share,2)}%</td><td>${fmt(a.turnover,0)}</td><td>${pctHtml(a.changePct)}</td></tr>`).join("")}</tbody></table></div></div>`;
}
function renderAstroLeaders() {
  const el = $("#astro-leaders-body"); if (!el) return;
  const top = [...astroIndustries()].sort((a,b) => b.changePct-a.changePct).slice(0,5);
  el.innerHTML = `<div class="panel"><h3><span class="astro-kicker">LEADERS</span>今日領漲產業 <span class="hint">上市＋上櫃產業依成交值加權漲幅前五・${astroDateLabel()}</span></h3>
    <div class="astro-grid">${top.map((a,i) => `<div class="card">
      <div class="label">第 ${i+1} 名</div><div class="value" style="font-size:25px">${esc(a.name)}</div>
      <div class="sub">${pctHtml(a.changePct)}・成交值 ${fmt(a.turnover,0)} 億・漲 ${a.up} / 跌 ${a.down}</div>
      <div class="sub">領頭股：${a.leader ? `<b>${esc(a.leader.name)}（${esc(a.leader.code)}）</b> ${pctHtml(a.leader.changePct)}` : "—"}</div>
    </div>`).join("")}</div></div>`;
}
document.addEventListener("click", (e) => {
  if (e.target.id === "astro-stock-index") {
    astroChartCode = ""; const inp = $("#astro-stock-search"); if (inp) inp.value = "";
    drawAstroChart();
  }
  if (e.target.id === "astro-stock-go") {
    const q = ($("#astro-stock-search").value || "").trim();
    if (!q) { astroChartCode = ""; drawAstroChart(); return; }
    const hit = STOCKS.find(x => x.code === q.split(/\s+/)[0]) ||
                STOCKS.find(x => x.name === q) || STOCKS.find(x => x.name.includes(q));
    if (!hit) { $("#astro-chart-info").textContent = "找不到這檔股票，請輸入股號或名稱。"; return; }
    astroChartCode = hit.code;
    loadDetailData().then(drawAstroChart);
  }
});


/* ===== 太空人照截圖版面（CHIP 01~04／SCAN 00~03／選擇權觀測站）自建 ===== */
let ASTRO_INST_HIST = null, ASTRO_MARGIN_HIST = null, ASTRO_HIST_LOADING = false;
async function astroLoadHist() {
  if (ASTRO_HIST_LOADING) return; ASTRO_HIST_LOADING = true;
  try { if (!ASTRO_INST_HIST) ASTRO_INST_HIST = await (await fetch("data/inst_history.json", {cache:"no-cache"})).json(); } catch(e) { ASTRO_INST_HIST = {dates:[],series:{}}; }
  try { if (!ASTRO_MARGIN_HIST) ASTRO_MARGIN_HIST = await (await fetch("data/margin_history.json", {cache:"no-cache"})).json(); } catch(e) { ASTRO_MARGIN_HIST = {days:[]}; }
  ASTRO_HIST_LOADING = false;
  renderAstroInstMargin(); renderAstroChipScreen();
}
function astroInstSeries(code) { // [[date,foreign,trust,dealer],...] 舊→新
  const h = ASTRO_INST_HIST; if (!h) return [];
  const m = (h.series || {})[code] || {};
  return (h.dates || []).filter(d => m[d]).map(d => [d, m[d][0]||0, m[d][1]||0, m[d][2]||0]);
}
function astroConsec(code, idx) {
  const rows = astroInstSeries(code); let n = 0;
  for (let i = rows.length - 1; i >= 0; i--) { if (rows[i][idx] > 0) n++; else break; }
  return n;
}
function astroSumDays(code, idx, days) {
  const rows = astroInstSeries(code).slice(-days);
  return rows.length ? rows.reduce((a,r) => a + r[idx], 0) : null;
}
function astroHead(kicker, title, sub) {
  return `<div class="chip-head"><span class="chip-kicker">${kicker}</span><h2>${title}</h2>${sub ? `<p class="astro-desc">${sub}</p>` : ""}</div>`;
}
function astroSvgTrend(dates, bars, lines, barLabel) {
  const W = 1180, H = 340, L = 92, R = 96, T = 26, B = 44, pw = W-L-R, ph = H-T-B;
  const n = dates.length; if (!n) return '<p class="hint">歷史資料累積中。</p>';
  const X = i => L + (n === 1 ? pw/2 : i/(n-1)*pw);
  const nice = (vals, def) => {
    const v = vals.filter(isNum);
    let mx = Math.max(def, ...v), mn = Math.min(-def, ...v);
    const step0 = Math.pow(10, Math.floor(Math.log10((mx-mn)/5 || 1)));
    const step = [1,2,2.5,5,10].map(m=>m*step0).find(x=>(mx-mn)/x<=6) || step0*10;
    return [Math.floor(mn/step)*step, Math.ceil(mx/step)*step, step];
  };
  const hasBars = bars.some(b => isNum(b.v));
  const [lMin,lMax,lStep] = nice(bars.map(b=>b.v), 1);
  const lineVals = lines.flatMap(l => l.vals).filter(isNum);
  let rMin, rMax, rStep;
  if (hasBars && lineVals.length) {
    const lo = Math.min(...lineVals), hi = Math.max(...lineVals), pad = (hi-lo)*.18 || 1;
    const step0 = Math.pow(10, Math.floor(Math.log10((hi-lo+2*pad)/5 || 1)));
    rStep = (hi-lo) > 5000 ? 2000
      : [1,2,2.5,5,10].map(m=>m*step0).find(x=>(hi-lo+2*pad)/x<=6) || step0*10;
    rMin = Math.floor((lo-pad)/rStep)*rStep;
    rMax = Math.ceil((hi+pad)/rStep)*rStep;
  } else {
    [rMin,rMax,rStep] = nice(lineVals, 1);
  }
  const YL = v => T + (lMax-v)/((lMax-lMin)||1)*ph;
  const YR = v => T + (rMax-v)/((rMax-rMin)||1)*ph;
  let g = "";
  if (hasBars) for (let v=lMin; v<=lMax+1e-9; v+=lStep) {
    g += `<line x1="${L}" y1="${YL(v)}" x2="${L+pw}" y2="${YL(v)}" class="svg-grid"/>` +
      `<text x="${L-8}" y="${YL(v)+5}" text-anchor="end" class="svg-axis">${fmt(v)}</text>`;
  }
  for (let v=rMin; v<=rMax+1e-9; v+=rStep) {
    if (!hasBars) g += `<line x1="${L}" y1="${YR(v)}" x2="${L+pw}" y2="${YR(v)}" class="svg-grid"/>`;
    g += `<text x="${L+pw+8}" y="${YR(v)+5}" class="svg-axis">${fmt(v)}</text>`;
  }
  const bw = Math.max(3, pw/n*.8);
  bars.forEach((b,i) => { if (!isNum(b.v)) return;
    const y0 = YL(0), y1 = YL(b.v);
    g += `<rect x="${X(i)-bw/2}" y="${Math.min(y0,y1)}" width="${bw}" height="${Math.max(1,Math.abs(y1-y0))}" fill="${b.v>=0?"rgba(225,29,72,.75)":"rgba(22,163,74,.75)"}"><title>${dates[i]} ${barLabel} ${signed(b.v,0)}</title></rect>`;
  });
  lines.forEach(ln => {
    const pts = ln.vals.map((v,i) => isNum(v) ? `${X(i)},${YR(v)}` : null).filter(Boolean).join(" ");
    if (pts) g += `<polyline points="${pts}" fill="none" stroke="${ln.color}" stroke-width="2.4"/>`;
    const lv = [...ln.vals].reverse().find(isNum);
    if (isNum(lv)) g += `<rect x="${L+pw+2}" y="${YR(lv)-11}" width="72" height="22" fill="${ln.color}"/>` +
      `<text x="${L+pw+38}" y="${YR(lv)+5}" text-anchor="middle" fill="#fff" font-size="12">${esc(ln.label)}</text>`;
  });
  if (hasBars && barLabel)
    g += `<rect x="${L+6}" y="${YL(0)-24}" width="${barLabel.length*14+16}" height="22" fill="#16a34a"/>` +
      `<text x="${L+14}" y="${YL(0)-9}" fill="#fff" font-size="13">${esc(barLabel)}(左軸)</text>`;
  const tickLabel = (d,i) => {
    const mo = +d.slice(5,7), da = +d.slice(8,10);
    const prevMo = i > 0 ? +dates[i-1].slice(5,7) : null;
    return (i === 0 || mo !== prevMo) ? mo + "月" : da + "日";
  };
  const ticks = dates.map((d,i) => i % Math.ceil(n/10) === 0 || i === n-1
    ? `<text x="${X(i)}" y="${H-14}" text-anchor="middle" class="svg-axis">${tickLabel(d,i)}</text>` : "").join("");
  const cfg = {dates, bars: bars.map(b=>b.v), lines: lines.map(l=>({vals:l.vals,color:l.color,label:l.label})),
    L, R, T, B, W, H, lMin, lMax, rMin, rMax, hasBars};
  return `<svg class="astro-svg cross-svg" viewBox="0 0 ${W} ${H}" role="img" data-cross='${JSON.stringify(cfg)}'>${g}${ticks}</svg>`;
}
function astroSvgLines(dates, lines) {
  return astroSvgTrend(dates, dates.map(() => ({v:null})), lines, "");
}
function bindCrossHover(root) {
  root.querySelectorAll(".cross-svg").forEach(svg => {
    if (svg.dataset.bound) return; svg.dataset.bound = "1";
    const cfg = JSON.parse(svg.dataset.cross);
    const {dates, bars, lines, L, R, T, B, W, H, lMin, lMax, rMin, rMax, hasBars} = cfg;
    const pw = W-L-R, ph = H-T-B, n = dates.length;
    const X = i => L + (n === 1 ? pw/2 : i/(n-1)*pw);
    const YL = v => T + (lMax-v)/((lMax-lMin)||1)*ph;
    const YR = v => T + (rMax-v)/((rMax-rMin)||1)*ph;
    const NS = "http://www.w3.org/2000/svg";
    const mk = (tag, attrs) => { const el = document.createElementNS(NS, tag);
      for (const k in attrs) el.setAttribute(k, attrs[k]); return el; };
    const layer = mk("g", {}); layer.style.display = "none"; svg.appendChild(layer);
    svg.addEventListener("mousemove", e => {
      const rect = svg.getBoundingClientRect();
      const mx = (e.clientX-rect.left)*W/rect.width;
      const i = Math.max(0, Math.min(n-1, Math.round((mx-L)/pw*(n-1))));
      layer.innerHTML = "";
      layer.appendChild(mk("line", {x1:X(i), y1:T, x2:X(i), y2:T+ph,
        stroke:"#6b6390", "stroke-dasharray":"5 5"}));
      const anchorY = hasBars && isNum(bars[i]) ? YL(bars[i])
        : lines.length && isNum(lines[0].vals[i]) ? YR(lines[0].vals[i]) : null;
      if (isNum(anchorY))
        layer.appendChild(mk("line", {x1:L, y1:anchorY, x2:L+pw, y2:anchorY,
          stroke:"#6b6390", "stroke-dasharray":"5 5"}));
      if (hasBars && isNum(bars[i])) {
        layer.appendChild(mk("rect", {x:2, y:YL(bars[i])-11, width:84, height:22, fill:"#111827"}));
        const t = mk("text", {x:44, y:YL(bars[i])+5, "text-anchor":"middle", fill:"#fff", "font-size":13});
        t.textContent = fmt(bars[i], 0); layer.appendChild(t);
      }
      lines.forEach(ln => {
        if (!isNum(ln.vals[i])) return;
        layer.appendChild(mk("circle", {cx:X(i), cy:YR(ln.vals[i]), r:5, fill:ln.color}));
        const tagY = (hasBars && isNum(anchorY)) ? anchorY : YR(ln.vals[i]);
        layer.appendChild(mk("rect", {x:W-76, y:tagY-11, width:74, height:22, fill:"#111827"}));
        const t = mk("text", {x:W-39, y:tagY+5, "text-anchor":"middle", fill:"#fff", "font-size":13});
        t.textContent = fmt(ln.vals[i]); layer.appendChild(t);
      });
      layer.appendChild(mk("rect", {x:X(i)-52, y:H-30, width:104, height:24, fill:"#111827"}));
      const dt = mk("text", {x:X(i), y:H-14, "text-anchor":"middle", fill:"#fff", "font-size":13});
      dt.textContent = dates[i].replaceAll("-", "/"); layer.appendChild(dt);
      layer.style.display = "";
    });
    svg.addEventListener("mouseleave", () => { layer.style.display = "none"; });
  });
}

function astroTrendChart(dates, foreign, trust, margin) {
  const W = 1180, H = 360, L = 76, R = 96, T = 26, B = 44, pw = W-L-R, ph = H-T-B;
  const n = dates.length;
  if (!n) return '<p class="hint">歷史資料累積中。</p>';
  const total = dates.map((d,i) => isNum(foreign[i]) || isNum(trust[i])
    ? (foreign[i]||0) + (trust[i]||0) : null);
  const X = i => L + (n === 1 ? pw/2 : i/(n-1)*pw);
  const nice = (vals, def) => {
    const v = vals.filter(isNum);
    let mx = Math.max(def, ...v), mn = Math.min(-def, ...v);
    const step0 = Math.pow(10, Math.floor(Math.log10((mx-mn)/5 || 1)));
    const step = [1,2,2.5,5,10].map(m=>m*step0).find(x=>(mx-mn)/x<=6) || step0*10;
    return [Math.floor(mn/step)*step, Math.ceil(mx/step)*step, step];
  };
  const [lMin,lMax,lStep] = nice(margin, 100);
  const [rMin,rMax,rStep] = nice([...total, ...trust], 400);
  const YL = v => T + (lMax-v)/((lMax-lMin)||1)*ph;
  const YR = v => T + (rMax-v)/((rMax-rMin)||1)*ph;
  let g = "";
  for (let v=lMin; v<=lMax+1e-9; v+=lStep) {
    g += `<line x1="${L}" y1="${YL(v)}" x2="${L+pw}" y2="${YL(v)}" class="svg-grid"/>` +
      `<text x="${L-8}" y="${YL(v)+5}" text-anchor="end" class="svg-axis">${fmt(v)}</text>`;
  }
  for (let v=rMin; v<=rMax+1e-9; v+=rStep) {
    g += `<text x="${L+pw+8}" y="${YR(v)+5}" class="svg-axis">${fmt(v)}</text>`;
  }
  const bw = Math.max(4, pw/n*.55);
  total.forEach((v,i) => { if (!isNum(v)) return;
    const y0 = YR(0), y1 = YR(v);
    g += `<rect x="${X(i)-bw/2}" y="${Math.min(y0,y1)}" width="${bw}" height="${Math.max(1,Math.abs(y1-y0))}" fill="${v>=0?"rgba(225,29,72,.75)":"rgba(22,163,74,.75)"}"><title>${dates[i]} 法人合計 ${signed(v)} 億</title></rect>`;
  });
  const line = (vals, Y, color, dash) => {
    const pts = vals.map((v,i) => isNum(v) ? `${X(i)},${Y(v)}` : null).filter(Boolean).join(" ");
    return pts ? `<polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2.4" ${dash?'stroke-dasharray="5 5"':""}/>` : "";
  };
  g += line(trust, YR, "#f59e0b");
  g += line(margin, YL, "#2563eb", true);
  const lastIdx = dates.length - 1;
  if (isNum(total[lastIdx]))
    g += `<rect x="${L+pw+2}" y="${YR(total[lastIdx])-11}" width="64" height="22" fill="#e11d48"/>` +
      `<text x="${L+pw+34}" y="${YR(total[lastIdx])+5}" text-anchor="middle" fill="#fff" font-size="13">法人合計</text>`;
  if (isNum(trust[lastIdx]))
    g += `<rect x="${L+pw+2}" y="${YR(trust[lastIdx])-11}" width="44" height="22" fill="#f59e0b"/>` +
      `<text x="${L+pw+24}" y="${YR(trust[lastIdx])+5}" text-anchor="middle" fill="#fff" font-size="13">投信</text>`;
  g += `<rect x="${L+6}" y="${YL(0)-24}" width="104" height="22" fill="#2563eb"/>` +
    `<text x="${L+58}" y="${YL(0)-9}" text-anchor="middle" fill="#fff" font-size="13">融資增減(左軸)</text>`;
  const ticks = dates.map((d,i) => i % 2 === 0 || i === n-1
    ? `<text x="${X(i)}" y="${H-14}" text-anchor="middle" class="svg-axis">${d.slice(8)}日</text>` : "").join("");
  const data = dates.map((d,i) => ({d, m: margin[i], t: total[i], tr: trust[i]}));
  return `<div class="trend-wrap"><svg class="astro-svg trend-svg" viewBox="0 0 ${W} ${H}" role="img"
    data-trend='${JSON.stringify({dates, margin, total, trust, L, R, T, B, W, H, lMin, lMax, rMin, rMax})}'>${g}${ticks}</svg></div>`;
}
function bindTrendHover(root) {
  root.querySelectorAll(".trend-svg").forEach(svg => {
    if (svg.dataset.bound) return; svg.dataset.bound = "1";
    const cfg = JSON.parse(svg.dataset.trend);
    const {dates, margin, total, trust, L, R, T, B, W, H, lMin, lMax, rMin, rMax} = cfg;
    const pw = W-L-R, ph = H-T-B, n = dates.length;
    const X = i => L + (n === 1 ? pw/2 : i/(n-1)*pw);
    const YL = v => T + (lMax-v)/((lMax-lMin)||1)*ph;
    const YR = v => T + (rMax-v)/((rMax-rMin)||1)*ph;
    const NS = "http://www.w3.org/2000/svg";
    const mk = (tag, attrs) => { const el = document.createElementNS(NS, tag);
      for (const k in attrs) el.setAttribute(k, attrs[k]); return el; };
    const layer = mk("g", {}); layer.style.display = "none"; svg.appendChild(layer);
    svg.addEventListener("mousemove", e => {
      const rect = svg.getBoundingClientRect();
      const mx = (e.clientX-rect.left)*W/rect.width;
      const i = Math.max(0, Math.min(n-1, Math.round((mx-L)/pw*(n-1))));
      layer.innerHTML = "";
      layer.appendChild(mk("line", {x1:X(i), y1:T, x2:X(i), y2:T+ph,
        stroke:"#6b6390", "stroke-dasharray":"5 5"}));
      if (isNum(margin[i]))
        layer.appendChild(mk("line", {x1:L, y1:YL(margin[i]), x2:L+pw, y2:YL(margin[i]),
          stroke:"#6b6390", "stroke-dasharray":"5 5"}));
      if (isNum(margin[i])) {
        layer.appendChild(mk("circle", {cx:X(i), cy:YL(margin[i]), r:5, fill:"#2563eb"}));
        layer.appendChild(mk("rect", {x:2, y:YL(margin[i])-11, width:66, height:22, fill:"#111827"}));
        const t = mk("text", {x:35, y:YL(margin[i])+5, "text-anchor":"middle", fill:"#fff", "font-size":13});
        t.textContent = fmt(margin[i]); layer.appendChild(t);
      }
      if (isNum(total[i])) {
        layer.appendChild(mk("circle", {cx:X(i), cy:YR(total[i]), r:5, fill:"#f59e0b"}));
        const tagY = isNum(margin[i]) ? YL(margin[i]) : YR(total[i]);
        layer.appendChild(mk("rect", {x:W-72, y:tagY-11, width:70, height:22, fill:"#111827"}));
        const t = mk("text", {x:W-37, y:tagY+5, "text-anchor":"middle", fill:"#fff", "font-size":13});
        t.textContent = fmt(total[i]); layer.appendChild(t);
      }
      layer.appendChild(mk("rect", {x:X(i)-52, y:H-30, width:104, height:24, fill:"#111827"}));
      const dt = mk("text", {x:X(i), y:H-14, "text-anchor":"middle", fill:"#fff", "font-size":13});
      dt.textContent = dates[i].replaceAll("-", "/"); layer.appendChild(dt);
      layer.style.display = "";
    });
    svg.addEventListener("mouseleave", () => { layer.style.display = "none"; });
  });
}

/* ---- CHIP 01 法人＋融資券 ---- */
let ASTRO_RANK_TAB = "foreignBuy";
const ASTRO_RANKS = [
  ["foreignBuy","外資買超", s => s.foreignNet, 1, "外資(張)", s => s.foreignNet, 1],
  ["foreignSell","外資賣超", s => s.foreignNet, -1, "外資(張)", s => s.foreignNet, 2],
  ["trustBuy","投信買超", s => s.trustNet, 1, "投信(張)", s => s.trustNet, 2],
  ["trustSell","投信賣超", s => s.trustNet, -1, "投信(張)", s => s.trustNet, 2],
  ["dealerBuy","自營買超", s => dealerOf(s), 1, "自營(張)", s => dealerOf(s), null],
  ["dealerSell","自營賣超", s => dealerOf(s), -1, "自營(張)", s => dealerOf(s), null],
  ["foreignStreak","外資連買", s => astroConsec(s.code,1), 1, "外資(張)", s => s.foreignNet, 1],
  ["trustStreak","投信連買", s => astroConsec(s.code,2), 1, "投信(張)", s => s.trustNet, 2],
  ["marginUp","融資增加", s => s.marginChange, 1, "融資增減(張)", s => s.marginChange, null],
  ["marginDown","融資減少", s => s.marginChange, -1, "融資增減(張)", s => s.marginChange, null],
  ["shortUp","融券增加", s => s.shortChange, 1, "融券增減(張)", s => s.shortChange, null],
  ["ratio","券資比最高", s => s.shortMarginRatio, 1, "券資比%", s => s.shortMarginRatio, null],
];
function renderAstroInstMargin() {
  const el = $("#astro-instmargin-body"); if (!el || !STOCKS.length) return;
  if (!ASTRO_INST_HIST) astroLoadHist();
  const ord = STOCKS.filter(s => /^\d{4}$/.test(s.code) && !isEtfStock(s));
  const sum = k => ord.reduce((a,s) => a + (isNum(s[k]) ? s[k] : 0), 0);
  const inst = MARKET.institutional || [];
  const amt = name => { const r = inst.find(x => x.name === name); return r ? r.amount : null; };
  const mDays = ((ASTRO_MARGIN_HIST || {}).days || []).slice(-20);
  const iDates = ((ASTRO_INST_HIST || {}).dates || []).slice(-20);
  const trendDates = iDates.length ? iDates : mDays.map(d => d.date);
  const mBy = Object.fromEntries(mDays.map(d => [d.date, d]));
  const closeOf = {};
  if (KLINE && KLINE.dates && KLINE.series) {
    for (const code in KLINE.series) {
      const arr = KLINE.series[code] || [];
      arr.forEach((k, i) => { if (k && isNum(k[3])) (closeOf[KLINE.dates[i]] ||= {})[code] = k[3]; });
    }
  }
  const listed = new Set(ord.filter(x => x.market === "上市").map(x => x.code));
  const lastClose = {};
  if (KLINE && KLINE.series) for (const code in KLINE.series) {
    const arr = (KLINE.series[code] || []).filter(Boolean);
    if (arr.length) lastClose[code] = arr.at(-1)[3];
  }
  const instAmt = idx => trendDates.map(d => {
    const ser = (ASTRO_INST_HIST || {}).series || {}; let t = 0, any = false;
    for (const code in ser) {
      if (!listed.has(code)) continue;
      const v = ser[code][d];
      const c = (closeOf[d] && closeOf[d][code]) || lastClose[code];
      if (v && isNum(c)) { t += (v[idx] || 0) * c / 100000; any = true; }
    }
    return any ? t : null;
  });
  const marginAmtSeries = () => {
    const wAvg = (() => { let a=0,b=0;
      ord.forEach(x => { if (isNum(x.marginChange) && isNum(x.close)) {
        a += Math.abs(x.marginChange) * x.close; b += Math.abs(x.marginChange); } });
      return b ? a/b/100000 : 0; })();
    const ratio = wAvg;
    return trendDates.map(d => mBy[d] && isNum(mBy[d].marginChange) ? mBy[d].marginChange * ratio : null);
  };
  const instTot = idx => trendDates.map(d => {
    const ser = (ASTRO_INST_HIST || {}).series || {}; let t = 0, any = false;
    for (const code in ser) { const v = ser[code][d]; if (v) { t += v[idx-1] || 0; any = true; } }
    return any ? t : null;
  });
  const marginAmt = ord.reduce((a,x) => a + (isNum(x.marginBalance) && isNum(x.close) ? x.marginBalance * x.close / 100000 : 0), 0);
  const marginAmtChange = ord.reduce((a,x) => a + (isNum(x.marginChange) && isNum(x.close) ? x.marginChange * x.close / 100000 : 0), 0);
  const tab = ASTRO_RANKS.find(r => r[0] === ASTRO_RANK_TAB) || ASTRO_RANKS[0];
  const rows = ord.filter(s => isNum(tab[2](s)) && (tab[0].includes("Streak") ? tab[2](s) > 0 : tab[3] > 0 ? tab[2](s) > 0 : tab[2](s) < 0))
    .sort((a,b) => tab[3] * (tab[2](b) - tab[2](a)) || (tab[5](b)||0) - (tab[5](a)||0)).slice(0, 30);
  el.innerHTML = `<div class="panel">${astroHead("CHIP 01","三大法人＋融資融券",
      "上市櫃三大法人買賣超與融資融券餘額，每個交易日盤後更新。免費查看。")}
    <p class="hint" style="text-align:right">法人 ${esc(MARKET.institutionalDate || "—")}｜融資券 ${esc(META.marginDate ? (META.marginDateMin && META.marginDateMin !== META.marginDate ? META.marginDateMin + "～" + META.marginDate : META.marginDate) : "—")}</p>
    <div class="astro-statgrid chip-stats">
      <div class="astro-stat"><span>外資買賣超</span><b class="${cls(amt("外資"))}">${signed(amt("外資"))}<small> 億</small></b></div>
      <div class="astro-stat"><span>投信買賣超</span><b class="${cls(amt("投信"))}">${signed(amt("投信"))}<small> 億</small></b></div>
      <div class="astro-stat"><span>自營商買賣超</span><b class="${cls(amt("自營商"))}">${signed(amt("自營商"))}<small> 億</small></b></div>
      <div class="astro-stat"><span>三大法人合計</span><b class="${cls(amt("合計"))}">${signed(amt("合計"))}<small> 億</small></b></div>
      <div class="astro-stat"><span>融資餘額增減</span><b class="${cls(marginAmtChange)}">${signed(marginAmtChange)}<small> 億</small></b></div>
      <div class="astro-stat"><span>融資餘額</span><b>${fmt(marginAmt)}<small> 億</small></b></div>
    </div></div>
    <div class="panel">${astroHead("TREND","大盤法人與融資走勢",
      `近 ${trendDates.length} 個交易日上市三大法人買賣超（億元）與融資餘額增減（億元，依今日融資增減加權均價估算）`)}
    ${astroTrendChart(trendDates, instAmt(0).map((v,i) => (v||0) + (instAmt(2)[i]||0)), instAmt(1), marginAmtSeries())}</div>
    <div class="panel">${astroHead("RANK","籌碼排行","")}
    <div class="chip-tabs">${ASTRO_RANKS.map(r =>
      `<button type="button" class="${r[0]===ASTRO_RANK_TAB?"active":""}" data-rank-tab="${r[0]}">${r[1]}</button>`).join("")}</div>
    ${rows.length ? `<div class="table-wrap"><table class="astro-table"><thead><tr>
      <th>#</th><th>代號</th><th>名稱</th><th>收盤</th><th>漲跌%</th><th>${tab[4]}</th><th>連續天數</th><th>成交量(張)</th>
      </tr></thead><tbody>${rows.map((s,i) => `<tr title="點一下看盤後報告" data-inst-report="${esc(s.code)}" style="cursor:pointer"><td class="as-rank">${String(i+1).padStart(2,"0")}</td>
        <td class="as-code">${esc(s.code)}</td>
        <td class="as-name"><b>${esc(s.name)}</b></td>
        <td>${fmt(s.close)}</td><td>${pctHtml(s.changePct)}</td>
        <td class="${cls(tab[5](s))}"><b>${tab[0]==="ratio" ? fmt(tab[5](s)) : signed(tab[5](s),0)}</b></td>
        <td>${tab[6] ? (astroConsec(s.code, tab[6]) || "—") : "—"}</td>
        <td>${fmtInt(s.volume)}</td></tr>`).join("")}</tbody></table></div>`
      : '<p class="hint">歷史資料載入中或目前無符合個股。</p>'}
    <p class="astro-foot">單位：張；連續天數為正代表連續買超。點個股看盤後報告。</p></div>
    <div class="panel">${astroHead("STOCK","個股法人與融資券",
      "查詢單一個股近 60 個交易日的法人買賣超與融資融券變化")}
    <div class="astro-query">
      <input id="inst-q" type="search" placeholder="輸入代號或名稱，例如 2330 或 台積電">
      <button class="astro-btn" id="inst-go" type="button">查詢</button>
    </div>
    <div id="inst-stock-result"><p class="hint">輸入股票後顯示</p></div></div>`;
  bindTrendHover(el);
  el.querySelectorAll("[data-inst-report]").forEach(r => r.onclick = () =>
    showStockReport(r.dataset.instReport));
  el.querySelectorAll("[data-rank-tab]").forEach(b => b.onclick = () => {
    ASTRO_RANK_TAB = b.dataset.rankTab; renderAstroInstMargin(); });
  const iq = el.querySelector("#inst-q"), ig = el.querySelector("#inst-go");
  const doInstQuery = () => {
    const v = (iq.value || "").trim();
    const out = el.querySelector("#inst-stock-result");
    if (!v) { out.innerHTML = '<p class="hint">請輸入股票代號或名稱。</p>'; return; }
    const hit = STOCKS.find(x => x.code === v) || STOCKS.find(x => x.name === v) ||
      STOCKS.find(x => x.name.includes(v));
    if (!hit) { out.innerHTML = '<p class="hint">找不到這檔股票，請輸入代號或名稱。</p>'; return; }
    const ser = ((ASTRO_INST_HIST || {}).series || {})[hit.code] || {};
    const dates = Object.keys(ser).sort().slice(-60).reverse();
    out.innerHTML = `<h4>${esc(hit.code)} ${esc(hit.name)}</h4>
      ${dates.length ? `<div class="table-wrap"><table class="astro-table"><thead><tr>
        <th>日期</th><th>外資</th><th>投信</th><th>自營商</th></tr></thead><tbody>
        ${dates.map(d => `<tr><td>${esc(d)}</td>
          <td class="${cls(ser[d][0])}">${signed(ser[d][0], 0)}</td>
          <td class="${cls(ser[d][1])}">${signed(ser[d][1], 0)}</td>
          <td class="${cls(ser[d][2])}">${signed(ser[d][2], 0)}</td></tr>`).join("")}
        </tbody></table></div>
        <p class="astro-foot">單位：張。融資融券明細見個股頁。</p>`
      : '<p class="hint">法人歷史資料載入中，請稍後再查詢。</p>'}`;
  };
  if (ig) ig.onclick = doInstQuery;
  if (iq) iq.onkeydown = e => { if (e.key === "Enter") doInstQuery(); };
}

/* ---- CHIP 03 大戶持股 ---- */
let ASTRO_HOLDER_TAB = "weekUp";
function renderAstroBigHolder() {
  const el = $("#astro-bigholder-body"); if (!el || !STOCKS.length) return;
  const ord = STOCKS.filter(s => /^\d{4}$/.test(s.code) && !isEtfStock(s) && isNum(s.bigHolder400Ratio));
  const wk = s => isNum(s.bigHolder400WeekChangePp) ? s.bigHolder400WeekChangePp : s.bigHolder400ChangePp;
  const tabs = [
    ["weekUp","大戶持股增加", s => wk(s), 1],
    ["weekDown","大戶持股減少", s => wk(s), -1],
    ["ratio","持股比例最高", s => s.bigHolder400Ratio, 1],
    ["countDown","散戶增加", s => s.shareholderCountChange, -1],
  ];
  const tab = tabs.find(t => t[0] === ASTRO_HOLDER_TAB) || tabs[0];
  const rows = ord.filter(s => isNum(tab[2](s)))
    .sort((a,b) => tab[3] * (tab[2](b) - tab[2](a))).slice(0, 40);
  const date = ord.map(s => s.holderDate).filter(Boolean).sort().at(-1) || "";
  const prev = ord.map(s => s.holderWeekPrevDate).filter(Boolean).sort().at(-1) || "";
  el.innerHTML = `<div class="panel">${astroHead("CHIP 03","大戶持股",
      `集保股權分散表每週更新・最新一期 ${esc(date)}${prev ? `，與上一期 ${esc(prev)} 比較` : "（週比較累積中）"}`)}
    <div class="chip-tabs">${tabs.map(t =>
      `<button type="button" class="${t[0]===ASTRO_HOLDER_TAB?"active":""}" data-holder-tab="${t[0]}">${t[1]}</button>`).join("")}</div>
    ${rows.length ? `<div class="table-wrap"><table class="astro-table"><thead><tr>
      <th>#</th><th>代號 / 名稱</th><th>收盤</th><th>漲跌%</th>
      <th>400張以上%</th><th>週增減(pp)</th><th>1000張以上%</th><th>週增減(pp)</th>
      <th>10張以下%</th><th>股東人數</th><th>人數增減</th></tr></thead><tbody>
      ${rows.map((s,i) => `<tr><td class="as-rank">${String(i+1).padStart(2,"0")}</td>
        <td class="as-name"><span class="as-code">${esc(s.code)}</span> <b>${esc(s.name)}</b></td>
        <td>${fmt(s.close)}</td><td>${pctHtml(s.changePct)}</td>
        <td><b>${fmt(s.bigHolder400Ratio)}</b></td>
        <td class="${cls(wk(s))}">${signed(wk(s))}</td>
        <td>${fmt(s.bigHolder1000Ratio)}</td>
        <td class="${cls(s.bigHolder1000WeekChangePp)}">${signed(s.bigHolder1000WeekChangePp)}</td>
        <td>${fmt(s.smallHolder10Ratio)}</td>
        <td>${fmtInt(s.shareholderCount)}</td>
        <td class="${cls(s.shareholderCountChange)}">${signed(s.shareholderCountChange,0)}</td></tr>`).join("")}
      </tbody></table></div>` : `<p class="hint">${tab[0] === "countDown"
        ? "股東人數增減累積中：上一期集保快照尚無股東人數，待下一期快照後顯示。"
        : "大戶持股資料累積中，下一個交易日盤後自動更新。"}</p>`}
    <p class="astro-foot">400張以上＝持股分級 400,001 股以上合計；10張以下＝10,000 股以下合計。股東人數減少通常代表籌碼往少數人集中。</p></div>
    <div class="panel">${astroHead("STOCK","個股大戶持股","查詢單一個股的集保股權分散")}
    <div class="astro-query">
      <input id="holder-q" type="search" placeholder="輸入代號或名稱，例如 2330 或 台積電">
      <button class="astro-btn" id="holder-go" type="button">查詢</button>
    </div>
    <div id="holder-result"><p class="hint">輸入股票後顯示</p></div></div>`;
  el.querySelectorAll("[data-holder-tab]").forEach(b => b.onclick = () => {
    ASTRO_HOLDER_TAB = b.dataset.holderTab; renderAstroBigHolder(); });
  const hq = el.querySelector("#holder-q"), hg = el.querySelector("#holder-go");
  const doHolderQuery = () => {
    const v = (hq.value || "").trim();
    const out = el.querySelector("#holder-result");
    if (!v) { out.innerHTML = '<p class="hint">請輸入股票代號或名稱。</p>'; return; }
    const hit = STOCKS.find(x => x.code === v) || STOCKS.find(x => x.name === v) ||
      STOCKS.find(x => x.name.includes(v));
    if (!hit) { out.innerHTML = '<p class="hint">找不到這檔股票，請輸入代號或名稱。</p>'; return; }
    out.innerHTML = `<h4>${esc(hit.code)} ${esc(hit.name)}</h4>
      <div class="table-wrap"><table class="astro-table"><thead><tr>
      <th>日期</th><th>400張以上%</th><th>週增減</th><th>1000張以上%</th><th>10張以下%</th><th>股東人數</th>
      </tr></thead><tbody><tr><td>${esc(hit.holderDate || date)}</td>
      <td><b>${fmt(hit.bigHolder400Ratio)}</b></td>
      <td class="${cls(wk(hit))}">${signed(wk(hit))}</td>
      <td>${fmt(hit.bigHolder1000Ratio)}</td><td>${fmt(hit.smallHolder10Ratio)}</td>
      <td>${fmtInt(hit.shareholderCount)}</td></tr></tbody></table></div>`;
  };
  if (hg) hg.onclick = doHolderQuery;
  if (hq) hq.onkeydown = e => { if (e.key === "Enter") doHolderQuery(); };
}

/* ---- CHIP 04 籌碼選股器 ---- */
let ASTRO_SCREEN = {conds:{}, sort:"turnoverValue"};
const ASTRO_SCREEN_CONDS = [
  ["foreignStreak","外資連買 ≥3天", s => astroConsec(s.code,1) >= 3],
  ["trustStreak","投信連買 ≥3天", s => astroConsec(s.code,2) >= 3],
  ["foreign5","外資5日買超", s => (astroSumDays(s.code,1,5) || 0) > 0],
  ["trust5","投信5日買超", s => (astroSumDays(s.code,2,5) || 0) > 0],
  ["todayBuy","今日法人買超", s => (instOf(s) || 0) > 0],
  ["marginDown5","融資今日減少", s => isNum(s.marginChange) && s.marginChange < 0],
  ["ratioHigh","券資比 ≥20%", s => isNum(s.shortMarginRatio) && s.shortMarginRatio >= 20],
  ["holderWeekUp","大戶週增", s => (isNum(s.bigHolder400WeekChangePp) ? s.bigHolder400WeekChangePp : s.bigHolder400ChangePp) > 0],
  ["holder400","400張持股 ≥50%", s => isNum(s.bigHolder400Ratio) && s.bigHolder400Ratio >= 50],
  ["pctUp","今日上漲", s => isNum(s.changePct) && s.changePct > 0],
  ["volBig","成交量 ≥5,000張", s => isNum(s.volume) && s.volume >= 5000],
];
const ASTRO_SCREEN_TEMPLATES = [
  ["法人同步買超", ["foreign5","trust5","todayBuy"], "外資＋投信 5 日買超、今日法人合計買超"],
  ["投信認養", ["trustStreak","trust5"], "投信連買 3 天以上、5 日買超"],
  ["外資波段布局", ["foreignStreak","foreign5","holder400"], "外資連買 3 天以上、5 日買超、400張大戶 ≥50%"],
  ["籌碼集中", ["holderWeekUp","holder400","marginDown5"], "大戶持股週增、400張大戶 ≥50%、融資今日減少"],
  ["軋空候選", ["ratioHigh","pctUp","volBig"], "券資比 ≥20%、今日上漲、成交量 ≥5,000張"],
];
function renderAstroChipScreen() {
  const el = $("#astro-chipscreen-body"); if (!el || !STOCKS.length) return;
  if (!ASTRO_INST_HIST) astroLoadHist();
  const active = ASTRO_SCREEN_CONDS.filter(c => ASTRO_SCREEN.conds[c[0]]);
  let rows = STOCKS.filter(s => /^\d{4}$/.test(s.code) && !isEtfStock(s) && active.every(c => c[2](s)));
  const sorters = {turnoverValue:(a,b)=>(b.turnoverValue||0)-(a.turnoverValue||0),
    changePct:(a,b)=>(b.changePct||-99)-(a.changePct||-99),
    foreignNet:(a,b)=>(b.foreignNet||0)-(a.foreignNet||0),
    trustNet:(a,b)=>(b.trustNet||0)-(a.trustNet||0),
    volume:(a,b)=>(b.volume||0)-(a.volume||0)};
  rows.sort(sorters[ASTRO_SCREEN.sort] || sorters.turnoverValue);
  const total = rows.length; rows = rows.slice(0, 60);
  el.innerHTML = `<div class="panel">${astroHead("CHIP 04","籌碼選股器",
      "組合法人、融資券、大戶持股條件，一鍵篩出符合的股票。")}
    <div class="template-grid">${ASTRO_SCREEN_TEMPLATES.map((t,i) =>
      `<button type="button" class="template-card" data-screen-template="${i}">
        <b>${t[0]}</b><span>${t[2] || ""}</span></button>`).join("")}</div>
    <div class="cond-grid">${ASTRO_SCREEN_CONDS.map(c =>
      `<label class="as-check cond-chip ${ASTRO_SCREEN.conds[c[0]]?"on":""}">
        <input type="checkbox" data-screen-cond="${c[0]}" ${ASTRO_SCREEN.conds[c[0]]?"checked":""}> ${c[1]}</label>`).join("")}</div>
    <p class="astro-foot">條件門檻：外資/投信連買 ≥3 天、外資/投信 5 日買超 &gt;0 張、今日法人合計買超、融資今日減少、券資比 ≥20%、大戶持股週增 &gt;0pp、400張以上大戶持股 ≥50%、成交量 ≥5,000 張。</p>
    <div class="astro-controls">
      <label>排序 <select id="screen-sort">
        ${[["turnoverValue","成交值"],["changePct","漲跌%"],["foreignNet","外資今日"],["trustNet","投信今日"],["volume","成交量"]]
          .map(o => `<option value="${o[0]}" ${ASTRO_SCREEN.sort===o[0]?"selected":""}>${o[1]}</option>`).join("")}
      </select></label>
      <button type="button" class="astro-btn" id="screen-clear">清除條件</button>
      <span class="hint">符合 ${total} 檔${total>60?"（顯示前 60 檔）":""}</span>
    </div>
    ${rows.length ? `<div class="table-wrap"><table class="astro-table"><thead><tr>
      <th>代號</th><th>名稱</th><th>收盤</th><th>漲跌%</th><th>成交量</th>
      <th>外資今日</th><th>外資5日</th><th>外資連續</th><th>投信今日</th><th>投信5日</th><th>投信連續</th>
      <th>融資增減</th><th>券資比</th><th>大戶%</th><th>大戶週增</th></tr></thead><tbody>
      ${rows.map(s => `<tr title="點一下看盤後報告" data-screen-report="${esc(s.code)}" style="cursor:pointer">
        <td class="as-code">${esc(s.code)}</td>
        <td class="as-name"><b>${esc(s.name)}</b></td>
        <td>${fmt(s.close)}</td><td>${pctHtml(s.changePct)}</td><td>${fmtInt(s.volume)}</td>
        <td class="${cls(s.foreignNet)}">${signed(s.foreignNet,0)}</td>
        <td class="${cls(astroSumDays(s.code,1,5))}">${signed(astroSumDays(s.code,1,5),0)}</td>
        <td>${astroConsec(s.code,1) ? "連買" + astroConsec(s.code,1) : "—"}</td>
        <td class="${cls(s.trustNet)}">${signed(s.trustNet,0)}</td>
        <td class="${cls(astroSumDays(s.code,2,5))}">${signed(astroSumDays(s.code,2,5),0)}</td>
        <td>${astroConsec(s.code,2) ? "連買" + astroConsec(s.code,2) : "—"}</td>
        <td class="${cls(s.marginChange)}">${signed(s.marginChange,0)}</td>
        <td>${isNum(s.shortMarginRatio) ? fmt(s.shortMarginRatio) : "—"}</td>
        <td>${fmt(s.bigHolder400Ratio)}</td>
        <td class="${cls(isNum(s.bigHolder400WeekChangePp) ? s.bigHolder400WeekChangePp : s.bigHolder400ChangePp)}">${signed(isNum(s.bigHolder400WeekChangePp) ? s.bigHolder400WeekChangePp : s.bigHolder400ChangePp)} pp</td></tr>`).join("")}
      </tbody></table></div>
      <p class="astro-foot">單位：張。點個股可看盤後報告。資料僅供研究參考，不構成投資建議。</p>`
      : '<p class="hint">目前條件下沒有符合的股票，可減少勾選條件。</p>'}</div>`;
  el.querySelectorAll("[data-screen-report]").forEach(r => r.onclick = () =>
    showStockReport(r.dataset.screenReport));
  el.querySelectorAll("[data-screen-cond]").forEach(cb => cb.onchange = () => {
    ASTRO_SCREEN.conds[cb.dataset.screenCond] = cb.checked; renderAstroChipScreen(); });
  el.querySelectorAll("[data-screen-template]").forEach(b => b.onclick = () => {
    ASTRO_SCREEN.conds = {};
    ASTRO_SCREEN_TEMPLATES[+b.dataset.screenTemplate][1].forEach(k => ASTRO_SCREEN.conds[k] = true);
    renderAstroChipScreen(); });
  const so = $("#screen-sort"); if (so) so.onchange = () => { ASTRO_SCREEN.sort = so.value; renderAstroChipScreen(); };
  const cl = $("#screen-clear"); if (cl) cl.onclick = () => { ASTRO_SCREEN.conds = {}; renderAstroChipScreen(); };
}

/* ---- 選擇權籌碼觀測站＋期貨多空 ---- */
function astroBarRow(label, v, max) {
  const pct = isNum(v) && max ? Math.min(100, Math.abs(v)/max*100) : 0;
  return `<div class="opt-bar-row"><span>${label}</span><b class="${cls(v)}">${signed(v,0)}</b></div>
    <div class="opt-bar"><i class="${v>=0?"pos":"neg"}" style="width:${pct}%"></i></div>`;
}
async function renderAstroDerivatives() {
  const optEl = $("#astro-options-body"), futEl = $("#astro-futures-body");
  if (!optEl && !futEl) return;
  if (!DERIV && !DERIV_LOADING) {
    DERIV_LOADING = true;
    try { DERIV = await (await fetch("data/derivatives.json", {cache:"no-cache"})).json(); }
    catch(e) { DERIV = {days:[]}; }
    DERIV_LOADING = false;
  }
  const days = ((DERIV && DERIV.days) || []).filter(d => d.date);
  const last = [...days].reverse().find(d => d.putCall || (d.options||[]).length) || days.at(-1);
  const futDays = days.filter(d => (d.futures||[]).length);
  const fLast = futDays.at(-1), fPrev = futDays.at(-2);
  const empty = what => `<div class="panel">${astroHead("CHIP", what, "")}
    <p class="hint">期權籌碼資料將於下一個交易日盤後自動更新後顯示（每日自動抓取，之後每天更新）。</p></div>`;
  if (optEl) {
    if (!last || (!last.putCall && !(last.options||[]).length)) optEl.innerHTML = empty("選擇權籌碼");
    else {
      const pc = last.putCall || {};
      const oiSum = cp => (last.options||[]).filter(r => (r.callPut||"").includes(cp))
        .reduce((a,r) => a + (r.oiNet || 0), 0);
      const callNet = oiSum("買權"), putNet = oiSum("賣權");
      const instBias = callNet - putNet;
      const instLabel = Math.abs(instBias) < 3000 ? ["中性","NEUTRAL","neu"]
        : instBias > 0 ? ["偏多","BULLISH","up"] : ["偏空","BEARISH","down"];
      const pcLabel = !isNum(pc.oiRatio) ? ["—","",""] : pc.oiRatio < 70 ? ["偏多","BULLISH","up"]
        : pc.oiRatio > 110 ? ["偏空","BEARISH","down"] : ["中性","NEUTRAL","neu"];
      const lg = last.largeOpt || {};
      const lgCall = lg.call ? (lg.call.top10Buy||0) - (lg.call.top10Sell||0) : null;
      const lgPut = lg.put ? (lg.put.top10Buy||0) - (lg.put.top10Sell||0) : null;
      const lgBias = isNum(lgCall) && isNum(lgPut) ? lgCall - lgPut : null;
      const lgLabel = !isNum(lgBias) ? ["—","",""] : Math.abs(lgBias) < 3000 ? ["中性","NEUTRAL","neu"]
        : lgBias > 0 ? ["偏多","BULLISH","up"] : ["偏空","BEARISH","down"];
      const dstr = last.date.replaceAll("-","");
      const dow = new Date(new Date().toLocaleString("en-US",{timeZone:"Asia/Taipei"})).getDay();
      optEl.innerHTML = `<div class="panel opt-panel">
        <div class="opt-title"><span class="opt-kicker">TAIEX OPTIONS ・ CHIP OBSERVATORY</span>
          <h2>籌碼觀測站</h2><p>台指選擇權籌碼動向 ・ 週三選 / 週五選 / 月選</p></div>
        <div class="opt-updated">資料日期 <b>${esc(last.date)}</b>・資料更新時間 <b>${esc((DERIV && DERIV.updatedAt) || "—")}</b>
          <span>・ 每個交易日自動更新</span></div>
        <div class="opt-reload"><button type="button" class="astro-btn" id="opt-reload">⟳ 手動重新讀取</button></div>
        <div class="opt-grid">
          <div class="opt-card"><div class="opt-card-head"><span>PUT / CALL<br>RATIO</span><em>${dstr}</em></div>
            <div class="opt-big ${pcLabel[2]}">${fmt(pc.oiRatio,1)}%</div>
            <div class="opt-bias">${pcLabel[0]} ${pcLabel[1]}</div>
            <div class="opt-rows"><div><span>未平倉量比率</span><b>${fmt(pc.oiRatio)}%</b></div>
            <div><span>成交量比率</span><b>${fmt(pc.volRatio)}%</b></div></div>
            <p class="opt-note">${pc.oiRatio < 70 ? "偏樂觀（買權未平倉相對偏多）" : pc.oiRatio > 110 ? "偏保守（賣權未平倉相對偏多）" : "多空未平倉接近均衡"}</p></div>
          <div class="opt-card"><div class="opt-card-head"><span>INSTITUTIONAL<br>FLOW</span><em>${dstr}</em></div>
            <div class="opt-big mid ${instLabel[2]}">${instLabel[0]} ${instLabel[1]}</div>
            ${astroBarRow("買權未平倉淨額", callNet, Math.max(Math.abs(callNet), Math.abs(putNet), 1))}
            ${astroBarRow("賣權未平倉淨額", putNet, Math.max(Math.abs(callNet), Math.abs(putNet), 1))}
            <p class="opt-note">${instLabel[0]==="中性" ? "三大法人籌碼方向不明確" : `三大法人買權減賣權淨額 ${signed(instBias,0)} 口`}</p></div>
          <div class="opt-card"><div class="opt-card-head"><span>LARGE<br>TRADERS (TOP 10)</span><em>${dstr}</em></div>
            <div class="opt-big mid ${lgLabel[2]}">${lgLabel[0]} ${lgLabel[1]}</div>
            ${astroBarRow("買權 買方－賣方", lgCall, Math.max(Math.abs(lgCall||0), Math.abs(lgPut||0), 1))}
            ${astroBarRow("賣權 買方－賣方", lgPut, Math.max(Math.abs(lgCall||0), Math.abs(lgPut||0), 1))}
            <p class="opt-note">前十大交易人籌碼${lgLabel[0]}<br>此數字加總臺指選擇權所有到期別（週選＋月選），非單獨本週選</p></div>
        </div>
        ${(dow === 0 || dow === 6) ? '<div class="opt-holiday">假日無交易，可利用此時間覆核下週建倉規劃</div>' : ""}
        <div class="opt-query"><div class="opt-query-head"><span>個股籌碼查詢</span>
          <em>資料日期 ${esc(last.date)}</em></div>
          <input id="opt-stock-q" class="black-input" type="search" placeholder="輸入股票代號或名稱，例如 2330 或 台積電" autocomplete="off">
          <button type="button" class="astro-btn" id="opt-stock-go">查詢</button>
          <div id="opt-stock-result"></div></div>
        <p class="astro-foot">判讀為規則化的方向偏向說明，不構成進出場訊號或投資建議。</p></div>`;
      const rl = $("#opt-reload");
      if (rl) rl.onclick = async () => { DERIV = null; await renderAstroDerivatives(); };
      const q = $("#opt-stock-q");
      const doOptQuery = () => {
        const v = q.value.trim();
        const box = $("#opt-stock-result");
        if (!v) { box.innerHTML = '<p class="hint">請輸入股票代號或名稱。</p>'; return; }
        const hit = STOCKS.find(x => x.code === v.split(/\s+/)[0]) ||
                    STOCKS.find(x => x.name === v) || STOCKS.find(x => x.name.includes(v));
        if (!hit) { box.innerHTML = '<p class="hint">找不到這檔股票，請輸入股號或名稱。</p>'; return; }
        box.innerHTML = `<div class="opt-stock-row">
          <span>${esc(hit.code)}　${esc(hit.name)}</span>
          <span>籌碼集中度：${fmt(concOf(hit))}%　外資持股比：${fmt(hit.foreignHoldingRatio)}%</span></div>`;
      };
      if (q) q.onkeydown = e => { if (e.key === "Enter") doOptQuery(); };
      const og = $("#opt-stock-go"); if (og) og.onclick = doOptQuery;
    }
  }
  if (futEl) {
    if (!fLast) futEl.innerHTML = empty("期貨多空");
    else {
      const net = (day, contract, item) => {
        const r = (day.futures||[]).find(x => x.contract === contract && x.item.includes(item));
        return r ? r.oiNet : null; };
      const instNet = (day, contract) => ["自營","投信","外資"].reduce((a,it) => a + (net(day,contract,it)||0), 0);
      const retail = (day, contract) => {
        const oi = day.futOi && day.futOi[contract];
        return oi ? -instNet(day,contract)/oi*100 : null; };
      const equiv = day => (net(day,"TX","外資")||0) + (net(day,"MTX","外資")||0)/4 + (net(day,"TMF","外資")||0)/20;
      const fx = net(fLast,"TX","外資"), fxPrev = fPrev ? net(fPrev,"TX","外資") : null;
      const rM = retail(fLast,"MTX"), rMPrev = fPrev ? retail(fPrev,"MTX") : null;
      const rT = retail(fLast,"TMF"), rTPrev = fPrev ? retail(fPrev,"TMF") : null;
      const last20 = futDays.slice(-35);
      futEl.innerHTML = `<div class="panel">${astroHead("CHIP 02","期貨多空",
          `${esc(fLast.date)} 盤後・散戶多空比＝－三大法人淨未平倉÷總未平倉`)}
        <div class="astro-statgrid chip-stats">
          <div class="astro-stat"><span>外資台指期淨未平倉</span><b class="${cls(fx)}">${signed(fx,0)}<small> 口</small></b>
            <span class="stat-sub">較前日 ${signed(isNum(fx)&&isNum(fxPrev)?fx-fxPrev:null,0)} 口</span></div>
          <div class="astro-stat"><span>外資等值大台（大＋小/4＋微/20）</span><b class="${cls(equiv(fLast))}">${signed(Math.round(equiv(fLast)),0)}<small> 口</small></b>
            <span class="stat-sub">較前日 ${signed(fPrev?Math.round(equiv(fLast)-equiv(fPrev)):null,0)} 口</span></div>
          <div class="astro-stat"><span>小台散戶多空比</span><b class="${cls(rM)}">${signed(rM)}<small> %</small></b>
            <span class="stat-sub">較前日 ${signed(isNum(rM)&&isNum(rMPrev)?rM-rMPrev:null)} pp</span></div>
          <div class="astro-stat"><span>微台散戶多空比</span><b class="${cls(rT)}">${signed(rT)}<small> %</small></b>
            <span class="stat-sub">較前日 ${signed(isNum(rT)&&isNum(rTPrev)?rT-rTPrev:null)} pp</span></div>
        </div></div>
        <div class="panel">${astroHead("TREND","外資淨未平倉 vs 台指期","柱狀：外資台指期淨未平倉（口）；折線：台指期近月收盤")}
        ${astroSvgTrend(last20.map(d=>d.date),
          last20.map(d => ({v: net(d,"TX","外資")})),
          [{vals: last20.map(d => d.txfClose), color:"#7c3aed", label:"台指期"}], "外資淨未平倉")}</div>
        <div class="panel">${astroHead("RETAIL","散戶多空比","散戶多空比＝（散戶多單-散戶空單）÷ 全市場未平倉；數值越高代表散戶越偏多")}
        ${astroSvgLines(last20.map(d=>d.date),
          [{vals: last20.map(d => retail(d,"MTX")), color:"#f59e0b", label:"小台散戶%"},
           {vals: last20.map(d => retail(d,"TMF")), color:"#2563eb", label:"微台散戶%"}])}</div>
        <div class="panel">${astroHead("TABLE","每日明細","")}
        <div class="table-wrap"><table class="astro-table"><thead><tr>
          <th>日期</th><th>台指期收盤</th><th>外資淨未平倉</th><th>投信</th><th>自營</th>
          <th>三大合計</th><th>等值大台</th><th>小台散戶%</th><th>微台散戶%</th></tr></thead><tbody>
          ${[...futDays].reverse().slice(0,30).map(d => `<tr><td>${esc(d.date)}</td>
            <td>${fmt(d.txfClose,0)}</td>
            <td class="${cls(net(d,"TX","外資"))}"><b>${signed(net(d,"TX","外資"),0)}</b></td>
            <td class="${cls(net(d,"TX","投信"))}">${signed(net(d,"TX","投信"),0)}</td>
            <td class="${cls(net(d,"TX","自營"))}">${signed(net(d,"TX","自營"),0)}</td>
            <td class="${cls(instNet(d,"TX"))}">${signed(instNet(d,"TX"),0)}</td>
            <td class="${cls(equiv(d))}">${signed(Math.round(equiv(d)),0)}</td>
            <td class="${cls(retail(d,"MTX"))}">${signed(retail(d,"MTX"))}</td>
            <td class="${cls(retail(d,"TMF"))}">${signed(retail(d,"TMF"))}</td></tr>`).join("")}
          </tbody></table></div></div>`;
    }
  }
  bindCrossHover(document); // 非同步載入後新插入的 SVG 也要有十字線
}

/* ---- 太空人首頁 SCAN 00~03 ---- */
let ASTRO_RADAR_TAB = "industry", ASTRO_CHART_RANGE = 130;
const ASTRO_GROUPS = [
  ["力晶集團",["力晶"]],
  ["力麗集團",["力麗"]],
  ["三商行集團",["三商行"]],
  ["士林紙業集團",["士林紙業"]],
  ["大同集團",["大同"]],
  ["大億集團",["大億"]],
  ["中天生技集團",["中天生技"]],
  ["中信集團",["中信"]],
  ["中華電信集團",["中華電信"]],
  ["中鼎集團",["中鼎"]],
  ["中鋼集團",["中鋼"]],
  ["中環集團",["中環"]],
  ["中纖集團",["中纖"]],
  ["元大集團",["元大"]],
  ["友訊集團",["友訊"]],
  ["友達集團",["友達"]],
  ["日月光集團",["日月光"]],
  ["台泥集團",["台泥"]],
  ["台塑集團",["台塑"]],
  ["台聚集團",["台聚"]],
  ["台積電集團",["台積電"]],
  ["正崴集團",["正崴"]],
  ["正隆集團",["正隆"]],
  ["永豐餘集團",["永豐餘"]],
  ["生達集團",["生達"]],
  ["立益集團",["立益"]],
  ["仰德集團",["仰德"]],
  ["光寶集團",["光寶"]],
  ["宏碁集團",["宏碁"]],
  ["志超集團",["志超"]],
  ["和碩集團",["和碩"]],
  ["旺旺集團",["旺旺"]],
  ["東元集團",["東元"]],
  ["東洋集團",["東洋"]],
  ["炎洲集團",["炎洲"]],
  ["金仁寶集團",["金仁寶"]],
  ["長榮集團",["長榮"]],
  ["南訊集團",["南訊"]],
  ["威京集團",["威京"]],
  ["威盛集團",["威盛"]],
  ["研華集團",["研華"]],
  ["美吾華集團",["美吾華"]],
  ["耐斯集團",["耐斯"]],
  ["英業達集團",["英業達"]],
  ["凌陽集團",["凌陽"]],
  ["能率集團",["能率"]],
  ["國巨集團",["國巨"]],
  ["國產集團",["國產"]],
  ["國碩集團",["國碩"]],
  ["統一集團",["統一"]],
  ["頂新集團",["頂新"]],
  ["富邦集團",["富邦"]],
  ["華立集團",["華立"]],
  ["華新集團",["華新"]],
  ["華榮集團",["華榮"]],
  ["華碩集團",["華碩"]],
  ["新光集團",["新光"]],
  ["萬華集團",["萬華"]],
  ["義聯集團",["義聯"]],
  ["群光藍天集團",["群光藍天"]],
  ["裕隆集團",["裕隆"]],
  ["榮成集團",["榮成"]],
  ["遠東集團",["遠東"]],
  ["遠雄集團",["遠雄"]],
  ["億光集團",["億光"]],
  ["廣達集團",["廣達"]],
  ["潤泰集團",["潤泰"]],
  ["緯創集團",["緯創"]],
  ["震旦集團",["震旦"]],
  ["霖園集團",["霖園"]],
  ["錸德集團",["錸德"]],
  ["燦坤集團",["燦坤"]],
  ["聲寶集團",["聲寶"]],
  ["聯發科集團",["聯發科"]],
  ["聯華集團",["聯華"]],
  ["聯電集團",["聯電"]],
  ["鴻海集團",["鴻海"]],
];
/* 概念股：[分類, 概念名, 產業別[], 名稱關鍵字[]]，本站自訂歸類 */
const ASTRO_CONCEPTS = [
  ["IC設計","SoC晶片",[],["聯發", "瑞昱", "聯詠", "創意", "世芯"]],
  ["IC設計","數位IC",[],["聯發", "聯詠", "瑞昱", "創意", "世芯", "智原", "力旺"]],
  ["IC設計","類比IC",[],["立錡", "致新", "矽力", "茂達", "通嘉"]],
  ["IC設計","顯示驅動IC",[],["聯詠", "天鈺", "敦泰", "矽創", "奕力"]],
  ["IC設計","網通晶片",[],["瑞昱", "立積", "鈺太", "達發"]],
  ["IC設計","電源管理IC",[],["立錡", "致新", "茂達", "通嘉", "矽力"]],
  ["IC設計","記憶體控制IC",[],["群聯", "慧榮", "威剛", "創見"]],
  ["IC設計","高速傳輸IC",[],["祥碩", "譜瑞", "威鋒", "創惟"]],
  ["工業電源","高功率電源",[],["台達電", "光寶", "群電", "全漢", "康舒"]],
  ["太陽能發電","太陽能發電",[],["元晶", "茂迪", "聯合再生", "中美晶", "安集"]],
  ["水資源管理","水資源管理",[],["中宇", "國統", "千附", "山林水"]],
  ["功率半導體","車用二極體",[],["朋程", "強茂", "台半", "德微"]],
  ["功率半導體","功率電晶體",[],["漢磊", "茂矽", "富鼎", "尼克森"]],
  ["半導體設備","先進製程設備",[],["弘塑", "家登", "帆宣", "京鼎", "辛耘"]],
  ["半導體設備","半導體自動化",[],["萬潤", "均華", "志聖", "帆宣", "亞翔"]],
  ["生技製藥","生技製藥",[],["藥華藥", "中裕", "浩鼎", "智擎", "台康"]],
  ["先進材料","先進材料",[],["家登", "勝一", "台特化", "三福化", "晶呈"]],
  ["光通訊技術","CPO封裝",[],["上詮", "波若威", "聯亞", "華星光", "光聖"]],
  ["光通訊技術","光通訊模組",[],["聯亞", "華星光", "光聖", "眾達", "前鼎"]],
  ["光通訊技術","矽光子元件",[],["上詮", "波若威", "聯亞", "統新"]],
  ["光電面板","面板製造",[],["友達", "群創", "彩晶", "瀚宇彩晶"]],
  ["光電面板","背光模組",[],["瑞儀", "中光電", "輔祥", "大億"]],
  ["光電面板","觸控模組",[],["TPK", "宸鴻", "GIS", "業成", "洋華"]],
  ["光學元件","光學鏡頭",[],["大立光", "玉晶光", "亞光", "先進光"]],
  ["光學元件","相機模組",[],["大立光", "玉晶光", "揚明光", "同欣電"]],
  ["再生醫療","再生醫療",[],["長聖", "訊聯", "三顧", "向榮", "基亞"]],
  ["印刷電路板","高階PCB板",[],["欣興", "華通", "健鼎", "金像電", "臻鼎"]],
  ["印刷電路板","IC載板",[],["欣興", "景碩", "南電"]],
  ["印刷電路板","軟板",[],["臻鼎", "台郡", "嘉聯益", "毅嘉"]],
  ["印刷電路板","HDI電路板",[],["欣興", "景碩", "南電", "華通", "健鼎"]],
  ["自動化與機器人","智慧機器人",[],["上銀", "亞德客", "所羅門", "廣明", "達明"]],
  ["伺服器系統","AI伺服器代工",[],["廣達", "緯創", "緯穎", "英業達", "鴻海"]],
  ["汽車零組件","車用零組件",[],["同致", "為升", "怡利電", "胡連", "乙盛"]],
  ["汽車製造","電動車整車",[],["裕隆", "中華", "和泰", "三陽"]],
  ["系統整合","系統整合 (SI)",[],["精誠", "凌群", "敦陽科", "邁達特", "華經"]],
  ["車用動力電池","車用電池",[],["順達", "加百裕", "新盛力", "康普", "美琪瑪"]],
  ["矽智財與客製晶片","AI設計服務",[],["創意", "世芯", "智原", "力旺"]],
  ["矽智財與客製晶片","矽智財(IP)",[],["力旺", "晶心", "M31", "愛普", "智原"]],
  ["矽智財與客製晶片","ASIC",[],["創意", "世芯", "智原", "聯發"]],
  ["金融科技 (FinTech)","第三方支付",[],["綠界", "藍新", "街口", "一卡通"]],
  ["金融控股","金融控股",[],["富邦金", "國泰金", "中信金", "兆豐金", "玉山金"]],
  ["保健與美容","生技美妝",[],["葡萄王", "大江", "杏輝", "佐登"]],
  ["封裝技術","先進封裝",[],["日月光", "力成", "京元", "矽格", "頎邦"]],
  ["封裝技術","成熟封裝",[],["日月光", "力成", "南茂", "超豐"]],
  ["封裝技術","Cowos",[],["日月光", "力成", "京元", "矽格", "欣銓"]],
  ["封裝技術","FOPLP",[],["日月光", "力成", "頎邦", "台星科"]],
  ["封裝技術","玻璃基板",[],["欣興", "景碩", "南電", "台光電", "聯茂"]],
  ["穿戴與空間運算","空間運算裝置",[],["宏達電", "玉晶光", "揚明光", "達邁"]],
  ["美洲近岸外包","全球產能布局",[],["鴻海", "緯創", "英業達", "仁寶", "和碩"]],
  ["重電設備","重電設備",[],["華城", "士電", "中興電", "亞力", "大亞"]],
  ["風力發電","風電",[],["世紀鋼","上緯","永冠","森崴","華城","中興電","亞力"]],
  ["風力發電","海事工程",[],["世紀鋼", "上緯", "永冠", "森崴"]],
  ["海運業務","海運",[],["長榮", "陽明", "萬海", "裕民", "慧洋"]],
  ["特用化學","特殊化學",[],["長春", "勝一", "台特化", "三福化"]],
  ["特殊金屬","特殊合金",[],["榮剛", "精剛", "春雨", "官田鋼"]],
  ["紡織成衣","紡織成衣",[],["儒鴻", "聚陽", "遠東新", "力麗", "南緯"]],
  ["航太工業","航太零組件",[],["漢翔", "寶一", "駐龍", "晟田", "豐達科"]],
  ["記憶體製造","記憶體製造",[],["南亞科", "華邦", "旺宏", "力積電"]],
  ["記憶體模組","記憶體模組",[],["威剛", "創見", "十銓", "宇瞻", "宜鼎"]],
  ["國防軍工","國防軍工",[],["漢翔", "雷虎", "事欣科", "全訊", "千附"]],
  ["終端運算設備","AI PC",[],["廣達", "仁寶", "緯創", "英業達", "華碩"]],
  ["終端運算設備","AI手機",[],["聯發", "大立光", "玉晶光", "台郡", "臻鼎"]],
  ["被動元件","MLCC電容",[],["國巨", "華新科", "信昌電", "禾伸堂"]],
  ["被動元件","電阻與電感",[],["奇力新", "美桀", "台慶科", "越峰"]],
  ["散熱系統","液冷散熱",[],["奇鋐", "雙鴻", "建準", "力致", "超眾"]],
  ["散熱系統","氣冷散熱",[],["奇鋐", "雙鴻", "建準", "泰碩"]],
  ["晶圓製造","先進製程代工",[],["台積電"]],
  ["晶圓製造","成熟與特殊代工",[],["聯電", "世界", "力積電", "南亞科"]],
  ["測試與檢測","高階測試",[],["京元", "欣銓", "矽格", "力成"]],
  ["測試與檢測","測試介面",[],["穎崴", "旺矽", "精測", "雍智"]],
  ["測試與檢測","檢測與材料分析",[],["閎康", "汎銓", "宜特", "材料"]],
  ["無人載具","無人載具",[],["雷虎", "中光電", "亞航", "長榮航太"]],
  ["雲端軟體","資訊安全",[],["安碁", "中華資安", "關貿", "精誠"]],
  ["雲端軟體","雲端基礎設施",[],["廣達", "緯穎", "緯創", "英業達", "技嘉"]],
  ["雲端軟體","雲端軟體託管",[],["零壹", "精誠", "關貿", "倍力"]],
  ["塑膠與石化","石化原料",[],["台塑", "南亞", "台化", "台塑化", "東聯"]],
  ["微電網服務","微電網",[],["台達電", "中興電", "華城", "亞力"]],
  ["資訊安全","資訊安全",[],["安碁", "中華資安", "關貿"]],
  ["電子代工 (EMS)","終端系統代工",[],["鴻海", "和碩", "緯創", "廣達", "仁寶"]],
  ["電子代工 (EMS)","筆電代工",[],["廣達", "仁寶", "緯創", "英業達", "和碩"]],
  ["電子商務","電子商務",[],["富邦媒", "網家", "商店街", "夠麻吉"]],
  ["電池化學材料","電池化學材料",[],["康普", "美琪瑪", "聚和", "長園科"]],
  ["碳權資產","碳權服務",[],["華紙", "永豐餘", "正隆", "榮成"]],
  ["網通設備","無線寬頻 (CPE)",[],["智邦", "中磊", "啟碁", "合勤", "明泰"]],
  ["網通設備","網路交換器",[],["智邦", "明泰", "神準", "智易"]],
  ["網通設備","WiFi 7(次世代網通)",[],["瑞昱", "聯發", "立積", "正基"]],
  ["製鞋工業","製鞋工業",[],["豐泰", "寶成", "來億", "鈺齊"]],
  ["廠務機電","無塵室工程",[],["漢唐", "帆宣", "亞翔", "聖暉", "洋基"]],
  ["數位娛樂","數位娛樂",[],["鈊象", "大宇資", "宇峻", "橘子"]],
  ["數位娛樂硬體","遊戲機供應鏈",[],["鴻海", "台達電", "群光", "原相"]],
  ["衛星通訊","太空AI運算",[],["啟碁", "昇達科", "華通", "同欣電"]],
  ["衛星通訊","低軌衛星硬體",[],["啟碁", "昇達科", "華通", "台揚", "仲琦"]],
  ["衛星通訊","微波通訊元件",[],["昇達科", "同欣電", "台揚"]],
  ["衛星通訊","衛星地面站",[],["啟碁", "昇達科", "台揚", "仲琦"]],
  ["機殼與機構件","伺服器機構件",[],["勤誠", "川湖", "晟銘電", "營邦"]],
  ["機構件與軸承","高階軸承",[],["上銀", "亞德客", "東培", "直得"]],
  ["鋼鐵金屬","鋼鐵金屬",[],["中鋼", "中鴻", "大成鋼", "燁輝", "新光鋼"]],
  ["頻率元件","石英元件",[],["晶技", "希華", "台嘉碩", "加高"]],
  ["儲能設備","儲能系統",[],["台達電", "順達", "加百裕", "新盛力"]],
  ["聲學元件","電聲元件",[],["美律", "康控", "新日興", "鈺太"]],
  ["醫療照護","醫療照護",[],["邦特", "太醫", "雃博", "鐿鈦"]],
  ["醫療器材","醫療器材",[],["邦特", "太醫", "合世", "雃博", "鐿鈦"]],
  ["邊緣運算硬體","工業邊緣設備",[],["研華", "樺漢", "凌華", "瑞祺"]],
  ["邊緣運算硬體","物聯網感測",[],["原相", "盛群", "新唐", "笙泉"]],
  ["邊緣運算硬體","AIoT邊緣設備",[],["研華", "樺漢", "凌華", "神基"]],
  ["大盤市值型指數成分股","台灣50指數",[],[]],
  ["中小型成長型指數成分股","中型100指數",[],[]],
  ["中小型成長型指數成分股","富櫃50指數",[],[]],
  ["中小型成長型指數成分股","富櫃200指數",[],[]],
  ["高股息策略型指數成分股","高股息指數",[],[]],
  ["高股息策略型指數成分股","ESG高股息指數",[],[]],
  ["高股息策略型指數成分股","精選高息指數",[],[]],
  ["高股息策略型指數成分股","中小型高息指數",[],[]],
  ["主題產業型指數成分股","關鍵半導體指數",[],[]],
  ["主題產業型指數成分股","資訊科技指數",[],[]],
  ["主題產業型指數成分股","科技優息指數",[],[]],
  ["ESG指數成分股","公司治理100指數",[],[]],
  ["ESG指數成分股","ESG永續指數",[],[]],
  ["ESG指數成分股","上櫃ESG30指數",[],[]],
];
let ASTRO_PREV_TURN = null;
function astroPrevTurnMap() { // 前一交易日各股成交值（億，量×收盤估算），日期對齊 META.dataDate
  if (!KLINE || !KLINE.dates || !KLINE.series) return null;
  const dates = KLINE.dates, today = META.dataDate || "";
  const idx = dates.indexOf(today);
  let prevIdx;
  if (idx >= 0) prevIdx = idx - 1;
  else { // K線未含資料日：取資料日之前最後一期（不用倒數第二期冒充前日）
    prevIdx = dates.length - 1;
    while (prevIdx >= 0 && today && dates[prevIdx] >= today) prevIdx--;
  }
  if (prevIdx < 0) return null;
  const key = dates[prevIdx] + "|" + today;
  if (ASTRO_PREV_TURN && ASTRO_PREV_TURN.key === key) return ASTRO_PREV_TURN;
  const map = new Map(); let total = 0;
  const universe = new Set(astroStocks().map(x => x.code));
  for (const code in KLINE.series) {
    if (!universe.has(code)) continue;
    const k = (KLINE.series[code] || [])[prevIdx];
    if (!k || !isNum(k[3]) || !isNum(k[4])) continue;
    const v = k[3] * k[4] / 100000;
    map.set(code, v); total += v;
  }
  const todayTotal = astroStocks().reduce((a,x) => a + (x.turnoverValue || 0), 0);
  ASTRO_PREV_TURN = {key, map, total, todayTotal, date: dates[prevIdx]};
  return ASTRO_PREV_TURN;
}
function astroSharePp(turn, codes) {
  const prev = astroPrevTurnMap();
  if (!prev || !prev.total || !prev.todayTotal) return null;
  let prevTurn = 0;
  codes.forEach(c => { prevTurn += prev.map.get(c) || 0; });
  return turn / prev.todayTotal * 100 - prevTurn / prev.total * 100;
}
function astroAgg(name, list, category) {
  const rows = list.filter(x => !isEtfStock(x) && isNum(x.turnoverValue) && x.turnoverValue > 0);
  const turn = rows.reduce((a,x) => a+x.turnoverValue, 0);
  if (!turn) return null;
  return {name, category: category || "", turnover: turn, count: rows.length,
    members: [...rows].sort((a,b)=>b.turnoverValue-a.turnoverValue),
    changePct: rows.reduce((a,x) => a+x.turnoverValue*x.changePct,0)/turn,
    up: rows.filter(x=>x.changePct>0).length, down: rows.filter(x=>x.changePct<0).length,
    leader: [...rows].sort((a,b)=>b.changePct-a.changePct)[0],
    pp: astroSharePp(turn, rows.map(x => x.code))};
}
function astroConceptMembers(c) {
  const [, , inds, keys] = c;
  return STOCKS.filter(x => !isEtfStock(x) && !String(x.code).startsWith("00") && isNum(x.changePct) &&
    (keys.length ? keys.some(k => x.name.includes(k)) : inds.includes(x.industry)));
}
function astroGroupRows(tab) {
  if (tab === "group") return ASTRO_GROUPS.map(([n,keys]) =>
    astroAgg(n, STOCKS.filter(x => !isEtfStock(x) && isNum(x.changePct) && keys.some(k => x.name.startsWith(k))), "集團股"))
    .filter(Boolean).sort((a,b)=>b.turnover-a.turnover);
  if (tab === "sub" || tab === "concept") return ASTRO_CONCEPTS.map(c =>
    astroAgg(c[1], astroConceptMembers(c), c[0])).filter(Boolean)
    .sort((a,b)=>b.turnover-a.turnover);
  return astroIndustries();
}
/* 點泡泡／產業列 → 跳出成分公司清單 */
function showAstroMembers(title, members, meta, category) {
  let box = document.getElementById("astro-member-modal");
  if (!box) { box = document.createElement("div"); box.id = "astro-member-modal"; document.body.appendChild(box); }
  const allRows = [...(members||[])];
  let rows = allRows;
  let sortKey = "turnoverValue", sortDir = -1;
  const cols = [["code","代號"],["name","名稱"],["close","收盤"],["changePct","漲跌%"],
    ["turnoverValue","成交值（億）"]];
  const turn = allRows.reduce((a,x) => a + (x.turnoverValue||0), 0);
  const wchg = turn ? allRows.reduce((a,x) => a + (x.turnoverValue||0)*(x.changePct||0), 0)/turn : null;
  // 占比變化 pp：今日成交占比 vs 前一交易日（同一母體）
  const pp = astroSharePp(turn, allRows.map(x => x.code));
  const cat = category || (ASTRO_CONCEPTS.find(c => c[1] === title) || [])[0] || "";
  const ownCodes = new Set(allRows.map(x => x.code));
  let subs = cat ? ASTRO_CONCEPTS.filter(c => c[0] === cat)
    .map(c => ({name: c[1], members: astroConceptMembers(c).filter(x => ownCodes.has(x.code))}))
    .filter(c => c.members.length) : [];
  if (!subs.length) {
    // 大產業泡泡：細分概念＝成分股所屬的概念分類
    const codes = new Set(allRows.map(x => x.code));
    subs = ASTRO_CONCEPTS
      .map(c => ({name: c[1], members: astroConceptMembers(c).filter(x => codes.has(x.code))}))
      .filter(c => c.members.length >= 2)
      .sort((a,b) => b.members.length - a.members.length).slice(0, 8);
  }
  const bodyHtml = () => [...rows].sort((a,b) => {
    const va = a[sortKey], vb = b[sortKey];
    if (typeof va === "string" || typeof vb === "string")
      return String(va||"").localeCompare(String(vb||""), "zh-Hant") * sortDir;
    return ((va||0) - (vb||0)) * sortDir;
  }).map(x=>`<tr title="點一下看盤後報告" data-member-report="${esc(x.code)}" style="cursor:pointer">
    <td class="as-code">${esc(x.code)}</td>
    <td><b>${esc(x.name)}</b></td>
    <td>${fmt(x.close)}</td>
    <td class="${x.changePct >= 9.5 ? "as-limit-cell" : cls(x.changePct)}">${isNum(x.changePct) ? signed(x.changePct) + "%" : "—"}</td>
    <td>${fmt(x.turnoverValue,2)}</td></tr>`).join("");
  const headHtml = () => cols.map(([k,label]) =>
    `<th class="sortable-th" data-sort-key="${k}" title="點一下排序">${label}${sortKey===k ? (sortDir<0 ? " ▼" : " ▲") : ""}</th>`).join("");
  box.innerHTML = `<div class="astro-modal-backdrop" data-close-members></div>
    <div class="astro-modal" role="dialog" aria-label="${esc(title)}成分股">
      <div class="astro-modal-head"><div><h3>${esc(title)}・成分股</h3>
        <p>${(cat || meta) ? esc(cat || meta) + "｜" : ""}共 ${allRows.length} 檔｜漲跌 <span class="${cls(wchg)}">${signed(wchg)}%</span>｜成交值 ${fmt(turn,2)} 億${isNum(pp) ? `｜占比變化 <span class="${cls(pp)}">${signed(pp,2)} pp</span>` : ""}</p>
        ${subs.length ? `<p class="sub-concepts">細分概念：${subs.map((c,i) =>
          `<button type="button" class="astro-btn sub-chip" data-sub="${i}">${esc(c.name)} <small>${c.members.length}</small></button>`).join("")}
          <button type="button" class="astro-btn sub-chip" data-sub="all">全部 <small>${allRows.length}</small></button></p>` : ""}
        </div>
        <button type="button" class="astro-btn" data-close-members>× 關閉</button></div>
      <h4 class="members-title">成分股 <small>依成交值排序，點個股可看盤後報告</small></h4>
      <div class="table-wrap astro-modal-table"><table class="astro-table"><thead><tr>
        ${headHtml()}
        </tr></thead><tbody>${bodyHtml()}
      </tbody></table></div></div>`;
  box.hidden = false;
  box.querySelectorAll("[data-close-members]").forEach(b => b.onclick = () => { box.hidden = true; });
  const bindSort = () => box.querySelectorAll("[data-sort-key]").forEach(th => th.onclick = () => {
    if (sortKey === th.dataset.sortKey) sortDir = -sortDir;
    else { sortKey = th.dataset.sortKey; sortDir = (sortKey === "code" || sortKey === "name") ? 1 : -1; }
    box.querySelector("thead tr").innerHTML = headHtml();
    box.querySelector("tbody").innerHTML = bodyHtml();
    bindSort();
  });
  bindSort();
  const mtb = box.querySelector("tbody");
  if (mtb) mtb.addEventListener("click", e => {
    const r = e.target.closest("[data-member-report]");
    if (r) showStockReport(r.dataset.memberReport);
  });
  box.querySelectorAll("[data-sub]").forEach(b => b.onclick = () => {
    rows = b.dataset.sub === "all" ? allRows : subs[+b.dataset.sub].members;
    box.querySelector("tbody").innerHTML = bodyHtml();
    box.querySelectorAll("[data-sub]").forEach(x => x.classList.toggle("active", x === b));
  });
}
/* 概念股總覽：搜尋＋依產業分類展開 */
function showAstroConceptOverview() {
  let box = document.getElementById("astro-member-modal");
  if (!box) { box = document.createElement("div"); box.id = "astro-member-modal"; document.body.appendChild(box); }
  const concepts = ASTRO_CONCEPTS.map(c => ({cat:c[0], name:c[1], members:astroConceptMembers(c)}))
    .filter(c => c.members.length);
  const groups = astroGroupRows("group");
  const cats = [...new Set(concepts.map(c => c.cat))];
  const memberTable = rows => `<div class="table-wrap"><table class="astro-table"><thead><tr>
      <th>代號</th><th>公司</th><th>收盤</th><th>漲跌%</th><th>成交量（張）</th><th>成交值（億）</th></tr></thead><tbody>
    ${[...rows].sort((a,b)=>(b.turnoverValue||0)-(a.turnoverValue||0)).map(x=>`<tr>
      <td class="as-code">${esc(x.code)}</td>
      <td><b>${esc(x.name)}</b></td>
      <td>${fmt(x.close)}</td><td>${pctHtml(x.changePct)}</td><td>${fmtInt(x.volume)}</td>
      <td>${fmt(x.turnoverValue,2)}</td></tr>`).join("")}</tbody></table></div>`;
  const render = q => {
    q = (q||"").trim();
    const inc = txt => String(txt || "").toLowerCase().includes(q.toLowerCase());
    const hitConcept = c => !q || inc(c.name) || inc(c.cat) ||
      c.members.some(x => x.code === q || inc(x.name));
    const hitGroup = g => !q || inc(g.name) ||
      g.members.some(x => x.code === q || inc(x.name));
    const shownCats = cats.map(cat => [cat, concepts.filter(c => c.cat===cat && hitConcept(c))])
      .filter(([,list]) => list.length);
    const shownGroups = groups.filter(hitGroup);
    box.querySelector("#concept-overview-body").innerHTML = `
      <h4 class="concept-cat-title">概念股 <span>依產業分類，點開查看</span></h4>
      ${shownCats.length ? shownCats.map(([cat,list]) => `<details class="concept-cat" ${q?"open":""}>
        <summary>▶ <b>${esc(cat)}</b> <span>概念股・${list.length} 個概念</span></summary>
        ${list.map(c => `<details class="concept-item" ${q && (inc(c.name)||c.members.some(x=>x.code===q||inc(x.name)))?"open":""}>
          <summary><b>${esc(c.name)}</b> <span>${c.members.length} 檔</span></summary>
          ${memberTable(c.members)}</details>`).join("")}</details>`).join("")
        : '<p class="hint">找不到符合的概念。</p>'}
      <h4 class="concept-cat-title">集團股 <span>點開查看成分公司</span></h4>
      ${shownGroups.length ? shownGroups.map(g => `<details class="concept-item" ${q?"open":""}>
        <summary><b>${esc(g.name)}</b> <span>${g.count} 檔・成交值 ${fmt(g.turnover,0)} 億</span></summary>
        ${memberTable(g.members)}</details>`).join("") : '<p class="hint">找不到符合的集團。</p>'}`;
  };
  box.innerHTML = `<div class="astro-modal-backdrop" data-close-members></div>
    <div class="astro-modal" role="dialog" aria-label="概念股總覽">
      <div class="astro-modal-head"><div><h3>概念股總覽</h3>
        <p>共 ${concepts.length} 個概念、${groups.length} 個集團（本站自訂歸類）。可輸入股票代號／名稱或概念名稱搜尋。</p></div>
        <button type="button" class="astro-btn" data-close-members>× 關閉</button></div>
      <div class="concept-search"><input id="concept-q" type="search" autocomplete="off"
        placeholder="例：2330、台積電、散熱、CoWoS"><button type="button" class="astro-btn" id="concept-go">搜尋</button></div>
      <div id="concept-overview-body" class="astro-modal-table"></div></div>`;
  box.hidden = false;
  box.querySelectorAll("[data-close-members]").forEach(b => b.onclick = () => { box.hidden = true; });
  render("");
  const inp = box.querySelector("#concept-q");
  inp.oninput = () => render(inp.value);
  box.querySelector("#concept-go").onclick = () => render(inp.value);
}
function renderAstroBattle(el) {
  el = el || $("#astro-battle-body"); if (!el) return;
  const rows = astroOrdinary();
  const buckets = [
    ["漲停", x => x.changePct >= 9.5, "#d92b3a"], ["漲5~9.5%", x => x.changePct >= 5 && x.changePct < 9.5, "#f43f5e"],
    ["漲2~5%", x => x.changePct >= 2 && x.changePct < 5, "#fb7185"], ["漲0~2%", x => x.changePct > 0 && x.changePct < 2, "#fda4af"],
    ["平盤", x => x.changePct === 0, "#94a3b8"], ["跌0~2%", x => x.changePct < 0 && x.changePct > -2, "#86efac"],
    ["跌2~5%", x => x.changePct <= -2 && x.changePct > -5, "#4ade80"], ["跌5~9.5%", x => x.changePct <= -5 && x.changePct > -9.5, "#22c55e"],
    ["跌停", x => x.changePct <= -9.5, "#15803d"]];
  const counts = buckets.map(([label,test,color]) => ({label,color,n:rows.filter(test).length}));
  const total = Math.max(1, rows.length);
  const up = rows.filter(x=>x.changePct>0).length, down = rows.filter(x=>x.changePct<0).length;
  const flat = rows.filter(x=>x.changePct===0).length;
  const lu = rows.filter(x=>x.changePct>=9.5).length, ld = rows.filter(x=>x.changePct<=-9.5).length;
  const turn = rows.reduce((a,x)=>a+(x.turnoverValue||0),0);
  el.innerHTML = `<div class="panel">${astroHead("SCAN 00","大盤戰況",
      `上市＋上櫃普通股漲跌分布，先看今天是全面進攻還是局部突襲・資料時間 ${astroDateLabel()} 盤後`)}
    <div class="astro-statgrid chip-stats">
      ${effectiveIndices().map(i => `<div class="astro-stat"><span>${esc(i.name)}${i.liveAt ? "（即時 " + esc(i.liveAt) + "）" : ""}</span>
        <b>${fmt(i.value)}</b><span class="stat-sub ${cls(i.change)}">${signed(i.change)}（${signed(i.changePct)}%）</span></div>`).join("")}
      <div class="astro-stat"><span>全市場成交值</span><b>${fmt(turn,0)}<small> 億</small></b></div>
      <div class="astro-stat"><span>上漲家數</span><b><span class="up">${up}</span><small> ${fmt(up/total*100,1)}%</small></b></div>
      <div class="astro-stat"><span>下跌家數</span><b><span class="down">${down}</span><small> ${fmt(down/total*100,1)}%</small></b></div>
      <div class="astro-stat"><span>漲停 / 跌停</span>
        <b><span class="up">${lu}</span><small> / </small><span class="down">${ld}</span></b></div>
    </div>
    <div class="dist-bar">${counts.map(c =>
      `<i style="width:${c.n/total*100}%;background:${c.color}" title="${c.label} ${c.n}檔"></i>`).join("")}</div>
    <div class="dist-legend">${counts.map(c =>
      `<span><b>${c.n}</b><br>${c.label}</span>`).join("")}</div></div>`;
}
function astroCategoryRows() {
  const cats = [...new Set(ASTRO_CONCEPTS.map(c => c[0]))];
  return cats.map(cat => {
    const seen = new Map();
    ASTRO_CONCEPTS.filter(c => c[0] === cat).forEach(c =>
      astroConceptMembers(c).forEach(x => seen.set(x.code, x)));
    return astroAgg(cat, [...seen.values()], "");
  }).filter(Boolean).sort((a,b) => b.turnover - a.turnover);
}
function renderAstroRadar(el) {
  el = el || $("#astro-radar-body"); if (!el) return;
  const oldTip = document.getElementById("bubble-tip");
  if (oldTip) oldTip.style.display = "none";
  const tabs = [["industry","大產業"],["sub","細產業"],["group","集團股"]];
  const all = ASTRO_RADAR_TAB === "industry" ? astroCategoryRows()
    : ASTRO_RADAR_TAB === "sub" ? astroGroupRows("sub") : astroGroupRows("group");
  const limit = ASTRO_RADAR_TAB === "group" ? 26 : 32;
  const inds = all.slice(0, limit);
  const kind = ASTRO_RADAR_TAB === "industry" ? "大產業" : ASTRO_RADAR_TAB === "sub" ? "細產業" : "集團股";
  const axisName = ASTRO_RADAR_TAB === "industry" ? "產業" : ASTRO_RADAR_TAB === "sub" ? "概念" : "集團";
  el.innerHTML = `<div class="panel">${astroHead("SCAN 01","產業資金雷達",
      `依自訂${kind}分類：橫軸＝${axisName}漲跌幅（成交值加權），縱軸＝成交值（億，對數刻度），泡泡越大資金越多；顯示成交值前 ${limit} 大${kind}（共 ${all.length} 個）`)}
    <div class="chip-tabs">${tabs.map(t =>
      `<button type="button" class="${t[0]===ASTRO_RADAR_TAB?"active":""}" data-radar-tab="${t[0]}">${t[1]}</button>`).join("")}
      <button type="button" data-concept-overview>概念股總覽</button>
      <button type="button" data-radar-refresh>⟳ 更新</button>
      <span class="hint"><i class="legend-dot up-bg"></i>上漲 <i class="legend-dot down-bg"></i>下跌・點泡泡看成分股</span></div>
    <div class="chart-wrap"><canvas class="astro-bubble-cv" width="1180" height="620"></canvas></div>
    <div class="table-wrap"><table class="astro-table"><thead><tr><th>名稱</th><th>加權漲跌幅</th>
      <th>成交值（億）</th><th>漲/跌家數</th><th>領頭股</th></tr></thead><tbody>
      ${inds.map((a,i) => `<tr><td><button class="stock-link" data-members="${i}"><b>${esc(a.name)}</b></button>${a.category?` <span class="hint">${esc(a.category)}</span>`:""}</td><td>${pctHtml(a.changePct)}</td><td>${fmt(a.turnover,0)}</td>
        <td><span class="up">${a.up}</span> / <span class="down">${a.down}</span></td>
        <td>${a.leader ? `<b>${esc(a.leader.name)}</b> ${pctHtml(a.leader.changePct)}` : "—"}</td></tr>`).join("")}
      </tbody></table></div></div>`;
  el.querySelectorAll("[data-radar-tab]").forEach(b => b.onclick = () => {
    ASTRO_RADAR_TAB = b.dataset.radarTab; renderAstroRadar(el); });
  const ov = el.querySelector("[data-concept-overview]");
  if (ov) ov.onclick = showAstroConceptOverview;
  const rf = el.querySelector("[data-radar-refresh]");
  if (rf) rf.onclick = () => astroManualRefresh(rf,
    () => renderAstroRadar($("#home-radar") || el));
  el.querySelectorAll("[data-members]").forEach(b => b.onclick = () => {
    const a = inds[+b.dataset.members];
    showAstroMembers(a.name, a.members, "", a.category);
  });
  const cv = el.querySelector(".astro-bubble-cv"); if (!cv || !inds.length) return;
  const ctx = cv.getContext("2d"), W = cv.width, H = cv.height;
  const dark = document.body.classList.contains("astro-dark");
  const axis = dark ? "#a89fd0" : "#6b6390";
  const L=92,R=170,T=44,B=64,pw=W-L-R,ph=H-T-B;
  const xs = inds.map(a=>a.changePct);
  let xmin=Math.floor(Math.min(-1,...xs)/2)*2, xmax=Math.ceil(Math.max(1,...xs)/2)*2;
  const logs = inds.map(a=>Math.log10(Math.max(1,a.turnover)));
  let ymin=Math.log10(120), ymax=Math.log10(6000);
  if (Math.min(...logs) < ymin) ymin = Math.floor(Math.min(...logs)*2)/2;
  if (Math.max(...logs) > ymax) ymax = Math.ceil(Math.max(...logs)*2)/2;
  const X=v=>L+(v-xmin)/(xmax-xmin)*pw;
  const Y=v=>T+(ymax-Math.log10(Math.max(1,v)))/(ymax-ymin)*ph;
  ctx.clearRect(0,0,W,H); ctx.font="15px sans-serif";
  const yMid = Y(500);
  ctx.fillStyle="rgba(225,29,72,.06)"; ctx.fillRect(X(0),T,L+pw-X(0),yMid-T);
  ctx.fillStyle="rgba(22,163,74,.05)"; ctx.fillRect(L,yMid,X(0)-L,T+ph-yMid);
  ctx.textAlign="left"; ctx.fillStyle="#7c3aed"; ctx.font="bold 16px sans-serif";
  ctx.fillText("資金停泊區・HOLDING", L+10, T+24);
  ctx.font="13px sans-serif"; ctx.fillStyle=axis;
  ctx.fillText("資金大、弱於大盤", L+10, T+46);
  ctx.textAlign="right"; ctx.fillStyle="#e11d48"; ctx.font="bold 16px sans-serif";
  ctx.fillText("主力攻擊區・LEADING", L+pw-10, T+24);
  ctx.font="13px sans-serif"; ctx.fillStyle=axis;
  ctx.fillText("強於大盤＋資金大", L+pw-10, T+46);
  ctx.fillStyle="#e11d48"; ctx.font="bold 16px sans-serif";
  ctx.fillText("小型突擊區・SNIPER", L+pw-10, T+ph-28);
  ctx.font="13px sans-serif"; ctx.fillStyle=axis;
  ctx.fillText("強於大盤、資金規模小", L+pw-10, T+ph-8);
  ctx.textAlign="left"; ctx.font="bold 16px sans-serif"; ctx.fillStyle="#7c3aed";
  ctx.fillText("觀望區・STANDBY", L+10, T+ph-28);
  ctx.font="13px sans-serif"; ctx.fillStyle=axis;
  ctx.fillText("弱於大盤＋資金小", L+10, T+ph-8);
  ctx.strokeStyle=dark?"rgba(168,159,208,.25)":"rgba(107,99,144,.25)";
  ctx.setLineDash([4,4]);
  ctx.textAlign="center"; ctx.font="14px sans-serif";
  for (let v=xmin; v<=xmax; v+=2){const x=X(v);
    ctx.beginPath();ctx.moveTo(x,T);ctx.lineTo(x,T+ph);ctx.stroke();
    ctx.fillStyle=axis;ctx.fillText((v>0?"+":"")+v+"%",x,H-34);}
  ctx.textAlign="right";
  [200,500,1000,2000,5000].forEach(v=>{ if (Math.log10(v)<ymin||Math.log10(v)>ymax) return;
    const y=Y(v);
    ctx.beginPath();ctx.moveTo(L,y);ctx.lineTo(L+pw,y);ctx.stroke();
    ctx.fillStyle=axis;ctx.fillText(fmt(v,0)+"億",L-8,y+5);});
  ctx.setLineDash([]);
  ctx.strokeStyle="#a78bfa";ctx.beginPath();ctx.moveTo(X(0),T);ctx.lineTo(X(0),T+ph);ctx.stroke();
  ctx.beginPath();ctx.moveTo(L,yMid);ctx.lineTo(L+pw,yMid);ctx.stroke();
  ctx.fillStyle=axis;ctx.textAlign="center";ctx.font="14px sans-serif";
  ctx.fillText(axisName+"漲跌幅 →", L+pw/2, H-10);
  const tmax=Math.max(...inds.map(a=>a.turnover));
  const bubbles=[];
  [...inds].sort((a,b)=>b.turnover-a.turnover).forEach(a=>{
    const r=14+52*Math.sqrt(a.turnover/tmax);
    const bx=X(a.changePct), by=Y(a.turnover);
    bubbles.push({a,x:bx,y:by,r});
    drawBubble3D(ctx,bx,by,r,a.changePct>=0);
  });
  [...inds].sort((a,b)=>b.turnover-a.turnover).slice(0,14).forEach(a=>{
    const r=14+52*Math.sqrt(a.turnover/tmax);
    const bx=X(a.changePct), by=Y(a.turnover);
    ctx.textAlign="left"; ctx.font="bold 15px sans-serif";
    ctx.fillStyle=dark?"#efeaff":"#241b4d";
    ctx.fillText(a.name.replace(/集團$/,""), bx+r*.55, by-2);
    ctx.font="14px sans-serif";
    ctx.fillStyle=a.changePct>=0?"#e11d48":"#059669";
    ctx.fillText(`${signed(a.changePct)}%・${fmt(a.turnover,0)}億`, bx+r*.55, by+18);
  });
  cv.style.cursor="pointer";
  let tip = document.getElementById("bubble-tip");
  if (!tip) { tip = document.createElement("div"); tip.id = "bubble-tip"; document.body.appendChild(tip); }
  const totalTurn = inds.reduce((s2,a)=>s2+a.turnover,0);
  const pick = e => {
    const rect=cv.getBoundingClientRect();
    const mx=(e.clientX-rect.left)*W/rect.width, my=(e.clientY-rect.top)*H/rect.height;
    return [...bubbles].reverse().find(b=>Math.hypot(mx-b.x,my-b.y)<=Math.max(b.r,18));
  };
  cv.onclick = e => { const hit=pick(e); if (!hit) return;
    tip.style.display = "none";
    showAstroMembers(hit.a.name, hit.a.members, "", hit.a.category); };
  cv.onmousemove = e => {
    const hit = pick(e);
    cv.style.cursor = hit ? "pointer" : "default";
    if (!hit) { tip.style.display = "none"; return; }
    const a = hit.a;
    const flat = Math.max(0, (a.members||[]).length - a.up - a.down);
    tip.innerHTML = `<b>${esc(a.name)}</b><br>` +
      `漲跌幅 <span class="${cls(a.changePct)}">${signed(a.changePct)}%</span><br>` +
      `成交值 ${fmt(a.turnover,2)} 億（占 ${totalTurn ? fmt(a.turnover/totalTurn*100,2) : "—"}%）<br>` +
      (isNum(a.pp) ? `占比變化 <span class="${cls(a.pp)}">${signed(a.pp,2)} pp</span><br>` : "") +
      `漲 ${a.up} / 跌 ${a.down} / 平 ${flat}<br>` +
      `<span class="hint">點一下看成分股</span>`;
    tip.style.display = "block";
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    let left = e.clientX + 16;
    if (left + tw > window.innerWidth - 8) left = e.clientX - tw - 16;
    left = Math.max(8, Math.min(Math.max(8, window.innerWidth - tw - 8), left));
    let top = e.clientY + 14;
    if (top + th > window.innerHeight - 8) top = e.clientY - th - 14;
    top = Math.max(8, Math.min(Math.max(8, window.innerHeight - th - 8), top));
    tip.style.left = left + "px";
    tip.style.top = top + "px";
  };
  cv.onmouseleave = () => { tip.style.display = "none"; };
}
function renderAstroFlow(el) {
  el = el || $("#astro-flow-body"); if (!el) return;
  if (!KLINE) { el.innerHTML = `<div class="panel">${astroHead("SCAN 02","細產業資金流向排行","")}<p class="hint">前一交易日成交值載入中…</p></div>`; return; }
  const prevInfo = astroPrevTurnMap();
  const inds = astroIndustries();
  const total = prevInfo ? prevInfo.todayTotal : inds.reduce((a,x)=>a+x.turnover,0);
  const rows = inds.map(a => {
    const share = total ? a.turnover/total*100 : 0;
    const pp = astroSharePp(a.turnover, a.members.map(x => x.code));
    return {...a, share, pp: isNum(pp) ? pp : 0};
  }).sort((a,b)=>b.pp-a.pp);
  const max = Math.max(.01, ...rows.map(a=>Math.abs(a.pp)));
  const flowShown = window.__flowAll ? rows : rows.slice(0, 20);
  el.innerHTML = `<div class="panel">${astroHead("SCAN 02","細產業資金流向排行",
      `成交占比變化（pp，紅流入、綠流出）・${astroDateLabel()}`)}
    ${flowShown.map((a,i) => `<div class="flow-row" data-flow-members="${rows.indexOf(a)}" title="點看成分公司" style="cursor:pointer"><span class="flow-name">${esc(a.name)}</span>
      <span class="flow-track"><i class="${a.pp>=0?"pos":"neg"}" style="width:${Math.abs(a.pp)/max*50}%;${a.pp>=0?"left:50%":"right:50%"}"></i></span>
      <b class="${cls(a.pp)}">${signed(a.pp,2)} pp</b>
      <span class="flow-meta">占比 ${fmt(a.share,2)}%・${fmt(a.turnover,0)}億・${pctHtml(a.changePct)}</span></div>`).join("")}
    ${!window.__flowAll && rows.length > 20 ? `<div style="text-align:center;margin:14px 0">
      <button type="button" class="astro-btn" id="flow-all">顯示全部 ${rows.length} 個細產業</button></div>` : ""}</div>`;
  const fa = el.querySelector("#flow-all");
  if (fa) fa.onclick = () => { window.__flowAll = true; renderAstroFlow(el); };
  el.querySelectorAll("[data-flow-members]").forEach(r => r.onclick = () => {
    const a = rows[+r.dataset.flowMembers];
    showAstroMembers(a.name, a.members, `成交占比變化 ${signed(a.pp,2)} pp・成交值 ${fmt(a.turnover,0)} 億`);
  });
}
function renderAstroLeaders(el) {
  el = el || $("#astro-leaders-body"); if (!el) return;
  const allInd = astroIndustries(); const totTurn = allInd.reduce((a,x)=>a+x.turnover,0);
  const top = [...allInd].sort((a,b)=>b.changePct-a.changePct).slice(0,5);
  el.innerHTML = `<div class="panel">${astroHead("SCAN 03","今日領漲產業",
      `上市＋上櫃產業依成交值加權漲幅前五・${astroDateLabel()}`)}
    <div class="table-wrap"><table class="astro-table"><thead><tr><th>#</th><th>產業</th>
      <th>漲跌家數</th><th>漲跌%</th><th>成交值（億）</th><th>占比</th><th>領頭股</th><th>領頭股漲幅</th></tr></thead><tbody>
      ${top.map((a,i)=>`<tr><td class="as-rank">${String(i+1).padStart(2,"0")}</td>
        <td class="as-name"><b>${esc(a.name)}</b></td>
        <td><span class="up">${a.up}</span> / <span class="down">${a.down}</span> / ${a.count-a.up-a.down}</td>
        <td>${pctHtml(a.changePct)}</td><td>${fmt(a.turnover,2)}</td>
        <td>${totTurn?fmt(a.turnover/totTurn*100,2):"—"}%</td>
        <td>${a.leader?`<b>${esc(a.leader.code)} ${esc(a.leader.name)}</b>`:"—"}</td>
        <td>${a.leader?pctHtml(a.leader.changePct):"—"}</td></tr>`).join("")}
      </tbody></table></div></div>`;
}
function astroChartHtml(prefix) {
  const cur = astroChartCode ? STOCKS.find(x => x.code === astroChartCode) : null;
  return `<div class="panel">${astroHead("CHART","盤後看盤","日 K 線＋均線（5／10／20 日）、成交量、KD、RSI。預設顯示加權指數，可搜尋任一檔個股。")}
    <div class="astro-search">
      <input id="${prefix}-search" class="cal-search" type="search" list="astro-stock-list" placeholder="輸入代號或名稱，例：2330、台積電" autocomplete="off" value="${cur ? esc(cur.code + " " + cur.name) : ""}">
      <datalist id="astro-stock-list"></datalist>
      <button type="button" class="astro-btn" id="${prefix}-go">查詢</button>
      <button type="button" class="astro-btn" id="${prefix}-index">加權指數</button>
      <span class="chip-tabs range-tabs">${[[66,"3個月"],[130,"6個月"],[9999,"全部"]].map(r =>
        `<button type="button" class="${ASTRO_CHART_RANGE===r[0]?"active":""}" data-chart-range="${r[0]}">${r[1]}</button>`).join("")}</span>
    </div>
    <div class="chart-info" id="${prefix}-info"></div>
    <div class="chart-wrap"><canvas id="${prefix}-canvas" width="1180" height="560"></canvas></div></div>`;
}
function renderAstroHome() {
  const el = $("#astro-home-body"); if (!el) return;
  el.innerHTML = `<div id="home-battle"></div><div id="home-chart">${astroChartHtml("home-chart")}</div>
    <div id="home-radar"></div><div id="home-flow"></div><div id="home-leaders"></div>`;
  renderAstroBattle($("#home-battle"));
  renderAstroRadar($("#home-radar"));
  renderAstroFlow($("#home-flow"));
  renderAstroLeaders($("#home-leaders"));
  bindAstroChart("home-chart");
  drawAstroChart("home-chart");
}
function bindAstroChart(prefix) {
  const go = document.getElementById(prefix+"-go"), idx = document.getElementById(prefix+"-index");
  const inp = document.getElementById(prefix+"-search");
  if (idx) idx.onclick = () => { astroChartCode = ""; if (inp) inp.value = ""; drawAstroChart(prefix); };
  const run = () => {
    const q = (inp.value || "").trim();
    if (!q) { astroChartCode = ""; drawAstroChart(prefix); return; }
    const hit = STOCKS.find(x => x.code === q.split(/\s+/)[0]) ||
                STOCKS.find(x => x.name === q) || STOCKS.find(x => x.name.includes(q));
    if (!hit) { document.getElementById(prefix+"-info").textContent = "找不到這檔股票，請輸入股號或名稱。"; return; }
    astroChartCode = hit.code; loadDetailData().then(() => drawAstroChart(prefix));
  };
  if (go) go.onclick = run;
  if (inp) inp.onkeydown = e => { if (e.key === "Enter") run(); };
  document.querySelectorAll("[data-chart-range]").forEach(b => b.onclick = () => {
    ASTRO_CHART_RANGE = +b.dataset.chartRange;
    chartViewReset("astro:" + (astroChartCode || "index"), ASTRO_CHART_RANGE);
    document.querySelectorAll("[data-chart-range]").forEach(x =>
      x.classList.toggle("active", +x.dataset.chartRange === ASTRO_CHART_RANGE));
    drawAstroChart(prefix); });
}
function drawAstroChart(prefix, hoverIdx) {
  prefix = prefix || "home-chart";
  const cv = document.getElementById(prefix+"-canvas"); if (!cv || !MARKET) return;
  const list = $("#astro-stock-list");
  if (list && !list.options.length)
    list.innerHTML = STOCKS.map(x => `<option value="${esc(x.code)} ${esc(x.name)} ${esc(x.market || "")}"></option>`).join("");
  let {name, rows} = astroSeries();
  const _av = chartView("astro:" + (astroChartCode || "index"), rows.length,
    Math.min(ASTRO_CHART_RANGE, rows.length));
  rows = rows.slice(Math.max(0, rows.length - _av.endOffset - _av.count),
                    rows.length - _av.endOffset);
  if (!astroChartCode && KLINE && KLINE.dates && KLINE.series) {
    // 加權指數成交金額＝全市場個股成交值合計（億）
    const volByDate = {};
    for (const code in KLINE.series) {
      const arr = KLINE.series[code] || [];
      arr.forEach((k, i) => {
        if (k && isNum(k[3]) && isNum(k[4]))
          volByDate[KLINE.dates[i]] = (volByDate[KLINE.dates[i]] || 0) + k[3] * k[4] / 100000;
      });
    }
    rows.forEach(r => { if (!isNum(r.volume)) r.volume = volByDate[r.date] || null; });
  }
  const info = document.getElementById(prefix+"-info");
  if (!rows.length) { if (info) info.textContent = "K線資料載入中…"; return; }
  const stock = astroChartCode ? STOCKS.find(x => x.code === astroChartCode) : null;
  const last = rows.at(-1), prev = rows.at(-2);
  const chgAmt = prev ? last.close - prev.close : null;
  const chg = prev && prev.close ? (last.close/prev.close-1)*100 : null;
  const closes = rows.map(r=>r.close);
  const ma5=astroMA(closes,5), ma10=astroMA(closes,10), ma20=astroMA(closes,20);
  const kd=astroKD(rows), rsi6=astroRSI(closes,6), rsi12=astroRSI(closes,12);
  const hi0 = isNum(hoverIdx) ? Math.max(0, Math.min(rows.length-1, hoverIdx)) : rows.length-1;
  const hr = rows[hi0];
  if (info) info.innerHTML =
    `<div class="chart-title-row"><span class="chart-stock-name">${esc(stock ? stock.name : name)}</span>` +
    (stock ? `<span class="hint">${esc(stock.code)}・${esc(stock.market || "")}</span>` : "") +
    `<span class="chart-last-price ${cls(chg)}">${fmt(last.close)}</span>` +
    `<span class="${cls(chg)}">${isNum(chgAmt) ? (chgAmt > 0 ? "▲" : chgAmt < 0 ? "▼" : "") + fmt(Math.abs(chgAmt)) : ""} (${isNum(chg) ? signed(chg) + "%" : "—"})</span>` +
    (stock ? `<button type="button" class="astro-btn chart-report-btn" data-chart-report="${esc(stock.code)}">盤後報告</button>` : "") +
    `</div><div class="chart-ohlc">${esc(hr.date.replaceAll("-", "/"))}　開 ${fmt(hr.open)}　高 ${fmt(hr.high)}　低 ${fmt(hr.low)}　` +
    `<span class="${cls(hr.close - hr.open)}">收 ${fmt(hr.close)}</span>　` +
    `<span style="color:#f59e0b">MA5 ${fmt(ma5[hi0])}</span>　` +
    `<span style="color:#7c3aed">MA10 ${fmt(ma10[hi0])}</span>　` +
    `<span style="color:#3b82f6">MA20 ${fmt(ma20[hi0])}</span></div>`;
  const rb = info && info.querySelector("[data-chart-report]");
  if (rb) rb.onclick = () => showStockReport(rb.dataset.chartReport);
  const ctx=cv.getContext("2d"), W=cv.width, H=cv.height;
  const dark=document.body.classList.contains("astro-dark");
  const axis=dark?"#a89fd0":"#6b6390", grid=dark?"rgba(168,159,208,.18)":"rgba(107,99,144,.18)";
  ctx.clearRect(0,0,W,H); ctx.font="14px sans-serif";
  const L=16,R=86,pw=W-L-R;
  const panels=[{y:14,h:250},{y:310,h:70},{y:420,h:62},{y:512,h:34}];
  const X=i=>L+(rows.length===1?pw/2:i/(rows.length-1)*pw);
  const axisRight=(p,min,max,fmtY,steps)=>{
    ctx.strokeStyle=grid;ctx.fillStyle=axis;ctx.textAlign="left";
    for (let i=0;i<=steps;i++){const t=i/steps,y=p.y+p.h*t;
      ctx.beginPath();ctx.moveTo(L,y);ctx.lineTo(L+pw,y);ctx.stroke();
      ctx.fillText(fmtY(max-(max-min)*t),L+pw+8,y+5);}
    return v=>p.y+(max-v)/((max-min)||1)*p.h;
  };
  let hi=Math.max(...rows.map(r=>r.high)), lo=Math.min(...rows.map(r=>r.low));
  const pad=(hi-lo)*.06||1; hi+=pad; lo-=pad;
  const step0 = Math.pow(10, Math.floor(Math.log10((hi-lo)/6 || 1)));
  const step = [1,2,2.5,5,10].map(m=>m*step0).find(v=>(hi-lo)/v<=7) || step0*10;
  lo = Math.floor(lo/step)*step; hi = Math.ceil(hi/step)*step;
  const Y=axisRight(panels[0],lo,hi,v=>fmt(v),Math.round((hi-lo)/step));
  const bw=Math.max(1.5,pw/rows.length*.62);
  rows.forEach((r,i)=>{
    const up=r.close>=r.open,c=up?"#d92b3a":"#16a34a";
    ctx.strokeStyle=c;ctx.fillStyle=c;
    ctx.beginPath();ctx.moveTo(X(i),Y(r.high));ctx.lineTo(X(i),Y(r.low));ctx.stroke();
    const y1=Y(Math.max(r.open,r.close)),y2=Y(Math.min(r.open,r.close));
    ctx.fillRect(X(i)-bw/2,y1,bw,Math.max(1.5,y2-y1));
  });
  [[ma5,"#f59e0b"],[ma10,"#7c3aed"],[ma20,"#3b82f6"]].forEach(([ma,c])=>{
    ctx.strokeStyle=c;ctx.lineWidth=1.8;ctx.beginPath();let st=false;
    ma.forEach((v,i)=>{if(!isNum(v))return;
      if(!st){ctx.moveTo(X(i),Y(v));st=true;}else ctx.lineTo(X(i),Y(v));});
    ctx.stroke();ctx.lineWidth=1;
  });
  // 最後價格虛線＋標籤
  const lastUp = !prev || last.close >= prev.close;
  ctx.strokeStyle=lastUp?"#d92b3a":"#16a34a";ctx.setLineDash([2,4]);
  ctx.beginPath();ctx.moveTo(L,Y(last.close));ctx.lineTo(L+pw,Y(last.close));ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle=lastUp?"#d92b3a":"#16a34a";
  ctx.fillRect(L+pw+2,Y(last.close)-11,R-6,22);
  ctx.fillStyle="#fff";ctx.textAlign="center";
  ctx.fillText(fmt(last.close),L+pw+R/2-2,Y(last.close)+5);
  const vols=rows.map(r=>r.volume||0),vmax=Math.max(1,...vols);
  ctx.fillStyle=axis;ctx.textAlign="left";
  ctx.fillText(astroChartCode ? `成交量 ${fmtInt(hr.volume)} 張` : `成交金額 ${fmtInt(hr.volume)} 億`,L,panels[1].y-8);
  const Yv=axisRight(panels[1],0,vmax,v=>v>=1000?fmt(v/1000,0)+"K":fmtInt(v),2);
  rows.forEach((r,i)=>{if(!r.volume)return;
    ctx.fillStyle=r.close>=r.open?"rgba(217,43,58,.75)":"rgba(22,163,74,.75)";
    ctx.fillRect(X(i)-bw/2,Yv(r.volume),bw,panels[1].y+panels[1].h-Yv(r.volume));});
  const line=(vals,p,min,max,c)=>{
    const Yp=v=>p.y+(max-v)/((max-min)||1)*p.h;
    ctx.strokeStyle=c;ctx.lineWidth=1.8;ctx.beginPath();let st=false;
    vals.forEach((v,i)=>{if(!isNum(v))return;
      if(!st){ctx.moveTo(X(i),Yp(v));st=true;}else ctx.lineTo(X(i),Yp(v));});
    ctx.stroke();ctx.lineWidth=1;
  };
  ctx.fillStyle=axis;ctx.textAlign="left";
  ctx.fillText("KD(9,3,3)",L,panels[2].y-8);
  ctx.fillStyle="#3b82f6";ctx.fillText(`K ${fmt(kd[hi0].k)}`,L+86,panels[2].y-8);
  ctx.fillStyle="#f59e0b";ctx.fillText(`D ${fmt(kd[hi0].d)}`,L+168,panels[2].y-8);
  axisRight(panels[2],0,100,v=>fmt(v,0),2);
  line(kd.map(x=>x.k),panels[2],0,100,"#3b82f6");
  line(kd.map(x=>x.d),panels[2],0,100,"#f59e0b");
  ctx.fillStyle=axis;ctx.textAlign="left";
  ctx.fillText("RSI(6,12)",L,panels[3].y-8);
  ctx.fillStyle="#d92b3a";ctx.fillText(`RSI6 ${fmt(rsi6[hi0],1)}`,L+80,panels[3].y-8);
  ctx.fillStyle="#0e7c86";ctx.fillText(`RSI12 ${fmt(rsi12[hi0],1)}`,L+170,panels[3].y-8);
  axisRight(panels[3],0,100,v=>fmt(v,0),2);
  line(rsi6,panels[3],0,100,"#d92b3a");
  line(rsi12,panels[3],0,100,"#0e7c86");
  // 十字線＋黑標籤
  if (isNum(hoverIdx)) {
    ctx.strokeStyle=axis;ctx.setLineDash([5,5]);
    ctx.beginPath();ctx.moveTo(X(hi0),panels[0].y);ctx.lineTo(X(hi0),panels[3].y+panels[3].h);ctx.stroke();
    ctx.beginPath();ctx.moveTo(L,Y(hr.close));ctx.lineTo(L+pw,Y(hr.close));ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle="#111827";ctx.fillRect(L+pw+2,Y(hr.close)-11,R-6,22);
    ctx.fillStyle="#fff";ctx.textAlign="center";
    ctx.fillText(fmt(hr.close),L+pw+R/2-2,Y(hr.close)+5);
    ctx.fillStyle="#111827";ctx.fillRect(L+pw+2,Yv(hr.volume||0)-11,R-6,22);
    ctx.fillStyle="#fff";
    ctx.fillText(hr.volume>=1000?fmt(hr.volume/1000,2)+"K":fmtInt(hr.volume),
      L+pw+R/2-2,Yv(hr.volume||0)+5);
  }
  ctx.fillStyle=axis;ctx.textAlign="center";
  [0,Math.floor(rows.length/2),rows.length-1].forEach(i=>
    ctx.fillText(rows[i].date.slice(5).replace("-","/"),X(i),H-4));
  cv.onmousemove = e => {
    const rect=cv.getBoundingClientRect();
    const mx=(e.clientX-rect.left)*W/rect.width;
    const idx=Math.round((mx-L)/pw*(rows.length-1));
    if (idx>=0 && idx<rows.length && idx!==hoverIdx) drawAstroChart(prefix, idx);
  };
  cv.onmouseleave = () => drawAstroChart(prefix);
  attachChartZoom(cv, "astro:" + (astroChartCode || "index"),
    () => astroSeries().rows.length, () => ASTRO_CHART_RANGE, () => drawAstroChart(prefix));
}

/* ================= 分頁切換（雙專區） ================= */
function enterZone(zone) {
  const feats = zone === "astro" ? ASTRO_FEATURES
    : APLUS_FEATURES;
  const first = feats.find(([v]) => canView(v));
  if (!first) { showView("home"); return; }
  currentZone = zone;
  showView(first[0]);
}
$("#tabs").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-view]");
  if (!btn || btn.hidden) return;
  showView(btn.dataset.view);
});
$$(".zone-switch button[data-zone]").forEach(b =>
  b.addEventListener("click", () => b.dataset.zone === "home" ? showView("home") : enterZone(b.dataset.zone)));
const brandHome = $("#brand-home");
if (brandHome) brandHome.addEventListener("click", () => showView("home"));
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  const modal = document.getElementById("astro-member-modal");
  if (modal && !modal.hidden) modal.hidden = true;
  const tip = document.getElementById("bubble-tip");
  if (tip) tip.style.display = "none";
});
document.addEventListener("click", (e) => {
  if (e.target.closest("#btn-astro-member-toggle")) {
    setAstroMemberVisible(!astroMemberVisible); return;
  }
  if (e.target.closest("#btn-astro-owner-hide")) {
    setAstroOwnerShow(false); showView("home"); return;
  }
  const z = e.target.closest("[data-enter-zone]");
  if (z) { enterZone(z.dataset.enterZone); return; }
  const g = e.target.closest("[data-go-view]");
  if (g) { if (g.dataset.goZone) currentZone = g.dataset.goZone; showView(g.dataset.goView); }
});


/* ================= 個股詳情：K線＋均線＋量分布＋大戶持股變化 ================= */
let KLINE = null, HOLDINGS_M = null, DIV_HIST = null, FIN = null, PER_HIST = null, PROFILE = null, BIZ = null, IR = null, detailCode = null, detailDays = 260, prevView = "screener";
let holdingsPromise = null;
/* 每月大戶持股獨立載入：失敗/空檔不快取成空物件（舊版抓失敗一次就整站
   永遠空白），下次呼叫自動重抓；載到後若彙整已先畫，重畫彙整補上數字。 */
function loadHoldingsMonthly() {
  if (HOLDINGS_M) return Promise.resolve(HOLDINGS_M);
  if (holdingsPromise) return holdingsPromise;
  holdingsPromise = (async () => {
    const r = await fetch("data/holdings_monthly.json?t=" + Date.now(), {cache: "no-store"});
    if (!r.ok) throw new Error("holdings_monthly " + r.status);
    const d = await r.json();
    if (!d || !Object.keys(d.foreign || {}).length)
      throw new Error("holdings_monthly empty");
    HOLDINGS_M = d;
    if (typeof DIGEST !== "undefined" && DIGEST && DIGEST.summary) renderDigest();
    return d;
  })().catch(e => { holdingsPromise = null; throw e; });
  return holdingsPromise;
}
async function loadDetailData() {
  // 各檔平行載入，holdings 不被 K線/財報大檔擋住
  const jobs = [loadHoldingsMonthly().catch(() => null)];
  if (!KLINE) jobs.push((async () => {
    try { KLINE = await (await fetch("data/kline.json", {cache: "no-cache"})).json(); }
    catch (e) { KLINE = {dates: [], series: {}}; }
  })());
  if (!FIN) {
    try { FIN = await (await fetch("data/fin_charts.json", {cache: "no-cache"})).json(); }
    catch (e) { FIN = {stocks: {}}; }
    splitPatchStockEps();
    try {
      const sup = await (await fetch("data/fin_supplement.json", {cache: "no-cache"})).json();
      for (const code in sup) {
        FIN.stocks[code] = FIN.stocks[code] || {};
        for (const k in sup[code])
          if (!FIN.stocks[code][k] || !FIN.stocks[code][k].some(v => v != null))
            FIN.stocks[code][k] = sup[code][k];
      }
    } catch (e) {}
  }
  if (!PER_HIST) {
    try { PER_HIST = await (await fetch("data/per_history.json", {cache: "no-cache"})).json(); }
    catch (e) { PER_HIST = {months: [], stocks: {}}; }
  }
  if (!PROFILE) {
    try { PROFILE = await (await fetch("data/company_profile.json", {cache: "no-cache"})).json(); }
    catch (e) { PROFILE = {}; }
  }
  if (!BIZ) {
    try { BIZ = await (await fetch("data/company_business.json", {cache: "no-cache"})).json(); }
    catch (e) { BIZ = {}; }
  }
  if (!DIV_HIST) {
    try { DIV_HIST = await (await fetch("data/dividend_history.json", {cache: "no-cache"})).json(); }
    catch (e) { DIV_HIST = {history: {}}; }
    splitAdjustDivHist();
  }
  if (!IR) {
    try { IR = await (await fetch("data/ir_conferences.json", {cache: "no-cache"})).json(); }
    catch (e) { IR = {stocks: {}, monthsCovered: [], coveredCodes: 0}; }
  }
  await Promise.all(jobs);
}
function showView(name) {
  if (!canView(name)) name = "home";
  if (name !== "detail") stopStockIntraday();
  currentView = name;
  currentZone = zoneOf(name);
  try { sessionStorage.setItem("tidebot-view",
    JSON.stringify({view: name, zone: currentZone, code: name === "detail" ? detailCode : ""})); } catch (e) {}
  document.body.classList.toggle("in-astro", currentZone === "astro");
  $$(".theme-toggle").forEach(b => { b.textContent = currentZone === "astro"
    ? (document.body.classList.contains("astro-dark") ? "☀ 淺色" : "☾ 深色")
    : (currentTheme() === "dark" ? "淡色系" : "深色系"); });
  ALL_VIEWS.forEach(v => { const el = $("#view-" + v); if (el) el.hidden = v !== name; });
  $$("#tabs button").forEach(b => b.classList.toggle("active", b.dataset.view === name));
  applyPerms();
  /* 標籤選單一排橫滑：目前頁籤自動捲到看得到的位置 */
  const activeTab = document.querySelector("#tabs button.active:not([hidden])");
  if (activeTab) activeTab.scrollIntoView({block: "nearest", inline: "nearest"});
  if (name === "admin") { bindAdminTabs(); renderAdmin(); }
  if (name === "changelog") renderChangelog();
  if (name === "calendar") loadCalendar();
  if (name === "preopen") { loadPreopen(); loadTxf(); refreshDigest(true);
    loadCalendar().then(() => { if (currentView === "preopen") renderPreopen(); }); }
  if (name === "activeetf") loadActiveEtf();
  if (name === "inventory") renderInventory();
  if (name === "paper") { renderPaper(); loadPaper(); }
  if (name === "watchlist") { renderWatchlist(); }
  if (name === "inventory" || name === "watchlist" || name === "detail" || name === "preopen" || name === "paper" || name === "overview") { ensureLiveQuoteTimer(); refreshLiveQuotes(); }
  if (name.startsWith("astro-")) renderAstroAll();
  const tip = document.getElementById("bubble-tip"); if (tip) tip.style.display = "none";
  window.scrollTo(0, 0);
}
async function openStock(code) {
  if (!canView("detail")) { alert("目前帳號未開放個股頁，請聯絡站長設定可觀看功能。"); return; }
  const s = STOCKS.find(x => x.code === code);
  if (!s) return;
  const cur = ALL_VIEWS.filter(v => v !== "detail" && v !== "admin")
    .find(v => { const el = $("#view-" + v); return el && !el.hidden; });
  if (cur) prevView = cur;
  detailCode = code;
  const etf = isEtfStock(s);
  const who = `${s.name}（${s.code}）`;
  const setTitle = (id, etfText, text) => { const el = $(id); if (el) el.textContent = who + " " + (etf ? etfText : text); };
  setTitle("#detail-intraday-title", "當日即時走勢", "當日即時走勢");
  setTitle("#detail-bigsmall-title", "大戶散戶", "大戶散戶");
  setTitle("#detail-tech-title", "技術面K線", "技術面K線");
  setTitle("#detail-holdings-title", "大戶持股變化（每週＋歷月）", "大戶持股變化（每週＋歷月）");
  setTitle("#detail-activeetf-title", "主動ETF持有", "主動ETF持有");
  setTitle("#detail-fin-title", "ETF 完整分析", "財務圖表");
  setTitle("#detail-dividend-title", "配息紀錄", "股息政策");
  setTitle("#detail-intel-title", "ETF 營運重點", "公司營運重點");
  setTitle("#detail-ir-title", "法說會", "法說會");
  const intelBox = $("#detail-intel");
  if (intelBox) intelBox.innerHTML = `<p class="hint">${etf ? "依公開資料自動整理，缺資料誠實標示。" : "依公開資料與財報自動整理，缺資料誠實標示。"}</p>`;
  stopStockIntraday(); STOCK_INTRADAY = null;
  currentZone = "aplus";
  showView("detail");
  $("#detail-head").innerHTML = `
    <div class="detail-title">${stockStarHtml(s.code)}<span class="detail-name">${esc(s.name)}</span>
      <span class="detail-code">${esc(s.code)}</span>
      <span class="detail-price ${cls(s.changePct)}" data-live-detail="${esc(s.code)}">${fmt(livePriceOf(s))} 元
        ${pctHtml(liveChangePctOf(s))}</span></div>
    <div class="hint" id="detail-live-hint"></div>
    ${canView("paper") ? `<button type="button" class="btn-ghost small" onclick="paperGoOrder('${esc(s.code)}')">模擬下單</button>` : ""}
    ${conceptTagsHtml(s)}
    ${stockHeadMetaHtml(s, META.dataDate || "")}
    <div class="hint">成交量 ${isNum(s.volume) ? fmtInt(s.volume) + " 張" : "—"}` +
    (isEtfStock(s)
      ? `・殖利率 ${isNum(s.dividendYieldCalc) ? fmt(s.dividendYieldCalc) + "%" : isNum(s.dividendYield) ? fmt(s.dividendYield) + "%" : "—"}` +
        (isNum(s.etfPremium) ? `・折溢價 ${s.etfPremium >= 0 ? "+" : ""}${fmt(s.etfPremium)}%` : "")
      : `・本益比 ${fmt(s.pe)}・殖利率 ${isNum(s.dividendYield) ? fmt(s.dividendYield) + "%" : "—"}`) + `</div>` +
    (isEtfStock(s) ? "" : digestChipTableHtml(s));
  bindConceptTags(s);
  $("#detail-hint").textContent = "載入中…";
  renderBigSmall(s);
  await loadDetailData();
  loadStockIntraday(s);
  drawDetailChart();
  renderDetailHoldings(s);
  renderDetailActiveEtf(s);
  renderDetailFin(s);
  renderDetailDividend(s);
  $("#detail-interp").innerHTML = interpretStock(s);
  renderIntel(s);
  renderDetailIr(s);
  ensureLiveQuoteTimer(); refreshLiveQuotes();
}

/* ===== 個股當日即時分時（1分鐘價格線＋均價線＋成交量，前端每30秒更新） ===== */
let STOCK_INTRADAY = null, STOCK_INTRADAY_STATE = null, stockIntradayTimer = null;
function stopStockIntraday() {
  if (stockIntradayTimer) { clearInterval(stockIntradayTimer); stockIntradayTimer = null; }
}
function taipeiParts(ts) {
  const parts = new Intl.DateTimeFormat("en-CA", {timeZone: "Asia/Taipei",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false})
    .formatToParts(new Date(ts * 1000));
  const g = t => parts.find(x => x.type === t).value;
  return {date: `${g("year")}-${g("month")}-${g("day")}`, hh: +g("hour"), mm: +g("minute")};
}
function prevCloseOf(s, intradayDate) {
  if (META.dataDate && intradayDate > META.dataDate && isNum(s.close)) return s.close;
  const dates = (KLINE && KLINE.dates) || [], arr = (KLINE && KLINE.series && KLINE.series[s.code]) || [];
  for (let i = dates.length - 1; i >= 0; i--) {
    if (dates[i] < intradayDate && arr[i] && isNum(arr[i][3])) return arr[i][3];
  }
  if (isNum(s.close) && isNum(s.changePct) && s.changePct !== -100)
    return s.close / (1 + s.changePct / 100);
  return null;
}
async function fetchStockIntraday(code) {
  // 證交所即時行情由排程每 5 分鐘累積 data/stock_intraday.json（官方來源）
  const r = await fetch("data/stock_intraday.json?_=" + Date.now(), {cache: "no-store"});
  if (!r.ok) return null;
  const d = await r.json();
  let raw = ((d.points || {})[code] || []).slice();
  if (!d.date || raw.length < 1) return null;
  // gq：盤中管線失敗只累積到收盤 1 點時（12/28 東捷資訊 6697 截圖
  // 空白根因：舊版要求 >=2 點直接不畫），以即時報價檔的真實開盤價
  // 補 09:00 起點，盤後保留開→收走勢；中間缺點不編造，圖下標示不足。
  let sparse = raw.length < 6;
  if (raw.length < 2 || raw[0][0] > "09:00") {
    try {
      const lr = await fetch("data/live_quotes.json?_=" + Date.now(), {cache: "no-store"});
      if (lr.ok) {
        const lq = ((await lr.json()).quotes || {})[code];
        if (lq && lq.d === d.date && isNum(lq.o) && lq.o > 0 &&
            raw[0][0] > "09:00")
          raw = [["09:00", lq.o, 0], ...raw];
      }
    } catch (e) { /* 補不到就只畫既有點 */ }
  }
  if (raw.length < 2) sparse = true;
  let cumPV = 0, cumV = 0, prevV = 0;
  const pts = raw.map(([t, c, v]) => {
    const dv = isNum(v) ? Math.max(0, v - prevV) : 0;
    prevV = isNum(v) ? v : prevV;
    cumPV += c * dv; cumV += dv;
    return {t, c, o: c, h: c, l: c, v: dv, cumV,
      avg: cumV > 0 ? cumPV / cumV : c};
  });
  const last = pts.at(-1);
  return {code, date: d.date, points: pts, totalVolume: cumV, sparse,
    updatedAt: d.updatedAt || `${d.date} ${last.t}`,
    delayMinutes: null};
}
async function loadStockIntraday(s) {
  const code = s.code;
  try {
    const data = await fetchStockIntraday(code);
    if (detailCode !== code) return;
    if (data) { data.prevClose = prevCloseOf(s, data.date);
      const sig = data.date + "|" + data.points.at(-1).c + "|" + Math.round(data.totalVolume || 0);
      const changed = !STOCK_INTRADAY || STOCK_INTRADAY._sig !== sig;
      data._sig = sig; STOCK_INTRADAY = data; renderStockIntraday();
      // 今日 K 跟著即時價更新（畫趨勢線/拖曳中不打斷）
      const cv = $("#detail-chart");
      if (changed && KLINE && !(cv && (cv.dataset.drawMode === "1" || cv.dataset.trendDragging)))
        try { drawDetailChart(); } catch (err) {}
    }
    else if (!STOCK_INTRADAY) {
      $("#stock-intraday-info").textContent = "當日即時分時資料尚未取得（非交易時間或該股暫無分時資料）。";
      $("#stock-intraday-hint").textContent = "盤中每 5 分鐘自動重試更新。";
    }
  } catch (e) {
    if (detailCode === code && !STOCK_INTRADAY)
      $("#stock-intraday-info").textContent = "當日即時分時資料載入失敗，盤中每 5 分鐘自動重試。";
  }
  if (!stockIntradayTimer && detailCode === code)
    stockIntradayTimer = setInterval(() => { if (detailCode === code) loadStockIntraday(s); }, 30000);
}
function renderStockIntraday() {
  const cv = $("#stock-intraday-chart"); if (!cv || !STOCK_INTRADAY) return;
  const ptsAll = STOCK_INTRADAY.points;
  const _sv = chartView("stock-intraday:" + STOCK_INTRADAY.code, ptsAll.length, ptsAll.length);
  const pts = ptsAll.slice(Math.max(0, ptsAll.length - _sv.endOffset - _sv.count),
                           ptsAll.length - _sv.endOffset);
  const prev = isNum(STOCK_INTRADAY.prevClose) ? STOCK_INTRADAY.prevClose : pts[0].c;
  $("#stock-intraday-date").textContent = STOCK_INTRADAY.date + "（5 分鐘分時）";
  const W = cv.width, H = cv.height, L = 56, R = W - 76, T = 16, PB = H - 110, VB = H - 34;
  let hi = Math.max(prev, ...pts.map(p => Math.max(p.c, p.avg, isNum(p.h) ? p.h : p.c)));
  let lo = Math.min(prev, ...pts.map(p => Math.min(p.c, p.avg, isNum(p.l) ? p.l : p.c)));
  const pad = (hi - lo) * .08 || 1; hi += pad; lo -= pad;
  const maxV = Math.max(1, ...pts.map(p => isNum(p.v) ? p.v : 0));
  const mins = t => { const [a, b] = t.split(":").map(Number); return a * 60 + b; };
  const _st0 = mins(pts[0].t), _st1 = Math.max(_st0 + 1, mins(pts.at(-1).t));
  const X = t => L + (mins(t) - _st0) / (_st1 - _st0) * (R - L);
  const Y = v => T + (hi - v) / (hi - lo) * (PB - T);
  const infoHTML = i => { const p = pts[i], chg = p.c - prev;
    return `<b>${STOCK_INTRADAY.date} ${p.t}</b>　<b class="${cls(chg)}">${fmt(p.c)}</b> ` +
      `<span class="${cls(chg)}">${signed(chg)}（</span>${pctHtml(prev ? chg / prev * 100 : 0)}<span class="${cls(chg)}">）</span>` +
      `　均價 ${fmt(p.avg)}　總量 ${fmtInt(p.cumV)} 張　昨收 ${fmt(prev)}`; };
  function paint(hover) {
    const P = chartPalette(), ctx = cv.getContext("2d");
    ctx.clearRect(0, 0, W, H); ctx.fillStyle = P.bg; ctx.fillRect(0, 0, W, H);
    ctx.font = "12px sans-serif"; ctx.strokeStyle = P.grid; ctx.fillStyle = P.text; ctx.lineWidth = 1;
    for (let g = 0; g <= 4; g++) { const v = lo + (hi - lo) * g / 4, y = Y(v);
      ctx.beginPath(); ctx.moveTo(L, y); ctx.lineTo(R, y); ctx.stroke();
      ctx.fillText(fmt(v), R + 8, y + 4); }
    ctx.strokeStyle = P.cross; ctx.setLineDash([5, 5]);
    ctx.beginPath(); ctx.moveTo(L, Y(prev)); ctx.lineTo(R, Y(prev)); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = P.text; ctx.fillText("昨收 " + fmt(prev), L + 4, Y(prev) - 5);
    // 成交量（下方）
    const bw = Math.max(1, (R - L) / 270 * .8);
    pts.forEach((p, i) => { if (!isNum(p.v) || p.v <= 0) return;
      const up = i === 0 ? p.c >= prev : p.c >= pts[i-1].c;
      ctx.fillStyle = up ? P.upA : P.downA;
      const h = p.v / maxV * (VB - PB - 18);
      ctx.fillRect(X(p.t) - bw / 2, VB - h, bw, h); });
    ctx.fillStyle = P.text; ctx.fillText("量 " + fmtInt(maxV) + " 張", L + 4, PB + 14);
    // 價格線＋填色
    const last = pts.at(-1), col = last.c >= prev ? P.up : P.down;
    ctx.beginPath();
    // gu：間隔>10分鐘缺口斷線，不畫假直線跨未知時段
    pts.forEach((p, i) => (i && mins(p.t) - mins(pts[i-1].t) <= 10)
      ? ctx.lineTo(X(p.t), Y(p.c)) : ctx.moveTo(X(p.t), Y(p.c)));
    ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.stroke();
    ctx.lineTo(X(last.t), Y(prev)); ctx.lineTo(X(pts[0].t), Y(prev)); ctx.closePath();
    ctx.fillStyle = last.c >= prev ? "rgba(244,63,94,.14)" : "rgba(34,197,94,.14)"; ctx.fill();
    // 均價線
    ctx.beginPath();
    pts.forEach((p, i) => i ? ctx.lineTo(X(p.t), Y(p.avg)) : ctx.moveTo(X(p.t), Y(p.avg)));
    ctx.strokeStyle = P.text; ctx.lineWidth = 1.6; ctx.stroke();
    ctx.fillStyle = P.text;
    ["09:00","10:00","11:00","12:00","13:00","13:30"].filter(t => mins(t) >= _st0 && mins(t) <= _st1).forEach(t =>
      ctx.fillText(t, Math.min(R - 34, Math.max(L, X(t) - 14)), H - 10));
    if (hover >= 0 && pts[hover]) { const hx = X(pts[hover].t), hy = Y(pts[hover].c);
      ctx.strokeStyle = P.cross; ctx.setLineDash([4, 4]); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(hx, T); ctx.lineTo(hx, VB); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(L, hy); ctx.lineTo(R, hy); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = P.dot; ctx.beginPath(); ctx.arc(hx, hy, 4.5, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = P.dotStroke; ctx.lineWidth = 1.6; ctx.stroke(); }
  }
  paint(-1);
  $("#stock-intraday-info").innerHTML = infoHTML(pts.length - 1);
  $("#stock-intraday-hint").textContent =
    `${STOCK_INTRADAY.date} 當日分時，最後更新 ${STOCK_INTRADAY.updatedAt}（盤中每 5 分鐘自動更新，證交所即時行情；滑鼠移到圖上看當時）` +
    (STOCK_INTRADAY.sparse
      ? "⚠️ 本日分時點不足（盤中管線未累積到完整走勢），僅顯示開盤與已取得的時間點，中間走勢不推估。"
      : "");
  STOCK_INTRADAY_STATE = {
    points: pts.map((p, i) => ({x: X(p.t), y: Y(p.c),
      html: `<div class="tip-date">${STOCK_INTRADAY.date} ${p.t}</div>` + infoHTML(i).replace(/^<b>[^<]*<\/b>　/, "")})),
    redraw: i => { paint(i); $("#stock-intraday-info").innerHTML = infoHTML(i >= 0 ? i : pts.length - 1); }
  };
  attachChartHover(cv, $("#stock-intraday-tip"), () => STOCK_INTRADAY_STATE);
  attachChartZoom(cv, "stock-intraday:" + STOCK_INTRADAY.code,
    () => (STOCK_INTRADAY && STOCK_INTRADAY.points || []).length,
    () => (STOCK_INTRADAY && STOCK_INTRADAY.points || []).length, () => renderStockIntraday());
}
/* 大戶散戶盤中買賣超無合規公開即時來源，不編造；以盤後主力/中實戶/法人替代並標日期 */
function renderBigSmall(s) {
  const box = $("#detail-bigsmall"); if (!box) return;
  const mid = midHolderOf(s), d = dealerOf(s);
  const card = (label, v, sub) => `<div class="bigsmall-card"><div class="label">${label}</div>` +
    `<div class="value ${cls(v)}">${isNum(v) ? signed(v, 0) + " 張" : "—"}</div>` +
    `<div class="hint">${sub || ""}</div></div>`;
  const branchDate = s.brokerDate || "";
  const instDate = s.instDate || META.instDate || META.dataDate || "";
  box.innerHTML =
    `<p class="hint">盤中大戶／散戶即時買賣超目前無合規公開來源，不推估；以下為盤後籌碼（主力＝分點前15名，中實戶＝主力－外資－投信－自營商）。</p>` +
    `<div class="bigsmall-grid">` +
    card("主力買賣超（分點前15）", s.brokerMainNet, branchDate ? "分點資料 " + branchDate : "") +
    card("中實戶買賣超", mid, branchDate ? "分點資料 " + branchDate : "") +
    card("外資買賣超", s.foreignNet, instDate ? "法人資料 " + instDate : "") +
    card("投信買賣超", s.trustNet, instDate ? "法人資料 " + instDate : "") +
    card("自營商買賣超", d, instDate ? "法人資料 " + instDate : "") +
    card("買賣家數差", s.brokerBuySellDiff, s.brokerDiffDate ? "分點資料 " + s.brokerDiffDate + "（負＝集中）" : "") +
    `</div>` +
    (isNum(s.brokerConcentration) ? `<p class="hint">籌碼集中度 ${fmt(s.brokerConcentration, 1)}%（主力買賣超÷成交量）</p>` : "");
}

/* 全螢幕K線（手機橫向放大，Chia 2026-12-22：用手機看很小）
   Android/桌機走原生全螢幕＋鎖橫向；iPhone Safari 不支援元素全螢幕，
   改固定覆蓋層，直向時自動旋轉 90° 變橫向放大，點 ✕ 離開 */
const FS_CONF = {
  taiex: {wrap: "#taiex-chart-wrap", title: () => "加權指數歷史走勢", draw: () => drawTaiexHistory()},
  txf: {wrap: "#txf-chart-wrap", title: () => "台指期歷史走勢（近月）", draw: () => renderTxfHistory()},
  detail: {wrap: "#detail-chart-wrap",
    title: () => ($("#detail-tech-title") || {}).textContent || "", draw: () => drawDetailChart()},
};
function fsSync() {
  const portrait = window.innerHeight > window.innerWidth;
  for (const [kind, conf] of Object.entries(FS_CONF)) {
    const wrap = $(conf.wrap); if (!wrap) continue;
    const on = FS_KIND === kind;
    wrap.classList.toggle("kline-fs", on);
    wrap.classList.toggle("kline-rotated", on && portrait && !document.fullscreenElement);
    const close = $("#" + kind + "-fs-close"), title = $("#" + kind + "-fs-title");
    const tools = $("#" + kind + "-fs-tools");
    const bar = $("#" + kind + "-fs-bar");
    if (close) close.hidden = !on;
    if (tools) tools.hidden = !on;
    if (bar) { bar.hidden = !on; if (on) fsBarHTML(kind, bar); }
    if (title) { title.hidden = !on; if (on) title.textContent = conf.title(); }
    if (on) refreshTrendUI(kind);
  }
  document.body.classList.toggle("kline-fs-open", !!FS_KIND);
}
let FS_BAR_COLLAPSED = false;
function fsDaysOf(kind){return kind==="taiex"?taiexDays:kind==="txf"?txfDays:detailDays;}
function fsBarHTML(kind, bar){
  const info=$("#"+(kind==="txf"?"txf-hist-info":kind+"-info"));
  const legend=$("#"+kind+"-legend");
  bar.classList.toggle("collapsed", FS_BAR_COLLAPSED);
  bar.innerHTML =
    `<button type="button" class="fs-bar-toggle" data-fs-bar-toggle title="收合/展開控制列">${FS_BAR_COLLAPSED?"▸ 指標":"▾ 收合"}</button>` +
    [[66,"3個月"],[132,"6個月"],[260,"12個月"]].map(([d,l])=>
      `<button type="button" class="fs-period${fsDaysOf(kind)===d?" active":""}" data-fs-days="${d}">${l}</button>`).join("") +
    `<span class="fs-sep"></span>` +
    IND_DEFS.map(d=>`<button type="button" class="ind-toggle${IND_ON.has(d.id)?" active":""}" data-ind="${d.id}">${d.label}</button>`).join("") +
    `<div class="kline-fs-info">${info?info.innerHTML:""}</div>` +
    `<div class="kline-fs-legend">${legend?legend.innerHTML:""}</div>`;
}
setInterval(()=>{ if(!FS_KIND) return; const bar=$("#"+FS_KIND+"-fs-bar");
  if(bar && !bar.hidden && !bar.querySelector(":hover")) fsBarHTML(FS_KIND, bar); }, 600);
function fsRedraw() {
  const conf = FS_KIND && FS_CONF[FS_KIND];
  if (conf) requestAnimationFrame(() => { try { conf.draw(); } catch (e) {} });
}
async function enterFs(kind) {
  const conf = FS_CONF[kind]; if (!conf) return;
  const wrap = $(conf.wrap); if (!wrap) return;
  FS_KIND = kind; FS_BAR_COLLAPSED = false; fsSync();
  try {
    if (wrap.requestFullscreen) await wrap.requestFullscreen();
    if (screen.orientation && screen.orientation.lock)
      await screen.orientation.lock("landscape").catch(() => {});
  } catch (e) { /* 不支援就用覆蓋層＋旋轉 */ }
  fsSync(); fsRedraw();
}
async function exitFs() {
  const kind = FS_KIND; FS_KIND = null;
  try { if (screen.orientation && screen.orientation.unlock) screen.orientation.unlock(); } catch (e) {}
  try { if (document.fullscreenElement) await document.exitFullscreen(); } catch (e) {}
  fsSync();
  const conf = kind && FS_CONF[kind];
  if (conf) requestAnimationFrame(() => { try { conf.draw(); } catch (e) {} });
}
document.addEventListener("click", e => {
  const fsBtn = e.target.closest && e.target.closest("[data-fs-kind]");
  if (fsBtn) { enterFs(fsBtn.dataset.fsKind); return; }
  if (e.target.closest && e.target.closest("[data-fs-close]")) { exitFs(); return; }
  if (e.target.closest && e.target.closest("[data-fs-bar-toggle]") && FS_KIND) {
    FS_BAR_COLLAPSED = !FS_BAR_COLLAPSED; fsSync(); fsRedraw(); return; }
  const fsPer = e.target.closest && e.target.closest("[data-fs-days]");
  if (fsPer && FS_KIND) { const d=Number(fsPer.dataset.fsDays);
    if (FS_KIND==="taiex") taiexDays=d; else if (FS_KIND==="txf") txfDays=d; else detailDays=d;
    chartViewReset(FS_KIND==="detail" ? "detail:" + detailCode : FS_KIND, d);
    const per=$("#"+FS_KIND+"-periods");
    if (per) per.querySelectorAll("button[data-days]").forEach(b=>b.classList.toggle("active",Number(b.dataset.days)===d));
    FS_CONF[FS_KIND].draw(); fsSync(); return; }
  const tool = e.target.closest && e.target.closest("[data-fs-trend]");
  if (tool && FS_KIND) {
    const target = $("#" + FS_KIND + "-trend-" + tool.dataset.fsTrend);
    if (target) target.click();
  }
});
document.addEventListener("fullscreenchange", () => {
  if (!document.fullscreenElement && FS_KIND) {
    const wrap = $(FS_CONF[FS_KIND].wrap);
    if (wrap && !wrap.classList.contains("kline-rotated")) {
      /* 原生全螢幕被系統手勢退出（非 iPhone 覆蓋層模式） */
      if (!window.matchMedia("(pointer: coarse)").matches || window.innerWidth > window.innerHeight) {
        exitFs(); return;
      }
    }
  }
  fsSync(); fsRedraw();
});
let _fsResizeT = null;
window.addEventListener("resize", () => {
  if (!FS_KIND) return;
  clearTimeout(_fsResizeT);
  _fsResizeT = setTimeout(() => { fsSync(); fsRedraw(); }, 120);
});
document.addEventListener("keydown", e => {
  if (e.key === "Escape" && FS_KIND && !document.fullscreenElement) exitFs();
});
function drawDetailChart() {
  const dates = (KLINE && KLINE.dates) || [];
  const arr = (KLINE && KLINE.series && KLINE.series[detailCode]) || [];
  const rows = dates.map((d, i) => ({d, v: arr[i]}))
    .filter(r => r.v && isNum(r.v[3]))
    .map(r => ({d: r.d, o: isNum(r.v[0]) ? r.v[0] : null,
      h: isNum(r.v[1]) ? r.v[1] : r.v[3], l: isNum(r.v[2]) ? r.v[2] : r.v[3],
      c: r.v[3], vol: isNum(r.v[4]) ? r.v[4] : null}));
  // 今日 K 以即時分時合成覆蓋：盤後檔未公布前，kline 最後一列可能是
  // 前一交易日數值被標成今日（收盤＝昨收、漲跌 0%），即時分時才是今天真值。
  if (STOCK_INTRADAY && STOCK_INTRADAY.code === detailCode &&
      STOCK_INTRADAY.points && STOCK_INTRADAY.points.length) {
    const pts = STOCK_INTRADAY.points;
    const todayRow = {d: STOCK_INTRADAY.date,
      o: isNum(pts[0].o) ? pts[0].o : pts[0].c,
      h: Math.max(...pts.map(p => isNum(p.h) ? p.h : p.c)),
      l: Math.min(...pts.map(p => isNum(p.l) ? p.l : p.c)),
      c: pts.at(-1).c,
      vol: STOCK_INTRADAY.totalVolume > 0 ? Math.round(STOCK_INTRADAY.totalVolume) : null};
    if (rows.length && rows.at(-1).d === todayRow.d) rows[rows.length - 1] = todayRow;
    else if (!rows.length || rows.at(-1).d < todayRow.d) rows.push(todayRow);
  }
  // 歷史有斷層時只畫最近連續區段，避免跨斷層巨柱與均線失真
  let segStart = 0;
  for (let i = 1; i < rows.length; i++) {
    if ((new Date(rows[i].d) - new Date(rows[i-1].d)) / 864e5 > 14) segStart = i;
  }
  const seg = rows.slice(segStart);
  if (seg.length < 2) { $("#detail-hint").textContent = "歷史資料累積中。"; return; }
  const fsCv = $("#detail-chart");
  const fit = (FS_KIND === "detail" && fsCv)
    ? {w: fsCv.clientWidth, h: fsCv.clientHeight} : null;
  const _dv = chartView("detail:" + detailCode, seg.length, detailDays); detailDays = _dv.count;
  DETAIL_STATE = drawProChart($("#detail-chart"), seg, _dv.count,
    {profile: true, infoEl: $("#detail-info"), legendEl: $("#detail-legend"), indEl: $("#detail-ind"),
     trendKey: "stock:" + detailCode, fit, endOffset: _dv.endOffset});
  attachChartHover($("#detail-chart"), $("#detail-tip"), () => DETAIL_STATE);
  attachChartZoom($("#detail-chart"), "detail:" + detailCode, () => seg.length, () => detailDays, () => drawDetailChart());
  attachTrendDraw($("#detail-chart"), "detail"); refreshTrendUI("detail");
  const view = seg.slice(Math.max(0, seg.length - _dv.endOffset - _dv.count), seg.length - _dv.endOffset);
  $("#detail-hint").textContent =
    `${view[0].d} ～ ${view.at(-1).d}，共 ${view.length} 個交易日（歷史共 ${rows.length} 日，滑鼠移到圖上看當天）` +
    (seg.length < detailDays + 239 ? "；長均線完整顯示需顯示天數＋239 日連續歷史，自動回補中" : "");
}
function renderDetailHoldings(s) {
  if (!HOLDINGS_M) {
    $("#detail-holdings").innerHTML =
      '<p class="hint">每週大戶持股載入中…</p>';
    loadHoldingsMonthly().then(() => {
      if (detailCode === s.code) renderDetailHoldings(s);
    }).catch(() => {});
    return;
  }
  const etf = isEtfStock(s);
  const {months, foreign, directors, big400: big} = monthlyHoldings(s.code, META.dataDate);
  const cell = v => isNum(v) ? fmt(v) + "%" : "—";
  // 直立式：月份新到舊逐列（最新在最上），外資/董監/400張以上為欄
  const order = months.map((m, i) => i).reverse();
  $("#detail-holdings").innerHTML = weeklyHoldingsTableHtml(s.code) +
    `<div class="table-wrap"><table class="detail-holdings">` +
    `<thead><tr><th>年度/月份</th><th>外資持股比率</th>${etf ? "" : "<th>董監持股比率</th>"}<th>400張以上持股比率</th></tr></thead>
     <tbody>
     ${order.map(i => `<tr><td>${months[i]}</td><td>${cell(foreign[i])}</td>` +
       (etf ? "" : `<td>${cell(directors[i])}</td>`) + `<td>${cell(big[i])}</td></tr>`).join("")}
     </tbody></table></div>` +
    (!etf && directors.at(-1) == null
      ? `<p class="hint">當月董監持股尚未申報公布（次月中申報），顯示「—」。</p>`
      : "");
}
/* ===== 個股財務圖表（EPS/月營收/三率/ROE/ROA/存貨/合約負債/法人/填息） =====
   通用 SVG 圖：長條/折線/雙軸，滑鼠移到或點選顯示 tooltip 數值。 */
const FIN_TIPS = {};
let finTipSeq = 0;
function finChart(o) {
  // o: {title, labels, series:[{name,color,type,values,axis,fmt}], note, height, toggleKey}
  const toggleRow = "";
  const allSeries = o.series;
  if (o.toggleKey)
    o = {...o, series: o.series.filter(s2 => !FIN_VIEW.hiddenSeries.has(o.toggleKey + ":" + s2.name))};
  const has = o.series.some(s => s.values.some(v => isNum(v)));
  if (!has) return `<div class="fin-box"><h4>${o.title}</h4>${o.head || ""}${toggleRow}` +
    `<p class="hint">${o.foot ? (o.note || "") : o.series.length ? "資料回補中，每日自動更新；查不到不編造。" : "指標已全部隱藏，點上方圖例顯示。"}</p>` +
    (o.foot || "") + `</div>`;
  const W = 720, H = o.height || 260, L = 52, R = W - (o.series.some(s => s.axis === 1) ? 52 : 14),
        T = 36, B = H - (o.xAll ? 54 : 32), n = o.labels.length;
  const scales = [0, 1, 2].map(ax => {
    const vals = o.series.filter(s => (s.axis || 0) === ax)
      .flatMap(s => s.values.filter(isNum));
    if (!vals.length) return null;
    let lo = Math.min(0, ...vals), hi = Math.max(0, ...vals);
    if (hi === lo) hi = lo + 1;
    const pad = (hi - lo) * 0.08; hi += pad; if (lo < 0) lo -= pad;
    return {lo, hi, Y: v => B - (v - lo) / (hi - lo) * (B - T)};
  });
  const slot = (R - L) / Math.max(n, 1);
  const X = i => L + slot * i + slot / 2;
  const id = "fin" + (++finTipSeq);
  FIN_TIPS[id] = {labels: o.labels, series: o.series, period: o.period, geom: {W, L, R, slot}};
  let svg = `<svg viewBox="0 0 ${W} ${H}" class="div-chart fin-chart" data-fin-tip="${id}" role="img" aria-label="${esc(o.title)}">`;
  // 圖例
  let lx = L;
  allSeries.forEach(s => {
    const hidden = o.toggleKey && FIN_VIEW.hiddenSeries.has(o.toggleKey + ":" + s.name);
    const click = o.toggleKey
      ? ` data-fin-series="${o.toggleKey}:${esc(s.name)}" style="cursor:pointer"` : "";
    svg += `<g${click} opacity="${hidden ? .35 : 1}">` +
      `<circle cx="${lx + 6}" cy="14" r="6" fill="${s.color}"/>` +
      `<text x="${lx + 18}" y="19" class="div-legend">${esc(s.name)}</text></g>`;
    lx += 30 + s.name.length * 15;
  });
  for (let g = 0; g <= 4; g++) {
    const sc = scales[0], v = sc.lo + (sc.hi - sc.lo) * g / 4, y = sc.Y(v);
    svg += `<line x1="${L}" y1="${y}" x2="${R}" y2="${y}" class="div-grid"/>` +
      `<text x="${L - 6}" y="${y + 4}" text-anchor="end" class="div-axis">${fmt(v, Math.abs(v) < 10 ? 1 : 0)}</text>`;
    if (scales[1]) {
      const v1 = scales[1].lo + (scales[1].hi - scales[1].lo) * g / 4;
      svg += `<text x="${R + 6}" y="${y + 4}" class="div-axis">${fmt(v1, Math.abs(v1) < 10 ? 1 : 0)}</text>`;
    }
  }
  const zeroY = scales[0].Y(0);
  svg += `<line x1="${L}" y1="${zeroY}" x2="${R}" y2="${zeroY}" class="fin-zero"/>`;
  const barSeries = o.series.filter(s => s.type === "bar");
  o.series.forEach(s => {
    const sc = scales[s.axis || 0];
    if (s.type === "bar") {
      const bi = barSeries.indexOf(s), bw = Math.max(2, Math.min(20, slot * 0.7 / barSeries.length));
      s.values.forEach((v, i) => {
        if (!isNum(v)) return;
        const x = X(i) - bw * barSeries.length / 2 + bi * bw;
        const y = sc.Y(v), y0 = sc.Y(0);
        const color = s.colorBySign ? (v >= 0 ? "#e11d48" : "#16a34a")
          : (s.colors && s.colors[i]) || s.color;
        svg += `<rect x="${x}" y="${Math.min(y, y0)}" width="${Math.max(bw - 1, 1)}" ` +
          `height="${Math.max(Math.abs(y0 - y), 1)}" rx="1.5" fill="${color}"/>`;
      });
    } else {
      let d = "", pen = false;
      s.values.forEach((v, i) => {
        if (!isNum(v)) { pen = false; return; }
        d += `${pen ? "L" : "M"}${X(i).toFixed(1)},${sc.Y(v).toFixed(1)} `;
        pen = true;
      });
      if (s.type === "area" && d) {
        const top = s.values.map((v,i) => isNum(v) ? [X(i), sc.Y(v)] : null).filter(Boolean);
        const bot = (s.lower || []).map((v,i) => isNum(v) ? [X(i), sc.Y(v)] : null).filter(Boolean).reverse();
        if (top.length > 1)
          svg += `<path d="M${top.map(p => p[0].toFixed(1)+","+p[1].toFixed(1)).join(" L")} ` +
            (bot.length ? `L${bot.map(p => p[0].toFixed(1)+","+p[1].toFixed(1)).join(" L")} ` :
              `L${top[top.length-1][0].toFixed(1)},${sc.Y(0)} L${top[0][0].toFixed(1)},${sc.Y(0)} `) +
            `Z" fill="${s.color}" fill-opacity=".85" stroke="none"/>`;
      } else {
        svg += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2.4" stroke-linejoin="round"/>`;
      }
      if (n <= 16) s.values.forEach((v, i) => {
        if (isNum(v)) svg += `<circle cx="${X(i)}" cy="${sc.Y(v)}" r="3" fill="${s.color}"/>`;
      });
    }
  });
  const step = o.xAll ? 1 : Math.max(1, Math.ceil(n / 12));
  const labelIdx = new Set();
  for (let i = 0; i < n; i += step) labelIdx.add(i);
  if (n > 1 && !labelIdx.has(n - 1)) {
    const shown = [...labelIdx].sort((a, b) => a - b);
    if (n - 1 - shown.at(-1) < step) labelIdx.delete(shown.at(-1));
    labelIdx.add(n - 1);
  }
  o.labels.forEach((lb, i) => {
    if (!labelIdx.has(i)) return;
    svg += o.xAll
      ? `<text x="${X(i)}" y="${B + 14}" text-anchor="end" transform="rotate(-38 ${X(i)} ${B + 14})" class="div-axis">${esc(lb)}</text>`
      : `<text x="${X(i)}" y="${B + 20}" text-anchor="middle" class="div-axis">${esc(lb)}</text>`;
  });
  svg += `<line class="fin-cross" y1="${T}" y2="${B}" style="display:none"/></svg>`;
  return `<div class="fin-box"><h4>${o.title}</h4>${o.head || ""}${toggleRow}` +
    `<div class="fin-wrap">${svg}<div class="chart-tip fin-tip" hidden></div></div>` +
    (o.note ? `<p class="hint">${o.note}</p>` : "") + (o.foot || "") + `</div>`;
}
function finIdxAt(svg, e) {
  const reg = FIN_TIPS[svg.dataset.finTip];
  if (!reg) return null;
  const rect = svg.getBoundingClientRect();
  if (!rect.width) return null;
  const {W, L, slot} = reg.geom;
  const vb = (svg.getAttribute("viewBox") || "").split(/\s+/).map(Number);
  const x = vb.length === 4 && vb[2] !== W
    ? vb[0] + (e.clientX - rect.left) / rect.width * vb[2]
    : (e.clientX - rect.left) / rect.width * W;
  return Math.max(0, Math.min(reg.labels.length - 1, Math.floor((x - L) / slot)));
}
/* 兩點期間判讀：季差4=年增減、季差1=季增減；月差12=年增減、月差1=月增減；年差1=年增減 */
function finPeriodInfo(la, lb, period) {
  if (period === "day") return {unit: "個交易日", change: "期間增減"};
  const q = l => { const m = String(l).match(/(\d{4})Q([1-4])/); return m ? +m[1] * 4 + +m[2] : null; };
  const qa = q(la), qb = q(lb);
  if (qa != null && qb != null) {
    const d = qb - qa;
    return {unit: "季", years: d / 4, change: d === 4 ? "年增減" : d === 1 ? "季增減" : "期間增減"};
  }
  const mo = l => { const m = String(l).match(/^(\d{2,4})-(\d{1,2})$/);
    return m && +m[2] >= 1 && +m[2] <= 12 ? (+m[1] < 100 ? 2000 + +m[1] : +m[1]) * 12 + +m[2] : null; };
  const ma = mo(la), mb = mo(lb);
  if (ma != null && mb != null) {
    const d = mb - ma;
    return {unit: "個月", years: d / 12, change: d === 12 ? "年增減" : d === 1 ? "月增減" : "期間增減"};
  }
  if (/^\d{1,2}月$/.test(la) && /^\d{1,2}月$/.test(lb))
    return {unit: "個月", change: "期間增減"};
  const ya = String(la).match(/(\d{4})/), yb = String(lb).match(/(\d{4})/);
  if (ya && yb) return {unit: "年", years: +yb[1] - +ya[1], change: +yb[1] - +ya[1] === 1 ? "年增減" : "期間增減"};
  return {unit: "期", change: "期間增減"};
}
function finShowTip(svg, e, i, j) {
  const reg = FIN_TIPS[svg.dataset.finTip];
  if (!reg) return;
  const {L, slot} = reg.geom;
  const cross = svg.querySelector(".fin-cross");
  let cross2 = svg.querySelector(".fin-cross2");
  if (j != null && cross && !cross2) {
    cross2 = cross.cloneNode();
    cross2.setAttribute("class", "fin-cross fin-cross2");
    svg.appendChild(cross2);
  }
  const setCross = (el, idx) => {
    if (!el) return;
    if (idx == null) { el.style.display = "none"; return; }
    el.style.display = "";
    const cx = L + slot * idx + slot / 2;
    el.setAttribute("x1", cx); el.setAttribute("x2", cx);
  };
  const tip = svg.parentElement.querySelector(".fin-tip");
  if (!tip) return;
  const fmtV = (ser, v) => isNum(v) ? (ser.fmt ? ser.fmt(v) : fmt(v)) : "—";
  tip.hidden = false;
  if (j == null || j === i) {
    setCross(cross, i); setCross(cross2, null);
    tip.innerHTML = `<div class="tip-date">${esc(reg.labels[i])}</div>` +
      reg.series.map(ser => {
        const ex = ser.extra && ser.extra[i] ? `<div class="tip-extra">${ser.extra[i]}</div>` : "";
        return `<div><span style="color:${ser.color}">●</span> ${esc(ser.name)}：<b>${fmtV(ser, ser.values[i])}</b></div>` + ex;
      }).join("");
  } else {
    const a = Math.min(i, j), b = Math.max(i, j);
    setCross(cross, a); setCross(cross2, b);
    const info = finPeriodInfo(reg.labels[a], reg.labels[b], reg.period);
    const count = b - a + 1;
    tip.innerHTML = `<div class="tip-date">${esc(reg.labels[a])} → ${esc(reg.labels[b])}</div>` +
      reg.series.map(ser => {
        const va = ser.values[a], vb = ser.values[b];
        const isPct = ser.fmt && String(ser.fmt(1)).includes("%");
        let chg = "—", chgCls = "";
        if (isNum(va) && isNum(vb) && va !== 0) {
          const d = (vb - va) / Math.abs(va) * 100;
          chg = `${d >= 0 ? "+" : ""}${fmt(d)}%`;
          chgCls = cls(d);
        }
        // 年跟年之間（跨年區間）顯示複合年成長率 CAGR
        let cagr = "";
        if (!isPct && info.years >= 1 && isNum(va) && isNum(vb) && va > 0 && vb > 0) {
          const c = (Math.pow(vb / va, 1 / info.years) - 1) * 100;
          cagr = `；年成長率 CAGR <b class="${cls(c)}">${c >= 0 ? "+" : ""}${fmt(c)}%</b>（${fmt(info.years, info.years % 1 ? 2 : 0)} 年）`;
        }
        const seg = ser.values.slice(a, b + 1).filter(isNum);
        const sum = seg.length ? seg.reduce((x, y) => x + y, 0) : null;
        const agg = (isPct || ser.agg === "avg")
          ? `平均 <b>${fmtV(ser, sum != null && seg.length ? sum / seg.length : null)}</b>（${count}${info.unit}）`
          : `合計 <b>${fmtV(ser, sum)}</b>（${count}${info.unit}累加）`;
        return `<div><span style="color:${ser.color}">●</span> ${esc(ser.name)}：` +
          `<b>${fmtV(ser, va)}</b> → <b>${fmtV(ser, vb)}</b></div>` +
          `<div class="tip-extra">${info.change} <b class="${chgCls}">${chg}</b>${cagr}；${agg}</div>`;
      }).join("");
  }
  const wrap = svg.parentElement.getBoundingClientRect();
  tip.classList.remove("tip-below");
  tip.style.cssText = "";
  tip.style.maxWidth = Math.max(120, Math.min(340, wrap.width - 8, window.innerWidth - 8)) + "px";
  const tw = tip.offsetWidth, th = tip.offsetHeight;
  if (wrap.width <= 640 || th > wrap.height - 8) {
    // 手機圖高小於提示框：顯示在圖下方完整展開，不溢出、不遮住圖表與下方文字
    tip.classList.add("tip-below"); tip.style.cssText = "";
    return;
  }
  const px = e.clientX - wrap.left, py = e.clientY - wrap.top;
  let left = px + 14 + tw > wrap.width - 4 ? px - tw - 14 : px + 14;
  left = Math.max(4, Math.min(Math.max(4, wrap.width - tw - 4), left));
  // 再夾進視窗左右（圖貼邊時也不跑出畫面）
  left = Math.max(4 - wrap.left, Math.min(Math.max(4 - wrap.left, window.innerWidth - tw - 4 - wrap.left), left));
  let top = py - th - 10;
  if (top < 4) top = py + 14;
  top = Math.max(4, Math.min(Math.max(4, wrap.height - th - 4), top));
  top = Math.max(4 - wrap.top, Math.min(Math.max(4 - wrap.top, window.innerHeight - th - 4 - wrap.top), top));
  tip.style.left = left + "px";
  tip.style.top = top + "px";
}
function finTipHandler(e) {
  const svg = e.target.closest && e.target.closest("[data-fin-tip]");
  if (!svg) return;
  const i = finIdxAt(svg, e);
  if (i != null) finShowTip(svg, e, i, null);
}
/* 兩點計算：點第一點釘住，移向/點第二點顯示增減%與區間合計；
   單點時再點同一處關閉，兩點後點已選點關閉、點新點重新選，點圖外關閉 */
function finHideTip(svg) {
  svg.querySelectorAll(".fin-cross").forEach(c => c.style.display = "none");
  const tip = svg.parentElement && svg.parentElement.querySelector(".fin-tip");
  if (tip) tip.hidden = true;
  const reg = FIN_TIPS[svg.dataset.finTip];
  if (reg) reg.sel = [];
  delete svg.dataset.pinned; delete svg.dataset.pinnedIdx;
}
document.addEventListener("pointermove", e => {
  const svg = e.target.closest && e.target.closest("[data-fin-tip]");
  if (!svg) return;
  const reg = FIN_TIPS[svg.dataset.finTip];
  const sel = (reg && reg.sel) || [];
  if (sel.length >= 2) return;
  const i = finIdxAt(svg, e);
  if (i == null) return;
  if (sel.length === 1) finShowTip(svg, e, sel[0], i);
  else finShowTip(svg, e, i, null);
});
document.addEventListener("pointerdown", e => {
  const svg = e.target.closest && e.target.closest("[data-fin-tip]");
  if (!svg) {  // 點其他位置：關閉所有數值框
    document.querySelectorAll("[data-fin-tip]").forEach(finHideTip);
    return;
  }
  const reg = FIN_TIPS[svg.dataset.finTip];
  if (!reg) return;
  const i = finIdxAt(svg, e);
  if (i == null) return;
  document.querySelectorAll("[data-fin-tip]").forEach(o => { if (o !== svg) finHideTip(o); });
  const sel = reg.sel || (reg.sel = []);
  if (sel.length === 1 && sel[0] === i) { finHideTip(svg); return; }
  if (sel.length >= 2) {
    if (sel.includes(i)) { finHideTip(svg); return; }
    reg.sel = [i];
    finShowTip(svg, e, i, null);
  } else if (sel.length === 1) {
    reg.sel = [sel[0], i];
    finShowTip(svg, e, sel[0], i);
  } else {
    reg.sel = [i];
    finShowTip(svg, e, i, null);
  }
  svg.dataset.pinned = "1"; svg.dataset.pinnedIdx = i;
});

/* 財報圖表顯示狀態：季（預設近兩年共8季）/年；法人買賣超天數 */
const FIN_VIEW = {mode: "q", invMode: "q", instDays: 20, stock: null, revHiddenYears: new Set(), hiddenSeries: new Set()};
document.addEventListener("click", e => {
  const pr = e.target.closest && e.target.closest("[data-pe-range]");
  if (pr) {
    let mode = pr.dataset.peRange;
    if (mode === "custom") {
      const y = prompt("自訂顯示幾年？（1–10）", "5");
      if (y == null) return;
      mode = "y" + Math.max(1, Math.min(10, parseInt(y, 10) || 5));
    }
    PE_RANGE[pr.dataset.peKey] = mode;
    const y0 = window.scrollY;
    if (typeof currentView !== "undefined" && currentView === "watchlist"
        && typeof renderWatchlist === "function") renderWatchlist();
    else if (FIN_VIEW.stock) renderDetailFin(FIN_VIEW.stock);
    requestAnimationFrame(() => window.scrollTo(0, y0));
    return;
  }
  const aq = e.target.closest && e.target.closest("[data-ana-qy]");
  if (aq) {
    ANA_QY[aq.dataset.anaQy] = aq.dataset.anaMode === "y" ? "y" : "q";
    const y = window.scrollY;
    if (typeof currentView !== "undefined" && currentView === "watchlist"
        && typeof renderWatchlist === "function") renderWatchlist();
    else if (FIN_VIEW.stock) renderDetailFin(FIN_VIEW.stock);
    requestAnimationFrame(() => window.scrollTo(0, y));
    return;
  }
  const mb = e.target.closest && e.target.closest("[data-fin-mode]");
  const ib = e.target.closest && e.target.closest("[data-fin-inst]");
  const yb = e.target.closest && e.target.closest("[data-rev-year]");
  const vb = e.target.closest && e.target.closest("[data-fin-inv]");
  const sb = e.target.closest && e.target.closest("[data-fin-series]");
  if (!mb && !ib && !yb && !vb && !sb) return;
  if (sb) {
    const k = sb.dataset.finSeries;
    if (FIN_VIEW.hiddenSeries.has(k)) FIN_VIEW.hiddenSeries.delete(k);
    else FIN_VIEW.hiddenSeries.add(k);
  }
  if (mb) FIN_VIEW.mode = mb.dataset.finMode;
  if (vb) FIN_VIEW.invMode = vb.dataset.finInv;
  if (ib) FIN_VIEW.instDays = Number(ib.dataset.finInst);
  if (yb) {
    const y = yb.dataset.revYear;
    if (FIN_VIEW.revHiddenYears.has(y)) FIN_VIEW.revHiddenYears.delete(y);
    else FIN_VIEW.revHiddenYears.add(y);
  }
  if (FIN_VIEW.stock) {
    const y = window.scrollY;
    renderDetailFin(FIN_VIEW.stock);
    requestAnimationFrame(() => window.scrollTo(0, y));
  }
});
/* 季資料彙總成年：sum=全年加總（EPS）、avg=季平均（三率/ROE/ROA）、last=年末值（存貨/合約負債） */
function finAggYear(quarters, values, how) {
  const groups = [];
  quarters.forEach((qq, i) => {
    const y = qq.slice(0, 4);
    if (!groups.length || groups.at(-1).y !== y) groups.push({y, vals: [], count: 0});
    const g = groups.at(-1); g.count++;
    if (isNum(values[i])) g.vals.push(values[i]);
  });
  const kept = groups.filter((g, gi) => !(gi === 0 && g.count < 4 && groups.length > 1)).slice(-6);
  return {
    labels: kept.map(g => g.count < 4 ? `${g.y}年（前${g.count}季）` : g.y + "年"),
    values: kept.map(g => {
      if (!g.vals.length) return null;
      if (how === "sum") return Math.round(g.vals.reduce((a, b) => a + b, 0) * 100) / 100;
      if (how === "avg") return Math.round(g.vals.reduce((a, b) => a + b, 0) / g.vals.length * 100) / 100;
      return g.vals.at(-1);
    })};
}
/* 本期較上期增減率文字（存貨/合約負債 tooltip 用） */
function finChangeExtra(values, periodLabel) {
  return values.map((v, i) => {
    if (i === 0 || !isNum(v) || !isNum(values[i - 1]) || !values[i - 1]) return "";
    const d = (v / values[i - 1] - 1) * 100;
    return `較${periodLabel} <b class="${cls(d)}">${d >= 0 ? "+" : ""}${fmt(d)}%</b>` +
      `（${fmt(values[i - 1])} → ${fmt(v)} 億）`;
  });
}

/* 分析圖表季／年自己選（Chia 2026-12-22「要有季也要有年可以自己選」）：
   每張季資料圖各自一組「季（近3年12季）／年（近6年）」按鈕，互不干擾；
   年值彙總方式跟財務圖表一致：EPS/現金流全年加總、三率/ROE/ROA 季平均、
   合約負債/財務體質年末值。未滿四季的年度由 finAggYear 標示前幾季。 */
const ANA_QY = {};
function anaQyHead(key, mode) {
  return `<div class="fin-toggle"><span>顯示</span>` +
    `<button type="button" data-ana-qy="${esc(key)}" data-ana-mode="q" class="${mode === "y" ? "" : "on"}">季（近3年12季）</button>` +
    `<button type="button" data-ana-qy="${esc(key)}" data-ana-mode="y" class="${mode === "y" ? "on" : ""}">年（近6年）</button></div>`;
}
function anaQyChart(o) {
  const quarters = o.quarters || [];
  if (!quarters.length || !o.series.some(s2 => (s2.values || []).some(isNum))) return "";
  const mode = ANA_QY[o.key] === "y" ? "y" : "q";
  const yearly = mode === "y";
  const labels = yearly
    ? finAggYear(quarters, o.series[0].values || [], o.series[0].how || "avg").labels
    : quarters.slice(-12);
  const series = o.series.map(s2 => {
    const values = yearly
      ? (s2.aggYear ? s2.aggYear(quarters)
        : finAggYear(quarters, s2.values || [], s2.how || "avg").values)
      : (s2.values || []).slice(-12);
    const out = {...s2, values};
    delete out.how; delete out.aggYear;
    if (s2.extraChange) {
      out.extra = yearly
        ? finChangeExtra(values, "上年")
        : finChangeExtra(s2.values || [], "上季").slice(-12);
      delete out.extraChange;
    }
    return out;
  });
  if (!series.some(s2 => s2.values.some(isNum))) return "";
  return finChart({
    title: typeof o.title === "function" ? o.title(mode) : o.title,
    head: anaQyHead(o.key, mode), labels, series,
    note: typeof o.note === "function" ? o.note(mode) : o.note,
    height: o.height || 205});
}
/* 合約負債佔營收比（Chia 2026-12-22「合約負債加進去，跟營收占比」）：
   季＝季末合約負債 ÷ 該季營收（月營收加總）；年＝年末合約負債 ÷
   該年營收（未滿年用年初至該季末月營收，圖上標示前幾季）。缺營收不算。 */
function anaClRatio(e) {
  const quarters = (typeof FIN !== "undefined" && FIN && FIN.quarters) || [];
  const months = (typeof FIN !== "undefined" && FIN && FIN.months) || [];
  const revOf = ms => {
    let tot = 0;
    for (const m of ms) {
      const j = months.indexOf(m), v = j >= 0 && e.rev && e.rev[j] ? e.rev[j][0] : null;
      if (!isNum(v)) return null;
      tot += v;
    }
    return tot ? tot : null;
  };
  const qRev = q => {
    const y = q.slice(0, 4), qq = +q.slice(-1);
    return revOf([1, 2, 3].map(k =>
      `${y}-${String((qq - 1) * 3 + k).padStart(2, "0")}`));
  };
  const values = quarters.map((q, i) => {
    const cl = e.cl && e.cl[i], rv = qRev(q);
    return isNum(cl) && rv ? Math.round(cl / rv * 10000) / 100 : null;
  });
  const aggYear = qs => {
    const labels = finAggYear(qs, e.cl || [], "last").labels;
    const clYear = finAggYear(qs, e.cl || [], "last").values;
    return labels.map((lb, i) => {
      const y = String(lb).slice(0, 4);
      const yMonths = months.filter(m => m.startsWith(y + "-"));
      const isLatestYear = months.length && y === months.at(-1).slice(0, 4);
      const qn = String(lb).match(/前(\d)季/);
      const useMonths = isLatestYear && qn
        ? yMonths.slice(0, +qn[1] * 3) : yMonths;
      const rv = (yMonths.length === 12 ||
          (isLatestYear && useMonths.length && useMonths[0].endsWith("-01")))
        ? revOf(useMonths) : null;
      return isNum(clYear[i]) && rv
        ? Math.round(clYear[i] / rv * 10000) / 100 : null;
    });
  };
  return {values, aggYear};
}
/* 長短期營收統一表示（Chia 2026-12-22「不要上面畫一種下面又用不同方式
   表示，統一」）：完整分析營收動能、阿嘉式文章、自選股基本面與下方財務
   圖表區共用同一張近3月/近12月平均線圖（億元，e.rev 本來就是億元；
   stocks 的 rev3mAvg/rev12mAvg 是千元，只作缺歷史時的退回並換算）。 */
function anaLongShortRev(s, e, height, fallback) {
  const months = (typeof FIN !== "undefined" && FIN && FIN.months) || [];
  const revVals = ((e && e.rev) || []).map(r => r ? r[0] : null);
  const avg = (i, k) => {
    const seg = revVals.slice(i - k + 1, i + 1);
    return seg.length === k && seg.every(isNum)
      ? Math.round(seg.reduce((a, b) => a + b, 0) / k * 100) / 100 : null;
  };
  const a3 = revVals.map((_, i) => avg(i, 3));
  const a12 = revVals.map((_, i) => avg(i, 12));
  if (!months.length || !a12.some(isNum)) return fallback || "";
  const lastOf = a => { for (let i = a.length - 1; i >= 0; i--) if (isNum(a[i])) return a[i]; return null; };
  const l3 = lastOf(a3), l12 = lastOf(a12);
  const yiF = v => fmt(v) + " 億";
  return finChart({title: `圖：${esc(s.name)}（${s.code}）長短期營收（近3年，億元）`,
    labels: months.slice(-36).map(m => m.slice(2)), height: height || 205,
    series: [
      {name: "近3月平均", color: "#38bdf8", type: "line", fmt: yiF, values: a3.slice(-36)},
      {name: "近12月平均", color: "#f59e0b", type: "line", fmt: yiF, values: a12.slice(-36)}],
    note: `藍線近3月平均${isNum(l3) ? " " + fmt(l3) + " 億元" : ""}、橘線近12月平均${isNum(l12) ? " " + fmt(l12) + " 億元" : ""}` +
      (isNum(l3) && isNum(l12) && l12
        ? `；目前藍線比橘線${l3 >= l12 ? "高" : "低"} ${fmt(Math.abs(l3 / l12 - 1) * 100)}%，營收動能${l3 >= l12 ? "在往上" : "在放緩"}。`
        : "。") +
      "讀法：藍線在橘線之上，代表最近營收跑得比過去一年快；藍線跌破橘線，代表動能在放緩。"});
}
/* 營收圖季／年：月營收加總成季營收／年營收，年增率跟去年同期同月份數比
   （未滿季/年標示前幾月，不拿不完整期間跟完整期間硬比）。 */
function anaRevChart(s, e, prefix, height) {
  const months = (typeof FIN !== "undefined" && FIN && FIN.months) || [];
  const rev = e.rev || [];
  if (!months.length || !rev.some(r => r && isNum(r[0]))) return "";
  const key = `${prefix}:${s.code}:rev`;
  const mode = ANA_QY[key] === "y" ? "y" : "q";
  const yearly = mode === "y";
  const groups = [];
  months.forEach((m, i) => {
    const y = m.slice(0, 4), mo = +m.slice(5, 7);
    const id = yearly ? y : `${y}Q${Math.ceil(mo / 3)}`;
    if (!groups.length || groups.at(-1).id !== id)
      groups.push({id, y, months: [], total: 0, any: false});
    const g = groups.at(-1);
    g.months.push(mo);
    if (rev[i] && isNum(rev[i][0])) { g.total += rev[i][0]; g.any = true; }
  });
  const byId = {};
  groups.forEach(g => { byId[g.id] = g; });
  const full = yearly ? 12 : 3;
  const usable = groups.filter((g, gi) =>
    !(gi === 0 && g.months.length < full && groups.length > 1));
  const kept = usable.slice(yearly ? -6 : -12);
  const labels = kept.map(g => {
    const base = yearly ? g.id + "年" : g.id;
    return g.months.length < full ? `${base}（前${g.months.length}月）` : base;
  });
  const values = kept.map(g => g.any ? Math.round(g.total * 100) / 100 : null);
  const yoy = kept.map(g => {
    const prevId = yearly ? String(+g.y - 1)
      : `${+g.y - 1}${g.id.slice(4)}`;
    const prev = byId[prevId];
    if (!g.any || !prev || !prev.any || !prev.total) return null;
    // 去年同期只取相同月份加總，期間長短一致才比
    let prevTotal = 0, ok = true;
    g.months.forEach(mo => {
      const j = months.indexOf(`${+g.y - 1}-${String(mo).padStart(2, "0")}`);
      const v = j >= 0 && rev[j] ? rev[j][0] : null;
      if (!isNum(v)) ok = false; else prevTotal += v;
    });
    return ok && prevTotal ? Math.round((g.total / prevTotal - 1) * 10000) / 100 : null;
  });
  const pctF = v => fmt(v) + "%", yiF = v => fmt(v) + " 億";
  return finChart({
    title: `圖：${esc(s.name)}（${s.code}）${yearly ? "年" : "季"}營收與年增率（${yearly ? "近6年" : "近3年12季"}）`,
    head: anaQyHead(key, mode), labels, height: height || 205,
    series: [
      {name: `${yearly ? "年" : "季"}營收（億）`, color: "#38bdf8", type: "bar",
       fmt: yiF, values},
      {name: "年增率%", color: "#f59e0b", type: "line", axis: 1,
       fmt: pctF, values: yoy}],
    note: `藍柱是${yearly ? "年" : "季"}營收（月營收加總，左軸），橘線是跟去年同期的年增率（右軸）；未滿${yearly ? "年" : "季"}標示前幾月，年增率用相同月份比。讀法：柱子變高且橘線往上時，營收動能在加速；柱子變矮或橘線往下時，動能在放緩。`});
}
/* 本益比/淨值比也季／年自己選（Chia 2026-12-22「全部改成近三年（季），
   如果點選年會顯示近六年」）：季＝近3年12季的季末月值（3/6/9/12月），
   年＝近6年每月；自選股/阿嘉式文章/完整分析共用同一張、同一種畫法。
   資料 PER_HIST.months 120 個月，夠近6年；缺值留空不編造。 */
const PE_RANGE = {};
function pePbSeries(s) {
  const perE = (typeof PER_HIST !== "undefined" && PER_HIST && PER_HIST.stocks)
    ? PER_HIST.stocks[s.code] : null;
  if (perE && perE.pe && perE.pe.some(isNum))
    return {months: PER_HIST.months || [], pe: perE.pe, pb: perE.pb || [],
            src: "證交所每月月底值"};
  // 上櫃無 per_history：月收盤÷近四季EPS 算本益比；淨值比以目前每股淨值
  // 錨定、逐季扣回 EPS 推算歷史每股淨值（未扣股利，標示推算）。
  const fe = (typeof FIN !== "undefined" && FIN && FIN.stocks) ? FIN.stocks[s.code] : null;
  const fq = (typeof FIN !== "undefined" && FIN && FIN.quarters) || [];
  if (!fe || !fe.eps || typeof KLINE === "undefined" || !KLINE || !KLINE.dates) return null;
  const mc = {}, karr = (KLINE.series || {})[s.code] || [];
  KLINE.dates.forEach((d, i) => { const c = karr[i] && karr[i][3];
    if (isNum(c)) mc[d.slice(0, 7)] = c; });
  const months = Object.keys(mc).sort();
  if (months.length < 6) return null;
  const qiOf = m => fq.filter(q => `${q.slice(0,4)}-${String(+q.slice(-1)*3).padStart(2,"0")}` <= m).length - 1;
  const pe = months.map(m => {
    const qi = qiOf(m); if (qi < 3) return null;
    const t = fe.eps.slice(qi - 3, qi + 1);
    if (t.some(v => !isNum(v))) return null;
    const sum = t.reduce((a, b) => a + b, 0);
    return sum > 0 ? Math.round(mc[m] / sum * 10) / 10 : null;
  });
  let pb = months.map(() => null);
  if (isNum(s.close) && isNum(s.pb) && s.pb > 0) {
    const bvNow = s.close / s.pb, lastQi = qiOf(months.at(-1));
    pb = months.map(m => {
      const qi = qiOf(m); if (qi < 0) return null;
      let bv = bvNow;
      for (let k = qi + 1; k <= lastQi; k++) if (isNum(fe.eps[k])) bv -= fe.eps[k];
      return bv > 0 ? Math.round(mc[m] / bv * 100) / 100 : null;
    });
  }
  return pe.some(isNum) ? {months, pe, pb, src: "月收盤÷近四季EPS推算（上櫃無官方月歷史）"} : null;
}
function peMedian(vals) {
  const a = vals.filter(v => isNum(v) && v > 0).sort((x, y) => x - y);
  return a.length ? a[Math.floor(a.length / 2)] : null;
}
function peTrendOne(s, key, kind, data, height) {
  const isPe = kind === "pe";
  const valsAll = isPe ? data.pe : data.pb;
  if (!valsAll || !valsAll.some(isNum)) return "";
  let lastI = valsAll.length - 1;
  while (lastI > 0 && !isNum(valsAll[lastI])) lastI--;
  const hist = valsAll.slice(Math.max(0, lastI - 119), lastI + 1).filter(isNum);
  const mean = hist.reduce((a, b) => a + b, 0) / hist.length;
  const sd = Math.sqrt(hist.reduce((a, b) => a + (b - mean) ** 2, 0) / hist.length);
  const yrs = Math.max(1, Math.round(hist.length / 12));
  const mode = PE_RANGE[key] || "all";
  const nMonths = mode === "recent" ? 36 : /^y\d+$/.test(mode) ? +mode.slice(1) * 12 : 9999;
  const st = Math.max(0, lastI - nMonths + 1);
  const labels = data.months.slice(st, lastI + 1).map(m => m.replace("-", "/"));
  const vals = valsAll.slice(st, lastI + 1);
  const name = isPe ? "本益比" : "股價淨值比";
  const field = isPe ? "pe" : "pb";
  const peerMed = peMedian(STOCKS.filter(x => x.industry === s.industry && x.code !== s.code
    && !isEtfStock(x)).map(x => x[field]));
  const allMed = peMedian(STOCKS.filter(x => !isEtfStock(x)).map(x => x[field]));
  const head = `<div class="pe-med-head">
      <div><span>同產業${name}（中位數）</span><b>${isNum(peerMed) ? fmt(peerMed, 1) + "（倍）" : "—"}</b></div>
      <div><span>全台股${name}（中位數）</span><b>${isNum(allMed) ? fmt(allMed, 1) + "（倍）" : "—"}</b></div>
    </div>
    <div class="fin-toggle pe-range">` +
    [["recent", "近期"], ["all", "全部"], ["custom", "自訂"]].map(([m, lb]) =>
      `<button type="button" data-pe-range="${m}" data-pe-key="${esc(key)}" class="${(mode === m || (m === "custom" && /^y\d+$/.test(mode))) ? "on" : ""}">${lb}${m === "custom" && /^y\d+$/.test(mode) ? "（" + mode.slice(1) + "年）" : ""}</button>`).join("") +
    `</div>`;
  const hline = (label, v) => ({name: label, color: "#ec4899", type: "line",
    values: labels.map(() => Math.round(v * 100) / 100),
    fmt: x => fmt(x, isPe ? 1 : 2) + " 倍"});
  const series = [{name, color: "#f59e0b", type: "line", values: vals,
                   fmt: x => fmt(x, isPe ? 1 : 2) + " 倍"},
    hline(`${name}（+2標準差）`, mean + 2 * sd),
    hline(`${name}（+1標準差）`, mean + sd),
    hline(`${name}-${yrs}年平均`, mean),
    hline(`${name}（-1標準差）`, mean - sd)];
  if (isPe || mean - 2 * sd > 0) series.push(hline(`${name}（-2標準差）`, mean - 2 * sd));
  return finChart({title: `${esc(s.name)}（${s.code}）${name}走勢圖`, head, labels,
    height: height || 260, series,
    note: `橘線是每月${name}（${data.src}），粉紅線是近${yrs}年月值的平均與標準差帶；` +
      (isPe ? "線在平均以下相對便宜、衝到 +2標準差以上相對昂貴，要搭配獲利能不能延續。"
            : "1 倍以下代表股價低於帳面淨值；線在平均以下相對便宜。")});
}
function anaPeChart(s, prefix, height, note, fallback) {
  if (isEtfStock(s)) return fallback || "";
  const data = pePbSeries(s);
  if (!data) return fallback || "";
  const key = `${prefix}:${s.code}:pe`;
  const html = peTrendOne(s, key, "pe", data, height) +
               peTrendOne(s, key, "pb", data, height);
  return html || fallback || "";
}
/* 財務圖表區每張圖自己的季／年按鈕（與上方「財報顯示」同步） */
function finQyHead(label, yearly) {
  return `<div class="fin-toggle"><span>${label}</span>` +
    `<button type="button" data-fin-mode="q" class="${yearly ? "" : "on"}">季（近3年12季）</button>` +
    `<button type="button" data-fin-mode="y" class="${yearly ? "on" : ""}">年（近6年）</button></div>`;
}
/* ===== 完整分析報告：公司簡介→營運→未來→籌碼→技術→估值同業→結論（白話） ===== */
/* 法人歷史序列與個股最新法人欄位對齊（Chia 2026-12-22 達欣工 2535）：
   fin_charts 的法人歷史可能先抓到未定版數字（如 12/21 外資 283 張），
   stocks.json 的最新法人欄位後來已更新為定版（35,587 張，證交所 T86 核對）。
   同一日期一律以 stocks 最新欄位覆寫歷史列，日期較新就接在最後，
   同業近五日、法人圖、平均囤貨價全部共用這份對齊後序列，不再各看各的。 */
function effectiveInstSeries(s, e) {
  const datesAll = (typeof FIN !== "undefined" && FIN && FIN.instDates) || [];
  const hist = (e && Array.isArray(e.inst)) ? e.inst : [];
  const n = Math.min(hist.length, datesAll.length);
  const dates = datesAll.slice(datesAll.length - n);
  const rows = hist.slice(hist.length - n).map(r => Array.isArray(r) ? r.slice() : r);
  const dealer = (isNum(s.dealerNet) || isNum(s.dealerHedgeNet))
    ? (isNum(s.dealerNet) ? s.dealerNet : 0) + (isNum(s.dealerHedgeNet) ? s.dealerHedgeNet : 0)
    : null;
  if (s.instDate && (isNum(s.foreignNet) || isNum(s.trustNet) || isNum(dealer))) {
    const row = [isNum(s.foreignNet) ? s.foreignNet : null,
                 isNum(s.trustNet) ? s.trustNet : null, dealer];
    const at = dates.indexOf(s.instDate);
    if (at >= 0) rows[at] = row;
    else if (!dates.length || s.instDate > dates[dates.length - 1]) {
      dates.push(s.instDate); rows.push(row);
    }
  }
  return {dates, rows};
}
function instTotal(x) {
  const e = (typeof FIN !== "undefined" && FIN && FIN.stocks) ? FIN.stocks[x.code] : null;
  const eff = effectiveInstSeries(x, e);
  if (eff.rows.length >= 5) {
    let sum = 0, any = false;
    eff.rows.slice(-5).forEach(r => { if (r) r.forEach(v => { if (isNum(v)) { sum += v; any = true; } }); });
    if (any) return sum;
  }
  if (isNum(x.instNet5d)) return x.instNet5d;
  if (isNum(x.instNet)) return x.instNet;
  const v = [x.foreignNet, x.trustNet, x.dealerNet, x.dealerHedgeNet].filter(isNum);
  return v.length ? v.reduce((a,b) => a+b, 0) : null;
}

/* 外資／投信平均囤貨價（Chia 2026-12-22）：近 N 日累計買超為正時，
   以買超日的收盤價按當日買超張數加權估計（非實際成交均價；
   賣超日不計入加權，累計賣超則不算囤貨、不給均價）。 */
function instAvgCost(s, e, days) {
  const eff = effectiveInstSeries(s, e);
  if (!eff.rows.length) return null;
  const n = Math.min(days, eff.rows.length);
  if (!n) return null;
  const rows = eff.rows.slice(-n);
  const dates = eff.dates.slice(-n);
  const closeOf = {};
  if (typeof KLINE !== "undefined" && KLINE && KLINE.dates && KLINE.series) {
    const karr = KLINE.series[s.code] || [];
    KLINE.dates.forEach((d, di) => {
      const c = karr[di] && karr[di][3];
      if (isNum(c)) closeOf[d] = c;
    });
  }
  return ["外資", "投信"].map((name, k) => {
    let cum = 0, buyLots = 0, weighted = 0, any = false;
    rows.forEach((r, i) => {
      const v = r && r[k];
      if (!isNum(v)) return;
      any = true; cum += v;
      if (v > 0) {
        const c = isNum(closeOf[dates[i]]) ? closeOf[dates[i]]
          : (i === rows.length - 1 && isNum(s.close) ? s.close : null);
        if (isNum(c)) { buyLots += v; weighted += v * c; }
      }
    });
    const avg = any && cum > 0 && buyLots > 0 ? weighted / buyLots : null;
    return {name, cum: any ? cum : null, buyLots, avg,
      vsPct: isNum(avg) && avg > 0 && isNum(s.close) ? (s.close / avg - 1) * 100 : null};
  });
}
function instAvgCostTxt(s, e, days) {
  const list = instAvgCost(s, e, days);
  if (!list || list.every(x => !isNum(x.cum))) return "";
  const parts = list.map(x => {
    if (!isNum(x.cum)) return `${x.name}資料不足`;
    if (x.cum <= 0) return `${x.name}累計賣超 ${fmtInt(Math.abs(x.cum))} 張（不算囤貨）`;
    return `${x.name}累計買超 ${fmtInt(x.cum)} 張、平均囤貨價約 ${isNum(x.avg) ? fmt(x.avg) + " 元" : "—"}` +
      (isNum(x.vsPct) ? `（現價${x.vsPct >= 0 ? "高於" : "低於"}囤貨價 ${fmt(Math.abs(x.vsPct))}%）` : "");
  });
  const actual = Math.min(days, effectiveInstSeries(s, e).rows.length);
  return `近${actual}日法人囤貨：${parts.join("；")}。平均囤貨價以買超日收盤價按買超張數加權估計，非實際成交均價。`;
}

/* ===== ETF 專屬完整分析：無營收/EPS/法說/同業，改看追蹤標的、槓桿、規模、折溢價、成分股、配息、籌碼技術 ===== */
function isEtfStock(s) { return !!(s && (s.isEtf || s.industry === "ETF" || /^00/.test(s.code || ""))); }
function etfKind(s) {
  const n = s.name || "";
  if (/^主動/.test(n) || /A$/.test(s.code)) return ["主動式 ETF", "由經理人主動選股，沒有固定追蹤指數，績效看經理人選股與換股"];
  if (/L$/.test(s.code) || /正2|正向2|2倍/.test(n)) return ["槓桿型 ETF", "追求標的指數單日報酬的 2 倍，每日再平衡，盤整震盪會有複利耗損，適合短線不適合長期抱"];
  if (/R$/.test(s.code) || /反1|反向/.test(n)) return ["反向型 ETF", "追求標的指數單日報酬的 -1 倍（指數跌它漲），每日再平衡有耗損，適合短線避險"];
  if (/B$/.test(s.code) || /債/.test(n)) return ["債券型 ETF", "持有債券為主，價格受利率影響：利率上升債價下跌、利率下降債價上漲"];
  if (/U$/.test(s.code) || /期貨|原油|黃金|白銀|銅|農產/.test(n)) return ["商品/期貨型 ETF", "追蹤商品或期貨價格，留意期貨轉倉成本與現貨價差"];
  if (/高股息|高息|優息|股息/.test(n)) return ["高股息型 ETF", "依股息殖利率等條件選股，配息較高但不保證填息"];
  return ["指數型 ETF", "被動追蹤標的指數，成分股依指數規則定期調整"];
}
function etfLeverage(s) {
  const n = s.name || "";
  if (/L$/.test(s.code) || /正2|正向2|2倍/.test(n)) return "每日 2 倍（槓桿）";
  if (/R$/.test(s.code) || /反1|反向/.test(n)) return "每日 -1 倍（反向）";
  return "無槓桿（1 倍）";
}
function renderEtfReport(s) {
  const secMix = (t2, ...parts) => `<div class="watch-analysis-sec plain-sec"><h4>${t2}</h4>${anaMix(...parts)}</div>`;
  const etfChart = (title, labels, series, note) =>
    series.some(s2 => s2.values.some(isNum))
      ? finChart({title, labels, series, note, height: 200}) : "";
  const [kind, kindNote] = etfKind(s);
  const mcap = isNum(s.close) && isNum(s.sharesOutstanding) ? s.close * s.sharesOutstanding / 1e5 : null;
  const intro = `${esc(s.name)}（${s.code}）是${kind}，${kindNote}。` +
    (s.etfIndex ? `追蹤標的：${esc(s.etfIndex)}。` : (/^主動/.test(s.name || "") ? "" : "追蹤標的資料更新中。")) +
    `槓桿倍數：${etfLeverage(s)}。` +
    (mcap ? `目前規模約 ${fmtInt(mcap)} 億元` +
      (mcap >= 1000 ? "，規模大、流動性通常較好" : mcap >= 100 ? "，規模中等" : mcap >= 20 ? "，規模偏小，留意成交量與折溢價" : "，規模小，留意流動性與清算風險") + "；" : "") +
    (isNum(s.volume) ? `今日成交量 ${fmtInt(s.volume)} 張` +
      (isNum(s.turnoverValue) ? `、成交值 ${fmt(s.turnoverValue, 1)} 億元` : "") + "。" : "");
  const prem = isNum(s.etfPremium) ? s.etfPremium
    : (isNum(s.close) && isNum(s.etfNav) && s.etfNav ? (s.close / s.etfNav - 1) * 100 : null);
  const navSec = (isNum(s.etfNav)
      ? `預估淨值 ${fmt(s.etfNav)} 元，市價 ${isNum(s.close) ? fmt(s.close) : "—"} 元，` +
        (isNum(prem) ? `折溢價 ${prem >= 0 ? "+" : ""}${fmt(prem)}%（${prem > 1 ? "溢價偏高，買進等於買貴，留意收斂風險" : prem > 0.3 ? "小幅溢價" : prem < -1 ? "折價明顯，市價低於淨值" : prem < -0.3 ? "小幅折價" : "接近淨值，價格合理"}）。` : "。") +
        (s.etfNavDate ? `淨值日期 ${esc(s.etfNavDate)}。` : "")
      : "淨值與折溢價資料每日盤後自動更新，更新後顯示；買 ETF 前先看折溢價，溢價太高不要追。") +
    (/L$|R$/.test(s.code) ? "槓桿/反向 ETF 折溢價波動較大，下單前更要確認。" : "");
  const tops = Array.isArray(s.etfTopHoldings) ? s.etfTopHoldings : [];
  const holdSec = tops.length
    ? `前十大成分股（${esc(s.etfHoldingsDate || "")}）：` +
      tops.map(h => `${esc(h.name || h.code)} ${esc(h.code)}${isNum(h.weight) ? " " + fmt(h.weight, 1) + "%" : ""}`).join("、") +
      "。占比越高，ETF 漲跌越受該股影響。"
    : (/^主動/.test(s.name || "") || /A$/.test(s.code)
        ? "成分股每日揭露，資料更新後顯示前十大持股。"
        : "成分股依追蹤指數規則調整，前十大持股資料更新後顯示；看 ETF 先看前幾大成分股權重是否過度集中。");
  const yld = isNum(s.dividendYieldCalc) ? s.dividendYieldCalc : s.dividendYield;
  const divSec = (isNum(s.dividendCashAnnual) && s.dividendCashAnnual > 0
      ? `近一年配息合計 ${fmt(s.dividendCashAnnual)} 元` +
        (s.dividendFreq ? `（${esc(s.dividendFreq)}）` : "") +
        (isNum(yld) ? `，現金殖利率約 ${fmt(yld)}%` : "") + "；" +
        (isNum(s.dividendCash) ? `最近一次配息 ${fmt(s.dividendCash)} 元` : "") +
        (s.exDividendDate ? `，除息日 ${esc(s.exDividendDate)}` : "") +
        (s.dividendPayDate ? `，發放日 ${esc(s.dividendPayDate)}` : "") + "。配息來自成分股股利與資本利得，不保證每次一樣多，也要看有沒有填息。"
      : "目前資料未顯示配息紀錄" + (/L$|R$/.test(s.code) ? "（槓桿/反向 ETF 通常不配息，報酬來自價差）" : "") + "，報酬主要來自價格漲跌。");
  const chip = `外資${isNum(s.foreignNet) ? (s.foreignNet >= 0 ? "買超 " : "賣超 ") + fmtInt(Math.abs(s.foreignNet)) + " 張" : "—"}，` +
    `投信${isNum(s.trustNet) ? (s.trustNet >= 0 ? "買超 " : "賣超 ") + fmtInt(Math.abs(s.trustNet)) + " 張" : "—"}，` +
    `自營商${isNum(s.dealerNet) ? (s.dealerNet >= 0 ? "買超 " : "賣超 ") + fmtInt(Math.abs(s.dealerNet)) + " 張" : "—"}` +
    (isNum(s.dealerHedgeNet) && s.dealerHedgeNet !== 0 ? `，自營避險${s.dealerHedgeNet >= 0 ? "買超 " : "賣超 "}${fmtInt(Math.abs(s.dealerHedgeNet))} 張（多為造市避險，不代表看多看空）` : "") + "。" +
    `400張大戶持股 ${isNum(s.bigHolder400Ratio) ? fmt(s.bigHolder400Ratio) + "%" : "—"}` +
    (isNum(s.bigHolder400ChangePp) ? `（${s.bigHolder400ChangePp >= 0 ? "增加" : "減少"} ${fmt(Math.abs(s.bigHolder400ChangePp))} 個百分點）` : "") +
    `；融資${isNum(s.marginChange) ? (s.marginChange > 0 ? "增加 " : s.marginChange < 0 ? "減少 " : "持平 ") + fmtInt(Math.abs(s.marginChange)) + " 張" : "—"}` +
    (isNum(s.sblNet) ? `，借券賣出${s.sblNet > 0 ? "增加" : s.sblNet < 0 ? "回補" : "持平"} ${fmtInt(Math.abs(s.sblNet))} 張` : "") + "。";
  const maVals = [s.ma5, s.ma20, s.ma60, s.ma120, s.ma240].filter(isNum);
  const aboveMa = isNum(s.close) ? maVals.filter(v => s.close > v).length : 0;
  const rsi5 = isNum(s.rsi5) ? s.rsi5 : s.rsi;
  const tech = `市價 ${isNum(s.close) ? fmt(s.close) + " 元" : "—"}` +
    (isNum(s.changePct) ? `，今日${s.changePct >= 0 ? "上漲" : "下跌"} ${fmt(Math.abs(s.changePct))}%` : "") +
    (maVals.length ? `，站在 ${maVals.length} 條平均線中的 ${aboveMa} 條上面，${aboveMa >= 4 ? "短中長期方向一致偏多" : aboveMa >= 3 ? "方向偏多但還不整齊" : "還沒真正轉強，要再等等"}` : "") +
    (isNum(rsi5) ? `；RSI5 ${fmt(rsi5, 1)}${rsi5 > 80 ? "，短線漲太快容易回檔" : rsi5 < 30 ? "，短線跌深" : "，不算過熱也不算超跌"}` : "") +
    (isNum(s.volumeRatio) ? `，量比 ${fmt(s.volumeRatio)} 倍${s.volumeRatio > 1.5 ? "，今天量明顯放大" : ""}` : "") +
    (isNum(s.ma20) ? `；月線在 ${fmt(s.ma20, 1)} 元，守住月線是短線多空分界` : "") + "。";
  /* ETF 各段配圖（Chia 2026-12-22：分析都要搭配圖表）；缺資料不畫、不編造 */
  const introChart = anaEtfScaleChart(s);
  const navChart = anaEtfNavChart(s);
  const holdChart = anaEtfHoldingsChart(s);
  const divChart = anaDividend8y(s, anaEtfDividendFallback(s));
  const chipChart = etfChart(
    `圖：${esc(s.name)}（${s.code}）法人買賣超（張）`, ["外資", "投信", "自營商"],
    [{name: "買賣超", color: "#e11d48", type: "bar", colorBySign: true,
      values: [s.foreignNet, s.trustNet, s.dealerNet].map(v => isNum(v) ? v : null),
      fmt: v => fmtInt(v) + " 張"}],
    "紅柱買超、綠柱賣超；自營商多為造市避險，不代表看多看空。");
  const techChart = digestKlineGeom(s.code)
    ? `<div class="fin-box" data-digest-kline="${esc(s.code)}"><h4>圖：${esc(s.name)}（${s.code}）K線圖（近66個交易日）</h4>` +
      `${digestMaLegendHtml(s.code)}${digestRsiHtml(s.code)}` +
      `<div class="chart-info digest-kline-info">${digestKlineInfoHtml(s.code)}</div>` +
      `${digestKlineSvg(s.code)}<p class="hint">紅漲綠跌，含均線、成交量與 RSI；滑鼠移動或點選看當天。</p></div>`
    : "";
  const [introA, introB] = anaSplitBefore(intro, "今日成交量");
  const [navA, navB] = anaSplitBefore(navSec, ["淨值日期", "槓桿/反向 ETF 折溢價"]);
  const [holdA, holdB] = anaSplitBefore(holdSec, "占比越高");
  const [divA, divB] = anaSplitBefore(divSec, "配息來自");
  const [chipA, chipB] = anaSplitBefore(chip, "400張大戶持股");
  /* 持股（%）與融資借券（張）不同單位不放同一刻度，拆兩張（融資借券
     與完整分析同名同型）；缺資料的那張不畫。 */
  const etfHoldChart = anaBars(`圖：${esc(s.name)}（${s.code}）持股結構（%）`, [
      {label: "400張大戶", value: isNum(s.bigHolder400Ratio) ? s.bigHolder400Ratio : null,
       text: isNum(s.bigHolder400Ratio) ? fmt(s.bigHolder400Ratio) + "%" : "",
       color: "#f59e0b"}],
      "400 張以上大戶持有多少比例；大戶占比越高，籌碼越集中在大戶手上。",
      {positive: true}) +
    anaBars(`圖：${esc(s.name)}（${s.code}）融資與借券增減（張）`, [
      {label: "融資增減", value: isNum(s.marginChange) ? s.marginChange : null,
       text: isNum(s.marginChange) ? signed(s.marginChange, 0) + " 張" : ""},
      {label: "借券賣出增減", value: isNum(s.sblNet) ? s.sblNet : null,
       text: isNum(s.sblNet) ? signed(s.sblNet, 0) + " 張" : ""}],
      "融資紅柱是散戶借錢買進變多、綠柱是部位退場；借券賣出增加代表有人先借股票來賣，留意賣壓。");
  const [techA, techB] = anaSplitBefore(tech, "月線在");
  const etfMaChart = anaBars(`圖：${esc(s.name)}（${s.code}）市價 vs 月線（元）`, [
    {label: "市價", value: isNum(s.close) ? s.close : null,
     text: isNum(s.close) ? fmt(s.close) + " 元" : "", color: "#f59e0b"},
    {label: "月線 MA20", value: isNum(s.ma20) ? s.ma20 : null,
     text: isNum(s.ma20) ? fmt(s.ma20, 1) + " 元" : "", color: "#38bdf8"}],
    "市價在月線之上，短線多方占上風；跌破月線，短線先轉保守看待。",
    {positive: true});
  return `<div class="watch-analysis-in-card"><div class="watch-group-title">完整分析（ETF）</div>` +
    `<div class="watch-analysis-grid">${secMix("ETF 簡介", introA, introChart, introB)}${secMix("淨值與折溢價", navA, navChart, navB)}` +
    `${secMix("成分股", holdA, holdChart, holdB)}${secMix("配息", divA, divChart, divB)}${secMix("籌碼面", chipA, chipChart, chipB, etfHoldChart)}${secMix("技術面", techA, techChart, techB, etfMaChart)}</div>` +
    `<p class="hint">依公開資料規則生成，僅供研究參考，非投資買賣建議。</p></div>`;
}


/* ===== 阿嘉式個股文章產生器（照 Chia 範例結構，用站上資料自動寫） ===== */
function renderArticle(s, e) {
  const last = a => { if (!a) return null; for (let i=a.length-1;i>=0;i--) if (isNum(a[i])) return a[i]; return null; };
  const prof = (typeof PROFILE !== "undefined" && PROFILE && PROFILE[s.code]) || {};
  const biz = (typeof BIZ !== "undefined" && BIZ && BIZ[s.code]) || "";
  const ttmEps = (() => { const v = (e.eps||[]).filter(isNum).slice(-4);
    return v.length === 4 ? Math.round(v.reduce((a,b)=>a+b,0)*100)/100 : null; })();
  const peNow = isNum(s.pe) ? s.pe : (ttmEps && ttmEps > 0 ? Math.round(s.close/ttmEps*10)/10 : null);
  // 標題依每家公司當下情況寫：籌碼/營收/估值/股價位置，挑最突出的一件事
  const hook = (() => {
    const fh = holdChangeOf(s, "foreign").v, bh = holdChangeOf(s, "big400").v;
    if (isNum(fh) && fh >= 1 && isNum(bh) && bh < 0)
      return `外資持股大增 ${fmt(fh)} 個百分點，大戶卻在退場，誰看對？`;
    if (isNum(fh) && fh >= 1)
      return `外資默默買到 ${fmt(s.foreignHoldingRatio)}%，${esc(s.name)}在等什麼？`;
    if (isNum(bh) && bh >= 1)
      return `400張大戶回來了，持股回升 ${fmt(bh)} 個百分點，籌碼先說話`;
    if (isNum(bh) && bh <= -1)
      return `大戶持股退潮 ${fmt(Math.abs(bh))} 個百分點，${esc(s.name)}籌碼鬆動了嗎？`;
    if (isNum(s.revenueMonthYoY) && s.revenueMonthYoY >= 30)
      return `營收年增 ${fmt(s.revenueMonthYoY)}%，${esc(s.name)}的成長股價跟上了嗎？`;
    if (isNum(s.revenueMonthYoY) && s.revenueMonthYoY <= -20)
      return `營收年減 ${fmt(Math.abs(s.revenueMonthYoY))}%，${esc(s.name)}是低谷還是警訊？`;
    if (isNum(s.changePct) && s.changePct >= 9)
      return `漲停鎖住，${esc(s.name)}這一波是真突破還是追高陷阱？`;
    if (isNum(s.changePct) && s.changePct <= -5)
      return `急跌 ${fmt(Math.abs(s.changePct))}% 之後，${esc(s.name)}便宜了嗎？`;
    if (isNum(peNow) && peNow < 10)
      return `本益比只有 ${fmt(peNow,1)} 倍，${esc(s.name)}為什麼這麼便宜？`;
    if (isNum(peNow) && peNow > 35)
      return `本益比 ${fmt(peNow,1)} 倍，${esc(s.name)}的成長撐得起這個價嗎？`;
    if (isNum(s.dividendYield) && s.dividendYield >= 5)
      return `殖利率 ${fmt(s.dividendYield)}%，${esc(s.name)}是存股好標的嗎？`;
    if (isNum(s.foreignNet) && isNum(s.trustNet) && s.foreignNet > 0 && s.trustNet > 0)
      return `外資投信同步買超，${esc(s.name)}法人一起看好什麼？`;
    if (isNum(s.grossMargin) && s.grossMargin >= 50)
      return `毛利率 ${fmt(s.grossMargin)}%，${esc(s.name)}的護城河有多深？`;
    return `${esc(s.name)}現在的位置，機會還是陷阱？`;
  })();
  const P = [];
  // 文章段落搭配基本面圖表：圖跟著講到的段落走，滑鼠移到或點選看數值
  const pctF = v => fmt(v) + "%", yiF = v => fmt(v) + " 億";
  const qLb = (typeof FIN !== "undefined" && FIN && FIN.quarters || []).slice(-12);
  const qVals = a => (a || []).slice(-12);
  const artChart = (title, labels, series, note) =>
    series.some(s2 => s2.values.some(isNum))
      ? finChart({title, labels, series, note, height: 215}) : "";
  P.push(`<h3>${hook}｜A+股票研究室</h3>`);
  const _afc = holdChangeOf(s, "foreign"), _abc = holdChangeOf(s, "big400");
  if (isNum(s.foreignHoldingRatio))
    P.push(`<p>外資持股 ${fmt(s.foreignHoldingRatio)}%` +
      (isNum(_afc.v) ? `，較${_afc.label}${_afc.v>=0?"增加":"減少"} ${fmt(Math.abs(_afc.v))} 個百分點` : "") +
      `，${isNum(_afc.v) && _afc.v > 0 ? "外資買盤是近期主要支撐力量" : "外資動向要持續觀察"}。</p>`);
  if (isNum(s.bigHolder400Ratio))
    P.push(`<p>400 張以上大戶持股 ${fmt(s.bigHolder400Ratio)}%` +
      (isNum(_abc.v) ? `，較${_abc.label}${_abc.v>=0?"回升":"退潮"} ${fmt(Math.abs(_abc.v))} 個百分點，${_abc.v>=0?"籌碼不再單邊流失":"籌碼有鬆動跡象"}` : "") + `。</p>`);
  if (isNum(s.foreignHoldingRatio) || isNum(s.bigHolder400Ratio))
    P.push(anaHoldingsTable(s, anaBars(`圖：${esc(s.name)}（${s.code}）持股結構（%）`, [
      {label: "外資持股", value: isNum(s.foreignHoldingRatio) ? s.foreignHoldingRatio : null,
       text: isNum(s.foreignHoldingRatio) ? fmt(s.foreignHoldingRatio) + "%" : "",
       color: "#38bdf8"},
      {label: "400張大戶", value: isNum(s.bigHolder400Ratio) ? s.bigHolder400Ratio : null,
       text: isNum(s.bigHolder400Ratio) ? fmt(s.bigHolder400Ratio) + "%" : "",
       color: "#f59e0b"}],
      "外資與 400 張以上大戶各持有多少比例；大戶占比越高，籌碼越集中在大戶手上。",
      {positive: true})));
  P.push(`<p>這是什麼公司??</p>`);
  P.push(`<p>${esc(prof.name || s.name)}（${s.code}）屬於${esc(s.industry||"")}` +
    (biz ? `，主要經營業務：${esc(biz)}` : "") + `。</p>`);
  /* 營收講一段接一張圖（與完整分析同序）：年增段接季/年營收圖，
     近3月平均段接長短期營收線圖，不再兩段文字講完、兩張營收圖連排。 */
  if (isNum(s.revenueMonthYoY))
    P.push(`<p><b>${esc(s.revenueMonthLabel||"最新月")}營收年增 ${fmt(s.revenueMonthYoY)}%，累積營收年增 ${isNum(s.revenueCumYoY)?fmt(s.revenueCumYoY)+"%":"—"}，月增 ${isNum(s.revenueMonthMoM)?fmt(s.revenueMonthMoM)+"%":"—"}</b></p>`);
  if (isNum(s.revenueMonthYoY) || (isNum(s.rev3mAvg) && isNum(s.rev12mAvg)))
    P.push(anaRevChart(s, e, "art", 215));
  if (isNum(s.rev3mAvg) && isNum(s.rev12mAvg))
    P.push(`<p><b>近三個月的平均營收${s.rev3mAvg>=s.rev12mAvg?"大於":"小於"}近12月的平均營收</b>，營收動能${s.rev3mAvg>=s.rev12mAvg?"在往上":"在放緩"}。</p>`);
  if (isNum(s.rev3mAvg) && isNum(s.rev12mAvg))
    P.push(anaLongShortRev(s, e, 215));
  const gm = last(e.gm), om = last(e.om);
  if (isNum(gm)) {
    P.push(`<p>最新單季毛利率 ${fmt(gm)}%${s.grossMarginUp2Q?"，連續兩季改善":""}，營業利益率 ${isNum(om)?fmt(om)+"%":"—"}。</p>`);
    P.push(anaQyChart({key: `art:${s.code}:rates`, quarters: FIN.quarters || [],
      title: m => `圖：${esc(s.name)}（${s.code}）三率走勢（${m === "y" ? "近6年平均" : "近3年12季"}，%）`,
      series: [
        {name: "毛利率", color: "#38bdf8", type: "line", values: e.gm, fmt: pctF, how: "avg"},
        {name: "營業利益率", color: "#f59e0b", type: "line", values: e.om, fmt: pctF, how: "avg"},
        {name: "淨利率", color: "#34d399", type: "line", values: e.nm, fmt: pctF, how: "avg"}],
      note: m => (m === "y" ? "年三率為該年各季平均；" : "") +
        "三條線一起往上時，代表不只賣得多、賺的比例也在變好；一起往下時則相反，毛利率先掉通常是價格或成本先出問題。",
      height: 215}));
  }
  if (isNum(last(e.eps))) {
    P.push(`<p>最新單季 EPS ${fmt(last(e.eps))} 元${isNum(s.epsYoY)?`，年增 ${fmt(s.epsYoY)}%`:""}；近四季 EPS 合計 ${ttmEps ?? "—"} 元。</p>`);
    P.push(anaQyChart({key: `art:${s.code}:eps`, quarters: FIN.quarters || [],
      title: m => `圖：${esc(s.name)}（${s.code}）${m === "y" ? "年" : "單季"} EPS（${m === "y" ? "近6年" : "近3年12季"}，元）`,
      series: [{name: "EPS", color: "#f59e0b", type: "bar", colorBySign: true,
        values: e.eps, fmt: v => fmt(v) + " 元", how: "sum"}],
      note: m => m === "y"
        ? "每一根柱子是一年賺的錢（各季加總，紅正綠負；未滿四季標示前幾季）；柱子逐年變高時獲利在成長，變矮或轉綠時獲利在退步。"
        : "每一根柱子是一季賺的錢（紅正綠負）；柱子逐季變高時獲利在成長，本益比的「本」才站得住，變矮或轉綠時要留意。",
      height: 215}));
  }
  if (isNum(s.dividendYield)) {
    P.push(`<p>目前殖利率 ${fmt(s.dividendYield)}%。</p>`);
    P.push(anaDividend8y(s, anaYieldDividendFallback(s)));
  }
  if (isNum(last(e.roe)) || isNum(last(e.roa))) {
    P.push(`<p>觀察 ROA 及 ROE：最新單季 ROE（年化）${isNum(last(e.roe))?fmt(last(e.roe))+"%":"—"}、ROA ${isNum(last(e.roa))?fmt(last(e.roa))+"%":"—"}，表現${isNum(last(e.roe)) && last(e.roe) > 10 ? "不錯" : "要再觀察"}。</p>`);
    P.push(anaQyChart({key: `art:${s.code}:roe`, quarters: FIN.quarters || [],
      title: m => `圖：${esc(s.name)}（${s.code}）ROE / ROA（${m === "y" ? "近6年平均" : "近3年12季單季年化"}，%）`,
      series: [
        {name: "ROE", color: "#a78bfa", type: "line", values: e.roe, fmt: pctF, how: "avg"},
        {name: "ROA", color: "#38bdf8", type: "line", values: e.roa, fmt: pctF, how: "avg"}],
      note: m => (m === "y" ? "年為各季平均；" : "") +
        "ROE 是股東的錢賺錢的效率，ROA 是全部資產的效率；兩條線維持在高檔時，代表這家公司用錢的本事不錯，下滑時效率在變差。",
      height: 215}));
  }
  if (isNum(last(e.debtR))) {
    P.push(`<p>負債比 ${fmt(last(e.debtR))}%，${last(e.debtR) < 50 ? "借錢比例不高，財務狀況穩健" : "借錢比例偏高，要留意償債能力"}。</p>`);
    P.push(anaQyChart({key: `art:${s.code}:debt`, quarters: FIN.quarters || [],
      title: m => `圖：${esc(s.name)}（${s.code}）財務體質（${m === "y" ? "近6年年末" : "近3年12季季末"}）`,
      series: [
        {name: "負債比%", color: "#e11d48", type: "line", values: e.debtR, fmt: pctF, how: "last"},
        {name: "流動比（倍）", color: "#38bdf8", type: "line", axis: 1,
         values: e.currR, fmt: v => fmt(v) + " 倍", how: "last"}],
      note: "紅線負債比越低借錢越少；藍線流動比（右軸）1.5 倍以上，短期還款比較沒壓力。",
      height: 215}));
  }
  if (isNum(peNow) && ttmEps)
    P.push(`<p>${esc(s.name)}（${s.code}）股價 ${fmt(s.close)} 元，對照近四季 EPS ${ttmEps} 元，本益比約 <b>${fmt(peNow,1)} 倍</b>。` +
      `若給 12~15 倍，合理價約 <b>${fmtInt(ttmEps*12)}~${fmtInt(ttmEps*15)} 元</b>（此為推論，前提是獲利能延續）。</p>`);
  if (isNum(peNow) && ttmEps) {
    const peHist = anaPeChart(s, "art", 215,
      `目前股價 ${fmt(s.close)} 元、本益比約 ${fmt(peNow, 1)} 倍；以近四季 EPS 乘上 12~15 倍推估合理價約 ${fmtInt(ttmEps * 12)}~${fmtInt(ttmEps * 15)} 元（前提是獲利能延續）。跟自己過去比，本益比在低檔相對便宜、在高檔相對昂貴。`);
    P.push(peHist || anaVertical(`圖：${esc(s.name)}（${s.code}）股價 vs 合理價區間（元）`, [
      {label: "目前股價", value: isNum(s.close) ? s.close : null,
       text: isNum(s.close) ? fmt(s.close) + " 元" : "", color: "#f59e0b"},
      {label: "12倍合理價", value: Math.round(ttmEps * 12),
       text: fmtInt(ttmEps * 12) + " 元", color: "#38bdf8"},
      {label: "15倍合理價", value: Math.round(ttmEps * 15),
       text: fmtInt(ttmEps * 15) + " 元", color: "#34d399"}],
      "以近四季 EPS 乘上 12~15 倍推估（前提是獲利能延續）；股價低於區間相對便宜、高於區間相對昂貴。",
      v => fmt(v) + " 元"));
  }
  P.push(`<p>接下來看：下個月營收能否延續年增、股價能否帶量站穩月線（20日均價 ${isNum(s.ma20)?fmt(s.ma20)+" 元":"—"}）、400 張大戶持股是否延續回升。</p>`);
  const irLatest = irEventsOf(s.code).filter(x => x.summary).slice(-1)[0];
  if (irLatest) P.push(`<p>最近一場法說會（${esc(irLatest.date)}）擇要：${esc(irLatest.summary)}</p>`);
  P.push(`<p class="hint">依公開資料自動生成，僅供研究參考，非投資買賣建議。法人預估 EPS 等付費資料未含；法說會紀錄見個股頁下方「法說會」。</p>`);
  return `<div class="watch-analysis-in-card"><div class="watch-group-title">阿嘉式文章（自動生成）</div>` +
    `<div class="article-body">${P.map(x => x.startsWith("<p>") && !x.includes('class="hint"') ? anaList(x.slice(3, -4)) : x).join("")}</div></div>`;
}

function renderFullReport(s, e) {
  if (isEtfStock(s)) return renderEtfReport(s);
  const last = a => { if (!a) return null; for (let i = a.length - 1; i >= 0; i--) if (isNum(a[i])) return a[i]; return null; };
  const prev = a => { if (!a) return null; let seen = 0; for (let i = a.length - 1; i >= 0; i--) if (isNum(a[i]) && ++seen === 2) return a[i]; return null; };
  const peers = relatedPeersOf(s);
  const med = (arr, k) => { const v = arr.map(x => x[k]).filter(isNum).sort((a, b) => a - b);
    return v.length ? v[Math.floor(v.length / 2)] : null; };
  const mcap = isNum(s.close) && isNum(s.sharesOutstanding) ? s.close * s.sharesOutstanding / 1e5 : null;
  const revLast = e.rev && e.rev.length ? e.rev[e.rev.length - 1] : null;
  const revMonth = FIN.months && FIN.months.length ? FIN.months[FIN.months.length - 1] : "";
  const ocfL = last(e.ocf), debtL = last(e.debtR), currL = last(e.currR), clL = last(e.cl), clP = prev(e.cl);
  const maVals = [s.ma5, s.ma20, s.ma60, s.ma120, s.ma240].filter(isNum);
  const aboveMa = isNum(s.close) ? maVals.filter(v => s.close > v).length : 0;
  const secMix = (t, ...parts) => `<div class="watch-analysis-sec plain-sec"><h4>${t}</h4>${anaMix(...parts)}</div>`;
  const prof = (typeof PROFILE !== "undefined" && PROFILE && PROFILE[s.code]) || {};
  const fmtDate = d => d && String(d).length >= 8
    ? `${String(d).slice(0,4)} 年 ${+String(d).slice(4,6)} 月 ${+String(d).slice(6,8)} 日` : "";
  const conceptsOf = ASTRO_CONCEPTS.filter(c => c[3].some(k => s.name.includes(k))).map(c => c[1]);
  const intro = `${esc(prof.name || s.name)}（${s.code}）` +
    (prof.founded ? `成立於 ${fmtDate(prof.founded)}，` : "") +
    (prof.listed ? `${fmtDate(prof.listed)}${esc(s.market || "")}掛牌，` : "") +
    `屬於${esc(s.industry || "")}` +
    ((typeof BIZ !== "undefined" && BIZ && BIZ[s.code])
      ? `，主要經營業務：${esc(BIZ[s.code])}`
      : (conceptsOf.length ? `，主要業務涵蓋${[...new Set(conceptsOf)].slice(0,3).join("、")}` : "")) +
    (prof.chairman ? `；董事長 ${esc(prof.chairman)}` : "") +
    (prof.capital ? `，實收資本額約 ${fmt(+prof.capital/1e8,1)} 億元` : "") +
    (mcap ? `，目前市值約 ${fmtInt(mcap)} 億元` : "") +
    (peers.length ? `，同產業共有 ${peers.length + 1} 家上市櫃公司可比較` : "") +
    `。產品營收占比與主要客戶將由法說會/年報資料補上，補齊前不推估。`;
  const ops = `最近一個月（${revMonth}）營收年增 ${isNum(revLast && revLast[1]) ? fmt(revLast[1]) + "%" : "—"}` +
    `、月增 ${isNum(revLast && revLast[2]) ? fmt(revLast[2]) + "%" : "—"}` +
    `、累計年增 ${isNum(revLast && revLast[3]) ? fmt(revLast[3]) + "%" : "—"}；` +
    `最新單季 EPS ${isNum(last(e.eps)) ? fmt(last(e.eps)) + " 元" : "—"}，` +
    `毛利率 ${isNum(last(e.gm)) ? fmt(last(e.gm)) + "%" : "—"}、營業利益率 ${isNum(last(e.om)) ? fmt(last(e.om)) + "%" : "—"}、淨利率 ${isNum(last(e.nm)) ? fmt(last(e.nm)) + "%" : "—"}，` +
    `ROE（年化）${isNum(last(e.roe)) ? fmt(last(e.roe)) + "%" : "—"}。` +
    (isNum(ocfL) ? `最新單季營業現金流 ${fmt(ocfL)} 億元，${ocfL > 0 ? "賺的錢有實際進帳" : "現金是流出的，要留意"}；` : "") +
    (isNum(debtL) ? `負債比 ${fmt(debtL)}%${debtL < 50 ? "，借錢比例不高" : "，借錢比例偏高"}，流動比 ${isNum(currL) ? fmt(currL) + " 倍" : "—"}${isNum(currL) ? (currL >= 1.5 ? "，短期還款沒壓力" : currL >= 1 ? "，短期還款剛好夠" : "，短期還款壓力較大") : ""}。` : "") +
    (() => {
      const yoy = (a) => {
        if (!a || a.length < 5) return null;
        const cur = a[a.length-1], ly = a[a.length-5];
        return isNum(cur) && isNum(ly) ? [cur, ly] : null;
      };
      const parts = [];
      const epsY = yoy(e.eps), gmY = yoy(e.gm), ocfY = yoy(e.ocf);
      if (epsY) parts.push(`單季 EPS 今年 ${fmt(epsY[0])} 元、去年同季 ${fmt(epsY[1])} 元（${epsY[0] >= epsY[1] ? "多賺" : "少賺"} ${fmt(Math.abs(epsY[0]-epsY[1]))} 元）`);
      if (gmY) parts.push(`毛利率今年 ${fmt(gmY[0])}%、去年同季 ${fmt(gmY[1])}%（${gmY[0] >= gmY[1] ? "上升" : "下降"} ${fmt(Math.abs(gmY[0]-gmY[1]))} 個百分點）`);
      if (ocfY) parts.push(`營業現金流今年 ${fmt(ocfY[0])} 億、去年同季 ${fmt(ocfY[1])} 億`);
      return parts.length ? `跟去年比：${parts.join("；")}。` : "";
    })();
  const clRatioLatest = (() => {
    const r = anaClRatio(e).values;
    for (let i = r.length - 1; i >= 0; i--) if (isNum(r[i])) return r[i];
    return null;
  })();
  const future = (isNum(clL) ? `合約負債 ${fmt(clL)} 億元（客戶先付的錢，之後要交貨認列營收）` +
      (isNum(clRatioLatest) ? `，佔最新單季營收 ${fmt(clRatioLatest)}%` : "") +
      (isNum(clP) && clP ? `，較上一季${clL >= clP ? "增加" : "減少"} ${fmt(Math.abs(clL / clP - 1) * 100)}%，${clL >= clP ? "在手訂單有在累積" : "在手訂單在消化、補單要觀察"}` : "") + "；" : "") +
    (isNum(s.rev3mAvg) && isNum(s.rev12mAvg) && s.rev12mAvg
      ? `近3月平均營收比近12月平均${s.rev3mAvg >= s.rev12mAvg ? "高" : "低"} ${fmt(Math.abs(s.rev3mAvg / s.rev12mAvg - 1) * 100)}%，營收動能${s.rev3mAvg >= s.rev12mAvg ? "在往上" : "在放緩"}；` : "") +
    (isNum(last(e.icf)) ? `最新單季投資現金流 ${fmt(last(e.icf))} 億元${last(e.icf) < 0 ? "，有在花錢擴產/投資" : "，投資部位在回收現金"}。` : "") +
    (() => {
      const evs = irEventsOf(s.code).filter(x => x.summary);
      const latest = evs.length ? evs[evs.length - 1] : null;
      return latest
        ? `最近一場法說會（${latest.date}）擇要：${esc(latest.summary)}詳細展望見下方「法說會」簡報。`
        : `公司展望與擴產計畫將由法說會資料逐步補上。`;
    })();
  const chip = `主力${isNum(s.brokerMainNet) ? (s.brokerMainNet >= 0 ? "買超 " : "賣超 ") + fmtInt(Math.abs(s.brokerMainNet)) + " 張" : "—"}，` +
    `外資${isNum(s.foreignNet) ? (s.foreignNet >= 0 ? "買超 " : "賣超 ") + fmtInt(Math.abs(s.foreignNet)) + " 張" : "—"}，` +
    `投信${isNum(s.trustNet) ? (s.trustNet >= 0 ? "買超 " : "賣超 ") + fmtInt(Math.abs(s.trustNet)) + " 張" : "—"}；` +
    `買賣家數差 ${isNum(s.brokerBuySellDiff) ? fmtInt(s.brokerBuySellDiff) + " 間（" + (s.brokerBuySellDiff < 0 ? "籌碼集中" : "籌碼分散") + "）" : "—"}。` +
    `外資持股 ${isNum(s.foreignHoldingRatio) ? fmt(s.foreignHoldingRatio) + "%" : "—"}` +
    (isNum(holdChangeOf(s, "foreign").v) ? `（較${holdChangeOf(s, "foreign").label}${holdChangeOf(s, "foreign").v >= 0 ? "增加" : "減少"} ${fmt(Math.abs(holdChangeOf(s, "foreign").v))} 個百分點）` : "") +
    `，400張大戶持股 ${isNum(s.bigHolder400Ratio) ? fmt(s.bigHolder400Ratio) + "%" : "—"}` +
    (isNum(holdChangeOf(s, "big400").v) ? `（較${holdChangeOf(s, "big400").label}${holdChangeOf(s, "big400").v >= 0 ? "增加" : "減少"} ${fmt(Math.abs(holdChangeOf(s, "big400").v))} 個百分點）` : "") +
    `；融資${isNum(s.marginChange) ? (s.marginChange > 0 ? "增加 " : s.marginChange < 0 ? "減少 " : "持平 ") + fmtInt(Math.abs(s.marginChange)) + " 張" : "—"}` +
    (isNum(s.sblNet) ? `，借券賣出${s.sblNet > 0 ? "增加" : s.sblNet < 0 ? "回補" : "持平"} ${fmtInt(Math.abs(s.sblNet))} 張` : "") + "。" +
    instAvgCostTxt(s, e, 20) + overnightNote(s);
  const tech = `股價 ${isNum(s.close) ? fmt(s.close) + " 元" : "—"}，站在 ${maVals.length} 條平均線中的 ${aboveMa} 條上面，` +
    `${aboveMa >= 4 ? "短中長期方向一致偏多" : aboveMa >= 3 ? "方向偏多但還不整齊" : "還沒真正轉強，要再等等"}；` +
    `RSI ${isNum(s.rsi) ? fmt(s.rsi, 0) : "—"}${isNum(s.rsi) ? (s.rsi > 80 ? "，短線漲太快容易回檔" : s.rsi < 30 ? "，短線跌深" : "，不算過熱也不算超跌") : ""}` +
    (isNum(s.volumeRatio) ? `，量比 ${fmt(s.volumeRatio)} 倍${s.volumeRatio > 1.5 ? "，今天量明顯放大" : ""}` : "") +
    (isNum(s.ma20) ? `；月線在 ${fmt(s.ma20, 1)} 元，守住月線是短線多空分界` : "") + "。";
  const peMed = med(peers, "pe"), gmMed = med(peers, "grossMargin");
  const val = `本益比 ${isNum(s.pe) ? fmt(s.pe, 1) + " 倍" : "—"}` +
    (isNum(peMed) ? `（同業中位數 ${fmt(peMed, 1)} 倍，${isNum(s.pe) && s.pe < peMed ? "比同業便宜" : "比同業貴"}）` : "") +
    `，股價淨值比 ${isNum(s.pb) ? fmt(s.pb) + " 倍" : "—"}，殖利率 ${isNum(s.dividendYield) ? fmt(s.dividendYield) + "%" : "—"}` +
    (isNum(gmMed) ? `；毛利率同業中位數 ${fmt(gmMed)}%，這家${isNum(last(e.gm)) && last(e.gm) >= gmMed ? "在同業之上" : "在同業之下"}` : "") + "。";
  const peerRows = peers.filter(x => isNum(x.turnoverValue))
    .sort((a, b) => b.turnoverValue - a.turnoverValue).slice(0, 6)
    .map(x => `<tr><td>${esc(x.code)} ${esc(x.name)}</td><td>${isNum(x.close) ? fmt(x.close) : "—"}</td>` +
      `<td>${isNum(x.pe) ? fmt(x.pe, 1) : "—"}</td><td>${isNum(x.grossMargin) ? fmt(x.grossMargin) + "%" : "—"}</td>` +
      `<td>${isNum(x.revenueMonthYoY) ? fmt(x.revenueMonthYoY) + "%" : "—"}</td>` +
      `<td>${isNum(x.revenueMonthMoM) ? fmt(x.revenueMonthMoM) + "%" : "—"}</td>` +
      `<td>${isNum(x.revenueCumYoY) ? fmt(x.revenueCumYoY) + "%" : "—"}</td>` +
      `<td>${isNum(x.dividendYield) ? fmt(x.dividendYield) + "%" : "—"}</td>` +
      `<td class="${cls(instTotal(x))}">${isNum(instTotal(x)) ? signed(instTotal(x),0) : "—"}</td></tr>`).join("");
  const peerTable = peerRows
    ? `<div class="fin-box"><h4>${esc(s.name)}（${s.code}）同業比較（${esc(peerBasisLabel(s))}，依成交值）</h4>` +
      `<div class="peer-table-wrap"><table class="peer-table"><thead><tr><th>公司</th><th>股價</th><th>本益比</th><th>毛利率</th><th>月營收年增</th><th>營收月增</th><th>營收累計年增</th><th>殖利率</th><th>法人買賣超近五日（張）</th></tr></thead>` +
      `<tbody><tr class="peer-self"><td>${esc(s.code)} ${esc(s.name)}</td><td>${isNum(s.close) ? fmt(s.close) : "—"}</td>` +
      `<td>${isNum(s.pe) ? fmt(s.pe, 1) : "—"}</td><td>${isNum(last(e.gm)) ? fmt(last(e.gm)) + "%" : "—"}</td>` +
      `<td>${isNum(s.revenueMonthYoY) ? fmt(s.revenueMonthYoY) + "%" : "—"}</td>` +
      `<td>${isNum(s.revenueMonthMoM) ? fmt(s.revenueMonthMoM) + "%" : "—"}</td>` +
      `<td>${isNum(s.revenueCumYoY) ? fmt(s.revenueCumYoY) + "%" : "—"}</td>` +
      `<td>${isNum(s.dividendYield) ? fmt(s.dividendYield) + "%" : "—"}</td>` +
      `<td class="${cls(instTotal(s))}">${isNum(instTotal(s)) ? signed(instTotal(s),0) : "—"}</td></tr>${peerRows}</tbody></table></div></div>`
    : "";
  /* 各段配對應圖表（Chia 2026-12-22：分析都要搭配圖表）：
     簡介配同業市值、營運配月營收/EPS、未來配合約負債、籌碼配法人買賣超、
     技術配K線、估值配本益比走勢；缺資料的圖不畫、不編造。 */
  const pctF = v => fmt(v) + "%", yiF = v => fmt(v) + " 億";
  const qLb = ((typeof FIN !== "undefined" && FIN && FIN.quarters) || []).slice(-12);
  const anaChart = (title, labels, series, note) =>
    labels.length && series.some(s2 => s2.values.some(isNum))
      ? finChart({title, labels, series, note, height: 205}) : "";
  const peerMcap = [s, ...peers]
    .map(x => ({x, v: isNum(x.close) && isNum(x.sharesOutstanding)
      ? Math.round(x.close * x.sharesOutstanding / 1e5) : null}))
    .filter(o => isNum(o.v)).sort((a, b) => b.v - a.v).slice(0, 7);
  const introChart = peerMcap.length >= 2 ? anaChart(
    `圖：${esc(s.name)}（${s.code}）市值與同業比較（億元）`,
    peerMcap.map(o => o.x.name),
    [{name: "市值（億）", color: "#38bdf8", type: "bar",
      values: peerMcap.map(o => o.v),
      colors: peerMcap.map(o => o.x.code === s.code ? "#f59e0b" : "#38bdf8"),
      fmt: v => fmtInt(v) + " 億"}],
    `同產業市值前幾名，橘色是${esc(s.name)}，目前約 ${isNum(mcap) ? fmtInt(mcap) : "—"} 億元，市值越大在同業份量越重。`) : "";
  const revChart = anaRevChart(s, e, "full");
  const epsChart = anaQyChart({key: `full:${s.code}:eps`,
    quarters: (typeof FIN !== "undefined" && FIN && FIN.quarters) || [],
    title: m => `圖：${esc(s.name)}（${s.code}）${m === "y" ? "年" : "單季"} EPS（${m === "y" ? "近6年" : "近3年12季"}，元）`,
    series: [{name: "EPS", color: "#f59e0b", type: "bar", colorBySign: true,
      values: e.eps, fmt: v => fmt(v) + " 元", how: "sum"}],
    note: m => m === "y"
      ? "每一根柱子是一年賺的錢（各季加總，紅正綠負；未滿四季標示前幾季）；柱子逐年變高時獲利在成長，變矮或轉綠時獲利在退步。"
      : "每一根柱子是一季賺的錢（紅正綠負）；柱子逐季變高時獲利在成長，變矮或轉綠時獲利在退步。"});
  const ratesChart = anaQyChart({key: `full:${s.code}:rates`,
    quarters: (typeof FIN !== "undefined" && FIN && FIN.quarters) || [],
    title: m => `圖：${esc(s.name)}（${s.code}）三率走勢（${m === "y" ? "近6年平均" : "近3年12季"}，%）`,
    series: [
      {name: "毛利率", color: "#38bdf8", type: "line", values: e.gm, fmt: pctF, how: "avg"},
      {name: "營業利益率", color: "#f59e0b", type: "line", values: e.om, fmt: pctF, how: "avg"},
      {name: "淨利率", color: "#34d399", type: "line", values: e.nm, fmt: pctF, how: "avg"}],
    note: m => (m === "y" ? "年三率為該年各季平均；" : "") +
      "三條線一起往上時，代表不只賣得多、賺的比例也在變好；一起往下時則相反，毛利率先掉通常是價格或成本先出問題。"});
  const roeChart = anaQyChart({key: `full:${s.code}:roe`,
    quarters: (typeof FIN !== "undefined" && FIN && FIN.quarters) || [],
    title: m => `圖：${esc(s.name)}（${s.code}）ROE / ROA（${m === "y" ? "近6年平均" : "近3年12季單季年化"}，%）`,
    series: [
      {name: "ROE", color: "#a78bfa", type: "line", values: e.roe, fmt: pctF, how: "avg"},
      {name: "ROA", color: "#38bdf8", type: "line", values: e.roa, fmt: pctF, how: "avg"}],
    note: m => (m === "y" ? "年為各季平均；" : "") +
      "ROE 是股東的錢賺錢的效率，ROA 是全部資產的效率；維持在高檔時代表用錢的本事不錯，下滑時效率在變差。"});
  const ocfChart = anaQyChart({key: `full:${s.code}:ocf`,
    quarters: (typeof FIN !== "undefined" && FIN && FIN.quarters) || [],
    title: m => `圖：${esc(s.name)}（${s.code}）營業現金流（${m === "y" ? "近6年" : "近3年12季"}，億元）`,
    series: [{name: "營業現金流", color: "#38bdf8", type: "bar", colorBySign: true,
      values: e.ocf, fmt: yiF, how: "sum"}],
    note: m => (m === "y" ? "年為各季加總（未滿四季標示前幾季）；" : "") +
      "紅柱是本業現金淨流入、綠柱是淨流出；賺錢又收得到現金時獲利品質比較扎實，連續綠柱時要留意。"});
  const debtChart = anaQyChart({key: `full:${s.code}:debt`,
    quarters: (typeof FIN !== "undefined" && FIN && FIN.quarters) || [],
    title: m => `圖：${esc(s.name)}（${s.code}）財務體質（${m === "y" ? "近6年年末" : "近3年12季季末"}）`,
    series: [
      {name: "負債比%", color: "#e11d48", type: "line", values: e.debtR, fmt: pctF, how: "last"},
      {name: "流動比（倍）", color: "#38bdf8", type: "line", axis: 1,
       values: e.currR, fmt: v => fmt(v) + " 倍", how: "last"}],
    note: "紅線負債比越低借錢越少；藍線流動比（右軸）1.5 倍以上，短期還款比較沒壓力。"});
  const yoyOf = a => {
    if (!a || a.length < 5) return null;
    const cur = a[a.length - 1], ly = a[a.length - 5];
    return isNum(cur) && isNum(ly) ? cur - ly : null;
  };
  /* EPS（元）／毛利率（pp）／營業現金流（億）三種單位不放同一刻度
     硬比長短：拆三張各用各的刻度，數字與內文同一組增減；缺資料不畫。 */
  const yoyPair = a => {
    if (!a || a.length < 5) return null;
    const cur = a[a.length - 1], ly = a[a.length - 5];
    return isNum(cur) && isNum(ly) ? [ly, cur] : null;
  };
  const yoyVertical = (title, a, unit, note) => {
    const pr = yoyPair(a);
    if (!pr) return "";
    const d = pr[1] - pr[0];
    return finChart({title, labels: ["去年同季", "今年同季"], height: 205,
      series: [{name: unit, color: "#38bdf8", type: "bar", values: pr,
        colors: ["#64748b", d >= 0 ? "#e11d48" : "#16a34a"],
        fmt: v => fmt(v) + " " + unit}],
      note: `灰柱去年同季 ${fmt(pr[0])} ${unit}、${d >= 0 ? "紅" : "綠"}柱今年同季 ${fmt(pr[1])} ${unit}，增減 ${signed(d)} ${unit}。` + note});
  };
  /* 跟去年比也全部近3年季、點年近6年（Chia 2026-12-22 18:07 截圖宇隆
     三張只有去年/今年兩根柱，18:09「全部改成近三年（季），如果點選年
     會顯示近六年」）：三張都改完整序列直柱+季/年切換，圖說保留最新
     一季跟去年同季的增減數字；歷史不足才退回兩根柱。 */
  const yoySeriesChart = (key, name, a, unit, how, color, read) => {
    const pr = yoyPair(a);
    const d = pr ? pr[1] - pr[0] : null;
    const chart = anaQyChart({key: `full:${s.code}:${key}`,
      quarters: (typeof FIN !== "undefined" && FIN && FIN.quarters) || [],
      title: m => `圖：${esc(s.name)}（${s.code}）${name}跟去年比（${m === "y" ? "近6年" : "近3年12季"}，${unit}）`,
      series: [{name, color, type: "bar", colorBySign: how === "sum",
        values: a, fmt: v => fmt(v) + " " + unit, how}],
      note: m => (pr
        ? `最新一季 ${fmt(pr[1])} ${unit}、去年同季 ${fmt(pr[0])} ${unit}，增減 ${signed(d)} ${unit}。`
        : "") +
        (m === "y" ? (how === "sum" ? "年為各季加總（未滿四季標示前幾季）；" : "年為各季平均；") : "") +
        read});
    return chart || yoyVertical(
      `圖：${esc(s.name)}（${s.code}）${name}跟去年同季比（${unit}）`, a, unit, read);
  };
  const yoyChart =
    yoySeriesChart("yoy-eps", "單季 EPS", e.eps, "元", "sum", "#f59e0b",
      "每一根柱子是一季賺的錢（紅正綠負），跟去年同一季的柱子比，高是多賺、矮是少賺。") +
    yoySeriesChart("yoy-gm", "毛利率", e.gm, "%", "avg", "#38bdf8",
      "每一根柱子是一季毛利率，跟去年同一季比，高是上升、矮是下降，增減單位是百分點。") +
    yoySeriesChart("yoy-ocf", "營業現金流", e.ocf, "億", "sum", "#34d399",
      "紅柱現金淨流入、綠柱淨流出，跟去年同一季比高是多收現金、矮是少收；跟 EPS 一起看，才知道獲利有沒有變成現金。");
  const clRatio = anaClRatio(e);
  const clChart = anaQyChart({key: `full:${s.code}:cl`,
    quarters: (typeof FIN !== "undefined" && FIN && FIN.quarters) || [],
    title: m => `圖：${esc(s.name)}（${s.code}）合約負債與佔營收比（${m === "y" ? "近6年年末" : "近3年12季季末"}）`,
    series: [{name: "合約負債（億）", color: "#34d399", type: "bar",
      values: e.cl, fmt: yiF, how: "last", extraChange: true},
      {name: "佔營收比%", color: "#f59e0b", type: "line", axis: 1,
       values: clRatio.values, aggYear: clRatio.aggYear, fmt: pctF}],
    note: m => `綠柱合約負債（左軸，億元）是客戶先付的錢；橘線佔營收比（右軸）＝合約負債÷${m === "y" ? "該年" : "該季"}營收，占比越高代表在手訂單相對營收規模越大、之後要交貨認列的營收越多，占比下滑代表訂單在消化。點選看較上${m === "y" ? "年" : "季"}增減。`});
  const icfChart = anaQyChart({key: `full:${s.code}:icf`,
    quarters: (typeof FIN !== "undefined" && FIN && FIN.quarters) || [],
    title: m => `圖：${esc(s.name)}（${s.code}）投資現金流（${m === "y" ? "近6年" : "近3年12季"}，億元）`,
    series: [{name: "投資現金流", color: "#38bdf8", type: "bar", colorBySign: true,
      values: e.icf, fmt: yiF, how: "sum"}],
    note: m => (m === "y" ? "年為各季加總（未滿四季標示前幾季）；" : "") +
      "負值（綠柱）代表花錢擴產/投資；持續大額流出要看之後營收有沒有跟上。"});
  const momChart = anaLongShortRev(s, e, 205, anaVertical(
    `圖：${esc(s.name)}（${s.code}）營收動能（平均月營收，億元）`, [
      {label: "近3月平均", value: isNum(s.rev3mAvg) ? s.rev3mAvg / 1e5 : null,
       text: isNum(s.rev3mAvg) ? fmt(s.rev3mAvg / 1e5) + " 億" : "", color: "#38bdf8"},
      {label: "近12月平均", value: isNum(s.rev12mAvg) ? s.rev12mAvg / 1e5 : null,
       text: isNum(s.rev12mAvg) ? fmt(s.rev12mAvg / 1e5) + " 億" : "", color: "#f59e0b"}],
    (isNum(s.rev3mAvg) && isNum(s.rev12mAvg) && s.rev12mAvg
      ? `目前近3月平均比近12月平均${s.rev3mAvg >= s.rev12mAvg ? "高" : "低"} ${fmt(Math.abs(s.rev3mAvg / s.rev12mAvg - 1) * 100)}%，營收動能${s.rev3mAvg >= s.rev12mAvg ? "在往上" : "在放緩"}。`
      : "") +
    "讀法：近3月平均高於近12月平均，代表最近營收跑得比過去一年快；低於則代表動能在放緩。",
    v => fmt(v) + " 億"));
  const holdChart = anaHoldingsTable(s, anaBars(`圖：${esc(s.name)}（${s.code}）持股結構（%）`, [
    {label: "外資持股", value: isNum(s.foreignHoldingRatio) ? s.foreignHoldingRatio : null,
     text: isNum(s.foreignHoldingRatio) ? fmt(s.foreignHoldingRatio) + "%" : "",
     color: "#38bdf8"},
    {label: "400張大戶", value: isNum(s.bigHolder400Ratio) ? s.bigHolder400Ratio : null,
     text: isNum(s.bigHolder400Ratio) ? fmt(s.bigHolder400Ratio) + "%" : "",
     color: "#f59e0b"}],
    "外資與 400 張以上大戶各持有多少比例；大戶占比越高，籌碼越集中在大戶手上。",
    {positive: true}));
  const marginChart = anaBars(`圖：${esc(s.name)}（${s.code}）融資與借券增減（張）`, [
    {label: "融資增減", value: isNum(s.marginChange) ? s.marginChange : null,
     text: isNum(s.marginChange) ? signed(s.marginChange, 0) + " 張" : ""},
    {label: "借券賣出增減", value: isNum(s.sblNet) ? s.sblNet : null,
     text: isNum(s.sblNet) ? signed(s.sblNet, 0) + " 張" : ""}],
    "融資紅柱是散戶借錢買進變多、綠柱是部位退場；借券賣出增加代表有人先借股票來賣，留意賣壓。");
  const accChart = Array.isArray(s.accBuy) && s.accBuy.length
    ? anaBars(`圖：${esc(s.name)}（${s.code}）囤貨分點已囤貨（張）`,
        s.accBuy.map(x => ({label: x.n, value: isNum(x.net) ? x.net : null,
          text: isNum(x.net) ? fmtInt(x.net) + " 張・" + fmtInt(x.days) + "日" +
            (accAvgText(s, x) ? "・" + accAvgText(s, x) : "") : "", color: "#34d399"})),
        "同一分點連續多天買超累積的張數；估算均價（以每日收盤加權，非實際成交均價）。分點不等於單一主力，轉賣超時要留意。",
        {positive: true}) : "";
  const odChart = Array.isArray(s.odBuy) && s.odBuy.length
    ? anaBars(`圖：${esc(s.name)}（${s.code}）隔日沖分點買超（張）`,
        s.odBuy.map(x => ({label: x.n, value: isNum(x.net) ? x.net : null,
          text: isNum(x.net) ? fmtInt(x.net) + " 張" : "", color: "#e11d48"})),
        "已知隔日沖分點今日買超張數（市場慣稱、無官方名單）；占比越高，隔天賣壓越要留意。",
        {positive: true}) : "";
  const effInst = effectiveInstSeries(s, e);
  const instDays = Math.min(20, effInst.rows.length);
  const chipChart = instDays >= 2 ? anaChart(
    `圖：${esc(s.name)}（${s.code}）法人每日買賣超（近${instDays}日，張）`,
    effInst.dates.slice(-instDays).map(d => d.slice(5)),
    ["外資", "投信", "自營商"].map((nm, k) => ({
      name: nm, color: ["#e11d48", "#f59e0b", "#38bdf8"][k], type: "bar",
      values: effInst.rows.slice(-instDays).map(r => r ? r[k] : null),
      fmt: v => fmtInt(v) + " 張"})),
    "柱在零軸上方是買超、下方是賣超；同一法人連續多天同方向時，籌碼方向比較明確。") : "";
  const techChart = digestKlineGeom(s.code)
    ? `<div class="fin-box" data-digest-kline="${esc(s.code)}"><h4>圖：${esc(s.name)}（${s.code}）K線圖（近66個交易日）</h4>` +
      `${digestMaLegendHtml(s.code)}${digestRsiHtml(s.code)}` +
      `<div class="chart-info digest-kline-info">${digestKlineInfoHtml(s.code)}</div>` +
      `${digestKlineSvg(s.code)}<p class="hint">紅漲綠跌，含均線、成交量與 RSI；滑鼠移動或點選看當天，雙指/滾輪可縮放。</p></div>`
    : "";
  let valChart = anaPeChart(s, "full", 205,
    "跟自己過去比：本益比在低檔相對便宜、在高檔相對昂貴，要搭配獲利成長一起看。");
  if (!valChart) {
    const peerPe = [s, ...peers].filter(x => isNum(x.pe))
      .sort((a, b) => a.pe - b.pe).slice(0, 7);
    if (peerPe.length >= 2) valChart = anaChart(
      `圖：${esc(s.name)}（${s.code}）本益比與同業比較（倍）`,
      peerPe.map(x => x.name),
      [{name: "本益比", color: "#a78bfa", type: "bar",
        values: peerPe.map(x => x.pe),
        colors: peerPe.map(x => x.code === s.code ? "#f59e0b" : "#a78bfa"),
        fmt: v => fmt(v, 1) + " 倍"}],
      `同業本益比由低到高，橘色是${esc(s.name)}，目前 ${isNum(s.pe) ? fmt(s.pe, 1) : "—"} 倍，同業中位數 ${isNum(peMed) ? fmt(peMed, 1) : "—"} 倍。`);
  }
  const peerGm = [s, ...peers]
    .map(x => ({x, v: x.code === s.code ? last(e.gm) : x.grossMargin}))
    .filter(o => isNum(o.v)).sort((a, b) => b.v - a.v).slice(0, 7);
  const gmPeerChart = peerGm.length >= 2 ? anaChart(
    `圖：${esc(s.name)}（${s.code}）毛利率與同業比較（%）`,
    peerGm.map(o => o.x.name),
    [{name: "毛利率", color: "#38bdf8", type: "bar",
      values: peerGm.map(o => o.v),
      colors: peerGm.map(o => o.x.code === s.code ? "#f59e0b" : "#38bdf8"),
      fmt: pctF}],
    `同業毛利率由高到低，橘色是${esc(s.name)}，目前 ${isNum(last(e.gm)) ? fmt(last(e.gm)) : "—"}%，同業中位數 ${isNum(gmMed) ? fmt(gmMed) : "—"}%。`) : "";
  /* 估值段講殖利率也要接配息圖（ek 後掃到漏處）：近6年配息圖+表，
     歷年資料未載入/全缺時退回殖利率/近一年配息橫條（比照阿嘉式文章），
     兩者都無數字時 anaBars 回空字串、不留空白圖。 */
  const divChart = anaDividend8y(s, anaYieldDividendFallback(s));
  const maChart = anaBars(`圖：${esc(s.name)}（${s.code}）股價 vs 月線（元）`, [
    {label: "股價", value: isNum(s.close) ? s.close : null,
     text: isNum(s.close) ? fmt(s.close) + " 元" : "", color: "#f59e0b"},
    {label: "月線 MA20", value: isNum(s.ma20) ? s.ma20 : null,
     text: isNum(s.ma20) ? fmt(s.ma20, 1) + " 元" : "", color: "#38bdf8"}],
    "股價在月線之上，短線多方占上風；跌破月線，短線先轉保守看待。",
    {positive: true});
  /* 講一段、一個圖表：每個提到的指標都接自己的圖（Chia 2026-12-22
     「有些沒有圖表比如毛利率合約負債等等」）：營收→營收圖、EPS→EPS圖、
     三率→三率圖、ROE→ROE圖、現金流/負債比/跟去年比、合約負債/營收動能/
     投資現金流、持股結構/融資借券/囤貨隔日沖、同業毛利率，逐段交錯。 */
  const splitAt = (body, needles) => {
    const t2 = String(body || "");
    let best = -1;
    for (const n of (Array.isArray(needles) ? needles : [needles])) {
      const i = t2.indexOf(n);
      if (i >= 0 && (best < 0 || i < best)) best = i;
    }
    return best < 0 ? [t2, ""]
      : [t2.slice(0, best).replace(/[；。]$/, "。"), t2.slice(best)];
  };
  const [introA, introB] = anaSplitBefore(intro, "產品營收占比");
  const [opsA, opsR1] = splitAt(ops, "最新單季 EPS");
  const [opsEps, opsR2] = splitAt(opsR1, "毛利率");
  const [opsRates, opsR3] = splitAt(opsR2, "ROE");
  const [opsRoe, opsR4] = splitAt(opsR3,
    ["最新單季營業現金流", "負債比", "跟去年比"]);
  const [opsOcf, opsR5] = splitAt(opsR4, ["負債比", "跟去年比"]);
  const [opsDebt, opsYoy] = splitAt(opsR5, "跟去年比");
  const [futureCl, futureR1] = splitAt(future,
    ["近3月平均營收", "最新單季投資現金流", "最近一場法說會", "公司展望與擴產計畫"]);
  const [futureMom, futureR2] = splitAt(futureR1,
    ["最新單季投資現金流", "最近一場法說會", "公司展望與擴產計畫"]);
  const [futureIcf, futureB] = splitAt(futureR2,
    ["最近一場法說會", "公司展望與擴產計畫"]);
  const [chipA, chipR1] = splitAt(chip, "外資持股");
  const [chipHold, chipR2] = splitAt(chipR1, ["融資", "近20日法人囤貨"]);
  const [chipMargin, chipRest] = splitAt(chipR2, "近20日法人囤貨");
  const [techA, techB] = anaSplitBefore(tech, "月線在");
  /* 估值拆三段講一段接一圖：本益比/淨值比→走勢圖、殖利率→近6年配息
     圖+表、毛利率同業→毛利率同業圖。文字與數字不變，只在拆點把
     「，/；」換成「。」（同既有拆法），不重複不漏句；殖利率為「—」
     時配息圖仍顯示歷年配息。 */
  const [valPre, valGm] = anaSplitBefore(val, "毛利率同業中位數");
  const valYi = valPre.indexOf("殖利率");
  const valPe = valYi > 0 ? valPre.slice(0, valYi).replace(/[，；。]$/, "。") : valPre;
  const valYld = valYi > 0 ? valPre.slice(valYi) : "";
  return `<div class="watch-analysis-in-card"><div class="watch-group-title">完整分析</div>` +
    `<div class="watch-analysis-grid">${secMix("公司簡介", introA, introChart, introB)}` +
    `${secMix("最近營運", opsA, revChart, opsEps, epsChart, opsRates, ratesChart,
      opsRoe, roeChart, opsOcf, ocfChart, opsDebt, debtChart, opsYoy, yoyChart)}` +
    `${secMix("未來發展", futureCl, clChart, futureMom, momChart,
      futureIcf, icfChart, futureB)}` +
    `${secMix("籌碼面", chipA, chipChart, chipHold, holdChart,
      chipMargin, marginChart, chipRest, accChart + odChart)}` +
    `${secMix("技術面", techA, techChart, techB, maChart)}` +
    `${secMix("估值", valPe, valChart, valYld, divChart, valGm, gmPeerChart)}</div>` +
    peerTable +
    `<p class="hint">依公開資料規則生成，僅供研究參考，非投資買賣建議。</p></div>`;
}

function renderDetailFin(s) {
  const box = $("#detail-fin"); if (!box) return;
  FIN_VIEW.stock = s;
  if (isEtfStock(s)) { box.innerHTML = renderEtfReport(s); return; }
  const e = FIN && FIN.stocks && FIN.stocks[s.code];
  if (!e) {
    box.innerHTML = `<p class="hint">財務圖表資料回補中，每日自動更新。</p>`;
    return;
  }
  const qAll = FIN.quarters || [], months = FIN.months || [];
  const pct = v => fmt(v) + "%", yi = v => fmt(v) + " 億";
  const yearly = FIN_VIEW.mode === "y";
  // 季：近三年共 12 季；年：彙總成年
  const pick = (values, how) => yearly
    ? finAggYear(qAll, values, how)
    : {labels: qAll.slice(-12), values: values.slice(-12)};
  const pickExtra = (values, how) => {
    if (!yearly) return finChangeExtra(values, "上季").slice(-12);
    return finChangeExtra(finAggYear(qAll, values, how).values, "上年");
  };
  const per = yearly ? "年" : "單季";
  let html = renderFullReport(s, e) + renderArticle(s, e) +
    `<div class="fin-toggle"><span>財報顯示</span>` +
    `<button type="button" data-fin-mode="q" class="${yearly ? "" : "on"}">季（近3年12季）</button>` +
    `<button type="button" data-fin-mode="y" class="${yearly ? "on" : ""}">年（近6年）</button>` +
    `</div>`;
  // 股價（月收盤）：KLINE 日資料彙總每月最後交易日收盤，供 EPS/月營收/法人圖共用
  const monthClose = {};
  const dayClose = {};
  if (typeof KLINE !== "undefined" && KLINE && KLINE.dates && KLINE.series) {
    const karr = KLINE.series[s.code] || [];
    KLINE.dates.forEach((d, di) => {
      const c = karr[di] && karr[di][3];
      if (isNum(c)) { monthClose[d.slice(0, 7)] = c; dayClose[d] = c; }
    });
  }
  const pctTxt = v => isNum(v)
    ? `<b class="${cls(v)}">${v >= 0 ? "+" : ""}${fmt(v)}%</b>` : "—";
  const revOfMonths = ms => {
    let tot = 0, any = false;
    ms.forEach(m => {
      const j = months.indexOf(m), v = j >= 0 && e.rev[j] ? e.rev[j][0] : null;
      if (isNum(v)) { tot += v; any = true; }
    });
    return any ? Math.round(tot * 100) / 100 : null;
  };
  const labelRev = lb => {
    const qm = String(lb).match(/(\d{4})Q([1-4])/);
    if (qm) return revOfMonths([1, 2, 3].map(k =>
      `${qm[1]}-${String((+qm[2] - 1) * 3 + k).padStart(2, "0")}`));
    const ym = String(lb).match(/(\d{4})/);
    return ym ? revOfMonths(months.filter(m => m.startsWith(ym[1] + "-"))) : null;
  };
  const qClose = (y, q) => {  // 季末收盤：該季最後一個有資料的月收盤
    for (let m = q * 3; m > q * 3 - 3; m--) {
      const v = monthClose[`${y}-${String(m).padStart(2, "0")}`];
      if (isNum(v)) return v;
    }
    return null;
  };
  const eps = pick(e.eps, "sum");
  const epsPrice = eps.labels.map(lb => {
    const qm = String(lb).match(/(\d{4})Q([1-4])/);
    if (qm) return qClose(+qm[1], +qm[2]);
    const ym = String(lb).match(/(\d{4})/);
    return ym ? qClose(+ym[1], 4) : null;
  });
  const epsPriceExtra = eps.labels.map((lb, i) => {
    const qm = String(lb).match(/(\d{4})Q([1-4])/);
    let prev = null;
    if (qm) { const y = +qm[1], q = +qm[2]; prev = q === 1 ? qClose(y - 1, 4) : qClose(y, q - 1); }
    else { const ym = String(lb).match(/(\d{4})/); if (ym) prev = qClose(+ym[1] - 1, 4); }
    const cur = epsPrice[i];
    const chg = isNum(cur) && isNum(prev) && prev ? (cur / prev - 1) * 100 : null;
    return `股價${yearly ? "年" : "季"}增減 ${pctTxt(chg)}`;
  });
  const epsSeries = [{name: "EPS", color: "#f59e0b", type: "bar", values: eps.values,
              colorBySign: true, fmt: v => fmt(v) + " 元"}];
  if (epsPrice.some(isNum))
    epsSeries.push({name: yearly ? "股價（年末收盤）" : "股價（季末收盤）",
      color: "#a78bfa", type: "line", axis: 2, fmt: v => fmt(v) + " 元",
      values: epsPrice, extra: epsPriceExtra});
  html += finChart({title: `${esc(s.name)}（${s.code}）每股盈餘 EPS VS 股價（${yearly ? "近6年" : "近3年12季單季"}，元）`,
    head: finQyHead("EPS 顯示", yearly),
    labels: eps.labels, series: epsSeries,
    note: yearly ? "年 EPS 為該年各季加總；未滿四季的年度標示前幾季。紫線為年末股價。" : "紫線為季末股價，點選看股價季增減。"});
  // 月營收三圖（近 6 年歷年單月／近3年月營收，不受年/季切換影響）
  const revByMonth = {};
  months.forEach((m, i) => { revByMonth[m] = e.rev[i] || [null, null, null, null]; });
  // 近五年新→舊排序（例：2026、2025、2024、2023、2022）；年份由資料自動推算，
  // 跨年度有新資料時自動往前推一年（例：2027、2026、2025、2024、2023）
  const yearsAsc = [...new Set(months.map(m => m.slice(0, 4)))].sort().slice(-6);
  const years = [...yearsAsc].reverse();
  const yearColors = ["#64748b", "#94a3b8", "#38bdf8", "#a78bfa", "#34d399", "#f59e0b"];
  const yearColor = y => yearColors[yearsAsc.indexOf(y) % 6];
  const revYearHead = `<div class="fin-toggle"><span>顯示年份（點選留下/隱藏）</span>` +
    years.map(y => `<button type="button" data-rev-year="${y}" ` +
      `class="${FIN_VIEW.revHiddenYears.has(y) ? "" : "on"}" ` +
      `style="border-color:${yearColor(y)}">${y}年</button>`).join("") + `</div>`;
  html += finChart({title: `${esc(s.name)}（${s.code}）歷年單月營收（近6年，億元）`, head: revYearHead,
    labels: Array.from({length: 12}, (_, i) => String(i + 1).padStart(2, "0") + "月"),
    series: years.map(y => ({name: y + "年", color: yearColor(y),
      type: "line", fmt: yi,
      values: Array.from({length: 12}, (_, i) => {
        const r = revByMonth[`${y}-${String(i + 1).padStart(2, "0")}`];
        return r ? r[0] : null;
      })}))
      .filter((_, yi2) => !FIN_VIEW.revHiddenYears.has(years[yi2]))});
  html += anaLongShortRev(s, e, 240);
  const lastRev = [...e.rev].reverse().find(r => isNum(r[0])) || [];
  if (!isNum(lastRev[2])) {  // 月增率以營收序列計算（舊快取缺欄位時）
    const i = e.rev.lastIndexOf(lastRev);
    if (i > 0 && isNum(e.rev[i - 1][0]) && e.rev[i - 1][0])
      lastRev[2] = Math.round((lastRev[0] / e.rev[i - 1][0] - 1) * 10000) / 100;
  }
  const lastMonth = months[e.rev.lastIndexOf(lastRev)] || "";
  const head = `<p class="fin-head">${esc(lastMonth)}　年增率 <b class="${cls(lastRev[1])}">${isNum(lastRev[1]) ? fmt(lastRev[1]) + "%" : "—"}</b>` +
    `　月增率 <b class="${cls(lastRev[2])}">${isNum(lastRev[2]) ? fmt(lastRev[2]) + "%" : "—"}</b>` +
    `　累計年增率 <b class="${cls(lastRev[3])}">${isNum(lastRev[3]) ? fmt(lastRev[3]) + "%" : "—"}</b></p>`;
  const showM = months.slice(-36);
  const revOffset = e.rev.length - showM.length;
  const revExtra = showM.map((m, i) => {
    const r = e.rev[revOffset + i] || [];
    let mom = r[2];
    if (!isNum(mom)) {  // 月增減以營收序列計算（舊快取缺欄位時）
      const gi = revOffset + i, prev = gi > 0 ? e.rev[gi - 1][0] : null;
      if (isNum(r[0]) && isNum(prev) && prev)
        mom = Math.round((r[0] / prev - 1) * 10000) / 100;
    }
    let cum = r[3];
    if (!isNum(cum)) {  // 累積營收增減：今年累計 vs 去年同期累計，以營收序列計算
      const gi = revOffset + i, [yy, mm] = m.split("-").map(Number);
      const sumYtd = year => {
        let tot = 0;
        for (let k = 1; k <= mm; k++) {
          const j = months.indexOf(`${year}-${String(k).padStart(2, "0")}`);
          const v = j >= 0 && e.rev[j] ? e.rev[j][0] : null;
          if (!isNum(v)) return null;
          tot += v;
        }
        return tot;
      };
      const cur = sumYtd(yy), prevY = sumYtd(yy - 1);
      if (isNum(cur) && isNum(prevY) && prevY)
        cum = Math.round((cur / prevY - 1) * 10000) / 100;
    }
    return `月增減 ${pctTxt(mom)}<br>年增減 ${pctTxt(r[1])}<br>累積營收增減 ${pctTxt(cum)}`;
  });
  const priceVals = showM.map(m => isNum(monthClose[m]) ? monthClose[m] : null);
  const priceExtra = showM.map((m, i) => {
    const [yy, mm] = m.split("-").map(Number);
    const pm = mm === 1 ? `${yy - 1}-12` : `${yy}-${String(mm - 1).padStart(2, "0")}`;
    const cur = monthClose[m], prev = monthClose[pm];
    const chg = isNum(cur) && isNum(prev) && prev ? (cur / prev - 1) * 100 : null;
    return `股價月增減 ${pctTxt(chg)}`;
  });
  const revSeries = [
      {name: "月營收（億）", color: "#38bdf8", type: "bar", fmt: yi,
       values: e.rev.slice(-36).map(r => r[0]), extra: revExtra},
      {name: "年增率%", color: "#f59e0b", type: "line", axis: 1, fmt: pct,
       values: e.rev.slice(-36).map(r => r[1])}];
  if (priceVals.some(isNum))
    revSeries.push({name: "股價（月收盤）", color: "#a78bfa", type: "line", axis: 2,
      fmt: v => fmt(v) + " 元", values: priceVals, extra: priceExtra});
  html += finChart({title: `${esc(s.name)}（${s.code}）月營收 VS 年增率 VS 股價（近3年）`, head, xAll: true, toggleKey: "rev",
    labels: showM.map(m => m.slice(2)),
    series: revSeries});
  const gm = pick(e.gm, "avg"), om = pick(e.om, "avg"), nm = pick(e.nm, "avg");
  const ratesHead = `<div class="fin-toggle"><span>三率顯示</span>` +
    `<button type="button" data-fin-mode="q" class="${yearly ? "" : "on"}">季（近3年12季）</button>` +
    `<button type="button" data-fin-mode="y" class="${yearly ? "on" : ""}">年（近6年）</button></div>`;
  html += finChart({title: `${esc(s.name)}（${s.code}）三率 VS 營收（${yearly ? "年，近6年" : "季，近3年12季單季"}）`,
    head: ratesHead, labels: gm.labels, toggleKey: "rates",
    series: [
      {name: yearly ? "年營收" : "季營收", color: "#fbbf24", type: "bar", axis: 1,
       values: gm.labels.map(labelRev), fmt: yi},
      {name: "毛利率", color: "#38bdf8", type: "line", values: gm.values, fmt: pct},
      {name: "營業利益率", color: "#f59e0b", type: "line", values: om.values, fmt: pct},
      {name: "淨利率", color: "#34d399", type: "line", values: nm.values, fmt: pct}],
    note: (yearly ? "年三率為該年各季平均；" : "") +
      `黃柱為${yearly ? "年" : "季"}營收（右軸，億元），三線為三率（左軸，%）；營收由月營收加總。`});
  const roe = pick(e.roe, "avg"), roa = pick(e.roa, "avg");
  const roeHead = `<div class="fin-toggle"><span>ROE/ROA 顯示</span>` +
    `<button type="button" data-fin-mode="q" class="${yearly ? "" : "on"}">季（近3年12季）</button>` +
    `<button type="button" data-fin-mode="y" class="${yearly ? "on" : ""}">年（近6年）</button></div>`;
  html += finChart({title: `${esc(s.name)}（${s.code}）ROE / ROA（${yearly ? "年，近6年平均" : "季，近3年12季單季年化"}，%）`,
    head: roeHead, labels: roe.labels, toggleKey: "roe",
    series: [
      {name: "ROE", color: "#a78bfa", type: "line", values: roe.values, fmt: pct},
      {name: "ROA", color: "#38bdf8", type: "line", values: roa.values, fmt: pct}],
    note: "單季淨利×4 年化 ÷ 期末權益（資產）計算" + (yearly ? "；年為各季平均。" : "。")});
  const pickCf = values => yearly
    ? finAggYear(qAll, values, "sum")
    : {labels: qAll.slice(-12), values: values.slice(-12)};
  const ocfP = pickCf(e.ocf || []), epsP = pickCf(e.eps || []);
  const perShare = v => isNum(v) && isNum(s.sharesOutstanding) && s.sharesOutstanding > 0
    ? v * 1e5 / s.sharesOutstanding : null;
  const ocfPs = ocfP.values.map(perShare);
  html += finChart({title: `${esc(s.name)}（${s.code}）稅後淨利VS營業現金流（${yearly ? "近6年" : "近3年12季"}）`,
    head: finQyHead("現金流顯示", yearly),
    labels: ocfP.labels, toggleKey: "cf",
    series: [
      {name: "每股盈餘", color: "#f59e0b", type: "bar", values: epsP.values,
       fmt: v => fmt(v) + " 元", colorBySign: false},
      {name: "每股營業現金流", color: "#34d399", type: "bar", values: ocfPs,
       fmt: v => fmt(v) + " 元", colorBySign: false}],
    note: "綠柱比橘柱高＝賺的錢有實際進帳；綠柱明顯低於橘柱，要留意獲利品質。"});
  html += `<div class="table-wrap"><table class="astro-table"><thead><tr><th></th>${
    ocfP.labels.map(l => `<th>${esc(l)}</th>`).join("")}</tr></thead><tbody>
    <tr><td>每股盈餘（元）</td>${epsP.values.map(v => `<td>${isNum(v) ? fmt(v) : "—"}</td>`).join("")}</tr>
    <tr><td>每股營業現金流（元）</td>${ocfPs.map(v => `<td>${isNum(v) ? fmt(v) : "—"}</td>`).join("")}</tr>
    </tbody></table></div>`;
  const debtP = pick(e.debtR || [], "last"), currP = pick(e.currR || [], "last");
  html += finChart({title: `${esc(s.name)}（${s.code}）財務體質（${yearly ? "近6年年末" : "近3年12季季末"}）`,
    head: finQyHead("財務體質顯示", yearly),
    labels: debtP.labels, toggleKey: "bs",
    series: [
      {name: "負債比%", color: "#e11d48", type: "line", values: debtP.values, fmt: pct},
      {name: "流動比（倍）", color: "#38bdf8", type: "line", axis: 1, values: currP.values,
       fmt: v => fmt(v) + " 倍"}],
    note: "負債比越低借錢越少；流動比 1.5 倍以上短期還款較沒壓力。"});
  // 本益比/淨值比走勢圖（優分析風格，Chia 2026-12-22）：同產業/全台股中位數、
  // 近期/全部/自訂、橘線走勢、粉紅平均與標準差帶；與分析區共用 anaPeChart。
  html += anaPeChart(s, "detail", 300);
  const perE = PER_HIST && PER_HIST.stocks ? PER_HIST.stocks[s.code] : null;
  // 本益比河流圖：近10年月本益比分五等分帶 × 近四季EPS，黃線月收盤價（本益比×EPS推算）
  if (perE && perE.pe && perE.pe.filter(isNum).length >= 24) {
    const sorted = perE.pe.filter(isNum).slice().sort((a,b) => a-b);
    const q = p => sorted[Math.min(sorted.length-1, Math.floor(p*sorted.length))];
    const edges = [q(0), q(.2), q(.4), q(.6), q(.8), q(.999)];
    const pm = PER_HIST.months;
    const ttmEps = pm.map(m => {
      const qi = qAll.filter(qq => {
        const y = +qq.slice(0,4), n = +qq.slice(-1);
        return `${y}-${String(n*3).padStart(2,"0")}` <= m;
      }).length - 1;
      if (qi < 3) return null;
      const t = e.eps.slice(qi-3, qi+1);
      return t.some(v => !isNum(v)) ? null : t.reduce((a,b) => a+b, 0);
    });
    const stAll = Math.max(0, ttmEps.findIndex(v => isNum(v) && v > 0));
    const st = Math.max(stAll, pm.length - (yearly ? 72 : 36));
    const labels = pm.slice(st).map(m => m.slice(2));
    const bandColors = ["#f59e0b","#34d399","#ec4899","#60a5fa","#84cc16"];
    const bandSeries = [];
    for (let i = 0; i < 5; i++) {
      bandSeries.push({name: `${fmt(edges[i],1)}-${fmt(edges[i+1],1)}倍`,
        color: bandColors[i], type: "area",
        values: ttmEps.slice(st).map(v => isNum(v) && v > 0 ? Math.round(edges[i+1]*v*10)/10 : null),
        lower: ttmEps.slice(st).map(v => isNum(v) && v > 0 ? Math.round(edges[i]*v*10)/10 : null),
        fmt: v => fmt(v) + " 元"});
    }
    bandSeries.push({name: "月收盤價", color: "#fde68a", type: "line",
      values: perE.pe.slice(st).map((pe,i) => isNum(pe) && isNum(ttmEps[st+i])
        ? Math.round(pe*ttmEps[st+i]*10)/10 : null),
      fmt: v => fmt(v) + " 元"});
    const med = q(.5);
    const peersPe = STOCKS.filter(x => x.industry === s.industry && PER_HIST.stocks[x.code])
      .map(x => { const a = PER_HIST.stocks[x.code].pe.filter(isNum);
        return a.length ? a[a.length-1] : null; }).filter(isNum).sort((a,b) => a-b);
    const peerMed = peersPe.length ? peersPe[Math.floor(peersPe.length/2)] : null;
    html += `<div class="pe-band-head">
      <div><span>股價</span><b>${fmt(s.close,1)}（元）</b></div>
      <div><span>本益比</span><b>${isNum(s.pe) ? fmt(s.pe,1) : "—"}（倍）</b></div>
      <div><span>個股本益比中位數</span><b>${fmt(med,1)}（倍）</b></div>
      <div><span>同產業本益比（中位數）</span><b>${isNum(peerMed) ? fmt(peerMed,1) : "—"}（倍）</b></div>
    </div>`;
    html += finChart({title: `${esc(s.name)}（${s.code}）本益比河流圖（PE Band，${yearly ? "近6年" : "近3年"}）`,
      head: finQyHead("河流圖顯示", yearly),
      labels, toggleKey: "peband", series: bandSeries,
      note: `顯示${yearly ? "近6年" : "近3年"}每月；五條色帶是近10年本益比由低到高五等分換算的股價區間；黃線在最下層＝相對便宜，在最上層＝相對昂貴。`});
  }
  const invYearly = FIN_VIEW.invMode === "y";
  const inv = invYearly ? finAggYear(qAll, e.inv, "last")
    : {labels: qAll.slice(-12), values: e.inv.slice(-12)};
  const invExtra = invYearly ? finChangeExtra(inv.values, "上年")
    : finChangeExtra(e.inv, "上季").slice(-12);
  const invHead = `<div class="fin-toggle"><span>存貨顯示</span>` +
    `<button type="button" data-fin-inv="q" class="${invYearly ? "" : "on"}">季（近3年12季）</button>` +
    `<button type="button" data-fin-inv="y" class="${invYearly ? "on" : ""}">年（近6年）</button></div>`;
  // 營收（季：該季三個月加總；年：該年各月加總）與存銷比（存貨 ÷ 營收）
  const invRev = inv.labels.map(labelRev);
  const invRatio = inv.values.map((v, i) =>
    isNum(v) && isNum(invRev[i]) && invRev[i] ? Math.round(v / invRev[i] * 100) / 100 : null);
  const invRatioExtra = invRatio.map(r => isNum(r)
    ? `存貨約可賣 ${fmt(r * (invYearly ? 12 : 3), 1)} 個月` : "");
  html += finChart({title: `${esc(s.name)}（${s.code}）存貨 VS 營收 VS 存銷比（${invYearly ? "近6年" : "近3年12季"}）`,
    head: invHead, labels: inv.labels, toggleKey: "inv",
    series: [
      {name: "存貨", color: "#38bdf8", type: "bar", values: inv.values, fmt: yi,
       extra: invExtra},
      {name: invYearly ? "年營收" : "季營收", color: "#34d399", type: "bar",
       values: invRev, fmt: yi},
      {name: "存銷比", color: "#f59e0b", type: "line", axis: 1,
       values: invRatio, fmt: v => fmt(v) + " 倍", extra: invRatioExtra}],
    note: `存銷比＝存貨÷${invYearly ? "年" : "季"}營收，越高代表存貨相對賣得慢；點選看增減率，缺季顯示空白。`});
  const cl = pick(e.cl, "last");
  const clRatioVals = cl.labels.map((lb, i) => {
    const qn = String(lb).match(/^(\d{4})年（前(\d)季）$/);
    const rv = qn
      ? revOfMonths(months.filter(m => m.startsWith(qn[1] + "-"))
          .slice(0, +qn[2] * 3))
      : labelRev(lb);
    return isNum(cl.values[i]) && rv
      ? Math.round(cl.values[i] / rv * 10000) / 100 : null;
  });
  html += finChart({title: `${esc(s.name)}（${s.code}）合約負債與佔營收比（${yearly ? "近6年年末" : "近3年12季季末"}）`,
    head: finQyHead("合約負債顯示", yearly), labels: cl.labels,
    series: [{name: "合約負債（億）", color: "#34d399", type: "bar", values: cl.values, fmt: yi,
              extra: pickExtra(e.cl, "last")},
             {name: "佔營收比%", color: "#f59e0b", type: "line", axis: 1,
              values: clRatioVals, fmt: pct}],
    note: `綠柱合約負債（左軸，億元），橘線佔營收比（右軸）＝合約負債÷${yearly ? "該年" : "該季"}營收，占比越高在手訂單相對營收規模越大。點選看本${yearly ? "年" : "季"}較上${yearly ? "年" : "季"}增減率；流動＋非流動合約負債，無此科目或回補中顯示空白。`});
  // 法人買賣超：5/10/20/40 天可選，顯示累計買賣超
  const effInst = effectiveInstSeries(s, e);
  const instDates = effInst.dates;
  const days = Math.min(FIN_VIEW.instDays, instDates.length || FIN_VIEW.instDays);
  const instSlice = effInst.rows.slice(-days);
  const cum = [0, 1, 2].map(k =>
    instSlice.reduce((a, r) => a + (r && isNum(r[k]) ? r[k] : 0), 0));
  const instNames = ["外資", "投信", "自營商"];
  const instHead = `<div class="fin-toggle">` +
    [5, 10, 20, 40].map(d =>
      `<button type="button" data-fin-inst="${d}" class="${FIN_VIEW.instDays === d ? "on" : ""}">${d}天</button>`).join("") +
    `</div><p class="fin-head">近${days}日累計買賣超　` +
    instNames.map((nm2, k) =>
      `${nm2} <b class="${cls(cum[k])}">${cum[k] >= 0 ? "+" : ""}${fmtInt(cum[k])} 張</b>`).join("　") +
    `</p>` +
    (() => {
      const list = instAvgCost(s, e, days);
      if (!list) return "";
      return `<p class="fin-head">近${days}日平均囤貨價（估計）　` +
        list.map(x => isNum(x.avg)
          ? `${x.name} <b>${fmt(x.avg)} 元</b>` +
            (isNum(x.vsPct) ? `（現價${x.vsPct >= 0 ? "高於" : "低於"} ${fmt(Math.abs(x.vsPct))}%）` : "")
          : `${x.name} <b>—</b>（累計賣超，不算囤貨）`).join("　") +
        `</p>`;
    })();
  const instDayList = instDates.slice(-days);
  const instPrice = instDayList.map((d, i) => isNum(dayClose[d]) ? dayClose[d]
    : (i === instDayList.length - 1 && isNum(s.close) ? s.close : null));
  const kDates = (typeof KLINE !== "undefined" && KLINE && KLINE.dates) || [];
  const instPriceExtra = instDayList.map(d => {
    const di = kDates.indexOf(d);
    let prev = null;
    for (let j = di - 1; j >= 0; j--) if (isNum(dayClose[kDates[j]])) { prev = dayClose[kDates[j]]; break; }
    const cur = isNum(dayClose[d]) ? dayClose[d]
      : (d === instDayList[instDayList.length - 1] && isNum(s.close) ? s.close : null);
    const chg = isNum(cur) && isNum(prev) && prev ? (cur / prev - 1) * 100 : null;
    return `股價日增減 ${pctTxt(chg)}`;
  });
  const instSeries = instNames.map((nm2, k) => ({
      name: nm2, color: ["#e11d48", "#f59e0b", "#38bdf8"][k], type: "bar",
      fmt: v => fmtInt(v) + " 張",
      values: instSlice.map(r => r ? r[k] : null)}));
  if (instPrice.some(isNum))
    instSeries.push({name: "股價（收盤）", color: "#a78bfa", type: "line", axis: 2, agg: "avg",
      fmt: v => fmt(v) + " 元", values: instPrice, extra: instPriceExtra});
  html += finChart({title: `${esc(s.name)}（${s.code}）法人每日買賣超 VS 股價（近${days}日，張）`, height: 280, head: instHead, period: "day",
    labels: instDayList.map(d => d.slice(5)),
    series: instSeries,
    note: "柱在零軸上方＝買超、下方＝賣超；自營商含自行＋避險。紫線為每日收盤價，點選看股價日增減。外資／投信平均囤貨價以買超日收盤價按買超張數加權估計，非實際成交均價；累計賣超不算囤貨。"});
  const fill = (e.fill || []).slice(-6);
  const fillDone = fill.filter(r => isNum(r[3]));
  const fillAvg = fillDone.length
    ? Math.round(fillDone.reduce((a, r) => a + r[3], 0) / fillDone.length * 10) / 10
    : null;
  // 橫向年度欄位（近6年），列「填權息天數(一年內)(交易天數)」，
  // 未填/無除息留空；不顯示資料來源。
  const fillByYear = {};
  fill.forEach(r => { fillByYear[r[0]] = r; });
  const fillMaxY = fill.length ? Math.max(...fill.map(r => r[0])) : null;
  const fillYears = fillMaxY
    ? Array.from({length: 6}, (_, i) => fillMaxY - 5 + i) : [];
  const fillTable = fill.length
    ? `<div class="table-wrap div-table-wrap"><table class="div-table fill-table">
      <thead><tr><th></th>${fillYears.map(y => `<th>${y}</th>`).join("")}</tr></thead>
      <tbody><tr><td>填權息天數<br>(一年內)(交易天數)</td>${fillYears.map(y => {
        const r = fillByYear[y];
        return `<td>${r && isNum(r[3]) && r[3] <= 250 ? fmtInt(r[3]) : ""}</td>`;
      }).join("")}</tr></tbody></table></div>`
    : "";
  html += finChart({title: `${esc(s.name)}（${s.code}）每年填息天數（近6年，交易日）`,
    labels: fill.map(r => String(r[0])),
    series: [{name: "填息天數", color: "#34d399", type: "bar",
              values: fill.map(r => r[3]),
              fmt: v => fmtInt(v) + " 個交易日"}],
    note: fill.length
      ? `近6年每年最後一次除息統計${fillAvg != null ? `，已填息平均 ${fillAvg} 個交易日` : ""}。`
      : "除息事件回補中。",
    foot: fillTable});
  box.innerHTML = html;
}

/* 股息政策：歷年現金股利（橘）／股票股利（綠）長條圖＋年度表格，
   照 Chia 參考圖；ETF 顯示歷年配息（現金）。不顯示資料來源文字。 */
function dividendMetricsHtml(s) {
  const peers = STOCKS.filter(x => x.code !== s.code && !x.isEtf &&
    s.industry && x.industry === s.industry);
  const median = vals => {
    const v = vals.filter(x => isNum(x) && x > 0).sort((a, b) => a - b);
    return v.length >= 3 ? v[Math.floor(v.length / 2)] : null;
  };
  const indPb = median(peers.map(x => x.pb));
  const indPe = median(peers.map(x => x.pe));
  // 填權息機率（五年）：近5年除息後一年內（250交易日）填息比例；
  // 最近一年尚未滿一年且未填者不列入分母。
  const fill = ((FIN && FIN.stocks && FIN.stocks[s.code] || {}).fill || []).slice(-5);
  const now = Date.now();
  const fillEligible = fill.filter(r => isNum(r[3]) ||
    (r[1] && now - Date.parse(r[1]) > 365 * 864e5));
  const fillProb = fillEligible.length
    ? fillEligible.filter(r => isNum(r[3]) && r[3] <= 250).length /
      fillEligible.length * 100 : null;
  // beta：近250交易日個股日報酬對加權指數日報酬迴歸斜率
  let beta = null;
  try {
    const dates = (KLINE && KLINE.dates) || [];
    const arr = (KLINE && KLINE.series && KLINE.series[s.code]) || [];
    const idx = {};
    ((MARKET && MARKET.taiexSeries) || []).forEach(p => {
      if (p && p.date && isNum(p.close)) idx[p.date] = p.close;
    });
    const pairs = [];
    for (let i = 1; i < dates.length; i++) {
      const c0 = arr[i - 1] && arr[i - 1][3], c1 = arr[i] && arr[i][3];
      const m0 = idx[dates[i - 1]], m1 = idx[dates[i]];
      if (isNum(c0) && isNum(c1) && c0 > 0 && isNum(m0) && isNum(m1) && m0 > 0)
        pairs.push([m1 / m0 - 1, c1 / c0 - 1]);
    }
    const seg = pairs.slice(-250);
    if (seg.length >= 60) {
      const mx = seg.reduce((a, p) => a + p[0], 0) / seg.length;
      const my = seg.reduce((a, p) => a + p[1], 0) / seg.length;
      const cov = seg.reduce((a, p) => a + (p[0] - mx) * (p[1] - my), 0);
      const varx = seg.reduce((a, p) => a + (p[0] - mx) ** 2, 0);
      if (varx > 0) beta = cov / varx;
    }
  } catch (e) { beta = null; }
  const yld = isNum(s.dividendYieldCalc) ? s.dividendYieldCalc : s.dividendYield;
  if (isEtfStock(s)) {
    const mcap = isNum(s.close) && isNum(s.sharesOutstanding) ? s.close * s.sharesOutstanding / 1e5 : null;
    const etfItems = [
      ["最新市價", isNum(s.close) ? fmt(s.close) + " 元" : "—"],
      ["現金殖利率", isNum(yld) ? fmt(yld) + "%" : "—"],
      ["預估淨值", isNum(s.etfNav) ? fmt(s.etfNav) + " 元" : "—"],
      ["折溢價", isNum(s.etfPremium) ? (s.etfPremium >= 0 ? "+" : "") + fmt(s.etfPremium) + "%" : "—"],
      ["規模約", mcap ? fmtInt(mcap) + " 億元" : "—"],
      ["配息頻率", s.dividendFreq ? esc(s.dividendFreq) : "—"],
      ["填息機率(五年)", isNum(fillProb) ? fmt(fillProb, 0) + "%" : "—"],
      ["beta", isNum(beta) ? fmt(beta) : "—"],
    ];
    return `<div class="div-metrics">` + etfItems.map(([k, v]) =>
      `<div class="div-metric"><span>${k}</span><b>${v}</b></div>`).join("") +
      `</div><p class="hint">折溢價為市價相對預估淨值；填息機率為近五年一年內填息比例；beta 為近250交易日對加權指數計算。</p>`;
  }
  const items = [
    ["最新股價", isNum(s.close) ? fmt(s.close) + " 元" : "—"],
    ["現金殖利率", isNum(yld) ? fmt(yld) + "%" : "—"],
    ["最新淨值比", isNum(s.pb) ? fmt(s.pb) + " 倍" : "—"],
    ["同產業淨值比", isNum(indPb) ? fmt(indPb) + " 倍" : "—"],
    ["填權息機率(五年)", isNum(fillProb) ? fmt(fillProb, 0) + "%" : "—"],
    ["最新本益比", isNum(s.pe) ? fmt(s.pe) + " 倍" : "—"],
    ["同產業本益比", isNum(indPe) ? fmt(indPe) + " 倍" : "—"],
    ["個股beta", isNum(beta) ? fmt(beta) : "—"],
  ];
  return `<div class="div-metrics">` + items.map(([k, v]) =>
    `<div class="div-metric"><span>${k}</span><b>${v}</b></div>`).join("") +
    `</div><p class="hint">同產業為同產業中位數；填權息機率為近五年一年內填息比例；beta 為近250交易日對加權指數計算。</p>`;
}
/* ===== 法說會（法人說明會）：MOPS 一覽表漸進補齊，誠實標覆蓋 ===== */
function irEventsOf(code) {
  return (typeof IR !== "undefined" && IR && IR.stocks && IR.stocks[code]) || [];
}
function irCoverageText() {
  if (!IR || !IR.monthsCovered || !IR.monthsCovered.length) return "";
  const past = IR.monthsCovered.filter(m => m <= new Date().toISOString().slice(0, 7));
  return `法說會資料逐步補齊中：目前涵蓋 ${past.length ? past[0] : IR.monthsCovered[0]} 起、${fmtInt(IR.coveredCodes || 0)} 家公司，過去月份每日續補；沒有列出的公司可能是該期間未召開，或尚未補到。`;
}
function renderDetailIr(s) {
  const title = $("#detail-ir-title"), box = $("#detail-ir");
  if (!box) return;
  if (isEtfStock(s)) { if (title) title.hidden = true; box.hidden = true; return; }
  if (title) title.hidden = false;
  box.hidden = false;
  const today = new Date().toLocaleDateString("en-CA", {timeZone: "Asia/Taipei"});
  const evs = irEventsOf(s.code);
  if (!evs.length) {
    box.innerHTML = `<p class="hint">這家公司目前還沒有法說會紀錄。${esc(irCoverageText())}</p>`;
    return;
  }
  const upcoming = evs.filter(x => x.date >= today);
  const past = evs.filter(x => x.date < today).slice().reverse();
  const row = (x, tag) => {
    const links = [];
    if (x.pdf) links.push(`<a href="https://mopsov.twse.com.tw/nas/STR/${esc(x.pdf)}" target="_blank" rel="noopener">簡報（中文）</a>`);
    if (x.pdfEn) links.push(`<a href="https://mopsov.twse.com.tw/nas/STR/${esc(x.pdfEn)}" target="_blank" rel="noopener">簡報（英文）</a>`);
    if (x.video) links.push(`<a href="${esc(x.video)}" target="_blank" rel="noopener">影音</a>`);
    return `<div class="ir-row"><div><b>${esc(x.date)}${x.time ? " " + esc(x.time) : ""}</b>${tag ? ` <span class="ir-tag">${tag}</span>` : ""}` +
      `${x.place ? `・${esc(x.place)}` : ""}</div>` +
      (x.summary ? `<div>${esc(x.summary)}</div>` : "") +
      (links.length ? `<div class="hint">${links.join("・")}</div>` : "") + `</div>`;
  };
  box.innerHTML =
    (upcoming.length ? `<h4>即將召開</h4>` + upcoming.map(x => row(x, "即將召開")).join("") : "") +
    (past.length ? `<h4>近期法說會</h4>` + past.slice(0, 6).map(x => row(x, "")).join("") : "") +
    `<p class="hint">${esc(irCoverageText())}</p>`;
}
let DIV_RANGE = {mode: "all", from: null, to: null, code: null};
function renderDetailDividend(s) {
  const box = $("#detail-dividend"); if (!box) return;
  const rawRows = ((DIV_HIST && DIV_HIST.history && DIV_HIST.history[s.code]) || [])
    .filter(r => Array.isArray(r) && isNum(r[0])).sort((a, b) => a[0] - b[0]);
  const isEtf = isEtfStock(s);
  const fetched = !!(DIV_HIST && DIV_HIST.fetched && DIV_HIST.fetched[s.code]);
  if (!rawRows.length && !fetched) {
    box.innerHTML = dividendMetricsHtml(s) +
      `<p class="hint">${s.dividendNone ? "最近年度未配息；" : ""}${isEtf ? "歷年配息資料回補中" : "歷年股利資料回補中"}，每日自動更新。</p>`;
    return;
  }
  if (DIV_RANGE.code !== s.code) DIV_RANGE = {mode: "all", from: null, to: null, code: s.code};
  const byYear = {}; rawRows.forEach(r => { byYear[r[0]] = r; });
  const endYear = rawRows.length ? rawRows.at(-1)[0]
    : ((parseInt(String((DIV_HIST && DIV_HIST.updated) || "").slice(0, 4), 10) ||
        new Date().getFullYear()) - 1);
  const firstYear = rawRows.length ? rawRows[0][0] : endYear - 5;
  let from = firstYear, to = endYear;
  if (DIV_RANGE.mode === "recent") from = Math.max(firstYear, endYear - 5);
  if (DIV_RANGE.mode === "custom") {
    from = Math.max(firstYear, Math.min(isNum(DIV_RANGE.from) ? DIV_RANGE.from : firstYear, endYear));
    to = Math.max(from, Math.min(isNum(DIV_RANGE.to) ? DIV_RANGE.to : endYear, endYear));
  }
  const rows = [];
  for (let y = from; y <= to; y++) {
    const r = byYear[y];
    rows.push([y, r && isNum(r[1]) ? r[1] : 0, r && isNum(r[2]) ? r[2] : 0]);
  }
  const years = []; for (let y = firstYear; y <= endYear; y++) years.push(y);
  const btn = (m, label) => `<button type="button" class="div-range-btn${DIV_RANGE.mode === m ? " on" : ""}" data-div-range="${m}">${label}</button>`;
  const head = `<div class="div-range">${btn("recent", "近期")}${btn("all", "全部")}${btn("custom", "自訂")}` +
    (DIV_RANGE.mode === "custom"
      ? `<select data-div-from aria-label="起始年">${years.map(y => `<option value="${y}"${y === from ? " selected" : ""}>${y}</option>`).join("")}</select>–` +
        `<select data-div-to aria-label="結束年">${years.map(y => `<option value="${y}"${y === to ? " selected" : ""}>${y}</option>`).join("")}</select>`
      : "") + `</div>`;
  const cell = v => isNum(v) && v !== 0 ? fmt(v) : "0";
  const hasStock = !isEtf && rows.some(r => r[2] > 0);
  const table = `<div class="table-wrap div-table-wrap"><table class="div-table">
    <thead><tr><th></th>${rows.map(r => `<th>${r[0]}</th>`).join("")}</tr></thead>
    <tbody>
    <tr><td>${isEtf ? "配息(元)" : "現金股息合計(元)"}</td>${rows.map(r => `<td>${cell(r[1])}</td>`).join("")}</tr>
    ${hasStock ? `<tr><td>股票股利(元)</td>${rows.map(r => `<td>${cell(r[2])}</td>`).join("")}</tr>` : ""}
    ${isEtf ? "" : `<tr><td>發放率(%)</td>${rows.map(r => { const pr = payoutRatio(s.code, r[0], r[1]); return `<td>${isNum(pr) ? fmt(pr, 1) : "—"}</td>`; }).join("")}</tr>`}
    </tbody></table></div>`;
  box.innerHTML = dividendMetricsHtml(s) + finChart({
    title: `${esc(s.name)}（${s.code}）${isEtf ? "歷年配息" : "現金股息發放率"}`,
    head, labels: rows.map(r => String(r[0])), height: 300,
    series: [{name: isEtf ? "現金配息" : "現金股息合計", color: "#f59e0b", type: "bar",
              values: rows.map(r => r[1]), fmt: v => fmt(v) + " 元"},
             ...(hasStock ? [{name: "股票股利", color: "#38bdf8", type: "bar",
              values: rows.map(r => r[2]), fmt: v => fmt(v) + " 元"}] : []),
             ...(isEtf ? [] : [{name: "發放率", color: "#22c55e", type: "line", axis: 1,
              values: rows.map(r => payoutRatio(s.code, r[0], r[1])),
              fmt: v => fmt(v, 1) + "%"}])],
    note: isEtf ? "橘柱為歷年配息，下表逐年數字；配息不保證每次一樣多，也要看除息後有沒有填息。"
      : "橘柱為現金股息合計（元，左軸），綠線為發放率（%，右軸）＝該年度現金股利÷同年度全年 EPS；EPS 資料不足的年度發放率顯示「—」不推估。",
    foot: table});
  box.querySelectorAll("[data-div-range]").forEach(b =>
    b.addEventListener("click", () => { DIV_RANGE.mode = b.dataset.divRange; renderDetailDividend(s); }));
  const selFrom = box.querySelector("[data-div-from]"), selTo = box.querySelector("[data-div-to]");
  if (selFrom) selFrom.addEventListener("change", () => { DIV_RANGE.from = +selFrom.value; renderDetailDividend(s); });
  if (selTo) selTo.addEventListener("change", () => { DIV_RANGE.to = +selTo.value; renderDetailDividend(s); });
}

document.addEventListener("click", e => {
  const starBtn = e.target.closest("[data-star-head]");
  if (starBtn) { const code = starBtn.dataset.starHead;
    watchlist.has(code) ? watchlist.delete(code) : watchlist.add(code);
    try { localStorage.setItem("tidebot-watchlist", JSON.stringify([...watchlist])); } catch (err) {}
    $$(`[data-star-head="${code}"]`).forEach(b => {
      b.textContent = watchlist.has(code) ? "★" : "☆";
      b.classList.toggle("on", watchlist.has(code));
    });
    try { renderWatchlist(); } catch (err) {}
    return; }
  const dMaBtn = e.target.closest("[data-digest-ma]");
  if (dMaBtn) { const n = Number(dMaBtn.dataset.digestMa);
    DIGEST_MA_HIDDEN.has(n) ? DIGEST_MA_HIDDEN.delete(n) : DIGEST_MA_HIDDEN.add(n);
    try { localStorage.setItem("tidebot-digest-ma-hidden", JSON.stringify([...DIGEST_MA_HIDDEN])); } catch (err) {}
    // 只重畫彙整 K 線圖與圖例（不整頁重繪，捲動位置不跳）
    $$("[data-digest-kline]").forEach(box => {
      const code = box.dataset.digestKline;
      const legend = box.querySelector(".digest-ma-legend");
      if (legend) legend.outerHTML = digestMaLegendHtml(code);
      const svg = box.querySelector("svg");
      if (svg) svg.outerHTML = digestKlineSvg(code);
      const info = box.querySelector(".digest-kline-info");
      if (info) info.innerHTML = digestKlineInfoHtml(code);
    });
    return; }
  const maBtn = e.target.closest("[data-ma]");
  if (maBtn) { const n = Number(maBtn.dataset.ma);
    MA_HIDDEN.has(n) ? MA_HIDDEN.delete(n) : MA_HIDDEN.add(n);
    try { localStorage.setItem("tidebot-ma-hidden", JSON.stringify([...MA_HIDDEN])); } catch (err) {}
    if (MARKET) renderOverview();
    try { renderTxfHistory(); } catch (err) {}
    try { if (detailCode) drawDetailChart(); } catch (err) {}
    return; }
  const indBtn = e.target.closest("[data-ind]");
  if (indBtn) { const id = indBtn.dataset.ind;
    IND_ON.has(id) ? IND_ON.delete(id) : IND_ON.add(id);
    try { localStorage.setItem("tidebot-indicators", JSON.stringify([...IND_ON])); } catch (err) {}
    if (MARKET) renderOverview();
    try { renderTxfHistory(); } catch (err) {}
    try { if (detailCode) drawDetailChart(); } catch (err) {}
    return; }
  const link = e.target.closest("[data-stock]");
  if (link) {
    if (currentZone !== "astro") openStock(link.dataset.stock);
    return;
  }
  if (e.target.id === "btn-detail-back") showView(prevView);
  const xper = e.target.closest("#txf-periods button[data-days]");
  if (xper) { txfDays = Number(xper.dataset.days); chartViewReset("txf", txfDays);
    $$("#txf-periods button[data-days]").forEach(b => b.classList.toggle("active", b === xper));
    renderTxfHistory(); }
  const tper = e.target.closest("#taiex-periods button[data-days]");
  if (tper) { taiexDays = Number(tper.dataset.days); chartViewReset("taiex", taiexDays);
    $$("#taiex-periods button[data-days]").forEach(b => b.classList.toggle("active", b === tper));
    renderOverview(); }
  const per = e.target.closest("#detail-periods button[data-days]");
  if (per) {
    detailDays = Number(per.dataset.days); chartViewReset("detail:" + detailCode, detailDays);
    $$("#detail-periods button[data-days]").forEach(b => b.classList.toggle("active", b === per));
    drawDetailChart();
  }
});

/* 彙整 K 線圖：滑鼠移動/點選（觸控拖曳亦可）顯示當天十字線＋資訊列；移開回到最後一天 */
function digestKlineHover(e) {
  const svg = e.target.closest && e.target.closest("[data-digest-kline] svg");
  if (!svg) return;
  const box = svg.closest("[data-digest-kline]");
  const code = box.dataset.digestKline;
  const g = digestKlineGeom(code);
  if (!g) return;
  const rect = svg.getBoundingClientRect();
  if (!rect.width) return;
  const vb = (svg.getAttribute("viewBox") || "").split(/\s+/).map(Number);
  const x = vb.length === 4 && vb[2] !== g.W
    ? vb[0] + (e.clientX - rect.left) / rect.width * vb[2]
    : (e.clientX - rect.left) / rect.width * g.W;
  const i = Math.max(0, Math.min(g.view.length - 1, Math.floor((x - g.L) / g.step)));
  const cross = svg.querySelector(".digest-cross");
  if (cross) {
    cross.style.display = "";
    const v = cross.querySelector(".dc-cross-v"), h = cross.querySelector(".dc-cross-h"),
          dot = cross.querySelector(".dc-cross-dot");
    const cx = g.X(i).toFixed(1), cy = g.Y(g.view[i].c).toFixed(1);
    v.setAttribute("x1", cx); v.setAttribute("x2", cx);
    h.setAttribute("y1", cy); h.setAttribute("y2", cy);
    dot.setAttribute("cx", cx); dot.setAttribute("cy", cy);
  }
  const info = box.querySelector(".digest-kline-info");
  if (info) info.innerHTML = digestKlineInfoHtml(code, i);
}
document.addEventListener("pointermove", digestKlineHover);
document.addEventListener("pointerdown", digestKlineHover);
document.addEventListener("click", digestKlineHover);
document.addEventListener("pointerout", e => {
  const box = e.target.closest && e.target.closest("[data-digest-kline]");
  if (!box || (e.relatedTarget && box.contains(e.relatedTarget))) return;
  const cross = box.querySelector(".digest-cross");
  if (cross) cross.style.display = "none";
  const info = box.querySelector(".digest-kline-info");
  if (info) info.innerHTML = digestKlineInfoHtml(box.dataset.digestKline);
});

initAuth();

/* 字體那一排（小中大特大/主題/同步/帳號/登出）接在第二排標籤最後一項後面，
   桌機手機都同一排橫滑，不另起第三排，內容顯示更多（Chia 2026-12-21） */
(function(){
  const row=document.querySelector(".topbar .tabs-row"), box=document.querySelector(".topbar .userbox");
  if(row&&box&&box.parentElement!==row) row.appendChild(box);
})();

/* ================= 字體大小（小/中/大/特大，記在 localStorage） ================= */
(function(){
  let curFs="1";
  function applyFs(v){
    curFs=String(v);
    const z=parseFloat(v)||1;
    /* 不論字體多大都要符合左右兩邊螢幕（Chia 2026-12-22 16:31 截圖，大字體時
       內容左右各留一條邊、沒貼齊螢幕）。根因：舊版只在放大時把寬度補償成
       100/倍率%，但 margin:0 auto 的自動置中邊距也會被 zoom 一起放大，
       左右邊距被推大、內容總寬超過螢幕被裁；縮小（小字體）則沒補償，
       內容只剩 90% 寬、兩邊留白。改法：四種字體一律寬度補償 100/倍率%，
       左右邊距自己算（螢幕寬扣掉放大後內容寬、再除回倍率），貼齊兩邊；
       寬螢幕超過內容上限 1680 時才置中留邊。頁尾同步縮放與主內容對齊。 */
    const vw=document.documentElement.clientWidth||window.innerWidth||0;
    /* Chia 16:48 特大截圖：內容只佔左邊約 78%、右邊空一條——正是 100/1.28。
       證明他的瀏覽器（iPhone Messenger）zoom 不放大元素本身的百分比寬度，
       em 的寬度補償反而把內容縮窄；別的瀏覽器又可能真的放大。
       不再猜：套 zoom 後實測 getBoundingClientRect，寬度/左邊距迭代校正到
       真的貼齊螢幕（寬螢幕上限 1680 置中），哪種瀏覽器都準。 */
    function fitWidth(el,target,left){
      el.style.zoom=v;
      el.style.maxWidth="none";
      let w=100, ml=0;
      el.style.width=w+"%";
      el.style.marginLeft=ml+"px";
      el.style.marginRight="0px";
      for(let i=0;i<5;i++){
        const r=el.getBoundingClientRect();
        if(!r.width) break;
        const dw=target-r.width, dl=(left==null?r.left:left)-r.left;
        if(Math.abs(dw)<0.6&&Math.abs(dl)<0.6) break;
        w*=target/r.width;
        ml+=dl;
        el.style.width=w+"%";
        el.style.marginLeft=ml+"px";
      }
    }
    const target=Math.min(vw,1680), left=Math.max(0,(vw-target)/2);
    document.querySelectorAll("main, footer").forEach(el=>fitWidth(el,target,left));
    document.querySelectorAll(".gate-card").forEach(el=>{
      el.style.zoom=v;
      el.style.maxWidth="none";
      let w=Math.min(440,Math.max(0,vw-40));
      el.style.width=w+"px";
      for(let i=0;i<5;i++){
        const r=el.getBoundingClientRect();
        if(!r.width||Math.abs(Math.min(440,Math.max(0,vw-40))-r.width)<0.6) break;
        w*=Math.min(440,Math.max(0,vw-40))/r.width;
        el.style.width=w+"px";
      }
    });
    document.querySelectorAll(".fs-btn").forEach(b=>b.classList.toggle("active", b.dataset.fs===String(v)));
    try{ localStorage.setItem("tidebot-fontsize", String(v)); }catch(e){}
  }
  let saved="1"; try{ saved=localStorage.getItem("tidebot-fontsize")||"1"; }catch(e){}
  applyFs(saved);
  document.querySelectorAll(".fs-btn").forEach(b=>b.addEventListener("click",()=>applyFs(b.dataset.fs)));
  /* 轉向/改視窗大小時重算邊距，維持貼齊左右兩邊 */
  let fsRsz=null;
  window.addEventListener("resize",()=>{ clearTimeout(fsRsz);
    fsRsz=setTimeout(()=>applyFs(curFs),120); });
})();

/* 手機版表格卡片化：替每個儲存格標上欄位名稱，窄螢幕跳行顯示不橫捲 */
(function(){
  function labelTables(){
    document.querySelectorAll(".table-wrap table,.chip-table-wrap table").forEach(table=>{
      const headRows=[...(table.tHead?table.tHead.rows:[])];
      if(!headRows.length) return;
      const headRow=headRows.reduce((a,b)=>b.cells.length>a.cells.length?b:a,headRows[0]);
      const labels=[...headRow.cells].map(th=>th.textContent.trim()
        .replace(/[▲▼↑↓]/g,"").replace(/\s+/g," ").trim());
      if(!labels[0]) labels[0]="股票名稱／代號";
      table.querySelectorAll("tbody tr").forEach(tr=>{
        [...tr.cells].forEach((td,i)=>{
          const label=(td.colSpan>1||labels[i]==="☆")?"":(labels[i]||"");
          if(td.dataset.label!==label) td.dataset.label=label;
        });
      });
    });
  }
  let queued=false;
  const queue=()=>{ if(queued) return; queued=true;
    requestAnimationFrame(()=>{ queued=false; labelTables(); }); };
  new MutationObserver(queue).observe(document.body,{childList:true,subtree:true});
  labelTables();
})();

/* 手機整排/卡片切換（Chia 2026-12-30 21:04「手機版本我可以看到整排的資料嗎，
   或者是還可以調整版面更小一點的選擇」）：籌碼表（選股結果/主力買賣/彙整策略股）
   預設整排——手機寬度內16欄一排看完不橫捲；切卡片回到跳行卡片。選擇記住。 */
(function(){
  let mode="fit"; try{ mode=localStorage.getItem("tidebot-table-mode")||"fit"; }catch(e){}
  function apply(m){
    mode=(m==="card")?"card":"fit";
    document.body.classList.toggle("table-fit",mode==="fit");
    document.body.classList.toggle("table-card",mode==="card");
    document.querySelectorAll(".table-mode-toggle button").forEach(b=>
      b.classList.toggle("active",b.dataset.tableMode===mode));
    try{ localStorage.setItem("tidebot-table-mode",mode); }catch(e){}
  }
  function inject(){
    document.querySelectorAll(".chip-table-wrap").forEach(wrap=>{
      if(wrap.previousElementSibling&&wrap.previousElementSibling.classList.contains("table-mode-bar")) return;
      const bar=document.createElement("div");
      bar.className="table-mode-bar";
      bar.innerHTML='<span>表格：</span><span class="table-mode-toggle">'
        +'<button type="button" data-table-mode="fit">整排</button>'
        +'<button type="button" data-table-mode="card">卡片</button></span>';
      bar.querySelectorAll("button").forEach(b=>
        b.addEventListener("click",()=>apply(b.dataset.tableMode)));
      wrap.parentNode.insertBefore(bar,wrap);
    });
    apply(mode);
  }
  let queued=false;
  const queue=()=>{ if(queued) return; queued=true;
    requestAnimationFrame(()=>{ queued=false; inject(); }); };
  new MutationObserver(queue).observe(document.body,{childList:true,subtree:true});
  inject();
})();

/* 表格定義註解預設收起（Chia 2026-12-30 21:15「最下面的註解太多了，
   我要可以看到整個畫面」）：籌碼表下方一大段定義註解改一行「說明」切換，
   預設收起（手機/桌機皆然），展開內容不變，選擇記住。 */
(function(){
  let open=false; try{ open=localStorage.getItem("tidebot-chip-note-open")==="1"; }catch(e){}
  function apply(){
    document.querySelectorAll(".chip-note").forEach(note=>{
      note.hidden=!open;
      const btn=note.previousElementSibling;
      if(btn&&btn.classList.contains("chip-note-toggle")){
        btn.textContent=open?"▾ 說明":"▸ 說明";
        btn.setAttribute("aria-expanded",open?"true":"false");
      }
    });
  }
  function inject(){
    document.querySelectorAll(".chip-note").forEach(note=>{
      if(note.previousElementSibling&&note.previousElementSibling.classList.contains("chip-note-toggle")) return;
      const btn=document.createElement("button");
      btn.type="button"; btn.className="chip-note-toggle";
      btn.addEventListener("click",()=>{
        open=!open;
        try{ localStorage.setItem("tidebot-chip-note-open",open?"1":"0"); }catch(e){}
        apply();
      });
      note.parentNode.insertBefore(btn,note);
    });
    apply();
  }
  let queued=false;
  const queue=()=>{ if(queued) return; queued=true;
    requestAnimationFrame(()=>{ queued=false; inject(); }); };
  new MutationObserver(queue).observe(document.body,{childList:true,subtree:true});
  inject();
})();
