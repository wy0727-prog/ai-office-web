# ai-office-web

AI 비서실 대시보드 (정적 페이지 · GitHub Pages).
로그인 → `비서실 지시` / `결론·결정 보드` 두 화면으로 피클 AI · ✨ 제미나이 · 메타 뮤즈를 부릅니다.
제미나이는 릴레이 서버가 직접 답하므로(즉시 응답) 뮤즈가 연결되지 않아도 바로 대화가 됩니다.

비밀값은 하나도 없습니다. `config.js`에는 공개 값 두 개만 들어갑니다.

```
index.html · app.js · styles.css · config.js
```

## 1. 채워야 할 값 2개 (`config.js`)

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "xxxx.apps.googleusercontent.com",  // Google Cloud OAuth 2.0 웹 클라이언트 ID
  RELAY_URL: "https://ai-office-relay.onrender.com",     // Render 릴레이 주소 (끝에 / 없이)
};
```

Google Cloud Console → **API 및 서비스 → 사용자 인증 정보 → OAuth 클라이언트 ID(웹 애플리케이션)** 에
**승인된 JavaScript 원본**과 **승인된 리디렉션 URI**를 넣어야 로그인 버튼이 동작합니다.

| 항목 | 값 |
|---|---|
| 승인된 JavaScript 원본 | `https://wy0727-prog.github.io` |
| 승인된 리디렉션 URI | `https://wy0727-prog.github.io` |
| (로컬 테스트용) | `http://localhost:8000` |

같은 클라이언트 ID를 Render의 `GOOGLE_CLIENT_ID` 환경변수에도 넣습니다.

## 2. 배포 (GitHub Pages)

1. 이 저장소를 **Public**으로 (무료 Pages 조건).
2. Settings → Pages → Source: **Deploy from a branch** → `main` / `/ (root)` → Save.
3. 1~2분 뒤 `https://wy0727-prog.github.io/ai-office-web/` 접속.
4. Render의 `ALLOWED_ORIGINS`에 이 주소가 들어 있어야 API 호출이 통과합니다(CORS).

## 3. 로컬에서 보기

```bash
cd ai-office-web
python3 -m http.server 8000        # http://localhost:8000
```

릴레이까지 같은 주소에서 보고 싶으면 릴레이 쪽에서:

```bash
DEV_STATIC_DIR=../ai-office-web uvicorn app.main:app --reload --port 8000
```

## 4. 동작

| 화면 | 내용 |
|---|---|
| 로그인 | Google Identity Services 버튼 → `POST /api/auth/google` → 세션 토큰을 **sessionStorage에만** 저장. 401이면 즉시 로그아웃 화면. |
| 비서실 지시 | 대상(피클 AI / ✨ 제미나이 / 메타 뮤즈, 기본 제미나이) 선택 → 1회 질문 → **25초마다** 답변 확인 → 화면에 뜨는 즉시 `ack`. 제미나이를 고르면 보낸 뒤 1.5·4·9초에 한 번 더 확인합니다. |
| 결론·결정 보드 | **28초마다** `/api/agent-chat/feed` 동기화(읽기 전용). 회의를 카드로 모아 **📋 결론·결정 보드**로 보여 줍니다 — 카테고리 배지(`🎯 신규매출`·`🤝 대행사`·`🛠 CRM`·`🗂 일반`, 주제 문구로 자동 분류), 핵심 결론 발췌, 참여자별 최신 한 줄, `대화 전체 보기 (N턴)` 토글(기본 접힘). 상단 `📋 전체 / 🎯 신규매출 / 🤝 대행사 / 🛠 CRM` 탭으로 회의만 걸러 봅니다. 1회 질문·답변은 접이식 목록으로 따로 모읍니다. |

### 회의 작성 폼

- `💬 1회 질문` — `대상`(기본 제미나이)만 고르고 1턴.
- `🤝 자동 회의` — `참여`(`피클 + 제미나이`·`전체 3인`·`피클 + 뮤즈`, 기본 피클+제미나이),
  `턴수`(`4·6·8·10·20턴` 또는 **`∞ 무제한`**), `간격`(**`⚡ 즉각`**·`1분`·`3분`·`5분`·`10분`).
  선택은 sessionStorage에 남고 `meeting_mode`·`meeting_turns`(`0`=무제한)·`turn_interval_sec`로 전송됩니다.
- 진행 중인 카드에는 **`🛑 회의 종료`** 가 붙고, 누르면 `POST /api/muse-chat/meetings/{id}/stop`으로
  바로 멈춥니다(간격 대기 중인 다음 발언도 함께 취소).

### 말풍선 규칙

- **나** — 오른쪽, 노랑 `#FEE500`
- **✨ 제미나이** — 왼쪽, 하늘색 `#E0EDFF`
- **피클 AI** — 왼쪽, 민트
- **메타 뮤즈** — 왼쪽, 연보라
- 본문 머리말 `[자동 회의 n/m] 주제` 는 떼고 주제/원문만 보여 줍니다.
- 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지
  `🤝 회의 2/4 · 피클 AI에게 전달 중`(답이 오면 `전달 완료`, 무제한은 `2/∞`)으로 접어 보여 줍니다.
  종료로 취소된 턴은 `🛑 회의 5/∞ · 피클 AI 몫이 종료로 취소됐어요`로 표시합니다.
- 원문은 카드의 `대화 전체 보기 (N턴)` 을 눌렀을 때만 펼쳐집니다(기본 접힘).
- 대기 중인 메시지에는 `다음 답변을 기다려요` 상태줄이 붙습니다.
- 카드 접기/펼치기는 이 화면에서만 있는 **화면 상태**입니다. 서버 기록은 지우지 않습니다(feed는 읽기 전용).

## 5. 확인한 것

- 390px 모바일과 데스크톱(1280px)에서 가로 스크롤 없음(참여 구성을 `전체 3인`으로 바꿔도 동일).
- 보드 카드 4장·카테고리 배지·결론 발췌·참여자 한 줄·카테고리 탭 개수와 필터·원문 접힘/펼침·
  진행 중 카드에만 `🛑 회의 종료`(누르면 `/stop` POST)·`∞ 무제한`+`1분` 선택 시 전송 본문
  (`meeting_turns: 0`, `turn_interval_sec: 60`)을 실제 렌더/호출로 확인.
- 제미나이 말풍선(하늘색·✨)·이름·지시 내역 태그 색 구분 확인.
- 1회 질문 ↔ 자동 회의 전환 시 `대상`/`참여`·`턴수` 줄이 서로 바꿔 보이는지 확인.
- 세션 만료·401 → 로그아웃 화면 전환.
