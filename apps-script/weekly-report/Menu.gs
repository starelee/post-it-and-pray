// 수동 실행용 메뉴. 트리거 설치/제거도 메뉴에서 수동으로만 한다 — 코드를 올린다고 자동으로
// 걸리지 않는다(Triggers.gs 참고).
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('주간보고 자동화')
    .addItem('수집 - post-it', 'collectPostit')
    .addItem('수집 - 캘린더', 'collectCalendar')
    .addItem('수집 - 팀룸', 'collectTeamroom')
    .addSeparator()
    .addItem('병합 - 일일 업무로그', 'mergeToDailyLog')
    .addItem('렌더링 - 주간보고 갱신', 'renderWeeklyReport')
    .addSeparator()
    .addItem('정비 - 팀룸 워터마크 초기화(행 삭제 아님)', 'resetTeamroomWatermarks')
    .addItem('정비 - 캘린더 완료/예정 상태 재계산(행 삭제 아님)', 'fixCalendarPastFutureStatus')
    .addSeparator()
    .addItem('트리거 - 금요일 17:20 수집+병합 설치', 'installWeeklyCollectTrigger')
    .addItem('트리거 - 금요일 수집+병합 제거', 'removeWeeklyCollectTrigger')
    .addToUi();
}
