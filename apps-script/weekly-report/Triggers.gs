// 주간 수집+병합 자동 트리거. 금요일 17:20(스크립트 타임존 = Asia/Seoul, appsscript.json)에
// 수집 3종(post-it/캘린더/팀룸) → 병합까지만 자동으로 돌린다. renderWeeklyReport는 여기 절대
// 넣지 않는다 — 주간보고 탭에 상은님이 직접 쓴 이번 주 보고를 트리거가 덮어쓰면 안 되기
// 때문(README "배포 방법" 6번, 상은 요청 2026-12-18). 메뉴에서 직접 설치/제거할 수 있다.
function installWeeklyCollectTrigger() {
  removeWeeklyCollectTrigger(); // 같은 핸들러로 걸린 트리거가 있으면 먼저 전부 지운다(중복 방지) — 여러 번 실행해도 안전
  ScriptApp.newTrigger('runWeeklyCollectAndMerge')
    .timeBased()
    .onWeekDay(ScriptApp.WeekDay.FRIDAY)
    .atHour(17)
    .nearMinute(20)
    .create();
}

function removeWeeklyCollectTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'runWeeklyCollectAndMerge') {
      ScriptApp.deleteTrigger(t);
    }
  });
}

// 트리거가 실제로 부르는 함수 — 수집 3종 + 병합까지만. 렌더링은 절대 안 부른다.
function runWeeklyCollectAndMerge() {
  collectPostit();
  collectCalendar();
  collectTeamroom();
  mergeToDailyLog();
}
