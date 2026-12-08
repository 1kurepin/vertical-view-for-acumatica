(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.AvvGridAdapter = api;
})(globalThis, () => {
  "use strict";
  const keyOf = (vm, col) => vm.getColumnKey?.(col) ?? col.key ?? col.field;
  const cellOf = (vm, row, col) => row?.cells?.[keyOf(vm, col)];
  function viewModel(element) {
    const vm = element?.au?.controller?.viewModel ?? element?.au?.["qp-grid"]?.viewModel;
    return vm && Array.isArray(vm.rows) && Array.isArray(vm.visibleCols) && typeof vm.getColumnKey === "function" ? vm : null;
  }
  function visibleCell(vm, row, col) {
    const cell = cellOf(vm, row, col);
    return !!cell && cell.visible !== false && col.visible !== false && col.state?.visible !== false;
  }
  function columns(vm, rows) {
    return vm.visibleCols.filter(col => {
      const key = keyOf(vm, col);
      return key && key !== vm.NotesKey && key !== vm.FilesKey && rows.some(row => visibleCell(vm, row, col));
    });
  }
  function rowKey(vm, row) {
    if (!vm.dataKeyNames?.length || row.fake || vm.isNewRow?.(row)) return null;
    const data = vm.getRowDataKey?.(row);
    if (!data || !Object.keys(data).length || Object.values(data).some(value => value == null)) return null;
    return JSON.stringify(Object.keys(data).sort().map(key => [key, data[key]]));
  }
  function masterKey(vm) {
    const service = vm.screenService;
    const name = service?.getGraphInfo?.()?.primaryView;
    const view = name && service?.model?.[name];
    const ids = view?.getRecordIds?.();
    return ids && Object.keys(ids).length ? JSON.stringify(Object.keys(ids).sort().map(key => [key, ids[key]])) : null;
  }
  function selectedRows(vm) {
    const selected = vm.rows.filter(row => row.selected && !row.fake && row.cells);
    const active = vm.getActiveRow?.() ?? vm.rows[vm.activeRowIndex];
    return selected.length ? selected : active && !active.fake && active.cells ? [active] : [];
  }
  function capture(vm, rows = selectedRows(vm)) {
    return { master: masterKey(vm), records: rows.map(row => ({ row, key: rowKey(vm, row) })) };
  }
  function resolve(vm, snapshot) {
    if (snapshot.master !== masterKey(vm)) return null;
    const rows = snapshot.records.map(record => {
      const matches = record.key === null ? vm.rows.filter(row => row === record.row) : vm.rows.filter(row => rowKey(vm, row) === record.key);
      return matches.length === 1 ? matches[0] : null;
    });
    return rows.every(Boolean) ? rows : null;
  }
  // undefined: ordinary/hidden field. null: a visible checkbox with no value.
  function checkboxState(vm, row, col) {
    if (!visibleCell(vm, row, col)) return undefined;
    const cell = cellOf(vm, row, col);
    if (cell.isPassword || col.state?.isPassword) return undefined;
    if (vm.getCellRenderType?.(col, cell, cell.value) !== "check-box" && !vm.cellIsCheckBox?.(cell, col)) return undefined;
    if (cell.value == null) return null;
    const value = vm.getTypedCellValue ? vm.getTypedCellValue(cell, col) : cell.value;
    if (value == null) return null;
    if (value === true || value === 1 || /^(true|1)$/i.test(value)) return true;
    if (value === false || value === 0 || /^(false|0)$/i.test(value)) return false;
    return null;
  }
  function checkboxLabel(vm, checked) {
    if (checked === null) return "Not set";
    return checked ? vm.Msg?.Yes ?? "Yes" : vm.Msg?.No ?? "No";
  }
  function display(vm, row, col) {
    if (!visibleCell(vm, row, col)) return "";
    const cell = cellOf(vm, row, col);
    // Mask before formatting/search/comparison/header generation. Never inspect a password's raw value.
    if (cell.isPassword || col.state?.isPassword) return "••••••";
    const checked = checkboxState(vm, row, col);
    if (checked !== undefined) return checkboxLabel(vm, checked);
    let text = cell.cellText;
    if (text == null) text = vm.getColumnDisplayText?.(col, cell.value, cell);
    if (text == null) {
      const options = cell.options ?? col.state?.options ?? col.valueItems?.items;
      text = options?.find(option => option.value === cell.value)?.text;
    }
    if (text == null) text = vm.getRawCellValue?.(cell.value) ?? cell.value;
    if (vm.getCellText) text = vm.getCellText(cell, col, row, text);
    const type = vm.getCellRenderType?.(col, cell, cell.value);
    if (col.renderEditorText && col.editorType && vm.getEditorDisplayText) text = vm.getEditorDisplayText(col, cell.value, text);
    if (cell.hrefText) text = cell.hrefText;
    if (text == null) return "";
    if (type === "html" && typeof document !== "undefined") {
      const template = document.createElement("template");
      template.innerHTML = String(text);
      template.content.querySelectorAll("script,style,iframe,object").forEach(node => node.remove());
      return template.content.textContent || "";
    }
    return String(text);
  }
  function isLink(vm, row, col) {
    if (!visibleCell(vm, row, col) || typeof vm.processCellClick !== "function") return false;
    const cell = cellOf(vm, row, col);
    if (cell.isPassword || col.state?.isPassword) return false;
    return vm.getCellRenderType?.(col, cell, cell.value) === "link" &&
      !!(col.linkCommand || col.state?.linkCommand || cell.href || col.viewName);
  }
  function editable(vm, row, col) {
    if (!visibleCell(vm, row, col) || col.allowFocus === false) return false;
    const cell = cellOf(vm, row, col);
    if (cell.isPassword || col.state?.isPassword) return false;
    if (typeof vm.isCellReadOnly !== "function" || vm.isCellReadOnly(cell, col)) return false;
    if (checkboxState(vm, row, col) !== undefined &&
      (!vm.cellIsCheckBox?.(cell, col) || typeof vm.switchCheckState !== "function")) return false;
    return !!(vm.isNewRow?.(row) ? vm.allowInsert : vm.allowUpdate);
  }
  function fieldList(vm, rows, query = "", sort = 0, differences = false) {
    const search = query.trim().toLocaleLowerCase();
    let result = columns(vm, rows).map(col => ({
      col, key: keyOf(vm, col), caption: col.caption || keyOf(vm, col), values: rows.map(row => display(vm, row, col))
    }));
    result = result.filter(field => (!search || [field.caption, ...field.values].some(value => String(value).toLocaleLowerCase().includes(search))) &&
      (!differences || rows.length < 2 || new Set(field.values).size > 1));
    if (sort) result.sort((a, b) => a.caption.localeCompare(b.caption, undefined, { sensitivity: "base" }) * (sort === 2 ? -1 : 1));
    return result;
  }
  function title(vm, row) {
    const explicit = vm.config?.verticalViewTitleFields ?? [];
    const fields = explicit.length ? explicit.map(name => vm.visibleCols.find(col => col.field === name || keyOf(vm, col) === name)).filter(Boolean) :
      columns(vm, [row]).filter(col => /(^|_)(inventoryid|inventorycd|description|descr|accountcd|linenbr)$/i.test(col.field ?? keyOf(vm, col))).slice(0, 2);
    const text = fields.map(col => display(vm, row, col)).filter(Boolean).join(" · ");
    return `#${vm.rows.indexOf(row) + 1}${text ? ` — ${text.slice(0, 140)}` : ""}`;
  }
  return { keyOf, cellOf, viewModel, visibleCell, columns, rowKey, masterKey, selectedRows, capture, resolve, checkboxState, display, isLink, editable, fieldList, title };
});
