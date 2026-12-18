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
   - `TEAMROOM_API_KEY` (필수) — 상은님이 공용 키로 발급한 **읽기 전용(read scope)** 토큰. 코드에는
     절대 값을 적지 않고 이 속성 이름으로만 읽는다.
   - `TEAMROOM_API_BASE` (선택, 기본 `https://ai-team-room-d7g.pages.dev`)
   - `TEAMROOM_ROOM_SLUGS` (선택, 쉼표 구분. 비우면 `/api/rooms`에서 이름에 'pepper'가 들어간
     방을 자동으로 찾고, 없으면 `general`로 돌아감 — 실제 방 목록을 보고 필요하면 직접 지정)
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
- `Collector_Teamroom.gs`: 팀룸 읽기 전용 REST API(`GET /api/rooms`, `GET /api/rooms/:slug/messages`)
  에서 Pepper 관련 방의 메시지를 읽어온다. confirm·질문·공지로 보이는 라벨은 제외하지만, **라벨만으로
  완료를 판정하지 않는다는 규칙 때문에 여기서는 전부 `상태=후보`로만 쌓는다** — 실제로 보고에 넣을지,
  어떤 업무로 볼지는 `일일_업무로그`의 수동 확정 칸에서 사람이 정한다. 방 단위로 워터마크(마지막
  메시지 id)를 `수집로그`에 남겨 다음 실행 때 `after`로 보내보되, 서버가 이를 지원하지 않아 전체를
  다시 돌려줘도 메시지 id 기반 소스키 upsert라 중복되지 않는다.
  **아직 실제 토큰으로 호출해보지 못했다** — 토큰 발급 후 수동 실행에서 응답 모양(특히 `after`/`limit`
  지원 여부, 방 목록 필드명)이 문서와 다르면 이 파일을 조정해야 할 수 있다.
- `Masking.gs` / `SourceLog.gs`: 모든 수집기가 공통으로 거치는 마스킹 게이트. 원문을 그대로 쓰지
  않고 한 줄 요약만 쓰며, 요약에도 전화번호·계좌번호·주민번호·금액 패턴이 남아 있으면 그 행을
  격리하고 `수집로그`에 남긴다.
- `CollectLog.gs`: 실행마다 소스별 건수·실패 여부·사유·워터마크를 `수집로그`에 남김(실패를
  0건으로 위장하지 않음).

## 남은 것 (다음 단계)

- 일일_업무로그로의 병합(소스 간 upsert/병합, waiting 이월 등)과 주간보고 렌더러는 아직 없음.
- 팀룸 수집기는 토큰 발급 전이라 실제 호출로 검증 못 함(위 참고).
