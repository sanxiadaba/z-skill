import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const page = (title, body) => `<!doctype html>
<html><head><meta charset="utf-8"><title>${title}</title></head>
<body>${body}</body></html>`;

const basic = page(
  'Basic Fixture',
  `
  <h1 id="title">Basic Fixture</h1>
  <button id="btn" onclick="document.getElementById('out').textContent='clicked'">Click me</button>
  <div id="out">idle</div>
  <input id="name" placeholder="name">
  <input id="number" type="number" value="42">
  <select id="choice"><option value="a">Alpha</option><option value="b">Beta</option></select>
  <textarea id="notes"></textarea>
  <a id="next" href="/page2">Next page</a>
  <my-widget></my-widget>
  <iframe id="frame" title="inner" srcdoc="<title>Inside</title><h1 id='inside'>Frame Inside</h1><button id='frame-btn'>Frame Button</button>"></iframe>
  <script>
    class MyWidget extends HTMLElement {
      constructor() {
        super();
        this.attachShadow({ mode: 'open' }).innerHTML =
          '<button id="shadow-btn">Shadow Button</button><div id="shadow-out">shadow-idle</div>';
        this.shadowRoot.getElementById('shadow-btn').addEventListener('click', () => {
          this.shadowRoot.getElementById('shadow-out').textContent = 'shadow-clicked';
        });
      }
    }
    customElements.define('my-widget', MyWidget);
  </script>
  `,
);

const page2 = page(
  'Page Two',
  `<h1 id="title">Page Two</h1><a id="back" href="/basic">Back</a>`,
);

const form = page(
  'Form Fixture',
  `<form id="form" action="/submitted" method="get">
    <input id="q" name="q" value="">
    <select id="pick" name="pick"><option value="one">One</option><option value="two">Two</option></select>
    <button id="submit" type="submit">Submit</button>
  </form>`,
);

const dialog = page(
  'Dialog Fixture',
  `<button id="alert" onclick="alert('hello-dialog')">Alert</button>
   <button id="confirm" onclick="window.__confirmResult = confirm('sure?')">Confirm</button>
   <div id="result"></div>`,
);

const consolePage = page(
  'Console Fixture',
  `<div id="api">pending</div>
   <script>
     console.log('fixture-log', 42);
     console.error('fixture-error');
     fetch('/api/data').then((r) => r.json()).then((x) => {
       document.getElementById('api').textContent = x.value;
     });
   </script>`,
);

const slow = page(
  'Slow Fixture',
  `<div id="slow">waiting</div>
   <script>setTimeout(() => { document.getElementById('slow').textContent = 'done'; document.body.dataset.ready = '1'; }, 700);</script>`,
);

const upload = page(
  'Upload Fixture',
  `<input id="file" type="file"><div id="picked"></div>
   <script>document.getElementById('file').addEventListener('change', (e) => {
     document.getElementById('picked').textContent = e.target.files[0] ? e.target.files[0].name : '';
   });</script>`,
);

const download = page(
  'Download Fixture',
  `<a id="dl" href="/file.txt" download="fixture.txt">Download</a>`,
);

const tall = page(
  'Tall Fixture',
  `<div id="tall" style="height:20000px;background:linear-gradient(#fff,#000)"><h1 id="title">Tall Fixture</h1></div>`,
);

const leave = page(
  'Leave Fixture',
  `<h1 id="title">Leave Fixture</h1>
   <script>window.addEventListener('beforeunload', (e) => { e.preventDefault(); e.returnValue = ''; });</script>`,
);

const unicode = page(
  'Unicode Fixture',
  `<h1 id="title">Unicode Fixture</h1><input id="text"><div id="out"></div>
   <script>document.getElementById('text').addEventListener('input', (e) => {
     document.getElementById('out').textContent = e.target.value + '|' + [...e.target.value].length;
   });</script>`,
);

// Auto-wait + actionability fixtures.
const actionable = page(
  'Actionable Fixture',
  `<h1 id="title">Actionable Fixture</h1>
   <button id="dup-a" class="dup" onclick="document.getElementById('out').textContent=this.id">Duplicate</button>
   <button id="dup-b" class="dup" onclick="document.getElementById('out').textContent=this.id">Duplicate</button>
   <div id="out">idle</div>
   <a id="next" href="/page2">Next page</a>
   <input id="uid-input" aria-label="Uid Input">
   <div id="delayed-slot"></div>
   <script>
     setTimeout(() => {
       const b = document.createElement('button');
       b.id = 'delayed';
       b.textContent = 'Delayed';
       b.onclick = () => { document.getElementById('out').textContent = 'delayed-clicked'; };
       document.getElementById('delayed-slot').appendChild(b);
     }, 800);
   </script>`,
);

