const $ = id => document.getElementById(id);
async function request(type) {
  const response = await chrome.runtime.sendMessage({ type });
  if (response?.error) throw new Error(response.error);
  if (!response) throw new Error("Vertical View is unavailable.");
  return response.result;
}
async function refresh() {
  const status = await request("status");
  $("site").textContent = status.site;
  $("state").textContent = status.paused ? "Paused" : status.active ? "Ready" : "No table found";
  $("state").classList.toggle("ready", status.active);
  if (status.accent && CSS.supports("color", status.accent)) {
    document.documentElement.style.setProperty("--site-accent", status.accent);
  } else {
    document.documentElement.style.removeProperty("--site-accent");
  }
  $("enable").hidden = !status.paused;
  $("disable").hidden = status.paused;
  return status;
}
function report(text) { $("status").textContent = text; }
for (const type of ["enable", "disable"]) {
  $(type).addEventListener("click", async () => {
    $(type).disabled = true;
    try {
      await request(type);
      const status = await refresh();
      if (type === "enable" && !status.active) setTimeout(() => refresh().catch(() => {}), 700);
      report("");
    } catch (error) { report(error.message); }
    finally { $(type).disabled = false; }
  });
}
$("settings").addEventListener("click", () => chrome.runtime.openOptionsPage().catch(error => report(error.message)));
refresh().catch(error => report(error.message));
