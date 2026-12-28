'use strict';
// Claude Code 공식 VS Code 확장과 claude 프로세스의 수명을 분리하는 relay (시제품).
//
//   확장 ── stdio ── relay.js (wrapper) ─┐
//   터미널 ────────── terminal.js ───────┼─ Unix socket ── relay.js hold ── stdio ── claude
//
//   wrapper  확장이 claude 대신 실행한다. 창이 닫히면 같이 끝난다.
//   hold     대화마다 하나. claude 를 소유하고, 창이 없어도 계속 돈다. 할 일이 끝나면 tmux 로 넘긴다 (tmux.js).
//
// 재연결 방식은 Agent View 의 tools/remote-holder.js (MIT, (c) 2026 Tuscheteam) 를 참고했다.
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { randomUUID } = require('crypto');

const DIR = process.env.CLAUDE_RELAY_DIR || path.join(os.homedir(), '.claude-relay');
const RUN = path.join(DIR, 'run');
const CLAUDE_HOME = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const IDLE_MS = Number(process.env.CLAUDE_RELAY_IDLE_HOURS || 24) * 3600e3; // 0: 끝내지 않음
const ORPHAN_REQUEST_MS = Number(process.env.CLAUDE_RELAY_ORPHAN_MS || 30000);
const TMUX_MS = Number(process.env.CLAUDE_RELAY_TMUX_SECONDS || 60) * 1000; // 새로 고침이나 잠깐 끊긴 것이면 그 안에 돌아온다
const START_MS = 30000;
const RACE_MS = 1500;
const SETTLE_MS = 500; // 답변이 끝나고 곧바로 다음 일을 시작하기도 한다
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
// 사람이 답해야 하는 요청. 창이 없으면 다음 창(또는 휴대폰)이 답할 때까지 기다린다.
const FOR_A_PERSON = new Set(['can_use_tool', 'request_user_dialog', 'elicitation']);

