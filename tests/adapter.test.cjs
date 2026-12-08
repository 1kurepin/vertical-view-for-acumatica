const test = require("node:test");
const assert = require("node:assert/strict");
const A = require("../extension/adapter.js");

function fixture() {
  const vm = {
    rows: [], visibleCols: [{ field: "ID", caption: "ID" }, { field: "Description", caption: "Description", allowUpdate: true }, { field: "Secret", caption: "Secret" }, { field: "Hidden", caption: "Hidden", visible: false }],
    dataKeyNames: ["ID"], activeRowIndex: 0, allowUpdate: true, config: {},
    getColumnKey: col => col.field, getRowDataKey: row => ({ ID: row.cells.ID.value }), getActiveRow() { return this.rows[this.activeRowIndex]; },
    isCellReadOnly: (cell, col) => cell.readOnly ?? !col.allowUpdate,
    screenService: { getGraphInfo: () => ({ primaryView: "Document" }), model: { Document: { getRecordIds: () => ({ DocumentID: 1 }) } } }
  };
  vm.rows = [1, 2].map(ID => ({ cells: { ID: { value: ID }, Description: { value: `Record ${ID}`, cellText: `Formatted ${ID}` }, Secret: { value: "sensitive-not-for-display", isPassword: true }, Hidden: { value: "hidden-not-for-display" } } }));
  return vm;
}

test("TC-03 captures selected model rows, including rows absent from DOM", () => {
  const vm = fixture(); vm.rows[1].selected = true;
  assert.deepEqual(A.selectedRows(vm), [vm.rows[1]]);
  assert.equal(A.fieldList(vm, A.selectedRows(vm))[1].values[0], "Formatted 2");
});
test("TC-06 resolves replacement objects by stable keys, refuses duplicates/deletions/master changes", () => {
  const vm = fixture(), snapshot = A.capture(vm, vm.rows);
  vm.rows = structuredClone(vm.rows);
  assert.deepEqual(A.resolve(vm, snapshot), vm.rows);
  vm.rows.push(structuredClone(vm.rows[0]));
  assert.equal(A.resolve(vm, snapshot), null);
  vm.rows.pop(); vm.rows.pop();
  assert.equal(A.resolve(vm, snapshot), null);
  vm.screenService.model.Document.getRecordIds = () => ({ DocumentID: 2 });
  assert.equal(A.resolve(vm, snapshot), null);
});
test("TC-07 hidden/password values cannot leak through search, titles or comparison", () => {
  const vm = fixture(), fields = A.fieldList(vm, vm.rows);
  assert.equal(fields.some(field => field.key === "Hidden"), false);
  assert.deepEqual(fields.find(field => field.key === "Secret").values, ["••••••", "••••••"]);
  assert.equal(A.fieldList(vm, vm.rows, "sensitive-not-for-display").length, 0);
  assert.equal(A.fieldList(vm, vm.rows, "hidden-not-for-display").length, 0);
  assert.equal(A.editable(vm, vm.rows[0], vm.visibleCols[2]), false);
});
test("TC-04 search uses formatted text and differences uses displayed values", () => {
  const vm = fixture();
  assert.equal(A.fieldList(vm, vm.rows, "formatted 2")[0].key, "Description");
  assert.deepEqual(A.fieldList(vm, vm.rows, "", 1, true).map(field => field.key), ["Description", "ID"]);
});
test("TC-08 readonly enforcement follows native rules and row permission", () => {
  const vm = fixture();
  assert.equal(A.editable(vm, vm.rows[0], vm.visibleCols[1]), true);
  vm.rows[0].cells.Description.readOnly = true;
  assert.equal(A.editable(vm, vm.rows[0], vm.visibleCols[1]), false);
  vm.rows[0].cells.Description.readOnly = false; vm.allowUpdate = false;
  assert.equal(A.editable(vm, vm.rows[0], vm.visibleCols[1]), false);
});

test("TC-22 recognizes true, false and missing native Boolean values without treating row selection as a field", () => {
  const vm = fixture();
  const col = { field: "Billable", allowUpdate: true };
  vm.visibleCols.push(col);
  vm.getCellRenderType = candidate => candidate === col ? "check-box" : "text";
  vm.cellIsCheckBox = (cell, candidate) => candidate === col;
  vm.getTypedCellValue = cell => cell.value;
  vm.switchCheckState = () => {};
  const [first, second] = vm.rows;
  first.selected = true;
  first.cells.Billable = { value: "True" };
  second.cells.Billable = { value: "False", readOnly: true };
  assert.equal(A.checkboxState(vm, first, col), true);
  assert.equal(A.checkboxState(vm, second, col), false);
  assert.equal(A.editable(vm, first, col), true);
  assert.equal(A.editable(vm, second, col), false);
  assert.deepEqual(A.fieldList(vm, vm.rows, "", 0, true).find(field => field.key === "Billable").values, ["Yes", "No"]);
  second.cells.Billable.value = null;
  assert.equal(A.checkboxState(vm, second, col), null);
  assert.equal(A.display(vm, second, col), "Not set");
  assert.equal(A.checkboxState(vm, first, vm.visibleCols[0]), undefined);
  assert.equal(A.fieldList(vm, vm.rows).some(field => field.key === "Selected"), false);
  delete vm.switchCheckState;
  assert.equal(A.editable(vm, first, col), false, "An unavailable native checkbox action cannot be replaced with a synthetic edit.");
});
