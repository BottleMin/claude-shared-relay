'use strict';
// VS Code 가 꺼진 대화를 tmux 의 공식 claude 로 넘기고, 다시 열면 가져온다.
//
//   hold ── claude 를 끝냄 ── tmux 새 창 ── relay.js tmux <id> ── claude --resume <id>
//
// 한 대화를 두 claude 가 쓰면 기록이 섞인다. 그래서 언제나 하나가 끝난 것을 확인한 뒤 다른 하나를 띄운다.
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { RUN, DIR, CLAUDE_HOME, file, option, options, has, readJson, rm, sleep, same, startOf } = require('./relay.js');

const NAME = process.env.CLAUDE_RELAY_TMUX ?? 'claude'; // tmux 세션 이름. 0: 넘기지 않음
const START_MS = 10000;
// 확장이 자기 claude 에게만 주는 값. 터미널의 claude 가 물려받으면 VS Code 안에 있는 것처럼 동작한다.
const FOR_VSCODE = /^(VSCODE_|ELECTRON_|GIT_ASKPASS$|CLAUDECODE$|TRACE(PARENT|STATE)$|MCP_CONNECTION_NONBLOCKING$|BUN_ENABLE_CRASH_REPORTING$|CLAUDE_AGENT_SDK_|CLAUDE_CODE_(ENTRYPOINT$|ENABLE_TASKS$|ARGS_FROM_ENV$|DESKTOP_|EMIT_|ENABLE_SDK_|HOST_|QUESTION_PREVIEW_|SDK_|STARTUP_))/;
const forTerminal = (env) => Object.fromEntries(Object.entries(env).filter(([k]) => !FOR_VSCODE.test(k)));

const tmux = (args, env) => spawnSync('tmux', args, { encoding: 'utf8', env, timeout: 10000 });
const available = () => NAME !== '0' && NAME !== '' && tmux(['-V']).status === 0;
const registered = (pid) => readJson(path.join(CLAUDE_HOME, 'sessions', `${pid}.json`));

// tmux 로 넘겨서 지금 돌고 있는 대화들. 거기서 /clear 를 하면 id 가 바뀌므로 claude 가 적은 것을 따른다.
function handed() {
	let names = [];
	try { names = fs.readdirSync(RUN).filter((n) => n.endsWith('.tmux')); } catch { /* 없음 */ }
	return names.map((n) => readJson(path.join(RUN, n))).filter((r) => r && same(r.claude, r.claudeStarted))
		.map((r) => { const s = registered(r.claude); return { ...r, sid: s?.sessionId || r.sid, status: s?.status || null, registered: !!s }; });
}

// hold 가 자기 claude 를 끝낸 뒤 부른다. 공식 claude 가 이 대화를 연 것을 확인하고 돌아온다.
async function handOver({ sid, bin, args, cwd, mode, title }) {
	const cli = [`--resume=${sid}`];
	const m = mode || option(args, '--permission-mode');
	if (m) cli.push(`--permission-mode=${m}`);
	if (has(args, '--allow-dangerously-skip-permissions')) cli.push('--allow-dangerously-skip-permissions');
	for (const d of options(args, '--add-dir')) cli.push(`--add-dir=${d}`);
	const env = forTerminal(process.env);
	rm(file(sid, 'tmux'));
	fs.writeFileSync(file(sid, 'start'), JSON.stringify({ bin, args: cli, cwd, env }), { mode: 0o600 }); // 환경 변수에 키가 있을 수 있어 명령줄에 싣지 않는다
	const what = ['-n', title || 'claude', '-c', cwd, 'env', `CLAUDE_RELAY_DIR=${DIR}`, process.execPath, path.join(__dirname, 'relay.js'), 'tmux', sid];
	const add = () => tmux(['new-window', '-d', '-t', `=${NAME}:`, ...what], env); // -d: 보고 있던 창을 바꾸지 않는다
	let r = add();
	if (r.status !== 0) r = tmux(['new-session', '-d', '-s', NAME, '-x', '200', '-y', '50', ...what], env);
	if (r.status !== 0) r = add(); // 다른 대화가 방금 세션을 만들었다
	if (r.status !== 0) { rm(file(sid, 'start')); throw new Error(`tmux: ${(r.stderr || r.error?.message || '').trim()}`); }
	for (const until = Date.now() + START_MS; Date.now() < until; await sleep(100)) if (handed().some((x) => x.sid === sid && x.registered)) return true;
	return false; // 신뢰 확인 같은 첫 화면에서 답을 기다리는 중이거나 시작하지 못했다
}

// tmux 창 안에서 돈다.
function inside(sid) {
	const s = readJson(file(sid, 'start'));
	rm(file(sid, 'start'));
	if (!s) { console.error('claude-relay: 넘겨받을 대화가 없습니다.'); process.exit(1); }
	const p = spawn(s.bin, require('./switch.js').withHook(s.args), { cwd: s.cwd, env: { ...s.env, ...forTerminal(process.env) }, stdio: 'inherit' });
	const log = (...x) => fs.appendFileSync(file(sid, 'log'), `${[new Date().toISOString(), 'tmux', ...x].join(' ')}\n`, { mode: 0o600 });
	p.on('error', (e) => { log(e.message); process.exit(1); });
	if (p.pid) fs.writeFileSync(file(sid, 'tmux'), JSON.stringify({ sid, claude: p.pid, claudeStarted: startOf(p.pid), cwd: s.cwd, pane: process.env.TMUX_PANE, socket: (process.env.TMUX || '').split(',')[0] }), { mode: 0o600 });
	p.on('exit', (c, sig) => { log('claude ended', sig || c); rm(file(sid, 'tmux')); process.exit(c ?? 1); });
	process.on('SIGINT', () => {}); // Ctrl+C 는 claude 가 처리한다
	for (const x of ['SIGTERM', 'SIGHUP']) process.on(x, () => p.kill(x));
}

// 지금 터미널에서 그 tmux 창을 연다.
function show(r) {
	const at = r.socket ? ['-S', r.socket] : [];
	const go = process.env.TMUX ? ['switch-client', '-t', r.pane] : ['select-window', '-t', r.pane, ';', 'attach-session', '-t', r.pane];
	return spawnSync('tmux', [...at, ...go], { stdio: 'inherit' }).status ?? 1;
}

module.exports = { available, handed, handOver, inside, show };
