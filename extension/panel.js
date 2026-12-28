import { buildJobs, decodeText, originalUrl, targetPath, EXT, between, nextWait, estimateSeconds } from './lib.js';

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FLOW_URLS = ['https://flow.google.com/*', 'https://flow.google/*', 'https://labs.google/*'];
const LABEL = {
  pending: '대기', running: '생성 중', done: '완료', failed: '실패',
  check: '확인 필요', // 요청은 보냈지만 결과를 모름. 자동으로 다시 만들면 크레딧이 중복될 수 있다.
  unsaved: '저장 실패', // 이미지는 만들어졌으므로 다시 시작하면 저장만 재시도한다.
};
const DEFAULTS = {
  gapMin: 45, gapMax: 120, everyMin: 8, everyMax: 12, breakMin: 5, breakMax: 12,
  dailyMax: 100, perPrompt: 1, timeout: 240,
};

let jobs = [], settings, selectors, daily;
let running = false, stopRequested = false;

/** 실행 전체를 멈춰야 하는 상황 */
class Halt extends Error {}

const save = () => chrome.storage.local.set({ jobs, settings, selectors, daily });
const setStatus = (t) => { $('status').textContent = t; };
const today = () => new Date().toLocaleDateString('sv');
const usedToday = () => (daily.date === today() ? daily.count : 0);
const duration = (s) => (s >= 3600 ? `${Math.floor(s / 3600)}시간 ${Math.round(s % 3600 / 60)}분` : `${Math.ceil(s / 60)}분`);

// ---------- 화면 ----------
function render() {
  $('jobs').replaceChildren(...jobs.map((j) => {
    const tr = document.createElement('tr');
    const td = (text, cls) => { const e = document.createElement('td'); e.textContent = text; if (cls) e.className = cls; tr.append(e); return e; };
    td(j.order);
    const p = document.createElement('div');
    p.className = 'prompt'; p.textContent = j.prompt; p.title = j.prompt;
    td(`${j.folder ? j.folder + '/' : ''}${j.name}`).append(p);
    td(LABEL[j.status] + (j.note ? `\n${j.note}` : ''), j.status);
    return tr;
  }));
  const n = (s) => jobs.filter((j) => j.status === s).length;
  const bad = n('failed') + n('check') + n('unsaved');
  $('summary').textContent = jobs.length
    ? `전체 ${jobs.length} · 완료 ${n('done')} · 문제 ${bad} · 남은 예상 시간 약 ${duration(estimateSeconds(n('pending'), settings))} · 오늘 ${usedToday()}/${settings.dailyMax}건`
    : '';
  $('start').disabled = running || !jobs.some((j) => ['pending', 'unsaved'].includes(j.status));
  $('stop').disabled = !running;
  for (const id of ['load', 'file', 'retry', 'clear', 'check', 'pickEditor', 'pickSubmit', 'pickReset']) $(id).disabled = running;
}

async function update(job, status, note = '') {
  Object.assign(job, { status, note });
  await save();
  render();
}

function loadText(text) {
  let result;
  try { result = buildJobs(text); } catch (e) { result = { jobs: [], errors: [e.message] }; }
  $('errors').textContent = result.errors.join('\n');
  if (result.errors.length) return;
  if (jobs.some((j) => j.status !== 'done') && !confirm('지금 목록에 끝나지 않은 작업이 있습니다. 새 목록으로 바꿀까요?')) return;
  jobs = result.jobs;
  $('text').value = '';
  save();
  render();
  setStatus(`${jobs.length}건을 불러왔습니다.`);
}

// ---------- Flow 탭 ----------
async function flowTab() {
  const tabs = await chrome.tabs.query({ url: FLOW_URLS });
  const tab = tabs.sort((a, b) => b.active - a.active || (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))[0];
  if (!tab) throw new Halt('Flow 탭을 찾지 못했습니다. Flow 프로젝트를 먼저 열어 주세요.');
  return tab.id;
}

