// 스크립트 속성(Script Properties)에서만 읽음 — 코드에 키를 적지 않는다.
// 필수: POSTIT_API_KEY
// 선택: POSTIT_API_BASE(기본 https://post-it-and-pray.vercel.app), POSTIT_PROJECT_ID(기본 main),
//       SCHEDULE_CALENDAR_ID(기본 thisprizeis의 🌶Schedule 캘린더 id), TEAMROOM_API_BASE, TEAMROOM_API_KEY
function getConfig_() {
  var props = PropertiesService.getScriptProperties();
  return {
    postitApiBase: props.getProperty('POSTIT_API_BASE') || 'https://post-it-and-pray.vercel.app',
    postitApiKey: props.getProperty('POSTIT_API_KEY'),
    postitProjectId: props.getProperty('POSTIT_PROJECT_ID') || 'main',
    scheduleCalendarId: props.getProperty('SCHEDULE_CALENDAR_ID') || 't9jsrlsv16ic7rqsconell19i4@group.calendar.google.com',
    teamroomApiBase: props.getProperty('TEAMROOM_API_BASE') || 'https://ai-team-room-d7g.pages.dev',
    teamroomApiKey: props.getProperty('TEAMROOM_API_KEY')
  };
}

var SHEET_NAMES = {
  WEEKLY: '주간보고',
  SOURCE_LOG: '원천_로그',
  DAILY_LOG: '일일_업무로그',
  COLLECT_LOG: '수집로그',
  POSTIAN: 'Postian_입력'
};

var CATEGORY_ORDER = ['[홍보]', '[홈페이지]', '[디자인]', '[기타]'];

// 고정 4개 카테고리에 속하지 않는 "맨 아래로 몰아두는" 칸 — 키워드로 분류가 불확실하거나
// (guessCategory_가 못 맞춘 경우) 이번주 활동 없는 오래된 열린 카드(Collector_Postit.gs의
// 카테고리후보='분류 필요')를 여기로 보낸다. CATEGORY_ORDER에는 넣지 않는다 — 4개 고정 순서는
// 그대로 두고, 렌더링 때 그 뒤에 비어있지 않을 때만 추가로 붙인다(MergeLog.gs/Render.gs 참고).
var UNSORTED_CATEGORY_ = '[분류 필요]';
