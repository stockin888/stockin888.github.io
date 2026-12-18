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
const esc = (v) => String(v ?? "").replace(/[&<>"']/g,
  c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]));

/* 主力＝三大法人合計。自營商/合計欄位缺漏時以其餘欄位推算（不編造：三者缺二以上回傳 null） */
function dealerOf(s) {
  if (isNum(s.dealerNet)) return s.dealerNet;
  if (isNum(s.instNet) && isNum(s.foreignNet) && isNum(s.trustNet))
    return s.instNet - s.foreignNet - s.trustNet;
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

let MARKET = null, STOCKS = [], META = {}, DIGEST = null;
let currentUser = null, isOwner = false, demoMode = false;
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
    b.textContent = theme === "dark" ? "淡色系" : "深色系";
    b.setAttribute("aria-label", theme === "dark" ? "切換淡色系" : "切換深色系");
  });
  if (MARKET) renderOverview(); // 走勢圖顏色跟著主題重畫
}
$$(".theme-toggle").forEach(b => b.addEventListener("click", () =>
  applyTheme(currentTheme() === "dark" ? "light" : "dark")));
applyTheme(currentTheme());

/* ================= 選股條件定義 =================
   每個條件：id、名稱、test(stock) -> true/false（資料缺漏一律 false） */
const CONDITIONS = [
  // ---- 籌碼 ----
  {group: "籌碼", id: "foreign_buy", label: "外資買超", test: s => isNum(s.foreignNet) && s.foreignNet > 0},
  {group: "籌碼", id: "trust_buy", label: "投信買超", test: s => isNum(s.trustNet) && s.trustNet > 0},
  {group: "籌碼", id: "inst_buy", label: "三大法人合計買超", test: s => isNum(s.instNet) && s.instNet > 0},
  {group: "籌碼", id: "chip_conc_20", label: "籌碼集中度 > 20%", test: s => isNum(s.chipConcentration) && s.chipConcentration > 20},
  {group: "籌碼", id: "margin_down_short_up", label: "融資減、融券增",
    test: s => isNum(s.marginChange) && isNum(s.shortChange) && s.marginChange < 0 && s.shortChange > 0},
  {group: "籌碼", id: "short_margin_25", label: "券資比 > 25%", test: s => isNum(s.shortMarginRatio) && s.shortMarginRatio > 25},
  {group: "籌碼", id: "turnover_10", label: "周轉率 > 10%", test: s => isNum(s.turnoverRate) && s.turnoverRate > 10},
  {group: "籌碼", id: "diff_neg", label: "買賣家數差 < 0（未維護者保留候選）",
    test: s => !isNum(s.brokerBuySellDiff) || s.brokerBuySellDiff < 0},
  {group: "籌碼", id: "main_buy", label: "主力買超 > 0（無分點主力時以三大法人合計）",
    test: s => { const m = isNum(s.brokerMainNet) ? s.brokerMainNet : instOf(s);
                 return isNum(m) && m > 0; }},
  // ---- 技術 ----
  {group: "技術", id: "rsi_60", label: "RSI > 60", test: s => isNum(s.rsi) && s.rsi > 60},
  {group: "技術", id: "rsi_65", label: "RSI > 65", test: s => isNum(s.rsi) && s.rsi > 65},
  {group: "技術", id: "rsi_70", label: "RSI > 70", test: s => isNum(s.rsi) && s.rsi > 70},
  {group: "技術", id: "above_ma20", label: "股價站上 20 日均線", test: s => s.aboveMa20 === true},
  {group: "技術", id: "break_ma20", label: "今日突破 20 日均線", test: s => s.breakMa20 === true},
  {group: "技術", id: "ma_bull", label: "均線多頭排列（5>20>60）", test: s => s.maBull === true},
  {group: "技術", id: "volume_up", label: "量增價漲（量 > 5 日均量 1.5 倍且上漲）",
    test: s => isNum(s.volumeRatio) && s.volumeRatio > 1.5 && isNum(s.changePct) && s.changePct > 0},
  {group: "技術", id: "kd_golden", label: "KD 黃金交叉", test: s => s.kdGolden === true},
  {group: "技術", id: "macd_golden", label: "MACD 黃金交叉", test: s => s.macdGolden === true},
  // ---- 基本面 ----
  {group: "基本面", id: "rev_3m_gt_12m", label: "3 個月平均營收 > 12 個月平均營收",
    test: s => isNum(s.rev3mAvg) && isNum(s.rev12mAvg) && s.rev3mAvg > s.rev12mAvg},
  {group: "基本面", id: "eps_yoy_100", label: "近 1 季 EPS 年增 > 100%", test: s => isNum(s.epsYoY) && s.epsYoY > 100},
  {group: "基本面", id: "three_rates_up", label: "連續 1 季三率三升（毛利率、營益率、淨利率同升）",
    test: s => s.threeRatesUp === true},
  {group: "基本面", id: "gross_yoy_pos", label: "最近 1 季毛利年增 > 0%", test: s => isNum(s.grossProfitYoY) && s.grossProfitYoY > 0},
  {group: "基本面", id: "gross_qoq_pos", label: "最近 1 季毛利季增 > 0%", test: s => isNum(s.grossProfitQoQ) && s.grossProfitQoQ > 0},
  {group: "基本面", id: "gross_margin_up_2q", label: "毛利率連續增加兩季", test: s => s.grossMarginUp2Q === true},
  {group: "基本面", id: "rev_3q_rising", label: "近三季營收逐季上升",
    test: s => Array.isArray(s.revenueQuarters) && s.revenueQuarters.length >= 3 &&
      s.revenueQuarters.slice(-3).every(isNum) &&
      s.revenueQuarters.at(-3) < s.revenueQuarters.at(-2) &&
      s.revenueQuarters.at(-2) < s.revenueQuarters.at(-1)},
  {group: "基本面", id: "rev_month_yoy_pos", label: "近月營收年增 > 0%", test: s => isNum(s.revenueMonthYoY) && s.revenueMonthYoY > 0},
  {group: "基本面", id: "yield_4", label: "殖利率 > 4%", test: s => isNum(s.dividendYield) && s.dividendYield > 4},
  {group: "基本面", id: "pe_lt_20", label: "本益比 < 20", test: s => isNum(s.pe) && s.pe > 0 && s.pe < 20},
];
const COND_BY_ID = Object.fromEntries(CONDITIONS.map(c => [c.id, c]));

/* Chia 的五個預設策略 */
const PRESETS = [
  {name: "營收成長+法人佈局",
   rules: ["3個月平均營收大於12個月平均營收0%以上",
           "近1季EPS的YoY都大於100%以上",
           "連續1季三率三升",
           "最近1季的毛利YoY都大於0%",
           "最近1季的毛利QoQ都大於0%",
           "1日RSI大於60"],
   conds: ["rev_3m_gt_12m", "eps_yoy_100", "three_rates_up", "gross_yoy_pos", "gross_qoq_pos", "rsi_60"]},
  {name: "轉折策略",
   rules: "近1天的籌碼集中度大於20%・最近1天內的股價有突破20日均線・買賣家數差小於0・只選所有股票（原規則1日RSI大於65與實際名單對不上，不以RSI過濾；家數差隔日補齊並標日期，未抓到者保留為候選、家數差≥0者剔除；結果預設依家數差由小到大排序）",
   conds: ["chip_conc_20", "break_ma20", "diff_neg"]},
  {name: "熱門籌碼",
   rules: "1天的周轉率大於10%以上・主力買超大於0（無分點主力時以三大法人合計判斷；原規則1日RSI大於70已改以主力買超過濾）",
   conds: ["turnover_10", "main_buy"]},
  {name: "毛利率連續增加兩季",
   rules: "毛利率連續增加兩季",
   conds: ["gross_margin_up_2q"]},
  {name: "成長股類型",
   rules: "近三季營收逐季上升＋近月營收年增＋毛利率連續兩季上揚",
   conds: ["rev_3q_rising", "rev_month_yoy_pos", "gross_margin_up_2q"]},
];

/* ================= 登入與審核 ================= */
const configReady = window.FIREBASE_CONFIG &&
  !String(window.FIREBASE_CONFIG.apiKey || "").startsWith("REPLACE_");
let auth = null, db = null;

function showGate(which) {
  const l = $("#auth-loading"); if (l) l.hidden = true;
  $("#gate").hidden = false; $("#app").hidden = true;
  $("#gate-login").hidden = which !== "login";
  $("#gate-pending").hidden = which !== "pending";
  $("#gate-rejected").hidden = which !== "rejected";
}
function enterApp() {
  const l = $("#auth-loading"); if (l) l.hidden = true;
  $("#gate").hidden = true; $("#app").hidden = false;
  $("#user-email").textContent = demoMode ? "示範模式" : (currentUser ? currentUser.email : "");
  $("#tab-admin").hidden = !isOwner;
  $("#demo-banner").hidden = !demoMode;
  loadData();
}

