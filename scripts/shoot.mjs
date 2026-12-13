// shoot.mjs — dashboard screenshots for token-radar-06.
//
// Drives a local headless Chromium over the DevTools protocol
// directly (Node's built-in WebSocket is enough; no Playwright or
// Puppeteer dependency) and captures three square JPEGs:
//
//   1-board.jpg     the full board: integrity strip, KPI tiles,
//                   evidence tables and the ranked table
//   2-detail.jpg    one row's detail dialog, scrolled so the farm
//                   benchmarks and plan are in frame
//   3-filtered.jpg  the board narrowed to FARM verdicts
//
// Invocation:
//   node scripts/shoot.mjs --dir <built output dir> --out <screenshots dir>
//
// --dir points at a directory main.ts has already produced (it
// must contain data.js and dashboard/index.html); --out receives
// the JPEGs, normally the repo's screenshots/ folder. Dashboard
// state lives in the URL hash (#p=<slug> opens a detail dialog,
// #verdict=farm applies the filter), so each shot is a navigation
// plus a capture. Chrome runs on a throwaway profile with a
// randomly chosen debugging port and is killed on the way out,
// success or failure.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

// The stock system Chrome will not start in this environment
// (WebGL domain policy), so prefer the Playwright-bundled build
// and fall back to the Meta Chromium if that is what exists.
const CHROME_CANDIDATES = [
  `${process.env.HOME}/.cache/ms-playwright/chromium-1148/chrome-linux/chrome`,
  '/opt/meta-chromium/chrome',
];
const CHROME_BIN =
  CHROME_CANDIDATES.find((candidate) => existsSync(candidate)) ?? CHROME_CANDIDATES[0];

// Square viewport, matching the listing image slot.
const VIEW_WIDTH = 1280;
const VIEW_HEIGHT = 1280;

// --- Command-line flags ----------------------------------------------
// Accepts both "--name value" and "--name=value" spellings.
function readFlag(name, fallback) {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === `--${name}` && i + 1 < args.length) return args[i + 1];
    if (args[i].startsWith(`--${name}=`)) return args[i].slice(name.length + 3);
  }
  return fallback;
}

const builtDir = readFlag('dir', '');
const shotDir = readFlag('out', '');
if (!builtDir || !shotDir) {
  process.stderr.write(
    'usage: node scripts/shoot.mjs --dir <built output dir> --out <screenshots dir>\n',
  );
  process.exit(2);
}
mkdirSync(shotDir, { recursive: true });

// --- Launch Chrome -----------------------------------------------------
const debugPort = 9222 + Math.floor(Math.random() * 400);
const profileDir = `/tmp/chrome-shoot-${process.pid}`;
const chrome = spawn(CHROME_BIN, [
  '--headless=new',
  `--remote-debugging-port=${debugPort}`,
  '--no-sandbox',
  '--disable-gpu',
  '--hide-scrollbars',
  `--window-size=${VIEW_WIDTH},${VIEW_HEIGHT}`,
  `--user-data-dir=${profileDir}`,
  'about:blank',
], { stdio: 'ignore' });

const debugBase = `http://127.0.0.1:${debugPort}`;