async function call(tabId, burst, args = {}) {
  let res;
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
    res = await chrome.tabs.sendMessage(tabId, { burst, ...args });
  } catch (e) { throw new Halt(`Flow 페이지와 연결이 끊겼습니다. (${e.message})`); }
  if (!res) throw new Halt('Flow 페이지가 응답하지 않습니다.');
  if (res.error) throw new Halt(res.error);
  return res.value;
}

function assertReady(c) {
  if (!c.editor) throw new Halt('프롬프트 입력창을 찾지 못했습니다. Flow 프로젝트 안에 있는지 확인해 주세요.');
  if (!c.submit) throw new Halt('생성 버튼을 찾지 못했습니다. "연결 점검"에서 직접 지정해 주세요.');
  if (c.agent) throw new Halt('에이전트 모드가 켜져 있습니다. Flow에서 끄고 다시 시작해 주세요.');
  if (c.captcha) throw new Halt('보안 확인(캡차)이 떠 있습니다. 직접 처리한 뒤 다시 시작해 주세요.');
}

// ---------- 저장 ----------
const naming = new Map(); // 다운로드 주소 → 형식(mime)을 받아 저장 경로를 정하는 함수

// 실제 파일 형식은 응답이 와야 알 수 있어 확장자를 이 시점에 정한다.
chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  if (item.byExtensionId !== chrome.runtime.id) return;
  const path = naming.get(item.url);
  if (path) suggest({ filename: path(item.mime), conflictAction: 'uniquify' });
});

async function download(url, path) {
  naming.set(url, path);
  try {
    const id = await chrome.downloads.download({ url, filename: path(), conflictAction: 'uniquify' });
    for (let i = 0; i < 240; i++) {
      const [item] = await chrome.downloads.search({ id });
      if (item?.state === 'complete') {
        if (item.mime in EXT) return;
        await chrome.downloads.removeFile(id).catch(() => {});
        throw new Error(`이미지가 아닌 응답(${item.mime})`);
      }
      if (!item || item.state === 'interrupted') throw new Error(item?.error ?? '취소됨');
      await sleep(500);
    }
    await chrome.downloads.cancel(id);
    throw new Error('시간 초과');
  } finally { naming.delete(url); }
}

/** job.images 중 아직 저장하지 않은 것을 저장한다. */
async function saveImages(job, note = '') {
  for (const [i, img] of job.images.entries()) {
    if (img.saved) continue;
    let error;
    for (let attempt = 0; attempt < 3 && !img.saved; attempt++) {
      if (attempt) await sleep(2000);
      try {
        await download(img.url, (mime) => targetPath(job, i, job.images.length, mime));
        img.saved = true;
      } catch (e) { error = e; }
    }
    if (!img.saved) { await update(job, 'unsaved', error.message); return false; }
    await save();
  }
  await update(job, 'done', note);
  return true;
}

// ---------- 생성 ----------
/** 새 이미지가 나올 때까지 기다린다. */
async function waitForImages(tabId, before, job) {
  const known = new Set(before.images.map((i) => i.key));
  const found = new Map();
  const startedAt = Date.now();
  let changedAt = startedAt, lastState = '';
  while (Date.now() - startedAt < settings.timeout * 1000) {
    if (stopRequested) throw new Halt('정지했습니다. 진행 중이던 작업은 Flow에서 결과를 확인해 주세요.');
    await sleep(1500);
    const s = await call(tabId, 'snapshot');
    for (const i of s.images) if (!known.has(i.key)) found.set(i.key, i.src);
    const rose = (k) => s.alerts[k] > before.alerts[k];

    if (s.captcha) throw new Halt('보안 확인(캡차)이 떴습니다. 직접 처리한 뒤 다시 시작해 주세요.');
    if (rose('blocked')) throw new Halt('Flow가 "비정상 활동" 경고를 표시했습니다. 오늘은 더 돌리지 말고 하루 이상 쉬는 것을 권합니다.');
    if (s.videos > before.videos) throw new Halt('동영상이 생성되고 있습니다. Flow를 이미지 모드로 바꿔 주세요.');
    if (rose('quota') && !found.size) throw new Halt('Flow 사용 한도에 도달한 것 같습니다.');

    const state = `${found.size}/${s.pending}/${s.alerts.failed}`;
    if (state !== lastState) { lastState = state; changedAt = Date.now(); }
    const quiet = Date.now() - changedAt;
    const pending = s.pending > before.pending;
    if (!pending && found.size >= settings.perPrompt && quiet > 4000) return found;
    // 일부만 성공했거나 모두 실패한 경우: 늦게 나오는 이미지가 다음 작업에 섞이지 않게 더 기다린다.
    if (!pending && rose('failed') && quiet > (settings.perPrompt > 1 ? 30000 : 6000)) return found;
    setStatus(`${job.order}번 생성 중… ${Math.round((Date.now() - startedAt) / 1000)}초`);
  }
  return found.size ? found : null;
}

