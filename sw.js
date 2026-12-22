/* 致富軌跡888機器人 PWA service worker
   策略：頁面與資料 network-first（永遠先拿最新，離線才用快取），
   版本化靜態檔（css/js/圖示，網址帶 ?v=）cache-first。
   改版時同步更新 CACHE 版本字串，舊快取會在 activate 時清掉。 */
const CACHE = "tidebot-20261221ey";
const PRECACHE = [
  "./",
  "index.html",
  "manifest.webmanifest",
  "assets/icon-192.png",
  "assets/icon-512.png",
  "assets/icon-maskable-512.png",
  "assets/apple-touch-icon-180.png",
  "assets/aplus-logo.jpg"
];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(PRECACHE))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function putCache(req, res) {
  if (!res || !res.ok) return res;
  const len = Number(res.headers.get("content-length") || 0);
  if (len > 2 * 1024 * 1024) return res; /* 大檔（財務圖表等）不進快取，避免爆配額 */
  const copy = res.clone();
  caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
  return res;
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; /* Firebase/即時行情/字型走網路，不攔 */
  if (url.pathname.includes("/videos/")) return;   /* 影片不快取 */

  const isPage = req.mode === "navigate" || url.pathname.endsWith("/") || url.pathname.endsWith("index.html");
  const isData = url.pathname.includes("/data/") && url.pathname.endsWith(".json");

  if (isPage || isData) {
    /* network-first：線上永遠最新資料/版本，離線退回上次快取 */
    e.respondWith(
      fetch(req, {cache: "no-store"}).then((res) => putCache(req, res))
        .catch(() => caches.match(req, { ignoreSearch: isPage }).then((hit) => hit || caches.match("index.html")))
    );
    return;
  }

  /* 靜態檔 cache-first（網址帶版本號，改版自動換新）＋背景更新 */
  e.respondWith(
    caches.match(req).then((hit) => {
      const net = fetch(req, {cache: "no-store"}).then((res) => putCache(req, res)).catch(() => hit);
      return hit || net;
    })
  );
});
