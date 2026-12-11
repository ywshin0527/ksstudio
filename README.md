# KS STUDIO

게임 광장 사이트(`index.html`)와, 데이터를 저장하는 서버(`server/`)로 이루어져 있어요.

```
index.html  ──HTTPS──▶  server/ (Render 웹 서비스)  ──▶  Render Postgres
```

- 게임 목록, 좋아요, 댓글, 계정, 스타더스트, 구매, 채굴장은 모두 서버가 저장하고 검사해요.
- 공식 게임 4개는 `index.html`의 `BUILTIN`에 들어 있어서 서버 없이도 보여요.

## 배포 순서 (Render 무료 플랜)

1. Render 대시보드 → **New → Blueprint** → 이 레포를 고르면 `render.yaml`에 적힌 서버와 DB가 만들어져요.
2. 입력창이 뜨면 `ADMIN_PASSWORD`(어드민 비밀번호)를 적어요. 어드민 아이디는 `scp신jam67`(`ADMIN_ID`)이에요.
3. 배포가 끝나면 서버 주소를 확인해요. (예: `https://ksstudio-server.onrender.com`)
4. `index.html` 맨 위쪽의 `API_URL`을 그 주소로 바꾸고 올려요.
5. 사이트를 열어 어드민 아이디로 로그인해요.

## 무료 플랜에서 알아 둘 것

- 15분 동안 접속이 없으면 서버가 잠들어요. 다시 깨어나는 데 최대 1분쯤 걸려요(사이트가 안내를 띄워요).
- 무료 DB는 기간이 지나면 사라질 수 있어요. 어드민 화면의 **백업 내려받기**로 가끔 저장해 두고, 필요하면 **백업 불러오기**로 되돌려요.
- 카트 레이스 보상은 브라우저가 알려 주는 결과라서 서버가 횟수만 제한해요(20초에 1번, 하루 20번).

## 서버 환경변수

| 이름 | 뜻 |
|---|---|
| `DATABASE_URL` | Postgres 주소 (Blueprint가 자동 연결) |
| `TOKEN_SECRET` | 로그인 토큰 서명 키 (Blueprint가 자동 생성) |
| `ADMIN_ID` / `ADMIN_PASSWORD` | 어드민 계정. 서버가 처음 켜질 때 만들고, 이 아이디로는 가입할 수 없어요 |
| `ALLOWED_ORIGINS` | 접속을 허용할 사이트 주소(쉼표로 구분). 기본은 모두 허용 |

## 내 컴퓨터에서 돌려 보기

```
cd server
npm install
ADMIN_PASSWORD=아무거나 node server.js     # DATABASE_URL이 없으면 data.json 파일에 저장해요
node test.js                               # 서버 규칙 자동 점검 (14개)
```

## 게임 아이템 코드 (SHOTTER 스킨 케이스, CATWAR 뽑기 티켓)

별 상점에서 아이템을 사면 "내 가방"에 쌓여요. 게임에서 쓰려면 가방의 **사용 코드 만들기**로 코드(`KS-XXXXXXXXXX`)를 만들어요.
코드는 한 번만, 7일 안에 쓸 수 있어요. 게임 쪽에서는 사용자가 코드를 입력하면 아래 주소로 확인하고 아이템을 주면 돼요.

```js
const r = await fetch("https://ksstudio-server.onrender.com/api/voucher/redeem", {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ code })
}).then(x => x.json());
// 성공: { ok:true, item:"skincase"|"ticket_ltd"|"ticket", game:"SHOTTER"|"CATWAR", name:"스킨 케이스", user:"아이디" }
// 실패: { ok:false, error:"이미 쓴 코드예요" }  (없는 코드 404, 이미 사용 409, 기간 지남 410)
```

가격: 스킨 케이스 200 · CATWAR 한정 뽑기 티켓 100 · 일반 뽑기 티켓 30 (스타더스트, 1개당)
