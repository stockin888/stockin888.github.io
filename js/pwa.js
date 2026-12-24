/* PWA：註冊 service worker＋「安裝App」按鈕（Android/桌機 Chrome 跳系統安裝；iOS 顯示加入主畫面步驟） */
(function () {
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("sw.js").then(function (reg) {
        if (reg) reg.update().catch(function () {});
      }).catch(function () {});
      var swReloaded = false;
      navigator.serviceWorker.addEventListener("controllerchange", function () {
        if (swReloaded) return;
        try {
          if (sessionStorage.getItem("sw-reloaded") === "1") return;
          sessionStorage.setItem("sw-reloaded", "1");
        } catch (e) {}
        swReloaded = true;
        location.reload();
      });
    });
  }

  var btn = document.getElementById("btn-install");
  if (!btn) return;

  var standalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  if (standalone) return; /* 已用 App 模式開啟，不顯示安裝按鈕 */

  var deferred = null;
  window.addEventListener("beforeinstallprompt", function (e) {
    e.preventDefault();
    deferred = e;
    btn.hidden = false;
  });
  window.addEventListener("appinstalled", function () {
    deferred = null;
    btn.hidden = true;
  });

  var isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (isIOS) btn.hidden = false; /* iOS Safari 沒有安裝事件，靠手動加入主畫面 */

  btn.addEventListener("click", function () {
    if (deferred) {
      deferred.prompt();
      deferred.userChoice.then(function () { deferred = null; });
      return;
    }
    if (isIOS) {
      alert("把A+股票研究室加到主畫面（像App一樣用）：\n\n1. 用 Safari 開啟本站\n2. 點下方「分享」按鈕（方框加箭頭）\n3. 選「加入主畫面」\n4. 點「新增」\n\n之後從主畫面圖示開啟，就是全螢幕 App 模式。");
      return;
    }
    alert("安裝App：請用 Chrome 開啟本站，點網址列右邊的「安裝」圖示，或選單（⋮）→「安裝應用程式／加到主畫面」。");
  });
})();