const covered = page(
  'Covered Fixture',
  `<h1 id="title">Covered Fixture</h1>
   <button id="under" onclick="window.__underClicks=(window.__underClicks||0)+1">Under</button>
   <div id="overlay" onclick="window.__overlayClicks=(window.__overlayClicks||0)+1"
        style="position:fixed;left:0;top:0;width:100%;height:100%;z-index:99;background:rgba(0,0,0,0.05)"></div>`,
);

const shadowCovered = page(
  'Shadow Covered Fixture',
  `<h1 id="title">Shadow Covered Fixture</h1>
   <my-covered></my-covered>
   <div id="doc-overlay" onclick="window.__docOverlayClicks=(window.__docOverlayClicks||0)+1"
        style="position:fixed;left:0;top:0;width:100%;height:100%;z-index:99;background:rgba(0,0,0,0.05)"></div>
   <script>
     class MyCovered extends HTMLElement {
       constructor() {
         super();
         this.attachShadow({ mode: 'open' }).innerHTML = '<button id="sbtn">Shadow Covered</button>';
         this.shadowRoot.getElementById('sbtn').onclick =
           () => { window.__shadowClicks = (window.__shadowClicks || 0) + 1; };
       }
     }
     customElements.define('my-covered', MyCovered);
   </script>`,
);

const uploadText = page(
  'Upload Text Fixture',
  `<h1 id="title">Upload Text Fixture</h1>
   <label id="upload-label" for="file">Choose file</label>
   <input id="file" type="file"><div id="picked"></div>
   <script>document.getElementById('file').addEventListener('change', (e) => {
     document.getElementById('picked').textContent = e.target.files[0] ? e.target.files[0].name : '';
   });</script>`,
);

// P1-1: structured selectors, expect, streams and console flood fixtures.
const selectors = page(
  'Selector Fixture',
  `<h1 id="title">Selector Fixture</h1>
   <button id="role-btn" role="button" onclick="document.getElementById('out').textContent='role-clicked'">Role</button>
   <input id="labeled" aria-label="Username" placeholder="Enter name">
   <button id="tested" data-testid="sign-in" onclick="document.getElementById('out').textContent='testid-clicked'">Sign in</button>
   <label id="labelled-label" for="labeled">Username</label>
   <div id="out">idle</div>`,
);

const expectPage = page(
  'Expect Fixture',
  `<h1 id="title">Expect Fixture</h1>
   <div id="target">loading</div>
   <input id="field" value="old">
   <script>setTimeout(() => {
     document.getElementById('target').textContent = 'ready';
     document.getElementById('field').value = 'new';
   }, 900);</script>`,
);

const streams = page(
  'Streams Fixture',
  `<h1 id="title">Streams Fixture</h1><div id="out">idle</div>
   <script>
     const ws = new WebSocket('ws://' + location.host + '/ws-stream');
     ws.onopen = () => ws.send('ping');
     ws.onmessage = (e) => { window.__wsMsg = e.data; document.getElementById('out').textContent = 'ws'; };
     const es = new EventSource('/sse');
     es.onmessage = (e) => { window.__sseMsg = e.data; };
   </script>`,
);

const flood = page(
  'Flood Fixture',
  `<h1 id="title">Flood Fixture</h1><script>
     for (let i = 0; i < 3500; i++) console.log('flood-' + i, { i });
     window.__floodDone = true;
   </script>`,
);

const frameInner = page(
  'Frame Inner',
  `<h1 id="frame-title">Frame Inner</h1>
   <button id="frame-btn" onclick="document.body.dataset.clicked = 'true'">Frame Button</button>
   <input id="frame-input" value="frame">`,
);

const veryTall = page(
  'Very Tall Fixture',
  `<div id="tall" style="height:22000px;background:linear-gradient(#fff,#000)"><h1 id="title">Very Tall Fixture</h1></div>`,
);


const redirect = page('Redirect Fixture', `<a id="go" href="/redirect">Redirect</a>`);

function send(res, status, type, body, extra = {}) {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', ...extra });
  res.end(body);
}