const file = (sid, ext) => path.join(RUN, `${sid}.${ext}`);
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const rm = (f) => { try { fs.unlinkSync(f); } catch { /* 이미 없음 */ } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// PID 는 컨테이너가 다시 뜨면 다른 프로세스가 쓸 수 있다. 부팅과 시작 시각까지 같아야 같은 프로세스다.
const BOOT = (() => { try { return fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(); } catch { return ''; } })();
function startOf(pid) {
	try {
		if (process.platform !== 'linux') return execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { PATH: process.env.PATH, LC_ALL: 'C', TZ: 'UTC' }, stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
		const stat = fs.readFileSync(`/proc/${pid}/stat`, 'latin1'); // 이름에 공백과 괄호가 있을 수 있어 마지막 괄호 뒤부터 센다
		return `${BOOT}:${stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]}`;
	} catch { return null; }
}
// 0.4.0 이 띄운 데몬의 기록에는 시작 시각이 없다. 그때는 PID 만 본다.
const same = (pid, started) => alive(pid) && (!started || startOf(pid) === started);
const holderOf = (sid) => { const r = readJson(file(sid, 'json')); return r && same(r.pid, r.started) ? r : null; };

function eachLine(stream, fn) {
	let rest = '';
	stream.setEncoding('utf8');
	stream.on('data', (d) => {
		rest += d;
		let i;
		while ((i = rest.indexOf('\n')) >= 0) { const l = rest.slice(0, i); rest = rest.slice(i + 1); if (l.trim()) fn(l); }
	});
}

// 옵션은 "--x v" 와 "--x=v" 두 꼴로 온다.
function option(args, name) {
	for (let i = 0; i < args.length; i++) {
		if (args[i] === name) return args[i + 1];
		if (args[i].startsWith(`${name}=`)) return args[i].slice(name.length + 1);
	}
	return undefined;
}
const options = (args, name) => args.flatMap((a, i) => (a === name ? [args[i + 1]] : a.startsWith(`${name}=`) ? [a.slice(name.length + 1)] : []));
const has = (args, name) => args.some((a) => a === name || a.startsWith(`${name}=`));

// relay 밖(예: 터미널의 claude)에서 열려 있는 대화들.
function openChats() {
	const own = new Set(list().map((r) => r.claude));
	const left = records(); // relay 가 띄웠다가 비정상 종료된 claude 도 등록 파일을 남긴다
	const gone = (s) => left.some((r) => r.claude === s.pid && r.procStart && r.procStart === s.procStart && !same(r.claude, r.claudeStarted));
	let names = [];
	try { names = fs.readdirSync(path.join(CLAUDE_HOME, 'sessions')); } catch { return []; }
	return names.filter((n) => n.endsWith('.json')).map((n) => readJson(path.join(CLAUDE_HOME, 'sessions', n))).filter((r) => r && r.sessionId && r.pid && alive(r.pid) && !own.has(r.pid) && !gone(r));
}

// ── wrapper ──────────────────────────────────────────────────────────────
async function wrapper(argv) {
	const [bin, ...args] = argv;
	const isChat = option(args, '--input-format') === 'stream-json' && option(args, '--output-format') === 'stream-json';
	if (!isChat) { // 로그인 확인 같은 다른 호출은 그대로 넘긴다
		const p = spawn(bin, args, { stdio: 'inherit' });
		p.on('error', (e) => { console.error(e.message); process.exit(127); });
		p.on('exit', (c, s) => process.exit(c === null ? 128 + (os.constants.signals[s] || 0) : c));
		for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => p.kill(s));
		return;
	}
	fs.mkdirSync(RUN, { recursive: true, mode: 0o700 });
	const resumed = option(args, '--resume');
	const fork = has(args, '--fork-session');
	let sid = option(args, '--session-id') || (!fork && UUID.test(resumed || '') ? resumed : null);
	if (!sid) { sid = randomUUID(); args.push(`--session-id=${sid}`); }
	// 다른 화면에서 보낸 메시지도 모두에게 보이려면 claude 가 받은 메시지를 되돌려줘야 한다.
	if (!has(args, '--replay-user-messages')) args.push('--replay-user-messages');
	try { fs.writeFileSync(path.join(DIR, 'claude-path'), bin); } catch { /* 터미널에서 새 대화를 열 때만 쓴다 */ }

	// 되감기는 같은 대화를 앞 지점부터 새 프로세스로 여는 것이라 기존 것을 끝내야 한다.
	if (holderOf(sid) && has(args, '--resume-session-at')) await stop(sid);
	const sock = await connect(sid, { bin, args, cwd: process.cwd() });
	process.stdin.pipe(sock);
	sock.pipe(process.stdout);
	process.stdout.on('error', () => process.exit(0));
	sock.on('error', () => {});
	sock.on('close', () => process.exit(0));
	for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => process.exit(0));
}

async function connect(sid, start) {
	let until = Date.now() + START_MS;
	let started = false;
	for (;;) {
		const s = await new Promise((r) => { const c = net.connect(file(sid, 'sock')); c.once('connect', () => r(c)); c.once('error', () => r(null)); });
		if (s) return s;
		if (Date.now() > until) { console.error(`claude-relay: 시작하지 못했습니다. ${file(sid, 'log')} 를 확인하세요.`); process.exit(1); }
		if (!started && !holderOf(sid)) {
			started = true;
			const { refused, from } = await require('./switch.js').takeBack(sid);
			if (refused) { console.error(refused); process.exit(1); }
			if (from) start = { ...start, fromCli: true };
			until = Date.now() + START_MS;
			let mine = false;
			try { if (Date.now() - fs.statSync(file(sid, 'lock')).mtimeMs > START_MS) rm(file(sid, 'lock')); } catch { /* 없음 */ }
			try { fs.closeSync(fs.openSync(file(sid, 'lock'), 'wx', 0o600)); mine = true; } catch { /* 다른 창이 시작하는 중 */ }
			if (mine) {
				rm(file(sid, 'sock'));
				fs.writeFileSync(file(sid, 'start'), JSON.stringify(start), { mode: 0o600 });
				// 두 번 띄운다. VS Code 는 끝날 때 자식 프로세스를 따라가며 끄는데, 이러면 hold 는 그 아래에 없다.
				spawn(process.execPath, [__filename, 'detach', sid], { stdio: 'ignore', detached: true }).unref();
			}
		}
		await sleep(50);
	}
}

