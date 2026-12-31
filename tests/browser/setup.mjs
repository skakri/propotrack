// One server and one browser for all browser tests.
import { after } from "node:test";
import { chromium } from "playwright";
import { preview } from "vite";

const server = process.env.MAP_URL
  ? null
  : await preview({ preview: { host: "127.0.0.1", port: 4173, strictPort: true } });
export const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || undefined });
// Playwright cannot intercept what a service worker requests. tests/offline.mjs covers it.
const newPage = browser.newPage.bind(browser);
export const errors = [];
browser.newPage = async (options) => {
  const tab = await newPage({ serviceWorkers: "block", ...options });
  tab.on("pageerror", (error) => errors.push(error.message));
  return tab;
};
// Until the map is finished.
export const shown = (tab) =>
  tab.waitForFunction(() =>
    document.querySelector("#status").textContent.match(/^(CCIR|No recent)/),
  );
export const url = process.env.MAP_URL ?? "http://127.0.0.1:4173";
after(async () => {
  await browser.close();
  server?.httpServer.close();
});
// Nobody has answered the location question yet.
export const unanswered = async (options = {}) => {
  const visitor = await browser.newPage({ viewport: { width: 390, height: 844 }, ...options });
  await visitor.addInitScript(() => {
    navigator.geolocation.getCurrentPosition = (success, failure) => {
      window.resolveLocation = () => success({ coords: { latitude: 51.5, longitude: -0.1 } });
      window.denyLocation = failure;
    };
  });
  await visitor.clock.install();
  await visitor.goto(url);
  await visitor.waitForFunction(() => window.resolveLocation);
  return visitor;
};
export const picture = (visitor) =>
  visitor.evaluate(() => document.querySelector("#logo").toDataURL());
