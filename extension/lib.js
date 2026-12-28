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

/** 표를 작업 목록으로 바꾼다. 문제가 있으면 errors에 담는다. */
export function buildJobs(text) {
  const table = parseTable(text);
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
    const prompt = get('prompt').replace(/\s*[\r\n]+\s*/g, ' ');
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
