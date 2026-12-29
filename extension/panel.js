// 화면만 담당한다. 목록 변경과 실행은 background.js에 명령으로 보낸다.
import { buildJobs, tableToJobs, decodeText, estimateSeconds, resultCsv } from './lib.js';
import { readXlsx } from './xlsx.js';
import { flowTab, call, assertReady } from './flow.js';
import { DEFAULTS, LABEL, today } from './config.js';

const $ = (id) => document.getElementById(id);
const NUMBERS = Object.keys(DEFAULTS).filter((k) => typeof DEFAULTS[k] === 'number');
const CHOICES = ['model', 'resolution', 'aspect', 'plan'];
const LOCKED = ['load', 'file', 'retry', 'clear', 'check', 'pickEditor', 'pickSubmit', 'pickReset', 'readOptions', 'apply', 'trusted', 'perPrompt', 'lists', 'newList', 'deleteList', ...CHOICES];

let jobs = [], settings = DEFAULTS, selectors = {}, daily = {}, options = { models: [], aspects: [] }, run = {};
let lists = [], listId = '';

/** 백그라운드에 명령을 보낸다. 실패하면 이유를 보여 주고 false */
async function send(cmd, args = {}) {
  const res = await chrome.runtime.sendMessage({ cmd, ...args });
  $('errors').textContent = res?.error ?? '';
  return !res?.error;
}

const duration = (s) => (s >= 3600 ? `${Math.floor(s / 3600)}시간 ${Math.round(s % 3600 / 60)}분` : `${Math.ceil(s / 60)}분`);
function node(tag, props = {}, ...children) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
}

function rowOf(j) {
  const button = (text, onclick) => node('button', { textContent: text, onclick });
  const actions = [];
  if (j.status !== 'running') {
    actions.push(button('수정', () => openEdit(j)));
    if (j.status === 'pending') actions.push(button('건너뛰기', () => send('skip', { id: j.id })));
    else if (j.status === 'skipped') actions.push(button('되돌리기', () => send('redo', { id: j.id })));
    else actions.push(button('다시 생성', () => confirm(`${j.order}번을 새로 생성합니다. 사용량이 더 들 수 있습니다. 계속할까요?`) && send('redo', { id: j.id })));
  }
  // 미리보기 주소는 시간이 지나면 만료될 수 있다. 저장된 파일에는 영향이 없다.
  const thumbs = j.images.filter((i) => i.thumb).map((i) => node('img', { src: i.thumb, alt: '', loading: 'lazy', onerror() { this.remove(); } }));
  return node('tr', {},
    node('td', { textContent: j.order }),
    node('td', {}, `${j.folder ? j.folder + '/' : ''}${j.name}`,
      node('div', { className: 'prompt', textContent: j.prompt, title: j.prompt }),
      node('div', { className: 'thumbs' }, ...thumbs),
      node('div', { className: 'actions' }, ...actions)),
    node('td', { className: j.status, textContent: LABEL[j.status] + (j.note ? `\n${j.note}` : '') }));
}

function renderLists() {
  $('lists').replaceChildren(...lists.map((l) => {
    const items = l.id === listId ? jobs : l.jobs ?? [];
    return new Option(`${l.name} (${items.filter((j) => j.status === 'done').length}/${items.length})`, l.id);
  }));
  $('lists').value = listId;
}

function renderJobs() {
  $('jobs').replaceChildren(...jobs.map(rowOf));
  render();
}

function render() {
  renderLists();
  const n = (...s) => jobs.filter((j) => s.includes(j.status)).length;
  $('summary').textContent = jobs.length
    ? `전체 ${jobs.length} · 완료 ${n('done')} · 문제 ${n('failed', 'check', 'unsaved')} · 남은 예상 시간 약 ${duration(estimateSeconds(n('pending'), settings))} · 오늘 ${daily.date === today() ? daily.count : 0}/${settings.dailyMax}건`
    : '';
  $('status').textContent = run.status ?? '';
  $('start').disabled = run.active || !n('pending', 'unsaved');
  $('stop').disabled = !run.active;
  $('export').disabled = !jobs.length;
  for (const id of LOCKED) $(id).disabled = !!run.active;
}

