// 작업 목록의 주인. 패널이 닫혀 있어도 여기서 생성과 저장을 이어 간다.
// 상태는 storage.local에, 실행 여부와 진행 문구는 브라우저를 끄면 지워지는 storage.session에 둔다.
import {
  originalUrl, targetPath, EXT, between, nextWait,
  readTiles, classify, added, quotaFor, quotaKey, cooldownMs, checkEdit,
} from './lib.js';
import { Halt, flowTab, call, assertReady } from './flow.js';
import { DEFAULTS, IMAGE_KEYS, today } from './config.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BUSY_REST = 600; // "너무 빠른 요청" 안내 후 쉬는 시간(초). 이어지면 배로 늘린다.
const MAX_RECOVER = 5;

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

let jobs, settings, selectors, daily, options, block;
// 열려 있는 목록의 작업은 jobs에 있고, lists에는 이름과 닫혀 있는 목록의 작업·설정만 둔다.
let lists, listId;
let running = false, stopRequested = false, recovered = 0;

const save = () => chrome.storage.local.set({ jobs, settings, selectors, daily, options, block, lists, listId });
// 진행 문구를 1초 안팎으로 계속 저장하므로, 실행 중에는 크롬이 이 워커를 유휴 상태로 보고 끄지 않는다.
let status = '';
const publish = () => chrome.storage.session.set({ run: { active: running, status, recovered } });
function setStatus(t) { status = t; publish(); }

function dailyNow() {
  if (daily.date !== today()) daily = { date: today(), count: 0, images: {} };
  return daily;
}

