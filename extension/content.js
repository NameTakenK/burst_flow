// Flow 페이지 안에서 화면을 읽고 조작한다. 반복·대기·저장 판단은 panel.js가 한다.
// Flow 화면이 바뀌면 이 파일의 선택자를 고치면 된다.
(() => {
  if (globalThis.__burstFlow && chrome.runtime?.id) return;
  globalThis.__burstFlow = true;

  const EDITORS = [
    'flow-rich-text-editor div.ProseMirror[contenteditable="true"]', // flow.google.com
    'div.ProseMirror[contenteditable="true"]',
    '[data-slate-editor="true"]', // 이전 labs.google 화면
    'textarea#PINHOLE_TEXT_AREA_ELEMENT_ID',
  ];
  const SUBMIT_ICONS = ['arrow_forward', 'arrow_upward', 'send'];
  const AGENT_ON = 'button.agent-mode-chip[aria-pressed="true"], flow-agent-mode-switch button[aria-pressed="true"]';
  const TRIGGER = 'button.settings-trigger-button';
  const PANE = 'flow-prompt-box-settings';
  const BLOCKED = /unusual activity|unusual traffic|비정상적인 활동|비정상 활동/gi;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (fn, ms = 4000) => {
    for (const end = Date.now() + ms; ;) {
      const v = fn();
      if (v || Date.now() > end) return v;
      await sleep(100);
    }
  };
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

  function imageKeys(img) {
    const u = new URL(img.currentSrc || img.src, location.href);
    const keys = [u.searchParams.get('name') || u.origin + u.pathname.replace(/=[^/=]*$/, '')];
    if (img.dataset.mediaId) keys.unshift(img.dataset.mediaId);
    return keys;
  }

  const TILES = 'flow-image-tile img, img[data-media-id], flow-error-tile, flow-pending-tile, flow-video-tile';

  /** 화면에 있는 타일을 보이는 순서(위→아래, 왼쪽→오른쪽)로 돌려준다. */
  function tiles() {
    const out = [];
    for (const el of document.querySelectorAll(TILES)) {
      if (el.parentElement.closest('flow-video-tile, flow-prompt-box')) continue;
      const box = (el.closest('flow-grid-tile-container, flow-image-tile') ?? el).getBoundingClientRect();
      const at = { top: Math.round(box.top), left: Math.round(box.left) };
      if (el.localName !== 'img') out.push({ ...at, type: el.localName.split('-')[1], text: norm((el.querySelector('.error-message-text') ?? el).textContent).slice(0, 200) });
      else if (/^https:/.test(el.currentSrc || el.src)) out.push({ ...at, type: 'image', keys: imageKeys(el), src: el.currentSrc || el.src });
    }
    return out.sort((a, b) => a.top - b.top || a.left - b.left);
  }

  // 최신 이미지는 목록 맨 위에 있고, 화면 밖 타일은 페이지에서 제거된다.
  function scrollToTop() {
    for (const v of document.querySelectorAll('cdk-virtual-scroll-viewport')) if (v.scrollTop) v.scrollTop = 0;
  }

  /** 목록 맨 앞 타일의 표시. 생성이 시작되면 새 타일이 앞에 끼어들어 값이 바뀐다. */
  function front() {
    const first = [...document.querySelectorAll('flow-grid-tile-container')].filter(visible)
      .map((el) => ({ el, box: el.getBoundingClientRect() }))
      .sort((a, b) => a.box.top - b.box.top || a.box.left - b.box.left)[0]?.el;
    const img = first?.querySelector('img');
    return img ? imageKeys(img)[0] : first?.querySelector('*')?.localName ?? '';
  }

  /** 생성 버튼의 화면 좌표. 다른 것에 가려져 있으면 누르지 않는다. */
  function target({ selectors }) {
    const button = findSubmit(findEditor(selectors.editor), selectors.submit);
    if (!button || isDisabled(button)) throw new Error('생성 버튼을 누를 수 없습니다.');
    button.scrollIntoView({ block: 'nearest' });
    const r = button.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (!button.contains(document.elementFromPoint(x, y))) throw new Error('생성 버튼이 다른 창에 가려져 있습니다.');
    return { x, y };
  }

  function snapshot({ top, selectors = {} } = {}) {
    if (top) scrollToTop();
    const editor = findEditor(selectors.editor);
    return {
      draft: editor ? norm(textOf(editor)) : '',
      front: front(),
      tiles: tiles(),
      notices: query('mat-snack-bar-container, [role="alert"]').map((e) => norm(e.innerText)).filter(Boolean),
      blocked: (document.body.innerText.match(BLOCKED) ?? []).length,
      captcha: query('iframe[src*="recaptcha"][src*="bframe"]').some((f) => f.getBoundingClientRect().height > 100),
      hidden: document.hidden,
      project: location.pathname.match(/\/project\/([^/]+)/)?.[1] ?? null,
    };
  }

  // ---------- 생성 설정 창 ----------
  // 클래스 이름이 다르면 입력창 근처에서 비율 아이콘(crop_…)이나 장수(x1~x4)가 적힌 버튼을 찾는다.
  function trigger() {
    const found = query(TRIGGER)[0];
    if (found) return found;
    const looksLike = (b) => visible(b) && (icons(b).some((i) => i.startsWith('crop_')) || /(^|\s)(x[1-4]|[1-4]x)(\s|$)/.test(b.innerText));
    for (let box = findEditor()?.parentElement, i = 0; box && i < 8; box = box.parentElement, i++) {
      const list = [...box.querySelectorAll('button')].filter(looksLike);
      if (list.length) return list.length === 1 ? list[0] : undefined;
    }
  }
  const pane = () => query(PANE)[0];
  const summary = () => (trigger() ? norm(trigger().innerText) : '');
  const inPane = (sel) => [...(pane()?.querySelectorAll(sel) ?? [])].filter(visible);

  /** 아이콘과 이모지, 설명 문구를 뺀 이름 */
  function label(el) {
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) {
      const n = walk.currentNode;
      const text = norm(n.data).replace(/^[^\p{L}\p{N}]+/u, '');
      if (text && !n.parentElement.closest('mat-icon, i')) return text;
    }
    return '';
  }
  const ratioOf = (el) => el?.textContent.match(/\d+:\d+/)?.[0] ?? '';
  const icons = (el) => [...el.querySelectorAll('mat-icon, i')].map((i) => i.textContent.trim());
  const radios = (test) => inPane('[role="radio"]').filter(test);
  const isOn = (el) => el?.getAttribute('aria-checked') === 'true';

  const RESOLUTION = (el) => /^\dk$/i.test(label(el));
  const COUNT = (el) => /^(x[1-4]|[1-4]x)$/i.test(label(el));
  const aspectButton = () => inPane('button.aspect-ratio-menu-trigger')[0];
  // 이름표는 언어마다 달라서 메뉴를 여는 버튼이라는 구조로 찾는다.
  const modelButton = () => inPane('button[aria-haspopup="menu"]').find((b) => b !== aspectButton() && !ratioOf(b));
  const menuItems = () => query('[role="menuitem"], [role="menuitemradio"]');

  async function openPane() {
    if (pane()) return;
    if (!trigger()) throw new Error('Flow의 생성 설정 버튼을 찾지 못했습니다.');
    trigger().click();
    if (!(await waitFor(pane))) throw new Error('Flow의 생성 설정 창이 열리지 않았습니다.');
    await waitFor(() => inPane('[role="radio"]').length);
  }

  async function dismiss(gone) {
    for (let i = 0; i < 3 && !gone(); i++) {
      const back = [...document.querySelectorAll('.cdk-overlay-backdrop')].at(-1);
      if (back && i < 2) back.click();
      else document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
      await waitFor(gone, 1000);
    }
    if (!gone()) throw new Error('Flow의 메뉴를 닫지 못했습니다.');
  }
  const closeMenu = () => dismiss(() => !menuItems().length);
  const closePane = () => dismiss(() => !pane());

  async function openMenu(button, what) {
    button.click();
    if (!(await waitFor(() => menuItems().length))) throw new Error(`Flow의 ${what} 목록이 열리지 않았습니다.`);
    await sleep(200);
    return menuItems();
  }

  async function chooseRadio(test, matches, what) {
    if (isOn(radios(test).find(matches))) return;
    const target = radios(test).find(matches);
    if (!target) throw new Error(`Flow 설정에서 ${what}을(를) 찾지 못했습니다.`);
    target.click();
    if (!(await waitFor(() => isOn(radios(test).find(matches))))) throw new Error(`Flow 설정이 ${what}(으)로 바뀌지 않았습니다.`);
  }

  async function chooseMenu(button, read, value, what) {
    if (!button()) throw new Error(`Flow 설정에서 ${what} 메뉴를 찾지 못했습니다.`);
    if (read(button()) === value) return;
    const found = (await openMenu(button(), what)).filter((i) => read(i) === value);
    if (found.length !== 1) { await closeMenu(); throw new Error(`Flow의 ${what} 목록에 "${value}"이(가) 없습니다. 목록을 다시 읽어 주세요.`); }
    found[0].click();
    await waitFor(() => !menuItems().length, 1500);
    if (menuItems().length) await closeMenu();
    if (!(await waitFor(() => button() && read(button()) === value))) throw new Error(`Flow의 ${what}이(가) "${value}"(으)로 바뀌지 않았습니다.`);
  }

  async function imageMode() {
    const mode = (name) => (el) => icons(el).includes(name);
    if (radios(mode('image')).length && radios(mode('videocam')).length) return chooseRadio(mode('image'), () => true, '이미지 모드');
    // 모드 선택이 없는 화면이면 요약 문구에 영상 길이나 해상도(720p, 8초)가 없는지 본다.
    if (icons(trigger()).includes('videocam') || /\d+p\b|\b\d+\s*(s|초)(\s|$)/.test(summary())) throw new Error('Flow가 동영상 모드입니다. 이미지 모드로 바꿔 주세요.');
  }

  const current = () => ({
    model: modelButton() ? label(modelButton()) : '',
    resolution: label(radios(RESOLUTION).find(isOn) ?? document.createElement('i')).toUpperCase(),
    aspect: ratioOf(aspectButton() ?? radios(ratioOf).find(isOn)),
    count: Number(label(radios(COUNT).find(isOn) ?? document.createElement('i')).replace(/\D/g, '')),
  });

  /** 계정에서 실제로 고를 수 있는 모델과 비율을 읽는다. 생성하지 않는다. */
  async function readOptions() {
    await leaveAgent();
    await openPane();
    try {
      await imageMode();
      const models = modelButton() ? (await openMenu(modelButton(), '모델')).map(label).filter(Boolean) : [];
      if (models.length) await closeMenu();
      let aspects = radios(ratioOf).map(ratioOf);
      if (aspectButton()) { aspects = (await openMenu(aspectButton(), '비율')).map(ratioOf).filter(Boolean); await closeMenu(); }
      return { models: [...new Set(models)], aspects: [...new Set(aspects)], current: current() };
    } finally { await closePane(); }
  }

  /** 빈 값은 Flow의 현재 설정을 그대로 둔다. 바꾼 뒤 다시 읽어 확인한다. */
  async function applySettings({ want }) {
    await leaveAgent();
    await openPane();
    try {
      await imageMode();
      if (want.model) await chooseMenu(modelButton, label, want.model, '모델');
      // 화질 선택은 일부 모델에만 있고, 모델을 바꾼 뒤에 나타난다.
      if (want.resolution) {
        const shown = await waitFor(() => radios(RESOLUTION).length, 1000);
        if (shown) await chooseRadio(RESOLUTION, (r) => label(r).toUpperCase() === want.resolution, want.resolution);
        else if (want.resolution !== '1K') throw new Error(`이 모델에는 ${want.resolution} 선택이 없습니다.`);
      }
      if (want.aspect) {
        if (aspectButton()) await chooseMenu(aspectButton, ratioOf, want.aspect, '비율');
        else await chooseRadio(ratioOf, (r) => ratioOf(r) === want.aspect, want.aspect);
      }
      await chooseRadio(COUNT, (r) => Number(label(r).replace(/\D/g, '')) === want.count, `${want.count}장`);
      const now = current();
      for (const k of ['model', 'aspect', 'count']) {
        if (want[k] && now[k] !== want[k]) throw new Error('Flow 설정이 선택한 값과 다릅니다. 다시 시작해 주세요.');
      }
      await closePane();
      return { ...now, summary: summary() };
    } finally { if (pane()) await closePane(); }
  }

  // ---------- 에이전트 모드 ----------
  const AGENT_BOX = 'flow-agent-panel, flow-creative-agent-prompt-box';
  const inAgentBox = (el) => !!el?.closest(AGENT_BOX) && !trigger();
  const PANEL_CLOSE = () => [...document.querySelectorAll('flow-agent-panel button')].find((b) => visible(b)
    && !b.closest('flow-creative-agent-prompt-box') && icons(b).some((i) => i === 'right_panel_close' || i === 'close'));
  const SWITCH_ON = 'flow-agent-mode-switch button[aria-pressed="true"], button.agent-mode-chip[aria-pressed="true"]';

  /** 에이전트 패널을 닫고 에이전트 스위치를 꺼서 일반 생성창으로 돌아간다. */
  async function leaveAgent() {
    const close = PANEL_CLOSE();
    if (close) {
      close.click();
      await waitFor(() => !PANEL_CLOSE());
    }
    // 스위치는 패널이 닫힌 뒤에야 나타난다.
    const on = await waitFor(() => query(SWITCH_ON)[0], close ? 2000 : 0);
    if (!on) return;
    on.click();
    await waitFor(() => !query(SWITCH_ON).length);
    await waitFor(trigger, 3000);
  }

  async function check({ selectors }) {
    await leaveAgent();
    const editor = findEditor(selectors.editor);
    const submit = findSubmit(editor, selectors.submit);
    return {
      editor: !!editor, submit: !!submit, draft: editor ? norm(textOf(editor)) : '',
      agent: query(AGENT_ON).length > 0 || inAgentBox(editor), summary: summary(), ...snapshot(),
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

  async function submit({ prompt, selectors, click = true }) {
    const editor = findEditor(selectors.editor);
    if (!editor) throw new Error('프롬프트 입력창을 찾지 못했습니다.');
    if (query(AGENT_ON).length || inAgentBox(editor)) throw new Error('에이전트 모드가 켜져 있습니다. 끄고 다시 시작해 주세요.');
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
    scrollToTop();
    await sleep(300);
    const before = snapshot();
    if (click) button.click();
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
    // 입력창 주변 버튼 (숨은 것 포함)
    let around = editor;
    for (let i = 0; i < 7 && around?.parentElement && around.parentElement !== document.body; i++) around = around.parentElement;
    const composerButtons = [...(around?.querySelectorAll('button') ?? [])].slice(0, 30).map((b) => ({
      class: String(b.className).replace(/\b(mat|mdc)-[\w-]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 80),
      label: (b.getAttribute('aria-label') ?? '').slice(0, 60),
      text: norm(b.textContent).slice(0, 60),
      visible: visible(b),
    }));
    const count = (list) => list.reduce((m, k) => ((m[k] = (m[k] ?? 0) + 1), m), {});
    const chain = [];
    for (let el = editor; el && chain.length < 12; el = el.parentElement) chain.push(`${el.localName}.${el.className}`.slice(0, 100));
    return {
      host: location.host,
      editorChain: chain,
      composerButtons,
      submitFound: !!findSubmit(editor, selectors.submit),
      settings: { trigger: !!trigger(), summary: summary(), open: !!pane() },
      icons: count(query('button').flatMap((b) => [...b.querySelectorAll('mat-icon, i')].map((i) => i.textContent.trim().slice(0, 30)))),
      flowTags: count([...document.querySelectorAll('*')].map((e) => e.localName).filter((t) => t.startsWith('flow-'))),
      images: count([...document.images].map((i) => {
        try { const u = new URL(i.src); return `${i.parentElement?.localName}|${u.host}|${u.pathname.split('/')[1]}|${i.dataset.mediaId ? 'id' : '-'}`; } catch { return 'none'; }
      })),
    };
  }

  const handlers = { check, snapshot, submit, target, pick, diagnose, readOptions, applySettings };
  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (!Object.hasOwn(handlers, msg?.burst)) return;
    (async () => handlers[msg.burst](msg))().then((value) => reply({ value }), (e) => reply({ error: e.message }));
    return true;
  });
})();
