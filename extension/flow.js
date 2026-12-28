// Flow 탭을 찾고 content.js와 통신한다. 패널과 백그라운드가 함께 쓴다.
const FLOW_URLS = ['https://flow.google.com/*', 'https://flow.google/*', 'https://labs.google/*'];

/** 실행 전체를 멈춰야 하는 상황 */
export class Halt extends Error {}

export async function flowTab() {
  const tabs = await chrome.tabs.query({ url: FLOW_URLS });
  const tab = tabs.sort((a, b) => b.active - a.active || (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))[0];
  if (!tab) throw new Halt('Flow 탭을 찾지 못했습니다. Flow 프로젝트를 먼저 열어 주세요.');
  return tab.id;
}

export async function call(tabId, burst, args = {}) {
  let res;
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
    res = await chrome.tabs.sendMessage(tabId, { burst, ...args });
  } catch (e) { throw new Halt(`Flow 페이지와 연결이 끊겼습니다. (${e.message})`); }
  if (!res) throw new Halt('Flow 페이지가 응답하지 않습니다.');
  if (res.error) throw new Halt(res.error);
  return res.value;
}

export function assertReady(c) {
  if (!c.editor) throw new Halt('프롬프트 입력창을 찾지 못했습니다. Flow 프로젝트 안에 있는지 확인해 주세요.');
  if (!c.submit) throw new Halt('생성 버튼을 찾지 못했습니다. "연결 점검"에서 직접 지정해 주세요.');
  if (c.agent) throw new Halt('에이전트 모드에서 벗어나지 못했습니다. Flow에서 에이전트 패널을 닫고 에이전트를 끈 뒤 다시 시작해 주세요.');
  if (!c.project) throw new Halt('Flow 프로젝트를 열고 시작해 주세요.');
  if (c.captcha) throw new Halt('보안 확인(캡차)이 떠 있습니다. 직접 처리한 뒤 다시 시작해 주세요.');
}
