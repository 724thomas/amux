# amux

AI 코딩 에이전트(Claude Code 등)를 여러 개 **병렬로** 돌리기 위한 데스크톱 터미널입니다. Ubuntu, macOS, Windows 에서 돕니다.

<img width="1856" height="1080" alt="image" src="https://github.com/user-attachments/assets/0f635231-9b41-4945-ad60-8dd0414e8d6f" />

스택: Tauri 2 (Rust) + Svelte 5 + xterm.js

## 주요 기능

**터미널 정리**
- 워크스페이스 > 탭 > 탭 안 분할 pane. 터미널 개수 제한이 없고, 안 보이는 탭도 계속 돌아갑니다.
- 워크스페이스와 탭 배치, 각 pane 의 Claude 대화가 저장되어 다음 실행에서 한 번에 복구됩니다.
- 하단 고정 입력창: 긴 출력을 위로 올려 읽는 중에도 화면이 튀지 않고 다음 프롬프트를 씁니다.
- 직전 명령 칩: pane 마다 마지막으로 보낸 명령을 고정해 보여 주고, 누르면 그 pane 에 보낸 명령이 최신순으로 펼쳐집니다. 채팅 화면에서도 머리줄 바로 아래에 같은 기록이 보입니다.

**에이전트 지켜보기**
- 상태 칩: 🔴 작업 중, 🟢 끝남(안 봄), 🔵 한가함, 🟡 입력 대기, 🟣 DONE(직접 고정하는 검토 중)
- 데스크톱 알림과 사이드바의 **지금 봐야 할 에이전트** 목록
- 사이드바에 브랜치, 현재 폴더, 리슨 포트(누르면 브라우저로 열림)
- Mission Control 대시보드, 브로드캐스트 입력, 명령 팔레트, 지난 Claude 대화 검색
- Claude 구독 한도(5시간, 주간)를 amux 가 5분마다 조회해 모든 세션이 같은 숫자를 보게 함

**Claude 대화 화면 (Ctrl+Shift+M)**
- 터미널의 Claude Code 를 웹 채팅처럼 쓰고, 답에 그림(mermaid, svg)을 그립니다.
- 고치는 파일이 옆 편집기에서 입력되듯 실시간으로 보입니다. 파일 창을 별도 팝업 창으로 모을 수 있습니다.
- 서브에이전트가 생기면 오른쪽 칸에 카드로 보입니다(터미널 모드에서도).
- 터미널과 대화 화면은 같은 Claude 세션을 이어 씁니다.

**자동화**
- `amux` CLI: `ls`, `tab new/close/focus/rename`, `split`, `send`, `read-screen`, `notify` 등
- 색 테마 38종(Tokyo Night 기본, 다크와 라이트)

## 설치

