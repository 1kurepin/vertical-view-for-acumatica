(() => {
  if (!["http:", "https:"].includes(location.protocol)) return;
  if (globalThis.__avvBridge) return;
  globalThis.__avvBridge = true;
  async function hasAccess() {
    try {
      return (await chrome.runtime.sendMessage({ type: "check-access" }))?.allowed === true;
    } catch { return false; }
  }
  const preferenceKey = "viewPreferences";
  async function sendPreferences() {
    try {
      if (!await hasAccess()) return;
      const data = await chrome.storage.local.get(preferenceKey);
      const preferences = Object.fromEntries(Object.entries(data[preferenceKey] || {}).filter(([key]) => key.startsWith(`${location.host}|`)));
      window.postMessage({ source: "avv-extension", type: "preferences", preferences }, location.origin);
    } catch { /* A page can outlive an extension reload; refreshing the page reconnects it. */ }
  }
  window.addEventListener("message", async event => {
    if (event.source !== window || event.origin !== location.origin || event.data?.source !== "avv-page") return;
    if (event.data.type === "ready") return sendPreferences();
    if (event.data.type !== "preference" || !await hasAccess()) return;
    const { key, sort, differences } = event.data;
    if (typeof key !== "string" || !key.startsWith(`${location.host}|`) || key.length > 200 || ![0, 1, 2].includes(sort) || typeof differences !== "boolean") return;
    const data = await chrome.storage.local.get(preferenceKey);
    const preferences = data[preferenceKey] || {};
    preferences[key] = { sort, differences };
    // Bound storage: preference keys contain screen/grid identities only, never record keys or search text.
    const entries = Object.entries(preferences).slice(-200);
    await chrome.storage.local.set({ [preferenceKey]: Object.fromEntries(entries) });
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.paused?.newValue === true) {
      window.postMessage({ source: "avv-extension", type: "disable" }, location.origin);
    }
    if (changes[preferenceKey]) sendPreferences();
  });
  // Pause can change while the service worker is attaching this frame.
  Promise.all([hasAccess(), chrome.storage.local.get("paused")]).then(([allowed, data]) => {
    if (!allowed || data.paused) window.postMessage({ source: "avv-extension", type: "disable" }, location.origin);
    else sendPreferences();
  }).catch(() => {});
})();
