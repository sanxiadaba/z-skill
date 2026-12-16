import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { after, before } from 'node:test';

import { startFixtureProcess } from './helpers.mjs';
import {
  cleanup,
  createHarness,
  evalJs,
  killProfile,
  openPage,
  runCli,
  runCliAsync,
  runOk,
  resetDialogAndActiveTab,
  waitFor,
} from './helpers.mjs';

const headless = process.env.DSH_TEST_HEADLESS === '1';
let fixture;
let harness;
let startData;

const env = () => harness.env;
const base = () => fixture.base;
const title = (tab) => evalJs(env(), 'document.title', tab ? ['--tab', tab] : []).value;
const text = (selector, tab) => {
  const args = ['text', selector];
  if (tab) args.push('--tab', tab);
  return runOk(args, env()).json.text;
};
const html = (selector, tab) => {
  const args = ['html', selector];
  if (tab) args.push('--tab', tab);
  return runOk(args, env()).json.html;
};

before(async () => {
  fixture = await startFixtureProcess();
  harness = await createHarness();
  const args = ['start', `${base()}/basic`];
  if (headless) args.push('--headless');
  startData = runOk(args, env(), { timeout: 120000 }).json;
});

after(async () => {
  if (harness) await cleanup(harness);
  if (fixture) await fixture.close();
});

