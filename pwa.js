(() => {
  "use strict";

  const APP_VERSION = "application-form-a4-fullbleed-20261224";
  const VERSION_KEY = "erinaBusinessInstalledVersion";
  const SERVICE_WORKER_URL = "./service-worker.js?v=application-form-a4-fullbleed-20261224";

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
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (hadControllerAtStart) {
      showUpdateNotice("✅ アプリの新しいバージョンを取得しました。『更新を反映』を押すと切り替わります。");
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
  }, 30 * 60 * 1000);
})();
