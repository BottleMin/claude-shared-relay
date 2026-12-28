// 시험마다 임시 HOME 과 가짜 API 를 따로 두고 함께 돌린다. claude 는 CLAUDE_BIN 또는 PATH 에서 찾는다.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const here = import.meta.dirname;
const find = (name) => { try { return execFileSync('sh', ['-c', `command -v ${name}`], { encoding: 'utf8' }).trim(); } catch { return null; } };
const bin = process.env.CLAUDE_BIN || find('claude');
if (!bin) { console.error('claude 를 찾지 못했습니다. npm install -g @anthropic-ai/claude-code 로 설치하거나 CLAUDE_BIN 을 지정하세요.'); process.exit(1); }
if (!find('tmux')) { console.error('tmux 를 찾지 못했습니다. tmux 로 넘기는 시험에 필요합니다.'); process.exit(1); }

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
// 이 시험의 tmux 창과, 그 안팎에서 아직 돌고 있는 claude
function started(env) {
	let panes = [], names = [];
	const sessions = path.join(env.HOME, '.claude/sessions');
	try { panes = execFileSync('tmux', ['list-panes', '-a', '-F', '#{pane_pid}'], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n'); } catch { /* tmux 를 안 씀 */ }
	try { names = fs.readdirSync(sessions).filter((n) => n.endsWith('.json')).map((n) => n.slice(0, -5)); } catch { /* 없음 */ }
	return [...panes, ...names].map(Number).filter((pid) => pid > 1 && alive(pid));
}

async function run(name, port, more) {
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-test-'));
	for (const d of ['home', 'ws']) fs.mkdirSync(path.join(tmp, d));
	// 이 셸에 있는 Claude 설정이 시험에 섞이지 않게 필요한 것만 넘긴다. tmux 서버도 따로 띄운다.
	const env = { PATH: process.env.PATH, TERM: 'xterm-256color', LANG: 'C.UTF-8', HOME: path.join(tmp, 'home'), TMUX_TMPDIR: tmp, CLAUDE_RELAY_DIR: path.join(tmp, 'relay'), CLAUDE_BIN: bin, TEST_CWD: path.join(tmp, 'ws'), CLAUDE_RELAY_ORPHAN_MS: '2000',
		ANTHROPIC_API_KEY: 'dummy-not-a-key', ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`, DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', ...more };
	const api = spawn(process.execPath, [path.join(here, 'mock-api.mjs')], { stdio: 'inherit', env: { ...process.env, MOCK_PORT: port } });
	await new Promise((r) => setTimeout(r, 800));
	let out = '';
	const code = await new Promise((r) => { const p = spawn(process.execPath, [path.join(here, name)], { env }); for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { out += d; }); p.on('close', r); });
	console.log(`── ${name}\n${out}`);
	try { execFileSync(path.join(here, '../relay/claude-relay'), ['stop', '--all'], { env }); } catch { /* 이미 끝남 */ }
	const left = started(env);
	try { execFileSync('tmux', ['kill-server'], { env, stdio: 'ignore' }); } catch { /* 이미 끝남 */ }
	for (const until = Date.now() + 15000; left.some(alive) && Date.now() < until;) await new Promise((r) => setTimeout(r, 100)); // 끝나면서 파일을 더 쓴다
	const stuck = left.filter(alive);
	if (stuck.length) throw new Error(`${name}: 끝나지 않은 프로세스 ${stuck.join(', ')}`);
	api.kill();
	fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
	return code;
}
const codes = await Promise.all([run('protocol.mjs', '18999', { CLAUDE_RELAY_TMUX: '0' }), run('tmux.mjs', '18998', { CLAUDE_RELAY_TMUX_SECONDS: '1' }), run('switch.mjs', '18997', { CLAUDE_RELAY_TMUX: '0' })]);
const bad = codes.some((c) => c !== 0);
console.log(bad ? '실패한 시험이 있습니다' : '모두 통과');
process.exit(bad ? 1 : 0);
