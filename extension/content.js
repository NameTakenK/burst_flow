// Flow 페이지 안에서 화면을 읽고 조작한다. 반복·대기·저장 판단은 panel.js가 한다.
// Flow 화면이 바뀌면 이 파일의 선택자를 고치면 된다.
(() => {
  if (globalThis.__burstFlow) return;
  globalThis.__burstFlow = true;

  const EDITORS = [
    'flow-rich-text-editor div.ProseMirror[contenteditable="true"]', // flow.google.com
    'div.ProseMirror[contenteditable="true"]',
    '[data-slate-editor="true"]', // 이전 labs.google 화면
    'textarea#PINHOLE_TEXT_AREA_ELEMENT_ID',
  ];
  const SUBMIT_ICONS = ['arrow_forward', 'arrow_upward', 'send'];
  const AGENT_ON = 'button.agent-mode-chip[aria-pressed="true"], flow-agent-mode-switch button[aria-pressed="true"]';
  const ALERTS = {
    blocked: /unusual activity|비정상적인 활동|비정상적인 트래픽|unusual traffic/gi,
    quota: /reached (your|the) (daily |usage |generation )?limit|daily limit|quota exceeded|not enough credits|out of credits|한도에 도달|한도를 초과|크레딧이 부족/gi,
    failed: /generation failed|failed to generate|something went wrong|couldn.t generate|violat\w+ (our|the) polic|might violate|생성하지 못했|생성할 수 없|생성에 실패|정책을 위반|정책에 위배|문제가 발생/gi,
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
  };
  const query = (sel) => { try { return [...document.querySelectorAll(sel)].filter(visible); } catch { return []; } };
  const textOf = (ed) => ('value' in ed ? ed.value : ed.innerText);
  const norm = (s) => s.replace(/[\s\u200b\ufeff]+/g, ' ').trim();

  function findEditor(custom) {
    if (custom) return query(custom)[0];
    for (const sel of EDITORS) { const found = query(sel); if (found.length) return found[0]; }
  }

  const hasSubmitIcon = (b) => [...b.querySelectorAll('mat-icon, i, span')].some((i) => SUBMIT_ICONS.includes(i.textContent.trim()));

  // 화면 전체가 아니라 입력창에서 가까운 순으로 찾아야 다른 화살표 버튼을 누르지 않는다.
  function findSubmit(editor, custom) {
    if (custom) return query(custom)[0];
    for (let box = editor?.parentElement, i = 0; box && i < 12; box = box.parentElement, i++) {
      const found = [...box.querySelectorAll('button')].filter((b) => visible(b) && hasSubmitIcon(b));
      if (found.length === 1) return found[0];
      if (found.length > 1) return undefined;
    }
  }
  const isDisabled = (b) => b.disabled || b.getAttribute('aria-disabled') === 'true';

  function imageKey(img) {
    if (img.dataset.mediaId) return img.dataset.mediaId;
    const u = new URL(img.currentSrc || img.src, location.href);
    return u.searchParams.get('name') || u.origin + u.pathname.replace(/=[^/=]*$/, '');
  }

  function images() {
    let list = [...document.querySelectorAll('flow-image-tile img, img[data-media-id]')];
    if (!list.length) list = [...document.querySelectorAll('img[src*="getMediaUrlRedirect"], img[src*="/asb/"]')];
    const out = new Map();
    for (const img of list) {
      if (img.closest('flow-video-tile, flow-rich-text-editor, flow-prompt-box')) continue;
      const src = img.currentSrc || img.src;
      if (/^https:/.test(src)) out.set(imageKey(img), src);
    }
    return [...out].map(([key, src]) => ({ key, src }));
  }

  function snapshot() {
    const text = document.body.innerText;
    const alerts = {};
    for (const [k, re] of Object.entries(ALERTS)) alerts[k] = (text.match(re) ?? []).length;
    return {
      images: images(),
      alerts,
      pending: document.querySelectorAll('flow-pending-tile').length,
      videos: document.querySelectorAll('flow-video-tile').length,
      captcha: query('iframe[src*="recaptcha"][src*="bframe"]').some((f) => f.getBoundingClientRect().height > 100),
      hidden: document.hidden,
    };
  }

  function check({ selectors }) {
    const editor = findEditor(selectors.editor);
    const submit = findSubmit(editor, selectors.submit);
    return {
      editor: !!editor, submit: !!submit, draft: editor ? norm(textOf(editor)) : '',
      agent: query(AGENT_ON).length > 0, path: location.pathname, ...snapshot(),
    };
  }

  async function setText(ed, text) {
    ed.focus();
    if ('value' in ed) {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(ed, text);
      ed.dispatchEvent(new InputEvent('input', { bubbles: true }));
      return;
    }
    const sel = getSelection();
    sel.selectAllChildren(ed);
    await sleep(100); // 편집기가 바뀐 선택 영역을 인식할 시간
    document.execCommand('delete');
    await sleep(100);
    document.execCommand('insertText', false, text);
  }

  async function submit({ prompt, selectors }) {
    const editor = findEditor(selectors.editor);
    if (!editor) throw new Error('프롬프트 입력창을 찾지 못했습니다.');
    if (query(AGENT_ON).length) throw new Error('에이전트 모드가 켜져 있습니다. 끄고 다시 시작해 주세요.');
    await setText(editor, prompt);
    let button;
    for (let i = 0; i < 25; i++) {
      await sleep(200);
      button = findSubmit(findEditor(selectors.editor), selectors.submit);
      if (button && !isDisabled(button)) break;
    }
    // 다른 내용으로 생성되면 크레딧만 낭비되므로 입력 결과를 확인한 뒤에만 누른다.
    if (norm(textOf(findEditor(selectors.editor))) !== norm(prompt)) throw new Error('프롬프트가 입력창에 그대로 들어가지 않았습니다.');
    if (!button) throw new Error('생성 버튼을 찾지 못했습니다.');
    if (isDisabled(button)) throw new Error('생성 버튼이 비활성 상태입니다.');
    const before = snapshot();
    button.click();
    return before;
  }

  /** 사용자가 직접 클릭한 요소의 선택자를 만든다. */
  function pick({ kind }) {
    return new Promise((resolve) => {
      const tip = document.createElement('div');
      tip.textContent = `${kind === 'editor' ? '프롬프트 입력창' : '생성 버튼'}을 클릭하세요 (Esc: 취소)`;
      tip.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483647;background:#111;color:#fff;padding:10px 16px;border-radius:8px;font:14px sans-serif;pointer-events:none';
      document.body.append(tip);
      const swallow = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };
      const down = ['pointerdown', 'mousedown', 'pointerup', 'mouseup'];
      const done = (v) => {
        tip.remove(); clearTimeout(timer);
        down.forEach((t) => removeEventListener(t, swallow, true));
        removeEventListener('click', onClick, true); removeEventListener('keydown', onKey, true);
        resolve(v);
      };
      const onClick = (e) => {
        swallow(e);
        const el = e.target.closest(kind === 'editor' ? '[contenteditable="true"], textarea' : 'button, [role="button"]');
        done(el ? cssPath(el) : null);
      };
      const onKey = (e) => { if (e.key === 'Escape') { swallow(e); done(null); } };
      const timer = setTimeout(() => done(null), 60000);
      down.forEach((t) => addEventListener(t, swallow, true));
      addEventListener('click', onClick, true); addEventListener('keydown', onKey, true);
    });
  }

  function cssPath(el) {
    const parts = [];
    for (; el && el !== document.body; el = el.parentElement) {
      const same = [...el.parentElement.children].filter((c) => c.tagName === el.tagName);
      parts.unshift(el.localName + (same.length > 1 ? `:nth-of-type(${same.indexOf(el) + 1})` : ''));
    }
    return ['body', ...parts].join(' > ');
  }

  /** 화면 구조가 바뀌었을 때 원인을 찾기 위한 정보. 프롬프트나 계정 정보는 넣지 않는다. */
  function diagnose({ selectors }) {
    const editor = findEditor(selectors.editor);
    const count = (list) => list.reduce((m, k) => ((m[k] = (m[k] ?? 0) + 1), m), {});
    const chain = [];
    for (let el = editor; el && chain.length < 12; el = el.parentElement) chain.push(`${el.localName}.${el.className}`.slice(0, 100));
    return {
      host: location.host,
      editorChain: chain,
      submitFound: !!findSubmit(editor, selectors.submit),
      icons: count(query('button').flatMap((b) => [...b.querySelectorAll('mat-icon, i')].map((i) => i.textContent.trim().slice(0, 30)))),
      flowTags: count([...document.querySelectorAll('*')].map((e) => e.localName).filter((t) => t.startsWith('flow-'))),
      images: count([...document.images].map((i) => {
        try { const u = new URL(i.src); return `${i.parentElement?.localName}|${u.host}|${u.pathname.split('/')[1]}|${i.dataset.mediaId ? 'id' : '-'}`; } catch { return 'none'; }
      })),
    };
  }

  const handlers = { check, snapshot, submit, pick, diagnose };
  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (!Object.hasOwn(handlers, msg?.burst)) return;
    (async () => handlers[msg.burst](msg))().then((value) => reply({ value }), (e) => reply({ error: e.message }));
    return true;
  });
})();
