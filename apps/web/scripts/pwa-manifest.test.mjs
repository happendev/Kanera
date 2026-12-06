import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { JSDOM } from "jsdom";

const root = resolve(import.meta.dirname, "../public");
const index = readFileSync(resolve(import.meta.dirname, "../src/index.html"), "utf8")
  .replace('<script src="/manifest.js"></script>', () => `<script>${readFileSync(resolve(root, "manifest.js"), "utf8")}</script>`);

test("Android Samsung Internet gets the compatible manifest while Chrome keeps share capture", () => {
  for (const [userAgent, expected] of [
    ["Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120 SamsungBrowser/25.0", "manifest-samsung.es.json"],
    ["Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120", "manifest.es.json"],
  ]) {
    const dom = new JSDOM(index, {
      url: "https://board.kanera.app/",
      runScripts: "dangerously",
      beforeParse(window) {
        window.localStorage.setItem("kanera-locale", "es");
        Object.defineProperty(window.navigator, "userAgent", { value: userAgent });
      },
    });
    assert.equal(dom.window.document.querySelector('link[rel="manifest"]')?.getAttribute("href"), `/assets/favicon/${expected}`);
    dom.window.close();
  }
});

// Browser macrolanguage preferences must choose the same Bokmål asset as the app loader.
test("regional, script and macrolanguage preferences select supported manifests", () => {
  for (const [preference, locale] of [["nl-BE", "nl"], ["nb-NO", "nb"], ["no-NO", "nb"], ["zh", "zh-CN"], ["zh-SG", "zh-CN"], ["zh-HK", "zh-TW"], ["zh-MO", "zh-TW"], ["zh-Hant", "zh-TW"], ["zh-Hans", "zh-CN"], ["zh-Hans-HK", "zh-CN"], ["zh-Hant-CN", "zh-TW"], ["ZH_hant_MO", "zh-TW"]]) {
    const dom = new JSDOM(index, {
      url: "https://board.kanera.app/",
      runScripts: "dangerously",
      beforeParse(window) {
        Object.defineProperty(window.navigator, "languages", { value: [preference] });
      },
    });
    assert.equal(dom.window.document.querySelector('link[rel="manifest"]')?.getAttribute("href"), `/assets/favicon/manifest.${locale}.json`);
    dom.window.close();
  }
});
