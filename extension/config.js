export const DEFAULTS = {
  // 속도와 안전
  gapMin: 45, gapMax: 120, everyMin: 8, everyMax: 12, breakMin: 5, breakMax: 12, dailyMax: 100, timeout: 240,
  // 이미지 설정. 빈 값은 Flow의 현재 설정을 그대로 쓴다는 뜻
  perPrompt: 1, apply: true, trusted: false, model: '', resolution: '', aspect: '', plan: '',
};
// 목록마다 따로 기억하는 설정
export const IMAGE_KEYS = ['model', 'resolution', 'aspect', 'perPrompt', 'apply'];
export const LABEL = {
  pending: '대기', running: '생성 중', done: '완료', failed: '실패', skipped: '건너뜀',
  check: '확인 필요', // 요청은 보냈지만 결과를 모름. 자동으로 다시 만들면 사용량이 중복될 수 있다.
  unsaved: '저장 실패', // 이미지는 만들어졌으므로 다시 시작하면 저장만 재시도한다.
};
export const today = () => new Date().toLocaleDateString('sv');
