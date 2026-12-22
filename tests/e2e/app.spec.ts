/**
 * The real app: separate browsers (a phone, a tablet and a laptop) joining one
 * room through the real relay, with real clocks synced over WebSockets.
 */
import { expect, test, type Browser, type Page } from '@playwright/test';

const SIZES = {
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 },
  tablet: { viewport: { width: 820, height: 1180 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  laptop: { viewport: { width: 1280, height: 800 } },
} as const;

async function open(browser: Browser, kind: keyof typeof SIZES, url = '/'): Promise<Page> {
  const ctx = await browser.newContext(SIZES[kind]);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => {
    throw e;
  });
  await page.goto(url);
  return page;
}

/** Run f(window.__tile) in the page. f must not use anything from this file. */
const tile = <T>(p: Page, f: (t: NonNullable<Window['__tile']>) => T) => p.evaluate(`(${f.toString()})(window.__tile)`) as Promise<T>;

/**
 * How far apart two screens draw the fish at the same shared moment, mm.
 * Each page records [renderTime, x, y]; compare at common render times.
 */
async function disagreement(a: Page, b: Page, since = -Infinity): Promise<{ p95: number; max: number; n: number }> {
  const ha = await a.evaluate(() => window.__tile!.history());
  const hb = await b.evaluate(() => window.__tile!.history());
  const errs: number[] = [];
  let j = 0;
  for (const [t, x, y] of ha) {
    if (t < since) continue;
    while (j < hb.length - 2 && hb[j + 1]![0] < t) j++;
    const p = hb[j];
    const q = hb[j + 1];
    if (!p || !q || p[0] > t || q[0] < t || q[0] - p[0] > 100) continue;
    const f = (t - p[0]) / (q[0] - p[0] || 1);
    errs.push(Math.hypot(x - (p[1] + (q[1] - p[1]) * f), y - (p[2] + (q[2] - p[2]) * f)));
  }
  errs.sort((m, n) => m - n);
  return { p95: errs[Math.floor(errs.length * 0.95)] ?? Infinity, max: errs.at(-1) ?? Infinity, n: errs.length };
}

/** Controls fade after 3 s; like a person, tap the top of the screen to bring them back first. */
async function wake(p: Page): Promise<void> {
  const w = p.viewportSize()!.width;
  await p.locator('#sea').click({ position: { x: Math.round(w * 0.75), y: 20 } });
  await expect(p.locator('#bar')).not.toHaveClass(/quiet/);
}

async function room(browser: Browser) {
  const laptop = await open(browser, 'laptop');
  await laptop.click('#s-join');
  await expect.poll(() => tile(laptop, (t) => t.code())).toMatch(/^[2-9A-Z]{3} [2-9A-Z]{3}$/);
  const link = laptop.url();
  const code = await tile(laptop, (t) => t.code());
  // The phone opens the link (as from the QR code); the tablet types the code.
  const phone = await open(browser, 'phone', link.replace('http://localhost:5174', ''));
  const tablet = await open(browser, 'tablet');
  await tablet.fill('#s-code', code.toLowerCase());
  await tablet.click('#s-code-go');
  for (const p of [laptop, phone, tablet]) await expect.poll(() => tile(p, (t) => t.count()), { timeout: 15_000 }).toBe(3);
  return { laptop, phone, tablet, link };
}

test('three devices join one room by link and by code, and agree where the fish is', async ({ browser }) => {
  const { laptop, phone, tablet } = await room(browser);
  const leaders = await Promise.all([laptop, phone, tablet].map((p) => tile(p, (t) => t.leader())));
  expect(new Set(leaders).size).toBe(1);
  expect(leaders[0]).toBe(await tile(laptop, (t) => t.id())); // the first screen leads
  // The second and third screens placed themselves beside the first, no overlap.
  const devs = await Promise.all([laptop, phone, tablet].map((p) => tile(p, (t) => t.device())));
  const xs = devs.map((d) => d!.x).sort((a, b) => a - b);
  expect(new Set(xs).size).toBe(3);
  await laptop.waitForTimeout(6000);
  for (const [a, b] of [
    [laptop, phone],
    [laptop, tablet],
    [phone, tablet],
  ] as const) {
    const d = await disagreement(a, b);
    console.log('screens agree within (mm):', d);
    expect(d.n).toBeGreaterThan(100);
    expect(d.p95).toBeLessThan(5);
  }
  await expect(laptop.locator('#card')).toBeHidden();
  await expect(laptop.locator('#pill')).toHaveText('3 screens');
});

test('the leader leaves mid-swim and the others carry on together', async ({ browser }) => {
  const { laptop, phone, tablet } = await room(browser);
  await laptop.waitForTimeout(3000);
  await laptop.context().close(); // no goodbye
  await expect.poll(() => tile(phone, (t) => t.count()), { timeout: 15_000 }).toBe(2);
  const [lp, lt] = await Promise.all([tile(phone, (t) => t.leader()), tile(tablet, (t) => t.leader())]);
  expect(lp).toBe(lt);
  expect(lp).not.toBeNull();
  await phone.waitForTimeout(4000);
  const d = await disagreement(phone, tablet);
  expect(d.p95).toBeLessThan(5);
});

