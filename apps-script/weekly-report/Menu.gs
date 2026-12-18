// 수동 실행용 메뉴. 시간 트리거는 여기서 자동으로 걸지 않는다 — 등록은 수동 1회 실행 결과를
// 보고하고 승인받은 뒤에 한다.
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('주간보고 자동화')
    .addItem('수집 - post-it', 'collectPostit_')
    .addItem('수집 - 캘린더', 'collectCalendar_')
    .addItem('수집 - 팀룸', 'collectTeamroom_')
    .addToUi();
}
