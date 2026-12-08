async function showShortcut() {
  const commands = await chrome.commands.getAll();
  const toggle = commands.find(command => command.name === "toggle-vertical-view");
  document.getElementById("shortcut").textContent = toggle?.shortcut || "Not assigned";
}
document.getElementById("change").addEventListener("click", () => chrome.tabs.create({ url: "chrome://extensions/shortcuts" }));
window.addEventListener("focus", showShortcut);
showShortcut();
