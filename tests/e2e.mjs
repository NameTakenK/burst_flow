// 모의 Flow 페이지에서 확장 전체 흐름을 시험한다. 실제 Flow에는 접속하지 않는다.
// 사용법: node tests/e2e.mjs [normal|multi|blocked|timeout|video|scroll|busy|quota|moved|excel|recover|killgen|noclass|agent|ignored|trusted|lists]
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

const page = `<!doctype html><meta charset=utf-8><style>cdk-virtual-scroll-viewport{display:block;height:300px;overflow:auto;position:relative}
flow-grid-tile-container{position:absolute;left:0;width:200px;height:140px}flow-image-tile,flow-error-tile,flow-pending-tile,flow-video-tile{display:block}img{width:200px;height:130px}
.cdk-overlay-backdrop{position:fixed;inset:0}.cdk-overlay-pane{position:fixed;top:0;right:0;background:#eee}</style><body><flow-project-page>
<cdk-virtual-scroll-viewport><div id=grid></div></cdk-virtual-scroll-viewport>
<flow-prompt-box><flow-rich-text-editor><div class=ProseMirror role=textbox contenteditable=true style="min-height:30px;border:1px solid"><p><br></p></div></flow-rich-text-editor>
<button class=settings-trigger-button id=trig></button><button><mat-icon>add</mat-icon></button><button id=go disabled><mat-icon>arrow_forward</mat-icon></button></flow-prompt-box></flow-project-page><div class=cdk-overlay-container id=ov></div>
<script>
const $=s=>document.querySelector(s),ed=$('.ProseMirror'),go=$('#go'),vp=$('cdk-virtual-scroll-viewport');window.sent=[];
// 화면 근처의 타일만 DOM에 둔다 (Angular CDK 가상 스크롤과 같은 동작)
window.items=[...Array(12)].map((_,i)=>({id:'old'+i}));
const img=id=>'<img data-media-id='+id+' src="https://lh3.googleusercontent.com/asb/'+id+'=s512-rw">';
window.draw=()=>{const a=Math.floor(vp.scrollTop/140);grid.style.height=items.length*140+'px';
 grid.innerHTML=items.map((t,i)=>i<a||i>a+2?'':'<flow-grid-tile-container style="top:'+i*140+'px">'+(t.id?'<flow-image-tile>'+img(t.id)+'</flow-image-tile>':t.html)+'</flow-grid-tile-container>').join('')};
vp.onscroll=draw;draw();
// 설정 창
window.st={mode:'videocam',model:'Nano Banana 2 Lite',res:'1K',ratio:'16:9',n:'x2'};
const MODELS=['Nano Banana 2 Lite','Nano Banana 2.1','Nano Banana 3'],RATIOS=['16:9','1:1','9:16'];
const radio=(k,v,t)=>'<mat-button-toggle><button role=radio aria-checked='+(st[k]===v)+' onclick="st.'+k+"='"+v+"'"+';ui()">'+(t||v)+'</button></mat-button-toggle>';
let shown=false,menu=null;
window.pick=(k,v)=>{st[k]=v;menu=null;ui()};
window.ui=()=>{trig.innerHTML=st.mode==='image'?'🍌 '+st.model+' <mat-icon>crop_16_9</mat-icon> '+st.n:'동영상 · 720p · 8초 '+st.n;
 let h='';if(shown){h='<div class=cdk-overlay-backdrop onclick="shown=false;ui()"></div><div class=cdk-overlay-pane><flow-prompt-box-settings style="display:block">'
 +radio('mode','image','<mat-icon>image</mat-icon>이미지')+radio('mode','videocam','<mat-icon>videocam</mat-icon>동영상')
 +'<button aria-haspopup=menu aria-label="모델 계열 선택" onclick="menu=\\'model\\';ui()"><span>🍌</span> <span>'+st.model+'</span><mat-icon>arrow_drop_down</mat-icon></button>'
 +(st.model==='Nano Banana 3'?radio('res','1K','1k')+radio('res','2K','2k'):'')
 +'<button aria-haspopup=menu class=aspect-ratio-menu-trigger onclick="menu=\\'ratio\\';ui()"><mat-icon>crop</mat-icon>'+st.ratio+'</button>'
 +['x1','x2','x3','x4'].map(v=>radio('n',v)).join('')+'</flow-prompt-box-settings></div>';}
 if(menu)h+='<div class=cdk-overlay-backdrop onclick="menu=null;ui()"></div><div class=cdk-overlay-pane>'+(menu==='model'?MODELS:RATIOS).map(v=>'<button role='+(menu==='model'?'menuitem':'menuitemradio')+' onclick="pick(\\''+menu+'\\',\\''+v+'\\')"><span>🍌 '+v+'</span><span>설명 문구</span></button>').join('')+'</div>';
 ov.innerHTML=h};
trig.onclick=()=>{shown=true;ui()};ui();
ed.addEventListener('input',()=>setTimeout(()=>go.disabled=!ed.innerText.trim(),100));
const put=(t)=>{items.unshift(t);draw()};
go.onclick=()=>{const p=ed.innerText.trim();sent.push(p+'|'+[st.mode,st.model,st.res,st.ratio,st.n].join());ed.innerHTML='<p><br></p>';go.disabled=true;
 if(p.includes('BUSY')){const e=document.createElement('mat-snack-bar-container');e.textContent="You're requesting generations too quickly";document.body.append(e);setTimeout(()=>e.remove(),3000);return}
 const t={html:p.includes('VIDEO')?'<flow-video-tile>30%</flow-video-tile>':'<flow-image-tile><flow-pending-tile>30%</flow-pending-tile></flow-image-tile>'};put(t);
 if(p.includes('SCROLL'))setTimeout(()=>{vp.scrollTop=1000},700);
 if(/HANG|VIDEO/.test(p))return;const n=sent.length;
 const err=m=>{t.html='<flow-error-tile><div class=error-message-text>'+m+'</div><button>Retry</button></flow-error-tile>';draw()};
 setTimeout(()=>{if(p.includes('BLOCK'))err('We noticed some unusual activity');
 else if(p.includes('REJECT'))err('죄송합니다. 알 수 없는 문구');
 else{t.id='m'+n;draw();if(p.includes('TWO'))setTimeout(()=>put({id:'second'}),2500);}},p.includes('SCROLL')?5000:1500)};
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
  deviceScaleFactor: process.env.SHOT ? 2 : 1, // SHOT=파일.png 이면 README용 화면을 저장한다
  env: { ...process.env, LC_ALL: 'C.UTF-8' }, // 없으면 리눅스에서 한글 파일명이 거부된다
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--no-proxy-server', '--ignore-certificate-errors',
    `--host-resolver-rules=MAP *.google.com 127.0.0.1:${server.address().port},MAP *.googleusercontent.com 127.0.0.1:${server.address().port}`],
});
let failed = true;
try {
  const sw = browser.serviceWorkers()[0] ?? await browser.waitForEvent('serviceworker');
  const flow = browser.pages()[0];
  // 크롬이 유휴 워커를 끄는 상황을 재현한다. 다음 명령이나 알람에 다시 깨어난다.
  const killWorker = async (page) => {
    const c = await browser.newCDPSession(page);
    await c.send('ServiceWorker.enable');
    await c.send('ServiceWorker.stopAllWorkers');
    await c.detach();
  };
  // Playwright가 다운로드 파일명을 임의로 바꾸지 않게 한다.
  const cdp = await browser.newCDPSession(flow);
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'default' });
  await flow.goto('https://flow.google.com/project/x');
  let panel = await browser.newPage();
  const errors = [];
  panel.on('pageerror', (e) => errors.push(e.message));
  panel.on('dialog', (d) => d.accept());
  await panel.goto(`chrome-extension://${sw.url().split('/')[2]}/panel.html`);
  // 화면에서는 20초 미만으로 못 내리지만 시험에서는 직접 줄인다.
  await panel.evaluate((extra) => chrome.storage.local.set({ settings: { gapMin: 1, gapMax: 1, timeout: 8, breakMin: 0.02, breakMax: 0.02, everyMin: 2, everyMax: 2, ...extra } }), {
    normal: { perPrompt: 1, model: 'Nano Banana 3', resolution: '2K', aspect: '1:1' },
    multi: { perPrompt: 2 },
    video: { apply: false },
    scroll: { timeout: 25 },
    busy: { timeout: 45 },
    recover: { gapMin: 5, gapMax: 5 },
    killgen: { gapMin: 2, gapMax: 2 },
    ignored: { timeout: 40 },
    trusted: { trusted: true, timeout: 40 },
    agent: { model: 'Nano Banana 3', resolution: '1K' },
    noclass: { model: 'Nano Banana 3', resolution: '1K' },
    quota: { perPrompt: 1, model: 'Nano Banana 3', resolution: '2K', plan: 'pro' },
  }[scenario] ?? {});
  if (scenario === 'quota') await panel.evaluate(() => chrome.storage.local.set({ daily: { date: new Date().toLocaleDateString('sv'), count: 75, images: { 'Nano Banana 3|2K': 75 } } }));
  if (scenario === 'lists') { // 이전 버전이 남긴 목록(lists 없음)
    await panel.evaluate(() => chrome.storage.local.set({ jobs: [{ id: 'x', order: 1, prompt: 'old', folder: '', name: 'old', status: 'done', note: '', images: [] }] }));
    await killWorker(panel); // 업데이트 직후처럼 저장소에서 다시 읽게 한다
    await panel.reload();
    await panel.waitForFunction(() => document.querySelector('#jobs').textContent.includes('old'));
  }
  await killWorker(panel); // 워커가 메모리에 든 상태 대신 방금 바꾼 저장소를 읽게 한다
  if (scenario === 'noclass') await flow.evaluate(() => trig.removeAttribute('class'));
  // 스크립트의 클릭은 무시하고 실제 입력(isTrusted)만 받는 화면
  if (scenario === 'ignored' || scenario === 'trusted') await flow.evaluate(() => {
    const send = go.onclick;
    go.onclick = (e) => { if (e.isTrusted) send(); };
  });
  if (scenario === 'agent') await flow.evaluate(() => {
    // 에이전트 패널이 열린 화면: 입력창이 패널 안에 있고 설정 버튼은 없다.
    const box = document.querySelector('flow-prompt-box'), home = box.parentElement;
    const panel = document.createElement('flow-agent-panel'), agent = document.createElement('flow-creative-agent-prompt-box');
    panel.innerHTML = '<button><mat-icon>right_panel_close</mat-icon></button>';
    panel.append(agent); agent.append(box); home.append(panel); trig.hidden = true;
    panel.firstChild.onclick = () => {
      home.append(box); panel.remove();
      box.insertAdjacentHTML('beforeend', '<flow-agent-mode-switch><button class=switch aria-pressed=true><mat-icon>spark</mat-icon></button></flow-agent-mode-switch>');
      const sw = box.querySelector('.switch');
      sw.onclick = () => { sw.setAttribute('aria-pressed', 'false'); trig.hidden = false; };
    };
  });
  if (scenario === 'video') await flow.evaluate(() => { st.mode = 'videocam'; ui(); });
  await panel.reload();
  await panel.waitForFunction(() => document.querySelector('#start').onclick);
  const word = { blocked: 'BLOCK', timeout: 'HANG', video: 'VIDEO', busy: 'BUSY', quota: 'x', moved: 'ok', recover: 'ok', killgen: 'ok', noclass: 'ok', agent: 'ok', ignored: 'ok', trusted: 'ok', lists: 'ok' }[scenario];
  const list = scenario === 'normal'
    ? '순서,프롬프트,폴더,파일명\n2,REJECT this,과일,bad\n1,"red apple, soft light",과일/빨강,사과\n3,banana,,바나나'
    : scenario === 'multi' ? '1,TWO cats,f,cat'
    : scenario === 'scroll' ? '1,SCROLL one,f,a\n2,plain,f,b' : `1,${word} one,f,a\n2,never sent,f,b`;
  if (scenario === 'excel') {
    await panel.setInputFiles('#file', path.resolve(import.meta.dirname, '../sample.xlsx'));
  } else {
    await panel.fill('#text', list);
    await panel.click('#load');
  }
  await panel.waitForSelector('#jobs tr');
  const runOnce = async () => {
    await panel.click('#start');
    await panel.waitForTimeout(700);
    await panel.waitForFunction(() => document.querySelector('#stop').disabled, null, { timeout: 60000 });
  };
  if (scenario === 'normal') {
    await panel.click('#readOptions');
    await panel.waitForFunction(() => document.querySelector('#flowNote').textContent.includes('읽었습니다'));
    assert.deepEqual(await panel.evaluate(() => ['model', 'aspect'].map((id) => [...document.getElementById(id).options].map((o) => o.value).sort())),
      [['', 'Nano Banana 2 Lite', 'Nano Banana 2.1', 'Nano Banana 3'], ['', '16:9', '1:1', '9:16']]);
  }
  if (scenario === 'busy') { // 10분 휴식에 들어가는지만 보고 정지한다
    panel.waitForFunction(() => document.querySelector('#status').textContent.startsWith('긴 휴식'), null, { timeout: 48000 }).then(() => panel.click('#stop'));
  }
  if (scenario === 'moved') { // 첫 작업이 끝나면 다른 프로젝트로 이동
    panel.waitForFunction(() => document.querySelector('td.done'), null, { timeout: 40000 }).then(() => flow.evaluate(() => history.pushState(0, '', '/project/other')));
  }
  if (scenario === 'excel') {
    await panel.click('#jobs tr:nth-child(2) button:text("건너뛰기")');
    await panel.click('#jobs tr:nth-child(3) button:text("수정")');
    await panel.fill('#editName', 'apple');
    await panel.fill('#editFolder', '과일/빨강');
    await panel.click('#edit .primary'); // 1번과 이름이 겹쳐 거부되어야 한다
    await panel.waitForFunction(() => document.querySelector('#editError').textContent.includes('같은 저장 이름'));
    await panel.fill('#editName', '배');
    await panel.click('#edit .primary');
    await panel.waitForFunction(() => !document.querySelector('#edit').open && document.querySelector('#jobs').textContent.includes('과일/빨강/배'));
    // 패널을 닫은 채로 끝까지 실행되어야 한다
    const url = panel.url();
    await panel.click('#start');
    await panel.waitForFunction(() => !document.querySelector('#stop').disabled);
    await panel.close();
    await flow.waitForFunction(() => sent.length === 2, null, { timeout: 40000 });
    await flow.waitForTimeout(9000);
    panel = await browser.newPage();
    panel.on('pageerror', (e) => errors.push(e.message));
    await panel.goto(url);
    await panel.waitForFunction(() => document.querySelector('#status').textContent.includes('모든 작업이 끝났습니다'), null, { timeout: 15000 });
    assert.equal(await panel.evaluate(async () => Object.keys(await chrome.notifications.getAll()).length), 1);
    await panel.evaluate(() => { const make = URL.createObjectURL; URL.createObjectURL = (b) => { b.text().then((t) => { window.csv = t; }); return make(b); }; });
    await panel.click('#export');
    await panel.waitForFunction(() => window.csv);
    const csv = await panel.evaluate(() => window.csv);
    assert.match(csv, /1,"A red apple on a white table, soft light",과일\/빨강,apple,완료,,.*apple\.png/);
    assert.match(csv, /건너뜀/);
    if (process.env.SHOT) await panel.setViewportSize({ width: 380, height: 760 }), await panel.screenshot({ path: process.env.SHOT });
    await panel.waitForTimeout(500);
  } else if (scenario === 'recover') {
    await panel.click('#start');
    await panel.waitForFunction(() => document.querySelector('td.done'), null, { timeout: 30000 });
    await killWorker(panel); // 첫 작업 뒤 쉬는 동안 종료. 30초 알람이 깨워야 한다
    await panel.waitForFunction(() => document.querySelectorAll('td.done').length === 2 && document.querySelector('#stop').disabled, null, { timeout: 60000 });
  } else if (scenario === 'killgen') {
    await panel.click('#start');
    await flow.waitForFunction(() => sent.length === 1, null, { timeout: 30000 });
    await killWorker(panel); // 첫 이미지가 나오기 전에 종료
    await panel.waitForFunction(() => document.querySelector('td.done') && document.querySelector('#stop').disabled, null, { timeout: 60000 });
  } else if (scenario === 'noclass') {
    await runOnce();
    await panel.click('summary:text("연결 점검")');
    await panel.evaluate(() => { navigator.clipboard.writeText = async (t) => { window.diag = t; }; });
    await panel.click('#diagnose');
    await panel.waitForFunction(() => window.diag);
    assert.ok(JSON.parse(await panel.evaluate(() => window.diag)).composerButtons.length >= 3);
  } else if (scenario === 'lists') {
    const options = () => panel.locator('#lists option').allTextContents();
    const perPrompt = () => panel.inputValue('#perPrompt');
    const waitList = (text) => panel.waitForFunction((t) => document.querySelector('#lists').selectedOptions[0]?.textContent === t, text);
    await panel.waitForFunction(() => document.querySelector('#jobs').textContent.includes('never sent'));
    assert.deepEqual(await options(), ['목록 1 (0/2)']);
    await panel.click('#newList');
    await panel.fill('#listName', '목록 1'); // 같은 이름은 거부
    await panel.click('#naming .primary');
    await panel.waitForFunction(() => document.querySelector('#nameError').textContent.includes('같은 이름'));
    await panel.fill('#listName', '둘');
    await panel.click('#naming .primary');
    await waitList('둘 (0/0)');
    await panel.fill('#text', '1,second list,g,c');
    await panel.click('#load');
    await waitList('둘 (0/1)');
    await panel.fill('#perPrompt', '2');
    await panel.locator('#perPrompt').dispatchEvent('change');
    await panel.selectOption('#lists', { index: 0 });
    await waitList('목록 1 (0/2)');
    assert.equal(await perPrompt(), '1');
    await panel.selectOption('#lists', { index: 1 });
    await waitList('둘 (0/1)');
    assert.equal(await perPrompt(), '2');
    await panel.fill('#perPrompt', '1');
    await panel.locator('#perPrompt').dispatchEvent('change');
    await runOnce();
    await waitList('둘 (1/1)');
    assert.deepEqual(await options(), ['목록 1 (0/2)', '둘 (1/1)']);
    await panel.click('#deleteList');
    await waitList('목록 1 (0/2)');
  } else await runOnce();
  if (scenario === 'blocked') await runOnce(); // 잠금 때문에 아무것도 보내지 않아야 한다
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
    assert.deepEqual(sent, ['red apple, soft light', 'REJECT this', 'banana'].map((t) => `${t}|image,Nano Banana 3,2K,1:1,x1`));
    assert.deepEqual(daily.images, { 'Nano Banana 3|2K': 2 });
    assert.deepEqual(jobs.map((j) => j.status), ['done', 'failed', 'done']);
    assert.deepEqual(files, { '과일/빨강/사과.png': 'm1', '바나나.png': 'm3' });
    assert.equal(daily.count, 3);
  } else if (scenario === 'multi') {
    assert.equal(sent.length, 1);
    assert.equal(jobs[0].status, 'done');
    assert.deepEqual(files, { 'f/cat_1.png': 'second', 'f/cat_2.png': 'm1' });
  } else if (scenario === 'agent') {
    assert.deepEqual(sent, ['ok one', 'never sent'].map((t) => `${t}|image,Nano Banana 3,1K,16:9,x1`));
    assert.equal(await flow.evaluate(() => document.querySelectorAll('flow-agent-panel, .switch[aria-pressed=true]').length), 0);
  } else if (scenario === 'ignored') {
    assert.equal(sent.length, 0);
    assert.deepEqual(jobs.map((j) => j.status), ['check', 'pending']);
    assert.match(status, /실제 마우스 클릭/);
  } else if (scenario === 'lists') {
    assert.equal(sent.length, 1);
    assert.match(sent[0], /^second list\|/);
    assert.deepEqual(jobs.map((j) => `${j.name}:${j.status}`), ['a:pending', 'b:pending']);
    assert.deepEqual(files, { 'g/c.png': 'm1' });
  } else if (scenario === 'trusted') {
    assert.equal(sent.length, 2);
    assert.deepEqual(files, { 'f/a.png': 'm1', 'f/b.png': 'm2' });
  } else if (scenario === 'noclass') {
    assert.deepEqual(sent, ['ok one', 'never sent'].map((t) => `${t}|image,Nano Banana 3,1K,16:9,x1`));
  } else if (scenario === 'killgen') {
    // 결과를 모르는 1번은 다시 만들지 않고, 2번에 1번 이미지(m1)가 저장되면 안 된다
    assert.equal(sent.length, 2);
    assert.deepEqual(jobs.map((j) => j.status), ['check', 'done']);
    assert.deepEqual(files, { 'f/b.png': 'm2' });
  } else if (scenario === 'recover') {
    assert.equal(sent.length, 2);
    assert.deepEqual(files, { 'f/a.png': 'm1', 'f/b.png': 'm2' });
  } else if (scenario === 'excel') {
    assert.deepEqual(jobs.map((j) => j.status), ['done', 'skipped', 'done']);
    delete files[Object.keys(files).find((f) => f.endsWith('.csv'))];
    assert.deepEqual(files, { '과일/빨강/apple.png': 'm1', '과일/빨강/배.png': 'm2' });
  } else if (scenario === 'scroll') {
    assert.deepEqual(files, { 'f/a.png': 'm1', 'f/b.png': 'm2' });
  } else if (scenario === 'busy') {
    assert.equal(sent.length, 1);
    assert.deepEqual(jobs.map((j) => j.status), ['pending', 'pending']);
  } else if (scenario === 'quota') {
    assert.equal(sent.length, 0);
    assert.match(status, /75장/);
  } else if (scenario === 'moved') {
    assert.equal(sent.length, 1);
    assert.deepEqual(jobs.map((j) => j.status), ['done', 'pending']);
    assert.match(status, /다른 프로젝트/);
  } else {
    assert.equal(sent.length, 1);
    assert.deepEqual(jobs.map((j) => j.status), ['check', 'pending']);
    assert.match(status, { blocked: /쉬는 중/, timeout: /찾지 못해/, video: /동영상/ }[scenario]);
    assert.deepEqual(files, {});
  }
  failed = false;
} finally {
  await browser.close(); server.close(); rmSync(dir, { recursive: true, force: true });
  console.log(scenario, failed ? 'FAIL' : 'PASS');
}