function showSettings() {
  for (const k of NUMBERS) $(k).value = settings[k];
  const fill = (id, values) => {
    const all = new Set(settings[id] ? [settings[id], ...values] : values);
    $(id).replaceChildren(new Option('Flow 설정 그대로', ''), ...[...all].map((v) => new Option(v, v)));
    $(id).value = settings[id];
  };
  fill('model', options.models);
  fill('resolution', ['1K', '2K']);
  fill('aspect', options.aspects);
  $('plan').value = settings.plan;
  $('apply').checked = settings.apply;
  $('trusted').checked = settings.trusted;
}

function readSettings() {
  const next = { apply: $('apply').checked, trusted: $('trusted').checked };
  for (const k of CHOICES) next[k] = $(k).value;
  for (const k of NUMBERS) {
    const el = $(k);
    const v = Math.round(Number(el.value)) || DEFAULTS[k];
    next[k] = Math.min(Math.max(v, Number(el.min)), Number(el.max) || Infinity);
  }
  for (const k of ['gap', 'every', 'break']) next[`${k}Max`] = Math.max(next[`${k}Min`], next[`${k}Max`]);
  settings = next;
  showSettings();
  send('patch', { settings });
}

// ---------- 불러오기와 내보내기 ----------
async function loadJobs(read) {
  let result;
  try { result = await read(); } catch (e) { result = { jobs: [], errors: [e.message] }; }
  if (result.errors.length) { $('errors').textContent = result.errors.join('\n'); return; }
  if (jobs.some((j) => !['done', 'skipped'].includes(j.status)) && !confirm('이 목록에 끝나지 않은 작업이 있습니다. 덮어쓸까요?\n(남겨 두려면 취소하고 "새 목록"을 만든 뒤 불러오세요.)')) return;
  if (await send('setJobs', { jobs: result.jobs })) $('text').value = '';
}

async function readFile(f) {
  const buffer = await f.arrayBuffer();
  if (/\.xlsx$/i.test(f.name)) return tableToJobs(await readXlsx(buffer));
  return buildJobs(decodeText(buffer));
}

// ---------- 목록 ----------
let naming;
function openNaming(cmd, value) {
  naming = cmd;
  $('listName').value = value;
  $('nameError').textContent = '';
  $('naming').showModal();
}
async function saveName(e) {
  e.preventDefault();
  if (await send(naming, { name: $('listName').value })) return $('naming').close();
  $('nameError').textContent = $('errors').textContent;
}
const currentName = () => lists.find((l) => l.id === listId)?.name ?? '';