// Poll the version endpoint until Chrome answers or 30s elapse.
async function waitForChrome() {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${debugBase}/json/version`);
      if (res.ok) return;
    } catch {
      // Port not listening yet; keep polling.
    }
    await sleep(200);
  }
  throw new Error('chrome did not start its debugging port');
}

// Open a WebSocket to the (single) page target Chrome created.
async function connectToPage() {
  const res = await fetch(`${debugBase}/json/list`);
  const targets = await res.json();
  const page = targets.find((t) => t.type === 'page');
  if (!page) throw new Error('no page target from chrome');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = (event) =>
      reject(new Error(`websocket error: ${event.message ?? 'unknown'}`));
  });
  return ws;
}

// --- Minimal CDP client ------------------------------------------------
// Requests carry an incrementing id; replies are matched back to
// the promise waiting on that id. Protocol events (no id, or an id
// nobody awaits) are ignored here — navigation listens separately.
let nextMessageId = 0;
const awaitingReply = new Map();

function cdp(ws, method, params = {}) {
  const id = ++nextMessageId;
  return new Promise((resolve, reject) => {
    awaitingReply.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

function routeReplies(ws) {
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (!msg.id || !awaitingReply.has(msg.id)) return;
    const { resolve, reject } = awaitingReply.get(msg.id);
    awaitingReply.delete(msg.id);
    if (msg.error) reject(new Error(`${msg.error.message ?? msg.error}`));
    else resolve(msg.result);
  };
}

// Navigate, wait for the load event (8s cap so a stuck page cannot
// hang the run), give the app a beat to render and open any dialog,
// then report what actually rendered for the log line.
async function gotoAndSettle(ws, url) {
  await cdp(ws, 'Page.navigate', { url });
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 8000);
    const onMessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.method === 'Page.loadEventFired') {
          clearTimeout(timer);
          ws.removeEventListener('message', onMessage);
          resolve();
        }
      } catch {
        // Non-JSON frame; not ours to handle.
      }
    };
    ws.addEventListener('message', onMessage);
  });
  await sleep(1200);
  const probe = await cdp(ws, 'Runtime.evaluate', {
    expression:
      'JSON.stringify({ rows: !!window.RADAR, ' +
      "rendered: document.querySelectorAll('#board table tbody tr').length, " +
      "dialog: !!document.querySelector('dialog[open]') })",
    returnByValue: true,
  });
  return JSON.parse(probe.result.value);
}

// Capture the current viewport as a JPEG and write it out.
async function capture(ws, fileName) {
  const { data } = await cdp(ws, 'Page.captureScreenshot', {
    format: 'jpeg',
    quality: 60,
  });
  const bytes = Buffer.from(data, 'base64');
  writeFileSync(join(shotDir, fileName), bytes);
  return bytes.length;
}

// Pick the detail shot's subject from the built data: the highest
// expected-value row that is both a FARM verdict and backed by a
// full nearest-peers table (>= 8 peers), so the dialog shows a
// positive verdict with priced peers. Falls back to the top-EV
// row overall if no FARM row qualifies.
function pickDetailSubject() {
  const dataText = readFileSync(join(builtDir, 'data.js'), 'utf8');
  const data = JSON.parse(
    dataText.replace(/^window\.RADAR=/, '').replace(/;\s*$/, ''),
  );
  const eligible = data.rows.filter(
    (r) => r.verdict === 'farm' && (r.nearest_peers || []).length >= 8,
  );
  const pool = eligible.length ? eligible : data.rows;
  return [...pool].sort((a, b) => b.expected_value_usd - a.expected_value_usd)[0];
}

// --- The three shots -----------------------------------------------------
let pageWs = null;
try {
  await waitForChrome();
  pageWs = await connectToPage();
  routeReplies(pageWs);
  await cdp(pageWs, 'Page.enable');
  await cdp(pageWs, 'Runtime.enable');
  await cdp(pageWs, 'Emulation.setDeviceMetricsOverride', {
    width: VIEW_WIDTH,
    height: VIEW_HEIGHT,
    deviceScaleFactor: 1,
    mobile: false,
  });

  const dashboardUrl = `file://${builtDir}/dashboard/index.html`;
  const subject = pickDetailSubject();

  // A hash-only change would not reload the page, so each shot
  // carries a distinct dummy query string to force a fresh load.
  const boardState = await gotoAndSettle(pageWs, `${dashboardUrl}?s=1`);
  const boardBytes = await capture(pageWs, '1-board.jpg');
  process.stdout.write(
    `shoot: 1-board.jpg ${boardBytes} bytes (rendered ${JSON.stringify(boardState)})\n`,
  );

  const detailState = await gotoAndSettle(
    pageWs,
    `${dashboardUrl}?s=2#p=${subject.slug}`,
  );
  // Scroll the open dialog so the "Farm benchmarks" heading sits
  // near the top and the farm plan below it is in frame, instead
  // of being cut off under the fold.
  await cdp(pageWs, 'Runtime.evaluate', {
    expression:
      "(() => { const d = document.querySelector('dialog[open]'); " +
      "if (!d) return 'no-dialog'; " +
      "const heads = [...d.querySelectorAll('h3')]; " +
      "const farm = heads.find((h) => h.textContent === 'Farm benchmarks'); " +
      'if (farm) d.scrollTop = Math.max(0, farm.offsetTop - 60); ' +
      'return d.scrollTop; })()',
    returnByValue: true,
  });
  await sleep(400);
  const detailBytes = await capture(pageWs, '2-detail.jpg');
  process.stdout.write(
    `shoot: 2-detail.jpg ${detailBytes} bytes (rendered ${JSON.stringify(detailState)}, row ${subject.slug})\n`,
  );

  const filteredState = await gotoAndSettle(pageWs, `${dashboardUrl}?s=3#verdict=farm`);
  const filteredBytes = await capture(pageWs, '3-filtered.jpg');
  process.stdout.write(
    `shoot: 3-filtered.jpg ${filteredBytes} bytes (rendered ${JSON.stringify(filteredState)})\n`,
  );

  process.stdout.write(`shoot: wrote 3 screenshots to ${shotDir}\n`);
} finally {
  // Always release the socket and the browser, even on failure.
  try {
    if (pageWs) pageWs.close();
  } catch {
    // Already closed.
  }
  try {
    chrome.kill('SIGKILL');
  } catch {
    // Already gone.
  }
}
