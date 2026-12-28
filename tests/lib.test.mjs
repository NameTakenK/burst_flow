import test from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../extension/lib.js';

test('CSV: 헤더, 따옴표, 줄바꿈, 순서 정렬', () => {
  const { jobs, errors } = L.buildJobs('\uFEFF순서,프롬프트,폴더,파일명\r\n2,"a, ""b""\nc",x\\y,two.png\r\n1,hi,,\r\n');
  assert.deepEqual(errors, []);
  assert.deepEqual(jobs.map((j) => [j.order, j.prompt, j.folder, j.name]), [[1, 'hi', '', '001'], [2, 'a, "b" c', 'x/y', 'two']]);
});
test('엑셀 붙여넣기: 탭 구분, 헤더 없음, 열 순서 변경', () => {
  assert.equal(L.buildJobs('1\ta, b\tf\tn').jobs[0].prompt, 'a, b');
  const j = L.buildJobs('파일 이름\tPrompt\nn\tp').jobs[0];
  assert.deepEqual([j.name, j.prompt, j.order], ['n', 'p', 1]);
});
test('잘못된 입력은 오류로 알린다', () => {
  const bad = (t) => L.buildJobs(t).errors.length > 0;
  for (const t of ['', '1,,f,n', 'x,p,f,n', '1,p,D:\\a,n', '1,p,/a,n', '1,p,../a,n', '1,p,f,n\n2,q,f,N.png',
    '순서,프롬프트,폴더,파일명\n1,a red apple, soft light,f,n', 'only prompt']) assert.ok(bad(t), t);
  assert.throws(() => L.buildJobs('1,"p'));
});
test('파일명 정리', () => {
  assert.equal(L.sanitizeName('a:b?.JPG'), 'a_b_');
  assert.equal(L.sanitizeName('CON'), '_CON');
  assert.equal(L.sanitizeName('v1.2'), 'v1.2');
});
test('CP949 CSV 읽기', () => {
  assert.equal(L.decodeText(new Uint8Array([0xc7, 0xd1, 0xb1, 0xdb])), '한글');
  assert.equal(L.decodeText(new TextEncoder().encode('한글')), '한글');
});
test('원본 크기 주소', () => {
  assert.equal(L.originalUrl('https://lh3.googleusercontent.com/asb/T-1=s512-rw'), 'https://lh3.googleusercontent.com/asb/T-1=s0');
  assert.equal(L.originalUrl('https://flow.google.com/asb/T'), 'https://flow.google.com/asb/T=s0');
  assert.equal(L.originalUrl('https://labs.google/fx/api/trpc/media.getMediaUrlRedirect?name=u&mediaUrlType=X'), 'https://labs.google/fx/api/trpc/media.getMediaUrlRedirect?name=u');
});
test('저장 경로', () => {
  assert.equal(L.targetPath({ folder: 'f', name: 'n' }, 0, 1, 'image/jpeg'), 'f/n.jpg');
  assert.equal(L.targetPath({ folder: '', name: 'n' }, 1, 2), 'n_2.png');
});
test('간격: 범위, 긴 휴식, 실패 시 증가', () => {
  const s = { gapMin: 10, gapMax: 20, breakMin: 5, breakMax: 6 };
  const p = { sinceBreak: 0, breakAt: 3, failures: 0 };
  for (let i = 0; i < 500; i++) { const w = L.nextWait(s, p).seconds; assert.ok(w >= 10 && w <= 20); }
  assert.deepEqual(L.nextWait(s, { ...p, sinceBreak: 3 }, () => 0), { seconds: 300, isBreak: true });
  assert.equal(L.nextWait(s, { ...p, failures: 2 }, () => 0).seconds, 40);
});
test('새 이미지 판별: 스크롤로 나타난 예전 이미지는 제외', () => {
  const im = (...keys) => ({ type: 'image', keys });
  const seen = new Set(['a', 'b']);
  const names = (r) => r.fresh.map((t) => t.keys[0]);
  assert.deepEqual(names(L.readTiles([im('new'), im('a'), im('b'), im('older')], seen)), ['new']);
  assert.equal(L.readTiles([im('x'), im('y')], seen).lost, true);
  assert.deepEqual(L.readTiles([im('n')], new Set()), { lost: false, fresh: [im('n')], errors: [], pending: 0, videos: 0 });
  // 나중에 식별자가 붙어도 주소로 알아본다
  assert.deepEqual(names(L.readTiles([im('id', 'a')], seen)), []);
  const r = L.readTiles([{ type: 'pending' }, { type: 'error', text: 'e' }, im('a'), { type: 'error', text: 'old' }], seen);
  assert.deepEqual([r.pending, r.errors], [1, ['e']]);
});
test('안내 문구 분류와 새 문구 비교', () => {
  assert.equal(L.classify(['x', 'We noticed some unusual activity']), 'blocked');
  assert.equal(L.classify(["You're requesting generations too quickly"]), 'busy');
  assert.equal(L.classify(["You've reached your daily limit"]), 'quota');
  assert.equal(L.classify(['Sorry, this image failed to generate.']), 'failed');
  assert.deepEqual(L.added(['e'], ['e', 'e', 'f']), ['e', 'f']);
});
test('하루 한도와 경고 후 잠금', () => {
  assert.equal(L.quotaFor('pro', { model: 'Nano Banana 3', resolution: '2K' }), 75);
  assert.equal(L.quotaFor('', { model: 'Nano Banana 3', resolution: '2K' }), Infinity);
  assert.equal(L.quotaFor('pro', { model: 'Nano Banana 2.1', resolution: '' }), Infinity);
  assert.equal(L.cooldownMs(0, 1e12), 30 * 60e3);
  assert.equal(L.cooldownMs(1e12 - 3600e3, 1e12), 24 * 3600e3);
});
test('작업 수정 검사', () => {
  const others = [{ folder: 'f', name: 'A' }];
  assert.deepEqual(L.checkEdit({ prompt: ' a\nb ', folder: 'x\\y', name: 'n.png' }, others), { prompt: 'a b', folder: 'x/y', name: 'n' });
  for (const bad of [{ prompt: '', folder: '', name: 'n' }, { prompt: 'p', folder: '', name: ' ' }, { prompt: 'p', folder: 'C:\\', name: 'n' }, { prompt: 'p', folder: 'F', name: 'a' }]) {
    assert.throws(() => L.checkEdit(bad, others));
  }
});
test('결과표는 그대로 다시 불러올 수 있다', () => {
  const { jobs } = L.buildJobs('1,"a, ""b""",f,n\n2,c,,m');
  jobs[0].images = [{ file: 'C:\\d\\n_1.png' }, { file: 'C:\\d\\n_2.png' }];
  const again = L.buildJobs(L.resultCsv(jobs, { pending: '대기' }));
  assert.deepEqual(again.errors, []);
  assert.deepEqual(again.jobs.map((j) => [j.order, j.prompt, j.folder, j.name]), jobs.map((j) => [j.order, j.prompt, j.folder, j.name]));
});
