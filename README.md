# Claude Shared Relay

[한국어](README.ko.md) · [AI setup prompt](AI_PROMPT.md) · [Compatibility](docs/COMPATIBILITY.md) · [Test evidence](docs/TESTING.md)

Use one live Claude Code conversation from the official VS Code extension and a terminal at the same time, and keep it running on your server after VS Code closes.

```text
VS Code official extension ── stdio ── claude-relay ──┐
Terminal ───────────── claude-relay attach ───────────┼── Unix socket ── relay daemon ── claude
Another VS Code window ───────────────────────────────┘                  (one per conversation)
```

You can open the same conversation in VS Code and in the regular `claude` by turns, without the "also open in VS Code" warning and without being blocked. The side that opens it takes it over. After you close VS Code and Claude has finished, the conversation moves to the regular `claude` in tmux. Open it in VS Code again and it comes back.

Normally the extension owns its `claude` process, so closing the window ends the work. Here a small daemon owns it, and every screen is only a view. Messages, answers, permission requests and questions appear on all of them, and the first answer to a request wins. The relay uses Claude Code's documented setting `claudeCode.claudeProcessWrapper`. It never edits the official extension, opens a network port or touches your sign-in.

![Running conversations on the left, the terminal in the middle, the official Claude Code panel on the right](docs/screenshot.png)

Designed for **one person using their own account on a Linux host or container**. This is not a proxy for sharing subscriptions or the API.

> Unofficial community prototype, not affiliated with or endorsed by Anthropic. "Claude" and "Claude Code" are trademarks of Anthropic, PBC. The extension's menus are in Korean for now.

## Install on the server or container

You need Linux, VS Code connected to that host at least once, and the official Claude Code extension installed there and signed in. Node.js 18+ is used when present. Otherwise the relay uses the one that ships with VS Code Server.

**With an AI:** clone this repository on the host and paste the paragraph in [AI_PROMPT.md](AI_PROMPT.md) into Claude Code.

**By hand:**

```sh
git clone https://github.com/BottleMin/claude-shared-relay.git
cd claude-shared-relay
sha256sum -c SHA256SUMS
./relay/claude-relay doctor
```

Expect `✓ ready`. Otherwise see the [field guide](docs/COMPATIBILITY.md). Then, in the VS Code window connected to the host, run **Extensions: Install from VSIX...** and choose `dist/claude-shared-relay.vsix`.

**Turn it on:** choose **켜기** (turn on) in the notification, or click **Relay 꺼짐** (relay is off) in the status bar. Reload the window when no Claude task is running, because the reload interrupts it.

**Connect the `claude` in your terminal:** add this line to the end of `~/.bashrc` (or `~/.zshrc`) on the server and open a new terminal. Without it, the official warning still appears when you open a conversation there. Remove the line when you uninstall the extension.

```sh
claude() { "$HOME/.claude-relay/app/claude-relay" claude "$@"; }
```

## Use it

- **In VS Code**, use Claude Code as usual. The **Claude Relay** icon in the activity bar lists running conversations and shows which ones are working or waiting for you. Click one to open it in the official panel. Its icons open it in a terminal or stop it.
- **In the regular `claude`**, open a VS Code conversation as usual with `claude --resume`, `claude -c` or `/resume`. If VS Code's side is working, it waits and then opens. Type in VS Code again, or open the conversation there, and it goes back.
- **In the relay's terminal screen**, including tmux, when you want to watch together with VS Code:

  | Command | |
  | --- | --- |
  | `claude-relay attach [id]` | Join a running conversation, or bring back a stopped one |
  | `claude-relay new` | Start one here. Open it from the extension's session history to share it |
  | `claude-relay list` | Running conversations and their screens |
  | `claude-relay stop <id>` or `--all` | End them. Transcripts stay |

  `Esc` interrupts, `Ctrl+D` leaves while the conversation goes on, and `y` / `n` / `a` answer a permission request.
- **After closing VS Code**, the relay finishes the current answer. When no screen has joined for a minute, the regular `claude` continues the same conversation in a new window of the tmux session `claude`. Open it with `tmux attach -t claude` or `claude-relay attach`. Opening the conversation in VS Code again ends that `claude` and takes over.
- **From a phone**, run `/remote-control` in the Claude panel. The request reaches `claude`, but nobody has confirmed a real phone connection yet. Reports are welcome.

### Good to know

- VS Code and the regular `claude` take turns. They do not show the same conversation live, and only one `claude` ever uses it. Open the conversation again in VS Code to see what was said in the terminal.
- Opening a conversation in VS Code ends an idle `claude` in the terminal, and text you had not sent is lost. One that is working or waiting for you is left alone, and VS Code shows the reason.
- `/resume` inside `claude` cannot wait for a conversation that is still working, so the warning appears. Leave with `/exit` and use `claude --resume`. `/resume` also cannot take over if you pass your own `--settings`.
- A conversation does not move to tmux while Claude is answering, waits for an approval or an answer, runs background commands or subagents, or has Remote Control on, or when tmux is missing. The relay keeps it running.
- While the `claude` in tmux is working or waiting for you, VS Code cannot open that conversation and tells you why. Open it again afterwards. Text you typed in tmux but did not send is lost when VS Code takes over.
- A conversation that you only opened to read ends after a minute and does not move to tmux.
- To turn moving off, set `CLAUDE_RELAY_TMUX` to `0` in `claudeCode.environmentVariables`. Any other value is the name of the tmux session. `CLAUDE_RELAY_TMUX_SECONDS` changes the wait.
- The relay's own terminal screen is not the official CLI and has none of its menus.
- Rejoining in the middle of a task can take about 10 seconds.
- While the relay is on, the panel cannot read VS Code's terminals and open tabs. Claude Code turns this off for every process wrapper.
- A conversation started in the terminal has no editor diagnostics.
- A conversation without a screen that has not moved to tmux ends after 24 idle hours. Set `CLAUDE_RELAY_IDLE_HOURS` in `claudeCode.environmentVariables` to change it. `0` means never.
- Stopping the container stops everything in it. Transcripts stay.
- The messages between the extension and `claude` are not a public interface. A Claude Code update can break the relay.

## Undo or update

1. Run **Claude Relay: 끄기** (turn off) and reload the window. Your previous setting comes back.
2. Uninstall **Claude Shared Relay** in the Extensions view.
3. Delete `~/.claude-relay` if you want no files left. Transcripts in `~/.claude` are not touched.

To update, install the newer VSIX and reload. Running conversations keep the old code until they end. If Claude ever fails to start, turning the relay off returns you to the normal setup.

## Security

Sockets and state live in `~/.claude-relay`, readable only by your user. Any process running as your user can control a conversation through its socket, as it already could by running `claude` itself. The relay's logs leave out conversation text.

## Development

See [reproduction steps and limitations](docs/TESTING.md). `npm test` runs the real `claude` against a local mock API and costs nothing. To report a problem, include the output of `claude-relay doctor --json` and minimal steps with a synthetic conversation. Check it for private paths first, and keep transcripts and tokens out of public issues.

[MIT](LICENSE). The reconnect logic is based on [Agent View](https://github.com/tuscheteam/agent-view), and the idea and the shape of this repository follow [Codex Shared Relay](https://github.com/CherryQii/codex-shared-relay). See [third-party notices](THIRD_PARTY.md).
