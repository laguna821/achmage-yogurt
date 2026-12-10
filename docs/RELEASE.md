# 개발·서명 없는 배포

Node 24와 pnpm 10.7.0을 사용합니다. 원래 MIT 저작권 고지를 유지합니다. 0.6.4-achmage.1은 Linux x64 AppImage, Windows x64 EXE, macOS arm64 ZIP을 각 대상 운영체제에서 빌드합니다. 이전 원음 처리 설계와 Plaud 가져오기는 [원음 전사 파이프라인](LOCAL-ASR.md)과 [Plaud 가져오기](PLAUD.md)를 참고하세요. [Pele 편집기](PELE-EDITOR.md)와 [모바일 베타](MOBILE-BETA.md)도 포함합니다.

```sh
pnpm install --frozen-lockfile
pnpm -C app typecheck
pnpm -C app exec vitest run
pnpm -C app native
pnpm -C app prepare:tools
pnpm -C app exec electron-vite build
```

`native`는 해당 OS의 오디오·시스템·Whisper 헬퍼를 컴파일합니다. `prepare:tools`는 FFmpeg/FFprobe, Node, yt-dlp, CPython, 공식 Codex 클라이언트와 PDF worker를 준비합니다. 사용자 프로필·자격 증명·Whisper 모델을 빌드에 복사하지 않습니다. 음향 분석용 sherpa-onnx·NumPy와 Silero/화자 분석 ONNX 모델은 포함하며, 버전·모델 SHA256·라이선스는 `resources/audio`에 보관합니다. 다운로드 체크섬·출처는 `resources/tools/manifest.json`에 남습니다.

