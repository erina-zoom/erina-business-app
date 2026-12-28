(() => {
  "use strict";

  const APP_VERSION = "auto-update-v2-20261228";
  const VERSION_KEY = "erinaBusinessInstalledVersion";
  const SERVICE_WORKER_URL = "./service-worker.js?v=auto-update-v2-20261228";

  const connectionBanner = document.getElementById("connection-status");
  const updateBanner = document.getElementById("app-update-notice");
  const updateMessage = document.getElementById("app-update-message");
  const reloadButton = document.getElementById("app-update-reload");
  const dismissButton = document.getElementById("app-update-dismiss");

  function showUpdateNotice(message) {
    if (!updateBanner) return;
    if (updateMessage) updateMessage.textContent = message || "✅ アプリの新しい更新が利用できます。";
    updateBanner.hidden = false;
  }

  function updateConnectionStatus() {
    const online = navigator.onLine;
    if (connectionBanner) {
      connectionBanner.hidden = online;
      connectionBanner.textContent = online
        ? ""
        : "オフラインです。前回読み込んだ画面・商品情報と、このアカウントの端末内キャッシュを表示しています。";
    }
    window.dispatchEvent(new CustomEvent("erina:network-status", {
      detail: { online }
    }));
  }

  reloadButton?.addEventListener("click", () => window.location.reload());
  dismissButton?.addEventListener("click", () => {
    if (updateBanner) updateBanner.hidden = true;
  });

  try {
    const previousVersion = localStorage.getItem(VERSION_KEY);
    if (previousVersion && previousVersion !== APP_VERSION) {
      showUpdateNotice("✅ ERINA BUSINESSが更新されました。最新機能を反映できます。");
    }
    localStorage.setItem(VERSION_KEY, APP_VERSION);
  } catch (error) {
    console.warn("アプリのバージョン情報を保存できませんでした。", error);
  }

  updateConnectionStatus();
  window.addEventListener("online", updateConnectionStatus);
  window.addEventListener("offline", updateConnectionStatus);

  if (!("serviceWorker" in navigator)) {
    console.warn("このブラウザーはService Workerに対応していません。");
    return;
  }

  let hadControllerAtStart = Boolean(navigator.serviceWorker.controller);
  let automaticReloadStarted = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (hadControllerAtStart && !automaticReloadStarted) {
      automaticReloadStarted = true;
      // 新しいService Workerが制御を開始したら自動で最新版へ切り替える。
      window.location.reload();
      return;
    }
    hadControllerAtStart = true;
  });

  async function registerAndCheckForUpdates() {
    try {
      const registration = await navigator.serviceWorker.register(SERVICE_WORKER_URL, {
        scope: "./",
        updateViaCache: "none"
      });
      if (navigator.onLine) {
        await registration.update().catch(error => {
          console.warn("アプリ更新の確認に失敗しました。", error);
        });
      }
      return registration;
    } catch (error) {
      console.error("PWAの登録に失敗しました。", error);
      return null;
    }
  }

  let currentRegistration = null;
  registerAndCheckForUpdates().then(registration => {
    currentRegistration = registration;
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && navigator.onLine && currentRegistration) {
      currentRegistration.update().catch(error => {
        console.warn("アプリ更新の確認に失敗しました。", error);
      });
    }
  });

  window.setInterval(() => {
    if (navigator.onLine && currentRegistration) {
      currentRegistration.update().catch(() => {});
    }
  }, 5 * 60 * 1000);
})();
