import { devices } from "@playwright/test";

// Screen sizes for 4-devices.spec.ts. This is browser emulation, not testing on physical devices.
// "pw" sizes come from Playwright's own device list. The others are published CSS viewport sizes (width x height of the
// screen); the owner can change them with Android's display size setting.
export interface Profile { name: string; use: Record<string, unknown>; group: "desktop" | "android" | "iphone" | "tablet" }

const pw = (name: string, group: Profile["group"]): Profile => {
  const { defaultBrowserType: _, ...use } = devices[name]; // Edge is used for all of them
  return { name, use, group };
};
const ANDROID = "Mozilla/5.0 (Linux; Android 15; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";
const phone = (name: string, width: number, height: number, deviceScaleFactor: number): Profile =>
  ({ name, group: "android", use: { viewport: { width, height }, deviceScaleFactor, isMobile: true, hasTouch: true, userAgent: ANDROID } });
const desktop = (name: string, width: number, height: number, deviceScaleFactor = 1): Profile =>
  ({ name, group: "desktop", use: { viewport: { width, height }, deviceScaleFactor } });

export const DESKTOP = [
  desktop("1280x585 (this laptop's real window: 1920x1080 at 150%)", 1280, 585, 1.5),
  desktop("1272x588 (the same in Edge)", 1272, 588, 1.5),
  desktop("1280x720", 1280, 720), desktop("1366x768", 1366, 768), desktop("1440x900", 1440, 900),
  desktop("1536x864", 1536, 864, 1.25), desktop("1920x1080", 1920, 1080), desktop("1152x600 (narrow window)", 1152, 600),
];
export const ANDROIDS = [
  pw("Galaxy S9+", "android"), pw("Galaxy S24", "android"), phone("Galaxy S25 Ultra", 412, 891, 3.5), phone("Galaxy S21 Ultra", 384, 854, 3.75),
  phone("Galaxy A (budget, 360x800)", 360, 800, 2), phone("Galaxy A55 (412x892)", 412, 892, 2.625), pw("Galaxy A55", "android"),
  pw("Galaxy Z Flip 7", "android"), pw("Galaxy Z Flip 7 Cover", "android"), pw("Galaxy Z Flip 6 Cover", "android"),
  pw("Galaxy Z Fold 7", "android"), pw("Galaxy Z Fold 7 Cover", "android"), pw("Galaxy Z Fold 6", "android"),
  pw("Pixel 10", "android"), pw("Pixel 10 Pro XL", "android"),
  pw("Galaxy S24 landscape", "android"),
].filter((p) => p.use.viewport);
export const IPHONES = ["iPhone SE", "iPhone SE (3rd gen)", "iPhone 12 Mini", "iPhone 12", "iPhone 13", "iPhone 13 Pro Max", "iPhone 14", "iPhone 14 Plus", "iPhone 15", "iPhone 15 Pro Max",
  "iPhone 16", "iPhone 16 Pro", "iPhone 16 Pro Max", "iPhone 17", "iPhone Air", "iPhone 17 Pro", "iPhone 17 Pro Max",
  "iPhone SE (3rd gen) landscape", "iPhone 15 landscape", "iPhone 17 Pro Max landscape"].map((n) => pw(n, "iphone"));
export const TABLETS = ["iPad Mini", "iPad (gen 7)", "iPad (gen 11)", "iPad Pro 11", "Galaxy Tab S9", "Galaxy Tab S4", "iPad Mini landscape", "iPad Pro 11 landscape", "Galaxy Tab S9 landscape"].map((n) => pw(n, "tablet"));