[**Releases**](https://github.com/724thomas/amux/releases) 에서 OS 에 맞는 설치본을 받습니다. OS 별 상세 안내는 [`ubuntu_install.md`](ubuntu_install.md), [`macos_install.md`](macos_install.md), [`windows_install.md`](windows_install.md) 에 있습니다. 각 문서는 그 OS 에서 도는 Claude Code 에게 통째로 붙여 넣으면 설치, 빌드, 실행까지 해 주도록 쓴 문서입니다.

### 리눅스 (Ubuntu/Debian)

```bash
wget https://github.com/724thomas/amux/releases/download/v0.5.0/amux_0.5.0_amd64.deb
sudo apt install ./amux_0.5.0_amd64.deb
```

GNOME 앱 목록에 **amux** 가 등록되고, `amux` CLI 는 `/usr/bin/amux` 에 설치됩니다. 빈 화면이 뜨면(WebKitGTK + Wayland DMABUF 문제) 이렇게 실행합니다.

```bash
WEBKIT_DISABLE_DMABUF_RENDERER=1 amux-app
```

### 윈도우 (10/11)

Releases 의 `amux_0.5.0_x64-setup.exe` 를 실행합니다. CLI 를 PATH 에 넣는 법과 Claude 훅 설정은 [`windows_install.md`](windows_install.md) 를 봅니다. 윈도우 설치본은 `v*` 태그를 푸시하면 GitHub Actions 가 만들어 같은 릴리스에 붙입니다.

### macOS (Apple Silicon/Intel)

소스에서 빌드합니다. Rust([rustup](https://rustup.rs)), bun(`brew install oven-sh/bun/bun`), Xcode Command Line Tools(`xcode-select --install`)를 깔고 실행합니다.

```bash
scripts/install-macos.sh               # amux.app 은 /Applications, amux CLI 는 /usr/local/bin
scripts/install-macos.sh --build-only  # 빌드만 (target/release/bundle/)
```

서명 없는 앱이라 첫 실행은 우클릭 > **열기**, 또는 `xattr -dr com.apple.quarantine /Applications/amux.app`. 자세한 것은 [`macos_install.md`](macos_install.md).

## 사용법

### 화면 구성

왼쪽 **사이드바**(워크스페이스와 탭 목록, 지금 봐야 할 에이전트, 맨 아래 `⚙ 설정`)와 오른쪽 **터미널 영역**(위에 탭바, 아래에 그 탭의 분할 pane)으로 나뉩니다. `⚙ 설정` 을 누르면 테마, 글꼴 크기, 직전 명령 표시, 하단 입력창, 기본 채팅 모드를 고르는 판이 위로 열리고, 바깥을 누르거나 `Esc` 로 닫힙니다.

- amux 는 빈 상태로 시작합니다. `+ 새 워크스페이스`(또는 `Ctrl+Shift+N`)를 누르면 워크스페이스 이름, 첫 탭 이름을 차례로 묻습니다. 비우고 Enter 를 치면 `워크스페이스 N`, `탭 1` 로 붙습니다.
- **탭**은 화면 한 장입니다. 이름은 탭에만 있고, 탭 안에서 나눈 칸은 `작업 #1`, `작업 #2` 처럼 순번으로 구분합니다. 새 탭도 제목부터 묻습니다(`Ctrl+T`, `Enter` 두 번이면 빈 탭).
- 탭이나 워크스페이스, 창을 닫으면 확인 창이 먼저 뜹니다. 그 안에서 돌던 Claude 도 함께 끝나기 때문입니다.
- 지난 세션이 남아 있으면 시작 화면에 복구 카드가 뜹니다. 배치와 pane 별 폴더를 되살리고, Claude 대화가 있던 pane 은 그때의 모드로 이어 줍니다. 터미널이던 pane 에는 `claude --resume <id>` 를 대신 쳐 주고(아래 Claude Code 상태 연동 필요), 채팅이던 pane 은 같은 대화의 채팅 화면으로 열고 지난 대화를 위에 그려 줍니다.

### Claude 대화 화면

pane 에서 `Ctrl+Shift+M`(명령 팔레트의 "Claude 채팅 열기")을 누르면 그 pane 이 Claude 대화 화면으로 바뀝니다. 다시 누르거나 "터미널로" 를 누르면 터미널로 돌아옵니다.

- **같은 세션을 이어 씁니다.** 터미널에서 돌던 Claude 가 입력을 기다리는 중이면 amux 가 그 Claude 를 끝내고 대화 화면이 같은 세션을 이어받습니다. 그때까지의 대화는 위에 "터미널에서 하던 대화" 로 보입니다. 터미널로 돌아가면 셸에 `claude --resume <id>` 를 쳐서 같은 대화를 엽니다. Claude 가 일하는 중이거나 승인을 기다리는 중이면 넘기지 않고 알려 줍니다.
- **파일 탭.** Claude 가 파일을 고치기 시작하면 "amux 파일 보기" 팝업 창이 저절로 열리고, 읽기 전용 편집기에 파일 전체를 띄운 채 지워질 줄은 취소선, 새 글은 초록으로 입력되듯 보여 줍니다. 이미 열린 팝업 창에 칸이 더해질 때는 창을 앞으로 올리지 않고 키보드도 그대로 둡니다. 다만 Wayland 세션에서는 창이 새로 열리는 순간 키보드가 팝업 창으로 넘어가니, 다음 메시지를 치던 중이었다면 대화 창을 다시 누르세요. 줄은 바꾸지 않고 가로 막대로 넘기며, **따라가기**는 입력되는 위치를 가로로도 쫓아갑니다.
- **파일 팝업 창.** 여러 세션은 칸으로 나뉘고, 칸을 두 번 누르면 그 칸만 크게 봅니다. 칸의 ↩ 로 대화 옆(머리줄의 📂 자리)으로 되돌리면 그 요청 동안은 대화 옆에 있고, 다음 메시지부터 다시 팝업으로 갑니다. 대화 옆 파일 탭은 파일 3 : 대화 2 로 열리고 왼쪽 가장자리를 끌어 바꿉니다(두 번 누르면 3:2), ✕ 로 닫으면 다음 메시지 전까지 닫혀 있습니다. 팝업 창을 열 수 없을 때도 대화 옆에 엽니다.
- **서브에이전트 칸.** Claude 가 서브에이전트를 띄우면 pane 오른쪽에 카드가 쌓입니다. 채팅 화면에서는 대화 65 : 서브에이전트 35, 터미널 모드에서는 3:2 로 나뉩니다. 맡은 일, 지금 하는 단계, 편집 내용, 마지막 보고가 보이고, 끝난 카드는 다음 메시지 때 닫힙니다.
- **서브에이전트 파일 칸.** 채팅 화면에서 서브에이전트가 파일을 처음 고치면 파일 팝업 창에 그 서브에이전트만의 칸이 부모 칸 바로 뒤에 생기고(창이 닫혀 있으면 저절로 엶), 그 서브에이전트가 고치는 내용만 부모 칸의 두 배 속도로 입력되듯 보여 줍니다. 부모 칸은 서브에이전트의 변경을 다시 보여 주지 않습니다. 칸은 카드와 함께 다음 메시지 때 사라집니다. 같은 파일을 연 다른 대화의 칸은 그 변경을 따라 움직이지 않고 내용만 조용히 맞춥니다.
- **입력창.** 첫 줄에서 `↑`, 마지막 줄에서 `↓` 로 이 대화에서 보냈던 요청을 최신순으로 불러옵니다(쓰던 글은 `↓` 끝에서 돌아옴). `/` 로 시작하면 Claude Code 의 명령과 스킬 목록이 위로 뜨고, `↑` `↓` 로 고른 뒤 `Tab` 이나 `Enter` 로 채웁니다. 모델 메뉴 왼쪽의 effort 메뉴는 다음 답부터 생각 깊이를 바꿉니다(`max` 는 차례 사이에 Claude 를 다시 시작).
- **문맥과 한도 표시.** effort 메뉴 왼쪽에 터미널 상태 줄과 같은 `[ctx:3%] / [3h 43m 87%, 1d 14h 25m 25%]` 가 보입니다. `ctx` 는 이 대화가 모델 문맥을 얼마나 채웠는지(마지막 답이 읽은 양, 상태 줄과 같은 계산), 괄호 안은 5시간 한도와 주간 한도가 초기화될 때까지 남은 시간과 쓴 비율입니다(amux 가 5분마다 받아 오는 값). 50% 이상 노랑, 80% 이상 빨강이고, 마우스를 올리면 토큰 수가 보입니다. `ctx` 는 첫 답이 끝난 뒤부터 보이고, 터미널에서 넘겨받은 대화는 그 대화의 마지막 답으로 바로 보입니다.
- **직전 명령 띠.** 머리줄 바로 아래에 터미널 모드와 같은 "직전 명령" 띠가 보입니다. 터미널에서 친 명령과 채팅에서 보낸 메시지가 한 기록에 쌓이므로, 두 모드를 오가도 같은 목록이 보입니다. 띠를 누르면 보낸 순서대로(최신이 위) 펼쳐지고, `⚙ 설정` 의 "직전 명령 표시" 로 끕니다.
- **긴 대화.** 최근 요청 3번만 그리고, 맨 위로 올리면 앞부분을 저절로 더 불러옵니다. 대화가 길어져도 입력과 답이 느려지지 않게 하려는 것입니다.
- **복사.** 대화의 글을 끌어 선택하고 `Ctrl+C`(또는 `Ctrl+Shift+C`)로 복사합니다.
- **기본 채팅 모드.** `⚙ 설정` 의 "기본 채팅 모드" 를 켜면 새 워크스페이스와 새 탭이 채팅 화면으로 열립니다. 끄면 예전처럼 터미널로 열립니다.
- **파일 수정 팝업.** `⚙ 설정` 의 "파일 수정 팝업" 을 끄면 Claude 가 파일을 고쳐도 팝업 창과 대화 옆 파일 탭이 저절로 열리지 않습니다. 머리줄의 📂 나 ⧉ 로 직접 열었을 때만 보입니다.
- **`claude --resume` 목록.** 채팅의 새 대화에서 첫 메시지를 보내면, amux 가 먼저 보이지 않는 터미널에서 Claude Code 를 잠깐 켜 `/rename 워크스페이스/탭` 으로 이름을 붙인 뒤 그 대화로 채팅을 이어 갑니다(워크스페이스 `claude`, 탭 `chat` 이면 `claude/chat`). `claude -p` 로 시작한 대화는 터미널의 `claude --resume` 목록에 나오지 않기 때문입니다. 그래서 첫 메시지가 3~4초 늦게 출발합니다. 메시지 없이 닫은 채팅은 목록에 아무것도 남기지 않습니다. 신뢰를 승인하지 않은 폴더에서는 신뢰 확인 창에 대신 답하지 않으려고 이 단계를 건너뜁니다. 그 대화는 목록에는 없지만 `claude --resume "워크스페이스/탭"` 으로 열 수 있습니다. 숨은 터미널에 친 `/rename` 은 Claude Code 의 입력 기록에 남아, 그 폴더의 터미널 claude 에서 위 화살표를 누르면 보일 수 있습니다.
- **상태 표시.** Claude 가 일하는 도중에 보낸 메시지는 Claude Code 가 진행 중인 차례에 흡수하기도 합니다. 그래도 차례가 끝나면 "작업 중" 이 꺼집니다. 대화가 길어져 Claude Code 가 앞부분을 요약(compact)하면 "대화를 요약하는 중" 이 보이고, 끝나면 몇 토큰에서 몇 토큰으로 줄었는지 알려 줍니다. `[ctx]` 도 바로 내려갑니다.
- 대화 안의 "수정" 상자는 한 줄로 접힌 채 나옵니다(바뀐 내용은 파일 탭에 보이므로). 누르면 펼쳐지고, 실패한 편집만 저절로 펼쳐집니다.
- 터미널 모드에도 pane 툴바의 📂 로 파일 창을 열 수 있습니다. 다만 입력 중 모습은 없고, 도구 호출이 끝날 때마다 바뀐 내용을 다시 보여 줍니다.

### 하단 입력창

pane 맨 아래의 입력칸에 쓰는 동안에는 터미널에 아무 키도 들어가지 않아 읽던 스크롤이 그대로입니다. `Enter` 보내기, `Shift+Enter` 줄바꿈, `Ctrl+Enter` 제출 없이 입력만, `Esc` 터미널로, `Ctrl+Shift+E` 입력창과 터미널 오가기. 입력칸이 비어 있을 때 `/` `!` `#` `@` `↑` `↓` `Tab` 은 터미널로 바로 넘어가 Claude Code 의 자동완성과 메뉴가 그대로 동작합니다. Claude 가 권한이나 선택을 물으면 입력칸이 노랗게 바뀝니다.

### 마우스

| 하고 싶은 것 | 방법 |
|---|---|
| 새 워크스페이스 | 사이드바 `+ 새 워크스페이스` > 이름 Enter > 첫 탭 이름 Enter |
| 새 탭 | 탭바 오른쪽 `+` > 제목 입력 후 Enter |
| 탭 전환 / 이름 변경 / 순서 변경 / 닫기 | 클릭 / 더블클릭 / 드래그 / `×` 또는 휠 클릭 |
| 탭 안 분할 | pane 에 마우스를 올리면 상단 가운데 툴바의 ◫(오른쪽) ⬓(아래) |
| pane 재배치 | 툴바 ⠿ 를 끌어 같은 탭 안 다른 pane 의 상하좌우에 놓기 |
| 크기 조절 | 분할선 드래그, 더블클릭하면 50:50 |
| 이름 변경 / 닫기 | 사이드바 항목 우클릭 |
| 복사 / 붙여넣기 | 끌어서 선택하면 자동 복사 / 휠 클릭 또는 Ctrl+V |
| 글자 크기 | Ctrl+휠 또는 `⚙ 설정` 의 글꼴 크기 − ＋ |
| 직전 명령 칩, 하단 입력창, 기본 채팅 모드, 파일 수정 팝업 켜고 끄기 | `⚙ 설정` 의 토글 |
| 테마 | `⚙ 설정` 의 테마 목록 |
| 서버 열기 / URL 열기 | 사이드바 포트 칩(`:5173`) 클릭 / 터미널 안 링크 Ctrl+클릭 |

<img width="1846" height="1072" alt="image" src="https://github.com/user-attachments/assets/77ee872f-81ee-46f8-bb4b-8614405b5a4e" />

### 키보드

| 키 | 동작 |
|---|---|
| Ctrl+T / Ctrl+W | 새 탭 / 탭 닫기 (확인 창, Enter 로 확인) |
| Ctrl+Tab / Ctrl+Shift+Tab | 다음 / 이전 탭 |
| Alt+1…9 | N번째 탭 |
| Ctrl+Shift+N / Ctrl+Shift+W | 새 워크스페이스 / 워크스페이스 닫기 |
| Ctrl+PgUp / PgDn, Ctrl+Shift+1…9 | 워크스페이스 전환 / N번째 워크스페이스 |
| Ctrl+Shift+D / S | 탭 안에서 오른쪽 / 아래 분할 |
| Alt+방향키 | 탭 안 pane 사이 이동 |
| Ctrl+Shift+M | Claude 대화 화면 ↔ 터미널 (같은 세션을 이어 씀) |
| Ctrl+Shift+B | 브로드캐스트 (현재 탭의 pane 에 동시 입력) |
| Ctrl+Shift+P | 명령 팔레트 |
| Ctrl+Shift+H | 지난 Claude 대화 검색 |
| Ctrl+Shift+A | Mission Control 대시보드 |
| Ctrl+Shift+E | 하단 입력창 ↔ 터미널 |
| Ctrl+Shift+F | 스크롤백 검색 |
| Alt+Enter | 창 전체화면 켜기 / 끄기 (터미널에서 Claude Code 줄바꿈은 Shift+Enter) |
| Shift+Enter | 줄바꿈 (Claude Code 입력창, 하단 입력창 모두) |
| Ctrl+C / X / V | 복사(선택 시) / 잘라내기(선택 시) / 붙여넣기 |
| Ctrl+= / − / 0 | 글자 크기 |

### 에이전트 상태 칩

사이드바의 탭마다, 그리고 탭바의 색 점으로 상태가 늘 보입니다. 탭 안에 터미널이 여럿이면 가장 급한 상태가 탭의 상태가 됩니다(🟡 → 🟢 → 🔴 → 🔵 → 🟣 순).

| 칩 | 뜻 |
|---|---|
| 🔴 processing | 작업 중 |
| 🟢 processed | 작업이 끝났고 아직 안 봄 |
| 🔵 idle | 한가함 (끝난 것을 확인함) |
| 🟡 waiting | 입력 대기 (예: Claude 권한 질문) |
| 🟣 DONE | 검토 중. pane 툴바 맨 왼쪽 ✓ 로 직접 고정 |

앞의 넷은 amux 가 자동으로 판정합니다. Claude Code 는 훅을 깔면 정확하고(아래), 일반 명령은 출력 모양으로 짐작합니다. 메인 Claude 는 한가해도 서브에이전트가 아직 일하는 중이면 🔴 processing 으로 보입니다. DONE 은 고정된 동안 무엇도 바꾸지 못하고, ✓ 를 다시 누르면 풀립니다. 재시작해도 고정이 남습니다.

<img width="1846" height="1072" alt="image" src="https://github.com/user-attachments/assets/1812209b-cf5c-43de-ac5a-8a1f8b88f7c5" />

### 테마

`⚙ 설정` 의 테마 목록에서 38종을 고릅니다(Tokyo Night 기본, Dracula, Catppuccin, Gruvbox, Nord, Solarized, One Dark/Light, Rosé Pine, Everforest, Kanagawa, GitHub 등). 터미널 16색과 앱 전체 색이 함께 바뀌고 저장됩니다.

<img width="168" height="221" alt="image" src="https://github.com/user-attachments/assets/656cc4c4-9581-4f42-8235-c276346ab5ff" />

## Claude Code 상태 연동 (권장)

```bash
python3 scripts/install-claude-hooks.py
```

`~/.claude/settings.json` 에 훅을 합쳐 넣습니다(백업을 먼저 만듭니다). 상태 칩, 알림, 세션 복구의 대화 이어가기가 이 훅으로 정확해집니다. 이미 돌던 Claude 세션은 다시 시작해야 적용됩니다. 매핑은 [docs/claude-hooks.md](docs/claude-hooks.md).

## CLI

pane 안에서는 인자 없이 자기 pane 을 가리킵니다(`AMUX_PANE_ID` 상속).

```bash
amux ls                          # 워크스페이스 > 탭 > pane 목록
amux ws create --tab-name 작업    # 새 워크스페이스 (첫 탭 이름까지)
amux tab new --name 빌드          # 현재 워크스페이스에 새 탭
amux tab focus t-3fa2c1          # 탭 전환
amux tab rename t-3fa2c1 배포     # 탭 이름 변경
amux tab close t-3fa2c1          # 탭과 그 안 pane 전부 닫기
amux split --right               # 현재 pane 을 오른쪽으로 분할
amux send 'git status' --enter   # 텍스트 입력
amux send-keys C-c               # 키 입력 (tmux 식 이름)
amux read-screen p-3fa2c1        # 다른 pane 화면 읽기
amux notify --kind done --title 빌드 --body 완료
```

소켓은 `$XDG_RUNTIME_DIR/amux/amux.sock`(macOS 는 `/tmp/amux-$UID/amux.sock`)이고, NDJSON JSON-RPC 2.0 입니다(`socat` 으로 디버깅).

## 개발

```bash
# 필요: rustup, bun, Tauri 의존성 (리눅스 libwebkit2gtk-4.1-dev 등, macOS Xcode Command Line Tools)
bun install
bun run tauri dev        # 개발 실행 (HMR)
cargo test --workspace   # Rust 테스트
cargo build --release -p amux-cli   # .deb 가 target/release/amux 를 /usr/bin/amux 로 넣으므로 먼저
bun run tauri build      # 릴리스 번들 (리눅스 .deb, macOS .app/.dmg, 윈도우 NSIS)
```

구조: `crates/amux-protocol`(공유 타입), `crates/amux-core`(엔진: PTY, 터미널 상태, 알림, 소켓 서버), `crates/amux-cli`(CLI), `src-tauri`(앱 셸, 채팅, 파일 창), `src`(Svelte 화면).

## 변경 내역

자세한 기록은 [`CHANGELOG.md`](CHANGELOG.md) 에 있습니다.

- **미출시 (main)**: Claude 대화 화면(파일 실시간 보기, 파일 팝업 창, 서브에이전트 칸과 서브에이전트 파일 칸, 터미널과 세션 이어 쓰기, 이전 요청 불러오기, `/` 메뉴, effort 메뉴, 문맥과 한도 표시, 직전 명령 띠), 설정을 `⚙` 하나로, 대기 중 화면 갱신 줄여 배터리 절약, 닫기 전 확인, 지난 대화 검색, 구독 한도 공용 조회, macOS 지원, 세션 저장과 복구, 한글 입력 중복 수정, 탭 계층, 하단 입력창
- **v0.5.0**: 윈도우 지원, 빈 시작과 직전 명령 칩, 🟣 DONE 상태, Shift+Enter 줄바꿈 수정
- **v0.4.0**: Mission Control, 브로드캐스트, 명령 팔레트, 지금 봐야 할 에이전트
- **v0.3.0**: 테마 38종, 알림과 상태 다듬기
- **v0.2.0**: dock 배지
- **v0.1.0**: 첫 릴리스
