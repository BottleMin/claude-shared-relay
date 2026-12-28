'use strict';
// 한 대화를 VS Code 와 터미널의 공식 claude 가 번갈아 쓰게 한다. 여는 쪽이 가져가고, 쓰던 쪽은 쉬고 있을 때만 끝난다.
//
//   터미널에서 열 때   claude-relay claude --resume … ── prepare ── relay 의 claude 가 쉬면 끝냄 ── exec claude
//   claude 안의 /resume  SessionStart 훅 ── hook ── 같은 일을 한다
//   VS Code 에서 열 때  relay.js connect ── takeBack ── 터미널의 claude 가 쉬고 있으면 끝냄 ── hold
//
// 둘이 함께 떠 있으면 공식 claude 는 "also open in VS Code" 라고 경고하고, 기록이 갈라진다.
const fs = require('fs');
const net = require('net');
const path = require('path');
const { execFileSync } = require('child_process');
const { RUN, CLAUDE_HOME, UUID, file, readJson, rm, sleep, same, startOf, holderOf, openChats, eachLine, parse } = require('./relay.js');

const BUSY_MS = 20000; // 확장은 시작을 60초까지 기다린다
const REFUSED = 3; // claude-relay 가 이 값이면 claude 를 열지 않는다
const LINUX = process.platform === 'linux';
const ps = (what, pid) => execFileSync('ps', ['-o', `${what}=`, '-p', String(pid)], { encoding: 'utf8', env: { PATH: process.env.PATH, LC_ALL: 'C', TZ: 'UTC' }, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const stat = (pid) => { const s = fs.readFileSync(`/proc/${pid}/stat`, 'latin1'); return s.slice(s.lastIndexOf(')') + 2).split(' '); };

// 나를 실행한 프로세스들. 훅은 claude 아래에서 돌므로 이것을 빼지 않으면 자기 claude 를 끈다.
function ancestors() {
	const out = [];
	try { for (let p = process.ppid; p > 1 && out.length < 30; p = Number(LINUX ? stat(p)[1] : ps('ppid', p))) out.push(p); } catch { /* 여기까지 */ }
	return out;
}
// PID 가 재사용됐다면 그 프로세스는 옛 claude 가 등록한 뒤에 시작했다. 먼저 시작했어야 진짜다.
function genuine(r) {
	try {
		const at = LINUX ? Number(/^btime (\d+)/m.exec(fs.readFileSync('/proc/stat', 'utf8'))[1]) * 1000 + Number(stat(r.pid)[19]) * 10 : Date.parse(`${ps('lstart', r.pid)} UTC`);
		return at <= r.startedAt + 2000;
	} catch { return false; }
}
const ttyOf = (pid) => { try { const t = LINUX ? fs.readlinkSync(`/proc/${pid}/fd/0`) : `/dev/${ps('tty', pid)}`; return /^\/dev\/(pts\/|tty)\w+$/.test(t) ? t : null; } catch { return null; } };
const short = (sid) => sid.slice(0, 8);

// 터미널에서 이 대화를 여는 중인가. exec 는 PID 와 시작 시각을 바꾸지 않아 claude 가 된 뒤에도 같은 프로세스다.
function opening(sid) {
	const r = readJson(file(sid, 'opening'));
	if (r && same(r.pid, r.started) && !readJson(path.join(CLAUDE_HOME, 'sessions', `${r.pid}.json`))) return r;
	if (r) rm(file(sid, 'opening'));
	return null;
}

// 이 대화를 연 relay 밖의 claude 를 비키게 한다. mine 은 부른 쪽 자신이라 뺀다. 쓰는 중이라 안 되면 이유를 돌려준다.
async function takeBack(sid, mine = []) {
	const above = ancestors();
	const find = () => {
		const o = openChats().find((r) => r.sessionId === sid && !mine.includes(r.pid));
		const t = require('./tmux.js').handed().find((x) => !mine.includes(x.claude) && (o ? x.claude === o.pid : x.sid === sid));
		if (t) return { pid: t.claude, started: t.claudeStarted, status: t.registered ? t.status : 'idle', where: 'tmux 의 claude', how: `claude-relay attach ${short(sid)} 로 열어` };
		if (o) return { pid: o.pid, started: startOf(o.pid), status: o.status, where: '터미널의 claude', how: '거기서', foreign: o.kind !== 'interactive' || o.entrypoint !== 'cli' || above.includes(o.pid) || !genuine(o) };
		const w = opening(sid);
		return w && !mine.includes(w.pid) ? { pid: w.pid, started: w.started, status: 'opening', where: '터미널의 claude', how: '거기서' } : null;
	};
	let r = find();
	const from = !!r;
	for (const until = Date.now() + BUSY_MS; r && r.status !== 'idle'; r = find()) {
		if (r.foreign) break;
		if (r.status === 'waiting') return { refused: `${r.where}가 답을 기다리고 있습니다. ${r.how} 답한 뒤 다시 여세요.` };
		if (Date.now() > until) return { refused: `${r.where}가 아직 작업 중입니다. 끝난 뒤 다시 열거나 ${r.how} 확인하세요.` };
		await sleep(200);
	}
	if (!r) return { refused: null, from };
	if (r.foreign) return { refused: `이 대화는 다른 claude(프로세스 ${r.pid})에서 열려 있습니다. 거기서 끝낸 뒤 다시 여세요.`, foreign: true };
	const tty = ttyOf(r.pid);
	try { process.kill(r.pid, 'SIGTERM'); } catch { /* 이미 끝남 */ }
	for (let i = 0; i < 100 && same(r.pid, r.started); i++) await sleep(50);
	if (same(r.pid, r.started)) return { refused: `${r.where}(프로세스 ${r.pid})가 끝나지 않습니다. 거기서 /exit 로 끝낸 뒤 다시 여세요.` };
	if (tty) try { fs.writeFileSync(tty, `\r\n이 대화는 다른 곳에서 열어 옮겨갔습니다. 여기서 다시 열려면: claude --resume ${sid}\r\n`); } catch { /* 닫힌 터미널 */ }
	return { refused: null, from: true };
}

// relay 가 쥔 대화를 놓게 한다. 일이 남아 있으면 끝날 때까지 기다린다. ms 가 지나면 그만두고 이유를 돌려준다.
const WAITING = { running: 'VS Code 쪽에서 아직 작업 중입니다', tasks: 'VS Code 쪽에서 백그라운드 작업이 아직 돌고 있습니다', waiting: 'VS Code 쪽에서 승인이나 답을 기다리고 있습니다' };
async function release(sid, ms, say) {
	const until = Date.now() + ms;
	while (holderOf(sid)) {
		const s = await new Promise((r) => { const c = net.connect(file(sid, 'sock')); c.once('connect', () => r(c)); c.once('error', () => r(null)); });
		if (!s) { if (Date.now() > until) return '대화를 넘겨받지 못했습니다'; await sleep(50); continue; }
		let state = null;
		s.on('error', () => {});
		eachLine(s, (l) => { state = parse(l)?.state || state; if (WAITING[state]) say(WAITING[state]); });
		s.write(`${JSON.stringify({ relay: 'release' })}\n`);
		const closed = new Promise((r) => s.once('close', () => r(true)));
		const old = sleep(3000).then(() => (state ? closed : 'old'));
		const r = await Promise.race([closed, old, ...(ms < Infinity ? [sleep(ms).then(() => null)] : [])]);
		if (r !== true) { s.destroy(); return r === 'old' ? `업데이트 전의 relay 가 쥐고 있습니다. claude-relay stop ${short(sid)} 로 끝낸 뒤 다시 여세요` : WAITING[state] || '대화를 넘겨받지 못했습니다'; }
		for (let i = 0; i < 100 && holderOf(sid); i++) await sleep(50);
	}
	return null;
}

// 이 폴더에서 가장 최근에 쓴 대화. claude --continue 가 여는 것.
function latest(cwd) {
	const { transcripts, titleOf } = require('./terminal.js');
	const dir = fs.realpathSync(cwd).replace(/[^A-Za-z0-9]/g, '-');
	return transcripts(CLAUDE_HOME).filter((t) => UUID.test(t.sid) && path.basename(path.dirname(t.file)) === dir).map((t) => ({ ...t, at: fs.statSync(t.file).mtimeMs })).sort((a, b) => b.at - a.at).find((t) => titleOf(t.file))?.sid;
}

// /resume 은 claude 안에서 일어나 훅으로만 알 수 있다. 사용자의 설정 파일은 고치지 않고 이번 실행에만 넘긴다.
const quote = (t) => `'${String(t).replace(/'/g, `'\\''`)}'`;
const withHook = (args) => (args.some((a) => /^--settings(=|$)/.test(a)) ? args
	: ['--settings', JSON.stringify({ hooks: { SessionStart: [{ matcher: 'resume', hooks: [{ type: 'command', command: `${quote(path.join(__dirname, 'claude-relay'))} hook`, timeout: 40 }] }] } }), ...args]);

// 터미널에서 claude 를 열기 직전에 돈다. 실제로 쓸 인자를 돌려준다. pid 는 곧 claude 가 될 프로세스다.
async function prepare(pid, args) {
	const once = /^(-p|--print|-v|--version|-h|--help|--bg|--background)$/;
	if (args.some((a) => once.test(a)) || /^[\w-]+$/.test((args[0] || '-').replace(/^-.*/, ' '))) return args; // claude mcp 같은 하위 명령도 그대로
	const i = args.findIndex((a) => /^(-r|-c|--continue|--resume(=.*)?)$/.test(a));
	if (i < 0 || args.includes('--fork-session')) return withHook(args);
	const joined = args[i].startsWith('--resume=');
	const more = /^-c$|^--continue$/.test(args[i]);
	const next = !joined && !more && args[i + 1] !== undefined && !args[i + 1].startsWith('-');
	const what = joined ? args[i].slice(9) : next ? args[i + 1] : '';
	const sid = more ? latest(process.cwd()) : UUID.test(what) ? what : null;
	const used = next ? 2 : 1;
	if (!sid) return withHook(!more && args.length === used ? [`/resume ${what}`.trim()] : args); // 고르는 화면. /resume 이면 고른 뒤 훅이 돈다
	fs.mkdirSync(RUN, { recursive: true, mode: 0o700 });
	fs.writeFileSync(file(sid, 'opening'), JSON.stringify({ pid, started: startOf(pid) }), { mode: 0o600 });
	let said = '';
	const why = await release(sid, Infinity, (t) => { if (t !== said) console.error(`${said ? '' : `지금 보려면 다른 터미널에서 claude-relay attach ${short(sid)}, 그만두려면 Ctrl+C\n`}${t}. 끝나면 여기서 엽니다…`); said = t; });
	const { refused, foreign } = why ? { refused: `${why}.` } : await takeBack(sid, [pid]);
	if (refused && !foreign) { rm(file(sid, 'opening')); console.error(refused); process.exit(REFUSED); } // 모르는 claude 면 공식 경고에 맡긴다
	return withHook([...args.slice(0, i), '--resume', sid, ...args.slice(i + used)]);
}

async function hook() {
	const m = parse(fs.readFileSync(0, 'utf8'));
	if (!m || m.source !== 'resume' || !UUID.test(m.session_id || '')) return;
	const why = await release(m.session_id, 2000, () => {});
	const { refused } = why ? { refused: `${why}.` } : await takeBack(m.session_id, ancestors());
	if (refused) console.log(JSON.stringify({ systemMessage: `${refused} 지금 여기서 이어 쓰면 기록이 갈라집니다. /exit 한 뒤 claude --resume ${m.session_id} 로 열면 끝날 때까지 기다립니다.` }));
}

module.exports = { takeBack, prepare, hook, withHook, quote };
