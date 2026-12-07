# Fn/c 메이트

형광현미경 사진(위상차 · DAPI · TRITC)으로 세포마다 핵/세포질 형광 비율(Fn/c)을 계산하고 엑셀로 내보내는 프로그램.
브라우저 안에서만 계산하므로 설치·인터넷이 필요 없고, 사진이 컴퓨터 밖으로 나가지 않는다.

## 내려받기

[Releases](https://github.com/sancarmine/fnc-mate/releases/latest)에서 받는다.

| 파일 | 설명 |
|---|---|
| `FncMate.exe` | 더블클릭 실행기(윈도우). 내장된 HTML을 `%TEMP%\FncMate\`에 풀고 Edge(없으면 Chrome) 앱 창으로 연다 |
| `FncMate.html` | 같은 프로그램을 한 파일로 만든 것. 맥·리눅스 포함 아무 브라우저로 바로 연다 |
| `FncMate-ReadMe.txt` | 사용자용 설명서 (저장소의 [`dist/읽어주세요.txt`](dist/읽어주세요.txt)와 같음. GitHub가 한글 파일 이름을 못 받아서 영문 이름으로 올림) |

> `FncMate.exe`는 코드 서명이 없어서 처음 실행할 때 "Windows의 PC 보호" 창이 뜰 수 있다. **추가 정보 → 실행**을 누르면 된다. 꺼림칙하면 `FncMate.html`을 쓰거나 직접 빌드하면 된다.

## 처리 순서

1. **읽기** — JPG/PNG/BMP는 브라우저로, TIFF(8/16/32비트, 무압축·LZW·PackBits·Deflate, 여러 페이지)는 직접 디코딩 (`src/js/imageio.js`)
2. **세트 나누기** — 파일 이름의 채널 단어(DAPI, TRITC, phase…)와 사진 색으로 역할을 정하고 세트로 묶는다 (`app.js`)
   - 이미 세트에 있는 사진(크기+픽셀 표본 지문이 같음)은 건너뛴다
   - 겹친(merge) 사진은 자동 배정에서 뺀다: 같은 밝기에서 색상각이 흩어지거나(원형 표준편차 > 6°), 옅은 밝은 바탕 위에 진한 색이 있으면 merge (`imageio.js`)
   - 흑백 형광 두 장을 이름·색으로 못 가리면 순서로 정하고 `unsure` 표시 → 화면에서 확인·맞바꾸기
   - DAPI 칸 사진이 바탕이 밝거나 merge면, 또는 핵이 2000개 넘거나(300개 넘고 크기 중앙값 < 80px) 잡히면 분석을 멈추고 "그래도 분석하기"를 제공
3. **채널 위치 맞추기** — DAPI를 기준으로, 축소 사진의 FFT 상호상관 → 원본 해상도 NCC로 정수 픽셀 이동량을 찾는다.
   위상차는 "질감" 지도, 형광은 밝기 지도를 비교 (`align.js`). 측정 이미지는 보간하지 않는다.
4. **핵** — DAPI 블러 → 오츠 임계값 → 구멍 메우기 → 밝기+거리 지도 봉우리를 씨앗으로 워터셰드 (`analysis.js`)
5. **세포질** — 핵에서 세포 영역(위상차 질감 / TRITC 신호 / 거리만) 안으로 최대 폭까지 측지 확장, 핵 경계 안팎으로 "경계 여유"만큼 빼고 측정
6. **배경** — 세포에서 충분히 떨어진 픽셀의 중앙값(SD는 MAD×1.4826). 사진마다 직접 입력도 가능
7. **엑셀** — 수식이 살아있는 .xlsx를 직접 작성 (`xlsx.js`, `report.js`)

## 빌드

```powershell
node build.mjs
```

`src/`를 한 파일(`dist/FncMate.html`)로 합치고(그림 `src/img/`도 data URI로 넣음), 윈도우에 기본으로 있는 .NET Framework `csc.exe`로 `dist/FncMate.exe`를 만든다.

### 만든 곳 · 기술문의

`src/js/credit.js`의 `name`, `instagram`, `contact`만 고치고 빌드하면 사용법 창 아래, 엑셀 "설정" 시트, `dist/읽어주세요.txt` 맨 아래 "■ 만든 곳"에 함께 반영된다.
`instagram`은 "인스타그램 @아이디"(프로필 링크)로, `contact`는 이메일이면 메일 링크, `http(s)://`면 웹 링크로 표시된다. 비어 있는 항목은 어디에도 나오지 않는다.
로고 원본은 `assets/longarmmonkey-logo.webp`, 앱에 들어가는 축소본(투명 배경)은 `src/img/longarmmonkey.png`.

## 개발

```powershell
node tools/serve.mjs 5178
```

`http://localhost:5178/src/index.html`을 열면 된다.
실험 사진은 저장소에 넣지 않았다. 직접 가진 사진을 `samples/`에 `phase.jpg`, `dapi.jpg`, `synthetic_tritc.png` 이름으로 두면 콘솔에서 `await (await fetch('/tools/devload.js')).text().then(eval)`로 한 번에 넣어볼 수 있다(`samples/`는 `.gitignore`에 들어 있다).

## 기술문의

**롱암몽키 (Long Arm Monkey)** · 인스타그램 [@10n9_arm_monkey](https://www.instagram.com/10n9_arm_monkey/)

## 라이선스

코드는 [MIT 라이선스](LICENSE)로 누구나 자유롭게 쓰고 고치고 다시 배포할 수 있다.
단, "롱암몽키 / Long Arm Monkey" 이름과 원숭이 로고(`assets/longarmmonkey-logo.webp`, `src/img/longarmmonkey.png`)는 MIT 라이선스에 포함되지 않는다([NOTICE](NOTICE)). 고쳐서 따로 배포할 때는 로고를 빼거나 바꾸고, `src/js/credit.js`의 만든 곳 정보도 바꿔 주면 된다.
