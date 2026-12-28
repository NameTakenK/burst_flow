// 모의 Flow 페이지에서 확장 전체 흐름을 시험한다. 실제 Flow에는 접속하지 않는다.
// 사용법: node tests/e2e.mjs [normal|multi|blocked|timeout|video]
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import https from 'node:https';
import assert from 'node:assert/strict';
let chromium;
try { ({ chromium } = await import('playwright')); }
catch { ({ chromium } = createRequire(import.meta.url)('playwright')); }

const scenario = process.argv[2] ?? 'normal';
const ext = path.resolve(import.meta.dirname, '../extension');
const dir = mkdtempSync(path.join(tmpdir(), 'burst-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${dir}/k`, '-out', `${dir}/c`, '-days', '2', '-subj', '/CN=mock'], { stdio: 'ignore' });

const downloads = `${dir}/downloads`;
mkdirSync(`${dir}/profile/Default`, { recursive: true });
writeFileSync(`${dir}/profile/Default/Preferences`, JSON.stringify({ download: { default_directory: downloads, prompt_for_download: false } }));
let breakDownloads = scenario === 'multi';

const page = `<!doctype html><meta charset=utf-8><body><flow-project-page>
<div id=grid><flow-image-tile><img data-media-id=old src="https://lh3.googleusercontent.com/asb/old=s512-rw"></flow-image-tile></div>
<flow-prompt-box><flow-rich-text-editor><div class=ProseMirror role=textbox contenteditable=true style="min-height:30px;border:1px solid"><p><br></p></div></flow-rich-text-editor>
<button><mat-icon>add</mat-icon></button><button id=go disabled><mat-icon>arrow_forward</mat-icon></button></flow-prompt-box></flow-project-page>
<script>
const ed=document.querySelector('.ProseMirror'),go=document.querySelector('#go');window.sent=[];
ed.addEventListener('input',()=>setTimeout(()=>go.disabled=!ed.innerText.trim(),100));
go.onclick=()=>{const p=ed.innerText.trim();sent.push(p);ed.innerHTML='<p><br></p>';go.disabled=true;
 const t=document.createElement(p.includes('VIDEO')?'flow-video-tile':'flow-image-tile');t.innerHTML='<flow-pending-tile>30%</flow-pending-tile>';grid.prepend(t);
 if(p.includes('HANG'))return;
 setTimeout(()=>{if(p.includes('BLOCK'))t.textContent='We noticed some unusual activity';
 else if(p.includes('REJECT'))t.textContent='Generation failed';
 else{const id='m'+sent.length;t.innerHTML='<img data-media-id='+id+' src="https://lh3.googleusercontent.com/asb/'+id+'=s512-rw">';
 if(p.includes('TWO'))setTimeout(()=>grid.insertAdjacentHTML('afterbegin','<flow-image-tile><img data-media-id=second src="https://lh3.googleusercontent.com/asb/second=s512-rw"></flow-image-tile>'),2500);}},1500)};
</script>`;
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const server = https.createServer({ key: readFileSync(`${dir}/k`), cert: readFileSync(`${dir}/c`) }, (q, r) => {
  if (!q.url.startsWith('/asb/')) return r.setHeader('content-type', 'text/html'), r.end(page);
  // 원본(=s0)일 때만 뒤에 식별자를 붙여 어떤 이미지가 저장됐는지 확인한다.
  const m = q.url.match(/asb\/(\w+)=s0$/);
  if (m && breakDownloads) return r.writeHead(500), r.end();
  r.setHeader('content-type', 'image/png');
  r.end(m ? Buffer.concat([png, Buffer.from(m[1])]) : png);
});
await new Promise((ok) => server.listen(0, ok));

const browser = await chromium.launchPersistentContext(`${dir}/profile`, {
  channel: 'chromium', headless: true,
  env: { ...process.env, LC_ALL: 'C.UTF-8' }, // 없으면 리눅스에서 한글 파일명이 거부된다
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--no-proxy-server', '--ignore-certificate-errors',
    `--host-resolver-rules=MAP *.google.com 127.0.0.1:${server.address().port},MAP *.googleusercontent.com 127.0.0.1:${server.address().port}`],
});
let failed = true;
try {
  const sw = browser.serviceWorkers()[0] ?? await browser.waitForEvent('serviceworker');
  const flow = browser.pages()[0];
  // Playwright가 다운로드 파일명을 임의로 바꾸지 않게 한다.
  const cdp = await browser.newCDPSession(flow);
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'default' });
  await flow.goto('https://flow.google.com/project/x');
  const panel = await browser.newPage();
  const errors = [];
  panel.on('pageerror', (e) => errors.push(e.message));
  panel.on('dialog', (d) => d.accept());
  await panel.goto(`chrome-extension://${sw.url().split('/')[2]}/panel.html`);
  // 화면에서는 20초 미만으로 못 내리지만 시험에서는 직접 줄인다.
  await panel.evaluate((perPrompt) => chrome.storage.local.set({ settings: { gapMin: 1, gapMax: 1, timeout: 8, breakMin: 0.02, breakMax: 0.02, everyMin: 2, everyMax: 2, perPrompt } }), scenario === 'multi' ? 2 : 1);
  await panel.reload();
  const word = { blocked: 'BLOCK', timeout: 'HANG', video: 'VIDEO' }[scenario];
  const list = scenario === 'normal'
    ? '순서,프롬프트,폴더,파일명\n2,REJECT this,과일,bad\n1,"red apple, soft light",과일/빨강,사과\n3,banana,,바나나'
    : scenario === 'multi' ? '1,TWO cats,f,cat' : `1,${word} one,f,a\n2,never sent,f,b`;
  await panel.fill('#text', list);
  await panel.click('#load');
  const runOnce = async () => {
    await panel.click('#start');
    await panel.waitForFunction(() => document.querySelector('#stop').disabled, null, { timeout: 50000 });
  };
  await runOnce();
  if (scenario === 'multi') {
    assert.equal(await panel.evaluate(async () => (await chrome.storage.local.get()).jobs[0].status), 'unsaved');
    breakDownloads = false;
    await runOnce(); // 다시 생성하지 않고 저장만 해야 한다
  }

  const { jobs, daily } = await panel.evaluate(() => chrome.storage.local.get());
  const status = await panel.textContent('#status');
  const sent = await flow.evaluate(() => sent);
  // 저장된 파일 → 원본 이미지 식별자
  let files = {};
  try {
    files = Object.fromEntries(readdirSync(downloads, { recursive: true, withFileTypes: true }).filter((f) => f.isFile())
      .map((f) => path.join(f.parentPath, f.name)).sort()
      .map((f) => [path.relative(downloads, f), readFileSync(f).subarray(png.length).toString()]));
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const result = { status, sent, jobs: jobs.map((j) => `${j.name}:${j.status}:${j.note}`), files };
  console.log(scenario, JSON.stringify(result, null, 1));
  assert.deepEqual(errors, []);
  if (scenario === 'normal') {
    assert.deepEqual(sent, ['red apple, soft light', 'REJECT this', 'banana']);
    assert.deepEqual(jobs.map((j) => j.status), ['done', 'failed', 'done']);
    assert.deepEqual(files, { '과일/빨강/사과.png': 'm1', '바나나.png': 'm3' });
    assert.equal(daily.count, 3);
    if (process.env.SHOT) await panel.setViewportSize({ width: 380, height: 620 }), await panel.screenshot({ path: process.env.SHOT });
  } else if (scenario === 'multi') {
    assert.equal(sent.length, 1);
    assert.equal(jobs[0].status, 'done');
    assert.deepEqual(files, { 'f/cat_1.png': 'm1', 'f/cat_2.png': 'second' });
  } else {
    assert.equal(sent.length, 1);
    assert.deepEqual(jobs.map((j) => j.status), ['check', 'pending']);
    assert.match(status, { blocked: /비정상/, timeout: /찾지 못해/, video: /동영상/ }[scenario]);
    assert.deepEqual(files, {});
  }
  failed = false;
} finally {
  await browser.close(); server.close(); rmSync(dir, { recursive: true, force: true });
  console.log(scenario, failed ? 'FAIL' : 'PASS');
}
