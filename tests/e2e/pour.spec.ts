/**
 * Pour on the real app: separate browsers in one room through the real relay.
 * Browsers here have no tilt sensor, so tilt is fed through the same call the
 * sensor uses (window.__tile.tilt), and the keyboard and mouse ways to play
 * are tested as a person would use them.
 */
import { expect, test, type Browser, type Page } from '@playwright/test';

const SIZES = {
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  tablet: { viewport: { width: 820, height: 1180 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 },
  laptop: { viewport: { width: 1280, height: 800 } },
} as const;
type Kind = keyof typeof SIZES;

interface Water {
  tanks: { id: string; vol: number; gone: number | null; col: number[] }[];
  drops: unknown[];
  fish: { tank: string | null }[];
  added: number;
}

async function open(browser: Browser, kind: Kind, url: string): Promise<Page> {
  const ctx = await browser.newContext(SIZES[kind]);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => {
    throw e;
  });
  await page.goto(url);
  return page;
}

const tile = <T>(p: Page, f: (t: NonNullable<Window['__tile']>) => T) => p.evaluate(`(${f.toString()})(window.__tile)`) as Promise<T>;
const water = (p: Page) => tile(p, (t) => t.latest()) as Promise<Water | null>;
const id = (p: Page) => tile(p, (t) => t.id()) as Promise<string>;
const total = (w: Water) => w.tanks.reduce((n, t) => n + t.vol, 0) + (w.drops as { v: number }[]).reduce((n, d) => n + d.v, 0);
const vol = (w: Water, who: string) => w.tanks.find((t) => t.id === who)?.vol ?? -1;

/** Answer the tilt question the way a person would: the phone has no sensor over http. */
async function answerTilt(p: Page, use: boolean) {
  if (!(await p.locator('#tilt').isVisible())) return;
  await p.click(use ? '#tilt-use' : '#tilt-drag');
  await expect(p.locator('#tilt')).toBeHidden();
}

/** Open a Pour room on `kinds[0]`, then bring the others in by link, left to right. */
async function room(browser: Browser, kinds: Kind[]): Promise<{ pages: Page[]; link: string }> {
  const first = await open(browser, kinds[0]!, '/?world=pour');
  await first.click('#s-join');
  await expect.poll(() => tile(first, (t) => t.world())).toBe('pour');
  await answerTilt(first, false);
  const link = first.url().replace('http://localhost:5174', '');
  expect(link).toMatch(/#r=[A-Za-z0-9_-]{22}-pour$/);
  const pages = [first];
  for (const k of kinds.slice(1)) {
    const p = await open(browser, k, link);
    await expect.poll(() => tile(p, (t) => t.world())).toBe('pour');
    pages.push(p);
    for (const q of pages) await expect.poll(() => tile(q, (t) => t.count()), { timeout: 15_000 }).toBe(pages.length);
  }
  for (const p of pages) await answerTilt(p, false);
  // Everyone sees every tank.
  for (const p of pages) await expect.poll(async () => (await water(p))?.tanks.length ?? 0, { timeout: 10_000 }).toBe(pages.length);
  return { pages, link };
}

/** Water is never made or lost: every screen's newest state adds up, every check. */
async function exact(pages: Page[]) {
  for (const p of pages) {
    const w = await water(p);
    expect(w).not.toBeNull();
    expect(total(w!)).toBe(w!.added);
  }
}

/** Wait until nothing is in the air and every screen agrees on every tank. */
async function settled(pages: Page[]) {
  await expect
    .poll(
      async () => {
        const ws = await Promise.all(pages.map(water));
        if (ws.some((w) => !w || w.drops.length)) return 'pouring';
        const key = (w: Water) => w.tanks.map((t) => `${t.id}:${t.vol}`).join(',');
        return ws.every((w) => key(w!) === key(ws[0]!)) ? 'still' : 'disagree';
      },
      { timeout: 30_000 },
    )
    .toBe('still');
}

test('two screens: tipping the phone pours all its water into the laptop beside it', async ({ browser }) => {
  const { pages } = await room(browser, ['phone', 'laptop']);
  const [phone, laptop] = pages as [Page, Page];
  const [p, l] = [await id(phone), await id(laptop)];
  const before = (await water(laptop))!;
  const phoneWater = vol(before, p);
  const laptopWater = vol(before, l);
  expect(phoneWater).toBeGreaterThan(1000);
  // Tip the phone's right edge down by about 25°, towards the laptop.
  await tile(phone, (t) => {
    const iv = setInterval(() => t.tilt({ x: Math.sin((25 * Math.PI) / 180), y: 0 }), 50);
    (window as unknown as { stopTilt: () => void }).stopTilt = () => {
      clearInterval(iv);
      t.tilt(null);
    };
  });
  await expect.poll(async () => vol((await water(laptop))!, p), { timeout: 15_000 }).toBe(0);
  await phone.evaluate(() => (window as unknown as { stopTilt: () => void }).stopTilt());
  await settled(pages);
  const after = (await water(laptop))!;
  expect(vol(after, l)).toBe(laptopWater + phoneWater);
  expect(after.fish.every((f) => f.tank === l)).toBe(true);
  await exact(pages);
});

test('three screens: pour with the keyboard and with a finger, and nothing is lost', async ({ browser }) => {
  const { pages } = await room(browser, ['laptop', 'phone', 'tablet']);
  const [laptop, phone, tablet] = pages as [Page, Page, Page];
  const ids = await Promise.all(pages.map(id));
  const start = (await water(tablet))!;
  // Laptop: hold the right arrow key; its water piles up on the right and pours into the phone.
  await laptop.locator('#sea').focus();
  await laptop.keyboard.down('ArrowRight');
  await expect.poll(async () => vol((await water(tablet))!, ids[0]!), { timeout: 15_000 }).toBeLessThan(vol(start, ids[0]!) * 0.7);
  await laptop.keyboard.up('ArrowRight');
  // Phone (now overfull): a finger drags its water to the right, into the tablet.
  const box = (await phone.locator('#sea').boundingBox())!;
  await phone.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.6);
  await phone.mouse.down();
  for (let i = 1; i <= 10; i++) await phone.mouse.move(box.x + box.width * (0.3 + i * 0.05), box.y + box.height * 0.6);
  await expect.poll(async () => vol((await water(tablet))!, ids[2]!), { timeout: 15_000 }).toBeGreaterThan(vol(start, ids[2]!));
  await phone.mouse.up();
  await settled(pages);
  await exact(pages);
});

