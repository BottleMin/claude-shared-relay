# Claude Shared Relay

[English](README.md) · [AI 설치 프롬프트](AI_PROMPT.md) · [문제 해결](docs/COMPATIBILITY.md) · [시험 근거](docs/TESTING.md)

Claude Code 대화 하나를 공식 VS Code 확장과 터미널에서 동시에 쓰고, VS Code를 꺼도 서버에서 계속 돌게 합니다.

```text
VS Code 공식 확장 ── stdio ── claude-relay ──┐
터미널 ────────── claude-relay attach ───────┼── Unix socket ── relay 데몬 ── claude
다른 VS Code 창 ─────────────────────────────┘                  (대화마다 하나)
```

같은 대화를 VS Code와 공식 `claude`에서 번갈아 열어도 "also open in VS Code" 경고가 뜨거나 막히지 않습니다. 여는 쪽이 대화를 가져갑니다. VS Code를 닫고 하던 일이 끝나면 대화는 tmux의 공식 `claude`로 넘어갑니다. VS Code에서 다시 열면 돌아옵니다.

원래는 확장이 `claude`를 직접 실행해서 창을 닫으면 작업도 끝납니다. 여기서는 작은 데몬이 `claude`를 붙잡고 있고, 화면들은 거기에 붙기만 합니다. 메시지, 답변, 권한 요청, 질문이 모든 화면에 나오고, 요청에는 먼저 답한 쪽이 적용됩니다. Claude Code의 공식 설정 `claudeCode.claudeProcessWrapper`를 쓰며, 공식 확장 파일을 고치거나 네트워크 포트를 열거나 로그인 정보를 건드리지 않습니다.

![왼쪽은 실행 중인 대화 목록, 가운데는 터미널, 오른쪽은 공식 Claude Code 확장](docs/screenshot.png)

**Linux 서버나 컨테이너에서 자기 계정을 쓰는 한 사람**을 위한 도구입니다. 구독이나 API를 나눠 쓰는 프록시가 아닙니다.

> Anthropic과 관련 없는 비공식 시제품입니다. Claude와 Claude Code는 Anthropic의 상표입니다.

## 서버나 컨테이너에 설치

Linux여야 하고, VS Code로 그 서버에 한 번 이상 접속했어야 하며, 거기에 공식 Claude Code 확장이 설치되고 로그인되어 있어야 합니다. Node.js 18 이상이 없으면 VS Code Server에 들어 있는 것을 씁니다.

**AI에게 맡기기:** 서버에서 이 저장소를 받은 뒤 [AI_PROMPT.md](AI_PROMPT.md)의 한 단락을 Claude Code에 붙여넣으세요.

**직접 하기:**

```sh
git clone https://github.com/BottleMin/claude-shared-relay.git
cd claude-shared-relay
sha256sum -c SHA256SUMS
./relay/claude-relay doctor
```

마지막 줄에 `✓ ready`가 나와야 합니다. 아니면 [문제 해결 표](docs/COMPATIBILITY.md)를 보세요. 그다음 서버에 연결된 VS Code 창에서 **Extensions: Install from VSIX...** 를 실행해 `dist/claude-shared-relay.vsix`를 고릅니다.

**켜기:** 알림에서 **켜기**를 누르거나 아래쪽 상태 표시줄의 **Relay 꺼짐**을 누르세요. 창을 새로 고치면 진행 중인 Claude 작업이 끊기니, 작업이 없을 때 하세요.

**터미널의 `claude`도 연결하기:** 서버의 `~/.bashrc`(zsh면 `~/.zshrc`) 끝에 이 줄을 넣고 터미널을 새로 엽니다. 넣지 않으면 터미널에서 열 때 공식 경고가 그대로 뜹니다. 확장을 지울 때는 이 줄도 지우세요.

```sh
claude() { "$HOME/.claude-relay/app/claude-relay" claude "$@"; }
```

## 사용

- **VS Code:** Claude Code를 평소처럼 씁니다. 왼쪽 **Claude Relay** 아이콘에 실행 중인 대화가 나오고, 작업 중인지 답을 기다리는지 보입니다. 누르면 공식 확장에서 열리고, 옆의 아이콘으로 터미널에서 열거나 종료합니다.
- **터미널의 공식 `claude`:** VS Code에서 하던 대화를 `claude --resume`, `claude -c`, `/resume`으로 평소처럼 엽니다. VS Code 쪽이 작업 중이면 끝날 때까지 기다렸다가 엽니다. VS Code에서 다시 입력하거나 대화를 열면 돌아갑니다.
- **relay의 터미널 화면** (tmux 포함). VS Code와 동시에 볼 때 씁니다:

  | 명령 | |
  | --- | --- |
  | `claude-relay attach [id]` | 실행 중인 대화에 붙기. 꺼진 대화면 다시 켜기 |
  | `claude-relay new` | 새 대화 시작. 확장의 대화 기록에서 열면 함께 쓸 수 있음 |
  | `claude-relay list` | 실행 중인 대화와 붙어 있는 화면 |
  | `claude-relay stop <id>` 또는 `--all` | 종료. 기록은 남음 |

  `Esc` 중단, `Ctrl+D` 나가기(대화는 계속 돎), 권한 요청은 `y` / `n` / `a`(앞으로도 허용)로 답합니다. 명령을 찾지 못하면 `~/.local/bin`을 PATH에 넣으세요.
