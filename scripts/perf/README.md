# 시험과 측정 스크립트

amux 를 고칠 때 돌리는 스크립트 모음이다. 빌드나 설치에는 쓰이지 않는다. 예전에는 git 이 관리하지 않는
`target/perf` 에 있어서 `cargo clean` 한 번에 사라질 수 있었다.

| 묶음 | 하는 일 |
|---|---|
| `accounts/run.py` + `e2e-accounts.ts` | 보이지 않는 데스크톱에서 amux 를 따로 하나 띄워 계정 기능을 처음부터 끝까지 눌러 본다. 로그인과 API 는 가짜(`setup.py`, `mock_api.py`)라 토큰을 쓰지 않는다. 다른 시험이 `import run` 으로 가져다 쓸 수 있다 |
| `schedules_run.py` + `e2e-schedules.ts`, `e2e-schedules-ui.ts` | 같은 방법으로 예약 실행을 눌러 본다. 어느 단계끼리 한 번에 부르는지는 파일 머리말에 있다 |
| `worktrees_run.py` + `e2e-worktrees.ts` | 같은 방법으로 작업 폴더 목록과 지우기를 눌러 본다. 지우는 폴더는 그 자리에서 만든 연습용 저장소의 것이다 |
| `e2e-*.ts` + `vite.e2e.config.ts` | 화면을 직접 움직이는 시험. `VITE_AMUX_E2E` 로 하나를 고른다 |
| `*-probe.py`, `*_probe.py`, `tui-*.py`, `resume-picker.py`, `absorb-test.py` | Claude Code 가 실제로 어떻게 움직이는지 확인한다. 진짜 `claude` 를 띄우는 것이 많으니 토큰을 쓰는지 파일 머리말을 먼저 읽는다 |
| `*_check.ts` | 녹화해 둔 채팅 줄을 `reducer.ts` 에 다시 넣어 맞는지 본다 (`bun scripts/perf/turns_check.ts`). `schedule_check.ts` 는 예약의 날짜 계산과 문장을 본다 |
| `wk_*.py`, `cpu_*.py`, `idle_ab.sh` | WebKitGTK 의 그리기 비용과 CPU 사용량을 잰다 |
| `demo/` | README 영상을 찍는다. `headless.sh` 가 보이지 않는 GNOME 을 띄우고 `stop-headless.sh` 가 끝낸다. 영상에 계정 글자가 남았는지 보는 `verify-account.py` 는 그 글자를 담고 있어서 여기에 두지 않는다(`target/perf/demo`) |

- 시험이 만드는 결과물과 연습용 폴더(`subs-proj`, `xsess-proj`, `ready-test`, 녹화)는 `target/perf` 에
  둔다. 새로 받은 저장소에는 없으므로 필요할 때 만든다. `subs-proj` 는 여기 있는 네 파일을
  `target/perf/subs-proj` 로 복사하고 `git init` 을 하면 된다.
- 사용 중인 amux 의 소켓, 배치, 예약을 건드리지 않는다. 새 스크립트도 `AMUX_SOCKET`, `AMUX_SESSION_FILE`,
  `HOME` 을 따로 준다. `HOME` 을 그대로 써야 하면 `AMUX_SCHEDULES_FILE` 을 준다(`demo/trial.sh`). 주지 않으면
  등록해 둔 예약이 시험용 amux 에서 실행될 수 있다.
