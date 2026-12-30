'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

test('project tooltip preserves legacy calls and stays visible inside desktop/mobile bounds', { timeout: 30000 }, async () => {
  const browser = await chromium.launch();
  const output = path.resolve(__dirname, '../release-audit');
  fs.mkdirSync(output, { recursive: true });
  try {
    for (const [width, height] of [[1920, 900], [375, 667]]) {
      const page = await browser.newPage({ viewport: { width, height } });
      await page.setContent('<!doctype html><html><head><title>Legacy tooltip control</title></head><body><div id="TipLayer"></div><button>Existing terminal control</button></body></html>');
      await page.evaluate(() => { window.moves = 0; document.onmousemove = () => { window.moves++; }; });
      await page.addScriptTag({ path: path.resolve(__dirname, '../packages/server/legacy/project-tooltip.js') });
      await page.mouse.move(width - 3, height - 3);
      await page.evaluate(() => {
        window.Style[0] = ['#fff', '#111', '#222', '#fafafa', '', '', 'left', 'left', 'sans-serif', 'sans-serif', 'right', '', 3, 3, 500, 0, 1, 8, 10, 10];
        window.Text[0] = ['Skill help', '<strong>Formatted help</strong><p>' + 'LongUnbrokenName'.repeat(15) + '</p>'];
        window.stm(window.Text[0], window.Style[0]);
      });
      const layer = page.locator('#TipLayer');
      assert.equal(await layer.locator('strong').textContent(), 'Formatted help');
      assert.ok(await page.evaluate(() => window.moves > 0));
      const bounds = await layer.boundingBox();
      assert.ok(bounds.x >= 7 && bounds.y >= 7);
      assert.ok(bounds.x + bounds.width <= width - 7 && bounds.y + bounds.height <= height - 7);
      assert.equal(await layer.evaluate(e => e.scrollWidth <= e.clientWidth), true);
      await page.screenshot({ path: path.join(output, 'legacy-tooltip-' + width + '.png') });
      await page.evaluate(() => window.htm());
      assert.equal(await layer.isVisible(), false);
      await page.evaluate(() => { window.Style[0][11] = 'sticky'; window.stm(window.Text[0], window.Style[0]); window.htm(); });
      assert.equal(await layer.isVisible(), true);
      await page.getByRole('button', { name: 'Close', exact: true }).click();
      assert.equal(await layer.isVisible(), false);
      await page.close();
    }
  } finally { await browser.close(); }
});
