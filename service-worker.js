"use strict";

const SHELL_CACHE = "erina-business-shell-application-form-row-centering-member-number-v2-20261225";
const PRODUCT_CACHE = "erina-business-products-v1";
const VENDOR_CACHE = "erina-business-vendor-v1";
const PRODUCT_CACHE_KEY = new Request(new URL("__erina_cached_products__", self.registration.scope));

const SHELL_FILES = [
  "./",
  "./index.html",
  "./style.css?v=application-form-row-centering-member-number-v2-20261225",
  "./app.js?v=application-form-row-centering-member-number-v2-20261225",
  "./application-form.js?v=application-form-row-centering-member-number-v2-20261225",
  "./assets/erina-application-form-template-01.b64?v=application-form-row-centering-member-number-v2-20261225",
  "./assets/erina-application-form-template-02.b64?v=application-form-row-centering-member-number-v2-20261225",
  "./assets/erina-application-form-template-03.b64?v=application-form-row-centering-member-number-v2-20261225",
  "./assets/erina-application-form-template-04.b64?v=application-form-row-centering-member-number-v2-20261225",
  "./assets/erina-application-form-template-05.b64?v=application-form-row-centering-member-number-v2-20261225",
  "./assets/erina-application-form-template-06.b64?v=application-form-row-centering-member-number-v2-20261225",
  "./pwa.js?v=application-form-row-centering-member-number-v2-20261225",
  "./supabase.js",
  "./manifest.json?v=application-form-row-centering-member-number-v2-20261225",
  "./icons/erina-business.svg?v=application-form-row-centering-member-number-v2-20261225",
  "./icons/icon-192.png?v=application-form-row-centering-member-number-v2-20261225",
  "./icons/icon-512.png?v=application-form-row-centering-member-number-v2-20261225",
  "./icons/apple-touch-icon.png?v=application-form-row-centering-member-number-v2-20261225"
];

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    await cache.addAll(SHELL_FILES);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter(key => key.startsWith("erina-business-shell-") && key !== SHELL_CACHE)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

async function networkFirst(request, cacheName, cacheKey = request) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(request);
    if (response && (response.ok || response.type === "opaque")) {
      try {
        await cache.put(cacheKey, response.clone());
      } catch (cacheError) {
        console.warn("キャッシュ保存をスキップしました。", cacheError);
      }
    }
    return response;
  } catch (error) {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
    throw error;
  }
}

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);

  // 商品マスターはオンライン優先。通信できないときは最後に取得した商品一覧を返す。
  if (
    url.hostname === "erina-zoom.tomoya19980427goku.workers.dev" &&
    url.pathname === "/api/products"
  ) {
    event.respondWith(networkFirst(request, PRODUCT_CACHE, PRODUCT_CACHE_KEY));
    return;
  }

  // Supabase SDK本体を一度取得した後は、オフライン時にも読み込めるようにする。
  if (
    url.hostname === "cdn.jsdelivr.net" &&
    url.pathname.startsWith("/npm/@supabase/supabase-js@2")
  ) {
    event.respondWith(networkFirst(request, VENDOR_CACHE));
    return;
  }

  // GitHub Pages上のアプリ本体・画面・画像はネットワーク優先で最新化し、オフラインでは保存版を使う。
  if (url.origin === self.location.origin) {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response && response.ok) {
          const cache = await caches.open(SHELL_CACHE);
          try {
            await cache.put(request, response.clone());
          } catch (cacheError) {
            console.warn("アプリファイルのキャッシュ保存をスキップしました。", cacheError);
          }
        }
        return response;
      } catch (error) {
        const cached = await caches.match(request);
        if (cached) return cached;

        if (request.mode === "navigate") {
          const fallback = await caches.match(new URL("./index.html", self.registration.scope).href);
          if (fallback) return fallback;
        }
        throw error;
      }
    })());
  }
});
