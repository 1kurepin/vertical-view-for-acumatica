// Maintainer-only: render the authored vector mark with the installed browser.
const { chromium } = require('playwright');
const path = require('node:path');
const mark = require('node:fs').readFileSync(path.join(__dirname, 'vertical-view-icon.svg'), 'utf8');
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage();
    for (const size of [16, 32, 48, 128]) {
      await page.setViewportSize({ width: size, height: size });
      await page.setContent(`
        <style>html,body{margin:0;background:transparent}svg{display:block;width:${size === 128 ? 96 : size}px;height:auto;margin:${size === 128 ? 16 : 0}px}</style>
        ${mark}`);
      await page.screenshot({ path: path.resolve(__dirname, `../extension/icon${size}.png`), omitBackground: true });
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
