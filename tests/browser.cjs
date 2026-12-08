const { launchExtension, openActionPopup, evaluateActionPopup } = require("./runner.cjs");
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const assert = require("node:assert/strict");

(async () => {
  const root = path.resolve(__dirname, "..");
  const results = process.env.AVV_TEST_OUTPUT || path.join(root, "test-results");
  await fs.mkdir(results, { recursive: true });
  const server = http.createServer(async (req, res) => {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    if (req.url === "/shell") return res.end('<!doctype html><html><body><h1>Late frame shell</h1><iframe id="screen" style="width:1100px;height:780px"></iframe><script>setTimeout(()=>document.querySelector("iframe").src="/fixture",700)</script></body></html>');
    if (req.url === "/shell-write") return res.end('<!doctype html><html><body><h1>Written frame shell</h1><iframe id="screen" style="width:1100px;height:780px"></iframe><script>setTimeout(async()=>{const html=await(await fetch("/fixture")).text();const d=document.querySelector("iframe").contentWindow.document;d.open();d.write(html);d.close();},700)</script></body></html>');
    if (req.url === "/plain") return res.end('<!doctype html><html><body><h1>Ordinary page, no Acumatica grid</h1></body></html>');
    res.end(await fs.readFile(path.join(__dirname, "fixture.html")));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://localhost:${server.address().port}/fixture`;
  // Test the exact release manifest, including automatic grid discovery.
  const extension = path.join(results, "extension");
  await fs.cp(path.join(root, "extension"), extension, { recursive: true });
  let launched;
  try { launched = await launchExtension(extension, results, { headless: false }); }
  catch (error) { server.close(); throw error; }
  const { context, worker, id, ownership, protocol } = launched;
  const protocolClosePopup = targetId => protocol.send("Target.closeTarget", { targetId }).catch(() => {});
  const reports = [];
  const check = async (id, action) => { await action(); reports.push({ id, result: "PASS", evidence: "synthetic browser fixture" }); console.log(`${id} PASS`); };
  try {
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(url);
    await check("TC-21/automatic-discovery", async () => {
      const manifest = await worker.evaluate(() => chrome.runtime.getManifest());
      assert.deepEqual(manifest.host_permissions, ["http://*/*","https://*/*"]);
      assert.equal(manifest.optional_host_permissions, undefined);
      await page.locator(".avv-toggle").waitFor();
      const other = await context.newPage();
      await other.goto(url.replace("localhost", "127.0.0.1"));
      await other.locator(".avv-toggle").waitFor();
      await other.close();
      assert.deepEqual(await worker.evaluate(() => chrome.scripting.getRegisteredContentScripts()), []);
    });
    await check("TC-01", async () => {
      await page.waitForTimeout(1100);
      assert.equal(await page.locator(".avv-toggle").count(), 1);
      const popup = await context.newPage();
      await popup.goto(`chrome-extension://${id}/popup.html`);
      assert.equal(await popup.locator("h1").textContent(), "Vertical View");
      await popup.close(); await page.bringToFront();
    });
    await check("TC-16/range-selection", async () => {
      const cell = index => page.locator(`.grid-content tr[data-index="${index}"] td`).nth(2);
      const selected = () => page.evaluate(() => fixtureGrid.rows.flatMap((r,i) => r.selected ? [i] : []));
      await cell(1).click();
      await cell(4).click({ modifiers: ["Control"] });
      assert.deepEqual(await selected(), [1,4]);
      await cell(3).click({ modifiers: ["Shift"] });
      assert.deepEqual(await selected(), [1,2,3], "Shift replaces earlier selection from the active row.");
      await page.locator(".avv-toggle").click();
      assert.equal(await page.locator(".avv-record").count(), 3);
      await page.locator(".avv-toggle").click();
      await cell(0).click({ modifiers: ["Shift"] });
      assert.deepEqual(await selected(), [0,1], "Reverse range keeps the active-row anchor.");
      await cell(4).click({ modifiers: ["Control", "Shift"] });
      assert.deepEqual(await selected(), [0,1,2,3,4], "Ctrl+Shift adds the range.");
      await cell(2).click({ modifiers: ["Control"] });
      assert.deepEqual(await selected(), [0,1,3,4], "Ctrl still toggles an individual record.");
      await cell(4).evaluate(n => { const selector=document.createElement("td"); selector.className="row-selector"; n.parentElement.append(selector); });
      await page.locator('tr[data-index="4"] .row-selector').click({ modifiers: ["Shift"] });
      assert.deepEqual(await selected(), [1,2,3,4], "Row selectors use the same range behavior as data cells.");
      await page.evaluate(() => { fixtureGrid.clearRowsSelection(); fixtureGrid.activeRowIndex=-1; });
      await cell(2).click({ modifiers: ["Shift"] });
      assert.deepEqual(await selected(), [2], "Without an active row, start with the clicked record.");
      assert.equal(await page.evaluate(() => fixtureGrid.activeRowIndex), 2);
      await page.evaluate(() => { fixtureGrid.setActiveRowIndex(59); fixtureGrid.activeRowIndex=0; fixtureGrid.clearRowsSelection(); });
      await cell(59).click({ modifiers: ["Shift"] });
      assert.equal((await selected()).length,60,"Range selection includes loaded records outside the rendered viewport.");
      await page.locator(".avv-toggle").click();
      assert.equal(await page.locator(".avv-panel").isVisible(),false);
      assert.match(await page.locator(".avv-status").innerText(),/up to 12/);
      await page.evaluate(() => { fixtureGrid.clearRowsSelection(); fixtureGrid.activeRowIndex=0; });
    });
    await check("TC-03", async () => {
      await page.evaluate(() => { fixtureGrid.rows[0].selected = true; fixtureGrid.rows[59].selected = true; });
      await page.locator(".avv-toggle").click();
      assert.equal(await page.locator(".avv-record").count(), 2);
      assert.match(await page.locator(".avv-panel").innerText(), /60\.00/);
    });
    await check("TC-15/field-highlight", async () => {
      const caption = name => page.getByRole("button", { name, exact: true });
      await caption("Quantity").click();
      assert.equal(await caption("Quantity").getAttribute("aria-pressed"), "true");
      assert.equal(await page.locator(".avv-field-selected td").count(), 2);
      const backgrounds = await page.locator(".avv-field-selected > *").evaluateAll(cells => cells.map(n => getComputedStyle(n).backgroundImage));
      assert.equal(new Set(backgrounds).size, 1, "Field label and both records share the selection band.");
      await page.getByRole("button", { name: /^Fields/ }).click();
      assert.equal(await page.locator(".avv-field-selected th").innerText(), "Quantity", "Sorting follows the field key.");
      await page.evaluate(() => { fixtureGrid.rows=structuredClone(fixtureGrid.rows); fixtureGrid.rows[0].cells.Qty.cellText="2.00"; });
      await page.waitForTimeout(650);
      assert.equal(await caption("Quantity").getAttribute("aria-pressed"), "true", "Model refresh retains the same highlighted field.");
      await page.screenshot({ path: path.join(results, "field-highlight-comparison.png") });
      await caption("Quantity").click();
      assert.equal(await page.locator(".avv-field-selected").count(), 0);
      await caption("Quantity").press("Enter");
      assert.equal(await caption("Quantity").getAttribute("aria-pressed"), "true");
      await caption("Quantity").press("Space");
      assert.equal(await page.locator(".avv-field-selected").count(), 0);
      await caption("Same value").click();
      await page.getByRole("button", { name: "Differences only", exact: true }).click();
      assert.equal(await page.locator(".avv-field-selected").count(), 0, "Filtering a field out clears its band.");
      await page.getByRole("button", { name: "Differences only", exact: true }).click();
      assert.equal(await caption("Same value").getAttribute("aria-pressed"), "false");
      await page.getByRole("button", { name: /^Fields/ }).click();
      await page.getByRole("button", { name: /^Fields/ }).click();
    });
    await check("TC-04", async () => {
      await page.locator(".avv-search").fill("60.00");
      assert.equal(await page.locator(".avv-table tbody tr").count(), 1);
      await page.locator(".avv-search").fill("");
      await page.getByRole("button", { name: "Differences only", exact: true }).click();
      assert.doesNotMatch(await page.locator(".avv-table tbody").innerText(), /Same value/);
      await page.getByRole("button", { name: "Differences only", exact: true }).click();
    });
    await check("TC-11/sticky-header", async () => {
      await page.evaluate(() => {
        document.querySelector('qp-grid').style.setProperty('--surface-secondary','rgba(30,70,90,0.08)');
        document.querySelector('.avv-scroller').style.maxHeight='130px';
      });
      const before = await page.locator('.avv-table thead th').first().boundingBox();
      await page.locator('.avv-scroller').evaluate(n => { n.scrollTop=120; });
      const after = await page.locator('.avv-table thead th').first().boundingBox();
      assert.ok(Math.abs(before.y-after.y)<1, 'The record headings stay fixed.');
      const header = await page.locator('.avv-table thead th').first().evaluate(n => {
        const style=getComputedStyle(n), r=n.getBoundingClientRect();
        return {color:style.backgroundColor,topmost:document.elementFromPoint(r.left+10,r.top+10)===n};
      });
      assert.match(header.color,/^rgb\(/, 'A translucent theme token must have a fully opaque backing.');
      assert.equal(header.topmost,true);
      await page.screenshot({path:path.join(results,'sticky-header.png')});
      await page.locator('.avv-scroller').evaluate(n=>{n.scrollTop=0;n.style.maxHeight='';});
    });
    await check("TC-07", async () => {
      assert.doesNotMatch(await page.locator(".avv-panel").innerText(), /fixture-secret|invisible-secret|Hidden field/);
      await page.locator(".avv-toggle").click();
      await page.evaluate(() => { fixtureGrid.rows.forEach(r => r.selected=false); fixtureGrid.activeRowIndex=1; });
      await page.locator(".avv-toggle").click();
      assert.match(await page.locator(".avv-panel").innerText(), /<img src=x/);
      assert.equal(await page.locator(".avv-panel img").count(), 0);
      assert.equal(await page.evaluate(() => window.hostileExecuted), undefined);
    });
    await check("TC-08", async () => {
      const description = page.locator(".avv-table tbody tr").filter({ has: page.locator("th", { hasText: /^Description$/ }) }).locator("td");
      await description.dblclick();
      const input = page.locator("qp-inline-field input");
      await input.waitFor({ state: "visible" });
      await input.fill("Synthetic edited text");
      await input.press("Enter");
      await page.waitForTimeout(650);
      assert.equal(await page.evaluate(() => fixtureGrid.rows[1].cells.Description.value), "Synthetic edited text");
      await description.dblclick();
      await input.fill("Cancel this");
      await input.press("Escape");
      assert.equal(await page.evaluate(() => fixtureGrid.rows[1].cells.Description.value), "Synthetic edited text");
      assert.equal(await page.evaluate(() => nativeCalls.saves), 0);
      assert.equal(await page.evaluate(() => nativeCalls.inserts), 0);
    });
    await check("TC-06", async () => {
      await page.evaluate(() => { fixtureGrid.rows = structuredClone(fixtureGrid.rows); fixtureGrid.rows[1].cells.Qty.cellText = "99.00"; });
      await page.waitForTimeout(650);
      assert.match(await page.locator(".avv-panel").innerText(), /99\.00/);
      const description = page.locator(".avv-table tbody tr").filter({ has: page.locator("th", { hasText: /^Description$/ }) }).locator("td");
      await description.dblclick();
      await page.locator("qp-inline-field input").fill("Input must not be committed to another document");
      const commits = await page.evaluate(() => nativeCalls.commits);
      await page.evaluate(() => { window.documentID=2; });
      await page.waitForTimeout(650);
      assert.equal(await page.locator(".avv-panel").isVisible(), false);
      assert.equal(await page.evaluate(() => nativeCalls.commits), commits);
      assert.equal(await page.locator("qp-inline-field input").isVisible(), true);
      await page.locator("qp-inline-field input").press("Escape");
    });
    await check("TC-02/05", async () => {
      await page.evaluate(() => { fixtureGrid.activeRowIndex=0; });
      await page.locator(".avv-toggle").click();
      const result = await page.evaluate(() => window.__acumaticaVerticalView.toggle());
      assert.equal(result.ok, true);
      assert.equal(await page.locator(".avv-panel").isVisible(), false);
      await page.locator(".avv-toggle").click();
      await page.screenshot({ path: path.join(results, "vertical-view-synthetic.png"), fullPage: true });
      await page.keyboard.press("Escape");
      assert.equal(await page.locator(".avv-panel").isVisible(), false);
    });
    await check("TC-09", async () => {
      await page.bringToFront();
      await worker.evaluate(()=>handle({type:'disable'}));
      await page.waitForTimeout(400);
      assert.equal(await page.locator(".avv-toggle").count(), 0);
      assert.equal(await page.locator(".grid-content").isVisible(), true);
      assert.equal(await page.evaluate(() => fixtureGrid.processEditKeyDown === originalEditKeyDown), true);
      assert.deepEqual(await worker.evaluate(() => chrome.scripting.getRegisteredContentScripts()), []);
    });
    await check("TC-10/late-frame", async () => {
      await worker.evaluate(() => handle({ type: "enable" }));
      await page.goto(new URL("/shell", url).href);
      const frame = page.frameLocator("#screen");
      await frame.locator(".avv-toggle").waitFor({ timeout: 10000 });
      await frame.locator(".avv-toggle").click();
      assert.equal(await frame.locator(".avv-panel").isVisible(), true);
      const untouched = await context.newPage();
      await untouched.goto(url);
      await untouched.locator('.avv-toggle').waitFor();
      assert.equal(await untouched.locator(".avv-toggle").count(), 1);
      await untouched.goto(new URL('/plain',url).href);
      assert.equal(await untouched.locator('.avv-toggle').count(),0);
      await untouched.close();
    });
    await check('TC-12/automatic-size',async()=>{
      await page.goto(url);
      await page.locator('.avv-toggle').waitFor();
      await page.locator('qp-grid').evaluate(n=>n.style.height='190px');
      const original=await page.locator('qp-grid').boundingBox();
      await page.locator('.avv-toggle').click();
      const expanded=await page.locator('qp-grid').boundingBox();
      assert.ok(expanded.height>original.height*2);
      assert.equal(await page.locator('.avv-auto-fit').count(),1);
      assert.equal(await page.getByRole('button',{name:/Expand grid/}).count(),0);
      await page.screenshot({path:path.join(results,'automatic-size.png')});
      await worker.evaluate(()=>handle({type:'disable'}));
      await page.locator('.avv-toggle').waitFor({state:'detached'});
      assert.equal(await page.locator('.avv-auto-fit,.avv-placeholder,.avv-toggle').count(),0);
      assert.ok(Math.abs((await page.locator('qp-grid').boundingBox()).height-original.height)<1);
      await page.reload();
      await page.waitForTimeout(600);
      assert.equal(await page.locator('.avv-toggle').count(),0,'Pause persists across reload.');
      await worker.evaluate(()=>handle({type:'enable'}));
      await page.locator('.avv-toggle').waitFor();
    });
    await check('TC-13/global-pause',async()=>{
      const other=await context.newPage();
      await other.goto(url); await other.locator('.avv-toggle').waitFor();
      await page.locator('.avv-toggle').click();
      const description=page.locator('.avv-table tbody tr').filter({has:page.locator('th',{hasText:/^Description$/})}).locator('td');
      await description.dblclick();
      await page.locator('qp-inline-field input').fill('Pending native input');
      const commits=await page.evaluate(()=>nativeCalls.commits);
      const popup=await context.newPage();
      await popup.goto(`chrome-extension://${id}/popup.html`);
      await page.bringToFront();
      await popup.evaluate(() => refresh());
      await popup.evaluate(() => document.querySelector("#disable").click());
      await popup.locator('#enable').waitFor({state:'visible'});
      assert.equal(await page.locator('.avv-toggle,.avv-panel,.avv-auto-fit').count(),0);
      assert.equal(await other.locator('.avv-toggle').count(),0);
      assert.equal(await page.locator('qp-inline-field input').inputValue(),'Pending native input');
      assert.equal(await page.evaluate(()=>nativeCalls.commits),commits);
      await page.locator('qp-inline-field input').press('Escape');
      await popup.evaluate(() => document.querySelector('#enable').click());
      await page.locator('.avv-toggle').waitFor(); await other.locator('.avv-toggle').waitFor();
      await popup.close();
      await other.close();
    });
    await check('TC-14/written-frame',async()=>{
      await page.goto(new URL('/shell-write',url).href);
      await page.frameLocator('#screen').locator('.avv-toggle').waitFor({timeout:10000});
      assert.equal(await page.frameLocator('#screen').locator('.avv-toggle').count(),1);
    });
    await check('TC-17/cell-focus-round-trip',async()=>{
      await page.goto(url);
      await page.locator('.avv-toggle').waitFor();
      await page.evaluate(()=>{
        Object.assign(document.querySelector('qp-grid').style,{width:'650px',height:'190px'});
        fixtureGrid.rows.slice(0,6).forEach(r=>r.selected=true);
        fixtureGrid.setActiveRowIndex(4,false,3);
      });
      await page.locator('.avv-toggle').click();
      const active=page.locator('.avv-cell.avv-active');
      assert.equal(await active.getAttribute('data-record'),'4');
      assert.equal(await active.locator('..').getAttribute('data-field-key'),'Qty');
      assert.equal(await active.evaluate(n=>n===document.activeElement),true,'Entry focuses the native record and field, not the first field.');
      // The escaped long fixture heading wraps at 160px. Leave space below it for a complete row.
      await page.locator('.avv-scroller').evaluate(n=>{n.style.maxHeight='160px';n.style.maxWidth='630px';});
      await page.waitForFunction(()=>document.querySelector('.avv-panel').style.getPropertyValue('--avv-record-width')==='160px');
      await active.press('End');
      await active.press('ArrowRight');
      const visible=await active.evaluate(n=>{
        const s=n.closest('.avv-scroller'),r=n.getBoundingClientRect(),v=s.getBoundingClientRect();
        return {top:r.top>=v.top+s.querySelector('thead').getBoundingClientRect().height-1,left:r.left>=v.left+s.querySelector('.avv-field').getBoundingClientRect().width-1,bottom:r.bottom<=v.top+s.clientHeight+1,right:r.right<=v.left+s.clientWidth+1};
      });
      assert.deepEqual(visible,{top:true,left:true,bottom:true,right:true},'The active cell clears both sticky headings.');
      await page.locator('.avv-toggle').click();
      await page.waitForFunction(()=>fixtureGrid.activeRowIndex===5 && fixtureGrid.getActiveColumn().field==='Secret');
      assert.equal(await page.evaluate(()=>document.activeElement===fixtureGrid.elemContentWrap),true,'Table View focuses the native grid.');
      await page.waitForFunction(()=>{const s=fixtureGrid.elemContentWrap,n=fixtureGrid.getCellElem(fixtureGrid.getActiveRow(),fixtureGrid.getActiveColumn()),r=n.getBoundingClientRect(),v=s.getBoundingClientRect();return r.left>=v.left-1&&r.right<=v.left+s.clientWidth+1&&r.top>=v.top-1&&r.bottom<=v.top+s.clientHeight+1;});
      assert.equal(await page.evaluate(()=>fixtureGrid.elemContentWrap.scrollTop>0&&fixtureGrid.elemContentWrap.scrollLeft>0),true,'The native grid scrolls in both directions to the new active cell.');
      await page.locator('.avv-toggle').click();
      assert.equal(await active.getAttribute('data-record'),'5');
      assert.equal(await active.locator('..').getAttribute('data-field-key'),'Secret');
      assert.equal(await active.evaluate(n=>n===document.activeElement),true);
      await page.getByRole('button',{name:/^Fields/}).click();
      assert.equal(await active.locator('..').getAttribute('data-field-key'),'Secret','Sorting preserves the active field key.');
      await page.getByRole('button',{name:/^Fields/}).click();
      await page.getByRole('button',{name:/^Fields/}).click();
      await active.focus();
      await active.press('Escape');
      await page.waitForFunction(()=>fixtureGrid.getActiveColumn().field==='Secret' && document.activeElement===fixtureGrid.elemContentWrap);
      await page.locator('.avv-toggle').click();
      await page.screenshot({path:path.join(results,'cell-focus-round-trip.png')});
      await page.evaluate(()=>{fixtureGrid.rows=structuredClone(fixtureGrid.rows).reverse();fixtureGrid.rows.find(r=>r.cells.ID.value===6).cells.Qty.cellText='66.00';});
      await page.waitForTimeout(650);
      await page.locator('.avv-toggle').click();
      await page.waitForFunction(()=>fixtureGrid.getActiveRow().cells.ID.value===6 && fixtureGrid.getActiveColumn().field==='Secret');
      await page.locator('.avv-toggle').click();
      await page.getByRole('button',{name:'Differences only',exact:true}).click();
      await page.locator('.avv-toggle').click();
      await page.locator('.grid-content tr[data-index="54"] td[data-col="4"]').click();
      await page.locator('.avv-toggle').click();
      assert.equal(await active.locator('..').getAttribute('data-field-key'),'Same','A saved differences filter cannot hide the native active field on entry.');
      assert.equal(await page.getByRole('button',{name:'Differences only',exact:true}).getAttribute('aria-pressed'),'false');
      assert.equal(await page.evaluate(()=>nativeCalls.saves+nativeCalls.inserts+nativeCalls.commits),0);
    });
    await check('TC-18/content-size',async()=>{
      await page.goto(url);
      await page.locator('.avv-toggle').waitFor();
      await page.evaluate(()=>{
        document.querySelector('qp-grid').style.height='430px';
        for(let i=0;i<20;i++){
          fixtureGrid.visibleCols.push({field:`Extra${i}`,caption:`Additional field ${i}`});
          fixtureGrid.rows.forEach(r=>{r.cells[`Extra${i}`]={value:`Value ${i}`};});
        }
      });
      const before=await page.locator('qp-grid').boundingBox();
      await page.locator('.avv-toggle').click();
      const after=await page.locator('qp-grid').boundingBox();
      assert.equal(await page.locator('.avv-auto-fit').count(),1,'Content that does not fit expands even above the former 360px threshold.');
      assert.ok(after.height>before.height+200);
      await page.screenshot({path:path.join(results,'content-size-fit.png')});
      await page.locator('.avv-toggle').click();
      assert.ok(Math.abs((await page.locator('qp-grid').boundingBox()).height-before.height)<1);
    });
    await check('TC-19/filter-recovery',async()=>{
      await page.goto(url);
      await page.locator('.avv-toggle').waitFor();
      await page.evaluate(()=>{
        fixtureGrid.visibleCols.find(c=>c.field==='ID').visible=false;
        fixtureGrid.rows[1].cells.Description=structuredClone(fixtureGrid.rows[0].cells.Description);
        fixtureGrid.rows[1].cells.Qty=structuredClone(fixtureGrid.rows[0].cells.Qty);
        fixtureGrid.rows[0].selected=fixtureGrid.rows[1].selected=true;
      });
      await page.locator('.avv-toggle').click();
      const diff=page.getByRole('button',{name:'Differences only',exact:true});
      const search=page.locator('.avv-search');
      await page.getByRole('button',{name:'Fields',exact:true}).click();
      await diff.click();
      assert.equal(await page.locator('.avv-empty-title').textContent(),'No differences');
      assert.equal(await page.locator('.avv-table tbody tr[data-field-key]').count(),0);
      assert.equal(await page.getByRole('button',{name:'Reset filters',exact:true}).count(),0);
      assert.match(await page.locator('.avv-empty-help').textContent(),/Turn off Differences only/);
      await page.screenshot({path:path.join(results,'no-differences.png')});
      await search.fill('no matching field or value');
      assert.equal(await page.locator('.avv-empty-title').textContent(),'No matching fields');
      await search.fill('');
      assert.equal(await diff.getAttribute('aria-pressed'),'true');
      assert.equal(await page.locator('.avv-empty-title').textContent(),'No differences');
      await diff.click();
      assert.ok(await page.locator('.avv-table tbody tr').count()>1);
      assert.equal(await page.getByRole('button',{name:'Fields A–Z',exact:true}).count(),1);
      assert.equal(await page.locator('.avv-record').count(),2);
      await page.locator('.avv-toggle').click();
      await page.evaluate(()=>fixtureGrid.clearRowsSelection());
      await page.locator('.avv-toggle').click();
      assert.equal(await diff.isDisabled(),true);
      assert.match(await diff.getAttribute('title'),/at least two/);
    });
    await check("TC-22/business-checkboxes", async () => {
      await page.goto(url);
      const toggle = page.locator(".avv-toggle");
      await toggle.waitFor();
      await page.evaluate(() => {
        fixtureGrid.config.fixtureRowSelector = true;
        fixtureGrid.visibleCols.push({ field:"Purchase", caption:"Create purchase order", checkBox:true, allowUpdate:true });
        fixtureGrid.rows.forEach((row, index) => { row.cells.Purchase = { value:[true, false, null][index % 3], readOnly:index === 1 }; });
        fixtureGrid.setActiveRowIndex(0);
      });
      for (let index = 0; index < 3; index++) await page.locator(`tr[data-index="${index}"] .row-selector`).click();
      await toggle.click();
      const row = page.locator(".avv-table tr[data-field-key=Purchase]");
      const marks = row.locator(".avv-checkbox");
      assert.deepEqual(await marks.evaluateAll(nodes => nodes.map(n => [n.dataset.checked,n.tagName])), [
        ["true","BUTTON"], ["false","SPAN"], ["mixed","BUTTON"]
      ]);
      assert.equal(await marks.nth(1).getAttribute("aria-label"), "Create purchase order: No (read-only)");
      assert.equal(await marks.nth(2).getAttribute("aria-checked"), "false");
      assert.equal(await marks.nth(2).evaluate(node=>getComputedStyle(node,"::before").content),"none");
      await marks.nth(0).click();
      await row.locator("td").nth(1).dblclick();
      await row.locator("td").nth(2).click();
      await page.keyboard.press("Space");
      assert.deepEqual(await page.evaluate(() => ({
        checks:nativeCalls.checks, saves:nativeCalls.saves, inlineEditors:nativeCalls.edits,
        values:fixtureGrid.rows.slice(0,3).map(r=>r.cells.Purchase.value),
        selected:fixtureGrid.rows.slice(0,3).map(r=>r.selected)
      })), { checks:2, saves:0, inlineEditors:0, values:[false,false,true], selected:[true,true,true] });
      assert.equal(await marks.nth(0).getAttribute("aria-checked"),"false");
      assert.equal(await marks.nth(2).getAttribute("aria-checked"),"true");
      await page.locator(".avv-search").fill("yes");
      assert.equal(await row.count(),1);
      assert.equal(await page.locator(".avv-table tbody tr").count(),1);
    });
    await check("TC-23/native-editor-alignment", async () => {
      await page.goto(url);
      await page.locator(".avv-toggle").click();
      for (const key of ["Qty", "Description"]) {
        const cell = page.locator(`.avv-table tr[data-field-key=${key}] td`);
        const value = await cell.locator(".avv-value").boundingBox();
        await cell.dblclick();
        const input = page.locator(".avv-native-editor input");
        await input.waitFor({ state:"visible" });
        await page.waitForFunction(() => document.activeElement.matches(".avv-native-editor input"));
        const editor = await input.evaluate(node => {
          const css = getComputedStyle(node);
          return { align:css.textAlign, x:node.getBoundingClientRect().left + parseFloat(css.paddingLeft) + parseFloat(css.borderLeftWidth) };
        });
        assert.equal(editor.align, "start");
        assert.ok(Math.abs(editor.x - value.x) < 2, `The ${key} editor and displayed value should start at the same edge.`);
        const before = await input.inputValue();
        await input.fill("12");
        await input.press("Escape");
        await cell.focus();
        await cell.press("F2");
        assert.equal(await input.inputValue(), before);
        if (key === "Qty") {
          await input.fill("12");
          await input.press("Enter");
          assert.equal(await page.evaluate(() => fixtureGrid.rows[0].cells.Qty.value), "12");
          await cell.locator(".avv-value").filter({hasText:/^12$/}).waitFor();
          const height=(await cell.boundingBox()).height;
          await cell.dblclick();
          await input.fill("invalid");
          await input.press("Enter");
          const error=cell.getByRole("button",{name:"Enter a number.",exact:true});
          await error.waitFor();
          assert.equal((await cell.boundingBox()).height,height);
          await error.click();
          const explanation=page.locator(".avv-error-popover:popover-open");
          assert.equal(await explanation.textContent(),"Enter a number.");
          assert.equal((await cell.boundingBox()).height,height);
          await page.keyboard.press("Escape");
          assert.equal(await page.evaluate(() => fixtureGrid.rows[0].cells.Qty.value), "12");
        } else {
          await input.press("Escape");
        }
      }
      await page.locator(".avv-toggle").click();
      const restored = await page.evaluate(() => {
        fixtureGrid.setActiveRowIndex(0,true,3);
        fixtureGrid.beginEdit();
        const editor = document.querySelector("qp-inline-field input");
        return { alignment:getComputedStyle(editor).textAlign, saves:nativeCalls.saves, inserts:nativeCalls.inserts };
      });
      assert.deepEqual(restored, { alignment:"right", saves:0, inserts:0 });
      await page.locator("qp-inline-field input").press("Escape");
    });
    await check("TC-26/light-and-dark-selection", async () => {
      for (const theme of ["light","dark"]) {
        await page.emulateMedia({ colorScheme:theme });
        await page.goto(url);
        await page.locator(".avv-toggle").waitFor();
        await page.evaluate(() => {
          fixtureGrid.config.fixtureRowSelector = true;
          fixtureGrid.setRowSelected(0,true);
          fixtureGrid.setRowSelected(1,true);
          fixtureGrid.setActiveRowIndex(0,true,3);
        });
        const selector = page.locator(".grid-content tr.selected.active .row-selector");
        const nativeCell = page.locator(".grid-content tr.selected.active td.active");
        assert.equal(await selector.evaluate(n=>getComputedStyle(n).backgroundImage),"none");
        assert.equal(await nativeCell.evaluate(n=>getComputedStyle(n).backgroundImage),"none");
        await page.locator(".avv-toggle").click();
        const caption = page.getByRole("button",{name:"Quantity",exact:true});
        await caption.click();
        const active = page.locator(".avv-field-selected .avv-active");
        const inactive = page.locator(".avv-field-selected td:not(.avv-active)");
        const band = await inactive.evaluate(n=>getComputedStyle(n).backgroundColor);
        const activeFill = await active.evaluate(n=>getComputedStyle(n).backgroundColor);
        assert.notEqual(activeFill,band);
        await active.hover();
        const activeHover = await active.evaluate(n=>getComputedStyle(n).backgroundColor);
        assert.notEqual(activeHover,activeFill);
        assert.notEqual(activeHover,band);
        await page.keyboard.press("Tab");
        await active.focus();
        await active.press("ArrowRight");
        assert.equal(await active.evaluate(n=>n===document.activeElement && getComputedStyle(n).outlineStyle==="dashed"),true);
        const custom = await page.locator("qp-grid").evaluate(node => {
          const cell = node.querySelector(".avv-field-selected td.avv-active");
          const before = getComputedStyle(cell).backgroundColor;
          node.style.setProperty("--qp-primary-color", "#8d5cce");
          return { before, after:getComputedStyle(cell).backgroundColor };
        });
        assert.notEqual(custom.before,custom.after, "A changed host accent repaints the existing Vertical View.");
        await page.locator(".avv-toggle").click();
        assert.equal(await selector.evaluate(n=>getComputedStyle(n).backgroundImage),"none");
      }
      await page.emulateMedia({colorScheme:"light"});
    });
    await check("TC-28/grid-context-menu", async () => {
      await page.goto(url);
      const toggle = page.locator(".avv-toggle");
      await toggle.waitFor();
      await page.evaluate(() => {
        fixtureGrid.config.fixtureRowSelector = true;
        fixtureGrid.setRowSelected(0,true);
        fixtureGrid.setRowSelected(1,true);
        fixtureGrid.setActiveRowIndex(0,true,3);
      });
      const selector = index => page.locator(`.grid-content tr[data-index="${index}"] .row-selector`);
      const menu = page.locator(".fixture-menu").getByRole("button",{ name:"Vertical View", exact:true });
      await selector(1).click({button:"right"});
      await page.getByRole("button",{name:"Fixture action",exact:true}).waitFor();
      await menu.click();
      assert.equal(await page.locator(".avv-record").count(),2);
      assert.deepEqual(await page.evaluate(() => fixtureGrid.rows.flatMap((row,index) => row.selected ? [index] : [])),[0,1]);
      await toggle.click();
      await page.evaluate(() => fixtureGrid.clearRowsSelection());
      await selector(2).click({button:"right"});
      await menu.click();
      assert.match(await page.locator(".avv-record").textContent(),/^#3/);
      await toggle.click();
      await selector(2).click({button:"right"});
      await page.getByRole("button",{name:"Fixture action",exact:true}).click();
      assert.equal(await page.evaluate(() => nativeCalls.context),1);
      await page.locator(".grid-content-wrap").click({button:"right",position:{x:20,y:360}});
      assert.equal(await menu.count(),0, "No entry on blank grid space.");
      await worker.evaluate(() => handle({type:"disable"}));
      await toggle.waitFor({state:"detached"});
      await selector(0).click({button:"right"});
      assert.equal(await menu.count(),0, "Pause removes the entry from the native menu.");
      await page.getByRole("button",{name:"Fixture action",exact:true}).click();
      await worker.evaluate(() => handle({type:"enable"}));
      await toggle.waitFor();
    });
    await check("TC-30/table-view-return-menu", async () => {
      await page.goto(url);
      const toggle = page.locator(".avv-toggle");
      await toggle.waitFor();
      await page.evaluate(() => {
        fixtureGrid.setRowSelected(0,true);
        fixtureGrid.setRowSelected(1,true);
      });
      await toggle.click();
      const table = page.locator(".avv-panel");
      const menu = table.getByRole("menuitem",{name:"Table View",exact:true});
      const quantity = table.locator('tr[data-field-key="Qty"] td[data-record="1"]');
      await quantity.click({button:"right"});
      await menu.waitFor();
      assert.equal(await menu.evaluate(n=>n===document.activeElement),true);
      await page.keyboard.press("Escape");
      await menu.waitFor({state:"hidden"});
      assert.equal(await table.isVisible(),true);
      const ordinaryContext = await table.locator(".avv-search").evaluate(node => {
        const event = new MouseEvent("contextmenu",{bubbles:true,cancelable:true});
        node.dispatchEvent(event);
        return !event.defaultPrevented;
      });
      assert.equal(ordinaryContext,true);
      assert.equal(await menu.isVisible(),false);
      await quantity.click({button:"right"});
      await menu.click();
      await table.waitFor({state:"hidden"});
      await page.waitForFunction(() => fixtureGrid.activeRowIndex===1 &&
        fixtureGrid.getActiveColumn().field==="Qty" && document.activeElement===fixtureGrid.elemContentWrap);

      await toggle.click();
      await table.getByRole("button",{name:"Description",exact:true}).click({button:"right"});
      await menu.press("Enter");
      await table.waitFor({state:"hidden"});
      await page.waitForFunction(() => fixtureGrid.activeRowIndex===1 && fixtureGrid.getActiveColumn().field==="Description");
      assert.equal(await page.evaluate(() => nativeCalls.saves + nativeCalls.commits),0);

      await toggle.click();
      const cell = table.locator('tr[data-field-key="Qty"] td[data-record="1"]');
      await cell.focus();
      await page.keyboard.press("Shift+F10");
      await menu.waitFor();
      await menu.press("Enter");
      await table.waitFor({state:"hidden"});
      await page.waitForFunction(() => fixtureGrid.activeRowIndex===1 && fixtureGrid.getActiveColumn().field==="Qty");
    });
    await check("TC-29/compact-rows", async () => {
      await page.goto(url);
      await page.locator(".avv-toggle").click();
      const row=page.locator('.avv-table tbody tr[data-field-key="Qty"]');
      const next=page.locator('.avv-table tbody tr[data-field-key="Same"]');
      const before=(await row.boundingBox()).height;
      assert.equal(Math.round(before),23);
      await row.locator("td").dblclick();
      const input=page.locator(".avv-native-editor input");
      await input.waitFor({state:"visible"});
      const editor=await input.boundingBox();
      const edited=await row.boundingBox();
      assert.ok(Math.abs(edited.height-before)<0.01);
      assert.ok(editor.y+editor.height <= (await next.boundingBox()).y+1);
      await input.press("Escape");
      await input.waitFor({state:"detached"});
      await page.waitForFunction(()=>!fixtureGrid.editMode && document.activeElement?.matches(".avv-cell.avv-active"));
      assert.ok(Math.abs(await row.evaluate(n=>n.getBoundingClientRect().height)-before)<0.01);
    });
    await check("TC-31/stable-checkbox-and-read-only", async () => {
      await page.goto(url);
      await page.locator(".avv-toggle").waitFor();
      await page.evaluate(() => {
        const at = 11;
        for (let i = 0; i < 30; i++) {
          const field = "Extra" + i;
          fixtureGrid.visibleCols.push({field, caption:"Field " + i, checkBox:i === at, allowUpdate:true});
          fixtureGrid.rows.forEach(row => { row.cells[field] = {value:i === at ? false : "Sample"}; });
        }
        fixtureGrid.setActiveRowIndex(0,true,13);
      });
      await page.locator(".avv-toggle").click();
      const toggle = page.locator(".avv-toggle");
      assert.equal(await toggle.evaluate(node=>!!node.closest(".grid-top-toolbar")),true);
      assert.equal(await page.locator(".grid-right-toolbar-cont").isVisible(),false);
      assert.equal(await page.locator('[data-cmd="refresh"]').isVisible(),true);
      const row = page.locator("tr[data-field-key=Extra11]");
      const box = row.locator(".avv-checkbox");
      await box.scrollIntoViewIfNeeded();
      const dims = () => row.evaluate(node => {
        const scroller=node.closest(".avv-scroller");
        return {height:node.getBoundingClientRect().height, y:node.getBoundingClientRect().y, scroll:scroller.scrollTop};
      });
      const before = await dims();
      await box.click();
      assert.equal(await box.getAttribute("aria-checked"),"true");
      assert.deepEqual(await dims(),before);
      assert.equal(await page.locator(".avv-cell.avv-active").locator("..").getAttribute("data-field-key"),"Extra11");
      await box.click();
      assert.equal(await box.getAttribute("aria-checked"),"false");
      assert.deepEqual(await dims(),before);
      const readonly = page.locator("tr[data-field-key=Same] td");
      await readonly.dblclick();
      assert.equal(await readonly.getAttribute("title"),"Read-only");
      assert.equal(await page.locator(".avv-status").textContent(),"");
      await toggle.click();
      assert.equal(await page.locator(".grid-top-bar").isVisible(),true);
    });
    await check("TC-32/highlight-range-and-center", async () => {
      await page.goto(url);
      await page.locator(".avv-toggle").waitFor();
      await page.evaluate(() => {
        for (let i=0; i<60; i++) {
          const field="Extra"+i;
          fixtureGrid.visibleCols.push({field,caption:"Additional "+i});
          fixtureGrid.rows.forEach(row => { row.cells[field]={value:"Value "+i}; });
        }
        fixtureGrid.setActiveRowIndex(0,true,36);
      });
      await page.locator(".avv-toggle").click();
      const active=page.locator(".avv-active");
      const centered=await active.evaluate(node => {
        const scroller=node.closest(".avv-scroller"), clip=scroller.getBoundingClientRect();
        const middle=clip.top+(scroller.clientHeight+scroller.querySelector("thead").getBoundingClientRect().height)/2;
        const cell=node.getBoundingClientRect();
        return Math.abs(cell.top+cell.height/2-middle)<3 && node===document.activeElement;
      });
      assert.equal(centered,true);
      const field=i=>page.getByRole("button",{name:"Additional "+i,exact:true});
      await field(22).click();
      await field(24).click({modifiers:["Control"]});
      assert.deepEqual(await page.locator(".avv-field-selected").evaluateAll(nodes=>nodes.map(n=>n.dataset.fieldKey)),["Extra22","Extra24"]);
      await field(27).click({modifiers:["Shift"]});
      assert.deepEqual(await page.locator(".avv-field-selected").evaluateAll(nodes=>nodes.map(n=>n.dataset.fieldKey)),["Extra24","Extra25","Extra26","Extra27"]);
      await field(23).click({modifiers:["Control","Shift"]});
      assert.equal(await page.locator(".avv-field-selected").count(),5);
      await field(25).click({modifiers:["Control"]});
      assert.equal(await page.locator(".avv-field-selected").count(),4);
      assert.equal(await page.locator("tr[data-field-key=Extra25] th").evaluate(n=>getComputedStyle(n).cursor),"pointer");
      await page.screenshot({path:path.join(results,"field-range-highlight.png")});
    });
    await check("TC-33/fitting-grid-keeps-alternate-entry", async () => {
      await page.goto(url);
      const toggle=page.locator(".avv-toggle");
      await toggle.waitFor();
      await page.addStyleTag({content:".grid-content td { min-width:70px }"});
      await toggle.waitFor({state:"hidden"});
      await page.locator('.grid-content tr[data-index="0"] td').first().click({button:"right"});
      await page.locator("#avv-open-context").click();
      await page.locator(".avv-panel").waitFor();
      assert.equal(await toggle.isVisible(),true);
      await toggle.click();
      await toggle.waitFor({state:"hidden"});
      await page.bringToFront();
      assert.equal((await worker.evaluate(async () => toggle(await activeTab()))).ok,true);
      await page.locator(".avv-panel").waitFor();
      await toggle.click();
      await page.addStyleTag({content:".grid-content td { min-width:230px }"});
      await toggle.waitFor();
    });
    await check("TC-34/validation-without-layout-shift", async () => {
      await page.goto(url);
      await page.locator(".avv-toggle").click();
      const field=page.locator('tr[data-field-key="Qty"] td');
      const header=page.locator(".avv-record");
      const next=page.locator('tr[data-field-key="Same"] td');
      await field.dblclick();
      const input=page.locator(".avv-native-editor input");
      await input.waitFor({state:"visible"});
      const dims=async()=>({
        field:(await field.boundingBox()).height, header:(await header.boundingBox()).height,
        next:(await next.boundingBox()).y, editor:(await input.boundingBox()).height
      });
      const before=await dims();
      await page.evaluate(() => {
        const row=fixtureGrid.getActiveRow();
        row.error="Review the quantity for this material line.";
        row.cells.Qty.error="Enter a quantity greater than zero.";
      });
      const marker=field.getByRole("button",{name:"Enter a quantity greater than zero.",exact:true});
      await marker.waitFor();
      await header.getByRole("button",{name:"Review the quantity for this material line.",exact:true}).waitFor();
      assert.deepEqual(await dims(),before);
      assert.equal(await input.evaluate(n=>n===document.activeElement),true);
      await marker.click();
      assert.equal(await page.locator(".avv-error-popover:popover-open").textContent(),"Enter a quantity greater than zero.");
      assert.deepEqual(await dims(),before);
      await page.screenshot({path:path.join(results,"validation-without-layout-shift.png")});
      await page.keyboard.press("Escape");
      await input.press("Escape");
      assert.equal(await page.evaluate(()=>nativeCalls.commits+nativeCalls.saves),0);
    });
    await check("TC-35/native-links-and-compact-toolbar", async () => {
      await page.goto(url);
      await page.locator(".avv-toggle").waitFor();
      await page.evaluate(() => {
        const cols=fixtureGrid.visibleCols;
        cols.find(col=>col.field==="InventoryID").viewName="Inventory";
        const branch={field:"Branch",caption:"Branch",viewName:"Branches"};
        const warehouse={field:"Warehouse",caption:"Warehouse",viewName:"Sites",hideViewLink:true};
        cols.push(branch,warehouse);
        for(const row of fixtureGrid.rows) {
          row.cells.Branch={value:"MAIN"};
          row.cells.Warehouse={value:"WHOLESALE"};
        }
        fixtureGrid.setActiveRowIndex(0,true,3);
        fixtureGrid.setRowSelected(0,true);
        fixtureGrid.setRowSelected(1,true);
      });
      await page.locator(".avv-toggle").click();
      const panel=page.locator(".avv-panel");
      const toolbar=page.locator(".grid-top-bar");
      const action=toolbar.getByRole("button",{name:"Table View",exact:true});
      const refresh=toolbar.getByRole("button",{name:"Refresh",exact:true});
      const actionBox=await action.boundingBox();
      const refreshBox=await refresh.boundingBox();
      const searchBox=await panel.locator('.avv-search').boundingBox();
      const tableBox=await panel.locator('.avv-table').boundingBox();
      assert.ok(actionBox.x>refreshBox.x && Math.abs(actionBox.y-refreshBox.y)<2);
      assert.ok(Math.abs(searchBox.x-tableBox.x)<2 && Math.abs(searchBox.x-refreshBox.x)<2);
      assert.equal(await panel.locator(".avv-count").count(),0);
      assert.equal(await toolbar.getByRole("button",{name:"Refresh",exact:true}).isVisible(),true);
      assert.equal(await toolbar.getByRole("button",{name:"Set Billing Status",exact:true}).isVisible(),true);
      assert.equal(await toolbar.getByRole("button",{name:"Add Row",exact:true}).isVisible(),false);
      assert.equal(await toolbar.getByPlaceholder("Native grid search").isVisible(),false);
      await refresh.click();
      await toolbar.getByRole("button",{name:"Set Billing Status",exact:true}).click();
      assert.deepEqual(await page.evaluate(()=>[nativeCalls.refreshes,nativeCalls.custom]),[1,1]);
      await panel.locator('[data-field-key="Branch"] td[data-record="1"]').getByRole("link").click({modifiers:["Control"]});
      assert.deepEqual(await page.evaluate(()=>lastLink),{field:"Branch",row:2,ctrl:true});
      await panel.locator('[data-field-key="InventoryID"] td[data-record="0"]').getByRole("link").press("Enter");
      assert.deepEqual(await page.evaluate(()=>lastLink),{field:"InventoryID",row:1,ctrl:false});
      assert.equal(await panel.locator('[data-field-key="Warehouse"]').getByRole("link").count(),0);
      assert.equal(await panel.locator(".avv-record").count(),2);
      await action.click();
      assert.equal(await toolbar.getByPlaceholder("Native grid search").isVisible(),true);
      assert.equal(await toolbar.getByRole("button",{name:"Add Row",exact:true}).isVisible(),true);
      await page.evaluate(()=>fixtureGrid.clearRowsSelection());
      await page.locator(".avv-toggle").click();
      const table=panel.locator(".avv-table");
      assert.ok((await table.boundingBox()).width<=475);
      assert.equal(await panel.locator(".avv-record").count(),1);
    });
    await check("TC-37/no-record-without-layout-shift", async () => {
      await page.goto(url);
      const entry=page.getByRole('button',{name:'Vertical View',exact:true});
      await entry.waitFor();
      const toolbar=page.locator('.grid-top-bar');
      const before=await toolbar.boundingBox();
      await page.evaluate(()=>{
        window.availableRows=fixtureGrid.rows;
        fixtureGrid.rows=[];
        fixtureGrid.setActiveRowIndex(-1);
      });
      await page.waitForFunction(()=>document.querySelector('.avv-toggle').disabled);
      await entry.dispatchEvent('click');
      await page.bringToFront();
      assert.equal((await worker.evaluate(async () => toggle(await activeTab()))).ok,true);
      assert.equal(await page.locator('.avv-panel').isVisible(),false);
      assert.equal(await toolbar.locator('.avv-status').textContent(),'');
      assert.deepEqual(await toolbar.boundingBox(),before);
      await page.evaluate(()=>{
        fixtureGrid.rows=window.availableRows;
        fixtureGrid.setActiveRowIndex(-1);
      });
      assert.equal(await entry.isDisabled(),true);
      await page.locator('.grid-content-table tr[data-index="1"] td:visible').nth(2).click();
      await entry.click();
      assert.equal(await page.locator('.avv-record').count(),1);
    });
    await check("TC-36/switch-while-editing", async () => {
      await page.goto(url);
      const toggle=page.locator(".avv-toggle");
      await toggle.waitFor();
      await page.evaluate(()=>{
        fixtureGrid.setActiveRowIndex(0,true,3);
        fixtureGrid.beginEdit();
      });
      await page.locator("qp-inline-field input").fill("42");
      await toggle.click();
      const active=page.locator(".avv-active");
      assert.equal(await active.locator("..").getAttribute("data-field-key"),"Qty");
      assert.equal(await active.locator(".avv-value").textContent(),"42");
      assert.equal(await page.evaluate(()=>fixtureGrid.editMode),false);
      await active.dblclick();
      await page.locator(".avv-native-editor input").fill("43");
      await toggle.click();
      assert.equal(await page.locator(".avv-panel").isVisible(),false);
      assert.deepEqual(await page.evaluate(()=>[fixtureGrid.rows[0].cells.Qty.value,nativeCalls.commits,nativeCalls.saves]),["43",2,0]);
      await page.waitForFunction(()=>fixtureGrid.activeCellIndex===3 && fixtureGrid.activeRowIndex===0);
    });
    await check('TC-20/popup-states',async()=>{
      await page.locator("qp-grid").evaluate(grid => grid.style.setProperty("--qp-primary-color", "#8d5cce"));
      const nativePopup = await openActionPopup(launched, page);
      const popupLayout = "({ width:document.documentElement?.clientWidth, height:document.body?.clientHeight, content:document.body?.scrollHeight, viewport:innerHeight, state:document.querySelector('#state')?.textContent, pause:document.querySelector('#disable')?.getBoundingClientRect().height })";
      let nativeClosed;
      for (let attempt = 0; attempt < 25; attempt++) {
        nativeClosed = await evaluateActionPopup(launched, nativePopup, popupLayout);
        if (nativeClosed.state === "Ready" && nativeClosed.width === 340 && nativeClosed.viewport >= nativeClosed.content - 1) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      assert.equal(nativeClosed.width, 340);
      assert.equal(nativeClosed.state, "Ready");
      assert.ok(nativeClosed.viewport >= nativeClosed.content - 1, JSON.stringify(nativeClosed));
      assert.ok(nativeClosed.height < 210 && nativeClosed.pause >= 44);
      assert.equal(await evaluateActionPopup(launched,nativePopup,"!!document.querySelector('#settings')"),true);
      await protocolClosePopup(nativePopup);
      const popup=await context.newPage();
      await popup.goto(`chrome-extension://${id}/popup.html`);
      await page.bringToFront();
      await popup.evaluate(()=>refresh());
      assert.equal(await popup.locator('footer').count(),0);
      assert.equal(await popup.locator('#state').textContent(),'Ready');
      assert.equal(await popup.locator('#site').textContent(),new URL(url).host);
      assert.equal(await popup.locator('h1 + p').textContent(),'for Acumatica');
      assert.equal(await popup.locator('header img, header #disable, header #enable').count(),0);
      assert.equal(await popup.locator('#toggle, #version').count(),0);
      assert.equal(await popup.locator('#status').textContent(),'');
      assert.equal(await popup.evaluate(() => document.documentElement.style.getPropertyValue("--site-accent")), "#8d5cce");
      for (const theme of ["light", "dark"]) {
        await popup.emulateMedia({colorScheme:theme});
        const site = popup.locator('#site');
        const host = 'dev-example-066.qa.env.example.test:30461';
        await site.evaluate((node, value) => { node.textContent = value; }, host);
        const layout = await site.evaluate(node => {
          const range = document.createRange();
          range.selectNodeContents(node);
          const lines = [...range.getClientRects()];
          const pause = document.querySelector('#disable').getBoundingClientRect();
          const title = document.querySelector('h1').getBoundingClientRect();
          const settings = document.querySelector('#settings').getBoundingClientRect();
          return {
            lines: lines.length,
            fits: lines.every(line => line.left >= 0 && line.right <= 340 && line.bottom < pause.top),
            pause: pause.height,
            aligned: pause.left === title.left && pause.right === settings.right
          };
        });
        assert.ok(layout.lines === 1 && layout.fits && layout.pause >= 46 && layout.aligned, JSON.stringify(layout));
        await popup.locator("body").screenshot({path:path.join(results,`popup-active-${theme}.png`)});
        assert.equal(await popup.locator("details, #shortcut").count(),0);
      }
      const opened = context.waitForEvent("page");
      await popup.getByRole("button",{name:"Settings & guide",exact:true}).click();
      const options = await opened;
      await options.waitForURL(`chrome-extension://${id}/options.html`);
      assert.equal(await options.locator('header').innerText(),'Vertical View settings');
      assert.equal(await options.getByRole("heading",{name:"Quick guide"}).count(),1);
      await options.locator("kbd").filter({hasText:"Alt+X"}).waitFor();
      assert.equal(await options.getByRole('listitem').count(),4);
      assert.equal(await options.locator('.steps p').first().evaluate(node=>getComputedStyle(node).fontSize),'15px');
      for (const theme of ['light', 'dark']) {
        await options.emulateMedia({colorScheme:theme});
        await options.setViewportSize({width:1024, height:700});
        await options.screenshot({path:path.join(results,`settings-${theme}.png`)});
        await options.setViewportSize({width:340, height:700});
        const { scrollWidth, clientWidth } = await options.evaluate(()=>({
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth
        }));
        assert.equal(scrollWidth,clientWidth);
        await options.screenshot({path:path.join(results,`settings-narrow-${theme}.png`),fullPage:true});
      }
      const shortcutTab = context.waitForEvent('page');
      await options.getByRole('button',{name:'Change in Chrome'}).click();
      const chromeShortcuts = await shortcutTab;
      await chromeShortcuts.waitForURL('chrome://extensions/shortcuts');
      await chromeShortcuts.close();
      await options.close();
      await page.bringToFront();
      await popup.evaluate(()=>document.querySelector('#disable').click());
      await popup.locator('#enable').waitFor({state:'visible'});
      assert.equal(await popup.locator('#state').textContent(),'Paused');
      const resume = await popup.locator('#enable').boundingBox();
      assert.equal(resume.width,308);
      assert.equal(resume.height,46);
      assert.equal(await page.locator('.avv-toggle').count(),0);
      await popup.locator('body').screenshot({path:path.join(results,'popup-paused.png')});
      await page.bringToFront();
      await popup.evaluate(()=>document.querySelector('#enable').click());
      await page.locator('.avv-toggle').waitFor();
      await page.goto(new URL('/plain',url).href);
      await popup.evaluate(()=>refresh());
      assert.equal(await popup.locator('#disable').isVisible(),true);
      assert.equal(await popup.locator('#state').textContent(),'No table found');
      assert.equal(await popup.getByText('Open a supported Acumatica table first.',{exact:true}).count(),0);
      await popup.close();
    });
    await check("TC-24/ordinary-pages", async () => {
      await page.goto(new URL("/plain",url).href);
      await page.evaluate(() => document.body.append(document.createElement("qp-grid")));
      await page.waitForTimeout(600);
      assert.equal(await page.locator(".avv-toggle").count(),0);
      assert.equal(await page.evaluate(() => !!window.__acumaticaVerticalView),false);
      await page.goto(url);
      await page.locator(".avv-toggle").waitFor();
    });
    assert.deepEqual(errors, []);
    await fs.writeFile(path.join(results, "browser-results.json"), JSON.stringify({ ownership, url, extensionId: id, reports, errors }, null, 2));
  } finally { await context.close(); await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error); process.exitCode = 1; });