async function update(job, state, note = '') {
  Object.assign(job, { status: state, note });
  await save();
  const left = jobs.filter((j) => j.status === 'pending' || j.status === 'running').length;
  chrome.action.setBadgeText({ text: running && left ? String(left) : '' });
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
    const id = await chrome.downloads.download({ url, filename: path(), conflictAction: 'uniquify', saveAs: false });
    for (let i = 0; i < 240; i++) {
      const [item] = await chrome.downloads.search({ id });
      if (item?.state === 'complete') {
        if (item.mime in EXT) return item.filename;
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
        img.file = await download(img.url, (mime) => targetPath(job, i, job.images.length, mime));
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
const seen = new Set(); // 이번 실행에서 한 번이라도 본 이미지
const remember = (tiles) => { for (const t of tiles) for (const k of t.keys ?? []) seen.add(k); };

function assertSafe(s, before) {
  if (s.project !== before.project) throw new Halt('Flow에서 다른 화면으로 이동해 멈췄습니다. 시작했던 프로젝트로 돌아가 주세요.');
  if (s.captcha) throw new Halt('보안 확인(캡차)이 떴습니다. 직접 처리한 뒤 다시 시작해 주세요.');
  if (s.blocked > before.blocked) throwBlocked();
}

function throwBlocked() {
  const now = Date.now();
  block = { at: now, until: now + cooldownMs(block.at, now) };
  throw new Halt(`Flow가 "비정상 활동" 경고를 표시해 ${blockedUntil()}까지 시작을 막았습니다. VPN이나 프록시를 쓰고 있다면 꺼 주세요.`);
}
const blockedUntil = () => new Date(block.until).toLocaleString('ko', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** 이미지 목록이 다 뜰 때까지 기다리며 기존 이미지를 기억한다. 덜 뜬 채 시작하면 예전 이미지를 새것으로 착각한다. */
async function learnExisting(tabId) {
  setStatus('기존 이미지 확인 중…');
  let last = '', same = 0;
  for (let i = 0; i < 20 && same < 3; i++) {
    const { tiles } = await call(tabId, 'snapshot', { top: true });
    remember(tiles);
    const now = tiles.map((t) => t.keys?.[0] ?? t.type).join();
    same = now === last ? same + 1 : 0;
    last = now;
    await sleep(1000);
  }
}

/** 결과가 나올 때까지 기다린다. { images, reason } 또는 시간 초과면 null */
async function waitForResult(tabId, before, job) {
  const base = readTiles(before.tiles, seen);
  let startedAt = Date.now(), revealed = false;
  let changedAt = startedAt, lastState = '', images = [], texts = [];
  while (Date.now() - startedAt < settings.timeout * 1000) {
    if (stopRequested) throw new Halt('정지했습니다. 진행 중이던 작업은 Flow에서 결과를 확인해 주세요.');
    await sleep(1500);
    const s = await call(tabId, 'snapshot', { top: true, selectors });
    assertSafe(s, before);
    const now = readTiles(s.tiles, seen);
    if (!now.lost) images = now.fresh;
    if (!now.lost && now.videos > base.videos) throw new Halt('동영상이 생성되고 있습니다. Flow를 이미지 모드로 바꿔 주세요.');
    const errors = now.lost ? [] : added(base.errors, now.errors);
    // 알림창은 금방 사라지므로 한 번 본 것은 기억한다. 알려진 경고일 때만 실패로 본다.
    for (const n of added(before.notices, s.notices)) if (classify([n]) !== 'failed' && !texts.includes(n)) texts.push(n);
    const problems = [...errors, ...texts];
    const reason = problems.length ? classify(problems) : '';
    if (reason === 'blocked') throwBlocked();

    const pending = !now.lost && now.pending > base.pending;
    // Flow는 생성한 뒤에도 프롬프트를 남겨 둘 수 있어, 맨 앞 타일까지 그대로일 때만 전송되지 않은 것으로 본다.
    const unsent = !images.length && !pending && !reason && s.front === before.front && s.draft === job.prompt.replace(/\s+/g, ' ');
    if (unsent && Date.now() - startedAt > 16000) {
      throw new Halt(settings.trusted
        ? '클릭했지만 Flow에 전송되지 않았습니다. 화면 캡처와 진단 정보를 보내주세요.'
        : 'Flow가 자동 클릭을 받지 않습니다. "이미지 설정"에서 "실제 마우스 클릭 사용"을 켜고 다시 시작해 주세요.');
    }
    const state = `${images.map((i) => i.keys[0])}/${now.pending}/${problems.length}`;
    if (state !== lastState) { lastState = state; changedAt = Date.now(); }
    const quiet = Date.now() - changedAt;
    if (!pending && images.length >= settings.perPrompt && quiet > 4000) return { images };
    // 일부만 성공했거나 모두 실패한 경우: 늦게 나오는 이미지가 다음 작업에 섞이지 않게 더 기다린다.
    const settled = images.length + errors.length >= settings.perPrompt;
    if (!pending && reason && quiet > (settled ? 6000 : 30000)) return { images, reason, text: problems[0] };
    setStatus(now.lost
      ? `${job.order}번 결과를 찾는 중… Flow 목록을 최신순으로 두고 맨 위로 올려 주세요.`
      : `${job.order}번 생성 중… ${Math.round((Date.now() - startedAt) / 1000)}초`);
    // 가려진 탭은 화면을 갱신하지 않을 수 있다. 포기하기 전에 한 번 앞으로 꺼내 확인한다.
    if (s.hidden && !revealed && Date.now() - startedAt > settings.timeout * 500) {
      revealed = true;
      await chrome.tabs.update(tabId, { active: true });
      startedAt += 20000;
    }
  }
  return null;
}

/** 선택한 모델·화질·비율·장수를 Flow에 적용하고, 실제로 적용된 값을 돌려준다. */
async function applyFlow(tabId) {
  if (!settings.apply) return null;
  setStatus('Flow 설정 적용 중…');
  const { model, resolution, aspect, perPrompt } = settings;
  try { return await call(tabId, 'applySettings', { want: { model, resolution, aspect, count: perPrompt } }); }
  catch (e) { throw new Halt(`${e.message} (Flow에서 직접 맞추려면 "시작할 때 Flow에 적용"을 끄세요.)`); }
}

function assertQuota(applied) {
  const d = dailyNow();
  if (d.count >= settings.dailyMax) throw new Halt(`하루 최대 ${settings.dailyMax}건에 도달했습니다. 내일 이어서 시작해 주세요.`);
  if (!applied) return;
  const limit = quotaFor(settings.plan, applied);
  if ((d.images[quotaKey(applied)] ?? 0) + settings.perPrompt > limit) {
    throw new Halt(`${applied.model} ${applied.resolution}의 하루 한도(${limit}장)에 도달했습니다. 내일 이어서 시작해 주세요.`);
  }
}

/**
 * Chrome 디버거로 생성 버튼을 마우스 클릭한다. Flow가 스크립트의 click()을 받지 않아 필요하다.
 * 누르는 동안 크롬 위쪽에 "디버깅을 시작했습니다" 표시가 뜬다.
 */
async function trustedClick(tabId) {
  const debuggee = { tabId };
  const send = (method, params) => Promise.race([
    chrome.debugger.sendCommand(debuggee, method, params),
    sleep(10000).then(() => { throw new Error('응답 없음. Flow 창이 최소화되어 있지 않은지 확인해 주세요.'); }),
  ]);
  await chrome.tabs.update(tabId, { active: true });
  await chrome.debugger.attach(debuggee, '1.3');
  try {
    await sleep(700); // 안내 표시줄이 생기면서 버튼 위치가 바뀐다
    const { x, y } = await call(tabId, 'target', { selectors });
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await sleep(between(60, 140));
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  } finally {
    await chrome.debugger.detach(debuggee).catch(() => {});
  }
}

/** 'done' | 'failed' | 'busy'(생성되지 않아 다시 해도 됨). 전체를 멈춰야 하면 Halt */
async function generate(tabId, job, applied) {
  await update(job, 'running');
  let before;
  try {
    before = await call(tabId, 'submit', { prompt: job.prompt, selectors, click: !settings.trusted });
    if (settings.trusted) await trustedClick(tabId);
  } catch (e) {
    // 연결이 끊긴 경우엔 버튼이 눌렸는지 알 수 없다.
    await update(job, 'check', e.message);
    throw e instanceof Halt ? e : new Halt(`생성 버튼을 누르지 못했습니다. (${e.message})`);
  }
  remember(before.tiles); // 앞 작업에서 늦게 나온 이미지를 이번 것으로 착각하지 않게 한다
  dailyNow().count++;
  await save();

  let result;
  try { result = await waitForResult(tabId, before, job); }
  catch (e) { await update(job, 'check', e.message); throw e; }
  if (!result) {
    await update(job, 'check', '제한 시간 안에 결과를 찾지 못함');
    // 계속하면 늦게 나온 이미지가 다음 파일명으로 저장될 수 있다.
    throw new Halt(`${job.order}번 결과를 찾지 못해 멈췄습니다. Flow 화면을 확인해 주세요.`);
  }
  const { images, reason, text } = result;
  remember(images);
  if (applied) {
    const key = quotaKey(applied);
    dailyNow().images[key] = (dailyNow().images[key] ?? 0) + images.length;
  }
  if (!images.length && reason === 'busy') { await update(job, 'pending', '요청이 빨라 쉬는 중'); return 'busy'; }
  if (!images.length) {
    await update(job, reason === 'quota' ? 'pending' : 'failed', text);
    if (reason === 'quota') throw new Halt(`Flow 사용 한도에 도달한 것 같습니다. (${text})`);
    return 'failed';
  }
  job.images = images.map((i) => ({ url: originalUrl(i.src), thumb: i.src, saved: false }));
  const short = images.length < settings.perPrompt ? `${images.length}/${settings.perPrompt}장만 생성됨` : '';
  if (!(await saveImages(job, short))) throw new Halt(`${job.order}번 저장에 실패해 멈췄습니다. 다시 시작하면 저장만 재시도합니다.`);
  return 'done';
}

async function rest({ seconds, isBreak }) {
  const until = Date.now() + seconds * 1000;
  while (Date.now() < until && !stopRequested) {
    const left = Math.ceil((until - Date.now()) / 1000);
    setStatus(`${isBreak ? '긴 휴식 중' : '다음 작업 대기 중'}… ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`);
    await sleep(500);
  }
}

const nextJob = () => jobs.find((j) => j.status === 'pending');

async function generateAll(resumed) {
  if (Date.now() < block.until) throw new Halt(`"비정상 활동" 경고를 받아 ${blockedUntil()}까지 쉬는 중입니다.`);
  const tabId = await flowTab();
  await chrome.tabs.update(tabId, { autoDiscardable: false }); // 메모리 절약 기능이 탭을 끄지 않게
  const start = await call(tabId, 'check', { selectors });
  assertReady(start);
  let applied = await applyFlow(tabId);
  seen.clear();
  await learnExisting(tabId);

  const newBreakAt = () => Math.round(between(settings.everyMin, settings.everyMax));
  const pace = { sinceBreak: 0, breakAt: newBreakAt(), failures: 0 };
  let busy = 0;
  if (resumed) await rest(nextWait(settings, pace));
  while (nextJob()) {
    if (stopRequested) throw new Halt('정지했습니다.');
    assertQuota(applied);
    const c = await call(tabId, 'check', { selectors });
    assertReady(c);
    if (c.project !== start.project) throw new Halt('Flow에서 다른 프로젝트로 이동해 멈췄습니다.');
    if (applied && c.summary !== applied.summary) applied = await applyFlow(tabId); // 도중에 설정이 바뀐 경우

    const job = nextJob(); // 위에서 기다리는 사이 수정하거나 건너뛰었을 수 있다
    if (!job) break;
    const outcome = await generate(tabId, job, applied);
    if (outcome === 'busy') {
      if (++busy > 3) throw new Halt('Flow가 계속 요청이 너무 빠르다고 합니다. 몇 시간 뒤에 다시 시작해 주세요.');
      await rest({ seconds: BUSY_REST * 2 ** (busy - 1), isBreak: true });
      continue; // 같은 작업을 다시 한다
    }
    busy = 0;
    pace.sinceBreak++;
    pace.failures = outcome === 'done' ? 0 : pace.failures + 1;
    if (pace.failures >= 3) throw new Halt('3건 연속 실패해 멈췄습니다. Flow 화면을 확인해 주세요.');
    if (nextJob()) {
      const wait = nextWait(settings, pace);
      await rest(wait);
      if (wait.isBreak) Object.assign(pace, { sinceBreak: 0, breakAt: newBreakAt() });
    }
  }
}

/** resumed: 크롬이 워커를 종료해 중간부터 다시 시작하는 경우 */
async function run(resumed = false) {
  running = true; stopRequested = false;
  setStatus(resumed ? '중단된 작업을 이어서 하는 중…' : '시작하는 중…');
  chrome.power.requestKeepAwake('system');
  chrome.alarms.create('watch', { periodInMinutes: 0.5 }); // 워커가 종료되면 깨워서 복구한다
  let message = '모든 작업이 끝났습니다.';
  try {
    for (const job of jobs.filter((j) => j.status === 'unsaved')) {
      setStatus(`${job.order}번 저장 재시도 중…`);
      if (!(await saveImages(job))) throw new Halt(`${job.order}번 저장에 다시 실패했습니다. "다시 생성"을 누르면 새로 생성합니다.`);
    }
    if (nextJob()) await generateAll(resumed);
    if (jobs.some((j) => !['done', 'skipped'].includes(j.status))) message = '끝났습니다. 완료되지 않은 작업이 있으니 목록을 확인해 주세요.';
  } catch (e) {
    message = e instanceof Halt ? e.message : `예상하지 못한 오류: ${e.message}`;
  } finally {
    chrome.power.releaseKeepAwake();
    chrome.alarms.clear('watch');
    chrome.action.setBadgeText({ text: '' });
    running = false; recovered = 0;
    await save();
    setStatus(message);
  }
  if (!stopRequested) {
    const done = jobs.filter((j) => j.status === 'done').length;
    chrome.notifications.create({ type: 'basic', iconUrl: 'icon128.png', title: `Burst Flow · ${current().name} · 완료 ${done}/${jobs.length}`, message });
  }
}

async function load() {
  const s = await chrome.storage.local.get(null);
  jobs = (s.jobs ?? []).map((j) => ({ id: crypto.randomUUID(), ...j }));
  settings = { ...DEFAULTS, ...s.settings };
  selectors = s.selectors ?? {};
  daily = { count: 0, images: {}, ...s.daily };
  options = s.options ?? { models: [], aspects: [] };
  block = s.block ?? { at: 0, until: 0 };
  lists = s.lists ?? [{ id: crypto.randomUUID(), name: '목록 1' }]; // 이전 버전의 목록은 '목록 1'이 된다
  listId = s.listId ?? lists[0].id;
  // 만드는 도중에 끊긴 작업은 결과를 모르므로 자동으로 다시 만들지 않는다.
  for (const j of jobs) {
    if (j.status !== 'running') continue;
    Object.assign(j, { status: j.images.length ? 'unsaved' : 'check', note: '실행 중 중단됨' });
  }
  await save();
  const { run: last } = await chrome.storage.session.get('run');
  if (!last?.active) return void chrome.alarms.clear('watch');
  recovered = last.recovered + 1;
  if (recovered > MAX_RECOVER) { recovered = 0; setStatus('실행이 반복해서 중단되어 멈췄습니다. 다시 시작해 주세요.'); chrome.alarms.clear('watch'); return; }
  run(true);
}
const ready = load();

chrome.alarms.onAlarm.addListener(() => {}); // 깨어나기만 하면 load()가 복구한다

// ---------- 패널 명령 ----------
const idleOnly = () => { if (running) throw new Error('실행 중에는 할 수 없습니다. 먼저 정지해 주세요.'); };
function find(id) {
  const job = jobs.find((j) => j.id === id);
  if (!job) throw new Error('작업을 찾을 수 없습니다.');
  if (job.status === 'running') throw new Error('지금 생성 중인 작업입니다.');
  return job;
}
const reset = (job) => Object.assign(job, { status: 'pending', note: '', images: [] });

const current = () => lists.find((l) => l.id === listId);
const imageSettings = () => Object.fromEntries(IMAGE_KEYS.map((k) => [k, settings[k]]));
/** 열려 있는 목록을 보관한다. */
function stash() { Object.assign(current(), { jobs, image: imageSettings() }); }
function openList(list) {
  listId = list.id;
  jobs = list.jobs ?? [];
  settings = { ...settings, ...list.image };
  delete list.jobs;
}
function listName(name) {
  const clean = String(name).trim().slice(0, 40);
  if (!clean) throw new Error('목록 이름을 적어 주세요.');
  if (lists.some((l) => l.name === clean)) throw new Error('같은 이름의 목록이 있습니다.');
  return clean;
}

const commands = {
  newList(m) {
    idleOnly();
    const list = { id: crypto.randomUUID(), name: listName(m.name), jobs: [], image: imageSettings() };
    stash();
    lists.push(list);
    openList(list);
  },
  switchList(m) {
    idleOnly();
    const list = lists.find((l) => l.id === m.id);
    if (!list || list.id === listId) return;
    stash();
    openList(list);
  },
  renameList(m) {
    if (m.name.trim() !== current().name) current().name = listName(m.name);
  },
  deleteList() {
    idleOnly();
    if (lists.length < 2) throw new Error('목록이 하나뿐이라 지울 수 없습니다. "목록 비우기"를 써 주세요.');
    lists = lists.filter((l) => l.id !== listId);
    openList(lists[0]);
  },
  start() { idleOnly(); run(); },
  stop() { if (running) { stopRequested = true; setStatus('정지하는 중…'); } },
  setJobs(m) { idleOnly(); jobs = m.jobs.map((j) => ({ ...j, id: crypto.randomUUID() })); },
  retryAll() { idleOnly(); jobs.filter((j) => ['failed', 'check', 'unsaved'].includes(j.status)).forEach(reset); },
  redo(m) { reset(find(m.id)); },
  skip(m) { Object.assign(find(m.id), { status: 'skipped', note: '' }); },
  edit(m) {
    const job = find(m.id);
    reset(Object.assign(job, checkEdit(m, jobs.filter((j) => j !== job))));
  },
  patch(m) {
    if (m.settings) settings = { ...settings, ...m.settings };
    if (m.selectors) selectors = m.selectors;
    if (m.options) options = m.options;
  },
};
chrome.runtime.onMessage.addListener((m, _sender, reply) => {
  if (!Object.hasOwn(commands, m?.cmd)) return;
  ready.then(async () => { commands[m.cmd](m); await save(); }).then(() => reply({}), (e) => reply({ error: e.message }));
  return true;
});
