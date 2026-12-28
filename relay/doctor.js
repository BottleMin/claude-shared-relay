'use strict';
// 설치 전 점검. 읽기만 한다. 대화 내용과 로그인 정보는 열지 않는다.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { list, openChats, RUN, DIR } = require('./relay.js');

const TESTED = '2.1.358'; // 시험한 Claude Code 확장 버전
const newest = (files) => files.filter((f) => fs.existsSync(f)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0] || null;
const names = (d) => { try { return fs.readdirSync(d); } catch { return []; } };
const compare = (a, b) => { const [x, y] = [a, b].map((v) => v.split('.').map(Number)); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };

function extension(dir, id) {
	const found = names(dir).map((n) => { try { const p = JSON.parse(fs.readFileSync(path.join(dir, n, 'package.json'), 'utf8')); return `${p.publisher}.${p.name}`.toLowerCase() === id ? p.version : null; } catch { return null; } }).filter(Boolean);
	return found.sort(compare).at(-1) || null;
}

function doctor(argv) {
	const at = argv.indexOf('--server-root');
	const root = path.resolve(at >= 0 && argv[at + 1] ? argv[at + 1] : process.env.VSCODE_AGENT_FOLDER || path.join(os.homedir(), '.vscode-server'));
	const codeServer = newest([
		...names(path.join(root, 'cli/servers')).map((n) => path.join(root, 'cli/servers', n, 'server/bin/code-server')),
		...names(path.join(root, 'bin')).map((n) => path.join(root, 'bin', n, 'bin/code-server')),
	]);
	let text = '';
	try { text = fs.readFileSync(path.join(root, 'data/Machine/settings.json'), 'utf8'); } catch { /* 아직 없음 */ }
	const set = text.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n').match(/"claudeCode\.claudeProcessWrapper"\s*:\s*("(?:[^"\\]|\\.)*")/);
	const wrapper = set ? JSON.parse(set[1]) : '';
	const ours = path.join(DIR, 'app', 'claude-relay');
	const official = extension(path.join(root, 'extensions'), 'anthropic.claude-code');
	const running = list();
	let isPrivate = null;
	try { const s = fs.statSync(RUN); isPrivate = s.uid === process.getuid() && (s.mode & 0o077) === 0; } catch { /* 아직 안 만들었다 */ }

	const r = {
		system: process.platform, arch: process.arch,
		node: process.versions.node, node_path: process.execPath,
		server_root: root, code_server: codeServer,
		claude_extension: official, tested_with: TESTED,
		relay_extension: extension(path.join(root, 'extensions'), 'bottlemin.claude-shared-relay'),
		relay: !wrapper ? 'off' : wrapper === ours ? 'on' : 'other', wrapper: wrapper || null,
		socket_folder_private: isPrivate,
		tmux: spawnSync('tmux', ['-V'], { encoding: 'utf8' }).stdout?.trim() || null,
		relay_chats: running.length, relay_chats_busy: running.filter((x) => x.running || x.waiting).length,
		other_claude_chats: openChats().length,
	};
	const problems = [];
	const say = (id, blocks, message) => problems.push({ id, blocks, message });
	if (process.platform === 'win32') say('system', true, 'Windows is not supported. Run this on the Linux host or container.');
	else if (process.platform !== 'linux') say('system', false, 'Only Linux has been tested.');
	if (Number(process.versions.node.split('.')[0]) < 18) say('node', true, 'Node.js 18 or newer is required. Set CLAUDE_RELAY_NODE to an existing newer one.');
	if (!codeServer) say('code_server', true, 'VS Code Server was not found. Connect to this host with VS Code once, or pass --server-root.');
	if (!official) say('claude_extension', true, 'The official Claude Code extension is not installed on this host.');
	else if (compare(official, TESTED) !== 0) say('claude_extension_version', false, `Tested with ${TESTED}. Other versions may behave differently.`);
	if (r.relay === 'other') say('wrapper', false, 'Another process wrapper is configured. Turning the relay on asks before replacing it, and turning it off restores it.');
	if (isPrivate === false) say('socket_folder', true, `${RUN} must belong to you and be closed to others (chmod 700).`);
	if (!r.tmux) say('tmux', false, 'tmux was not found. Conversations keep running in the relay after VS Code closes, but do not move to the regular claude.');
	if (r.other_claude_chats) say('other_claude_chats', false, 'Claude Code conversations are open outside the relay. They keep running, but can only join it after they are closed.');
	return { ready: !problems.some((p) => p.blocks), ...r, problems };
}

function main(argv) {
	const r = doctor(argv);
	if (argv.includes('--json')) return void console.log(JSON.stringify(r, null, 2));
	const { problems, ready, ...rows } = r;
	for (const [k, v] of Object.entries(rows)) console.log(`${k.padEnd(24)}${v === null ? '-' : v}`);
	console.log('');
	for (const p of problems) console.log(`${p.blocks ? '✗' : '!'} ${p.id}: ${p.message}`);
	console.log(ready ? '✓ ready' : '✗ not ready');
}
module.exports = { main };
