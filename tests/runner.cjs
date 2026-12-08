const { chromium } = require("playwright");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const assert = require("node:assert/strict");

const runFile = promisify(execFile);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

// Fresh technical profile only. Never attach to an already running browser/profile.
async function launchExtension(extension, outputRoot, options = {}) {
  const profile = options.profile || path.join(outputRoot, `profile-${Date.now()}`);
  const channel = process.env.AVV_BROWSER || "chrome";
  const context = await chromium.launchPersistentContext(profile, {
    channel, executablePath: options.executablePath || process.env.AVV_BROWSER_EXECUTABLE,
    headless: options.headless ?? true,
    viewport: { width: 1440, height: 1000 },
    ignoreDefaultArgs: ["--disable-extensions"],
    args: ["--enable-unsafe-extension-debugging"],
  });
  try {
    // Chrome's documented unpacked-extension debugging interface replaces removed CLI sideload flags.
    const protocol = await context.browser().newBrowserCDPSession();
    const existing = await protocol.send("Extensions.getExtensions");
    const installed = existing.extensions.find(item => path.resolve(item.path).toLowerCase() === path.resolve(extension).toLowerCase());
    // Reinstall only this runner's unpacked package so source edits are picked up.
    // Application cookies in the same runner-owned profile remain untouched.
    if (installed) await protocol.send("Extensions.uninstall", { id: installed.id });
    const { id } = await protocol.send("Extensions.loadUnpacked", { path: extension });
    const { processInfo } = await protocol.send("SystemInfo.getProcessInfo");
    const ownership = { profile, channel, version: context.browser().version(), browserPid: processInfo.find(p => p.type === "browser")?.id, playwright: require("playwright/package.json").version };
    let worker = context.serviceWorkers().find(worker => worker.url().startsWith(`chrome-extension://${id}/`));
    if (!worker) {
      const started = context.waitForEvent("serviceworker", { timeout: 10000, predicate: worker => worker.url().startsWith(`chrome-extension://${id}/`) }).catch(() => null);
      // A reused, runner-owned profile can have a suspended MV3 worker. A normal
      // extension-page message wakes it without attaching another browser.
      const bootstrap = await context.newPage();
      await bootstrap.goto(`chrome-extension://${id}/popup.html`);
      worker = await started;
      await bootstrap.close();
      if (!worker) throw new Error("The runner extension's service worker did not start.");
    }
    return { context, worker, id, ownership, protocol };
  } catch (error) { await context.close(); throw error; }
}
async function openActionPopup(runner, page) {
  await page.bringToFront();
  const { protocol, id } = runner;
  const { targetInfos } = await protocol.send("Target.getTargets", { filter: [{ type: "tab", exclude: false }] });
  const matches = targetInfos.filter(tab => tab.url === page.url() && tab.embedderData?.tabActive === true);
  assert.equal(matches.length, 1, "The runner tab must be uniquely active.");
  await protocol.send("Extensions.triggerAction", { id, targetId: matches[0].targetId });
  const popupUrl = `chrome-extension://${id}/popup.html`;
  for (let attempt = 0; attempt < 30; attempt++) {
    const { targetInfos: targets } = await protocol.send("Target.getTargets");
    const matches = targets.filter(target => target.type === "page" && target.url === popupUrl);
    if (matches.length === 1) return matches[0].targetId;
    await delay(100);
  }
  throw new Error("The Chrome action popup was unavailable.");
}

async function evaluateActionPopup(runner, targetId, expression) {
  const { protocol } = runner;
  const { sessionId } = await protocol.send("Target.attachToTarget", { targetId, flatten: false });
  let listener, timer;
  try {
    const response = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("The action popup did not respond.")), 5000);
      listener = event => {
        if (event.sessionId !== sessionId) return;
        const message = JSON.parse(event.message);
        if (message.id === 1) resolve(message);
      };
      protocol.on("Target.receivedMessageFromTarget", listener);
    });
    await protocol.send("Target.sendMessageToTarget", {
      sessionId, message: JSON.stringify({
        id: 1, method: "Runtime.evaluate", params: { expression, userGesture: true, returnByValue: true }
      })
    });
    const message = await response;
    if (message.error || message.result.exceptionDetails) throw new Error("The popup action was unavailable.");
    return message.result.result.value;
  } finally {
    clearTimeout(timer);
    protocol.off("Target.receivedMessageFromTarget", listener);
    await protocol.send("Target.detachFromTarget", { sessionId }).catch(() => {});
  }
}

async function localhostConsent(runner, page, decision = "Allow") {
  assert.equal(new URL(page.url()).hostname, "localhost", "Consent automation is limited to the runner's localhost target.");
  const targetId = await openActionPopup(runner, page);
  for (let attempt = 0; attempt < 30; attempt++) {
    const clicked = await evaluateActionPopup(runner, targetId, `
      (() => {
        const button = document.querySelector("#grant");
        if (!button || button.hidden || !document.querySelector("#site").textContent.startsWith("localhost:")) return false;
        button.click();
        return true;
      })()
    `);
    if (!clicked) { await delay(100); continue; }
    await runFile("powershell.exe", ["-NoProfile", "-File", path.join(__dirname, "localhost-consent.ps1"),
      "-BrowserPid", String(runner.ownership.browserPid), "-Decision", decision], { windowsHide: true, timeout: 15000 });
    const expected = decision === "Allow";
    for (let poll = 0; poll < 30; poll++) {
      const granted = await runner.worker.evaluate(() => chrome.permissions.contains({ origins: ["http://localhost/*"] }));
      if (granted === expected) {
        await runner.protocol.send("Target.closeTarget", { targetId }).catch(() => {});
        return;
      }
      await delay(100);
    }
    throw new Error("The localhost permission state did not match the Chrome consent decision.");
  }
  throw new Error("The localhost grant control was unavailable in the real action popup.");
}

module.exports = { launchExtension, localhostConsent, openActionPopup, evaluateActionPopup };
