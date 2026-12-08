/* Extension APIs stay here. Page scripts receive only view preferences. */
const webPages = ["http://*/*", "https://*/*"];
const attachmentJobs = new Map();

function webUrl(tab) {
  return /^https?:\/\//.test(tab?.url || "") ? new URL(tab.url) : null;
}

async function clearLegacyRegistrations() {
  const scripts = await chrome.scripting.getRegisteredContentScripts();
  const ids = scripts.filter(script => ["avv-main", "avv-bridge", "avv-site-bootstrap"].includes(script.id)).map(script => script.id);
  if (ids.length) await chrome.scripting.unregisterContentScripts({ ids });
}

async function bootstrap(tabId) {
  // Granted frames may already exist or be populated by a same-origin frame loader.
  await chrome.scripting.executeScript({
    target: { tabId, allFrames: true }, files: ["bootstrap.js"], world: "ISOLATED"
  });
}

async function bootstrapOpenTabs() {
  if ((await chrome.storage.local.get("paused")).paused) return;
  const tabs = await chrome.tabs.query({ url: webPages });
  await Promise.allSettled(tabs.map(tab => bootstrap(tab.id)));
}

async function attach(sender) {
  const key = `${sender.tab.id}:${sender.frameId}:${sender.documentId}`;
  if (attachmentJobs.has(key)) return attachmentJobs.get(key);
  const target = { tabId: sender.tab.id, documentIds: [sender.documentId] };
  const job = (async () => {
    const [frame] = await chrome.scripting.executeScript({
      target, world: "MAIN",
      func: () => ({
        http: ["http:", "https:"].includes(location.protocol),
        grid: [...document.querySelectorAll("qp-grid")].some(root => {
          const vm = root.au?.controller?.viewModel ?? root.au?.["qp-grid"]?.viewModel;
          return vm && Array.isArray(vm.rows) && Array.isArray(vm.visibleCols) &&
            typeof vm.getColumnKey === "function" && typeof vm.getCellElem === "function" &&
            typeof vm.setActiveRowIndex === "function";
        }),
        styled: window.__avvStylesApplied === true,
        installed: !!window.__acumaticaVerticalView
      })
    });
    if (!frame?.result?.http || !frame.result.grid) return false;
    if (!frame.result.installed) {
      if (!frame.result.styled) {
        await chrome.scripting.insertCSS({ target, files: ["styles.css"] });
        await chrome.scripting.executeScript({ target, world: "MAIN", func: () => { window.__avvStylesApplied = true; } });
      }
      await chrome.scripting.executeScript({ target, files: ["adapter.js", "main.js"], world: "MAIN" });
    }
    await chrome.scripting.executeScript({ target, files: ["bridge.js"], world: "ISOLATED" });
    return true;
  })().finally(() => attachmentJobs.delete(key));
  attachmentJobs.set(key, job);
  return job;
}

async function toggle(tab) {
  const url = webUrl(tab);
  if (!url) throw new Error("Open an Acumatica website first.");
  if ((await chrome.storage.local.get("paused")).paused) throw new Error("Resume Vertical View first.");
  const frames = await chrome.scripting.executeScript({
    target: { tabId: tab.id, allFrames: true }, world: "MAIN",
    args: [url.origin],
    func: origin => location.origin === origin ? window.__acumaticaVerticalView?.probe() ?? { count: 0 } : { count: 0 }
  });
  const candidates = frames.filter(frame => frame.result?.count > 0);
  candidates.sort((a, b) => Number(b.result.focused) - Number(a.result.focused) || b.result.lastInteraction - a.result.lastInteraction);
  if (!candidates.length) throw new Error("Open a supported Acumatica table first.");
  const candidate = candidates[0];
  if (!candidate.result.focused && !candidate.result.lastInteraction && candidates.length > 1) {
    throw new Error("Click a table, then switch views.");
  }
  const [result] = await chrome.scripting.executeScript({
    target: { tabId: tab.id, documentIds: [candidate.documentId] }, world: "MAIN",
    func: () => window.__acumaticaVerticalView?.toggle()
  });
  if (!result?.result?.ok) throw new Error(result?.result?.message || "Click a table, then switch views.");
  await chrome.action.setBadgeText({ tabId: tab.id, text: "" });
  return result.result;
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function handle(message) {
  switch (message.type) {
    case "status": {
      const tab = await activeTab();
      const url = webUrl(tab);
      const { paused = false } = await chrome.storage.local.get("paused");
      let active = false;
      let accent = "";
      if (url && !paused) {
        try {
          const results = await chrome.scripting.executeScript({
            target: { tabId: tab.id, allFrames: true }, world: "MAIN",
            args: [url.origin],
            func: origin => {
              if (location.origin !== origin) return null;
              const active = (window.__acumaticaVerticalView?.probe().count ?? 0) > 0;
              if (!active) return null;
              const grid = [...document.querySelectorAll("qp-grid.avv-enhanced")].find(node => node.getClientRects().length);
              if (!grid) return null;
              const style = getComputedStyle(grid);
              const accent = (style.getPropertyValue("--qp-primary-color") || style.getPropertyValue("--primary-color")).trim();
              return { active, accent: accent.length <= 80 && CSS.supports("color", accent) ? accent : "" };
            }
          });
          active = results.some(frame => frame.result?.active);
          accent = results.find(frame => frame.result?.accent)?.result.accent || "";
        } catch { /* The tab may have navigated. */ }
      }
      return { site: url?.host || "", active, accent, paused };
    }
    case "enable":
      await chrome.storage.local.set({ paused: false });
      await chrome.action.setBadgeText({ text: "" });
      await chrome.action.setTitle({ title: "Vertical View" });
      await bootstrapOpenTabs();
      return { ok: true };
    case "disable":
      await chrome.storage.local.set({ paused: true });
      await chrome.action.setBadgeText({ text: "Ⅱ" });
      await chrome.action.setTitle({ title: "Vertical View — paused" });
      return { ok: true };
    default:
      throw new Error("Unknown extension action.");
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.tab && sender.documentId && ["grid-detected", "frames-loaded", "check-access"].includes(message.type)) {
    (async () => {
      const url = webUrl(sender.tab);
      const allowed = !!url && sender.origin === url.origin;
      if (message.type === "check-access") return { allowed };
      const { paused = false } = await chrome.storage.local.get("paused");
      if (!allowed || paused) return { ok: false };
      if (message.type === "frames-loaded") {
        await bootstrap(sender.tab.id);
        return { ok: true };
      }
      return { ok: true, attached: await attach(sender) };
    })().then(respond, () => respond({ ok: false }));
    return true;
  }
  if (sender.url !== chrome.runtime.getURL("popup.html")) return;
  handle(message).then(result => respond({ result }), error => respond({ error: error.message }));
  return true;
});

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== "toggle-vertical-view") return;
  try {
    await toggle(tab?.id ? tab : await activeTab());
  } catch (error) {
    if (tab?.id) {
      await chrome.action.setBadgeText({ tabId: tab.id, text: "!" });
      await chrome.action.setBadgeBackgroundColor({ tabId: tab.id, color: "#a34217" });
      await chrome.action.setTitle({ tabId: tab.id, title: error.message });
    }
  }
});

chrome.runtime.onInstalled.addListener(() => clearLegacyRegistrations().then(bootstrapOpenTabs).catch(() => {}));
chrome.runtime.onStartup.addListener(() => bootstrapOpenTabs().catch(() => {}));
