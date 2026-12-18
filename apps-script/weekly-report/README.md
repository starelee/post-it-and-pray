# 주간보고 자동화 — Apps Script

post-it-and-pray JSON + 구글 캘린더 + 팀룸 Pepper 결과 보고를 모아
구글 시트([주간보고](https://docs.google.com/spreadsheets/d/1m4WKoEiRx5p9mdTGlrps6P0d6NjQBXM7tppes_kUVDg/edit))에
매일 자동으로 쌓는 Apps Script. 코드는 여기(레포)에서 버전 관리하고, 실제 실행은 시트에
바인딩된 Apps Script 프로젝트에서 한다 — 이 폴더 자체가 배포되는 건 아니다.

## 배포 방법 (수동)

1. 시트 열기 → 확장 프로그램 → Apps Script.
2. 왼쪽 파일 목록에 이 폴더의 `.gs` 파일들을 이름 그대로 복사해 넣는다(`Code.gs` 기본 파일은
   지우거나 비워도 됨). `appsscript.json`은 프로젝트 설정의 "매니페스트 파일 표시"를 켜야 보인다.
3. 프로젝트 설정 → 스크립트 속성(Script Properties)에 아래 값을 넣는다. **코드·커밋·로그·보고
   어디에도 값 자체를 적지 않는다**:
   - `POSTIT_API_KEY` (필수)
   - `POSTIT_API_BASE` (선택, 기본 `https://post-it-and-pray.vercel.app`)
   - `POSTIT_PROJECT_ID` (선택, 기본 `main` = Pepper)
   - `SCHEDULE_CALENDAR_ID` (선택, 기본값이 이미 thisprizeis의 🌶Schedule 캘린더 id로 채워져 있음)
   - `TEAMROOM_API_BASE`, `TEAMROOM_API_KEY` — 팀룸 수집기는 아직 구현 전(아래 "남은 것" 참고)
4. 반드시 **selee818 계정으로 로그인한 상태에서** 스크립트를 승인(권한 허용)한다. `CalendarApp`은
   스크립트를 승인한 계정 권한으로 실행되므로, 다른 계정으로 승인하면 thisprizeis의 공유 캘린더를
   못 읽는다.
5. 처음 실행은 메뉴로: 시트를 새로고침하면 "주간보고 자동화" 메뉴가 생긴다 → `수집 - post-it`,
   `수집 - 캘린더`를 각각 한 번씩 수동 실행해보고 `원천_로그`/`수집로그` 탭에 결과가 쌓이는지 확인.
6. **시간 트리거는 여기서 걸지 않는다.** 브리핑 규칙대로 수동 1회 실행 결과를 보고하고 승인받은
   뒤에만 등록한다.

## 지금까지 구현된 것

- `Collector_Postit.gs`: Pepper 프로젝트의 today/waiting/someday/scheduled/archive 보드를 읽어
  하위항목 완료(완료시각 있으면 실측, 없으면 '완료로 처음 관측된 수집일'로 추정 + 근거 낮음 표시),
  카드 자체 완료, 대기/예정 스냅샷을 `원천_로그`에 소스키 upsert.
- `Collector_Calendar.gs`: thisprizeis의 🌶Schedule 캘린더에서 앞뒤 14일 일정을 읽어 제목만
  (설명은 절대 가져오지 않음) `원천_로그`에 이벤트ID+발생일 키로 upsert.
- `Masking.gs` / `SourceLog.gs`: 모든 수집기가 공통으로 거치는 마스킹 게이트. 원문을 그대로 쓰지
  않고 한 줄 요약만 쓰며, 요약에도 전화번호·계좌번호·주민번호·금액 패턴이 남아 있으면 그 행을
  격리하고 `수집로그`에 남긴다.
- `CollectLog.gs`: 실행마다 소스별 건수·실패 여부·사유·워터마크를 `수집로그`에 남김(실패를
  0건으로 위장하지 않음).

## 남은 것 (다음 단계)

- **팀룸 수집기**: 이 Claude Code 세션은 팀룸을 MCP 도구로 읽지만, Apps Script는 MCP를 호출할 수
  없다. 팀룸에 Apps Script가 `UrlFetchApp`으로 직접 부를 수 있는 **일반 REST API(베이스 URL +
  읽기 전용 Bearer 토큰)**가 따로 있는지 확인이 필요하다 — post-it-and-pray에 `/api/*`가 있는 것과
  같은 구조가 팀룸에도 있는지.
- 일일_업무로그로의 병합(소스 간 upsert/병합, waiting 이월 등)과 주간보고 렌더러는 아직 없음.
