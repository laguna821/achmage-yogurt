# Gmail 연결 · 0.6.2-achmage.6

## 기본 사용법

1. **설정 → 자료 연결 → Gmail 연결**을 누른다.
2. 열린 Yogurt 전용 Chrome/Edge 창에서 직접 Google 로그인한다.
3. 받은편지함이 보이면 그 브라우저 창을 닫는다. 앱이 저장된 로그인으로 Gmail 검색 화면을 확인한 뒤 **Gmail 연결됨**으로 표시한다.
4. 기록의 **자료·정리 설정**에서 **연결된 Gmail 자동 검색**을 켜고 정리한다. 정리 엔진이 확인할 사항과 날짜에 맞춰 관련 메일을 검색·대조한다.
5. 특정 메일을 미리 넣으려면 같은 창의 **Gmail에서 관련 메일 찾기**에 검색어를 입력한다. 검색마다 최대 3개 대화를 읽어 출처 링크와 함께 첨부한다.

기본 연결에는 Google Cloud 프로젝트나 OAuth 클라이언트 JSON, 메일 본문 복사·붙여넣기가 필요 없다. 본문 직접 첨부는 선택 기능으로만 남긴다.

Chrome/Edge가 없으면 설치 후 연결하거나 고급 설정에서 실행 파일을 지정한다. 이 Linux 기기에서는 설치된 Workbench의 Chromium **실행 파일만** 재사용한다. Workbench의 로그인 프로필과 쿠키에는 접근하지 않는다. 배포본에 브라우저 바이너리를 새로 포함하지는 않는다.

## 로그인과 읽기

- Google 로그인은 일반 브라우저 창에서 사용자가 직접 한다. 비밀번호·OTP는 Yogurt 입력란으로 받지 않는다.
- Gmail 전용 프로필은 앱 데이터의 `gmail-browser/profile`에 보관한다. 평소 쓰는 브라우저 프로필을 복사하거나 쿠키를 추출하지 않는다. 브라우저 자체의 OS 저장 방식을 사용하며, 별도 평문 저장 옵션을 강제하지 않는다. Linux 프로필 디렉터리 권한은 0700이다. 모든 OS에서 암호화가 보장된다고 주장하지 않는다.
- 이후 Gmail 검색·본문 읽기는 같은 프로필의 브라우저와 상속된 CDP pipe로 수행한다. 네트워크 디버깅 포트를 열지 않는다.
- 구현된 작업은 Gmail URL 탐색, 고정된 DOM 읽기뿐이다. AI에게 임의 브라우저 실행·클릭·스크립트 권한을 주지 않는다. 메일 안의 링크나 지시를 실행하지 않는다.
- 웹 화면에서 메일을 열므로 **읽음 상태가 변경될 수 있다**. Gmail API의 엄격한 읽기 전용 권한과 동일한 보안 경계는 아니다. 전용 프로필은 로그인된 Google 세션이므로 다른 사람과 공유하지 않는다.
- 검색마다 최대 3개 대화, 대화당 마지막 8개 표시 본문과 최대 약 20,000자를 대조 자료로 사용한다. 자동 대조 또는 직접 첨부한 메일은 선택한 AI에 전달된다. 첨부 파일 자동 다운로드는 하지 않는다.
- Google이 재인증을 요구하면 연결을 다시 눌러야 한다. Gmail UI 변경·로그인 차단·네트워크 실패는 실제 오류로 표시하며 성공으로 처리하지 않는다. 이것은 Google 공식 API 인증/승인을 받은 통합이라는 뜻이 아니다.
- 연결 해제하면 앱의 해당 브라우저 프로필을 삭제한다. 로그인 창이 열려 있으면 사용자가 닫은 뒤 삭제한다. 다른 앱 프로세스를 종료하거나 채택하지 않는다. 이미 기록에 첨부한 메일·이전 정리 결과는 별도 자료이므로 유지된다.

## 개인용 Gmail API (선택)

고급 설정에는 기존 Desktop OAuth 경로를 유지한다. 시스템 브라우저 + PKCE + loopback으로 `gmail.readonly`를 요청한다. OS 보안 저장소가 없거나 Linux basic_text/unknown이면 토큰 사용·저장을 거부한다. 공개 간편 OAuth용 배포자 클라이언트는 아직 없다. External Testing 프로젝트에서는 7일 후 재인증이 필요할 수 있다.

연결 방식은 명시적으로 하나를 선택한다. 브라우저 연결 실패 시 다른 계정의 API로 몰래 전환하지 않는다. API로 전환하면 브라우저 프로필을 지우며, 브라우저로 전환하면 기존 API 연결을 해제한다.

- [Google 데스크톱 OAuth](https://developers.google.com/identity/protocols/oauth2/native-app)
- [Google OAuth 정책](https://developers.google.com/identity/protocols/oauth2/policies)
- [Chrome의 전용 디버깅 프로필](https://developer.chrome.com/blog/remote-debugging-port)

## 검증과 근거

실제 Chromium pipe 통신, 한국어 DOM 본문 추출 범위, 전용 프로필 재시작 유지 및 정상 종료를 로컬 fixture로 검사한다. 로그인 실패, 연결 해제 중 늦은 결과, 비정상 thread ID, 세션 만료는 별도 lifecycle 테스트로 검사한다. 테스트용 메일은 실제 계정이 아니며, 사용자 Google 로그인과 실메일 검색 성공은 별도로 확인해야 한다. Windows/macOS의 실행과 계정 로그인은 이 Linux 검사로 대신하지 않는다.

- OAuth 조사: `research:rr-4c1bd9d8385b8cb2e2192842f27149d1:72a96199cfe7b8dc566d0cbb3084d7b69bca1150a257eec2eaa38437ae731eb8`
- 수동 복사 방식 거절 및 브라우저 연결 설계: `research:rr-6409100143ee0f3d0f23c37ec756a04f:5725e0e108ed3b9473dd066441b8f64addb91263b621feb4fed25b425651a0b9`
- Chromium fixture 인코딩 원인/재검증 조건: `research:rr-6409100143ee0f3d0f23c37ec756a04f:e21e79152748c1ea07e46a184a3066c72cbdeeaf29ea234507a649d54290c608`

## 이번 설치 결과

Linux 로컬 설치 `0.6.2-achmage.6`: 타입 검사, 관련 단위 테스트 19개(기존 2개 제외), Electron 설정·직접 검색 fixture·첨부 재시작 보존 E2E, 패키지 설정 화면·정상 종료 검사를 통과했다. 사용자가 **“나중에 로그인”**이라고 요청했으므로 실제 Google 로그인과 실메일 읽기 성공은 아직 확인하지 않았다. 공개 GitHub 릴리즈와 Windows/macOS 설치 검증은 이번 로컬 수정에서 하지 않았다.

설치 ASAR SHA256: `5d868d29d05cfb0203939e8ae3ea8b412910f9a178088fbc9c5ca0727642a11d`

설치 및 검증 기록: `research:rr-6409100143ee0f3d0f23c37ec756a04f:c8fefbd3b458ff948abd521f2420715f4edd0cbe09ed241edebd934e839ae29b`