test('a device reloads and comes back to its old place', async ({ browser }) => {
  const { phone, laptop } = await room(browser);
  // Move the phone somewhere distinctive with the arrange map's keyboard controls.
  await wake(phone);
  await phone.click('#pill');
  await phone.click('#m-arrange');
  await expect(laptop.locator('#num')).toBeVisible(); // every screen shows its number
  const before = (await tile(phone, (t) => t.device()))!;
  await phone.keyboard.press('ArrowDown');
  await phone.keyboard.press('ArrowDown');
  await expect.poll(async () => (await tile(phone, (t) => t.device()))!.y).toBe(before.y + 20);
  await phone.click('#map-done');
  await expect(laptop.locator('#num')).toBeHidden({ timeout: 5000 });
  const placed = (await tile(phone, (t) => t.device()))!;
  await phone.reload();
  await expect.poll(() => tile(phone, (t) => t.count()), { timeout: 15_000 }).toBe(3);
  const back = (await tile(phone, (t) => t.device()))!;
  expect(back.id).not.toBe(placed.id);
  expect([back.x, back.y, back.rotation]).toEqual([placed.x, placed.y, placed.rotation]);
  // The old copy of the phone is gone from the laptop's table.
  await expect.poll(() => tile(laptop, (t) => t.count()), { timeout: 15_000 }).toBe(3);
});

test('a dropped connection comes back by itself', async ({ browser }) => {
  const { phone, laptop } = await room(browser);
  await phone.context().setOffline(true);
  await expect.poll(() => tile(phone, (t) => t.status()), { timeout: 15_000 }).not.toBe('');
  await phone.waitForTimeout(2000);
  await phone.context().setOffline(false);
  await expect.poll(() => tile(phone, (t) => t.status()), { timeout: 20_000 }).toBe('');
  await expect.poll(() => tile(phone, (t) => t.count()), { timeout: 15_000 }).toBe(3);
  // While cut off the screens may drift apart (the leader's world went on
  // without this one); measure from one second after reconnecting.
  const since = (await tile(phone, (t) => t.now())) + 1000;
  await phone.waitForTimeout(4000);
  const d = await disagreement(phone, laptop, since);
  console.log('after reconnect:', d);
  expect(d.n).toBeGreaterThan(50);
  expect(d.p95).toBeLessThan(5);
});

test('joining goes full screen, and the button and F key toggle it', async ({ browser }) => {
  const p = await open(browser, 'laptop');
  const fs = () => p.evaluate(() => !!document.fullscreenElement);
  await p.click('#s-join');
  await expect.poll(fs).toBe(true);
  await expect(p.locator('#full')).toHaveText('Leave full screen');
  await wake(p);
  await p.click('#full');
  await expect.poll(fs).toBe(false);
  await expect(p.locator('#full')).toHaveText('Full screen');
  await p.locator('#sea').click({ position: { x: 900, y: 150 } }); // the water, clear of the card
  await p.keyboard.press('f');
  await expect.poll(fs).toBe(true);
  // The room keeps working at the new size.
  await expect.poll(() => tile(p, (t) => t.device()?.width ?? 0)).toBeGreaterThan(0);
  await wake(p);
  await p.click('#pill');
  await p.click('#m-leave');
  await expect.poll(fs).toBe(false);
});

test('a wrong code gets a plain answer', async ({ browser }) => {
  const p = await open(browser, 'phone');
  await p.fill('#s-code', 'ZZZ ZZZ');
  await p.click('#s-code-go');
  await expect(p.locator('#s-code-msg')).toContainText('didn’t work');
});

test('the bank-card match changes this screen’s size', async ({ browser }) => {
  const p = await open(browser, 'phone');
  await p.click('#s-join');
  await expect.poll(() => tile(p, (t) => t.device())).not.toBeNull();
  const w0 = (await tile(p, (t) => t.device()))!.width;
  await wake(p);
  await p.click('#pill');
  await p.click('#m-size');
  await p.locator('#size-range').fill('7');
  await p.click('#size-done');
  await expect.poll(async () => (await tile(p, (t) => t.device()))!.pxPerMm).toBeCloseTo(7, 5);
  expect((await tile(p, (t) => t.device()))!.width).toBeCloseTo((w0 * 6) / 7, 3);
});

for (const width of [360, 390, 768, 1280, 1920]) {
  test(`app screenshots at ${width} px`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width, height: width < 800 ? 844 : 1000 } });
    const p = await ctx.newPage();
    await p.goto('/');
    await p.screenshot({ path: `test-results/screens/start-${width}.png` });
    await p.click('#s-join');
    await expect.poll(() => tile(p, (t) => t.code())).toMatch(/ /);
    await p.waitForTimeout(800);
    await p.screenshot({ path: `test-results/screens/first-${width}.png` });
  });
}