/** 성공하면 true, 이 작업만 실패하면 false, 전체를 멈춰야 하면 Halt */
async function generate(tabId, job) {
  const ready = await call(tabId, 'check', { selectors });
  assertReady(ready);
  await update(job, 'running');
  let before;
  try { before = await call(tabId, 'submit', { prompt: job.prompt, selectors }); }
  catch (e) {
    // 연결이 끊긴 경우엔 버튼이 눌렸는지 알 수 없다.
    await update(job, 'check', e.message);
    throw e;
  }
  daily = { date: today(), count: usedToday() + 1 };
  await save();

  let found;
  try { found = await waitForImages(tabId, before, job); }
  catch (e) { await update(job, 'check', e.message); throw e; }
  if (!found) {
    await update(job, 'check', '제한 시간 안에 결과를 찾지 못함');
    // 계속하면 늦게 나온 이미지가 다음 파일명으로 저장될 수 있다.
    throw new Halt(`${job.order}번 결과를 찾지 못해 멈췄습니다. Flow 화면을 확인해 주세요.`);
  }
  if (!found.size) { await update(job, 'failed', 'Flow가 생성을 거부하거나 실패함'); return false; }
  job.images = [...found.values()].map((src) => ({ url: originalUrl(src), saved: false }));
  const short = found.size < settings.perPrompt ? `${found.size}/${settings.perPrompt}장만 생성됨` : '';
  if (!(await saveImages(job, short))) throw new Halt(`${job.order}번 저장에 실패해 멈췄습니다. 다시 시작하면 저장만 재시도합니다.`);
  return true;
}

async function rest({ seconds, isBreak }) {
  const until = Date.now() + seconds * 1000;
  while (Date.now() < until && !stopRequested) {
    const left = Math.ceil((until - Date.now()) / 1000);
    setStatus(`${isBreak ? '긴 휴식 중' : '다음 작업 대기 중'}… ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`);
    await sleep(500);
  }
}

async function run() {
  running = true; stopRequested = false;
  render();
  chrome.power.requestKeepAwake('system');
  let message = '모든 작업이 끝났습니다.';
  try {
    for (const job of jobs.filter((j) => j.status === 'unsaved')) {
      setStatus(`${job.order}번 저장 재시도 중…`);
      if (!(await saveImages(job))) throw new Halt(`${job.order}번 저장에 다시 실패했습니다. "실패한 작업 되돌리기"를 누르면 새로 생성합니다.`);
    }
    const queue = jobs.filter((j) => j.status === 'pending');
    const tabId = queue.length ? await flowTab() : null;
    const newBreakAt = () => Math.round(between(settings.everyMin, settings.everyMax));
    const pace = { sinceBreak: 0, breakAt: newBreakAt(), failures: 0 };
    for (const [i, job] of queue.entries()) {
      if (i) {
        const wait = nextWait(settings, pace);
        await rest(wait);
        if (wait.isBreak) Object.assign(pace, { sinceBreak: 0, breakAt: newBreakAt() });
      }
      if (stopRequested) throw new Halt('정지했습니다.');
      if (usedToday() >= settings.dailyMax) throw new Halt(`하루 최대 ${settings.dailyMax}건에 도달했습니다. 내일 이어서 시작해 주세요.`);
      const ok = await generate(tabId, job);
      pace.sinceBreak++;
      pace.failures = ok ? 0 : pace.failures + 1;
      if (pace.failures >= 3) throw new Halt('3건 연속 실패해 멈췄습니다. Flow 화면을 확인해 주세요.');
    }
    if (jobs.some((j) => j.status !== 'done')) message = '끝났습니다. 완료되지 않은 작업이 있으니 목록을 확인해 주세요.';
  } catch (e) {
    message = e instanceof Halt ? e.message : `예상하지 못한 오류: ${e.message}`;
  } finally {
    chrome.power.releaseKeepAwake();
    running = false;
    render();
    setStatus(message);
  }
}

