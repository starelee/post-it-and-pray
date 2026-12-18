// 수동 실행용 메뉴. 시간 트리거는 여기서 자동으로 걸지 않는다 — 등록은 수동 1회 실행 결과를
// 보고하고 승인받은 뒤에 한다.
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
    .addToUi();
}
