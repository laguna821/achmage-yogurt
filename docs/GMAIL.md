# Gmail 연결 · 0.6.2-achmage.7

연결 창은 Electron `shell.openExternal`을 통해 **운영체제의 기본 브라우저**로 연다. Firefox를 기본으로 쓰는 컴퓨터에서는 Firefox, 다른 컴퓨터에서는 그 컴퓨터의 기본 브라우저를 사용한다. 별도 Chromium 실행·실행 파일 선택·CDP pipe 기반 Gmail 읽기 경로는 제거했다. 이전 전용 프로필은 자동으로 읽거나 삭제하지 않는다.

## 현재 연결 상태

배포용 Google OAuth 앱 등록이 아직 없다. 따라서 현재 빌드의 Google 계정 연결 버튼은 준비되지 않은 상태를 표시한다. Gmail 웹페이지 열기는 가능하지만 이것만으로 메일 검색 권한이 생기지 않는다. 로그인/권한 승인/메일 읽기 실계정 시험은 미실시다. 수동 본문 첨부는 자동 연결의 대체 구현이 아니다.

배포자는 Google Desktop OAuth 클라이언트를 등록하고 Gmail API와 동의 화면을 구성한 후 `YOGURT_GOOGLE_CLIENT_ID`와 필요한 `YOGURT_GOOGLE_CLIENT_SECRET`을 빌드 시 제공한다. 등록값을 임의로 만들거나 타 앱의 ID를 재사용하지 않는다. 배포 빌드에 클라이언트 설정을 포함하면 일반 사용자는 별도 JSON 설정 없이 Google 계정 연결을 누를 수 있다. 데스크톱 앱에 포함되는 클라이언트 값은 비밀 유지 수단이 아니며, 사용자 토큰은 배포 파일에 포함하지 않는다. 공개 배포 전 제한 범위 검증·Limited Use와 선택한 AI로 전달되는 데이터 흐름 검토가 필요하다.

개인용 Desktop OAuth 앱이 이미 있는 개발자에게만 고급 JSON 설정을 제공한다. 개인 설정은 배포 설정보다 우선하고, 연결 중에는 교체할 수 없다. External Testing 상태에서는 Gmail 재인증이 7일마다 필요할 수 있다.

## 인증과 데이터

- 시스템 브라우저 + PKCE S256 + 일회성 state + 127.0.0.1 loopback으로 `gmail.readonly`를 요청한다.
- 브라우저 쿠키를 복사하거나 읽지 않는다. Google이 앱에 발급한 토큰만 사용한다.
- OS 보안 저장소로 암호화해 로컬에 저장한다. Linux의 basic_text/unknown은 거부한다. 보안 저장소가 없으면 별도 안내를 표시하며 평문으로 우회하지 않는다.
- 연결 후 회의·Plaud·영상 정리에서 관련 메일을 검색·대조한다. 검색마다 최대 3건을 읽고 실제 출처와 함께 사용한다. 사용된 메일 내용은 설정된 AI로 전달된다.
- 연결 해제는 로컬 토큰 제거를 먼저 수행하고 Google 취소를 요청한다. 원격 취소 실패를 성공으로 표시하지 않는다.

## 근거와 검증

- [Google 데스크톱 OAuth](https://developers.google.com/identity/protocols/oauth2/native-app)
- [Google OAuth 정책](https://developers.google.com/identity/protocols/oauth2/policies)
- 요구 수정 연구: `research:rr-cb16ec4d70d0a537e027a36d846335fc:66a2da187cc2a92a6c9152b3e05c4cc16fa10edbf67b5014280d8ea4472cb842`
- 단위 테스트: PKCE/state/loopback, 읽기 요청, 토큰 갱신·해제·취소, 배포 클라이언트 설정, 등록 누락 표시.
- Electron UI: OS 외부 열기 호출, 전용 브라우저 API 제거, 연결 전 상태, 연결된 계정의 검색 UI. 실제 Google 로그인 시험과 구분한다.

완료 검증: `research:rr-cb16ec4d70d0a537e027a36d846335fc:c922a30f529dc56e0774b6ec16ceda3acf6010b5c950e91e3815fc9c9032efdd`. Linux 패키지에서는 `configured=false`, `storageAvailable=false`를 확인했다. gnome-keyring 서비스는 있으나 Electron의 보안 저장소 선택은 해결되지 않았다. 실계정 연결 완료로 간주하지 않는다.
