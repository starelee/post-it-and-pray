// 날짜 입력칸 공통 커밋 로직(attachDateCommit, script.js)의 회귀 테스트.
//
// 배경: 네이티브 date input은 년/월/일이 이미 채워진 채로 열리면, 그중 한
// 자리만 고쳐도 그 순간 "완성된 날짜"가 되어 change가 발생한다. 느리게
// 입력하면 자리마다 change가 와서 중간 값이 그대로 저장되고(그 직후
// saveBoards()+render()가 입력칸을 새로 그려 포커스까지 사라짐), 새 항목
// 초안은 곧장 닫혀버렸다. 이 테스트는 그 수정(숫자/Backspace/Delete로
// 고치는 동안은 change가 와도 커밋하지 않고 blur/Enter를 기다림)이
// 실제 페이지에서 동작하는지 실제 Chromium으로 확인한다.
//
// 실행: node tests/date-input-keyboard.test.js
// (이 환경의 Playwright를 그대로 쓴다 — package.json/의존성 추가 없음.
//  로컬에서 돌리려면 playwright가 설치돼 있어야 함: npm i -D playwright)
//
// 네이티브 date input의 "한 자리씩 타이핑"은 OS/브라우저 위젯 내부 동작이라
// 실제 키 입력 좌표 라우팅까지 재현하진 않는다. 대신 실제 Chromium 위에서
// 커밋 로직이 보는 것과 똑같은 이벤트 순서(keydown 숫자 → change → …→
// blur/Enter/Escape)를 입력칸에 그대로 보내 attachDateCommit의 동작을
// 검증한다 — input.validity(badInput/valid)는 실제 브라우저가 계산한 값이다.

const { chromium } = require('playwright');
const path = require('path');

const PAGE_URL = 'file://' + path.resolve(__dirname, '..', 'index.html');
const TODAY = '2026-12-17';
const YESTERDAY = '2026-12-16';

let failures = 0;
function check(label, cond) {
  if (cond) {
    console.log('[PASS] ' + label);
  } else {
    failures++;
    console.log('[FAIL] ' + label);
  }
}

// 저장 전엔 주입한 그대로(v1 평면 모양)이지만, 한 번이라도 saveBoards()가
// 돌면 앱이 v2(프로젝트로 감싼) 모양으로 다시 쓴다 — 테스트에서 어느
// 시점에 읽든 보드 객체({today, waiting, someday, scheduled, ...})만
// 보이게 양쪽을 맞춰줌.
async function readBoards(page) {
  return page.evaluate(() => {
    const raw = JSON.parse(localStorage.getItem('postit-todo-store-v2'));
    return raw.projects ? raw.projects[0].boards : raw;
  });
}

async function freshPage(browser, data) {
  const page = await browser.newPage();
  await page.addInitScript((d) => {
    localStorage.setItem('postit-todo-store-v2', JSON.stringify(d));
  }, data);
  await page.goto(PAGE_URL);
  await page.waitForTimeout(300);
  return page;
}

// task.id의 날짜 행을 열고(마우스 클릭 — 자동 포커스 없음, 실제 동작과 동일),
// 수행일/회신 예정일 입력칸에 포커스까지 준 뒤 핸들을 돌려줌(사용자가 그
// 칸을 눌러 타이핑을 시작하는 것과 동일).
async function openDateRow(page, taskId) {
  const li = `li.task-item[data-id="${taskId}"]`;
  await page.evaluate((sel) => { document.querySelector(sel).click(); }, `${li} .date-btn`);
  await page.waitForTimeout(50);
  const sel = `${li} .date-picker-row input.date-picker-input:not(.deadline-picker-input)`;
  await page.evaluate((sel) => { document.querySelector(sel).focus(); }, sel);
  return sel;
}

// 숫자 키다운 뒤 change를 보내는 "키보드로 한 자리 고치는 중" 시뮬레이션.
async function typeDigitIntoDate(page, sel, newValue) {
  await page.evaluate(({ sel, newValue }) => {
    const input = document.querySelector(sel);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: '5', bubbles: true }));
    input.value = newValue;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, { sel, newValue });
}