// ---------- 초기화 ----------
function readSettings() {
  const next = {};
  for (const k of Object.keys(DEFAULTS)) {
    const el = $(k);
    const v = Math.round(Number(el.value)) || DEFAULTS[k];
    next[k] = Math.min(Math.max(v, Number(el.min)), Number(el.max) || Infinity);
  }
  for (const k of ['gap', 'every', 'break']) next[`${k}Max`] = Math.max(next[`${k}Min`], next[`${k}Max`]);
  settings = next;
  showSettings();
  save();
  render();
}
const showSettings = () => { for (const k of Object.keys(DEFAULTS)) $(k).value = settings[k]; };

const inPanel = (fn) => async () => {
  try { $('checkResult').textContent = await fn(await flowTab()); } catch (e) { $('checkResult').textContent = e.message; }
};
const pick = (kind) => inPanel(async (tab) => {
  $('checkResult').textContent = 'Flow 화면에서 해당 요소를 클릭하세요.';
  const sel = await call(tab, 'pick', { kind });
  if (!sel) return '지정하지 않았습니다.';
  selectors[kind] = sel;
  await save();
  return '지정했습니다.';
});

async function init() {
  const s = await chrome.storage.local.get(['jobs', 'settings', 'selectors', 'daily']);
  jobs = s.jobs ?? [];
  settings = { ...DEFAULTS, ...s.settings };
  selectors = s.selectors ?? {};
  daily = s.daily ?? { date: '', count: 0 };
  // 실행 중 패널이 닫혔던 작업
  for (const j of jobs) {
    if (j.status !== 'running') continue;
    const generated = j.images.length > 0;
    Object.assign(j, { status: generated ? 'unsaved' : 'check', note: '실행 중 패널이 닫힘' });
  }
  showSettings();
  await save();
  render();

  $('load').onclick = () => loadText($('text').value);
  $('file').onchange = async (e) => {
    const [f] = e.target.files;
    if (f) loadText(decodeText(await f.arrayBuffer()));
    e.target.value = '';
  };
  $('settings').onchange = readSettings;
  $('start').onclick = () => { if (!running) run(); };
  $('stop').onclick = () => { stopRequested = true; setStatus('정지하는 중…'); };
  $('retry').onclick = () => {
    const bad = jobs.filter((j) => ['failed', 'check', 'unsaved'].includes(j.status));
    if (!bad.length || !confirm(`${bad.length}건을 새로 생성합니다. 이미 만들어진 이미지가 있으면 사용량이 중복될 수 있습니다. 계속할까요?`)) return;
    for (const j of bad) Object.assign(j, { status: 'pending', note: '', images: [] });
    save(); render();
  };
  $('clear').onclick = () => {
    if (!jobs.length || !confirm('목록을 비울까요? 저장된 이미지는 그대로 남습니다.')) return;
    jobs = []; save(); render(); setStatus('');
  };
  $('check').onclick = inPanel(async (tab) => {
    const c = await call(tab, 'check', { selectors });
    assertReady(c);
    return `정상입니다. 입력창과 생성 버튼을 찾았고, 화면에 이미지 ${c.images.length}장이 있습니다.`;
  });
  $('pickEditor').onclick = pick('editor');
  $('pickSubmit').onclick = pick('submit');
  $('pickReset').onclick = inPanel(async () => { selectors = {}; await save(); return '자동 찾기로 되돌렸습니다.'; });
  $('diagnose').onclick = inPanel(async (tab) => {
    await navigator.clipboard.writeText(JSON.stringify(await call(tab, 'diagnose', { selectors }), null, 1));
    return '진단 정보를 복사했습니다.';
  });
}
init();
