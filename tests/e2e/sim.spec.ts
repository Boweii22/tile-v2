/**
 * The simulator in a real browser: the real Session, World and renderer,
 * with the pretend network. Checks the milestone 1 bar end to end.
 */
import { expect, test, type Page } from '@playwright/test';

const agreement = (page: Page) => page.evaluate(() => window.__sim!.agreement());

async function waitAgreement(page: Page, ms = 15_000): Promise<number> {
  await expect.poll(() => agreement(page), { timeout: ms }).not.toBeNull();
  return (await agreement(page))!;
}

test.beforeEach(async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/sim.html');
  await page.waitForTimeout(6000); // clocks converge, render delay settles
  expect(errors).toEqual([]);
});

test('three screens share one pond and agree within 5 mm at 150 ms delay', async ({ page }) => {
  expect(await page.evaluate(() => window.__sim!.count())).toBe(3);
  const leaders = await page.evaluate(() => window.__sim!.leaders());
  expect(new Set(leaders).size).toBe(1);
  expect(await waitAgreement(page)).toBeLessThan(5);
});

test('the fish crosses from screen to screen', async ({ page }) => {
  const seen = new Set<number>();
  for (let i = 0; i < 60 && seen.size < 2; i++) {
    const on = await page.evaluate(() => window.__sim!.fishOn());
    for (const v of on) if (typeof v === 'number' && v >= 0) seen.add(v);
    await page.waitForTimeout(1000);
  }
  expect(seen.size).toBeGreaterThanOrEqual(2);
  expect(await waitAgreement(page)).toBeLessThan(5);
});

test('bad network: 200 ms delay and 5% lost messages', async ({ page }) => {
  await page.evaluate(() => window.__sim!.setConditions({ delay: 200, jitter: 30, loss: 0.05 }));
  await page.waitForTimeout(8000);
  expect(await waitAgreement(page)).toBeLessThan(5);
});

test('the leader disappears mid-swim and the pond carries on', async ({ page }) => {
  const before = (await page.evaluate(() => window.__sim!.leaders()))[0]!;
  const index = await page.evaluate((id) => window.__sim!.footprints().findIndex((f) => f.id === id), before);
  await page.evaluate((i) => window.__sim!.kill(i), index);
  await page.waitForTimeout(5000);
  const after = await page.evaluate(() => window.__sim!.leaders());
  expect(after.length).toBe(2);
  expect(new Set(after).size).toBe(1);
  expect(after[0]).not.toBe(before);
  expect(await waitAgreement(page)).toBeLessThan(5);
});

test('a lily pad dragged off the phone lands on the next screen', async ({ page }) => {
  type Pad = { x: number; y: number; r: number; owner: string | null };
  const state = (await page.evaluate(() => window.__sim!.state(0))) as { pads: Pad[] };
  const fps = await page.evaluate(() => window.__sim!.footprints());
  // Find the pad on the leftmost screen (the phone).
  const phone = fps.reduce((a, b) => (a.x < b.x ? a : b));
  const pad = state.pads.find((p) => p.x > phone.x && p.x < phone.x + phone.w)!;
  expect(pad).toBeTruthy();
  const from = await page.evaluate((p) => window.__sim!.toPage(p), { x: pad.x, y: pad.y });
  const edge = await page.evaluate((p) => window.__sim!.toPage(p), { x: phone.x + phone.w + 4, y: pad.y });
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  // A quick drag to the edge: the finger leaves the glass moving fast.
  for (let i = 1; i <= 6; i++) {
    await page.mouse.move(from.x + ((edge.x - from.x) * i) / 6, from.y);
    await page.waitForTimeout(16);
  }
  await page.mouse.up();
  await page.waitForTimeout(5000);
  const after = (await page.evaluate(() => window.__sim!.state(0))) as { pads: Pad[] };
  const moved = after.pads[state.pads.indexOf(pad)]!;
  expect(moved.owner).toBeNull();
  // No longer on the phone, and resting on some screen.
  expect(moved.x).toBeGreaterThan(phone.x + phone.w);
  const host = fps.find((f) => moved.x > f.x && moved.x < f.x + f.w && moved.y > f.y && moved.y < f.y + f.h);
  expect(host).toBeTruthy();
});

for (const width of [360, 390, 768, 1280, 1920]) {
  test(`screenshot at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width < 800 ? 844 : 1000 });
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `test-results/screens/sim-${width}.png` });
  });
}
