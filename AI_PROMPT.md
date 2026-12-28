# 서버의 AI에게 줄 프롬프트 · Prompt for the AI on your server

이 저장소를 서버나 컨테이너에 받은 뒤, 받은 폴더에서 Claude Code나 터미널을 쓸 수 있는 다른 AI를 열고 아래 한 단락을 그대로 붙여넣으세요.

```sh
git clone https://github.com/BottleMin/claude-shared-relay.git
cd claude-shared-relay
```

## 한국어

> 지금 Linux 사용자에게 이 Claude Shared Relay를 설치해줘. 공식 Claude Code VS Code 확장과 터미널이 같은 대화를 쓰고, VS Code를 꺼도 대화가 계속 돌게 하는 게 목적이야. 먼저 `./relay/claude-relay doctor --json`과 `sha256sum -c SHA256SUMS`를 실행하고, 결과에 나온 문제만 `docs/COMPATIBILITY.md`의 해당 줄에서 찾아봐. 컴퓨터 전체를 뒤지거나 `~/.claude`의 대화 기록과 로그인 정보를 열지 마. `ready`가 true면 doctor가 알려준 `code_server`로 `"<code_server>" --install-extension dist/claude-shared-relay.vsix`를 실행하고, doctor를 다시 돌려 `relay_extension`에 버전이 나오는지 확인해. 거기까지만 하고 켜는 건 내가 VS Code에서 직접 할게. sudo, 네트워크 포트 열기, 공식 확장 파일 수정, 설정 파일 직접 편집, 실행 중인 Claude나 VS Code 프로세스 종료는 하지 마. 다른 wrapper가 설정돼 있거나, 이미 설치된 버전을 바꾸거나, 코드를 고쳐야 하면 먼저 영향을 설명하고 내 답을 기다려. 마지막에는 실제로 된 것, 확인하지 못한 것, VS Code에서 내가 누를 것, 되돌리는 방법을 짧게 정리해줘. 켜면서 창을 새로 고치면 진행 중인 Claude 작업이 끊긴다는 것도 알려주고, 네가 지금 그 창에서 돌고 있다면 특히 분명히 말해줘. 토큰, 키, 대화 내용은 출력하지 마.

## English

> Install this Claude Shared Relay for the current Linux user. The goal is one Claude Code conversation shared by the official VS Code extension and a terminal, which keeps running after VS Code closes. Start with `./relay/claude-relay doctor --json` and `sha256sum -c SHA256SUMS`, and look up only the reported problems in `docs/COMPATIBILITY.md`. Do not scan the machine, and do not open the transcripts or sign-in data in `~/.claude`. If `ready` is true, run `"<code_server>" --install-extension dist/claude-shared-relay.vsix` with the `code_server` path from doctor, then run doctor again and check that `relay_extension` shows a version. Stop there. I will turn the relay on myself in VS Code. Do not use sudo, open network ports, change the official extension's files, edit settings files by hand, or stop running Claude or VS Code processes. If another wrapper is configured, an installed version would be replaced, or code has to change, explain the effect and wait for my answer. Finish with a short report: what worked, what you could not verify, what I should click in VS Code, and how to undo it. Tell me that the window reload when turning it on interrupts running Claude tasks, and say so clearly if you are running in that window yourself. Do not print tokens, keys or conversation content.

## 설치 뒤 확인을 맡길 때 · Checking it afterwards

> `~/.claude-relay/app/claude-relay doctor --json`과 `~/.claude-relay/app/claude-relay list`로 relay가 켜졌는지 봐줘. 문제가 있으면 `docs/COMPATIBILITY.md`에서 해당 줄을 찾아 원인과 내가 할 일을 알려줘. 대화는 종료하지 마.

> Use `~/.claude-relay/app/claude-relay doctor --json` and `~/.claude-relay/app/claude-relay list` to check that the relay is on. If something is wrong, find the matching row in `docs/COMPATIBILITY.md` and tell me the cause and what to do. Do not stop any conversation.
