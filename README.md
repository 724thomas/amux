<div align="center">

# amux

### AI 코딩 에이전트 군단을 한 화면에서 지휘하는 터미널

Claude Code 를 몇 개를 띄우든, 지금 내 손이 필요한 하나를 놓치지 않습니다.<br>
Linux · macOS · Windows

[다운로드](https://github.com/724thomas/amux/releases) · [설치](#설치) · [사용 설명서](docs/guide.md) · [변경 내역](CHANGELOG.md)

<img src="docs/media/hero.gif" alt="세 에이전트에게 연달아 일을 맡기고, 상태 칩과 Mission Control 로 한꺼번에 지켜보는 amux" width="100%">

<sub>실제 화면입니다. 세 에이전트에게 일을 나눠 주는 데 10초, 나머지는 amux 가 지켜봅니다. (작업 구간 6배속)</sub>

</div>

## 이런 터미널입니다

- **🚦 기다리는 에이전트가 먼저 보입니다.** 모든 pane 에 상태가 붙습니다: 🔴 작업 중 · 🟡 입력 대기 · 🟢 끝남(안 봄) · 🔵 한가함 · 🟣 검토 중. 사이드바의 **지금 봐야 할 에이전트** 가 손 갈 곳부터 줄을 세우고, 데스크톱 알림이 따라옵니다.
- **⚡ 몇 개든 병렬로.** 워크스페이스 › 탭 › 분할 pane, 개수 제한 없음. 안 보이는 탭도 계속 돌고, 브랜치 · 폴더 · 열린 포트가 사이드바에 따라붙습니다. 포트를 누르면 바로 브라우저.
- **💬 Claude 를 채팅으로.** `Ctrl+Shift+M` 한 번이면 터미널의 Claude Code 가 대화 화면이 됩니다. 답 안에 다이어그램을 그리고, 고치는 파일이 옆 창에 타이핑되듯 흐르고, 서브에이전트는 카드로 따로 일합니다. 다시 누르면 같은 세션 그대로 터미널.
- **♻️ 꺼도 그대로.** 다시 켜면 워크스페이스, 분할, 폴더, Claude 대화까지 클릭 한 번에 돌아옵니다.
- **🛰 한눈에 전부.** `Ctrl+Shift+A` Mission Control 이 모든 에이전트를 한 판에 띄웁니다. 여러 pane 에 한 번에 치는 브로드캐스트, 명령 팔레트, 지난 Claude 대화 검색, 모든 세션이 같은 숫자를 보는 구독 한도(5시간 · 주간)까지.
- **👤 계정도 칸마다.** Claude 계정을 여러 개 등록해 두고 pane 마다 골라 씁니다. 탭 이름 앞의 색 동그라미가 어느 계정인지 알려 주고, 계정마다 남은 한도가 보이며, 하던 대화를 다른 계정으로 이어 갈 수도 있습니다.
- **⏰ 시각을 정해 두고 시키기.** "평일 아침 9시에 밤사이 변경 요약" 처럼 되풀이되는 일을 예약해 둡니다. 먼저 실행할 명령의 결과가 지난번과 같으면 Claude 를 켜지 않아 토큰이 들지 않습니다. 결과는 보던 화면을 건드리지 않고 뒤에서 탭으로 열리고, 끝나면 알림이 옵니다.
- **🤖 에이전트가 에이전트를.** `amux` CLI 로 탭을 열고, 나누고, 명령을 보내고, 다른 pane 의 화면을 읽습니다. pane 안의 Claude 도 똑같이 씁니다.

그 밖에 긴 출력을 읽는 중에도 화면이 튀지 않는 하단 입력창, pane 마다 마지막으로 보낸 명령을 붙여 두는 직전 명령 칩, 쌓인 git 작업 폴더를 지워도 되는지 이유와 함께 보여 주는 목록, 테마 38종이 있습니다.

## 이렇게 씁니다

아래 네 장면도 실제 화면입니다. GIF 세 장면은 속도를 바꾼 구간 오른쪽 아래에 배속을 표시했습니다. Claude 가 일하는 구간은 6배속이고, 터미널에서 Claude Code 가 켜지기를 기다린 20여 초는 잘라 냈습니다. 서브에이전트 20개 장면은 배속 없이 초당 60프레임으로 찍은 영상이라, 눌러야 재생됩니다.

### 채팅 한 번에 서브에이전트 셋, 파일 창엔 네 파일

<img src="docs/media/demo-chat-subagents.gif" alt="대화 화면에서 보낸 한 문장에 Claude 가 서브에이전트 셋을 띄우고, 따로 띄운 파일 창에서 세 파일이 동시에 고쳐지는 amux" width="100%">

<sub>대화 화면에 한 문장을 보내면 Claude 가 <code>__init__.py</code> 를 직접 쓰고, 나머지 세 파일은 haiku 서브에이전트 셋에게 한꺼번에 맡깁니다. 서브에이전트는 대화 옆 카드로 일하고, 따로 띄운 파일 창에는 네 파일이 나란히 열려 서브에이전트 셋이 맡은 세 파일이 동시에 고쳐집니다.</sub>

### 서브에이전트 20개가 동시에, 파일 창엔 21칸

https://github.com/user-attachments/assets/7514bf08-be5c-4992-947f-5d3887fac1dc

<sub>모듈 20개에 JSDoc, 입력 검사, 테스트를 붙이는 일을 대화 화면에서 한 번에 맡기면, Claude 가 sonnet 서브에이전트 20개를 한 메시지로 띄웁니다. 이 장면의 저장소는 CLAUDE.md 에 "한 번에 한 곳씩 고친다" 는 규칙을 두어, 서브에이전트가 함수 하나씩 작게 나눠 고칩니다. 그래서 1분 가까이 파일 창 21칸(대화 1칸, 서브에이전트 20칸)에서 고쳐지는 줄이 쉬지 않고 바뀝니다. 미리 써 둔 요청을 보내기 직전부터 정리 글이 끝날 때까지 87초를 배속 없이 초당 60프레임으로 담았습니다. 칸 21개가 한 화면에 들어가도록 2560x1440 화면에서 찍어 글씨가 다른 장면보다 작습니다.</sub>

### 터미널에서 시작해 채팅으로, 다시 터미널로

<img src="docs/media/demo-cli-to-chat.gif" alt="터미널의 Claude Code 에 일을 맡긴 뒤 같은 세션을 대화 화면으로 바꿔 이어 가고 다시 터미널로 돌아오는 amux" width="100%">

<sub>터미널의 Claude Code 에게 가격표의 월간/연간 토글을 맡기고, <code>Ctrl+Shift+M</code> 으로 같은 세션을 대화 화면으로 바꿔 배지 하나를 더 부탁한 뒤 다시 터미널로 돌아옵니다. 그동안 고쳐지는 <code>index.html</code> 과 <code>styles.css</code> 는 파일 창 한 칸에서 한 줄씩 보입니다.</sub>

### 터미널 Claude 의 서브에이전트도 카드로

<img src="docs/media/demo-cli-subagents.gif" alt="터미널의 Claude Code 가 띄운 서브에이전트 둘이 터미널 오른쪽 카드에서 각자 코드를 고치는 amux" width="100%">

<sub>하단 입력창으로 보낸 한 문장에 터미널의 Claude Code 가 라우트마다 서브에이전트를 하나씩 띄웁니다. 파일 창 없이도 터미널 오른쪽 카드에 둘이 고치는 코드가 따로 쌓이고, 둘 다 끝나면 Claude 가 테스트 11개를 한 번 돌려 결과를 정리합니다.</sub>

## 둘러보기

<img src="docs/media/overview.png" alt="한 탭에서 세 에이전트와 API 서버가 함께 도는 amux 화면" width="100%">

<sub><b>한 탭, 네 칸</b> · 하나는 끝났고(🟢), 하나는 내 승인을 기다리고(🟡), 하나는 브라우저로 결과를 확인하는 중(🔴). 옆 칸의 API 서버는 에이전트가 붙인 rate limiter 대로 429 를 돌려줍니다.</sub>

<img src="docs/media/chat.png" alt="Claude 대화 화면: 답 안의 다이어그램과 오른쪽 서브에이전트 보고" width="100%">

<sub><b>대화 화면</b> · 답 안의 mermaid 다이어그램, 오른쪽엔 서브에이전트의 접근성 점검 보고, 머리줄엔 문맥 · 구독 한도 · effort · 모델</sub>

<table>
<tr>
<td width="50%" valign="top"><img src="docs/media/files.gif" alt="Claude 가 고치는 줄이 입력되듯 흐르는 파일 창"><br><sub><b>파일 창</b> · Claude 가 고치는 줄이 입력되듯 흐릅니다</sub></td>
<td width="50%" valign="top"><img src="docs/media/mission-control.png" alt="모든 에이전트의 상태를 링 하나씩으로 보여 주는 Mission Control"><br><sub><b>Mission Control</b> · 에이전트마다 링 하나, 색이 곧 상태</sub></td>
</tr>
</table>

<img src="docs/media/themes.png" alt="같은 화면을 여섯 가지 테마로" width="100%">

<sub><b>테마 38종</b> · Tokyo Night, Catppuccin, Gruvbox, Rose Pine, Kanagawa, Everforest … 앱과 터미널 16색이 함께 바뀝니다</sub>

## 설치

[**Releases**](https://github.com/724thomas/amux/releases) 에서 OS 에 맞는 설치본을 받습니다.

| OS | 설치 | 자세히 |
|---|---|---|
| Ubuntu / Debian | `sudo apt install ./amux_<버전>_amd64.deb` | [ubuntu_install.md](ubuntu_install.md) |
| Windows 10 / 11 | `amux_<버전>_x64-setup.exe` 실행 | [windows_install.md](windows_install.md) |
| macOS | `scripts/install-macos.sh` (소스에서 빌드) | [macos_install.md](macos_install.md) |

릴리스에 내 OS 설치본이 없으면 각 문서의 소스 빌드를 따르세요. 세 문서 모두 그 OS 의 Claude Code 에게 통째로 붙여 넣으면 설치부터 실행까지 해 주도록 쓰여 있습니다.

**Claude Code 연동 (권장).** 상태 칩, 알림, 세션 복구의 대화 이어가기가 이 훅으로 정확해집니다. 이미 돌던 Claude 는 다시 시작하면 적용됩니다.

```bash
python3 scripts/install-claude-hooks.py
```

## 자주 쓰는 키

| 키 | 동작 |
|---|---|
| `Ctrl+Shift+N` / `Ctrl+T` | 새 워크스페이스 / 새 탭 |
| `Ctrl+Shift+D` / `Ctrl+Shift+S` | 오른쪽 / 아래로 분할 |
| `Ctrl+Shift+M` | Claude 대화 화면 ↔ 터미널 |
| `Ctrl+Shift+A` | Mission Control |
| `Ctrl+Shift+B` | 브로드캐스트 (탭의 모든 pane 에 같은 입력) |
| `Ctrl+Shift+P` | 명령 팔레트 |
| `Ctrl+Shift+H` | 지난 Claude 대화 검색 |

전체 단축키와 마우스 조작은 [사용 설명서](docs/guide.md#키보드)에 있습니다.

## CLI

pane 안에서는 인자 없이 자기 pane 을 가리킵니다.

```bash
amux tab new --name 빌드          # 새 탭
amux split --right               # 지금 pane 을 오른쪽으로 분할
amux send 'npm test' --enter     # 명령 보내기
amux read-screen p-3fa2c1        # 다른 pane 의 화면 읽기
amux notify --kind done --title 빌드 --body 완료
```

전체 명령은 [사용 설명서 › CLI](docs/guide.md#cli).

## 개발

Tauri 2 (Rust) + Svelte 5 + xterm.js.

```bash
bun install
bun run tauri dev        # 개발 실행 (HMR)
cargo test --workspace   # Rust 테스트
```

빌드 순서와 구조는 [사용 설명서 › 개발](docs/guide.md#개발), 버전별 변경은 [CHANGELOG.md](CHANGELOG.md).