function exportCsv() {
  const url = URL.createObjectURL(new Blob([resultCsv(jobs, LABEL)], { type: 'text/csv' }));
  node('a', { href: url, download: `burst-flow-${currentName().replace(/[\\/:*?"<>|]/g, '_')}-${today()}.csv` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// ---------- 작업 수정 ----------
let editing;
function openEdit(j) {
  editing = j.id;
  $('editPrompt').value = j.prompt; $('editFolder').value = j.folder; $('editName').value = j.name;
  $('editError').textContent = '';
  $('edit').showModal();
}
async function saveEdit(e) {
  e.preventDefault();
  const ok = await send('edit', { id: editing, prompt: $('editPrompt').value, folder: $('editFolder').value, name: $('editName').value });
  if (ok) return $('edit').close();
  $('editError').textContent = $('errors').textContent;
}

// ---------- 연결 점검 ----------
const onFlow = (out, fn) => async () => {
  try { $(out).textContent = await fn(await flowTab()); } catch (e) { $(out).textContent = e.message; }
};
const pick = (kind) => onFlow('checkResult', async (tab) => {
  $('checkResult').textContent = 'Flow 화면에서 해당 요소를 클릭하세요.';
  const sel = await call(tab, 'pick', { kind });
  if (!sel) return '지정하지 않았습니다.';
  await send('patch', { selectors: { ...selectors, [kind]: sel } });
  return '지정했습니다.';
});

// ---------- 초기화 ----------
function receive(s) {
  if (s.settings) settings = { ...DEFAULTS, ...s.settings };
  selectors = s.selectors ?? selectors;
  daily = s.daily ?? daily;
  options = s.options ?? options;
  lists = s.lists ?? lists;
  listId = s.listId ?? listId;
  if (s.settings || s.options) showSettings();
  if (s.jobs) { jobs = s.jobs; renderJobs(); } else render();
}

async function init() {
  await chrome.runtime.sendMessage({ cmd: 'patch' }); // 백그라운드를 깨워 저장된 상태를 정리하게 한다
  chrome.storage.onChanged.addListener((changes, area) => {
    const now = Object.fromEntries(Object.entries(changes).map(([k, c]) => [k, c.newValue]));
    if (area === 'local') receive(now);
    if (area === 'session' && now.run) { run = now.run; render(); }
  });
  run = (await chrome.storage.session.get('run')).run ?? {};
  showSettings();
  receive(await chrome.storage.local.get(null));

  $('load').onclick = () => loadJobs(() => buildJobs($('text').value));
  $('file').onchange = async (e) => {
    const [f] = e.target.files;
    if (f) await loadJobs(() => readFile(f));
    e.target.value = '';
  };
  $('settings').onchange = $('flow').onchange = readSettings;
  $('readOptions').onclick = onFlow('flowNote', async (tab) => {
    $('flowNote').textContent = 'Flow 설정 창을 읽는 중…';
    const { models, aspects, current: c } = await call(tab, 'readOptions');
    await send('patch', { options: { models, aspects } });
    return `모델 ${models.length}개를 읽었습니다. 현재 Flow: ${[c.model, c.resolution, c.aspect, c.count && `x${c.count}`].filter(Boolean).join(' · ')}`;
  });
  $('lists').onchange = () => send('switchList', { id: $('lists').value });
  $('newList').onclick = () => openNaming('newList', `목록 ${lists.length + 1}`);
  $('renameList').onclick = () => openNaming('renameList', currentName());
  $('deleteList').onclick = () => { if (confirm(`"${currentName()}" 목록을 지울까요? 저장된 이미지는 그대로 남습니다.`)) send('deleteList'); };
  $('naming').onsubmit = saveName;
  $('nameCancel').onclick = () => $('naming').close();
  $('start').onclick = () => send('start');
  $('stop').onclick = () => send('stop');
  $('export').onclick = exportCsv;
  $('retry').onclick = () => {
    const bad = jobs.filter((j) => ['failed', 'check', 'unsaved'].includes(j.status)).length;
    if (bad && confirm(`${bad}건을 새로 생성합니다. 이미 만들어진 이미지가 있으면 사용량이 중복될 수 있습니다. 계속할까요?`)) send('retryAll');
  };
  $('clear').onclick = () => { if (jobs.length && confirm('목록을 비울까요? 저장된 이미지는 그대로 남습니다.')) send('setJobs', { jobs: [] }); };
  $('edit').onsubmit = saveEdit;
  $('editCancel').onclick = () => $('edit').close();
  $('check').onclick = onFlow('checkResult', async (tab) => {
    const c = await call(tab, 'check', { selectors });
    assertReady(c);
    return `정상입니다. 입력창과 생성 버튼을 찾았고, 화면에 이미지 ${c.tiles.filter((t) => t.type === 'image').length}장이 있습니다.`;
  });
  $('pickEditor').onclick = pick('editor');
  $('pickSubmit').onclick = pick('submit');
  $('pickReset').onclick = onFlow('checkResult', async () => { await send('patch', { selectors: {} }); return '자동 찾기로 되돌렸습니다.'; });
  $('diagnose').onclick = onFlow('checkResult', async (tab) => {
    await navigator.clipboard.writeText(JSON.stringify(await call(tab, 'diagnose', { selectors }), null, 1));
    return '진단 정보를 복사했습니다.';
  });
}
init();