export async function startFixtureServer() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    switch (url.pathname) {
      case '/':
      case '/basic':
        return send(res, 200, 'text/html; charset=utf-8', basic);
      case '/page2':
        return send(res, 200, 'text/html; charset=utf-8', page2);
      case '/form':
        return send(res, 200, 'text/html; charset=utf-8', form);
      case '/submitted':
        return send(res, 200, 'text/html; charset=utf-8', page('Submitted', `<h1 id="title">Submitted</h1><p id="query">${url.search}</p>`));
      case '/dialog':
        return send(res, 200, 'text/html; charset=utf-8', dialog);
      case '/console':
        return send(res, 200, 'text/html; charset=utf-8', consolePage);
      case '/slow':
        return setTimeout(() => send(res, 200, 'text/html; charset=utf-8', slow), 500);
      case '/upload':
        return send(res, 200, 'text/html; charset=utf-8', upload);
      case '/download':
        return send(res, 200, 'text/html; charset=utf-8', download);
      case '/tall':
        return send(res, 200, 'text/html; charset=utf-8', tall);
      case '/leave':
        return send(res, 200, 'text/html; charset=utf-8', leave);
      case '/unicode':
        return send(res, 200, 'text/html; charset=utf-8', unicode);
      case '/actionable':
        return send(res, 200, 'text/html; charset=utf-8', actionable);
      case '/covered':
        return send(res, 200, 'text/html; charset=utf-8', covered);
      case '/shadow-covered':
        return send(res, 200, 'text/html; charset=utf-8', shadowCovered);
      case '/upload-text':
        return send(res, 200, 'text/html; charset=utf-8', uploadText);
      case '/selectors':
        return send(res, 200, 'text/html; charset=utf-8', selectors);
      case '/expect':
        return send(res, 200, 'text/html; charset=utf-8', expectPage);
      case '/streams':
        return send(res, 200, 'text/html; charset=utf-8', streams);
      case '/flood':
        return send(res, 200, 'text/html; charset=utf-8', flood);
      case '/frame-inner':
        return send(res, 200, 'text/html; charset=utf-8', frameInner);
      case '/very-tall':
        return send(res, 200, 'text/html; charset=utf-8', veryTall);
      case '/sse':
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
        res.write('data: sse-one\n\n');
        setTimeout(() => res.write('data: sse-two\n\n'), 60);
        setTimeout(() => res.end(), 200);
        return;
      case '/slow-nav':
        return setTimeout(() => send(res, 200, 'text/html; charset=utf-8', page('Slow Nav', '<h1 id="title">Slow Nav</h1>')), 800);
      case '/redirect-page':
        return send(res, 200, 'text/html; charset=utf-8', redirect);
      case '/redirect':
        return send(res, 302, 'text/plain', '', { location: '/page2' });
      case '/api/data':
        return send(res, 200, 'application/json', JSON.stringify({ ok: true, value: 'fixture-api' }));
      case '/file.txt':
        return send(res, 200, 'text/plain; charset=utf-8', 'download-fixture-content\n', {
          'content-disposition': 'attachment; filename="fixture.txt"',
        });
      case '/favicon.ico':
        res.writeHead(204);
        return res.end();
      case '/404':
        return send(res, 404, 'text/html; charset=utf-8', page('Not Found', '<h1>Not Found</h1>'));
      default:
        return send(res, 404, 'text/plain', 'not found');
    }
  });
  // Minimal RFC6455 echo server for /ws-stream (no external dependency).
  server.on('upgrade', (req, socket) => {
    socket.on('error', () => {});
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname !== '/ws-stream') {
      socket.destroy();
      return;
    }
    const key = req.headers['sec-websocket-key'] || '';
    const accept = crypto
      .createHash('sha1')
      .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    const frame = (text) => {
      const payload = Buffer.from(text, 'utf8');
      const header = payload.length < 126
        ? Buffer.from([0x81, payload.length])
        : Buffer.from([0x81, 126, (payload.length >> 8) & 0xff, payload.length & 0xff]);
      socket.write(Buffer.concat([header, payload]));
    };
    frame('hello-ws');
    socket.on('data', (data) => {
      try {
        // Unmask a single client text frame; enough for the fixture's "ping".
        if (data.length < 6) return;
        const len = data[1] & 0x7f;
        const mask = data.subarray(2, 6);
        const payload = Buffer.from(data.subarray(6, 6 + len));
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
        frame(`echo:${payload.toString('utf8')}`);
      } catch {
        /* ignore malformed client frames */
      }
    });
  });
  server.on('error', () => {});
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    server,
    port,
    base: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(resolve);
      }),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const fixture = await startFixtureServer();
  process.stdout.write(`PORT=${fixture.port}\n`);
  const stop = async () => {
    await fixture.close();
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