function detach(sid) {
	const log = fs.openSync(file(sid, 'log'), 'a', 0o600);
	spawn(process.execPath, [__filename, 'hold', sid], { stdio: ['ignore', log, log], detached: true }).unref();
}

// ── hold ─────────────────────────────────────────────────────────────────
function hold(sid) {
	const { bin, args, cwd, fromCli } = readJson(file(sid, 'start'));
	rm(file(sid, 'start'));
	const log = (...x) => console.log(new Date().toISOString(), ...x);
	const env = { ...process.env };
	const p = spawn(bin, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
	log('claude', p.pid, cwd);
	const started = startOf(process.pid), claudeStarted = p.pid ? startOf(p.pid) : null;
	let procStart; // claude 가 등록 파일에 적은 값. 뜻은 모르고 같은지만 본다

	let key = sid; // /clear 뒤에는 새 id
	const clients = new Set(); // 붙어 있는 화면들. 나중에 붙은 것이 뒤에 온다
	let count = 0;
	let initId = null; // claude 에게 보낸 첫 initialize
	let initAnswer = null;
	let systemInit = null;
	let mode = null; // 지금의 권한 모드
	let running = false;
	let used = false; // 메시지를 하나라도 받았나
	let phone = false; // Remote Control 이 켜져 있나
	let tasks = 0; // 백그라운드에서 도는 명령과 하위 에이전트
	let moving = false; // tmux 로 넘기는 중
	let leaving = false; // 새 화면을 더 받지 않고 끝내는 중
	const wanting = new Set(); // 이 대화를 가져가려고 기다리는 터미널
	const sockets = new Set();
	const tmux = require('./tmux.js').available();
	let lastActive = Date.now();
	let lastOutput = 0;
	let recent = []; // [시각, 줄] 새 화면이 기록을 읽는 사이에 나온 메시지
	let partial = []; // 아직 끝나지 않은 답변 조각
	const pending = new Map(); // claude 가 화면에 물어본 것
	const asked = new Map(); // 화면이 claude 에 물어본 것: 새 id -> { from, id, q }

	const panels = () => [...clients].filter((c) => c.kind === 'panel');
	const record = () => {
		procStart ||= readJson(path.join(CLAUDE_HOME, 'sessions', `${p.pid}.json`))?.procStart;
		const tmp = file(key, 'json.tmp');
		fs.writeFileSync(tmp, JSON.stringify({ sid: key, pid: process.pid, started, claude: p.pid, claudeStarted, procStart, cwd, panels: panels().length, terminals: clients.size - panels().length, running, waiting: [...pending.values()].some((q) => q.person), phone, at: Date.now() }), { mode: 0o600 });
		fs.renameSync(tmp, file(key, 'json'));
	};
	const toAll = (line, except) => { for (const c of clients) if (c.ready && c !== except) c.write(`${line}\n`); };
	const toClaude = (o) => p.stdin.write(`${typeof o === 'string' ? o : JSON.stringify(o)}\n`);
	// 편집기 진단처럼 VS Code 만 답할 수 있는 요청은 가장 나중에 붙은 창 하나에만 보낸다.
	const ask = (r) => {
		if (r.person) return toAll(r.line);
		const to = panels().filter((c) => c.ready).at(-1);
		r.to = to || null;
		r.at = Date.now();
		if (to) to.write(`${r.line}\n`);
	};

	eachLine(p.stdout, (line) => {
		lastActive = lastOutput = Date.now();
		const m = parse(line);
		if (!m) return toAll(line);
		const now = Date.now();
		// 모드는 어느 화면에서 어떻게 바꿔도(승인하며 바꾼 것도) system 메시지로 온다
		if (m.type === 'system' && typeof m.permissionMode === 'string') mode = m.permissionMode;
		if (m.type === 'system' && m.subtype === 'background_tasks_changed' && Array.isArray(m.tasks)) tasks = m.tasks.length;
		if (m.type === 'control_request') {
			const r = { line, at: now, person: FOR_A_PERSON.has((m.request || {}).subtype) };
			pending.set(m.request_id, r);
			ask(r);
			record();
			return;
		}
		if (m.type === 'control_response' && m.response) { // 물어본 화면에만, 그 화면이 쓴 id 로 돌려준다
			const a = asked.get(m.response.request_id);
			if (m.response.request_id === initId) { initAnswer = JSON.parse(line); record(); }
			if (!a) return;
			asked.delete(m.response.request_id);
			if (a.q.subtype === 'remote_control') { phone = m.response.subtype === 'success' && !!a.q.enabled; record(); }
			m.response.request_id = a.id;
			if (clients.has(a.from)) a.from.write(`${JSON.stringify(m)}\n`);
			return;
		}
		if (m.type === 'control_cancel_request') pending.delete(m.request_id);
		else if (m.type === 'system' && m.subtype === 'init') {
			systemInit = line;
			running = true;
			if (UUID.test(m.session_id) && m.session_id !== key) rename(m.session_id);
		} else if (m.type === 'result') { running = false; partial = []; } else if (m.type === 'stream_event') {
			running = true;
			if (!m.parent_tool_use_id) { if (m.event.type === 'message_start') partial = []; partial.push(line); if (m.event.type === 'message_stop') partial = []; }
		} else if (m.type === 'assistant') running = true;
		if (m.type === 'assistant' || m.type === 'user') { recent.push([now, line]); recent = recent.filter(([t]) => now - t < 10000); }
		if (m.type !== 'stream_event') record();
		toAll(line);
	});
	// 디버그 줄은 양이 많고 대화 내용이 섞일 수 있어 남기지 않는다.
	eachLine(p.stderr, (l) => { if (!l.includes('[DEBUG]')) log('stderr', l.slice(0, 500)); });
	p.stdin.on('error', () => {});
	p.on('error', (e) => { log(e.message); quit(1); });
	p.on('exit', (c) => { log('claude ended', c); for (const s of clients) s.end(); if (moving) toTmux().then(() => quit(0)); else setTimeout(quit, 200, 0); });
	const quit = (c) => { for (const x of ['sock', 'json', 'lock']) rm(file(key, x)); process.exit(c); };
	const end = (why) => { log('end:', why); p.stdin.end(); setTimeout(() => p.kill('SIGTERM'), 5000).unref(); setTimeout(() => p.kill('SIGKILL'), 12000).unref(); };
	// 새 화면을 받지 않고 claude 를 끝낸 다음 tmux 에서 잇는다. 그동안 오는 화면은 이 프로세스가 끝나기를 기다렸다가 도로 가져간다.
	const leave = (why) => { leaving = true; server.close(); rm(file(key, 'sock')); end(why); };
	const move = () => { moving = true; leave('tmux'); };
	// 지금 끝내면 잃을 일. 없으면 null
	const busy = () => ([...pending.values()].some((q) => q.person) ? 'waiting' : running || pending.size ? 'running' : tasks ? 'tasks' : null);
	const giveUp = setInterval(() => {
		if (!wanting.size || leaving) return;
		const state = busy() || (Date.now() - lastOutput < SETTLE_MS ? 'running' : 'released');
		for (const s of wanting) if (s.state !== state) { s.state = state; s.write(`${JSON.stringify({ state })}\n`); }
		if (state === 'released') { clearInterval(giveUp); leave('터미널에서 엶'); }
	}, 100);
	const toTmux = async () => {
		const { transcripts, titleOf } = require('./terminal.js');
		try {
			const title = titleOf(transcripts(CLAUDE_HOME).find((f) => f.sid === key)?.file)?.slice(0, 20);
			log('tmux', (await require('./tmux.js').handOver({ sid: key, bin, args, cwd, mode, title })) ? 'opened' : 'started, not confirmed');
		} catch (e) { log(e.message); } // 답변은 이미 끝나 기록에 있다. claude --resume 으로 열 수 있다
	};
	process.on('SIGTERM', () => { moving = false; end('stop'); });
	process.on('SIGHUP', () => {});

	const meet = (s) => {
		s.on('error', () => {});
		sockets.add(s);
		s.n = ++count;
		s.kind = null; // 첫 줄로 안다
		s.ready = false;
		const cameAt = Date.now();
		lastActive = cameAt;
		eachLine(s, (line) => {
			lastActive = Date.now();
			const m = parse(line);
			if (s.kind === 'release') return;
			if (!s.kind && m && m.relay === 'release') { s.kind = 'release'; wanting.add(s); return; }
			if (!s.kind) {
				s.kind = m && m.relay === 'terminal' ? 'terminal' : 'panel';
				clients.add(s);
				log('attached', s.kind, s.n, running ? 'running' : 'idle');
				record();
				if (m && m.relay) return;
			}
			if (!m) return;
			if (m.type === 'control_request') {
				const q = m.request || {};
				if (q.subtype === 'initialize' && initId) return welcome(s, m.request_id, cameAt);
				// 화면이 닫히며 보내는 종료 요청. 대화는 계속 돌아야 하니 여기서 답한다.
				if (q.subtype === 'end_session') { s.write(`${JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } })}\n`); return; }
				const id = `r${s.n}-${m.request_id}`; // 화면끼리 id 가 겹치지 않게
				asked.set(id, { from: s, id: m.request_id, q });
				if (q.subtype === 'initialize') { initId = id; s.ready = true; }
				toClaude({ ...m, request_id: id });
				return;
			}
			if (m.type === 'control_cancel_request') { toClaude({ ...m, request_id: `r${s.n}-${m.request_id}` }); return; }
			if (m.type === 'control_response' && m.response) {
				const r = pending.get(m.response.request_id);
				if (!r) return; // 다른 화면이 먼저 답했다
				pending.delete(m.response.request_id);
				if (r.person) toAll(JSON.stringify({ type: 'control_cancel_request', request_id: m.response.request_id }), s);
				toClaude(line);
				record();
				return;
			}
			if (m.type === 'user') { used = true; running = true; }
			toClaude(line);
		});
		s.on('close', () => {
			sockets.delete(s);
			wanting.delete(s);
			lastActive = Date.now();
			if (!clients.delete(s)) return;
			log('detached', s.kind, s.n, running ? 'running' : 'idle');
			record();
			for (const r of pending.values()) if (r.to === s) ask(r); // 남은 창이 이어서 답한다
			if (!used && !clients.size && !has(args, '--resume')) end('빈 대화'); // 확장이 미리 띄워 두고 안 쓴 것
		});
	};
	// 돌고 있는 대화에 새 화면이 붙었다. claude 는 initialize 를 한 번만 받으므로 처음 답을 다시 주고(권한 모드는 지금 것으로), 놓친 것을 잇는다.
	const welcome = async (s, id, cameAt) => {
		while (!initAnswer) await sleep(50);
		if (!clients.has(s)) return;
		const a = JSON.parse(JSON.stringify(initAnswer));
		a.response.request_id = id;
		if (mode && a.response.response) a.response.response.current_permission_mode = mode;
		s.write(`${JSON.stringify(a)}\n`);
		if (running && systemInit) s.write(`${JSON.stringify({ ...JSON.parse(systemInit), ...(mode && { permissionMode: mode }) })}\n`);
		for (const [t, l] of recent) if (t > cameAt - RACE_MS) s.write(`${l}\n`);
		for (const l of partial) s.write(`${l}\n`);
		s.ready = true;
		for (const r of pending.values()) if (r.person) s.write(`${r.line}\n`); else if (!r.to) ask(r);
		log('joined', s.kind, s.n, partial.length, 'partial,', pending.size, 'pending');
	};
	let server = null;
	const listen = () => { server = net.createServer(meet).listen(file(key, 'sock'), () => { fs.chmodSync(file(key, 'sock'), 0o600); record(); rm(file(key, 'lock')); }); };
	const rename = (to) => { // /clear
		if (server) server.close();
		for (const x of ['sock', 'json']) rm(file(key, x));
		key = to;
		listen();
	};
	listen();

	setInterval(() => {
		const now = Date.now();
		// 창만 답할 수 있는 요청(편집기 진단 등)이 창 없이 남으면 오류로 답해 작업이 멈추지 않게 한다.
		for (const [id, r] of pending) if (!r.person && !r.to && now - r.at > ORPHAN_REQUEST_MS) {
			pending.delete(id);
			toClaude({ type: 'control_response', response: { subtype: 'error', request_id: id, error: 'No VS Code window is connected right now.' } });
		}
		if (leaving) return;
		if (tmux && !sockets.size && !phone && !busy() && now - lastActive > TMUX_MS) return used || fromCli ? move() : end('안 쓴 대화'); // 기록만 열어 본 것은 넘기지 않는다
		if (IDLE_MS && !clients.size && !running && !phone && !pending.size && now - lastActive > IDLE_MS) end('idle');
	}, 5000);
}

// ── 관리 명령 ─────────────────────────────────────────────────────────────
function records() {
	let names = [];
	try { names = fs.readdirSync(RUN).filter((n) => n.endsWith('.json')); } catch { /* 없음 */ }
	return names.map((n) => readJson(path.join(RUN, n))).filter(Boolean);
}
const list = () => records().filter((r) => same(r.pid, r.started));
async function stop(sid) {
	const r = holderOf(sid);
	if (!r) return false;
	process.kill(r.pid, 'SIGTERM');
	for (let i = 0; i < 150 && holderOf(sid); i++) await sleep(100);
	return !holderOf(sid);
}

module.exports = { RUN, DIR, CLAUDE_HOME, UUID, list, stop, holderOf, openChats, eachLine, parse, file, option, options, has, readJson, rm, sleep, same, startOf };
if (require.main === module) (async () => {
	const [mode, arg] = process.argv.slice(2);
	if (mode === 'detach') detach(arg);
	else if (mode === 'hold') hold(arg);
	else if (mode === 'tmux') require('./tmux.js').inside(arg);
	else if (mode === 'prepare') { const s = require('./switch.js'); console.log((await s.prepare(Number(arg), process.argv.slice(4))).map(s.quote).join(' ')); process.exit(0); }
	else if (mode === 'hook') { await require('./switch.js').hook(); process.exit(0); }
	else if (mode === 'doctor') require('./doctor.js').main(process.argv.slice(3));
	else if (mode === 'list') {
		const all = list();
		for (const r of all) console.log(`${r.sid}  ${r.waiting ? '승인 대기' : r.running ? '작업 중' : '쉬는 중'}  ${[r.panels && `VS Code ${r.panels}`, r.terminals && `터미널 ${r.terminals}`].filter(Boolean).join(', ') || '연결된 화면 없음'}${r.phone ? '  Remote Control' : ''}  ${r.cwd}`);
		const moved = require('./tmux.js').handed();
		for (const r of moved) console.log(`${r.sid}  ${r.status === 'waiting' ? '승인 대기' : r.status === 'idle' ? '쉬는 중' : '작업 중'}  tmux  ${r.cwd}`);
		if (!all.length && !moved.length) console.log('실행 중인 대화가 없습니다.');
	} else if (mode === 'stop') {
		for (const r of list()) if (arg === '--all' || (arg && r.sid.startsWith(arg))) console.log(r.sid, (await stop(r.sid)) ? '종료' : '종료 실패');
	} else if (mode === 'attach' || mode === 'new') await require('./terminal.js').main(mode, arg, { RUN, DIR, CLAUDE_HOME, connect, list, parse, readJson, sleep });
	else if (mode) await wrapper(process.argv.slice(2));
	else console.log('사용법: claude-relay claude [인자]  공식 claude 를 연다. VS Code 에서 열린 대화면 넘겨받는다\n        claude-relay attach [id]   VS Code 와 같은 대화를 터미널에서 함께 보기\n        claude-relay new           터미널에서 새 대화 시작\n        claude-relay list\n        claude-relay doctor [--json]   설치 전 점검 (읽기만 함)\n        claude-relay stop <id 앞부분> | --all\nVS Code 설정 claudeCode.claudeProcessWrapper 에 이 파일의 절대 경로를 넣으세요.');
})().catch((e) => { console.error(`claude-relay: ${e.stack}`); process.exit(1); });
