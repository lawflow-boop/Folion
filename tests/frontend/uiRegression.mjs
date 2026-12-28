// Run after npm run build with Chrome and Playwright available to Node (local or NODE_PATH).
// Uses a disposable browser context, the production bundle and built-in fictional cases.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { preview } from 'vite';

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ channel: 'chrome' });
let server;
try {
  server = await preview({ preview: { host: '127.0.0.1', port: 0 } });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const label = text => page.getByText(text, { exact: true }).first();
  const settings = async () => {
    await page.keyboard.press('Meta+,');
    await label('通用与外观').click();
    await label('深色护眼').scrollIntoViewIfNeeded();
  };
  const theme = () => page.evaluate(() => document.documentElement.dataset.theme || 'light');
  const savedTheme = () => page.evaluate(() => JSON.parse(localStorage.getItem('clearfolio_demo_cfg_v1')).theme);
  // A theme update and its color transitions can span multiple frames.
  const settle = () => page.evaluate(async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.allSettled(document.getAnimations()
      .filter(a => a instanceof CSSTransition).map(a => a.finished));
  });
  const checkContrast = async locator => {
    await settle();
    const ratio = await locator.evaluate(el => {
      const rgb = value => value.match(/[\d.]+/g).map(Number);
      const luminance = color => color.slice(0, 3).reduce((sum, byte, i) => {
        const x = byte / 255;
        const linear = x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
        return sum + [0.2126, 0.7152, 0.0722][i] * linear;
      }, 0);
      let bg = [0, 0, 0];
      let remaining = 1;
      for (let node = el; node && remaining > 0; node = node.parentElement) {
        const color = rgb(getComputedStyle(node).backgroundColor);
        const alpha = color[3] ?? 1;
        bg = bg.map((c, i) => c + remaining * alpha * color[i]);
        remaining *= 1 - alpha;
      }
      const r = (luminance(rgb(getComputedStyle(el).color)) + 0.05) / (luminance(bg) + 0.05);
      return Math.max(r, 1 / r);
    });
    assert.ok(ratio >= 4.5, (await locator.innerText()) + ' contrast ' + ratio);
    return ratio.toFixed(2);
  };

  await page.goto(server.resolvedUrls.local[0]);
  await label('3.我方证据').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.accent), 'ink');
  for (const close of [
    () => page.keyboard.press('Escape'),
    () => page.locator('button[title="设置 (⌘,)"]').click(),
    () => label('案件处理').click(),
    () => label('完成并返回').click(),
  ]) {
    await settings();
    const dark = (await theme()) === 'light';
    await label(dark ? '深色护眼' : '浅色纸感').click();
    await close();
    await label('完成并返回').waitFor({ state: 'hidden' });
    assert.equal(await savedTheme(), dark ? 'dark' : 'light');
    await page.reload();
    await label('3.我方证据').waitFor();
    assert.equal(await theme(), dark ? 'dark' : 'light');
  }

  // Reject one write. The draft must remain open and allow a successful retry.
  await settings();
  await page.evaluate(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'clearfolio_demo_cfg_v1') {
        Storage.prototype.setItem = write;
        throw new Error('Simulated write failure');
      }
      return write.call(this, key, value);
    };
  });
  await label('深色护眼').click();
  await page.keyboard.press('Escape');
  await label('设置保存失败，点击重试').click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');

  for (const [name, key] of [['松烟青', 'pine'], ['暖陶赭', 'terra'], ['曜石炭', 'ink']]) {
    await label(name).click();
    await page.waitForFunction(k => document.documentElement.dataset.accent === k, key);
    for (const [mode, text] of [['light', '浅色纸感'], ['dark', '深色护眼']]) {
      await label(text).click();
      await page.waitForFunction(m => (document.documentElement.dataset.theme || 'light') === m, mode);
      const ink = await checkContrast(label(name));
      const fill = await checkContrast(label('新建案件'));
      await label('新建案件').hover();
      const hover = await checkContrast(label('新建案件'));
      await page.mouse.move(0, 0);
      console.log(key, mode, { ink, fill, hover });
    }
  }
  await page.keyboard.press('Escape');
  await label('3.我方证据').click();
  await label('0.原始材料').click();
  const selected = page.locator('[data-tree-kind="file"] [class*="font-semibold"]').first();
  console.log('Selected file', await checkContrast(selected));

  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }],
  });
  assert.ok(await page.evaluate(() => matchMedia('(prefers-reduced-transparency: reduce)').matches));
  await checkContrast(label('Folion · 案界'));
  for (const token of ['--bg-toolbar', '--bg-sidebar']) {
    const surface = page.locator('[class*="bg-[var(' + token + ')]"]').first();
    assert.deepEqual(await surface.evaluate(e => {
      const s = getComputedStyle(e);
      return [s.backgroundColor, s.backdropFilter];
    }), ['rgb(22, 23, 26)', 'none']);
  }
  await label('庭审辅助').click();
  const reminder = label('本功能仅适用于模拟庭审，如需在正式庭审使用，请先获得相关授权。');
  await reminder.waitFor();
  for (const width of [1024, 1152, 1280, 1440]) {
    await page.setViewportSize({ width, height: 680 });
    await settle();
    const spans = await page.locator('header button').evaluateAll(buttons => buttons.map(b => {
      const { left, right } = b.getBoundingClientRect();
      return [left, right];
    }));
    assert.ok(spans.length >= 10);
    assert.equal(await page.locator('header').getByText(/自动成果|表格审查/).count(), 0);
    spans.forEach(([left, right], i) => {
      assert.ok(left >= (spans[i - 1]?.[1] ?? 0) && right <= width, 'Header overlap at ' + width + ': ' + JSON.stringify(spans));
    });
    assert.ok(await reminder.evaluate(e => e.scrollWidth <= e.clientWidth &&
      e.scrollHeight <= e.clientHeight && e.getBoundingClientRect().bottom <= innerHeight));
    await label('开启实时转写').click({ trial: true });
  }
  assert.deepEqual(errors, []);
  console.log('UI regression passed');
} finally {
  await browser.close();
  await server?.close();
}
