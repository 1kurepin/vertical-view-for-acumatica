(() => {
  "use strict";
  if (!["http:", "https:"].includes(location.protocol)) return;
  if (window.__acumaticaVerticalView) return;
  const A = window.AvvGridAdapter;
  if (!A) return;
  const states = new Map();
  let lastState = null;
  let lastInteraction = 0;
  let preferences = {};
  let stopped = false;
  let scheduled = false;
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  };
  const button = (text, action, className = "avv-control") => {
    const node = el("button", className, text);
    node.type = "button";
    node.addEventListener("click", event => { event.stopPropagation(); action(event); });
    return node;
  };
  function buttonContent(node, text, name) {
    if (node.dataset.content === `${name}:${text}`) return;
    node.dataset.content = `${name}:${text}`;
    const paths = {
      vertical: "M8 3v18m-4-4 4 4 4-4M16 21V3m-4 4 4-4 4 4",
      horizontal: "M3 8h18m-4-4 4 4-4 4M21 16H3m4-4-4 4 4 4",
      sort: "M8 3v18m-4-4 4 4 4-4M15 5h6m-6 7h4m-4 7h2",
      differences: "M4 5h6m4 0h6M4 12h6m4 0h6M4 19h6m4 0h6M12 9l-2 3 2 3m2-6 2 3-2 3"
    };
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    svg.setAttribute("class", "avv-icon");
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", paths[name]);
    svg.append(path);
    node.replaceChildren(svg, el("span", "avv-button-label", text));
  }
  function visible(node) {
    if (!node?.isConnected || !node.getClientRects().length) return false;
    const style = getComputedStyle(node);
    return style.visibility !== "hidden" && style.display !== "none" && node.getBoundingClientRect().height > 0;
  }
  function supported(vm) {
    return vm && !vm.isDetached && !vm.config?.hidden && !vm.activePresentation && !vm.verticalView;
  }
  function busy(vm) {
    return vm.loadingStatus && vm.loadingStatus !== "in-sync" || vm.screenService?.isValid === false;
  }
  function remember(state) { lastState = state; lastInteraction = Date.now(); }
  function note(state, text) {
    state.status.textContent = text;
    clearTimeout(state.noteTimeout);
    state.noteTimeout = setTimeout(() => { if (!state.open) state.status.textContent = ""; }, 6000);
  }
  function preferenceId(state) {
    const screen = state.vm.getScreenID?.() || new URL(location.href).searchParams.get("ScreenId") || location.pathname;
    return `${location.host}|${screen}|${state.vm.gridId || state.vm.id || state.root.id}`.slice(0, 200);
  }
  function savePreference(state) {
    window.postMessage({ source: "avv-page", type: "preference", key: preferenceId(state), sort: state.sort, differences: state.differences }, location.origin);
  }
  function scrollPositions(state) {
    return [state.vm.elemContentWrap, state.vm.elemHeaderWrap].filter(Boolean).map(node => ({ node, left: node.scrollLeft, top: node.scrollTop }));
  }
  function opaqueBackground(root) {
    for (let node = root; node; node = node.parentElement) {
      const color = getComputedStyle(node).backgroundColor;
      if (/^rgb\(/.test(color) || /,\s*1\)$/.test(color)) return color;
    }
    return "#fff";
  }
  function fitVerticalView(state, rect) {
    const visibleHeight = Math.min(rect.height, Math.max(0, innerHeight - Math.max(0, rect.top) - 12));
    const availableHeight = innerHeight - 24, availableWidth = innerWidth - 24;
    const chromeHeight = Math.max(0, state.root.getBoundingClientRect().height - state.scroller.clientHeight);
    const neededHeight = Math.min(availableHeight, chromeHeight + state.scroller.scrollHeight);
    const growHeight = availableHeight > visibleHeight + 40 && (visibleHeight < Math.min(360, innerHeight * 0.65) || visibleHeight + 2 < neededHeight);
    const growWidth = availableWidth > rect.width + 40 && (rect.width < Math.min(720, innerWidth * 0.8) || state.scroller.scrollWidth > state.scroller.clientWidth + 2);
    if (growHeight || growWidth) {
      const space = el("div", "avv-placeholder");
      space.setAttribute("aria-hidden", "true");
      space.style.height = `${rect.height}px`;
      space.style.width = `${rect.width}px`;
      state.root.before(space);
      state.placeholder = space;
      state.root.classList.add("avv-auto-fit");
    }
    sizeColumns(state);
  }
  function sizeColumns(state) {
    if (!state.open) return;
    const label = innerWidth <= 600 ? 160 : 230;
    const width = Math.floor((state.scroller.clientWidth - label - 18) / Math.max(1, state.rows?.length || state.snapshot?.records.length || 1));
    // Fit more records when space is limited, while retaining readable text.
    state.panel.style.setProperty("--avv-record-width", `${Math.max(160, Math.min(240, width))}px`);
  }
  function restoreSize(state) {
    state.root.classList.remove("avv-auto-fit");
    state.placeholder?.remove();
    state.placeholder = null;
  }
  function installContextAction(state) {
    const { root, vm } = state;
    const element = root.querySelector(":scope > qp-context-menu");
    const menu = element?.au?.controller?.viewModel ?? element?.au?.["qp-context-menu"]?.viewModel;
    if (!Array.isArray(menu?.options) || menu.target !== vm.elemContentWrap ||
        typeof menu.onMenuShow !== "function" || typeof menu.onItemClick !== "function") return;

    const { options, onMenuShow, onItemClick } = menu;
    const label = el("span", "avv-native-context-label");
    buttonContent(label, "Vertical View", "vertical");
    const item = { id: "avv-open-context", type: "MenuButton", text: label.outerHTML, hidden: true };
    let snapshot;
    function show(args) {
      const tr = args.event?.target?.closest?.("tr[data-index]");
      const row = tr?.closest("qp-grid") === root ? vm.rows[Number(tr.dataset.index)] : null;
      const available = !state.open && !busy(vm) && row && !row.fake && row.cells;
      snapshot = null;
      item.hidden = !available;
      if (available) {
        const selection = A.selectedRows(vm);
        // The native menu can activate the clicked row. Preserve any existing selection first.
        snapshot = A.capture(vm, selection.some(record => record.selected) ? selection : [row]);
      }
      return onMenuShow.call(this, args);
    }
    function select(args) {
      if (args.item !== item) return onItemClick.call(this, args);
      const rows = snapshot && A.resolve(vm, snapshot);
      snapshot = null;
      if (rows && !state.open) toggle(state, rows);
      else if (!rows) note(state, "Records changed. Select records and try again.");
      return true;
    }
    options.push(item);
    menu.onMenuShow = show;
    menu.onItemClick = select;
    state.cleanups.push(() => {
      const index = options.indexOf(item);
      if (index >= 0) options.splice(index, 1);
      if (menu.onMenuShow === show) menu.onMenuShow = onMenuShow;
      if (menu.onItemClick === select) menu.onItemClick = onItemClick;
    });
    return true;
  }
  function showPopoverAt(popover, x, y) {
    if (!popover.matches(":popover-open")) popover.showPopover();
    const bounds = popover.getBoundingClientRect();
    popover.style.left = `${Math.max(4, Math.min(x, innerWidth - bounds.width - 4))}px`;
    popover.style.top = `${Math.max(4, Math.min(y, innerHeight - bounds.height - 4))}px`;
  }
  function addErrorMarker(state, cell, message) {
    const error = String(message);
    cell.title = error;
    const marker = button("!", () => {
      const popover = state.errorPopover;
      const rect = marker.getBoundingClientRect();
      popover.textContent = error;
      showPopoverAt(popover, rect.right, rect.bottom + 4);
    }, "avv-error-marker");
    marker.title = error;
    marker.setAttribute("aria-label", error);
    cell.append(marker);
  }
  function installReturnMenu(state) {
    const menu = el("div", "avv-return-menu");
    menu.popover = "auto";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "Vertical View actions");
    let destination;
    const action = button("", () => {
      menu.hidePopover();
      if (!state.open || destination?.snapshot !== state.snapshot || !finishEditor(state)) return;
      if (state.fields.some(field => field.key === destination.field)) {
        state.activeFieldKey = destination.field;
        state.activeRecord = destination.record;
      }
      close(state, true);
    }, "avv-control avv-return-action");
    action.setAttribute("role", "menuitem");
    action.autofocus = true;
    buttonContent(action, "Table View", "horizontal");
    menu.append(action);
    state.panel.append(menu);
    state.returnMenu = menu;
    state.scroller.addEventListener("contextmenu", event => {
      const row = event.target.closest("tbody tr[data-field-key]");
      if (!state.open || !row || !state.scroller.contains(row)) return;
      const cell = event.target.closest("td[data-record]");
      destination = {
        snapshot: state.snapshot,
        field: row.dataset.fieldKey,
        record: cell ? Number(cell.dataset.record) : state.activeRecord
      };
      event.preventDefault();
      event.stopPropagation();
      const anchor = (cell || row.querySelector("th")).getBoundingClientRect();
      const useAnchor = event.clientX === 0 && event.clientY === 0;
      showPopoverAt(menu, useAnchor ? anchor.left : event.clientX, useAnchor ? anchor.bottom : event.clientY);
    });
  }
  function install(root, vm) {
    const state = { root, vm, open: false, sort: 0, differences: false, query: "", activeField: 0, activeRecord: 0, cleanups: [], hidden: [] };
    root.classList.add("avv-enhanced");
    state.cleanups.push(() => root.classList.remove("avv-enhanced"));
    state.hasContextMenu = installContextAction(state);
    const toolbar = root.querySelector(".grid-top-toolbar .grid-right-toolbar-cont") || root.querySelector(".grid-top-bar") || root;
    state.toolbar = toolbar;
    state.toggle = button("", () => toggle(state), "avv-toggle");
    buttonContent(state.toggle, "Vertical View", "vertical");
    state.toggle.setAttribute("aria-pressed", "false");
    state.status = el("span", "avv-status");
    state.status.setAttribute("role", "status");
    toolbar.append(state.toggle, state.status);
    state.panel = el("section", "avv-panel");
    state.panel.hidden = true;
    state.panel.style.setProperty("--avv-opaque-surface", opaqueBackground(root));
    state.panel.setAttribute("aria-label", "Vertical View");
    const tools = el("div", "avv-tools");
    state.search = el("input", "avv-search");
    state.search.type = "search";
    state.search.placeholder = "Find a field or value…";
    state.search.setAttribute("aria-label", "Search fields and values");
    state.search.addEventListener("input", () => {
      if (!finishEditor(state)) return;
      state.query = state.search.value;
      render(state, true);
    });
    state.sortButton = button("", () => {
      if (!finishEditor(state)) return;
      state.sort = (state.sort + 1) % 3;
      savePreference(state); render(state, true);
    });
    state.diffButton = button("Differences only", () => {
      if (!finishEditor(state)) return;
      state.differences = !state.differences;
      savePreference(state); render(state, true);
    });
    buttonContent(state.diffButton, "Differences only", "differences");
    tools.append(state.search, state.sortButton, state.diffButton);
    state.scroller = el("div", "avv-scroller");
    state.scroller.tabIndex = 0;
    state.scroller.setAttribute("aria-label", "Records transposed into columns. Use arrow keys to navigate, Enter or F2 to edit, or Space to toggle a checkbox.");
    state.tools = tools;
    state.panel.append(tools, state.scroller);
    installReturnMenu(state);
    state.errorPopover = el("div", "avv-error-popover");
    state.errorPopover.popover = "auto";
    state.errorPopover.setAttribute("role", "status");
    state.panel.append(state.errorPopover);
    root.append(state.panel);
    // Avoid the underlying grid's horizontal keyboard handlers acting on the transposed UI.
    state.panel.addEventListener("keydown", event => { onKey(state, event); event.stopPropagation(); });
    const interaction = () => { cancelAnimationFrame(state.restoreFrame); remember(state); };
    root.addEventListener("pointerdown", interaction, true);
    root.addEventListener("focusin", interaction, true);
    root.addEventListener("keydown", interaction, true);
    state.cleanups.push(() => root.removeEventListener("pointerdown", interaction, true), () => root.removeEventListener("focusin", interaction, true), () => root.removeEventListener("keydown", interaction, true));
    const comparison = event => {
      if (state.open || !(event.ctrlKey || event.metaKey || event.shiftKey) || event.altKey || event.button !== 0) return;
      const target = event.target instanceof Element ? event.target : null;
      if (!target || target.closest("a,button,input,textarea,select,qp-inline-field,.avv-panel,.avv-toggle")) return;
      if (target.closest("td:not(.row-selector) .control-GridCheck, td:not(.row-selector) .control-GridUncheck")) return;
      const tr = target.closest("tr[data-index]");
      if (!tr || tr.closest("qp-grid") !== root) return;
      const index = Number(tr.dataset.index);
      const row = vm.rows[index];
      if (!row || row.fake || vm.editMode || busy(vm) || vm.config?.allowRowSelect === false || typeof vm.setRowSelected !== "function") return;
      const active = vm.getActiveRow?.();
      // Match the PoC: Shift replaces the range; Ctrl/Command+Shift adds it.
      if (event.shiftKey) {
        if (typeof vm.clearRowsSelection !== "function" || typeof vm.selectRowsRange !== "function") return;
        if (!event.ctrlKey && !event.metaKey) vm.clearRowsSelection(false);
        const anchor = vm.rows.indexOf(active);
        vm.selectRowsRange(anchor >= 0 ? anchor : index, index);
      } else {
        if (!vm.rows.some(record => record.selected) && active && active !== row) vm.setRowSelected(vm.rows.indexOf(active), true, false);
        vm.setRowSelected(index, !row.selected);
      }
      if (!active && row.selected) vm.setActiveRowIndex?.(index);
      event.preventDefault(); event.stopImmediatePropagation();
      remember(state);
    };
    root.addEventListener("click", comparison, true);
    state.cleanups.push(() => root.removeEventListener("click", comparison, true));
    // The normal editor's Enter/Tab can advance past the last row and insert a new record.
    // While transposed, bound navigation stays within the displayed records and fields.
    if (typeof vm.processEditKeyDown === "function") {
      const original = vm.processEditKeyDown;
      const hadOwn = Object.hasOwn(vm, "processEditKeyDown");
      const wrapped = function (event) {
        if (!state.open || !state.editing || !["Enter", "Tab"].includes(event.key) || event.altKey || event.ctrlKey || event.metaKey) return original.call(this, event);
        event.preventDefault(); event.stopImmediatePropagation();
        if (!finishEditor(state)) return false;
        const count = state.fields.length;
        let position = state.activeRecord * count + state.activeField + (event.shiftKey ? -1 : 1);
        position = Math.max(0, Math.min(state.rows.length * count - 1, position));
        state.activeRecord = Math.floor(position / count); state.activeField = position % count;
        (highlight(state, true) || state.scroller).focus({ preventScroll: true });
        return false;
      };
      vm.processEditKeyDown = wrapped;
      state.cleanups.push(() => {
        if (vm.processEditKeyDown !== wrapped) return;
        if (hadOwn) vm.processEditKeyDown = original; else delete vm.processEditKeyDown;
      });
    }
    states.set(root, state);
    updateToggleVisibility(state);
    return state;
  }
  function updateToggleVisibility(state) {
    const wrap = state.vm.elemContentWrap;
    state.toggle.hidden = !state.open && !!state.hasContextMenu && wrap?.clientWidth > 0 &&
      !!wrap.querySelector(".grid-content-table tr[data-index]") && wrap.scrollWidth <= wrap.clientWidth + 1;
    const noRecord = !state.open && !A.columns(state.vm, A.selectedRows(state.vm)).length;
    if (state.toggle.disabled !== noRecord) {
      state.toggle.disabled = noRecord;
      if (noRecord) state.toggle.setAttribute("aria-description", "Select a row in the table first.");
      else state.toggle.removeAttribute("aria-description");
    }
  }
  function hideOriginal(state) {
    // Keep the native virtual scroller laid out. Its one real editor stays bound in its original cell.
    const native = [...state.root.children].filter(node => node !== state.panel && (node.classList.contains("grid-content") || node.classList.contains("grid-header") || node.classList.contains("grid-pager")));
    for (const node of native) {
      state.hidden.push({ node, css: node.getAttribute("style"), aria: node.getAttribute("aria-hidden") });
      const rect = node.getBoundingClientRect();
      node.style.setProperty("position", "absolute", "important");
      node.style.setProperty("width", `${rect.width}px`, "important");
      node.style.setProperty("height", `${rect.height}px`, "important");
      node.style.setProperty("visibility", "hidden", "important");
      node.style.setProperty("pointer-events", "none", "important");
      // aria-hidden must not cover an active native editor; applied only to non-editor surfaces.
      if (!node.classList.contains("grid-content")) node.setAttribute("aria-hidden", "true");
    }
    state.root.classList.add("avv-open");
  }
  function restoreOriginal(state) {
    for (const { node, css, aria } of state.hidden) {
      if (css === null) node.removeAttribute("style"); else node.setAttribute("style", css);
      if (aria === null) node.removeAttribute("aria-hidden"); else node.setAttribute("aria-hidden", aria);
    }
    state.hidden = [];
    state.root.classList.remove("avv-open");
  }
  function toggle(state, rows = A.selectedRows(state.vm)) {
    cancelAnimationFrame(state.restoreFrame);
    remember(state);
    if (state.open) return close(state, true);
    const vm = state.vm;
    if (!supported(vm)) return fail(state, "This table layout is not supported.");
    if (busy(vm)) return fail(state, "Wait for the table to finish loading, then try again.");
    if (!rows.length || !A.columns(vm, rows).length) return { ok: true };
    if (rows.length > 12) return fail(state, "Select up to 12 records for vertical comparison.");
    const snapshot = A.capture(vm, rows);
    const entryRecord = Math.max(0, rows.indexOf(vm.getActiveRow?.()));
    const col = vm.getActiveColumn?.() ?? vm.visibleCols[vm.activeCellIndex];
    if (vm.editMode && !finishNativeEdit(state)) return { ok: false, message: state.status.textContent };
    state.snapshot = snapshot;
    state.scroll = scrollPositions(state);
    Object.assign(state, preferences[preferenceId(state)] || {});
    state.query = ""; state.search.value = "";
    state.activeRecord = entryRecord;
    state.activeFieldKey = col && A.keyOf(vm, col);
    // Reopening must reveal the native active field even if a saved differences filter hides it.
    if (state.differences && !A.fieldList(vm, rows, "", state.sort, true).some(field => field.key === state.activeFieldKey)) state.differences = false;
    state.activeField = 0;
    state.selectedFields = new Set();
    state.fieldAnchor = null;
    state.entryRect = state.root.getBoundingClientRect();
    state.entryFocus = document.activeElement;
    state.open = true;
    hideOriginal(state);
    state.panel.hidden = false;
    updateToggleVisibility(state);
    const actions = state.root.querySelector(":scope > .grid-top-bar > .grid-top-toolbar");
    (visible(actions) ? actions : state.tools).append(state.toggle);
    buttonContent(state.toggle, "Table View", "horizontal");
    state.toggle.setAttribute("aria-pressed", "true");
    state.status.textContent = "";
    state.tools.append(state.status);
    render(state, true);
    if (state.entryRect) state.scroller.focus({ preventScroll: true });
    return { ok: true };
  }
  function fail(state, message) { note(state, message); return { ok: false, message }; }
  function close(state, focus = false, reason = "") {
    if (!state.open) return { ok: true };
    if (!finishEditor(state)) return { ok: false, message: state.status.textContent };
    const position = { snapshot: state.snapshot, record: state.activeRecord, field: state.activeFieldKey };
    releaseEditor(state);
    state.open = false;
    state.entryRect = null;
    if (state.returnMenu.matches(":popover-open")) state.returnMenu.hidePopover();
    if (state.errorPopover.matches(":popover-open")) state.errorPopover.hidePopover();
    state.panel.hidden = true;
    restoreSize(state);
    restoreOriginal(state);
    buttonContent(state.toggle, "Vertical View", "vertical");
    state.toggle.setAttribute("aria-pressed", "false");
    state.toolbar.append(state.toggle, state.status);
    updateToggleVisibility(state);
    state.scroller.replaceChildren();
    for (const { node, left, top } of state.scroll || []) { node.scrollLeft = left; node.scrollTop = top; }
    if (reason) note(state, reason);
    if (focus) restoreNativePosition(state, position);
    return { ok: true };
  }
  function restoreNativePosition(state, position) {
    const vm = state.vm;
    vm.focus?.(true);
    const focusOwner = document.activeElement;
    const deadline = performance.now() + 2000;
    let applied = false;
    const restore = () => {
      if (stopped || state.open || states.get(state.root) !== state || A.viewModel(state.root) !== vm || !state.root.isConnected || document.activeElement !== focusOwner || performance.now() > deadline) return;
      const rows = A.resolve(vm, position.snapshot);
      if (!rows) return; // Never apply a stale cell to a different document or record.
      if (busy(vm)) { state.restoreFrame = requestAnimationFrame(restore); return; }
      const row = rows[position.record], col = vm.visibleCols.find(col => A.keyOf(vm, col) === position.field);
      if (!row || !col || !A.visibleCell(vm, row, col)) return;
      const rowIndex = vm.rows.indexOf(row), colIndex = vm.visibleCols.indexOf(col);
      if (!applied) {
        vm.setActiveRowIndex?.(rowIndex, true, colIndex);
        applied = true;
        if (vm.activeRowIndex !== rowIndex || vm.activeCellIndex !== colIndex) return;
        state.restoreFrame = requestAnimationFrame(restore);
        return;
      }
      if (vm.activeRowIndex !== rowIndex || vm.activeCellIndex !== colIndex) return; // Respect native navigation vetoes.
      const cell = vm.getCellElem?.(row, col);
      if (!cell) {
        // Same-row activation can be a native no-op when its virtual row is outside the DOM.
        const height = vm.getRowHeight?.();
        if (height > 0 && vm.elemContentWrap) vm.elemContentWrap.scrollTop = height * rowIndex;
        state.restoreFrame = requestAnimationFrame(restore);
        return;
      }
      vm.scrollIntoView?.(cell);
      const wrap = vm.elemContentWrap;
      if (wrap) {
        const pinned = cell.parentElement.querySelectorAll("td.row-selector, td.sticky-cell");
        const left = [...pinned].reduce((end, node) => Math.max(end, node.getBoundingClientRect().right), wrap.getBoundingClientRect().left) -
          wrap.getBoundingClientRect().left;
        centerCell(wrap, cell, 0, left, !cell.matches(".sticky-cell, .row-selector"));
      }
    };
    restore();
  }
  function render(state, force = false) {
    if (!state.open) return;
    const vm = state.vm;
    const updating = !!busy(vm);
    state.panel.setAttribute("aria-busy", String(updating));
    if (updating) return;
    const rows = A.resolve(vm, state.snapshot);
    if (!rows || !supported(vm)) {
      // A callback/document change must never commit input against a different record.
      releaseEditor(state);
      close(state, false, "Records changed. Select records and reopen Vertical View.");
      return;
    }
    const fields = A.fieldList(vm, rows, state.query, state.sort, state.differences);
    const visibleKeys = new Set(fields.map(field => field.key));
    for (const key of state.selectedFields) if (!visibleKeys.has(key)) state.selectedFields.delete(key);
    if (!visibleKeys.has(state.fieldAnchor)) state.fieldAnchor = null;
    const fingerprint = JSON.stringify([rows.map(row => [A.title(vm, row), row.error, row.errorLevel]), fields.map(field => [field.key, field.caption, field.values, rows.map(row => {
      const cell = A.cellOf(vm, row, field.col);
      return [cell?.error, cell?.errorLevel, A.checkboxState(vm, row, field.col), A.editable(vm, row, field.col), A.isLink(vm, row, field.col)];
    })])]);
    state.rows = rows;
    sizeColumns(state);
    state.fields = fields;
    const activeField = fields.findIndex(field => field.key === state.activeFieldKey);
    state.activeField = Math.max(0, activeField);
    buttonContent(state.sortButton, state.sort === 1 ? "Fields A–Z" : state.sort === 2 ? "Fields Z–A" : "Fields", "sort");
    state.sortButton.title = state.sort === 1 ? "Field order: A–Z. Click for Z–A." : state.sort === 2 ? "Field order: Z–A. Click for original order." : "Field order: original. Click for A–Z.";
    state.diffButton.setAttribute("aria-pressed", String(state.differences));
    state.diffButton.disabled = rows.length < 2;
    state.diffButton.title = rows.length < 2 ? "Select at least two records in Table View to compare their values." : "Hide fields whose displayed values are the same across all compared records.";
    if (!force && fingerprint === state.fingerprint) return;
    state.fingerprint = fingerprint;
    const scrollTop = state.scroller.scrollTop, scrollLeft = state.scroller.scrollLeft;
    const table = el("table", "avv-table");
    table.style.setProperty("--avv-record-count", String(rows.length));
    const widths = el("colgroup"), labelWidth = el("col");
    labelWidth.className = "avv-label-col";
    widths.append(labelWidth);
    rows.forEach(() => widths.append(el("col")));
    table.append(widths);
    const head = el("thead"), header = el("tr");
    header.append(el("th", "avv-field", "Field"));
    rows.forEach(row => {
      const th = el("th", "avv-record", A.title(vm, row));
      th.scope = "col";
      if (row.error) addErrorMarker(state, th, row.error);
      header.append(th);
    });
    head.append(header);
    const body = el("tbody");
    fields.forEach((field, fi) => {
      const tr = el("tr");
      tr.dataset.fieldKey = field.key;
      const label = el("th", "avv-field");
      const caption = el("button", "avv-field-caption", field.caption);
      caption.type = "button";
      label.scope = "row";
      if (field.col.required && vm.config?.markRequired) caption.append(el("span", "avv-required", " *"));
      if (field.col.toolTip) label.title = String(field.col.toolTip);
      caption.title = "Highlight field · Ctrl/⌘ to add or remove · Shift for a range";
      label.append(caption);
      label.addEventListener("click", event => {
        event.stopPropagation();
        if (!finishEditor(state)) return;
        selectFields(state, fi, event);
        state.activeField = fi;
        highlight(state);
      });
      tr.append(label);
      rows.forEach((row, ri) => {
        const cell = A.cellOf(vm, row, field.col);
        const td = el("td", "avv-cell");
        td.dataset.field = String(fi); td.dataset.record = String(ri);
        td.tabIndex = -1;
        const checked = A.checkboxState(vm, row, field.col);
        const editable = A.editable(vm, row, field.col);
        const canToggle = editable && !vm.isNewRow?.(row);
        td.classList.toggle("avv-readonly", !editable);
        if (!editable && A.visibleCell(vm, row, field.col)) {
          td.title = "Read-only";
          td.setAttribute("aria-description", "Read-only");
        }
        if (checked === undefined) {
          const value = field.values[ri];
          if (value && A.isLink(vm, row, field.col)) {
            const link = el("a", "avv-value avv-link", value);
            link.href = "#";
            link.addEventListener("click", event => followLink(state, field.key, ri, event));
            td.append(link);
          } else td.append(el("span", "avv-value", value));
        } else {
          const mark = el(canToggle ? "button" : "span", "avv-checkbox");
          const label = `${field.caption}: ${field.values[ri]}`;
          mark.dataset.checked = checked === null ? "mixed" : String(checked);
          mark.setAttribute("aria-label", canToggle ? label : `${label} (read-only)`);
          mark.title = mark.getAttribute("aria-label");
          if (canToggle) {
            mark.type = "button";
            mark.tabIndex = -1;
            mark.setAttribute("role", "checkbox");
            mark.setAttribute("aria-checked", String(checked === true));
            mark.addEventListener("click", event => {
              event.stopPropagation();
              startEditor(state, fi, ri);
            });
          } else {
            mark.setAttribute("role", "img");
          }
          td.append(mark);
        }
        if (cell?.error && A.visibleCell(vm, row, field.col)) addErrorMarker(state, td, cell.error);
        td.addEventListener("click", () => {
          if (!finishEditor(state)) return;
          state.activeField = fi; state.activeRecord = ri;
          highlight(state)?.focus({ preventScroll: true });
        });
        td.addEventListener("dblclick", event => {
          if (!event.target.closest("button.avv-checkbox, a.avv-link")) startEditor(state, fi, ri);
        });
        tr.append(td);
      });
      body.append(tr);
    });
    if (!fields.length) {
      const td = el("td", "avv-empty"); td.colSpan = rows.length + 1;
      const identical = state.differences && !state.query;
      const help = identical ? "Turn off Differences only to show all fields."
        : state.differences ? "Try another search or turn off Differences only." : "Try another search.";
      td.append(el("strong", "avv-empty-title", identical ? "No differences" : "No matching fields"),
        el("span", "avv-empty-help", help));
      const tr = el("tr"); tr.append(td); body.append(tr);
    }
    table.append(head, body);
    const hadCellFocus = state.scroller.contains(document.activeElement) && document.activeElement?.classList.contains("avv-cell");
    if (state.errorPopover.matches(":popover-open")) state.errorPopover.hidePopover();
    state.scroller.replaceChildren(table);
    state.scroller.scrollTop = scrollTop; state.scroller.scrollLeft = scrollLeft;
    state.activeField = Math.min(state.activeField, Math.max(0, fields.length - 1));
    if (state.entryRect) {
      const rect = state.entryRect;
      state.entryRect = null;
      fitVerticalView(state, rect);
      if (document.activeElement === state.entryFocus || state.root.contains(document.activeElement) ||
          document.activeElement === document.body) {
        (highlight(state, "center") || state.scroller).focus({ preventScroll: true });
      } else highlight(state);
    } else {
      const activeCell = highlight(state);
      if (hadCellFocus) activeCell?.focus({ preventScroll: true });
    }
    positionEditor(state);
  }
  function followLink(state, key, record, event) {
    event.preventDefault();
    event.stopPropagation();
    const vm = state.vm;
    if (!state.open || busy(vm) || !finishEditor(state)) return;
    const row = A.resolve(vm, state.snapshot)?.[record];
    const field = state.fields.findIndex(item => item.key === key);
    const col = state.fields[field]?.col;
    if (!row || !col || !A.isLink(vm, row, col)) return;
    state.activeField = field;
    state.activeRecord = record;
    highlight(state);
    // Use Acumatica's click dispatcher for link commands, selectors and URL targets.
    vm.processCellClick(event, vm.visibleCols.indexOf(col), row);
  }
  function selectFields(state, index, event) {
    const key = state.fields[index].key;
    const add = event.ctrlKey || event.metaKey;
    const anchor = state.fields.findIndex(field => field.key === state.fieldAnchor);
    if (event.shiftKey && anchor >= 0) {
      if (!add) state.selectedFields.clear();
      for (const field of state.fields.slice(Math.min(anchor, index), Math.max(anchor, index) + 1)) {
        state.selectedFields.add(field.key);
      }
      return;
    }
    const wasSelected = state.selectedFields.has(key);
    const onlySelected = state.selectedFields.size === 1;
    if (!add) state.selectedFields.clear();
    if (wasSelected && (add || onlySelected)) state.selectedFields.delete(key);
    else state.selectedFields.add(key);
    state.fieldAnchor = key;
  }
  function centerCell(wrap, cell, topInset = 0, leftInset = 0, horizontal = true) {
    const rect = cell.getBoundingClientRect();
    const clip = wrap.getBoundingClientRect();
    const width = Math.max(0, wrap.clientWidth - leftInset);
    const height = Math.max(0, wrap.clientHeight - topInset);
    if (horizontal) wrap.scrollLeft += rect.left - clip.left - leftInset - Math.max(0, (width - rect.width) / 2);
    wrap.scrollTop += rect.top - clip.top - topInset - Math.max(0, (height - rect.height) / 2);
  }
  function highlight(state, scroll = false) {
    if (state.fields?.[state.activeField]) state.activeFieldKey = state.fields[state.activeField].key;
    state.scroller.querySelectorAll("tbody tr[data-field-key]").forEach(row => {
      const selected = state.selectedFields.has(row.dataset.fieldKey);
      row.classList.toggle("avv-field-selected", selected);
      row.querySelector(".avv-field-caption").setAttribute("aria-pressed", String(selected));
    });
    state.scroller.querySelectorAll(".avv-active").forEach(node => node.classList.remove("avv-active"));
    const cell = state.scroller.querySelector(`td[data-field="${state.activeField}"][data-record="${state.activeRecord}"]`);
    cell?.classList.add("avv-active");
    if (scroll && cell) {
      // Scroll only this grid; leave room for its sticky record headings and field names.
      const rect = cell.getBoundingClientRect(), clip = state.scroller.getBoundingClientRect();
      const top = clip.top + (state.scroller.querySelector("thead")?.getBoundingClientRect().height || 0);
      const left = clip.left + (state.scroller.querySelector(".avv-field")?.getBoundingClientRect().width || 0);
      const bottom = clip.top + state.scroller.clientHeight, right = clip.left + state.scroller.clientWidth;
      if (scroll === "center") {
        centerCell(state.scroller, cell, top - clip.top, left - clip.left);
        return cell;
      }
      if (rect.top < top || rect.height > bottom - top) state.scroller.scrollTop += rect.top - top;
      else if (rect.bottom > bottom) state.scroller.scrollTop += rect.bottom - bottom;
      if (rect.left < left || rect.width > right - left) state.scroller.scrollLeft += rect.left - left;
      else if (rect.right > right) state.scroller.scrollLeft += rect.right - right;
    }
    return cell;
  }
  function onKey(state, event) {
    if (event.target === state.search || event.target.closest("button, a")) {
      if (event.key === "Escape" && event.target === state.search) {
        state.search.value = state.query = ""; render(state, true); state.scroller.focus(); event.preventDefault();
      }
      return;
    }
    let handled = true;
    let moveFocus = true;
    if (!state.fields?.length && !["Escape", "f", "F"].includes(event.key)) return;
    if (event.key === "ArrowDown") state.activeField = Math.min(state.fields.length - 1, state.activeField + 1);
    else if (event.key === "ArrowUp") state.activeField = Math.max(0, state.activeField - 1);
    else if (event.key === "ArrowRight") state.activeRecord = Math.min(state.rows.length - 1, state.activeRecord + 1);
    else if (event.key === "ArrowLeft") state.activeRecord = Math.max(0, state.activeRecord - 1);
    else if (event.key === "Home") state.activeField = 0;
    else if (event.key === "End") state.activeField = state.fields.length - 1;
    else if (event.key === "Enter" || event.key === "F2" ||
      (event.key === " " && state.scroller.querySelector(".avv-active .avv-checkbox"))) {
      startEditor(state, state.activeField, state.activeRecord);
      moveFocus = false;
    } else if (event.key === "Escape") { close(state, true); moveFocus = false; }
    else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") { state.search.focus(); moveFocus = false; }
    else handled = false;
    if (handled) {
      event.preventDefault();
      if (moveFocus) highlight(state, true)?.focus({ preventScroll: true });
    }
  }
  function startEditor(state, fi, ri) {
    const vm = state.vm, row = state.rows?.[ri], col = state.fields?.[fi]?.col;
    if (!row || !col || busy(vm)) return;
    if (!A.editable(vm, row, col)) return;
    if (vm.isNewRow?.(row)) return note(state, "Use Table View to edit a new record.");
    if (!finishEditor(state)) return;
    const isCheckbox = A.checkboxState(vm, row, col) !== undefined;
    const required = isCheckbox ? ["switchCheckState"] : ["beginEdit", "exitEditMode", "commitActiveCellChanges", "getCellElem"];
    if (!["setActiveRowIndex", "setActiveCellIndex", ...required].every(name => typeof vm[name] === "function")) {
      return note(state, "This table's editor is not supported. Use Table View to edit.");
    }
    state.activeField = fi; state.activeRecord = ri;
    state.activeFieldKey = A.keyOf(vm, col);
    const rowIndex = vm.rows.indexOf(row), colIndex = vm.visibleCols.indexOf(col);
    vm.setActiveRowIndex(rowIndex, !isCheckbox, colIndex);
    vm.setActiveCellIndex(colIndex, !isCheckbox);
    if (vm.activeRowIndex !== rowIndex || vm.activeCellIndex !== colIndex || busy(vm)) {
      note(state, "The table is updating. Try editing again when it finishes."); return;
    }
    const cell = A.cellOf(vm, row, col);
    if (isCheckbox) {
      vm.switchCheckState(cell, col, row);
      render(state, true);
      if (state.open) (highlight(state) || state.scroller).focus({ preventScroll: true });
      return;
    }
    vm.beginEdit();
    if (!vm.editMode) return note(state, "This cell cannot be edited in the table.");
    state.editing = { row, col, started: performance.now() };
    const wait = () => {
      if (!state.editing || !state.open || stopped) return;
      if (!vm.editMode) {
        const focusEndedInGrid = !document.activeElement || document.activeElement === document.body || state.root.contains(document.activeElement);
        releaseEditor(state);
        render(state, true);
        if (state.open && focusEndedInGrid) (highlight(state, true) || state.scroller).focus({ preventScroll: true });
        return;
      }
      positionEditor(state);
      if (!state.editor && performance.now() - state.editing.started > 2500) {
        vm.exitEditMode(false); releaseEditor(state);
        note(state, "The native editor is unavailable. Return to Table View to edit."); return;
      }
      state.editorFrame = requestAnimationFrame(wait);
    };
    state.editorFrame = requestAnimationFrame(wait);
  }
  function positionEditor(state) {
    if (!state.editing) return;
    const vm = state.vm;
    // The native keyboard lifecycle may move to another cell; follow it in transposed coordinates.
    const row = vm.getActiveRow?.(), col = vm.getActiveColumn?.();
    const ri = state.rows.indexOf(row), fi = state.fields.findIndex(field => field.col === col);
    if (ri < 0 || fi < 0) {
      // Native selector navigation can advance to a field hidden by the current filter.
      // Reveal the ordinary grid with its existing editor and pending input intact.
      releaseEditor(state);
      close(state, false, "The native editor moved outside the comparison. Continue in Table View.");
      return;
    }
    state.activeRecord = ri; state.activeField = fi;
    const target = highlight(state);
    const nativeCell = vm.getCellElem(row, col);
    const editor = nativeCell?.querySelector("qp-inline-field");
    if (!target || !editor) return;
    if (state.editor !== editor) {
      restoreEditorStyle(state);
      state.editor = editor; state.editorStyle = editor.getAttribute("style");
      state.editor.classList.add("avv-native-editor");
      state.editorFocused = false;
    }
    const rect = target.getBoundingClientRect(), clip = state.scroller.getBoundingClientRect();
    const inView = rect.bottom > clip.top + 28 && rect.top < clip.bottom && rect.right > clip.left + 80 && rect.left < clip.right;
    // A fixed-position native editor keeps bindings and native popup ownership in its original DOM.
    const errorSpace = parseFloat(getComputedStyle(target).getPropertyValue("--avv-error-space")) || 0;
    const styles = { position: "fixed", left: `${rect.left + 1}px`, top: `${rect.top + 1}px`, width: `${Math.max(56, rect.width - errorSpace - 2)}px`, height: `${rect.height - 2}px`, visibility: inView ? "visible" : "hidden", "pointer-events": "auto", "z-index": "1000", margin: "0", transform: "none" };
    for (const [name, value] of Object.entries(styles)) editor.style.setProperty(name, value, "important");
    if (!state.editorFocused) {
      state.editorFocused = true;
      setTimeout(() => { if (state.editor === editor && state.open) vm.inlineEditorVM?.focus?.(); }, 0);
    }
  }
  function restoreEditorStyle(state) {
    if (state.editor) {
      state.editor.classList.remove("avv-native-editor");
      if (state.editorStyle === null) state.editor.removeAttribute("style"); else state.editor.setAttribute("style", state.editorStyle);
    }
    state.editor = null;
  }
  function releaseEditor(state) {
    cancelAnimationFrame(state.editorFrame);
    restoreEditorStyle(state);
    state.editing = null;
    if (state.open) state.status.textContent = "";
  }
  function finishNativeEdit(state) {
    const vm = state.vm;
    if (!vm.editMode) return true;
    const canFinish = !busy(vm) && typeof vm.commitActiveCellChanges === "function" && typeof vm.exitEditMode === "function";
    if (canFinish) {
      vm.commitActiveCellChanges(true);
      vm.exitEditMode(false);
      if (!vm.editMode) return true;
    }
    note(state, "The table is still finishing this edit.");
    return false;
  }
  function finishEditor(state) {
    if (!state.editing) return true;
    if (!finishNativeEdit(state)) return false;
    releaseEditor(state);
    return true;
  }
  function dispose(state) {
    cancelAnimationFrame(state.restoreFrame);
    // Never commit pending business edits because a screen/site/extension is being torn down.
    releaseEditor(state);
    restoreSize(state);
    restoreOriginal(state);
    state.cleanups.forEach(cleanup => cleanup());
    clearTimeout(state.noteTimeout);
    state.panel.remove(); state.toggle.remove(); state.status.remove();
    states.delete(state.root);
    if (lastState === state) lastState = null;
  }
  function scan() {
    if (stopped) return;
    for (const [root, state] of states) {
      if (!root.isConnected || A.viewModel(root) !== state.vm) dispose(state);
    }
    for (const root of document.querySelectorAll("qp-grid")) {
      if (states.has(root)) continue;
      const vm = A.viewModel(root);
      if (supported(vm)) install(root, vm);
    }
    if (document.hidden) return;
    for (const state of states.values()) {
      updateToggleVisibility(state);
      if (state.open && visible(state.root)) {
        try { render(state); } catch { releaseEditor(state); close(state, false, "The table changed. Reopen Vertical View to continue."); }
      }
    }
  }
  const observer = new MutationObserver(records => {
    if (scheduled || stopped || !records.some(record => [...record.addedNodes, ...record.removedNodes].some(node => node.nodeType === 1 && (node.matches?.("qp-grid") || node.querySelector?.("qp-grid"))))) return;
    scheduled = true;
    setTimeout(() => { scheduled = false; scan(); }, 100);
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  const interval = setInterval(scan, 500);
  function message(event) {
    if (event.source !== window || event.origin !== location.origin || event.data?.source !== "avv-extension") return;
    if (event.data.type === "preferences") preferences = event.data.preferences || {};
    if (event.data.type === "disable") window.__acumaticaVerticalView.destroy();
  }
  window.addEventListener("message", message);
  window.__acumaticaVerticalView = {
    probe() {
      const available = [...states.values()].filter(state => supported(state.vm) && visible(state.root));
      const focused = document.hasFocus() && !["IFRAME", "FRAME"].includes(document.activeElement?.tagName);
      return { count: available.length, focused, lastInteraction: available.includes(lastState) ? lastInteraction : 0 };
    },
    toggle() {
      const available = [...states.values()].filter(state => supported(state.vm) && visible(state.root));
      const focusedRoot = document.activeElement?.closest?.("qp-grid");
      const focused = available.find(state => state.root === focusedRoot);
      const state = focused || (available.includes(lastState) && lastState) || (available.length === 1 && available[0]);
      if (!state) return { ok: false, message: "Click the table you want to switch, then use the shortcut." };
      return toggle(state);
    },
    destroy() {
      stopped = true; clearInterval(interval); observer.disconnect();
      for (const state of [...states.values()]) dispose(state);
      window.removeEventListener("message", message);
      delete window.__acumaticaVerticalView;
    }
  };
  scan();
  window.postMessage({ source: "avv-page", type: "ready" }, location.origin);
})();
