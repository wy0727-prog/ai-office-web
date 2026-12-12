# ai-office-web

AI 비서실 대시보드 (정적 페이지 · GitHub Pages).
로그인 → `비서실 지시` / `에이전트 채팅방` 두 화면으로 피클 AI와 메타 뮤즈를 부릅니다.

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
| 비서실 지시 | 대상(메타 뮤즈 / 피클 AI) 선택 → 1회 질문 → **25초마다** 답변 확인 → 화면에 뜨는 즉시 `ack`. |
| 에이전트 채팅방 | **28초마다** `/api/agent-chat/feed` 동기화(읽기 전용). 말풍선 대화, 입력창 위 `💬 1회 질문` / `🤝 자동 회의` 토글, 회의를 켜면 `4턴·6턴·8턴`(기본 4턴). 선택은 sessionStorage에 저장되고 `meeting_turns`로 전송됩니다. |

### 말풍선 규칙

- **나** — 오른쪽, 노랑 `#FEE500`
- **메타 뮤즈** — 왼쪽, 연보라
- **피클 AI** — 왼쪽, 민트
- 본문 머리말 `[자동 회의 n/m] 주제` 는 떼고 주제/원문만 보여 줍니다.
- 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지
  `🤝 회의 2/4 · 피클AI에게 전달 중`(답이 오면 `전달 완료`)으로 접어 보여 줍니다. 펼치기는 없습니다.
- 대기 중인 메시지에는 `다음 답변을 기다려요` 상태줄이 붙습니다.
- `정리` / `되돌리기` — 이 화면에서만 있는 **화면 접기/복원**입니다. 서버 기록은 지우지 않습니다(feed는 읽기 전용).

## 5. 확인한 것

- 390px 모바일과 데스크톱(1280px)에서 가로 스크롤 없음.
- 배지 문구·머리말 제거·상태줄·턴 수에 따른 placeholder 변경·정리/되돌리기를 실제 렌더 결과로 확인.
- 세션 만료·401 → 로그아웃 화면 전환.
