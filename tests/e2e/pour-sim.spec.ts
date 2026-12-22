/**
 * Pour in the simulator: three pretend screens over a pretend network with
 * delay and lost messages, tipped with the simulator's own tilt control.
 */
import { expect, test, type Page } from '@playwright/test';

interface S {
  tanks: { id: string; vol: number; g: { w: number } }[];
  drops: { v: number }[];
  added: number;
}
const state = (p: Page, i: number) => p.evaluate((n) => window.__sim!.state(n), i) as Promise<S | null>;
const total = (s: S) => s.tanks.reduce((n, t) => n + t.vol, 0) + s.drops.reduce((n, d) => n + d.v, 0);

test('pours across the gaps with 200 ms delay and 5% lost messages, and keeps every drop', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/sim.html?world=pour');
  await page.evaluate(() => window.__sim!.setConditions({ delay: 200, jitter: 30, loss: 0.05 }));
  await page.waitForTimeout(6000);
  expect(await page.evaluate(() => window.__sim!.count())).toBe(3);
  const s0 = (await state(page, 0))!;
  // Tanks are listed in the order screens joined, which the clocks decide: find the phone by its size.
  const phoneId = s0.tanks.find((t) => t.g.w === 70)!.id;
  // The phone (left) tips 25° right, towards the tablet.
  await page.evaluate(() => window.__sim!.tilt(0, 25));
  await expect.poll(async () => (await state(page, 1))!.tanks.find((t) => t.id === phoneId)!.vol, { timeout: 20_000 }).toBe(0);
  await page.evaluate(() => window.__sim!.tilt(0, 0));
  // Every screen's view adds up exactly, and the stream finishes.
  await expect.poll(async () => (await state(page, 2))!.drops.length, { timeout: 30_000 }).toBe(0);
  for (const i of [0, 1, 2]) {
    const s = (await state(page, i))!;
    expect(total(s)).toBe(s.added);
  }
  // The tilt control is in the selected screen's panel.
  await page.evaluate(() => window.__sim!.select(0));
  await expect(page.getByRole('slider', { name: 'Tilt' })).toBeVisible();
  expect(errors).toEqual([]);
});

for (const width of [360, 1280]) {
  test(`pour simulator screenshot at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/sim.html?world=pour');
    await page.waitForTimeout(7000); // clocks converge and the screens join up
    await page.evaluate(() => window.__sim!.tilt(0, 30));
    await page.waitForTimeout(800);
    await page.screenshot({ path: `test-results/screens/pour-sim-${width}.png`, fullPage: true });
  });
}