test('start/status exposes the automation profile and a live Edge', { timeout: 60000 }, () => {
  assert.equal(startData.profile, path.join(harness.temp, 'edge-profile'));
  assert.match(startData.browser, /Edg\//);
  const status = runOk(['status'], env()).json;
  assert.equal(status.running, true);
  assert.equal(status.health.profile, path.join(harness.temp, 'edge-profile'));
  assert.match(status.health.edge, /Edg\//);
  assert.equal(status.health.edgeConnected, true);
});

test('tabs/new returns a loaded page before the next eval', { timeout: 60000 }, () => {
  const created = runOk(['new', `${base()}/page2`], env()).json;
  assert.ok(created.tab);
  const immediate = evalJs(env(), 'document.title', ['--tab', created.tab]);
  assert.equal(immediate.value, 'Page Two');
  runOk(['close', created.tab], env());
});

test('tabs list/activate/close work', { timeout: 60000 }, () => {
  const created = runOk(['new', `${base()}/page2`], env()).json;
  const listed = runOk(['tabs'], env()).json.tabs;
  assert.ok(listed.some((t) => t.id === created.tab));
  runOk(['activate', created.tab], env());
  const active = runOk(['tabs'], env()).json.tabs.find((t) => t.id === created.tab);
  assert.equal(active.active, true);
  runOk(['close', created.tab], env());
  assert.ok(!runOk(['tabs'], env()).json.tabs.some((t) => t.id === created.tab));
});

test('navigation, history, back, forward and reload', { timeout: 90000 }, () => {
  openPage(env(), `${base()}/basic`);
  openPage(env(), `${base()}/page2`);
  const hist = runOk(['history'], env()).json;
  assert.ok(hist.entries.length >= 2);
  assert.ok(hist.entries.some((e) => e.url.endsWith('/basic')));
  const back = runOk(['back'], env()).json;
  assert.ok(back.url.endsWith('/basic'));
  const forward = runOk(['forward'], env()).json;
  assert.ok(forward.url.endsWith('/page2'));
  const reload = runOk(['reload', '--hard'], env()).json;
  assert.ok(reload.url.endsWith('/page2'));
});

test('eval, text, html and snapshot read the page', { timeout: 60000 }, () => {
  openPage(env(), `${base()}/basic`);
  assert.equal(title(), 'Basic Fixture');
  assert.equal(text('#title'), 'Basic Fixture');
  assert.match(html('#title'), /<h1[^>]*id="title"/);
  const snap = runOk(['snapshot'], env()).json;
  assert.match(snap.text, /Basic Fixture/);
});

test('click, type and shadow DOM interaction', { timeout: 60000 }, () => {
  openPage(env(), `${base()}/basic`);
  runOk(['click', '#btn'], env());
  assert.equal(text('#out'), 'clicked');
  runOk(['type', '#name', 'hello world', '--clear'], env());
  assert.equal(evalJs(env(), "document.querySelector('#name').value").value, 'hello world');
  runOk(['type', '#number', '7', '--clear'], env());
  assert.equal(evalJs(env(), "document.querySelector('#number').value").value, '7');
  runOk(['click', 'my-widget >>> #shadow-btn'], env());
  assert.equal(
    evalJs(env(), "document.querySelector('my-widget').shadowRoot.getElementById('shadow-out').textContent").value,
    'shadow-clicked',
  );
});

test('link click and form submission navigate correctly', { timeout: 90000 }, () => {
  openPage(env(), `${base()}/basic`);
  runOk(['click', 'text=Next page'], env());
  assert.equal(title(), 'Page Two');
  openPage(env(), `${base()}/form`);
  runOk(['type', '#q', 'abc'], env());
  runOk(['click', '#submit'], env());
  runOk(['wait', '#title'], env());
  assert.equal(title(), 'Submitted');
  assert.match(text('#query'), /q=abc/);
});

test('slow navigation waits for the new document', { timeout: 60000 }, () => {
  openPage(env(), `${base()}/basic`);
  const started = Date.now();
  runOk(['open', `${base()}/slow-nav`], env(), { timeout: 60000 });
  assert.ok(Date.now() - started >= 500);
  assert.equal(title(), 'Slow Nav');
});

test('beforeunload is accepted and does not cancel navigation', { timeout: 60000 }, () => {
  openPage(env(), `${base()}/leave`);
  runOk(['open', `${base()}/basic`], env(), { timeout: 60000 });
  assert.equal(title(), 'Basic Fixture');
});

test('unicode text survives the JSON request body', { timeout: 60000 }, () => {
  openPage(env(), `${base()}/unicode`);
  runOk(['type', '#text', '中文😀'], env());
  assert.equal(text('#out'), '中文😀|3');
  assert.equal(evalJs(env(), "document.querySelector('#text').value").value, '中文😀');
});

test('screenshot and PDF produce valid files', { timeout: 90000 }, () => {
  openPage(env(), `${base()}/basic`);
  const shot = path.join(harness.temp, 'shot.png');
  runOk(['shot', shot], env());
  const png = fs.readFileSync(shot);
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  assert.ok(png.readUInt32BE(16) > 100);
  assert.ok(png.readUInt32BE(20) > 100);
  const full = path.join(harness.temp, 'full.png');
  runOk(['shot', full, '--full'], env());
  assert.equal(fs.readFileSync(full).subarray(1, 4).toString(), 'PNG');
  const pdf = path.join(harness.temp, 'page.pdf');
  runOk(['pdf', pdf], env());
  assert.equal(fs.readFileSync(pdf).subarray(0, 4).toString(), '%PDF');
});

test('JPEG format and emulation state survive a full-page screenshot', { timeout: 90000 }, () => {
  openPage(env(), `${base()}/basic`);
  runOk(['emulate', '--width', '390', '--height', '800'], env());
  assert.equal(evalJs(env(), 'innerWidth').value, 390);
  const jpeg = runOk(['shot', '--format', 'jpeg', '--full'], env()).json;
  assert.match(jpeg.path, /\.(jpe?g)$/i);
  assert.equal(fs.readFileSync(jpeg.path).subarray(0, 3).toString('hex'), 'ffd8ff');
  assert.equal(evalJs(env(), 'innerWidth').value, 390);
  runOk(['emulate', '--reset'], env());
  assert.notEqual(evalJs(env(), 'innerWidth').value, 390);
});

test('tall pages are captured at full height', { timeout: 90000 }, () => {
  openPage(env(), `${base()}/tall`);
  const out = path.join(harness.temp, 'tall.png');
  const shot = runOk(['shot', out, '--full'], env(), { timeout: 90000 }).json;
  assert.ok(fs.existsSync(out));
  assert.ok(!/captured the first 16384px/.test(String(shot.warning || '')), 'no 16384px cap warning');
  assert.ok(shot.height >= 19000, `expected full height, got ${shot.height}`);
});

test('console, network and response body capture', { timeout: 90000 }, () => {
  openPage(env(), `${base()}/console`);
  runOk(['wait', '#api'], env());
  assert.equal(text('#api'), 'fixture-api');
  const logs = runOk(['console'], env()).json.entries;
  assert.ok(logs.some((e) => String(e.text).includes('fixture-log')));
  assert.ok(logs.some((e) => e.level === 'error' && String(e.text).includes('fixture-error')));
  const net = runOk(['net', '--filter', '/api/data'], env()).json.entries;
  const req = net.find((e) => e.url.includes('/api/data'));
  assert.ok(req, 'api request was captured');
  const body = runOk(['body', req.requestId], env()).json;
  assert.match(body.body, /fixture-api/);
});

test('wait supports selectors and frame predicates', { timeout: 60000 }, () => {
  openPage(env(), `${base()}/slow`);
  runOk(['wait', '#slow'], env());
  runOk(['wait', '--fn', "document.body.dataset.ready === '1'"], env());
  assert.equal(text('#slow'), 'done');
});

test('cookies and storage set/get/remove', { timeout: 60000 }, () => {
  openPage(env(), `${base()}/basic`);
  runOk(['cookies', '--set', 'fixture=abc', '--url', base()], env());
  const cookies = runOk(['cookies', '--url', base()], env()).json.cookies;
  const c = cookies.find((x) => x.name === 'fixture');
  assert.equal(c?.value, 'abc');
  runOk(['storage', '--set', 'alpha=beta'], env());
  assert.equal(runOk(['storage', '--get', 'alpha'], env()).json.value, 'beta');
  runOk(['storage', '--remove', 'alpha'], env());
  assert.notEqual(runOk(['storage', '--get', 'alpha'], env()).json.value, 'beta');
});

test('frames and frame-scoped eval/text/wait', { timeout: 90000 }, () => {
  openPage(env(), `${base()}/basic`);
  const frames = runOk(['frames'], env()).json.frames;
  const inner = frames.find((f) => f.url.includes('srcdoc'));
  assert.ok(inner, 'srcdoc frame is listed');
  const value = runOk(['eval', "document.querySelector('#inside').textContent", '--frame', inner.id], env()).json.value;
  assert.equal(value, 'Frame Inside');
  const frameText = runOk(['text', '#inside', '--frame', inner.id], env()).json.text;
  assert.equal(frameText, 'Frame Inside');
  runOk(['wait', '#inside', '--frame', inner.id], env());
});

test('window bounds and maximize/restore', { timeout: 60000 }, (t) => {
  if (headless) return t.skip('window bounds are not meaningful in headless mode');
  const mixed = runCli(['window', '--maximize', '--width', '1200'], env(), { timeout: 30000 });
  assert.notEqual(mixed.code, 0);
  assert.match(mixed.stderr, /cannot be combined/);
  const normal = runOk(['window', '--normal', '--width', '1200', '--height', '800'], env()).json;
  assert.equal(normal.bounds.width, 1200);
  assert.equal(normal.bounds.height, 800);
  const max = runOk(['window', '--maximize'], env()).json;
  assert.equal(max.bounds.windowState, 'maximized');
  runOk(['window', '--normal', '--width', '1300', '--height', '900'], env());
});

test('default dialog policy dismisses alerts and confirms', { timeout: 60000 }, async () => {
  // Explicitly reset shared dialog state and the active tab before this test.
  resetDialogAndActiveTab(env());
  openPage(env(), `${base()}/dialog`);
  await waitFor(() => runOk(['dialog'], env()).json.dialog === null, {
    timeout: 10000,
    label: 'no pending dialog before alert',
  });
  runOk(['click', '#alert'], env());
  // The alert is auto-dismissed by policy; wait until the bridge reports no
  // pending dialog instead of assuming the click dispatch already settled it.
  await waitFor(() => runOk(['dialog'], env()).json.dialog === null, {
    timeout: 10000,
    label: 'alert dismissed',
  });
  const dialog = runOk(['dialog'], env()).json;
  assert.equal(dialog.dialog, null);
  runOk(['click', '#confirm'], env());
  // confirm dialog is dismissed, so __confirmResult becomes false; poll the
  // observable page state rather than sleeping a fixed interval.
  await waitFor(() => evalJs(env(), 'window.__confirmResult').value, {
    timeout: 10000,
    label: 'confirm result',
    isReady: (value) => value === false,
  });
  assert.equal(evalJs(env(), 'window.__confirmResult').value, false);
});

test('file upload sets the input files', { timeout: 60000 }, () => {
  const file = path.join(harness.temp, 'upload-fixture.txt');
  fs.writeFileSync(file, 'upload-content');
  openPage(env(), `${base()}/upload`);
  runOk(['upload', '#file', file], env());
  assert.equal(evalJs(env(), "document.querySelector('#file').files[0].name").value, 'upload-fixture.txt');
});

test('downloads are tracked and saved', { timeout: 90000 }, async () => {
  // Explicitly reset the active tab so download events belong to this page.
  resetDialogAndActiveTab(env());
  openPage(env(), `${base()}/download`);
  runOk(['click', '#dl'], env());
  // Wait for the download to be observed by the bridge before waiting for its
  // completion; both waits are event-driven (no fixed sleeps).
  await waitFor(
    () => {
      const data = runOk(['downloads'], env()).json;
      return data.downloads.some((d) => d.suggestedFilename === 'fixture.txt') ? true : null;
    },
    { timeout: 30000, label: 'download observed' },
  );
  const item = await waitFor(
    () => {
      const data = runOk(['downloads'], env()).json;
      return data.downloads.find((d) => d.state === 'completed' && d.suggestedFilename === 'fixture.txt');
    },
    { timeout: 30000, label: 'download completion' },
  );
  assert.ok(item);
  assert.ok(fs.existsSync(path.join(harness.temp, 'downloads', 'fixture.txt')));
});

test('raw browser-level CDP works', { timeout: 60000 }, () => {
  const version = runOk(['cdp', 'Browser.getVersion', '--tab', 'browser'], env()).json.result;
  assert.match(version.product, /Edg\//);
  const targets = runOk(['cdp', 'Target.getTargets', '--tab', 'browser'], env()).json.result.targetInfos;
  assert.ok(Array.isArray(targets) && targets.length > 0);
});

test('live profile is isolated and controllable', { timeout: 120000 }, (t) => {
  if (headless) return t.skip('live mode opens a visible daily Edge; run the local suite without DSH_TEST_HEADLESS');
  const before = runOk(['live', 'status'], env()).json;
  assert.equal(before.connected, false);
  const ensured = runOk(['live', 'ensure'], env(), { timeout: 120000 }).json;
  assert.equal(ensured.profile, path.join(harness.temp, 'edge-daily'));
  assert.equal(ensured.cdpPort, Number(env().DSH_EDGE_LIVE_CDP_PORT));
  const status = runOk(['live', 'status'], env()).json;
  assert.equal(status.connected, true);
  const liveDownloads = runOk(['live', 'downloads'], env()).json;
  assert.equal(liveDownloads.managed, false);
  assert.equal(liveDownloads.directory, null);
  // The daily/live profile must not silently auto-accept beforeunload dialogs.
  const livePolicy = runOk(['live', 'dialog-policy'], env()).json;
  assert.equal(livePolicy.beforeunloadPolicy, 'manual');
  const cleared = runCli(['live', 'cookies', '--clear'], env(), { timeout: 30000 });
  assert.notEqual(cleared.code, 0);
  assert.match(cleared.stderr, /refusing to clear all daily-profile cookies/);
  const created = runOk(['live', 'new', `${base()}/page2`], env()).json;
  const immediate = runOk(['live', 'eval', 'document.title', '--tab', created.tab], env()).json;
  assert.equal(immediate.value, 'Page Two');
  runOk(['live', 'close', created.tab], env());
  runOk(['live', 'open', `${base()}/tall`], env());
  const tallPath = path.join(harness.temp, 'live-tall.png');
  const tallShot = runOk(['live', 'shot', tallPath, '--full'], env(), { timeout: 90000 }).json;
  assert.ok(!/captured the first 16384px/.test(String(tallShot.warning || '')), 'no cap warning');
  if (tallShot.height !== undefined) assert.ok(tallShot.height <= 16384, 'live clipping keeps viewport cap');
  const restarted = runOk(['live', 'restart'], env(), { timeout: 120000 }).json;
  assert.equal(restarted.restarted, true);
});

test('bridge can restart while Edge keeps running', { timeout: 60000 }, () => {
  runCli(['stop'], env(), { json: false, timeout: 30000 });
  const started = runOk(['start'], env(), { timeout: 120000 }).json;
  assert.match(started.browser, /Edg\//);
  assert.ok(runOk(['tabs'], env()).json.tabs.length > 0);
});

test('bad selectors and waits fail deterministically', { timeout: 60000 }, () => {
  openPage(env(), `${base()}/basic`);
  const click = runCli(['click', '#missing-element'], env(), { timeout: 30000 });
  assert.notEqual(click.code, 0);
  assert.match(click.stderr, /element not found/);
  const wait = runCli(['wait', '#never', '--timeout', '600'], env(), { timeout: 30000 });
  assert.notEqual(wait.code, 0);
  assert.match(wait.stderr, /timed out/);
});

test('Edge crash is recovered by start', { timeout: 90000 }, () => {
  killProfile(path.join(harness.temp, 'edge-profile'));
  const started = runOk(['start'], env(), { timeout: 120000 }).json;
  assert.match(started.browser, /Edg\//);
  assert.ok(runOk(['tabs'], env()).json.tabs.length > 0);
});

test('concurrent cold starts do not duplicate the browser session', { timeout: 120000 }, async () => {
  runCli(['stop'], env(), { json: false, timeout: 30000 });
  const [a, b] = await Promise.all([
    runCliAsync(['new', `${base()}/page2`], env(), { timeout: 120000 }),
    runCliAsync(['new', `${base()}/basic`], env(), { timeout: 120000 }),
  ]);
  assert.equal(a.code, 0, a.stderr);
  assert.equal(b.code, 0, b.stderr);
  assert.ok(a.json?.tab);
  assert.ok(b.json?.tab);
  runOk(['close', a.json.tab], env());
  runOk(['close', b.json.tab], env());
});

test('close without an active tab refuses to guess', { timeout: 60000 }, () => {
  runCli(['stop'], env(), { json: false, timeout: 30000 });
  runOk(['start'], env(), { timeout: 120000 });
  const closed = runCli(['close'], env(), { timeout: 30000 });
  assert.notEqual(closed.code, 0);
  assert.match(closed.stderr, /no active tab/);
});

test('tab churn and bridge restart soak', { timeout: 120000 }, () => {
  for (let i = 0; i < 5; i++) {
    const created = runOk(['new', `${base()}/page2`], env()).json;
    assert.equal(runOk(['eval', 'document.title', '--tab', created.tab], env()).json.value, 'Page Two');
    runOk(['close', created.tab], env());
  }
  for (let i = 0; i < 3; i++) {
    runCli(['stop'], env(), { json: false, timeout: 30000 });
    runOk(['start'], env(), { timeout: 120000 });
    assert.equal(typeof runOk(['eval', 'document.title'], env()).json.value, 'string');
  }
});

test('high-intensity navigation loop stays consistent', { timeout: 120000 }, () => {
  for (let i = 0; i < 8; i++) {
    openPage(env(), `${base()}/page2`);
    assert.equal(title(), 'Page Two');
    openPage(env(), `${base()}/basic`);
    assert.equal(title(), 'Basic Fixture');
  }
});

// --- C1: auto-wait + actionability -----------------------------------------

test('click auto-waits for an element that appears later', { timeout: 60000 }, () => {
  openPage(env(), `${base()}/actionable`);
  const started = Date.now();
  runOk(['click', '#delayed', '--timeout', '5000'], env());
  assert.equal(text('#out'), 'delayed-clicked');
  assert.ok(Date.now() - started >= 250, 'click waited for the delayed button');
});

test('covered elements are rejected, --force and --allow-covered behave differently', { timeout: 60000 }, () => {
  openPage(env(), `${base()}/covered`);
  const blocked = runCli(['click', '#under'], env(), { timeout: 30000 });
  assert.notEqual(blocked.code, 0);
  assert.match(blocked.stderr, /covered/);
  // --force keeps the JS el.click() path: the button handler fires, not the overlay.
  runOk(['click', '#under', '--force'], env());
  assert.equal(evalJs(env(), 'window.__underClicks').value, 1);
  assert.equal(evalJs(env(), 'window.__overlayClicks').value, undefined);
  // --allow-covered is a coordinate click that ignores occlusion: the overlay fires.
  runOk(['click', '#under', '--allow-covered'], env());
  assert.equal(evalJs(env(), 'window.__overlayClicks').value, 1);
  assert.equal(evalJs(env(), 'window.__underClicks').value, 1);
});

test('document hit-test detects a shadow button covered by a document overlay', { timeout: 60000 }, () => {
  openPage(env(), `${base()}/shadow-covered`);
  const blocked = runCli(['click', 'my-covered >>> #sbtn'], env(), { timeout: 30000 });
  assert.notEqual(blocked.code, 0);
  assert.match(blocked.stderr, /covered/);
  runOk(['click', 'my-covered >>> #sbtn', '--force'], env());
  assert.equal(evalJs(env(), 'window.__shadowClicks').value, 1);
});

// --- C2: snapshot refs, uid actions and generation invalidation ------------

test('snapshot refs address same-name buttons and go stale after navigation', { timeout: 90000 }, () => {
  openPage(env(), `${base()}/actionable`);
  const snap = runOk(['snapshot'], env()).json;
  assert.match(snap.text, /\[uid=e\d+\]/);
  const dups = snap.refs.filter((r) => r.name === 'Duplicate');
  assert.equal(dups.length, 2);
  assert.notEqual(dups[0].uid, dups[1].uid);

  // Read-only resolution is verified before binding a click to the uid.
  const described = runOk(['snapshot', dups[0].uid], env()).json;
  assert.equal(described.uid, dups[0].uid);
  assert.equal(described.element.tag, 'BUTTON');
  assert.equal(described.generation, snap.generation);

  runOk(['click', dups[0].uid], env());
  assert.equal(text('#out'), 'dup-a');
  runOk(['click', dups[1].uid], env());
  assert.equal(text('#out'), 'dup-b');

  const inputRef = snap.refs.find((r) => r.name === 'Uid Input');
  assert.ok(inputRef, 'textbox ref is present');
  runOk(['type', inputRef.uid, 'via-uid'], env());
  assert.equal(evalJs(env(), "document.querySelector('#uid-input').value").value, 'via-uid');
  runOk(['wait', inputRef.uid], env());

  const nextRef = snap.refs.find((r) => r.name === 'Next page');
  assert.ok(nextRef, 'link ref is present');
  runOk(['click', nextRef.uid], env());
  assert.equal(title(), 'Page Two');

  const stale = runCli(['click', dups[0].uid], env(), { timeout: 30000 });
  assert.notEqual(stale.code, 0);
  assert.match(stale.stderr, /stale or not in the current snapshot/);
  const snap2 = runOk(['snapshot'], env()).json;
  assert.ok(snap2.generation > snap.generation, 'document generation advanced');
});

// --- C5: upload / emulate consistency --------------------------------------

test('upload accepts a text= selector', { timeout: 60000 }, () => {
  const file = path.join(harness.temp, 'upload-text.txt');
  fs.writeFileSync(file, 'text-upload-content');
  openPage(env(), `${base()}/upload-text`);
  runOk(['upload', 'text=Choose file', file], env());
  assert.equal(evalJs(env(), "document.querySelector('#file').files[0].name").value, 'upload-text.txt');
});

test('emulate --ua is cleared by --reset', { timeout: 60000 }, () => {
  openPage(env(), `${base()}/basic`);
  const before = evalJs(env(), 'navigator.userAgent').value;
  runOk(['emulate', '--ua', 'dshedge-test-agent/1.0'], env());
  assert.equal(evalJs(env(), 'navigator.userAgent').value, 'dshedge-test-agent/1.0');
  runOk(['emulate', '--reset'], env());
  assert.equal(evalJs(env(), 'navigator.userAgent').value, before);
});

// --- P1-1: network / console capture completeness -------------------------

test('network captures WebSocket frames, SSE data, timing and initiator', { timeout: 90000 }, async () => {
  openPage(env(), `${base()}/streams`);
  await waitFor(() => evalJs(env(), 'window.__wsMsg && window.__sseMsg').value, {
    timeout: 15000,
    label: 'websocket and SSE messages',
  });
  const net = runOk(['net'], env()).json;
  const ws = net.entries.find((e) => e.webSocket && e.url.includes('/ws-stream'));
  assert.ok(ws, 'WebSocket request captured');
  assert.ok(ws.frames.some((f) => f.direction === 'received' && f.payloadData.includes('hello-ws')));
  assert.ok(ws.frames.some((f) => f.direction === 'sent' && f.payloadData.includes('ping')));
  const sse = net.entries.find((e) => e.url.includes('/sse'));
  assert.ok(sse, 'SSE request captured');
  assert.ok((sse.dataReceivedCount || 0) > 0, 'dataReceived events captured');
  const doc = net.entries.find((e) => e.url.includes('/streams') && e.status === 200);
  assert.ok(doc, 'main document response captured');
  assert.ok('timing' in doc, 'response timing captured');
  assert.ok('initiator' in doc, 'initiator captured');
  assert.equal(typeof net.dropped, 'number');
  assert.ok(net.cappedAt >= 3000);
});

test('console keeps structured args and reports dropped entries over the cap', { timeout: 90000 }, async () => {
  openPage(env(), `${base()}/flood`);
  await waitFor(() => evalJs(env(), 'window.__floodDone === true').value, { timeout: 15000, label: 'flood done' });
  const logs = await waitFor(() => {
    const data = runOk(['console'], env()).json;
    return data.dropped > 0 ? data : null;
  }, { timeout: 15000, label: 'console dropped count' });
  assert.equal(logs.entries.length, logs.cappedAt);
  assert.ok(logs.dropped > 0);
  const structured = logs.entries.find((e) => String(e.text).includes('flood-'));
  assert.ok(Array.isArray(structured.args) && structured.args.length >= 1, 'structured args retained');
  assert.equal(structured.args[0].type, 'string');
});

test('getResponseBody failures return a readable diagnostic', { timeout: 60000 }, () => {
  openPage(env(), `${base()}/basic`);
  const res = runCli(['body', 'definitely-not-a-request-id'], env(), { timeout: 30000 });
  assert.notEqual(res.code, 0);
  assert.match(res.stderr, /could not read response body/);
  assert.match(res.stderr, /dshedge net/);
});

// --- Security: beforeunload policy -----------------------------------------

test('beforeunload policy is configurable and protected by default in live mode', { timeout: 90000 }, async () => {
  openPage(env(), `${base()}/leave`);
  try {
    // Automation default still auto-accepts (baseline test covers that).
    const initial = runOk(['dialog-policy'], env()).json;
    assert.equal(initial.beforeunloadPolicy, 'auto-accept');
    runOk(['dialog-policy', 'dismiss', '--beforeunload', 'manual'], env());
    const set = runOk(['dialog-policy'], env()).json;
    assert.equal(set.beforeunloadPolicy, 'manual');
    // With manual policy the dialog is left pending instead of being silently
    // accepted. Poll /dialog --peek (read-only) until it appears.
    runCli(['open', `${base()}/basic`], env(), { timeout: 30000 });
    await waitFor(() => {
      const d = runOk(['dialog', '--peek'], env()).json;
      return d.dialog?.type === 'beforeunload' ? d : null;
    }, { timeout: 10000, label: 'pending beforeunload dialog' });
    const blocked = runCli(['eval', 'document.title'], env(), { timeout: 30000 });
    assert.notEqual(blocked.code, 0);
    assert.match(blocked.stderr, /DATA LOSS/);
    runOk(['dialog', '--accept'], env());
  } finally {
    runOk(['dialog', '--dismiss'], env(), { timeout: 30000 });
    runOk(['dialog-policy', 'dismiss', '--beforeunload', 'auto-accept'], env(), { timeout: 30000 });
  }
});

// --- P2-4: richer selectors -------------------------------------------------

test('role=, label=, placeholder= and testid= selectors resolve', { timeout: 60000 }, () => {
  openPage(env(), `${base()}/selectors`);
  runOk(['click', 'role=button'], env());
  assert.equal(text('#out'), 'role-clicked');
  runOk(['type', 'label=Username', 'typed-user'], env());
  assert.equal(evalJs(env(), "document.querySelector('#labeled').value").value, 'typed-user');
  assert.equal(evalJs(env(), 'document.querySelector("[placeholder=\'Enter name\']").id').value, 'labeled');
  runOk(['click', 'testid=sign-in'], env());
  assert.equal(text('#out'), 'testid-clicked');
  runOk(['wait', 'role=button'], env());
});

// --- P2-3: expect command ---------------------------------------------------

test('expect retries text/value assertions and reports failures clearly', { timeout: 60000 }, () => {
  openPage(env(), `${base()}/expect`);
  const started = Date.now();
  const ok = runOk(['expect', '#target', '--text', 'ready', '--visible', '--timeout', '4000'], env()).json;
  assert.equal(ok.ok, true);
  assert.ok(Date.now() - started >= 500, `expected a retry wait, got ${Date.now() - started}ms`);
  runOk(['expect', '#field', '--value', 'new', '--timeout', '4000'], env());
  const failed = runCli(['expect', '#target', '--text', 'never-appears', '--timeout', '400'], env(), { timeout: 30000 });
  assert.notEqual(failed.code, 0);
  assert.match(failed.stderr, /expect failed for #target/);
  assert.match(failed.stderr, /never-appears/);
});

// --- P2-6: session soft isolation ------------------------------------------

test('explicit sessions keep their own active tab memory', { timeout: 60000 }, () => {
  const a = runOk(['new', `${base()}/page2`], env()).json.tab;
  const b = runOk(['new', `${base()}/basic`], env()).json.tab;
  runOk(['activate', a, '--session', 'session-a'], env());
  runOk(['activate', b, '--session', 'session-b'], env());
  assert.equal(runOk(['eval', 'document.title', '--session', 'session-a'], env()).json.value, 'Page Two');
  assert.equal(runOk(['eval', 'document.title', '--session', 'session-b'], env()).json.value, 'Basic Fixture');
  // Remembered tab closed: a session must get its own fresh tab, never fall back
  // to another session's tab (targets[0]).
  runOk(['close', a], env());
  const afterClose = runOk(['eval', 'location.href', '--session', 'session-a'], env()).json.value;
  assert.ok(afterClose.includes('about:blank'), `expected fresh tab for session-a, got ${afterClose}`);
  assert.equal(runOk(['eval', 'document.title', '--session', 'session-b'], env()).json.value, 'Basic Fixture');
  runOk(['close', b], env());
});

// --- P2-2: local tracing ----------------------------------------------------

test('trace start/stop/show produces an offline JSON timeline and HTML viewer', { timeout: 90000 }, () => {
  runOk(['trace', 'start'], env());
  openPage(env(), `${base()}/basic`);
  runOk(['click', '#btn'], env());
  const stopped = runOk(['trace', 'stop'], env()).json;
  assert.ok(fs.existsSync(stopped.json));
  assert.ok(fs.existsSync(stopped.html));
  const data = JSON.parse(fs.readFileSync(stopped.json, 'utf8'));
  assert.ok(data.actions.some((a) => a.path === '/click'));
  assert.ok(data.summary.actionCount >= 3);
  assert.ok(Array.isArray(data.console) && Array.isArray(data.network) && Array.isArray(data.errors));
  const html = fs.readFileSync(stopped.html, 'utf8');
  assert.match(html, /<h1>dshedge trace/);
  const shown = runOk(['trace', 'show', stopped.json], env()).json;
  assert.equal(shown.summary.actionCount, data.summary.actionCount);
});

// --- P2-1: iframe actions ---------------------------------------------------

test('click/type/eval work inside a cross-origin frame with --frame', { timeout: 120000 }, async () => {
  const other = await startFixtureProcess();
  try {
    openPage(env(), `${base()}/basic`);
    const src = `${other.base}/frame-inner`;
    runOk(['eval', `(() => { const f = document.createElement('iframe'); f.id='cross'; f.src=${JSON.stringify(src)}; document.body.appendChild(f); return true; })()`], env());
    const frame = await waitFor(() => {
      const frames = runOk(['frames'], env()).json.frames;
      return frames.find((f) => f.url.includes('/frame-inner')) || null;
    }, { timeout: 15000, label: 'cross-origin frame' });
    runOk(['click', '#frame-btn', '--frame', frame.id], env());
    assert.equal(runOk(['eval', "document.body.dataset.clicked === 'true'", '--frame', frame.id], env()).json.value, true);
    runOk(['type', '#frame-input', 'frame-typed', '--clear', '--frame', frame.id], env());
    assert.equal(runOk(['eval', "document.querySelector('#frame-input').value", '--frame', frame.id], env()).json.value, 'frame-typed');
  } finally {
    await other.close();
  }
});

// --- P2-5: full-page screenshots beyond 16384px ----------------------------

test('full-page screenshots stitch pages taller than 16384px', { timeout: 120000 }, () => {
  openPage(env(), `${base()}/very-tall`);
  const out = path.join(harness.temp, 'very-tall.png');
  const shot = runOk(['shot', out, '--full'], env(), { timeout: 100000 }).json;
  assert.ok(fs.existsSync(out));
  assert.equal(fs.readFileSync(out).subarray(1, 4).toString(), 'PNG');
  assert.ok(shot.height >= 21000, `expected full height, got ${shot.height}`);
  assert.ok(!/captured the first 16384px/.test(String(shot.warning || '')));
  assert.match(String(shot.warning || ''), /stitched/);
});
