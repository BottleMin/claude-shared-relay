# Claude Shared Relay

[한국어](README.ko.md) · [AI setup prompt](AI_PROMPT.md) · [Compatibility](docs/COMPATIBILITY.md) · [Test evidence](docs/TESTING.md)

Use one live Claude Code conversation from the official VS Code extension and a terminal at the same time, and keep it running on your server after VS Code closes.

```text
VS Code official extension ── stdio ── claude-relay ──┐
Terminal ───────────── claude-relay attach ───────────┼── Unix socket ── relay daemon ── claude
Another VS Code window ───────────────────────────────┘                  (one per conversation)
```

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

## Use it

- **In VS Code**, use Claude Code as usual. The **Claude Relay** icon in the activity bar lists running conversations and shows which ones are working or waiting for you. Click one to open it in the official panel. Its icons open it in a terminal or stop it.
- **In a terminal**, including tmux:

  | Command | |
  | --- | --- |
  | `claude-relay attach [id]` | Join a running conversation, or bring back a stopped one |
  | `claude-relay new` | Start one here. Open it from the extension's session history to share it |
  | `claude-relay list` | Running conversations and their screens |
  | `claude-relay stop <id>` or `--all` | End them. Transcripts stay |

  `Esc` interrupts, `Ctrl+D` leaves while the conversation goes on, and `y` / `n` / `a` answer a permission request.
- **From a phone**, run `/remote-control` in the Claude panel. The request reaches `claude`, but nobody has confirmed a real phone connection yet. Reports are welcome.

### Good to know

- A conversation that is open in the regular `claude` command is refused, because two processes would write to one transcript. Leave it with `/exit` first.
- The terminal screen is not the official CLI and has none of its menus.
- Rejoining in the middle of a task can take about 10 seconds.
- While the relay is on, the panel cannot read VS Code's terminals and open tabs. Claude Code turns this off for every process wrapper.
- A conversation started in the terminal has no editor diagnostics.
- A conversation without a screen ends after 24 idle hours. Set `CLAUDE_RELAY_IDLE_HOURS` in `claudeCode.environmentVariables` to change it. `0` means never.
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
