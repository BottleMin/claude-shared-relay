# Compatibility field guide · 문제 해결 표

Run `./relay/claude-relay doctor --json` in the cloned folder, or `~/.claude-relay/app/claude-relay doctor --json` after the relay was turned on. It only reads. It never opens transcripts or sign-in data. `ready: true` means nothing blocks the installation. Entries in `problems` with `blocks: false` are notes.

## Fields

| Field / problem | What to check · 확인할 것 |
| --- | --- |
| `system` | Linux only. macOS is untested, Windows is not supported. 내 PC가 아니라 서버나 컨테이너 안에서 실행하세요 |
| `node` | 18 or newer. Point `CLAUDE_RELAY_NODE` at an existing newer one. Without any on `PATH`, the relay looks in VS Code Server. 시스템 Node를 바꿀 필요는 없습니다 |
| `code_server: null` | Connect to this host with VS Code once. For another location pass `--server-root /absolute/path` or set `VSCODE_AGENT_FOLDER`. The newest server is chosen. 컨테이너 안에서 쓴다면 컨테이너에 연결된 창이어야 합니다 |
| `claude_extension: null` | Install the official extension in the window connected to this host. An installation on your PC does not count. 확장 탭에서 "Install in SSH/Container"로 설치하세요 |
| `claude_extension_version` | A note. Compare it with `tested_with`. If something fails after an update, turn the relay off and open an issue. 업데이트 뒤 문제가 생기면 먼저 끄세요 |
| `relay_extension: null` after installing | The VSIX went to another host or profile. Install it from the connected window. 창을 새로 고친 뒤 확장 탭에서 확인하세요 |
| `relay: "off"` | Turn it on in VS Code. This is a choice for the person, not for a script. 상태 표시줄의 **Relay 꺼짐**을 누르세요 |
| `relay: "other"` | `wrapper` shows the program that is configured now, such as a company launcher. Turning the relay on asks first and turning it off restores it. Ask whoever set it. 회사에서 정한 것이면 바꾸지 마세요 |
| `socket_folder_private: false` | `~/.claude-relay/run` must belong to you with mode 700. Do not loosen it. 다른 사용자와 폴더를 공유하지 마세요 |
| `tmux: null` | A note. Without tmux, conversations stay in the relay after VS Code closes. 넘기려면 서버에 tmux를 설치하세요 |
| `other_claude_chats` | Conversations open in the regular `claude` command or in a window without the relay. They are left alone. `/exit` them to move them over. 강제로 끄지 마세요 |

## Symptoms

| Symptom · 증상 | Cause and fix · 원인과 해결 |
| --- | --- |
| "이 대화는 터미널(프로세스 …)에서 열려 있습니다" | The regular CLI has this conversation. Leave it there with `/exit`, then open it again |
| "This conversation is also open in VS Code" | The `claude` function from the README is missing in that shell (`type claude` shows it), the VS Code window runs without the relay, or the conversation was still working when you used `/resume`. 함수를 넣고 터미널을 새로 여세요 |
| "업데이트 전의 relay 가 쥐고 있습니다" | The conversation still runs on an older version. End it with `claude-relay stop <id>` when it is idle, then open it again. The transcript stays |
| "다른 claude(프로세스 N)에서 열려 있습니다" | A background session, a VS Code window without the relay, or a process the relay cannot identify. It is never ended for you. Close it there |
| "터미널의 claude가" / "tmux 의 claude가 답을 기다리고 있습니다" / "아직 작업 중입니다" | The conversation is open and busy there. Answer or wait, then open it in VS Code again. `claude-relay attach <id>` opens the one in tmux |
| A closed conversation did not move to tmux | Look for `end: tmux` and `tmux opened` in `~/.claude-relay/run/<id>.log`. `not confirmed` means `claude` is showing a first question, such as folder trust, in its tmux window |
| "This session is still open somewhere else" | The relay is off in this window while a relay conversation is still running. Turn the relay on, or end it with `claude-relay stop <id>` |
| The panel is quiet for about 10 seconds after reopening | Claude Code checks whether an interrupted task should continue before it starts its process. Wait. The answer comes back complete |
| Claude does not start after an update | Run **Claude Relay: 끄기** and reload. Then compare versions with doctor |
| `claude-relay: command not found` | Add `~/.local/bin` to `PATH`, or run `~/.claude-relay/app/claude-relay` |
| "node 18+ 를 찾지 못했습니다" | See `node` above |
| The conversation ended by itself | Check `~/.claude-relay/run/<id>.log` for `idle` (24 hours without a screen) or a container restart. `claude-relay attach <id>` brings it back |
| The menus are gone and the panel works as before | The setting was removed or belongs to another host. It is stored per host. Turn the relay on again |

## Where things are

| Path | |
| --- | --- |
| `~/.claude-relay/app/` | The relay that the setting points to. The extension refreshes it |
| `~/.claude-relay/run/` | Sockets, state and logs of running conversations |
| `~/.claude-relay/extension.json` | The setting's previous value |
| `~/.local/bin/claude-relay` | A link for terminals outside VS Code. Removed when you turn the relay off |

## Minimal code changes

- What the extension passes to `claude`, process lifetime and message routing live in `relay/relay.js`. Unknown messages are passed on unchanged. Keep it that way.
- The terminal screen lives in `relay/terminal.js`, moving to tmux in `relay/tmux.js`, taking a conversation over in `relay/switch.js`, these checks in `relay/doctor.js`, and VS Code's side in `extension.js`.
- After a change run `npm test`, then `npm run package` and `npm run check-dist`. Do not edit the installed official extension or anyone's `~/.claude`.