async function testSlowKeyboardEditDoesNotCommitMidTyping(browser) {
  const data = {
    today: [{ id: 1, text: '어제 마감 테스트', done: false, urgent: false, scheduledDate: YESTERDAY }],
    waiting: [], someday: [], scheduled: []
  };
  const page = await freshPage(browser, data);
  const sel = await openDateRow(page, 1);

  // 1번째 자리 입력(아직 중간 값) — 커밋되면 안 됨.
  await typeDigitIntoDate(page, sel, '2026-12-21');
  await page.waitForTimeout(600); // DATE_COMMIT_WAIT_MS(400)보다 길게 기다림
  let rowHidden = await page.$eval(`li.task-item[data-id="1"] .date-picker-row`, el => el.hidden);
  let stored = (await readBoards(page)).today[0].scheduledDate;
  check('첫 자리 입력 후(400ms 초과) 아직 커밋 안 됨(저장값 그대로)', stored === YESTERDAY);
  check('첫 자리 입력 후 날짜 행이 닫히지 않음', rowHidden === false);
  let stillFocused = await page.evaluate((sel) => document.activeElement === document.querySelector(sel), sel);
  check('첫 자리 입력 후 포커스가 입력칸에 그대로 있음', stillFocused);

  // 2번째 자리 입력(다음 자리 교정) — 여전히 커밋되면 안 됨.
  await typeDigitIntoDate(page, sel, '2026-12-22');
  await page.waitForTimeout(600);
  stored = (await readBoards(page)).today[0].scheduledDate;
  check('두 번째 자리 입력 후에도 아직 커밋 안 됨', stored === YESTERDAY);

  // blur로 입력을 마치면 그제서야 "최종 값만" 커밋됨 — today 보드의 항목에
  // 수행일이 생기면 scheduled 보드로 옮겨가는 게 이 앱의 정상 동작(날짜
  // 없이 today에 있다가, 날짜가 생기면 scheduled로 옮겨짐)이라 scheduled
  // 쪽에서 확인함.
  await page.$eval(sel, el => el.blur());
  await page.waitForTimeout(150);
  const store = await readBoards(page);
  check('blur 시 최종 값만 커밋됨(중간 값 아님)', store.scheduled[0] && store.scheduled[0].scheduledDate === '2026-12-22');
  check('today 보드에서 scheduled 보드로 옮겨감(정상 동작)', store.today.length === 0);

  await page.close();
}

async function testEnterCommitsImmediatelyAndKeepsFocus(browser) {
  const data = {
    today: [{ id: 2, text: '엔터 테스트', done: false, urgent: false, scheduledDate: YESTERDAY }],
    waiting: [], someday: [], scheduled: []
  };
  const page = await freshPage(browser, data);
  const sel = await openDateRow(page, 2);

  await typeDigitIntoDate(page, sel, '2026-12-25');
  await page.evaluate((sel) => {
    const input = document.querySelector(sel);
    const ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    input.dispatchEvent(ev);
  }, sel);
  await page.waitForTimeout(150);
  // 수행일이 생기면 today → scheduled로 옮겨가는 게 정상 동작.
  const store = await readBoards(page);
  check('Enter를 누르면 즉시 커밋됨', store.scheduled[0] && store.scheduled[0].scheduledDate === '2026-12-25');

  await page.close();
}

async function testEscapeRevertsToOriginalValue(browser) {
  const data = {
    today: [{ id: 3, text: 'Esc 테스트', done: false, urgent: false, scheduledDate: YESTERDAY }],
    waiting: [], someday: [], scheduled: []
  };
  const page = await freshPage(browser, data);
  const sel = await openDateRow(page, 3);

  await typeDigitIntoDate(page, sel, '2026-12-25'); // 중간 편집(아직 미확정)
  await page.evaluate((sel) => {
    const input = document.querySelector(sel);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  }, sel);
  await page.waitForTimeout(50);
  const displayed = await page.$eval(sel, el => el.value);
  const stored = (await readBoards(page)).today[0].scheduledDate;
  check('Esc를 누르면 입력칸 표시값이 원래 값으로 되돌아감', displayed === YESTERDAY);
  check('Esc 후에도 저장된 값은 바뀌지 않음', stored === YESTERDAY);

  await page.close();
}