test('four screens: one leaves halfway through a pour and comes back; every drop is kept', async ({ browser }) => {
  const { pages, link } = await room(browser, ['laptop', 'phone', 'tablet', 'phone']);
  const ids = await Promise.all(pages.map(id));
  const [a, b, c, d] = pages as [Page, Page, Page, Page];
  // The laptop starts pouring into the first phone.
  await tile(a, (t) => {
    const iv = setInterval(() => t.tilt({ x: 0.45, y: 0 }), 50);
    (window as unknown as { stopTilt: () => void }).stopTilt = () => {
      clearInterval(iv);
      t.tilt(null);
    };
  });
  await expect.poll(async () => ((await water(c))!.drops.length), { timeout: 10_000 }).toBeGreaterThan(0);
  // Halfway: the tablet's page closes (battery, walked off).
  const added = (await water(c))!.added;
  await c.context().close();
  for (const p of [a, b, d]) await expect.poll(() => tile(p, (t) => t.count()), { timeout: 15_000 }).toBe(3);
  await a.evaluate(() => (window as unknown as { stopTilt: () => void }).stopTilt());
  // After a few seconds its water pours out to the nearest screen and its tank goes.
  await expect.poll(async () => (await water(a))!.tanks.some((t) => t.id === ids[2]), { timeout: 20_000 }).toBe(false);
  await settled([a, b, d]);
  const mid = (await water(b))!;
  expect(mid.added).toBe(added);
  await exact([a, b, d]);
  // It comes back (a reload is a new screen in the same place) and brings fresh water.
  const back = await open(browser, 'tablet', link);
  await answerTilt(back, false);
  for (const p of [a, b, d, back]) await expect.poll(() => tile(p, (t) => t.count()), { timeout: 15_000 }).toBe(4);
  await expect.poll(async () => (await water(back))?.tanks.length ?? 0, { timeout: 10_000 }).toBe(4);
  const fresh = (await water(back))!;
  expect(fresh.added).toBeGreaterThan(added);
  await settled([a, b, d, back]);
  await exact([a, b, d, back]);
});

test('the tilt question comes first, and without a sensor or https it offers dragging', async ({ browser }) => {
  const first = await open(browser, 'laptop', '/?world=pour');
  await first.click('#s-join');
  const phone = await open(browser, 'phone', first.url().replace('http://localhost:5174', ''));
  await expect(phone.locator('#tilt')).toBeVisible();
  await expect(phone.locator('#tilt-title')).toHaveText('Tip to pour');
  // A laptop has no tilt sensor to offer.
  await expect(first.locator('#tilt')).toBeHidden();
  await phone.click('#tilt-use');
  await expect(phone.locator('#status')).toHaveText(/drag the water sideways/i);
  // The question can be asked again from the menu.
  await phone.locator('#sea').click({ position: { x: 300, y: 20 } });
  await phone.click('#pill');
  await expect(phone.locator('#m-tilt')).toBeVisible();
});

test('the pond still opens by default, and Pour rooms stay Pour for code joiners', async ({ browser }) => {
  const pond = await open(browser, 'laptop', '/');
  await pond.click('#s-join');
  await expect.poll(() => tile(pond, (t) => t.world())).toBe('pond');
  const pourRoom = await open(browser, 'laptop', '/?world=pour');
  await pourRoom.click('#s-join');
  await expect.poll(() => tile(pourRoom, (t) => t.code())).toMatch(/^[2-9A-Z]{3} [2-9A-Z]{3}$/);
  const code = await tile(pourRoom, (t) => t.code());
  const joiner = await open(browser, 'laptop', '/');
  await joiner.fill('#s-code', code);
  await joiner.click('#s-code-go');
  await expect.poll(() => tile(joiner, (t) => t.world())).toBe('pour');
});
