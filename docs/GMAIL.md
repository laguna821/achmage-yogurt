# Gmail 자료 연결 · 0.6.2-achmage.5

## 현재 사용할 수 있는 방법

1. 기록의 **자료·정리 설정 → 메일 자료 추가**를 연다.
2. **브라우저에서 Gmail 열기**를 누른다. 기본 브라우저의 기존 로그인 상태를 사용한다.
3. 필요한 메일 본문을 복사해 붙여넣고, 제목 및 원본 Gmail 링크(선택)를 입력한다.
4. **이 메일을 자료에 추가**를 누른다. 발신자와 날짜를 함께 복사하면 맥락 대조에 도움이 된다.
5. 자료 목록을 확인하고 **자료만 저장**하거나 **이 자료로 정리 시작**을 누른다.

본문을 붙여넣는 방식은 자동 메일 검색 연결이 아니다. 앱은 브라우저 쿠키나 로그인 정보를 읽지 않고, 클립보드를 자동으로 수집하지 않는다. 링크만 붙이면 비공개 메일 본문을 읽을 수 있는 것도 아니다. `.eml` 파일은 기존 파일 첨부로 가져올 수 있다.

선택한 메일은 해당 기록의 로컬 근거 자료로 저장된다. 정리 실행 시 선택한 AI에 자료로 전달된다. 첨부 제외는 현재 자료 목록에서 제거하는 기능이며, 이미 생성된 정리본·이전 작업 근거까지 지우는 삭제 기능은 아니다.

## 자동 검색용 OAuth

이 배포본에는 배포자가 등록한 Google OAuth 클라이언트가 없다. 따라서 사용자가 앱 등록 없이 누르는 간편 Google 로그인은 아직 제공하지 않는다. 설정 → 자료 연결에서 사용 불가능한 기능을 연결된 것처럼 표시하지 않는다.

기존 개인용 Desktop OAuth JSON 경로는 **고급 설정 · Gmail 자동 검색 연결** 안에 유지한다. 직접 준비한 경우에만 JSON 등록 후 시스템 브라우저에서 로그인한다. PKCE 및 loopback 콜백을 사용하며 Gmail 읽기 전용 권한을 요청한다. Google 프로젝트가 External Testing이면 Gmail refresh token이 7일 후 만료될 수 있다.

실제 연결이 있을 때만 준비 창의 직접 메일 검색과 자동 탐색 체크박스를 활성화한다. 자동 탐색에서 가져온 메일 내용도 선택한 AI의 정리 입력으로 사용한다. 공개 간편 OAuth 배포 전에는 restricted scope 검증과 외부 AI로 전달하는 데이터 처리 경로를 검토해야 한다.

- [Google 데스크톱 OAuth](https://developers.google.com/identity/protocols/oauth2/native-app)
- [Gmail 권한 범위](https://developers.google.com/workspace/gmail/api/auth/scopes)
- [Google OAuth 정책](https://developers.google.com/identity/protocols/oauth2/policies)
- [Workspace 사용자 데이터 정책](https://developers.google.com/workspace/workspace-api-user-data-developer-policy)

## 인증 정보 처리

- OS 보안 저장소가 없거나 Linux `basic_text`/unknown backend이면 OAuth 저장 및 사용을 중지한다. 평문 fallback은 없다.
- 기존 평문 또는 읽을 수 없는 인증 정보는 다시 로그인이 필요하다고 표시한다.
- 로그인 취소·연결 해제 이후 늦게 도착한 토큰은 저장하지 않는다.
- 연결 해제는 로컬 토큰을 먼저 제거하고 Google revoke를 호출한다. Google 권한 해제를 확인하지 못하면 이를 별도로 알리고 계정의 연결 관리 페이지를 제공한다.
- `invalid_grant` 또는 인증 거절(401)은 재로그인 필요 상태로 처리한다. 일시적인 네트워크 오류만으로 저장된 토큰을 지우지는 않는다.
- 연결 해제는 기존에 첨부한 메일 자료를 삭제하지 않는다.

## 검증 범위

개인 메일·실제 OAuth 계정·유료 AI를 사용하지 않고 다음을 검증한다.

- 단위 테스트: PKCE/state, 보안 저장소 거부, 평문 거부, 만료/네트워크 오류 구분, 원격 revoke, 인증·refresh 도중 해제, 늦은 토큰 저장 방지.
- 자료 테스트: 메일 입력 검증, 출처 구분, 중복 방지, 재실행 후 보존, 개별 첨부 제외, 자료 개수 제한.
- Electron E2E: OAuth 앱 없는 설정 화면, 비활성 자동 검색, 본문 첨부, 잘못된 링크 거부, 재실행 후 보존/제외, AI 실행 0회.

실제 Google OAuth 승인과 공개 앱 검증은 완료된 것으로 간주하지 않는다.

## 구현 근거

- OAuth 조사: `research:rr-4c1bd9d8385b8cb2e2192842f27149d1:72a96199cfe7b8dc566d0cbb3084d7b69bca1150a257eec2eaa38437ae731eb8`
- 구현 검증 중간 기록: `research:rr-f18502df378c5a2c3d8d51875c4ab83f:a1491a7a24a2b199ed9e86e8af5d674893c981fdae08cbeaa4185d4f5d769ec7`
- 설치 완료 검증: `research:rr-f18502df378c5a2c3d8d51875c4ab83f:f62392d5e8e0c8e5dbf7b3924966f89003bd0b1c1e31c09b16a18d5c10a7cd20`

로컬 Linux 설치 검증: TypeScript 통과, 관련 단위 테스트 13개 통과(기존 2개 제외), Electron 본문 첨부/재실행/제외 E2E 통과. 설치 경로에서 버전·Gmail 설정·정상 종료를 별도 확인했다. 실제 사용자 프로필에서 진행 중인 작업은 중단하지 않았다. 숨긴 패키지 창의 스크린샷 자동 캡처는 타임아웃이 발생했으며, 시각 검토에는 소스 Electron E2E의 스크린샷을 사용했다. 새 공개 GitHub 릴리즈 및 다른 운영체제 설치본 검증은 이번 로컬 업데이트 범위에 포함하지 않는다.