async function checkApproval(user) {
  isOwner = user.email && window.OWNER_EMAIL &&
    user.email.toLowerCase() === String(window.OWNER_EMAIL).toLowerCase();
  if (isOwner) { enterApp(); return; }
  const ref = db.collection("users").doc(user.uid);
  const snap = await ref.get();
  if (!snap.exists) {
    // 首次登入：建立待審核紀錄（status 只能是 pending，見 firestore.rules）
    await ref.set({
      email: user.email, displayName: user.displayName || "",
      status: "pending",
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    $("#pending-email").textContent = user.email;
    showGate("pending");
    return;
  }
  const status = snap.data().status;
  if (status === "approved") { enterApp(); return; }
  ref.onSnapshot(d => {
    if (d.exists && d.data().status === "approved" && currentUser) enterApp();
  });
  if (status === "rejected") {
    $("#rejected-email").textContent = user.email;
    showGate("rejected");
  } else {
    $("#pending-email").textContent = user.email;
    showGate("pending");
  }
}

function initAuth() {
  if (!configReady) {
    // 尚未設定 Firebase：顯示示範模式入口，正式上線填好 config 後自動改為強制登入
    $("#demo-note").hidden = false;
    $("#btn-google").disabled = true;
    $("#btn-google").style.opacity = .45;
    showGate("login");
    return;
  }
  firebase.initializeApp(window.FIREBASE_CONFIG);
  auth = firebase.auth();
  db = firebase.firestore();
  auth.onAuthStateChanged(async (user) => {
    currentUser = user;
    const err0 = $("#gate-error");
    if (!user) { showGate("login"); return; }
    err0.hidden = false; err0.textContent = "已登入：" + user.email + "，正在確認審核狀態…";
    try { await checkApproval(user); }
    catch (e) {
      showGate("login");
      const err = $("#gate-error");
      err.hidden = false;
      err.textContent = "讀取審核狀態失敗：" + e.message + "（請確認 Firestore 已建立且規則已發布）";
    }
  });
}

$("#btn-google").addEventListener("click", async () => {
  const err = $("#gate-error"); err.hidden = true;
  try {
    if (!auth) throw new Error("登入服務尚未載入，請重新整理頁面");
    err.hidden = false;
    err.textContent = "正在開啟 Google 登入…";
    try {
      await auth.signInWithPopup(new firebase.auth.GoogleAuthProvider());
    } catch (e2) {
      if (e2 && (e2.code === "auth/popup-blocked" || e2.code === "auth/cancelled-popup-request")) {
        err.textContent = "彈出視窗被擋，改用跳轉登入…";
        await auth.signInWithRedirect(new firebase.auth.GoogleAuthProvider());
        return;
      }
      throw e2;
    }
  } catch (e) {
    err.hidden = false;
    err.textContent = "登入失敗：" + e.message;
  }
});
$("#btn-demo").addEventListener("click", () => { demoMode = true; enterApp(); });
$("#btn-recheck").addEventListener("click", () => { if (currentUser) checkApproval(currentUser); });
const doLogout = () => { if (auth) auth.signOut(); demoMode = false; showGate("login"); };
$("#btn-logout").addEventListener("click", doLogout);
$("#btn-logout-pending").addEventListener("click", doLogout);
$("#btn-logout-rejected").addEventListener("click", doLogout);

/* ================= 資料載入 ================= */
async function loadData() {
  try {
    const [m, s] = await Promise.all([
      fetch("data/market.json", {cache: "no-cache"}).then(r => r.json()),
      fetch("data/stocks.json", {cache: "no-cache"}).then(r => r.json())
    ]);
    MARKET = m; STOCKS = s.stocks || []; META = s.meta || m.meta || {};
  } catch (e) {
    MARKET = null; STOCKS = [];
    $("#meta-line").textContent = "資料載入失敗，請確認 data/market.json 與 data/stocks.json 存在。";
  }
  $("#data-date").textContent = META.dataDate ? "資料日期 " + META.dataDate : "";
  $("#meta-line").textContent =
    (META.sample ? "目前為範例資料，執行 GitHub Actions 更新後會換成真實盤後資料。" : "") +
    (META.updatedAt ? " 最後更新：" + META.updatedAt : "");
  renderOverview(); renderMainForce(); renderPresets(); renderConditions(); renderRanking(); renderWatchlist();
  if (isOwner) renderAdmin();
  loadDigest();
}

/* 每日彙整（data/digest.json，每日 20:00 由 Actions 產生；缺檔時誠實標示） */
async function loadDigest() {
  try {
    const r = await fetch("data/digest.json", {cache: "no-cache"});
    DIGEST = r.ok ? await r.json() : null;
  } catch (e) { DIGEST = null; }
  renderDigest();
}

/* ================= 市場總覽 ================= */

/* 圖表 hover：十字線＋tooltip（滑鼠與觸控） */
function attachChartHover(cv, tip, getState) {
  if (!cv || cv.dataset.hoverBound) return;
  cv.dataset.hoverBound = "1";
  const hide = () => { tip.hidden = true; const st = getState(); if (st) st.redraw(-1); };
  const move = (e) => {
    const st = getState();
    if (!st || !st.points.length) return;
    const rect = cv.getBoundingClientRect();
    const px = (e.clientX - rect.left) * cv.width / rect.width;
    let best = 0, bd = Infinity;
    st.points.forEach((pt, i) => { const d = Math.abs(pt.x - px); if (d < bd) { bd = d; best = i; } });
    const pt = st.points[best];
    st.redraw(best);
    tip.innerHTML = pt.html;
    tip.hidden = false;
    const sx = pt.x / cv.width * rect.width, sy = pt.y / cv.height * rect.height;
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    tip.style.left = Math.max(4, Math.min(rect.width - tw - 4, sx + 14)) + "px";
    tip.style.top = Math.max(4, Math.min(rect.height - th - 4, sy - th - 12)) + "px";
  };
  cv.addEventListener("pointermove", move);
  cv.addEventListener("pointerdown", move);
  cv.addEventListener("pointerleave", hide);
  cv.addEventListener("pointercancel", hide);
}
let TAIEX_STATE = null, DETAIL_STATE = null;

function renderOverview(taiexHover = -1) {
  if (!MARKET) return;
  const idx = MARKET.indices || [];
  $("#index-cards").innerHTML = idx.map(i => `
    <div class="card">
      <div class="label">${i.name}</div>
      <div class="value">${fmt(i.value)}</div>
      <div class="sub ${cls(i.change)}">${signed(i.change)}（${signed(i.changePct)}%）</div>
    </div>`).join("");

  // 加權指數走勢（canvas 折線）
  const series = (MARKET.taiexSeries || []).filter(p => isNum(p.close));
  const cv = $("#taiex-chart"), ctx = cv.getContext("2d");
  ctx.clearRect(0, 0, cv.width, cv.height);
  if (series.length >= 2) {
    const vals = series.map(p => p.close);
    const min = Math.min(...vals), max = Math.max(...vals), pad = (max - min) * .08 || 1;
    const X = i => 12 + i * (cv.width - 24) / (series.length - 1);
    const Y = v => cv.height - 24 - (v - min + pad) * (cv.height - 48) / (max - min + pad * 2);
    ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue("--line").trim() || "#24314f"; ctx.lineWidth = 1;
    for (let g = 0; g < 4; g++) {
      const y = 24 + g * (cv.height - 48) / 3;
      ctx.beginPath(); ctx.moveTo(12, y); ctx.lineTo(cv.width - 12, y); ctx.stroke();
    }
    const up = vals.at(-1) >= vals[0];
    ctx.strokeStyle = up ? "#f43f5e" : "#22c55e"; ctx.lineWidth = 2.4;
    ctx.beginPath();
    series.forEach((p, i) => i ? ctx.lineTo(X(i), Y(p.close)) : ctx.moveTo(X(i), Y(p.close)));
    ctx.stroke();
    ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--muted").trim() || "#93a1bd"; ctx.font = "13px sans-serif";
    ctx.fillText(fmt(max, 0), 14, 18);
    ctx.fillText(fmt(min, 0), 14, cv.height - 6);
    if (taiexHover >= 0 && series[taiexHover]) {
      const hx = X(taiexHover), hy = Y(series[taiexHover].close);
      ctx.strokeStyle = "rgba(148,163,184,.8)"; ctx.lineWidth = 1; ctx.setLineDash([4,4]);
      ctx.beginPath(); ctx.moveTo(hx, 12); ctx.lineTo(hx, cv.height - 24); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(12, hy); ctx.lineTo(cv.width - 12, hy); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = up ? "#f43f5e" : "#22c55e";
      ctx.beginPath(); ctx.arc(hx, hy, 5, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = "#fff"; ctx.lineWidth = 2; ctx.stroke();
    }
    TAIEX_STATE = {
      points: series.map((p, i) => {
        const prev = i ? series[i-1].close : p.close;
        const chg = p.close - prev, pct = prev ? chg / prev * 100 : 0;
        return {x: X(i), y: Y(p.close), html:
          `<div class="tip-date">${p.date}</div>加權指數 ${fmt(p.close)}<br>` +
          `<span class="${cls(chg)}">${signed(chg)}（${signed(pct)}%）</span>`};
      }),
      redraw: (i) => renderOverview(i)
    };
    attachChartHover(cv, $("#taiex-tip"), () => TAIEX_STATE);
    $("#taiex-hint").textContent =
      `${series[0].date} ～ ${series.at(-1).date}，共 ${series.length} 個交易日（滑鼠移到圖上看當天）`;
  } else {
    $("#taiex-hint").textContent = "歷史資料累積中（每日更新會逐日補齊）。";
  }

  // 三大法人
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
    ? `<p class="hint">資料日期 ${MARKET.institutionalDate}</p>` : "")
    || '<p class="hint">尚無資料</p>';

  // 漲跌分布
  const b = MARKET.breadth || {};
  const total = (b.up || 0) + (b.flat || 0) + (b.down || 0) || 1;
  $("#breadth").innerHTML = `<div class="breadth-bar">
    <div style="flex:${(b.up || 0) / total};background:#be123c">上漲 ${fmtInt(b.up)}</div>
    <div style="flex:${(b.flat || 0) / total};background:#475569">平盤 ${fmtInt(b.flat)}</div>
    <div style="flex:${(b.down || 0) / total};background:#15803d">下跌 ${fmtInt(b.down)}</div>
  </div>
  <p class="hint">漲停 ${fmtInt(b.limitUp)} 檔・跌停 ${fmtInt(b.limitDown)} 檔</p>`;

  // 產業熱力圖（flex 面積近似 treemap）
  const heat = (MARKET.industries || []).slice().sort((a, b2) => b2.turnoverValue - a.turnoverValue);
  const heatTotal = heat.reduce((t, h) => t + (h.turnoverValue || 0), 0) || 1;
  $("#heatmap").innerHTML = heat.map(h => {
    const pct = h.changePct || 0;
    const intensity = Math.min(1, Math.abs(pct) / 4);
    const bg = pct >= 0
      ? `rgba(190,18,60,${.35 + intensity * .6})`
      : `rgba(21,128,61,${.35 + intensity * .6})`;
    const basis = Math.max(11, (h.turnoverValue || 0) / heatTotal * 100 * 2.2);
    return `<div class="heat-cell" style="background:${bg};flex:${basis} 1 ${basis}%">
      <span class="ind">${h.name}</span>
      <span class="pct">${signed(pct)}%・成交 ${fmt(h.turnoverValue, 0)} 億</span></div>`;
  }).join("") + (flows.length && MARKET.institutionalDate
    ? `<p class="hint">資料日期 ${MARKET.institutionalDate}</p>` : "")
    || '<p class="hint">尚無資料</p>';
}

/* ================= 選股器 ================= */
function renderPresets() {
  $("#preset-list").innerHTML = PRESETS.map((p, i) => `
    <button class="preset" data-preset="${i}">
      <div class="pname">${p.name}</div>
      ${Array.isArray(p.rules)
        ? `<ul class="prules">${p.rules.map(r => `<li>${r}</li>`).join("")}</ul>`
        : `<div class="prules">${p.rules}</div>`}
    </button>`).join("");
  $$("#preset-list .preset").forEach(btn => btn.addEventListener("click", () => {
    const preset = PRESETS[Number(btn.dataset.preset)];
    setCheckedConds(preset.conds);
    runScreen(preset.name);
  }));
}
function renderConditions() {
  const groups = [...new Set(CONDITIONS.map(c => c.group))];
  $("#condition-groups").innerHTML = groups.map(g => `
    <div class="cond-group"><h4>${g}</h4><div class="cond-list">
      ${CONDITIONS.filter(c => c.group === g).map(c => `
        <label class="cond"><input type="checkbox" value="${c.id}"> ${c.label}</label>`).join("")}
    </div></div>`).join("");
  $$("#condition-groups input").forEach(cb => cb.addEventListener("change", () =>
    cb.closest(".cond").classList.toggle("checked", cb.checked)));
}
function setCheckedConds(ids) {
  $$("#condition-groups input").forEach(cb => {
    cb.checked = ids.includes(cb.value);
    cb.closest(".cond").classList.toggle("checked", cb.checked);
  });
}
function checkedConds() {
  return $$("#condition-groups input:checked").map(cb => COND_BY_ID[cb.value]).filter(Boolean);
}
$("#btn-screen").addEventListener("click", () => runScreen("自訂條件"));
$("#btn-clear-cond").addEventListener("click", () => {
  setCheckedConds([]); $("#screen-summary").textContent = "";
  $("#screen-table").innerHTML = ""; lastScreen = null;
});

let lastScreen = null;                 // {rows, label} 供籌碼日報表重排序
let chipSort = {key: "main", dir: -1}; // 預設依主力買超由大到小（同籌碼日報截圖）
let chipOpen = new Set();              // 已展開籌碼白話分析的代號
function runScreen(label) {
  const conds = checkedConds();
  if (!conds.length) { $("#screen-summary").textContent = "請先勾選至少一個條件。"; return; }
  const hits = STOCKS.filter(s => conds.every(c => c.test(s)));
  $("#screen-summary").textContent =
    `${label}：共 ${conds.length} 個條件，從 ${STOCKS.length} 檔中篩出 ${hits.length} 檔` +
    (META.dataDate ? `（資料日期 ${META.dataDate}）` : "");
  lastScreen = {rows: hits, label};
  chipSort = label && label.includes("轉折策略")
    ? {key: "diff", dir: 1} : {key: "main", dir: -1};
  chipOpen = new Set(hits.length <= 5 ? hits.map(s => s.code) : []);
  renderChipTable();
}

/* ================= 篩選結果：籌碼日報表格 =================
   欄位：股票名稱/代號、收盤價、漲幅、成交量、主力、家數差、籌碼集中、
   外資、投信、自營商、中實戶、八大官股、融資、融券、券資比、借券賣。
   主力/家數差自動更新（家數差隔日補齊標日期），
   其餘「—」；中實戶＝主力－外資－投信－自營商（主力有值才算）；
   八大官股未抓到顯示「—」。
   標籤：大買/大賣＝|買賣超|佔成交量達門檻（主力10%、法人3%）；
   融資激增＝單日增加1,000張以上；融券激增＝增加200張以上且佔量1.5%以上；
   籌碼集中 高度≥30%、中度≥1%。紅漲綠跌。 */
function chipTag(text, tone, filled) {
  return `<span class="chip-tag ${filled ? "filled-" + tone : tone}">${text}</span>`;
}
function buySellTag(net, volume, bigRatio) {
  if (!isNum(net)) return '<span class="chip-missing">—</span>';
  const lots = Math.round(net);
  if (lots === 0) return chipTag("中立0張", "flat");
  const big = isNum(volume) && volume > 0 && Math.abs(lots) / volume >= bigRatio;
  const word = lots > 0 ? (big ? "大買" : "小買") : (big ? "大賣" : "小賣");
  return chipTag(`${word}${fmtInt(Math.abs(lots))}張`, lots > 0 ? "up" : "down", big);
}
function inOutTag(net) { // 中實戶/八大官股：買進X張/賣出-X張/中立0張
  if (!isNum(net)) return '<span class="chip-missing">—</span>';
  const lots = Math.round(net);
  if (lots === 0) return chipTag("中立0張", "flat");
  return lots > 0 ? chipTag(`買進${fmtInt(lots)}張`, "up")
                  : chipTag(`賣出${fmtInt(lots)}張`, "down");
}
function changeTag(change, volume, kind) { // 融資/融券/借券賣增減
  if (!isNum(change)) return '<span class="chip-missing">—</span>';
  const lots = Math.round(change);
  if (lots === 0) return chipTag("中立0張", "flat");
  const bearish = kind !== "margin"; // 融券/借券增加＝空方（綠）
  const tone = lots > 0 ? (bearish ? "down" : "up") : (bearish ? "up" : "down");
  const surge = kind === "margin" ? lots >= 1000
    : kind === "short" ? lots >= 200 && isNum(volume) && volume > 0 && lots / volume >= 0.015
    : false;
  const word = surge ? "激增" : lots > 0 ? "增加" : "減少";
  return chipTag(`${word}${fmtInt(lots)}張`, tone, surge);
}
function concTag(pct) {
  if (!isNum(pct)) return '<span class="chip-missing">—</span>';
  const level = pct >= 30 ? "高度" : pct >= 1 ? "中度" : pct <= -1 ? "賣超" : "低度";
  return chipTag(`${level}${fmt(pct, 1)}%`, pct > 0 ? "up" : pct < 0 ? "down" : "flat");
}
function dateSub(d) { // 欄位日期與資料日期不同時標示（如前一日資料）
  return d && META.dataDate && d !== META.dataDate
    ? `<span class="cell-sub">${esc(d.slice(5).replace("-","/"))} 資料</span>` : "";
}
function midHolderOf(s) { // 中實戶＝主力－外資－投信－自營商
  const d = dealerOf(s);
  return isNum(s.brokerMainNet) && isNum(s.foreignNet) && isNum(s.trustNet) && isNum(d)
    ? s.brokerMainNet - s.foreignNet - s.trustNet - d : null;
}
function renderChipTable() {
  const box = $("#screen-table");
  if (!box || !lastScreen) return;
  const {rows, label} = lastScreen;
  const sortVal = (s) => chipSort.key === "main" ? s.brokerMainNet
    : chipSort.key === "changePct" ? s.changePct
    : chipSort.key === "volume" ? s.volume
    : chipSort.key === "foreign" ? s.foreignNet
    : chipSort.key === "diff" ? s.brokerBuySellDiff
    : chipSort.key === "conc" ? s.brokerConcentration : s.brokerMainNet;
  const sorted = rows.slice().sort((a, b) => {
    const va = sortVal(a), vb = sortVal(b);
    if (!isNum(va) && !isNum(vb)) return 0;
    if (!isNum(va)) return 1;   // 無主力資料者排最後
    if (!isNum(vb)) return -1;
    return (va - vb) * chipSort.dir;
  });
  const cov = META.branchCoverage || {};
  const covered = STOCKS.filter(s => isNum(s.brokerBuySellDiff)).length;
  const dateRange = (META.dataDate ? `資料日期 ${esc(META.dataDate)}（單日）` : "資料日期 —") +
    `・分點資料 ${esc(cov.date || META.dataDate || "—")}・主力／家數差涵蓋 ${covered}／${STOCKS.length} 檔`;
  const sortHead = (key, text) =>
    `<th class="chip-sort" data-chip-sort="${key}" title="點欄位標題排序">${text}` +
    (chipSort.key === key ? (chipSort.dir < 0 ? " ↓" : " ↑") : "") + "</th>";
  const body = sorted.map(s => {
    const open = chipOpen.has(s.code);
    const diffCell = isNum(s.brokerBuySellDiff)
      ? chipTag(`${fmtInt(s.brokerBuySellDiff)}間`,
          s.brokerBuySellDiff < 0 ? "up" : s.brokerBuySellDiff > 0 ? "down" : "flat") +
        `<span class="cell-sub">${s.brokerBuySellDiff < 0 ? "集中" : s.brokerBuySellDiff > 0 ? "分散" : "持平"}` +
        (s.brokerDate ? `・${esc(s.brokerDate)}` : "") + "</span>"
      : '<span class="chip-missing">—</span>';
    return `<tr>
      <td><button class="star ${watchlist.has(s.code) ? "on" : ""}" data-star="${esc(s.code)}"
            title="加入/移除自選股">${watchlist.has(s.code) ? "★" : "☆"}</button>
        <button class="chip-name stock-link" data-stock="${esc(s.code)}" title="看技術面">${esc(s.name)}</button>
        <button class="btn-analysis" data-analysis="${esc(s.code)}"
          aria-label="${open ? "收合" : "展開"} ${esc(s.code)} ${esc(s.name)} 籌碼白話分析">${open ? "收合" : "分析"}</button>
        <div class="chip-code">${esc(s.code)}${s.industry ? "・" + esc(s.industry) : ""}</div></td>
      <td><strong>${fmt(s.close)}</strong></td>
      <td class="${cls(s.changePct)}"><strong>${isNum(s.changePct) ? signed(s.changePct) + "%" : "—"}</strong></td>
      <td>${isNum(s.volume) ? chipTag(fmtInt(s.volume) + "張", "flat") : '<span class="chip-missing">—</span>'}</td>
      <td>${buySellTag(s.brokerMainNet, s.volume, 0.10)}</td>
      <td>${diffCell}</td>
      <td>${concTag(s.brokerConcentration)}</td>
      <td>${buySellTag(s.foreignNet, s.volume, 0.03)}${dateSub(s.instDate)}</td>
      <td>${buySellTag(s.trustNet, s.volume, 0.03)}${dateSub(s.instDate)}</td>
      <td>${buySellTag(dealerOf(s), s.volume, 0.03)}${dateSub(s.instDate)}</td>
      <td>${inOutTag(midHolderOf(s))}${dateSub(s.instDate)}</td>
      <td>${inOutTag(s.govBrokerNet)}${dateSub(s.govDate)}</td>
      <td>${changeTag(s.marginChange, s.volume, "margin")}${dateSub(s.marginDate)}</td>
      <td>${changeTag(s.shortChange, s.volume, "short")}${dateSub(s.marginDate)}</td>
      <td class="${isNum(s.shortMarginRatio) && s.shortMarginRatio >= 30 ? "down" : ""}">${
        isNum(s.shortMarginRatio) ? fmt(s.shortMarginRatio, 1) + "%" : "—"}</td>
      <td>${changeTag(s.sblNet, s.volume, "sbl")}${dateSub(s.sblDate)}</td>
    </tr>` + (open
      ? `<tr class="interp-row"><td colspan="16">${interpretStock(s)}</td></tr>` : "");
  }).join("");
  box.innerHTML = `
    <p class="hint" style="margin:0 0 8px"><strong style="color:var(--text)">${rows.length} 筆${label ? "，" + esc(label) : ""}</strong>
      ・籌碼日報・${chipSort.key === "diff" ? "依家數差由小到大排序" : "依主力排序"}（點漲幅／成交量／主力／家數差／籌碼集中／外資可改排序）・點「分析」看籌碼白話分析</p>
    <div class="chip-table-wrap"><table class="chip-table">
      <thead>
        <tr class="chip-date-row"><th>股票名稱<br>股票代號</th>
          <th colspan="15">${dateRange}</th></tr>
        <tr class="chip-col-row"><th></th><th>收盤價</th>
          ${sortHead("changePct", "漲幅(%)")}${sortHead("volume", "成交量")}
          ${sortHead("main", "主力")}${sortHead("diff", "家數差")}${sortHead("conc", "籌碼集中")}
          ${sortHead("foreign", "外資")}<th>投信</th><th>自營商</th><th>中實戶</th>
          <th>八大官股</th><th>融資</th><th>融券</th><th>券資比</th><th>借券賣</th></tr>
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
/* 持股比欄位：本月% ＋ 上月比較小字（增紅減綠，百分點 pp）；無上月值時標「上月比較累積中」 */
function holdingCell(cur, prev, changePp) {
  if (!isNum(cur)) return "—";
  let sub;
  if (isNum(prev))
    sub = `<span class="cell-sub">上月 ${fmt(prev)}% ` +
      `<span class="${cls(changePp)}">${isNum(changePp) ? signed(changePp) + "pp" : ""}</span></span>`;
  else
    sub = `<span class="cell-sub">上月比較累積中</span>`;
  return `${fmt(cur)}%${sub}`;
}
const COLUMNS = [
  {key: "star", label: "☆", sortable: false},
  {key: "code", label: "代號"},
  {key: "name", label: "名稱"},
  {key: "close", label: "收盤", num: true, f: s => fmt(s.close)},
  {key: "changePct", label: "漲跌%", num: true, f: s => `<span class="${cls(s.changePct)}">${signed(s.changePct)}</span>`},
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
  {key: "foreignHoldingRatio", label: "外資持股%(vs上月)", num: true,
   f: s => holdingCell(s.foreignHoldingRatio, s.foreignHoldingPrevRatio, s.foreignHoldingChangePp)},
  {key: "bigHolder400Ratio", label: "400張大戶%(vs上月)", num: true,
   f: s => holdingCell(s.bigHolder400Ratio, s.bigHolder400PrevRatio, s.bigHolder400ChangePp)},
  {key: "grossMargin", label: "毛利率%", num: true, f: s => fmt(s.grossMargin, 1)},
  {key: "revenueMonthYoY", label: "月營收年增%", num: true,
   f: s => `<span class="${cls(s.revenueMonthYoY)}">${signed(s.revenueMonthYoY, 1)}</span>`},
];

const RANK_KEYS = ["star", "code", "name", "close", "changePct", "turnoverValue",
  "turnoverRate", "rsi", "foreignNet", "trustNet", "dealerNet", "instNet"];
function renderStockTable(table, rows, opts = {}) {
  const cols = opts.extra ? COLUMNS : COLUMNS.filter(c => RANK_KEYS.includes(c.key));
  table.innerHTML =
    "<thead><tr>" + cols.map(c =>
      `<th data-key="${c.key}">${c.label}${sortState[table.id] && sortState[table.id].key === c.key
        ? (sortState[table.id].dir > 0 ? " ▲" : " ▼") : ""}</th>`).join("") + "</tr></thead>" +
    "<tbody>" + rows.map(s => "<tr>" + cols.map(c => {
      if (c.key === "star")
        return `<td><button class="star ${watchlist.has(s.code) ? "on" : ""}"
          data-star="${s.code}" title="加入/移除自選股">${watchlist.has(s.code) ? "★" : "☆"}</button></td>`;
      if (c.key === "code") return `<td>${s.code}</td>`;
      if (c.key === "name") return `<td>${s.name} <span class="tag">${s.industry || ""}</span></td>`;
      return `<td>${c.f(s)}</td>`;
    }).join("") + "</tr>" + (opts.interpret
      ? `<tr class="interp-row"><td colspan="${cols.length}">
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
}

function renderRanking() {
  const rows = STOCKS.filter(s => isNum(s[rankKey]))
    .slice().sort((a, b) => b[rankKey] - a[rankKey]).slice(0, 50);
  renderStockTable($("#rank-table"), rows);
}
$("#rank-switch").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-rank]");
  if (!btn) return;
  rankKey = btn.dataset.rank;
  $$("#rank-switch button").forEach(b => b.classList.toggle("active", b === btn));
  renderRanking();
});

