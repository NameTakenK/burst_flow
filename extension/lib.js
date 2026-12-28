// DOM이나 chrome API를 쓰지 않는 순수 함수 모음 (tests/lib.test.mjs로 검증)

const HEADERS = {
  order: ['순서', '번호', 'no', 'no.', 'order', '#'],
  prompt: ['프롬프트', 'prompt'],
  folder: ['폴더', '저장위치', '저장할위치', '위치', 'folder', 'path'],
  name: ['파일명', '파일이름', '이름', 'filename', 'name', 'file'],
};

/** CSV 또는 엑셀에서 복사한 탭 구분 텍스트를 2차원 배열로 바꾼다. */
export function parseTable(text) {
  text = text.replace(/^\uFEFF/, '');
  const delim = detectDelimiter(text);
  const rows = [];
  let row = [], cell = '', quoted = false;
  const endCell = () => { row.push(cell); cell = ''; };
  const endRow = () => { endCell(); if (row.some((c) => c.trim())) rows.push(row); row = []; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === delim) endCell();
    else if (c === '\n') endRow();
    else if (c !== '\r') cell += c;
  }
  if (quoted) throw new Error('닫히지 않은 큰따옴표(")가 있습니다.');
  endRow();
  return rows;
}

function detectDelimiter(text) {
  let quoted = false;
  for (const c of text) {
    if (c === '"') quoted = !quoted;
    else if (!quoted && c === '\t') return '\t';
    else if (!quoted && c === '\n') break;
  }
  return ',';
}

