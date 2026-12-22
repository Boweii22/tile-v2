# Testing on real devices

Automated tests run in Chromium on one computer, including three separate
browsers in one room through the real relay. They cannot tell us how real
phones behave: touch edges, sleeping screens, Safari's rules, flaky Wi-Fi.
Use this list, and record what you saw.

## Set-up

1. On the computer: `pnpm dev` (or `pnpm dev:https`, see [https.md](https.md)).
2. On the first screen, open the address Vite prints under "Network" and press **Join with this screen**.
3. On each other device, scan the picture code, or open the same address and type the short code.

## Checklist (milestone 2)

For each device pair, tick what works and write down what does not.

- [ ] The second device joins by scanning the picture code.
- [ ] A device joins by typing the short code.
- [ ] The pill shows the right number of screens on every device.
- [ ] Arrange screens: every device shows its big number; dragging a number moves that screen; the fish then crosses at the right place.
- [ ] Match a bank card: the outline can be matched; afterwards things are the same physical size on both screens.
- [ ] Leave the pond running together for 10 minutes. The fish never jumps at a seam.
- [ ] Turn one device's Wi-Fi off for 5 s and back on. It rejoins by itself and the message "Lost touch… Still trying" goes away.
- [ ] Lock the leader's screen (the first device). The pond carries on on the others without a jump. Unlock it: it rejoins.
- [ ] Reload one page. It returns to its old place on the table.
- [ ] Rotate a phone (portrait ↔ landscape). Its window onto the pond changes shape; nothing breaks.
- [ ] Problem messages are calm and readable.

## Devices

| Device | Browser | Tested? | Notes |
| --- | --- | --- | --- |
| iPhone | Safari | **Not yet tested** | No full screen for web pages; wake lock needs https |
| Android phone | Chrome | **Not yet tested** | |
| iPad | Safari | **Not yet tested** | |
| Windows laptop | Chrome / Edge | Automated tests only (Chromium) | |
| Mac | Safari / Chrome | **Not yet tested** | |
| Any | Firefox | **Not yet tested** | |

## Pour

Pour has its own checklist: [pour.md](pour.md#real-device-checklist).