Windows x64 설치본은 Nano 실행 파일 옆에 Microsoft Visual C++ 14.44.35211의 CRT·OpenMP DLL을 배치합니다. Microsoft 원본 라이선스와 배포 파일의 SHA-256은 `resources/nano`에 들어갑니다. Windows 10/11 N에서 전사하려면 설정의 선택적 기능에서 **미디어 기능 팩**을 설치하고 다시 시작하세요. [Microsoft 재배포 파일 목록](https://learn.microsoft.com/en-us/visualstudio/releases/2022/redistribution) · [Media Feature Pack 설치](https://support.microsoft.com/en-us/windows/experience/platform-variants/media-feature-pack-for-windows-n)

서명·공증 없이 **실행한 플랫폼**에서 패키징:

```sh
# app 폴더에서, 플랫폼에 맞는 명령 하나
CSC_IDENTITY_AUTO_DISCOVERY=false pnpm exec electron-builder --linux AppImage --publish never
CSC_IDENTITY_AUTO_DISCOVERY=false pnpm exec electron-builder --win nsis --publish never
CSC_IDENTITY_AUTO_DISCOVERY=false pnpm exec electron-builder --mac zip --arm64 -c.electronFuses.resetAdHocDarwinSignature=true --publish never
```

Windows PowerShell의 환경변수 설정은 `$env:CSC_IDENTITY_AUTO_DISCOVERY='false'`입니다. Mac `identity: null`, `notarize: false`, Windows `signExecutable: false`를 유지합니다. 서명 자격증명은 필요하지 않습니다. 자동 업로드도 하지 않습니다.

## 0.6.4-achmage.1 변경과 설치본 검사

새 설치의 원음 확정 전사는 Cohere Transcribe 2 Nano Q8을 사용합니다. 설치본의 `resources/nano/manifest.json`에는 플랫폼·아키텍처별 CrispASR v0.8.57 배포물, 바이너리 해시와 공통 모델의 해시가 들어갑니다. 앱은 처음 사용할 때 Q8 가중치를 받아 확인하고 이후 같은 파일을 재사용합니다. 이전 기록과 iPhone 수신 폴더는 같은 프로필에 남습니다. 녹음 중 미리보기와 최종 전사 설정을 각각 확인할 수 있습니다.

**Build unsigned desktop installers**를 검증할 커밋에서 수동 실행합니다. `all`은 Windows x64, macOS arm64와 Linux x64 표준 러너를 사용합니다. 각 러너는 해당 OS의 녹음·Whisper 헬퍼를 빌드하고, Nano와 별도 실행 가능한 공식 Node 24를 준비합니다. Mac은 Apple Silicon에서 수정된 실행 파일을 로드할 수 있도록 로컬 임시 서명을 갱신합니다. 배포용 인증서와 Apple 공증 서비스는 사용하지 않습니다.

각 러너는 최종 NSIS 설치 파일을 설치하거나 ZIP·AppImage에서 앱을 추출한 뒤, CC BY 4.0 공개 자료인 Google FLEURS의 한국어 녹음을 홈의 **음성·전사 가져오기**에 놓고 전사를 시작합니다. 새 프로필에서 받은 모델의 해시·표시된 문장·단어 시각과 실제 엔진을 검사합니다. 앱을 닫고 다운로드를 차단한 뒤, 파일이 없으면 다운로드가 실패하고 원래 캐시가 있으면 새 기록의 전사가 성공하는지 확인합니다. Windows·macOS 러너의 파일 가져오기 검증과 마이크·시스템 오디오 접근 권한 승인은 별개입니다.

같은 소스의 `app/out`과 설치 파일을 사용하면 다음과 같이 재현할 수 있습니다. 두 번째 인자는 시험용 새 디렉터리입니다. Linux CI에서는 Xvfb를 사용합니다.

```sh
node app/scripts/packaged-nano-smoke.mjs /absolute/path/to/installer /absolute/path/to/new-qa
```

통과한 러너의 Actions 아티팩트에는 **검사한 설치 파일**, `SHA256SUMS.txt`, 커밋과 실측 증거를 담은 `nano-smoke.json`이 들어갑니다. 세 설치 파일의 해시와 검사한 커밋이 일치하는지 확인하여 GitHub Release 초안에 설치 파일과 통합 SHA-256 목록을 첨부합니다. 원음·개인 프로필은 배포 파일에 포함하지 않습니다.

## 이전 로컬 교차 빌드

0.6.3-achmage.2까지는 Linux 호스트에서 다른 운영체제용 설치 파일도 만들었습니다. `app/out`을 먼저 완성한 뒤 저장소 루트에서 실행합니다.

```sh
node app/scripts/cross-desktop.mjs win32 /absolute/temp/cross-windows
node app/scripts/cross-desktop.mjs darwin /absolute/temp/cross-mac
```

- `unzip`, `tar`, 7zz가 필요합니다. Windows 기반 설치본을 추출할 때는 `SEVEN_ZIP=/absolute/path/to/7zz`로 지정할 수 있습니다.
- Windows NSIS 제거 프로그램은 electron-builder에 포함된 `UninstallerReader`로 중간 PE에서 추출합니다. Linux의 Wine 초기화나 Windows 실행이 필요하지 않습니다. 교차 빌드 스크립트 안에서 해당 NSIS 호출만 한정해 바꿉니다.
- 이 경로는 원래 Yogurt `v0.3.38`의 공개 설치본에서 **변경하지 않은** 플랫폼별 캡처·Whisper 헬퍼를 가져옵니다. 공식 release asset의 SHA256 digest로 확인합니다. 기존 앱 UI·개인 데이터는 가져오지 않습니다.
- Codex 플랫폼 패키지는 npm의 실제 버전 별칭을 사용합니다. 다운로드의 npm integrity와 실행파일 SHA256을 기록합니다.
- 생성된 플랫폼 전용 설정 JSON을 직접 전달하여 호스트 Linux 리소스와 섞이지 않게 합니다. `prepare-audio.py`는 호스트 Python으로 Windows x64 또는 macOS arm64 CPython 3.13 휠을 대상 번들에 설치합니다. 대상 Python을 Linux에서 실행하거나 Linux site-packages를 복사하지 않습니다.
- Mac 교차 빌드는 ZIP입니다. Linux에서 DMG 생성·Apple 서명·공증은 하지 않습니다. Mac 바이너리의 fuse 수정도 수행하지 않습니다.
- 교차 빌드는 실기기 검증을 대체하지 않습니다. Windows 오디오 캡처·설치/제거, macOS 마이크·시스템 오디오 권한과 로그인은 실제 장치에서 별도 확인해야 합니다.

교차 빌드는 압축 레벨 1을 기본으로 사용하여 빌드 시간을 줄입니다. `ELECTRON_BUILDER_COMPRESSION_LEVEL`로 변경할 수 있습니다.

결과는 `app/dist/`이며 `YOGURT_RELEASE_DIR`로 출력 폴더를 지정할 수 있습니다. 네이티브 헬퍼 자체를 바꾸는 작업은 이 교차 경로로 배포하면 안 됩니다. 해당 OS에서 `native`를 재빌드하고 시험해야 합니다.

## GitHub Actions

두 데스크톱 워크플로는 `workflow_dispatch`로 실행합니다. 설치 파일과 검증 결과는 Actions에 3일간 보관합니다. 공개 저장소의 표준 호스팅 러너 사용 조건은 GitHub 문서에서 확인할 수 있습니다. [GitHub 호스팅 러너](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)

자동 업데이트는 비활성화되어 있습니다. 새 버전을 설치한 뒤 해당 컴퓨터의 기존 기록과 설정을 확인합니다. FFmpeg를 포함해 함께 배포하는 도구의 라이선스와 출처를 유지합니다.

## 0.6.3-achmage.1 검증 범위

Linux 설치본에서 실제 짧은 원음 전사, 원음 확인 패널, 재시작 후 결과 표시·재생을 확인했습니다. 관련 자동 검증은 108개 통과·외부 서비스 5개 제외이며 Plaud 재가져오기 검증도 통과했습니다. Windows·Mac은 대상 바이너리·모델 해시·패키지 구성을 확인한 교차 빌드로, 실기기 실행은 미검증입니다. Plaud와의 속도·정확도 동등성 및 장시간 완주를 입증한 릴리즈가 아닙니다. 모바일 웹은 이번 데스크톱 릴리즈에서 변경하지 않습니다.
