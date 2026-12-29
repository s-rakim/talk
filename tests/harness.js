import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const scenario = new AsyncLocalStorage();
export const root = fileURLToPath(new URL('..', import.meta.url));
export const fixture = (name) => join(root, 'tests/fixtures', name);
const shots = join(root, 'tests/shots');
mkdirSync(shots, { recursive: true });

const TYPES = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.woff2': 'font/woff2',
};

// Served from /talk/ like GitHub Pages does, to catch absolute paths.
export async function serve() {
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://x').pathname.replace(/^\/talk\//, '') || 'index.html';
    try {
      const body = readFileSync(join(root, path));
      res.setHeader('content-type', TYPES[extname(path)] ?? 'application/octet-stream');
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((ready) => server.listen(0, ready));
  return { home: `http://localhost:${server.address().port}/talk/`, close: () => server.close() };
}

export const engine = process.env.BROWSER ?? 'chromium';

export function launch() {
  const args = [
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required',
    `--use-file-for-fake-audio-capture=${fixture('en.wav')}`, '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
  ];
  const playwright = createRequire(import.meta.url)('playwright');
  const options = {
    chromium: { args },
    firefox: { firefoxUserPrefs: { 'media.autoplay.default': 0 } },
    webkit: {},
  };
  return playwright[engine].launch(options[engine]);
}

export async function newPage(browser, options = {}) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, deviceScaleFactor: process.env.CI && engine === 'chromium' ? 1 : 2, locale: 'en-US', serviceWorkers: 'block',
    ...(engine === 'chromium' && { permissions: ['microphone'] }),
    ...options,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  const errors = [];
  const log = scenario.getStore() ?? [];
  log.pages = [...(log.pages ?? []), page];
  page.on('console', (m) => /GL Driver/.test(m.text()) || log.push(`${m.type()}: ${m.text()}`));
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource|Cookie/.test(m.text())) errors.push(m.text());
  });
  // Only Chromium can fake a microphone, so the others get a synthetic one.
  if (engine !== 'chromium') {
    await page.addInitScript(() => {
      const fake = async () => {
        const ctx = new AudioContext();
        const tone = ctx.createOscillator();
        const out = ctx.createMediaStreamDestination();
        tone.connect(out);
        tone.start();
        await ctx.resume();
        return out.stream;
      };
      // On the prototype, because WebKit hands out a new mediaDevices object at will.
      MediaDevices.prototype.getUserMedia = fake;
    });
  }
  const shot = (name) => page.screenshot({ path: join(shots, `${engine}-${name}.png`) });
  return { context, page, errors, shot };
}

function watchdog(name) {
  let dog;
  const stuck = new Promise((_, reject) => (dog = setTimeout(() => reject(new Error(`${name} got stuck`)), 90000)));
  stuck.catch(() => {});
  return [stuck, dog];
}

// Runs every scenario, a few at a time, and reports all failures.
// GitHub's machines draw the glass in software, so they take one page at a time.
const weak = !!process.env.CI && engine === 'chromium';
export async function runAll(scenarios, atOnce = weak ? 1 : 3) {
  const list = Object.entries(scenarios).filter(([name]) => !process.argv[2] || name.includes(process.argv[2]));
  const failed = [];
  await Promise.all(Array.from({ length: atOnce }, async () => {
    for (let next; (next = list.shift()); ) {
      const [stuck, dog] = watchdog(next[0]);
      const [name, run] = next;
      const began = Date.now();
      const log = [];
      try {
        await Promise.race([scenario.run(log, run), stuck]);
        console.log(`ok    ${name} (${((Date.now() - began) / 1000).toFixed(1)}s)`);
      } catch (err) {
        failed.push(name);
        for (const page of log.pages ?? []) {
          if (page.isClosed()) continue;
          const now = await Promise.race([
            page.evaluate(() => `${document.querySelector('main')?.innerText.slice(0, 500)}\n${JSON.stringify(window.wire ?? '')}`),
            new Promise((done) => setTimeout(done, 3000, 'no answer')),
          ]).catch((e) => e.message);
          log.push(`On screen: ${now}`);
          await page.screenshot({ path: join(shots, `${engine}-failed-${name.replace(/\W+/g, '-').slice(0, 40)}.png`), timeout: 5000 }).catch(() => {});
        }
        console.log(`FAIL  ${name}\n${err.stack.slice(0, 900)}\nBrowser said:\n${log.slice(-12).join('\n')}\n`);
      }
      clearTimeout(dog);
    }
  }));
  console.log(failed.length ? `${failed.length} failed` : `all good in ${engine}`);
  // Some engines hang while closing, and there's nothing left to wait for.
  if (failed.length) process.exitCode = 1;
  setTimeout(() => process.exit(), 5000).unref();
}