function renderWatchlist() {
  const rows = STOCKS.filter(s => watchlist.has(s.code));
  $("#watch-empty").hidden = rows.length > 0;
  renderStockTable($("#watch-table"), rows, {extra: true, interpret: true});
}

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
function holdWord(cur, prev, changePp) {
  if (!isNum(cur)) return "尚無資料";
  if (!isNum(prev)) return `${fmt(cur)}%（上月比較累積中）`;
  const d = isNum(changePp) ? changePp : cur - prev;
  const word = Math.abs(d) < 0.005 ? "與上月持平"
    : `比上月${d > 0 ? "增加" : "減少"} ${fmt(Math.abs(d))} 個百分點`;
  return `${fmt(cur)}%（上月 ${fmt(prev)}%，${word}）`;
}
function interpretStock(s) {
  const sampleTag = META.sample ? "（範例資料）" : "";
  const cp = s.changePct;
  const move = !isNum(cp) ? ""
    : cp >= 9.5 ? `攻上漲停、大漲 ${fmt(cp, 1)}%`
    : cp <= -9.5 ? `跌停、大跌 ${fmt(Math.abs(cp), 1)}%`
    : cp > 3 ? `大漲 ${fmt(cp, 1)}%`
    : cp > 0 ? `上漲 ${fmt(cp, 1)}%`
    : cp < -3 ? `大跌 ${fmt(Math.abs(cp), 1)}%`
    : cp < 0 ? `下跌 ${fmt(Math.abs(cp), 1)}%` : "平盤";
  const head = `${esc(s.name)}（${esc(s.code)}）：收盤 ${fmt(s.close)} 元` +
    (move ? `、${move}` : "") +
    (isNum(s.volume) ? `，成交量 ${fmtInt(s.volume)} 張` : "") + "。";

  // 主力（分點前15名，自動抓取）／外資／家數差／集中度
  let chip;
  if (isNum(s.brokerMainNet) || isNum(s.brokerBuySellDiff)) {
    const parts = [];
    if (isNum(s.brokerMainNet)) parts.push(`主力${lotsWord(s.brokerMainNet)}`);
    if (isNum(s.foreignNet)) parts.push(`外資${lotsWord(s.foreignNet)}`);
    if (isNum(s.brokerBuySellDiff))
      parts.push(`買賣家數差 ${signed(s.brokerBuySellDiff, 0)} 間` +
        `（${s.brokerBuySellDiff < 0 ? "負值，籌碼集中" :
             s.brokerBuySellDiff > 0 ? "正值，籌碼分散" : "持平"}` +
        (isNum(s.brokerDiff5d) ? `；近 ${s.brokerDiffDays || 5} 日合計 ${signed(s.brokerDiff5d, 0)} 間` : "") + "）");
    if (isNum(s.brokerConcentration))
      parts.push(`籌碼集中度 ${fmt(s.brokerConcentration, 1)}%（主力買賣超÷成交量）`);
    chip = parts.join("、") + "。" +
      sampleTag;
  } else {
    chip = (isNum(s.foreignNet) ? `外資${lotsWord(s.foreignNet)}。` : "") +
      "主力（分點前15名）、買賣家數差與籌碼集中度資料未提供" +
      "（分點主力與家數差自動抓取候選股，未抓到者顯示「—」，不推估）。";
  }

  if (isNum(s.foreignNet) && s.instDate && META.dataDate && s.instDate !== META.dataDate)
    chip += `（法人買賣超為 ${esc(s.instDate)} 資料，當日尚未發布，先以前一交易日顯示）`;
  // 融資／融券增減（附券資比）
  const marginParts = [];
  if (isNum(s.marginChange))
    marginParts.push(`融資${s.marginChange > 0 ? "增加" : s.marginChange < 0 ? "減少" : "持平"} ${fmtInt(Math.abs(s.marginChange))} 張`);
  if (isNum(s.shortChange))
    marginParts.push(`融券${s.shortChange > 0 ? "增加" : s.shortChange < 0 ? "減少" : "持平"} ${fmtInt(Math.abs(s.shortChange))} 張`);
  if (isNum(s.shortMarginRatio)) marginParts.push(`券資比 ${fmt(s.shortMarginRatio, 1)}%`);
  const margin = marginParts.length ? marginParts.join("、") + "。"
    : "融資融券資料未提供（上櫃或當日尚未發布）。";

  // 持股比：外資／400 張大戶（含與上月增減）
  const holds = `外資持股比 ${holdWord(s.foreignHoldingRatio, s.foreignHoldingPrevRatio, s.foreignHoldingChangePp)}，` +
    `400張以上大戶持股比 ${holdWord(s.bigHolder400Ratio, s.bigHolder400PrevRatio, s.bigHolder400ChangePp)}` +
    (s.holderDate ? `（週資料 ${esc(s.holderDate)}）` : sampleTag) + "。";

  // 白話判讀（規則式，僅供參考）
  const judge = [];
  const foreign = isNum(s.foreignNet) ? s.foreignNet : 0;
  if (isNum(s.brokerBuySellDiff) && isNum(s.brokerMainNet)) {
    if (s.brokerBuySellDiff < 0 && s.brokerMainNet > 0)
      judge.push("家數差為負，賣的人多、買的人少，籌碼被少數主力收走，偏集中");
    else if (s.brokerBuySellDiff > 0 && s.brokerMainNet < 0)
      judge.push("家數差為正但主力在賣，籌碼趨於分散");
    else if (s.brokerBuySellDiff > 0 && s.brokerMainNet > 0 && isNum(cp) && cp > 3)
      judge.push("主力有買，但家數差為正，買盤比較分散，留意散戶追價");
    else if (s.brokerBuySellDiff < 0 && s.brokerMainNet < 0)
      judge.push("家數差為負但主力在賣，少數分點集中出貨，留意賣壓");
  }
  if (isNum(s.brokerMainNet) && s.brokerMainNet !== 0 && foreign !== 0) {
    if (Math.sign(s.brokerMainNet) === Math.sign(foreign))
      judge.push(s.brokerMainNet > 0
        ? "主力跟外資站在同一邊買，買盤比較有力"
        : "主力跟外資站在同一邊賣，賣壓比較重");
    else
      judge.push("主力跟外資方向不一致，先看接下來誰續買、誰續賣");
  } else if (foreign !== 0 && isNum(s.trustNet) && s.trustNet !== 0 &&
             Math.sign(foreign) !== Math.sign(s.trustNet)) {
    judge.push("外資與投信方向相反，法人看法分歧");
  }
  if (isNum(s.marginChange) && s.marginChange > 0 && isNum(cp) && cp > 3)
    judge.push("融資跟著增加，散戶開始追價，短線震盪會變大");
  else if (isNum(s.marginChange) && s.marginChange < 0 && isNum(cp) && cp > 0)
    judge.push("股價漲、融資反而減少，籌碼比較乾淨");
  if (isNum(s.shortMarginRatio) && s.shortMarginRatio >= 25 &&
      isNum(s.shortChange) && s.shortChange > 0)
    judge.push(`融券續增、券資比 ${fmt(s.shortMarginRatio, 1)}% 偏高，空方還沒退，軋空火種還在`);
  else if (isNum(s.shortMarginRatio) && s.shortMarginRatio >= 25 &&
           isNum(s.shortChange) && s.shortChange < 0 && isNum(cp) && cp > 0)
    judge.push(`券資比 ${fmt(s.shortMarginRatio, 1)}% 偏高、融券回補中，軋空力道推升股價`);
  const ppJudge = (pp, upText, downText) => {
    if (!isNum(pp)) return;
    if (pp >= 0.3) judge.push(upText);
    else if (pp <= -0.3) judge.push(downText);
  };
  ppJudge(isNum(s.foreignHoldingChangePp) ? s.foreignHoldingChangePp
          : (isNum(s.foreignHoldingRatio) && isNum(s.foreignHoldingPrevRatio)
             ? s.foreignHoldingRatio - s.foreignHoldingPrevRatio : null),
          "外資持股比比上月增加，外資這一個月有在加碼",
          "外資持股比比上月減少，外資這一個月偏向退場");
  ppJudge(isNum(s.bigHolder400ChangePp) ? s.bigHolder400ChangePp
          : (isNum(s.bigHolder400Ratio) && isNum(s.bigHolder400PrevRatio)
             ? s.bigHolder400Ratio - s.bigHolder400PrevRatio : null),
          "400張大戶持股比比上月增加，籌碼往大戶集中",
          "400張大戶持股比比上月減少，大戶持股有鬆動");
  if (!judge.length) judge.push("主力與外資方向還不明顯，先觀察買賣超是否延續");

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
  const verdict = below.length === 0 && above.length >= 3 ? "短中長期趨勢都偏多"
    : above.length === 0 && below.length >= 3 ? "短中長期趨勢都偏弱"
    : "趨勢還在整理，方向未明";
  const tech = techParts.length
    ? `技術面：股價${techParts.join("，")}，${verdict}。`
    : "技術面：均線資料累積中，暫未提供。";

  return `<div class="plain-body">
    <p>${head}${chip}${margin}${holds}</p>
    <p class="plain-judge">${judge.slice(0, 4).join("；")}。</p>
    <p class="plain-tech">${tech}</p>
    <p class="hint">${s.industry ? esc(s.industry) + "・" : ""}` +
    (META.dataDate ? `資料日期 ${esc(META.dataDate)}・` : "") +
    `籌碼白話分析依公開資料規則生成，僅供研究參考，非投資買賣建議。</p>
  </div>`;
}

