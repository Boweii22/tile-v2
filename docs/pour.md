# Pour

Tip your phone and its water runs out into the laptop beside it.

Pour is finished as a world, but it is **not in a world picker yet**: the picker, with its "Watch" group and the label "Needs 2 screens and tilt", comes in milestone 5. Until then, open it by address.

## Try it

**In the simulator (one computer):** `pnpm dev`, then open `http://localhost:5173/sim.html?world=pour` (or pick "Pour" from the menu at the top of the panel).

1. Click a screen's edge to select it. A **Tilt** slider appears in the panel. Slide the phone's tilt to about 25° and its water pours across the gap into the next screen.
2. Or drag a screen's water sideways with the mouse: it piles up on that side and pours over.
3. Turn up delay and lost messages. The water still arrives, and the total stays the same.
4. Select a screen and press Remove while it's pouring. A few seconds later its water pours out into the nearest screen.

**With real devices:** `pnpm dev:https`, then open `https://<this computer's address>:5173/?world=pour` on the first device and press **Join with this screen**. Other devices join with the QR code or the short code, and they get Pour too: the world travels with the room's secret.

Tilt needs the https address. On plain http, Pour offers dragging instead.

## How the water moves

- Each screen is a glass tank seen from the side. "Down" is that screen's own bottom edge.
- Water is counted in whole units, where 1 unit is 1 mm² of tank cross-section. Units only move between tanks and droplets, so the total is exact. A new screen brings fresh water (42% full).
- The water level is the amount ÷ the screen's width, so the same water stands lower on a wide laptop than on a narrow phone.
- The surface is a straight line at the current lean, plus three standing waves (sloshing). It is not a full fluid simulation.
- The lean follows tilt (×2.6) or a drag. It has weight: it overshoots a little and settles.
- Water spills over a side only if another screen sits beside that side, within 15 cm. The further you tip, the lower the spill point, so a screen tipped right over empties completely.
- Spilled water becomes droplets. They fly through the real gap, in table millimetres, towards the screen they were poured at, then fall into its tank. A droplet that misses steers onto the nearest screen. Nothing stays in a gap.
- Colours mix by amount where they meet. The fish ride the stream. An empty screen shows wet sand and an annoyed crab.
- A screen that leaves keeps its water for 5 seconds, in case it is just reconnecting. After that its water pours out into the nearest screen.
- A locked screen keeps its water and settles level.

## Asking for tilt

On a touch device, a sheet first says why: "Pour uses this screen's tilt to tip its water into the screen beside it." It has two buttons, **Use tilt** and **Drag instead**.
- Only **Use tilt** asks the browser. On iPhone, that's the system permission prompt.
- If permission is refused, the device has no sensor, or the page isn't https, a one-line note says so and offers dragging.
- The menu can ask again.
- Only the lean (two numbers) is sent to the other screens, and only while playing.

Other ways to play: drag the water sideways, or hold the left or right arrow key.

## Checks

- `worlds/pour/src/pour.test.ts` checks:
  - pouring and levels
  - pouring only towards a neighbour
  - 50 pours with an exact total on every frame
  - colour mixing
  - drag
  - a screen leaving, and coming back within the grace time
  - the leader leaving mid-pour
  - one screen alone
- `tests/e2e/pour.spec.ts` runs separate browsers through the real relay:
  - 2 screens (tilt)
  - 3 screens (keyboard and finger)
  - 4 screens, where one leaves halfway through a pour and comes back
  - the tilt question
  - code joiners getting Pour, and the pond still being the default
- `tests/e2e/pour-sim.spec.ts` runs the simulator at 200 ms of delay and 5% lost messages.

## Real-device checklist

Use two devices side by side, the joined screens edge to edge, with `pnpm dev:https`.

- [ ] The phone shows "Tip to pour". **Use tilt** brings up the permission prompt on iPhone. Allow it.
- [ ] Tipping the phone towards the laptop: the water leans the right way, with no mirror image or sideways mix-up. Try portrait and landscape.
- [ ] Tipping away from the laptop: the water sloshes but nothing pours.
- [ ] Tipping further: a stream crosses the gap and lands in the laptop. The laptop's level rises, and the phone ends up with sand and a crab.
- [ ] The fish goes with the water.
- [ ] Refuse permission (or use http): a note offers dragging, and dragging works.
- [ ] Lock the phone mid-pour, then unlock it: nothing is lost, and the water settles.
- [ ] Close the phone's page: after about 5 seconds its water pours into the laptop.
- [ ] Turn on Reduce Motion: smaller waves and no splash rings.
- [ ] It feels smooth (about 60 fps) on a mid-range phone.

**Not tested on real hardware:** all of it. No real iPhone, Android phone, iPad, Safari or Firefox has run Pour.
- The tilt maths for each screen orientation (`apps/web/src/app/tilt.ts`) follows the specification but has not been checked against a real sensor.
- The iPhone permission flow and the frame rate on a phone are also untested.
- The automated tests feed tilt through the same call the sensor uses, in Chromium only.

## A 10-second video idea (works on mute)

1. **0–2 s:** top-down shot. A phone and a laptop lie side by side on a yellow table. The phone's water is teal, with a koi in it. The laptop's water is pink.
2. **2–5 s:** a hand lifts the phone's left edge. The teal water leans, then pours off the right edge in a stream that jumps the gap between the two devices and splashes into the laptop.
3. **5–7 s:** the laptop's level rises visibly and its water turns teal-pink. The koi lands with a splash and swims off.
4. **7–9 s:** the phone, now empty: wet sand and a small red crab, shaking a claw at the camera.
5. **9–10 s:** caption on the table: "Tip it. It pours." Then the app's name.