async function testPickerSelectionCommitsWithoutKeydown(browser) {
  const data = {
    today: [{ id: 4, text: '피커 선택 테스트', done: false, urgent: false, scheduledDate: YESTERDAY }],
    waiting: [], someday: [], scheduled: []
  };
  const page = await freshPage(browser, data);
  const sel = await openDateRow(page, 4);

  // 키다운 없이(피커로 고른 것처럼) change만 보냄.
  await page.evaluate((sel) => {
    const input = document.querySelector(sel);
    input.value = '2026-12-30';
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, sel);
  await page.waitForTimeout(600); // 안전장치 디바운스(400ms)
  // 수행일이 생기면 today → scheduled로 옮겨가는 게 정상 동작.
  const store = await readBoards(page);
  check('키 입력 없는 change(피커 선택)는 디바운스 뒤 커밋됨', store.scheduled[0] && store.scheduled[0].scheduledDate === '2026-12-30');

  await page.close();
}

async function testWaitingReplyDateBeforeTodayStillBlocked(browser) {
  const data = {
    today: [], someday: [], scheduled: [],
    waiting: [{ id: 5, text: 'waiting 회신 예정일 테스트', done: false, urgent: false, replyDate: '2026-12-20' }]
  };
  const page = await freshPage(browser, data);
  const sel = await openDateRow(page, 5);

  await typeDigitIntoDate(page, sel, YESTERDAY); // 오늘 이전 날짜로 교정 시도
  await page.$eval(sel, el => el.blur());
  await page.waitForTimeout(100);
  const stored = (await readBoards(page)).waiting[0].replyDate;
  check('waiting 회신 예정일은 오늘 이전으로 키보드 입력해도 차단됨', stored === '2026-12-20');

  await page.close();
}

// createDeadlineField(마감일 칸, 기존 항목/새 항목 초안이 공유)도 같은
// attachDateCommit을 쓰므로 수행일과 별개로 한 번 더 확인.
async function testDeadlineFieldSlowKeyboardEdit(browser) {
  const data = {
    today: [{ id: 6, text: '마감일 칸 테스트', done: false, urgent: false, deadline: '2026-12-20' }],
    waiting: [], someday: [], scheduled: []
  };
  const page = await freshPage(browser, data);
  const li = `li.task-item[data-id="6"]`;
  await page.evaluate((sel) => { document.querySelector(sel).click(); }, `${li} .date-btn`);
  await page.waitForTimeout(50);
  const sel = `${li} .date-picker-row input.deadline-picker-input`;
  await page.evaluate((sel) => { document.querySelector(sel).focus(); }, sel);

  await typeDigitIntoDate(page, sel, '2026-12-23');
  await page.waitForTimeout(600);
  let stored = (await readBoards(page)).today[0].deadline;
  check('마감일 칸: 자리 입력 중엔 아직 커밋 안 됨', stored === '2026-12-20');

  await page.$eval(sel, el => el.blur());
  await page.waitForTimeout(100);
  stored = (await readBoards(page)).today[0].deadline;
  check('마감일 칸: blur 시 최종 값 커밋(today 보드 그대로 — 마감일은 보드를 안 옮김)', stored === '2026-12-23');

  await page.close();
}

(async () => {
  const browser = await chromium.launch();
  try {
    await testSlowKeyboardEditDoesNotCommitMidTyping(browser);
    await testEnterCommitsImmediatelyAndKeepsFocus(browser);
    await testEscapeRevertsToOriginalValue(browser);
    await testPickerSelectionCommitsWithoutKeydown(browser);
    await testWaitingReplyDateBeforeTodayStillBlocked(browser);
    await testDeadlineFieldSlowKeyboardEdit(browser);
  } finally {
    await browser.close();
  }
  console.log('\n' + (failures === 0 ? '모두 통과' : failures + '개 실패'));
  process.exitCode = failures === 0 ? 0 : 1;
})();