- **VS Code를 닫은 뒤:** 하던 답변은 relay가 끝까지 돌립니다. 그 뒤 1분 동안 아무 화면도 붙지 않으면 tmux 세션 `claude`의 새 창에서 공식 `claude`가 같은 대화를 이어갑니다. `tmux attach -t claude`나 `claude-relay attach`로 엽니다. VS Code에서 그 대화를 다시 열면 tmux의 `claude`를 끝내고 이어받습니다.
- **휴대폰:** Claude 창에서 `/remote-control`을 실행합니다. 요청이 `claude`까지 가는 것은 확인했지만 실제 휴대폰 연결은 아직 확인되지 않았습니다. 해보신 분은 결과를 알려주세요.

### 알아둘 점

- VS Code와 공식 `claude`는 번갈아 쓰는 것이지 동시에 보는 것이 아닙니다. 한 대화를 쓰는 `claude`는 늘 하나입니다. 터미널에서 나눈 말은 VS Code에서 대화를 다시 열어야 화면에 보입니다.
- 터미널의 `claude`가 쉬고 있을 때 VS Code에서 열면 그 `claude`를 끝냅니다. 쓰다 만 글은 사라집니다. 작업 중이거나 답을 기다리면 끝내지 않고 VS Code에 이유를 보여줍니다.
- 작업 중인 대화를 `claude` 안의 `/resume`으로 열면 기다리지 못하고 경고가 뜹니다. `/exit`한 뒤 `claude --resume`으로 여세요. `--settings`를 직접 넘길 때도 `/resume`은 넘겨받지 못합니다.
- tmux로 넘기지 않는 때: 답변 중, 승인이나 질문에 답을 기다리는 중, 백그라운드 명령이나 하위 에이전트가 도는 중, Remote Control이 켜진 때, tmux가 없는 때. 그동안은 relay가 계속 돌립니다.
- tmux의 `claude`가 작업 중이거나 답을 기다리면 VS Code에서 열 수 없고, 이유가 나옵니다. 끝난 뒤 다시 여세요. 되가져올 때 tmux에 쓰다 만 글은 사라집니다.
- 기록만 열어 보고 닫은 대화는 tmux로 넘기지 않고 1분 뒤 끝냅니다.
- 넘기기를 끄려면 `claudeCode.environmentVariables`에서 `CLAUDE_RELAY_TMUX`를 `0`으로 둡니다. 다른 값은 tmux 세션 이름이 됩니다. 기다리는 시간은 `CLAUDE_RELAY_TMUX_SECONDS`로 바꿉니다.
- relay의 터미널 화면은 공식 CLI가 아니라서 그 메뉴와 단축키는 없습니다.
- 작업 중인 대화에 다시 붙을 때 10초쯤 걸릴 수 있습니다.
- 켜져 있는 동안 확장이 VS Code 터미널과 열린 탭을 읽는 기능은 꺼집니다. 이 설정을 쓰면 Claude Code가 끄는 기능입니다.
- 터미널에서 시작한 대화에서는 편집기의 오류 목록을 읽지 못합니다.
- tmux로 넘어가지 않은 대화는 화면 없이 24시간 쉬면 끝납니다. `claudeCode.environmentVariables`의 `CLAUDE_RELAY_IDLE_HOURS`로 바꿉니다. `0`이면 끝내지 않습니다.
- 컨테이너가 멈추면 모두 멈춥니다. 기록은 남습니다.
- 확장과 `claude` 사이의 통신은 공개 규격이 아니라서 Claude Code 업데이트로 깨질 수 있습니다.

## 되돌리기와 업데이트

1. **Claude Relay: 끄기**를 실행하고 창을 새로 고칩니다. 이전 설정으로 돌아갑니다.
2. 확장 탭에서 **Claude Shared Relay**를 제거합니다.
3. 파일까지 없애려면 `~/.claude-relay`를 지웁니다. `~/.claude`의 대화 기록은 그대로입니다.

업데이트는 새 VSIX를 설치하고 창을 새로 고치면 됩니다. 돌고 있던 대화는 끝날 때까지 이전 코드로 돕니다. Claude가 시작되지 않으면 relay를 끄세요. 원래 방식으로 돌아갑니다.

## 보안

소켓과 상태 파일은 `~/.claude-relay`에 있고 본인만 읽을 수 있습니다. 같은 사용자로 도는 프로세스는 소켓으로 대화를 조작할 수 있는데, `claude`를 직접 실행할 수 있는 것과 같은 수준입니다. relay 로그에는 대화 내용을 남기지 않습니다.

## 개발

[재현 방법과 한계](docs/TESTING.md)를 보세요. `npm test`는 실제 `claude`를 가짜 API로 시험하므로 비용이 들지 않습니다. 문제를 알릴 때는 `claude-relay doctor --json` 결과와 가짜 대화로 재현한 순서를 적어주세요. 올리기 전에 개인 경로가 없는지 확인하고, 대화 기록과 토큰은 올리지 마세요.

[MIT](LICENSE). 재연결 방식은 [Agent View](https://github.com/tuscheteam/agent-view)를, 아이디어와 저장소 구성은 [Codex Shared Relay](https://github.com/CherryQii/codex-shared-relay)를 참고했습니다. 고지는 [THIRD_PARTY.md](THIRD_PARTY.md)에 있습니다.