const oneLine = (s) => s.trim().replace(/\s*[\r\n]+\s*/g, ' ');
const clean = (s) => s.replace(/[\u0000-\u001f<>:"|?*\\/]/g, '_').trim().replace(/^\.+|[. ]+$/g, '');
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;
const safeSegment = (s) => { const c = clean(s).slice(0, 120).trim(); return RESERVED.test(c) ? `_${c}` : c; };

export function sanitizeName(s) {
  return safeSegment(s.trim().replace(/\.(png|jpe?g|webp)$/i, ''));
}

/** 다운로드 폴더 기준 상대 경로만 허용한다. */
export function sanitizeFolder(s) {
  s = s.trim();
  if (/^[a-z]:/i.test(s) || /^[\\/~]/.test(s)) {
    throw new Error(`"${s}"은(는) 절대 경로입니다. 다운로드 폴더 아래의 폴더 이름만 쓸 수 있습니다.`);
  }
  const parts = s.split(/[\\/]+/).filter((p) => p && p !== '.');
  if (parts.includes('..')) throw new Error(`"${s}"에 ".."은 쓸 수 없습니다.`);
  return parts.map(safeSegment).filter(Boolean).join('/');
}

export const buildJobs = (text) => tableToJobs(parseTable(text));

/** 표를 작업 목록으로 바꾼다. 문제가 있으면 errors에 담는다. */
export function tableToJobs(table) {
  const errors = [];
  if (!table.length) return { jobs: [], errors: ['내용이 비어 있습니다.'] };

  const head = table[0].map((c) => c.trim().toLowerCase().replace(/\s+/g, ''));
  let col = {};
  for (const [key, names] of Object.entries(HEADERS)) col[key] = head.findIndex((h) => names.includes(h));
  const hasHeader = col.prompt >= 0;
  if (!hasHeader) col = { order: 0, prompt: 1, folder: 2, name: 3 };

  const seen = new Map();
  const jobs = [];
  table.slice(hasHeader ? 1 : 0).forEach((r, i) => {
    const line = `${i + 1}번째 작업`;
    const get = (k) => (col[k] >= 0 ? r[col[k]] ?? '' : '').trim();
    // 줄바꿈은 편집기에서 제출(Enter)로 처리될 수 있으므로 공백으로 바꾼다.
    const prompt = oneLine(get('prompt'));
    if (!prompt) return errors.push(`${line}: 프롬프트가 비어 있습니다.`);
    // 쉼표를 따옴표로 감싸지 않은 CSV는 열이 밀려 엉뚱한 프롬프트로 생성된다.
    if (r.length > table[0].length && r.slice(table[0].length).some((c) => c.trim())) {
      return errors.push(`${line}: 열이 너무 많습니다. 쉼표가 든 프롬프트는 큰따옴표로 감싸 주세요.`);
    }
    const orderText = get('order');
    const order = orderText === '' ? i + 1 : Number(orderText);
    if (!Number.isFinite(order)) return errors.push(`${line}: 순서 "${orderText}"이(가) 숫자가 아닙니다.`);
    let folder;
    try { folder = sanitizeFolder(get('folder')); } catch (e) { return errors.push(`${line}: ${e.message}`); }
    const name = sanitizeName(get('name')) || String(order).padStart(3, '0');
    const key = `${folder}/${name}`.toLowerCase();
    if (seen.has(key)) return errors.push(`${line}: 저장 이름 "${folder ? folder + '/' : ''}${name}"이(가) ${seen.get(key)}과 겹칩니다.`);
    seen.set(key, line);
    jobs.push({ order, prompt, folder, name, status: 'pending', note: '', images: [] });
  });
  if (!hasHeader && table[0].length < 2) errors.unshift('열이 1개뿐입니다. 순서, 프롬프트, 폴더, 파일명 순서로 넣거나 첫 줄에 제목을 적어 주세요.');
  jobs.sort((a, b) => a.order - b.order);
  return { jobs, errors };
}

/** 한국어 엑셀의 CSV는 UTF-8이 아니라 CP949인 경우가 많다. */
export function decodeText(buffer) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
  catch { return new TextDecoder('euc-kr').decode(buffer); }
}

/** 화면의 축소판 주소를 원본 크기 주소로 바꾼다. */
export function originalUrl(src) {
  const u = new URL(src);
  const isFlowMedia = u.hostname === 'flow.google.com' && u.pathname.startsWith('/asb/');
  if (u.hostname.endsWith('.googleusercontent.com') || isFlowMedia) {
    u.pathname = u.pathname.replace(/=[^/=]*$/, '') + '=s0';
  }
  if (u.pathname.endsWith('media.getMediaUrlRedirect')) u.searchParams.delete('mediaUrlType');
  return u.href;
}

export const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

export function targetPath(job, index, total, mime) {
  const suffix = total > 1 ? `_${index + 1}` : '';
  return `${job.folder ? job.folder + '/' : ''}${job.name}${suffix}.${EXT[mime] ?? 'png'}`;
}

export const between = (min, max, rnd = Math.random) => min + rnd() * Math.max(0, max - min);

/**
 * 다음 생성까지 쉴 시간(초).
 * 평소엔 min~max 사이, breakAt번째마다 긴 휴식, 직전에 실패가 이어졌으면 그만큼 배로 늘린다.
 */
export function nextWait({ gapMin, gapMax, breakMin, breakMax }, { sinceBreak, breakAt, failures }, rnd = Math.random) {
  if (sinceBreak >= breakAt) return { seconds: between(breakMin, breakMax, rnd) * 60, isBreak: true };
  return { seconds: between(gapMin, gapMax, rnd) * 2 ** Math.min(failures, 3), isBreak: false };
}

/** 예상 소요 시간(초). 한 건 생성에 30초가 걸린다고 가정한다. */
export function estimateSeconds(n, s) {
  if (n <= 0) return 0;
  const breaks = Math.floor((n - 1) / ((s.everyMin + s.everyMax) / 2));
  return n * 30 + (n - 1 - breaks) * (s.gapMin + s.gapMax) / 2 + breaks * (s.breakMin + s.breakMax) * 30;
}

/**
 * 화면의 타일(위치순, Flow는 최신이 맨 앞)에서 이번에 생긴 것만 고른다.
 * 이미 본 이미지보다 앞에 있는 타일만 인정하므로, 스크롤로 나타난 예전 이미지는 섞이지 않는다.
 * 본 적 있는 이미지가 하나도 안 보이면(lost) 화면이 맨 위가 아니라는 뜻이라 판단을 미룬다.
 */
export function readTiles(tiles, seen) {
  const isSeen = (t) => t.type === 'image' && t.keys.some((k) => seen.has(k));
  const edge = tiles.findIndex(isSeen);
  const front = edge < 0 ? tiles : tiles.slice(0, edge);
  const of = (type) => front.filter((t) => t.type === type);
  return {
    lost: seen.size > 0 && edge < 0,
    fresh: of('image'),
    errors: of('error').map((t) => t.text),
    pending: of('pending').length,
    videos: of('video').length,
  };
}

const NOTICES = [
  ['blocked', /unusual activity|unusual traffic|비정상적인|비정상 활동/i],
  ['busy', /too quickly|too many requests|너무 빠르|너무 빨리|요청이 너무 많/i],
  ['quota', /reached (your|the) .*limit|daily limit|quota|(not enough|out of) credits|한도에 도달|한도를 초과|크레딧이 부족/i],
];
/** 새로 나타난 안내 문구의 종류. 모르는 문구는 failed로 본다. */
export function classify(texts) {
  for (const [kind, re] of NOTICES) if (texts.some((t) => re.test(t))) return kind;
  return 'failed';
}

/** before에 없던 문구만 남긴다 (같은 문구가 여러 번 있으면 개수로 비교). */
export function added(before, now) {
  const rest = [...before];
  return now.filter((t) => { const i = rest.indexOf(t); if (i >= 0) rest.splice(i, 1); return i < 0; });
}

// Flow 도움말 기준 하루 이미지 한도. 바뀔 수 있으며, 표에 없는 조합은 제한하지 않는다.
const QUOTA = {
  pro: { 'Nano Banana 3|1K': 150, 'Nano Banana 3|2K': 75 },
  ultra: { 'Nano Banana 3|1K': 600, 'Nano Banana 3|2K': 300 },
};
export const quotaKey = ({ model, resolution }) => `${model}|${resolution}`;
export const quotaFor = (plan, applied) => QUOTA[plan]?.[quotaKey(applied)] ?? Infinity;

/** 경고 후 재시작을 막을 시간(ms). 하루 안에 다시 경고를 받으면 24시간. */
export const cooldownMs = (lastBlockedAt, now) => (lastBlockedAt && now - lastBlockedAt < 864e5 ? 864e5 : 18e5);

/** 패널에서 고친 내용을 검사해 저장할 값으로 바꾼다. */
export function checkEdit({ prompt, folder, name }, others) {
  const next = { prompt: oneLine(prompt), folder: sanitizeFolder(folder), name: sanitizeName(name) };
  if (!next.prompt) throw new Error('프롬프트가 비어 있습니다.');
  if (!next.name) throw new Error('파일명이 비어 있습니다.');
  const key = (j) => `${j.folder}/${j.name}`.toLowerCase();
  if (others.some((j) => key(j) === key(next))) throw new Error('같은 저장 이름을 쓰는 작업이 있습니다.');
  return next;
}

/** 결과표. 앞 네 열은 입력 형식과 같아 그대로 다시 불러올 수 있다. BOM은 엑셀에서 한글이 깨지지 않게 한다. */
export function resultCsv(jobs, labels) {
  const cell = (v) => (/[",\r\n\t]/.test(v) ? `"${String(v).replaceAll('"', '""')}"` : String(v));
  const rows = jobs.map((j) => [j.order, j.prompt, j.folder, j.name, labels[j.status], j.note, j.images.map((i) => i.file).filter(Boolean).join('\n')]);
  return '\uFEFF' + [['순서', '프롬프트', '폴더', '파일명', '상태', '비고', '저장된 파일'], ...rows].map((r) => r.map(cell).join(',')).join('\r\n');
}