/* ================= 主力買賣頁 ================= */
function mfRankPanel(title, rows, valueFn, formatFn) {
  const body = rows.length ? rows.map(s => `
    <tr class="mf-row" data-mf-code="${esc(s.code)}" title="點看籌碼白話分析">
      <td>${esc(s.code)}</td><td><button class="stock-link" data-stock="${esc(s.code)}">${esc(s.name)}</button></td>
      <td class="${cls(valueFn(s))}">${formatFn(valueFn(s))}</td>
      <td class="${cls(s.changePct)}">${signed(s.changePct)}%</td>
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
  const cov = META.branchCoverage || {};
  const dateNote = cov.date ? `，資料日期 ${esc(cov.date)}` : "";
  const head = `<div class="panel mf-panel"><h3>買賣家數差／分點主力</h3>
    <p class="hint" style="font-size:13px;line-height:1.8">
    家數差（負＝集中、正＝分散）、主力買賣超（分點前 15 名）、
    集中度（主力買賣超÷成交量）自動更新：
    目前涵蓋 ${covered.length}／${STOCKS.length} 檔${dateNote}。</p></div>`;
  if (!covered.length) return head;
  return head +
    mfRankPanel("買賣家數差排行（負＝最集中）", top(s => s.brokerBuySellDiff, 1),
      s => s.brokerBuySellDiff, v => signed(v, 0)) +
    mfRankPanel("分點主力買超排行（前 15 名合計）", top(s => s.brokerMainNet),
      s => s.brokerMainNet, v => signed(v, 0) + " 張") +
    mfRankPanel("分點集中度排行（主力買賣超÷成交量）", top(s => s.brokerConcentration),
      s => s.brokerConcentration, v => signed(v, 1) + "%");
}
function renderMainForce() {
  const cardsBox = $("#mf-cards"), flowBox = $("#mf-flow"),
        rankBox = $("#mf-rankings"), detail = $("#mf-detail");
  if (!cardsBox) return;
  if (!STOCKS.length) {
    cardsBox.innerHTML = ""; flowBox.innerHTML = "";
    rankBox.innerHTML = '<div class="panel"><p class="hint">尚無個股資料。</p></div>';
    return;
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
    mfRankPanel("外資持股比月增排行（vs 上月，百分點）", top(s => s.foreignHoldingChangePp),
      s => s.foreignHoldingChangePp, v => signed(v) + "pp") +
    mfRankPanel("400 張大戶持股比月增排行（vs 上月，百分點）", top(s => s.bigHolder400ChangePp),
      s => s.bigHolder400ChangePp, v => signed(v) + "pp") +
    branchPanels(top);

  const showDetail = (code) => {
    const s = STOCKS.find(x => x.code === code);
    if (s) detail.innerHTML = interpretStock(s);
  };
  rankBox.querySelectorAll("[data-mf-code]").forEach(row =>
    row.addEventListener("click", () => showDetail(row.dataset.mfCode)));
  const first = top(instOf, -1, 1)[0];
  if (first) showDetail(first.code);
}

/* ================= 每日彙整（籌碼放大鏡版式） =================
   標題「MMDD籌碼放大鏡」＋一句話標題、開頭總結、四段盤勢（台股大盤／
   台指期與夜盤／外資、主力與內資籌碼動向／美股、全球宏觀經濟與利率
   消息，各帶數字小標、數據段與白話判讀）、今晚與明日三大觀察重點、
   三策略分組（熱門籌碼／轉折策略／營收成長及法人佈局，逐檔籌碼白話
   分析）、重要金融與產業新聞。文章由 scripts/make_digest.py 依當日
   公開資料規則產生（data/digest.json 的 article）；舊格式彙整走備援版面。 */
function digestNewsHtml(d) {
  const newsCats = Object.keys(d.news || {});
  const sourcesHtml = (d.sources || []).map(src =>
    `<span class="tag">${esc(src.name)}：${src.ok ? `✓ ${src.count} 則` : "✗ " + esc(src.note || "未取得")}</span>`
  ).join(" ");
  const cats = newsCats.map(cat => {
    const items = d.news[cat] || [];
    return `<div class="panel"><h3>${esc(cat)}</h3>` + (items.length
      ? '<ul class="news-list">' + items.map(n => `<li>
          <a href="${esc(n.link)}" target="_blank" rel="noopener noreferrer">${esc(n.title)}</a>
          <span class="hint">${esc(n.source || "")}${n.publishedAt ? "・" + esc(n.publishedAt) : ""}</span>
        </li>`).join("") + "</ul>"
      : '<p class="hint">本類本次無新聞。</p>') + "</div>";
  }).join("");
  return `<div class="panel"><h3>重要金融與產業新聞
      <span class="hint">過去一天精選，標題與連結，點開看原文（版權屬原媒體）</span></h3>
      <p>${sourcesHtml}</p></div>
    <div class="mf-grid">${cats}</div>`;
}
function digestArchiveHtml(d) {
  const archiveHtml = (d.archive || []).length
    ? '<ul class="news-list">' + d.archive.map(a => `<li>
        <strong>${esc(a.date)}</strong> ${esc(a.headline || (a.summary && a.summary.headline) || "")}
        <span class="hint">產生於 ${esc(a.generatedAt || "")}</span></li>`).join("") + "</ul>"
    : '<p class="hint">尚無歷史彙整（每日 20:00 產生後逐日累積，保留最近 30 天）。</p>';
  return `<div class="panel"><h3>歷史彙整（最近 30 天）</h3>${archiveHtml}
    <p class="hint">${esc(d.note || "")}</p></div>`;
}
function renderDigest() {
  const box = $("#digest-body");
  if (!box) return;
  if (!DIGEST || !DIGEST.summary) {
    box.innerHTML = '<p class="hint">每日彙整尚未產生。正式站由 GitHub Actions ' +
      '每日台灣時間 20:00 自動產生 data/digest.json（籌碼放大鏡版式盤勢彙整＋策略個股＋財經新聞），' +
      '也可到 Actions 手動執行「每日彙整（盤勢＋新聞）」立即產生。</p>';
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
  const sectionsHtml = (a.sections || []).map(sec => `
    <section class="digest-section">
      <h3>${esc(sec.title)}<span class="hint">：</span><span class="sec-sub">${esc(sec.subtitle || "")}</span></h3>
      ${(sec.paragraphs || []).map(p => `<p>${esc(p)}</p>`).join("")}
      ${sec.verdict ? `<div class="digest-verdict"><span class="v-label">判讀</span>
        <p>${esc(sec.verdict)}</p></div>` : ""}
    </section>`).join("");
  const watchHtml = (a.watchPoints || []).length ? `
    <section class="digest-section"><h3>今晚與明日三大觀察重點</h3>
      <ol class="watch-list">${a.watchPoints.map((w, i) => `<li>
        <span class="watch-num">${i + 1}</span>
        <span><strong>${esc(w.title)}：</strong>${esc(w.body)}</span></li>`).join("")}
      </ol></section>` : "";
  const groupsHtml = (a.strategyGroups || []).map(g => `
    <div class="panel">
      <h3>${esc(g.name)}（${g.total} 檔） <span class="hint">${esc(g.desc || "")}</span></h3>
      ${(g.stocks || []).length ? g.stocks.map(snap => {
        const live = STOCKS.find(x => x.code === snap.code);
        const st = live || snap;
        return `<article class="strategy-stock">
          <div class="s-head"><span class="s-name">${esc(st.name)}
            <span class="hint">(${esc(st.code)})</span></span>
            ${st.industry ? `<span class="tag">${esc(st.industry)}</span>` : ""}
            <span class="s-price">${fmt(st.close)} 元
              <span class="${cls(st.changePct)}">${isNum(st.changePct) ? signed(st.changePct, 1) + "%" : ""}</span></span>
          </div>${interpretStock(st)}</article>`;
      }).join("") : `<p class="hint">今日無符合「${esc(g.name)}」條件的股票。</p>`}
      ${g.total > (g.stocks || []).length
        ? `<p class="hint">共 ${g.total} 檔符合，僅列前 ${(g.stocks || []).length} 檔；完整名單可在選股器套用對應策略查看。</p>` : ""}
    </div>`).join("");
  box.innerHTML = `
    <div class="panel">
      <p class="hint" style="margin:0">每晚 20:00 自動彙整・籌碼放大鏡版式
        ${d.sample ? '<span class="tag">範例資料</span>' : ""}</p>
      <h2 class="digest-title">${esc(a.title || ((d.date || "").slice(5).replace("-", "") + "籌碼放大鏡"))}</h2>
      <p class="digest-subtitle">${esc(a.headline || s.headline || "")}</p>
      <p class="hint">${esc(d.date || "")} 彙整・盤勢資料日期 ${esc(s.dataDate || "—")}・產生時間 ${esc(d.generatedAt || "")}</p>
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
    <div class="panel">${sectionsHtml}${watchHtml}</div>
    ${groupsHtml}
    <p class="hint chip-note">策略個股的主力（分點前15名）、買賣家數差與籌碼集中度自動更新並標示日期，未抓到者於白話分析中註明未提供。</p>
    ${digestNewsHtml(d)}
    ${digestArchiveHtml(d)}`;
}

/* 舊格式彙整（無 article 欄位）備援版面 */
function renderDigestLegacy(box) {
  const d = DIGEST, s = d.summary;
  const stockRows = (rows, valFn) => (rows || []).map(x => `<tr>
      <td>${esc(x.code)}</td><td><button class="stock-link" data-stock="${esc(x.code)}">${esc(x.name)}</button></td>
      <td>${fmt(x.close)}</td>
      <td class="${cls(x.changePct)}">${signed(x.changePct)}%</td>
      <td>${valFn(x)}</td></tr>`).join("") ||
    '<tr><td colspan="5" class="hint">資料未提供</td></tr>';
  const sectorList = (rows) => (rows || []).map(i =>
    `<div class="flow-row"><span class="name" style="width:130px">${esc(i.name)}</span>
     <span class="amt ${cls(i.changePct)}" style="width:auto">${signed(i.changePct)}%</span>
     <span class="hint">成交 ${fmt(i.turnoverValue, 0)} 億</span></div>`).join("") ||
    '<p class="hint">資料未提供</p>';
  const b = s.breadth || {}, m = s.margin;
  box.innerHTML = `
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
          <h3 style="margin-top:16px">融資融券（涵蓋 ${m ? m.covered : 0} 檔）</h3>
          ${m ? `<p>融資${m.marginChange >= 0 ? "增加" : "減少"} ${fmtInt(Math.abs(m.marginChange))} 張
                 （餘額 ${fmtInt(m.marginBalance)} 張）；融券${m.shortChange >= 0 ? "增加" : "減少"}
                 ${fmtInt(Math.abs(m.shortChange))} 張（餘額 ${fmtInt(m.shortBalance)} 張）</p>`
              : '<p class="hint">資料未提供</p>'}
        </div>
        <div><h3>產業強勢</h3>${sectorList(s.sectorStrong)}
          <h3 style="margin-top:16px">產業弱勢</h3>${sectorList(s.sectorWeak)}</div>
      </div>
    </div>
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
    <div class="panel"><h3>明日觀察 <span class="hint">依當日資料自動整理，非預測、非投資建議</span></h3>
      <ul class="news-list">${(s.tomorrowWatch || []).map(w => `<li>${esc(w)}</li>`).join("")}</ul>
    </div>
    ${digestNewsHtml(d)}
    ${digestArchiveHtml(d)}`;
}

/* ================= 站長審核管理 ================= */
async function renderAdmin() {
  const box = $("#admin-list");
  if (!db) { box.innerHTML = '<p class="hint">示範模式無審核資料。</p>'; return; }
  box.innerHTML = '<p class="hint">載入中…</p>';
  try {
    const snap = await db.collection("users").orderBy("createdAt", "desc").get();
    if (snap.empty) { box.innerHTML = '<p class="hint">尚無任何登入申請。</p>'; return; }
    const label = {pending: "待審核", approved: "已核准", rejected: "已拒絕"};
    box.innerHTML = snap.docs.map(doc => {
      const u = doc.data();
      const when = u.createdAt && u.createdAt.toDate ? u.createdAt.toDate().toLocaleString("zh-TW") : "";
      return `<div class="admin-row">
        <div class="who"><div class="em">${u.email || ""} ${u.displayName ? "（" + u.displayName + "）" : ""}</div>
        <div class="meta">申請時間：${when}</div></div>
        <span class="status ${u.status}">${label[u.status] || u.status}</span>
        ${u.status !== "approved" ? `<button class="btn-approve" data-approve="${doc.id}">核准</button>` : ""}
        ${u.status !== "rejected" ? `<button class="btn-reject" data-reject="${doc.id}">拒絕</button>` : ""}
      </div>`;
    }).join("");
    box.querySelectorAll("[data-approve]").forEach(b => b.addEventListener("click", async () => {
      await db.collection("users").doc(b.dataset.approve).update({status: "approved"});
      renderAdmin();
    }));
    box.querySelectorAll("[data-reject]").forEach(b => b.addEventListener("click", async () => {
      await db.collection("users").doc(b.dataset.reject).update({status: "rejected"});
      renderAdmin();
    }));
  } catch (e) {
    box.innerHTML = '<p class="hint">讀取失敗：' + e.message + "</p>";
  }
}

/* ================= 分頁切換 ================= */
$("#tabs").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-view]");
  if (!btn) return;
  $$("#tabs button").forEach(b => b.classList.toggle("active", b === btn));
  ["overview", "digest", "mainforce", "screener", "ranking", "watchlist", "admin", "detail"].forEach(v =>
    $("#view-" + v).hidden = v !== btn.dataset.view);
  if (btn.dataset.view === "admin") renderAdmin();
});


/* ================= 個股詳情：K線＋均線＋量分布＋大戶持股變化 ================= */
let KLINE = null, HOLDINGS_M = null, detailCode = null, detailDays = 260, prevView = "screener";
async function loadDetailData() {
  if (!KLINE) {
    try { KLINE = await (await fetch("data/kline.json", {cache: "no-cache"})).json(); }
    catch (e) { KLINE = {dates: [], series: {}}; }
  }
  if (!HOLDINGS_M) {
    try { HOLDINGS_M = await (await fetch("data/holdings_monthly.json", {cache: "no-cache"})).json(); }
    catch (e) { HOLDINGS_M = {foreign: {}, holders: {}}; }
  }
}
function showView(name) {
  ["overview","digest","mainforce","screener","ranking","watchlist","admin","detail"]
    .forEach(v => { const el = $("#view-" + v); if (el) el.hidden = v !== name; });
  $$("#tabs button").forEach(b => b.classList.toggle("active", b.dataset.view === name));
  window.scrollTo(0, 0);
}
async function openStock(code) {
  const s = STOCKS.find(x => x.code === code);
  if (!s) return;
  const cur = ["overview","digest","mainforce","screener","ranking","watchlist"]
    .find(v => !$("#view-" + v).hidden);
  if (cur) prevView = cur;
  detailCode = code;
  showView("detail");
  const cap = isNum(s.sharesOutstanding) ? fmt(s.sharesOutstanding / 100, 2) + " 億" : "—";
  $("#detail-head").innerHTML = `
    <div class="detail-title"><span class="detail-name">${esc(s.name)}</span>
      <span class="detail-code">${esc(s.code)}</span>
      <span class="tag">${esc(s.market || "")}</span>
      ${s.industry ? `<span class="tag">${esc(s.industry)}</span>` : ""}
      ${s.quarterLabel ? `<span class="tag">最新財報 ${esc(s.quarterLabel)}</span>` : ""}</div>
    <div class="detail-price ${cls(s.changePct)}">${fmt(s.close)}
      <span>${isNum(s.changePct) ? signed(s.changePct) + "%" : ""}</span></div>
    <div class="hint">資料日期 ${esc(META.dataDate || "")}・股本 ${cap}・成交量 ${isNum(s.volume) ? fmtInt(s.volume) + " 張" : "—"}
      ・本益比 ${fmt(s.pe)}・殖利率 ${isNum(s.dividendYield) ? fmt(s.dividendYield) + "%" : "—"}</div>`;
  $("#detail-hint").textContent = "載入中…";
  await loadDetailData();
  drawDetailChart();
  renderDetailHoldings(s);
  $("#detail-interp").innerHTML = interpretStock(s);
}
function maSeries(closes, n) {
  return closes.map((_, i) => i + 1 >= n
    ? closes.slice(i + 1 - n, i + 1).reduce((a, b) => a + b, 0) / n : null);
}
function drawDetailChart(hoverIdx = -1) {
  const cv = $("#detail-chart"), ctx = cv.getContext("2d");
  const dates = (KLINE && KLINE.dates) || [];
  const arr = (KLINE && KLINE.series && KLINE.series[detailCode]) || [];
  const rows = dates.map((d, i) => ({d, v: arr[i]})).filter(r => r.v && isNum(r.v[3]));
  const closesAll = rows.map(r => r.v[3]);
  const mas = {20: maSeries(closesAll, 20), 60: maSeries(closesAll, 60),
               120: maSeries(closesAll, 120), 240: maSeries(closesAll, 240)};
  const view = rows.slice(-detailDays), off = rows.length - view.length;
  const maColors = {20: "#f59e0b", 60: "#38bdf8", 120: "#a78bfa", 240: "#f472b6"};
  const maNames = {20: "20日線（月線）", 60: "季線（60日）", 120: "半年線（120日）", 240: "年線（240日）"};
  $("#detail-legend").innerHTML = Object.keys(mas).map(n => {
    const v = mas[n].at(-1);
    return `<span style="color:${maColors[n]}">— ${maNames[n]} ${isNum(v) ? fmt(v) : "累積中"}</span>`;
  }).join("");
  ctx.clearRect(0, 0, cv.width, cv.height);
  if (view.length < 2) { $("#detail-hint").textContent = "歷史資料累積中。"; return; }
  const dark = currentTheme() === "dark";
  ctx.fillStyle = dark ? "#0b1020" : "#ffffff"; ctx.fillRect(0, 0, cv.width, cv.height);
  const L = 150, R = cv.width - 70, T = 16, priceH = 380, volT = T + priceH + 24, volH = 110;
  let hi = -Infinity, lo = Infinity;
  view.forEach(r => { hi = Math.max(hi, r.v[1] ?? r.v[3]); lo = Math.min(lo, r.v[2] ?? r.v[3]); });
  Object.values(mas).forEach(m => m.slice(off).forEach(v => {
    if (isNum(v)) { hi = Math.max(hi, v); lo = Math.min(lo, v); } }));
  const pad = (hi - lo) * .06 || 1; hi += pad; lo -= pad;
  const X = i => L + i * (R - L) / Math.max(1, view.length - 1);
  const Y = v => T + (hi - v) / (hi - lo) * priceH;
  const bw = Math.max(1, (R - L) / view.length * .65);
  // 左側價格區間成交量分布（紅=上漲日量、綠=下跌日量）
  const bins = 24, binVol = Array.from({length: bins}, () => ({up: 0, dn: 0}));
  view.forEach((r, i) => {
    const b = Math.min(bins - 1, Math.max(0, Math.floor((r.v[3] - lo) / (hi - lo) * bins)));
    const upDay = i === 0 || r.v[3] >= view[i - 1].v[3];
    binVol[b][upDay ? "up" : "dn"] += r.v[4] || 0;
  });
  const maxBin = Math.max(1, ...binVol.map(b => b.up + b.dn));
  binVol.forEach((b, i) => {
    const y = Y(lo + (i + 1) / bins * (hi - lo)), h = priceH / bins - 1;
    const wUp = b.up / maxBin * (L - 46), wDn = b.dn / maxBin * (L - 46);
    ctx.fillStyle = "rgba(244,63,94,.75)"; ctx.fillRect(L - 40 - wUp, y, wUp, h);
    ctx.fillStyle = "rgba(34,197,94,.75)"; ctx.fillRect(L - 40 - wUp - wDn, y, wDn, h);
  });
  ctx.fillStyle = dark ? "#93a1bd" : "#64748b"; ctx.font = "12px sans-serif";
  ctx.fillText("量分布", 8, T + 10);
  // 格線與價格軸
  ctx.strokeStyle = dark ? "#24314f" : "#e2e8f0"; ctx.lineWidth = 1;
  for (let g = 0; g <= 4; g++) {
    const v = lo + (hi - lo) * g / 4, y = Y(v);
    ctx.beginPath(); ctx.moveTo(L, y); ctx.lineTo(R, y); ctx.stroke();
    ctx.fillText(fmt(v, v >= 100 ? 0 : 1), R + 8, y + 4);
  }
  // K線
  view.forEach((r, i) => {
    const [o, h, l, c] = [r.v[0] ?? r.v[3], r.v[1] ?? r.v[3], r.v[2] ?? r.v[3], r.v[3]];
    const up = c >= o;
    ctx.strokeStyle = ctx.fillStyle = up ? "#f43f5e" : "#22c55e";
    ctx.beginPath(); ctx.moveTo(X(i), Y(h)); ctx.lineTo(X(i), Y(l)); ctx.stroke();
    const y1 = Y(Math.max(o, c)), y2 = Y(Math.min(o, c));
    ctx.fillRect(X(i) - bw / 2, y1, bw, Math.max(1, y2 - y1));
  });
  // 均線
  Object.entries(mas).forEach(([n, m]) => {
    ctx.strokeStyle = maColors[n]; ctx.lineWidth = 1.8; ctx.beginPath();
    let started = false;
    m.slice(off).forEach((v, i) => {
      if (!isNum(v)) return;
      started ? ctx.lineTo(X(i), Y(v)) : ctx.moveTo(X(i), Y(v)); started = true;
    });
    ctx.stroke();
  });
  // 成交量柱
  const maxVol = Math.max(1, ...view.map(r => r.v[4] || 0));
  view.forEach((r, i) => {
    const up = i === 0 || r.v[3] >= view[i - 1].v[3];
    ctx.fillStyle = up ? "rgba(244,63,94,.8)" : "rgba(34,197,94,.8)";
    const h = (r.v[4] || 0) / maxVol * volH;
    ctx.fillRect(X(i) - bw / 2, volT + volH - h, bw, h);
  });
  ctx.fillStyle = dark ? "#93a1bd" : "#64748b";
  ctx.fillText(view[0].d, L, volT + volH + 18);
  const lastD = view.at(-1).d;
  ctx.fillText(lastD, R - ctx.measureText(lastD).width, volT + volH + 18);
  if (hoverIdx >= 0 && view[hoverIdx]) {
    const hx = X(hoverIdx), hy = Y(view[hoverIdx].v[3]);
    ctx.strokeStyle = "rgba(148,163,184,.85)"; ctx.lineWidth = 1; ctx.setLineDash([4,4]);
    ctx.beginPath(); ctx.moveTo(hx, T); ctx.lineTo(hx, volT + volH); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(L, hy); ctx.lineTo(R, hy); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "#f59e0b";
    ctx.beginPath(); ctx.arc(hx, hy, 5, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = "#fff"; ctx.lineWidth = 2; ctx.stroke();
  }
  DETAIL_STATE = {
    points: view.map((r, i) => {
      const [o, hh, ll, c, vol] = [r.v[0] ?? r.v[3], r.v[1] ?? r.v[3], r.v[2] ?? r.v[3], r.v[3], r.v[4]];
      const prev = i ? view[i-1].v[3] : (off ? closesAll[off-1] : c);
      const chg = c - prev, pct = prev ? chg / prev * 100 : 0;
      return {x: X(i), y: Y(c), html:
        `<div class="tip-date">${r.d}</div>` +
        `開 ${fmt(o)}　高 ${fmt(hh)}<br>低 ${fmt(ll)}　收 ${fmt(c)}<br>` +
        `<span class="${cls(chg)}">${signed(chg)}（${signed(pct)}%）</span>` +
        (isNum(vol) ? `<br>成交量 ${fmtInt(vol)} 張` : "")};
    }),
    redraw: (i) => drawDetailChart(i)
  };
  attachChartHover(cv, $("#detail-tip"), () => DETAIL_STATE);
  $("#detail-hint").textContent =
    `${view[0].d} ～ ${lastD}，共 ${view.length} 個交易日（歷史共 ${rows.length} 日，滑鼠移到圖上看當天）` +
    (rows.length < 240 ? "；年線需 240 日，歷史回補累積中" : "");
}
function renderDetailHoldings(s) {
  const months = [];
  const now = new Date((META.dataDate || "2026-12-17") + "T00:00:00");
  for (let i = 9; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    months.push(`${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, "0")}`);
  }
  const pick = (snaps) => months.map(mo => {
    const key = Object.keys(snaps || {}).filter(d => d.replace("-", "/").startsWith(mo)).sort().at(-1);
    return key && snaps[key] ? snaps[key][s.code] : null;
  });
  const foreign = pick(HOLDINGS_M && HOLDINGS_M.foreign);
  const holdersRaw = {};
  Object.entries((HOLDINGS_M && HOLDINGS_M.holders) || {}).forEach(([d, m]) => {
    holdersRaw[d] = {}; Object.entries(m || {}).forEach(([c, v]) =>
      holdersRaw[d][c] = (v && typeof v === "object") ? (v.big400 ?? v.ratio400 ?? null) : v);
  });
  const big = pick(holdersRaw);
  const cell = v => isNum(v) ? fmt(v) + "%" : "—";
  $("#detail-holdings").innerHTML =
    `<thead><tr><th>年度/月份</th>${months.map(m => `<th>${m}</th>`).join("")}</tr></thead>
     <tbody>
     <tr><td>外資持股比率</td>${foreign.map(v => `<td>${cell(v)}</td>`).join("")}</tr>
     <tr><td>董監持股比率</td>${months.map(() => "<td>—</td>").join("")}</tr>
     <tr><td>400張以上持股比率</td>${big.map(v => `<td>${cell(v)}</td>`).join("")}</tr>
     </tbody>`;
}
document.addEventListener("click", e => {
  const link = e.target.closest("[data-stock]");
  if (link) { openStock(link.dataset.stock); return; }
  if (e.target.id === "btn-detail-back") showView(prevView);
  const per = e.target.closest("#detail-periods button");
  if (per) {
    detailDays = Number(per.dataset.days);
    $$("#detail-periods button").forEach(b => b.classList.toggle("active", b === per));
    drawDetailChart();
  }
});

initAuth();
