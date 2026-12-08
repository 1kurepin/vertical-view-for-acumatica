(() => {
  if (!["http:", "https:", "about:"].includes(location.protocol) || globalThis.__avvBootstrap) return;
  globalThis.__avvBootstrap = true;
  let observer, pending = false, paused = false, readinessAttempts=0;
  // Acumatica also fills existing frames through its loader rather than an
  // ordinary URL navigation; those documents need discovery after frame load.
  document.addEventListener('load',event=>{
    if(paused || !['IFRAME','FRAME'].includes(event.target?.tagName))return;
    try{chrome.runtime.sendMessage({type:'frames-loaded'}).catch(()=>{});}catch{ /* Extension reloaded. */ }
  },true);
  function detect() {
    if (paused || pending || !document.querySelector("qp-grid")) return;
    pending = true;
    chrome.runtime.sendMessage({ type: "grid-detected" }).then(result => {
      pending = false;
      // main.js discovers further grids in this same document.
      if (result?.ok && result.attached) {observer.disconnect();readinessAttempts=0;}
      // A frame's native grid can initialize after its tag appears.
      // Retry only this readiness result, never a denied/failed injection.
      else if(result?.ok && !paused && readinessAttempts++<20)setTimeout(detect,250);
    }).catch(() => { pending = false; });
  }
  observer = new MutationObserver(records => {
    if (records.some(record => [...record.addedNodes].some(node => node.nodeType === 1 && (node.matches?.("qp-grid") || node.querySelector?.("qp-grid"))))) detect();
  });
  function watch() {
    // document.open/write replaces the root element but keeps the Document.
    observer.observe(document, { childList: true, subtree: true });
    detect();
    if(document.querySelector('iframe,frame')){
      try{chrome.runtime.sendMessage({type:'frames-loaded'}).catch(()=>{});}catch{ /* Extension reloaded. */ }
    }
  }
  chrome.storage.local.get("paused").then(data => { paused = data.paused === true; if (!paused) watch(); });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes.paused) return;
    paused = changes.paused.newValue === true;
    readinessAttempts=0;
    if (paused) observer.disconnect(); else watch();
  });
})();
