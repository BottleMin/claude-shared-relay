# Verification and reproduction · 시험 근거와 재현

Tested on 2026-12-28 on Linux x86-64 with Claude Code 2.1.358 (program and official VS Code extension), code-server 4.151.0 (VS Code 1.151.0), and Node.js 22 and 24.

## What the tests exercise

`npm test` starts the relay the way the extension does, with the same launch arguments, and lets it run the real `claude` program. Only the model is replaced, by a mock API on loopback. Home folder, workspace and relay folder are temporary. No account, key or existing conversation is used.

| Check | Observed |
| --- | --- |
| Window killed in the middle of an answer | `claude` kept running. A new window joined the same process and got the answer from its start, once |
| Window closed during a task | The task finished and was in the transcript |
| Permission request while the window was closed | It stayed open, came up again in the new window with the same id, and ran after approval |
| Two screens | Messages and answers reached both. A request appeared on both, closed on one when the other answered, and a late answer was ignored |
| Interrupt, rewind, fork, `/clear` | Worked, and reconnecting followed the new session id |
| Permission mode changed, then reconnected | The new window is told the current mode, also in the middle of a task |
| Conversation open elsewhere | Refused, no second process |
| Relay killed and its process ids reused by other programs | The conversation opens again, and `stop` leaves the other program alone |
| Unused conversations | Cleaned up |

The user interface was driven separately with Playwright: the official extension's real panel in code-server, the terminal screen in tmux and in VS Code, and this extension from installation to turning it off. This covered killing the whole VS Code server during an answer and during a permission request, answering from either side, questions with several choices, pasted multi-line text, Korean text, restoring a previous wrapper setting, and Claude working normally after the relay was turned off. These scripts depend on a local setup and are not part of the repository.

## Not verified · 확인하지 못한 것

- Remote Control from a real phone. The request reaches `claude`, which refuses it with the mock API. Keeping it connected for hours without a window is also open.
- Desktop VS Code over Remote SSH or Dev Containers. Testing used code-server.
- Real model traffic, long conversations over days, macOS, other CPU architectures, and later Claude Code versions.

## Reproduce

```sh
npm install -g @anthropic-ai/claude-code@2.1.358   # or set CLAUDE_BIN to an existing program
npm test
npm run check-dist
```

The run takes about a minute and prints `모두 통과` (all passed). It uses port 18999 on loopback and removes its temporary folder.

## Rebuild the VSIX

```sh
npm run package      # writes dist/claude-shared-relay.vsix and SHA256SUMS
npm run check-dist   # the package matches the source
```

## Manual acceptance on a new host · 새 서버에서 확인할 것

1. Run doctor, install, turn the relay on and reload in a disposable workspace while no Claude task is running.
2. Send a short message in the Claude panel. Run `claude-relay attach` in a terminal and send another one. Both screens should show both.
3. Ask for something that takes a minute, close VS Code, wait, and open it again. The same conversation should continue.
4. Optional: run `/remote-control` in the panel, close VS Code and send a message from the Claude app. Try again after some hours. Please report the result.
5. Turn the relay off, reload and check that Claude still works.
