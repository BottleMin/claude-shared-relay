'use strict';
// claude-relay 를 설치하고, 공식 Claude Code 확장이 그것을 거쳐 claude 를 실행하게 한다.
const vscode = require('vscode');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const relay = require('./relay/relay.js');
const { transcripts, titleOf } = require('./relay/terminal.js');

// 확장 폴더는 버전마다 바뀌므로 relay 는 바뀌지 않는 곳에 둔다. 확장을 지워도 설정이 가리키는 파일이 남아 Claude 가 멈추지 않는다.
const APP = path.join(relay.DIR, 'app');
const BIN = path.join(APP, 'claude-relay');
const LINK = path.join(os.homedir(), '.local', 'bin', 'claude-relay');
// 이전 설정값과 안내 여부는 서버에 둔다. VS Code 의 저장소는 접속한 PC 마다 따로라서 다른 PC 에서 끄면 되돌릴 수 없다.
const STATE = path.join(relay.DIR, 'extension.json');
const state = () => { try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return {}; } };
const remember = (o) => { fs.mkdirSync(relay.DIR, { recursive: true, mode: 0o700 }); fs.writeFileSync(STATE, JSON.stringify({ ...state(), offered: true, ...o }), { mode: 0o600 }); };
const claude = () => vscode.workspace.getConfiguration('claudeCode');
const wrapper = () => claude().get('claudeProcessWrapper') || '';
const isOurs = (p) => path.basename(p || '') === 'claude-relay';
const isOn = () => wrapper() === BIN;

function install(ctx) {
	fs.mkdirSync(APP, { recursive: true, mode: 0o700 });
	for (const n of ['relay.js', 'terminal.js', 'tmux.js', 'switch.js', 'doctor.js', 'claude-relay']) {
		const to = path.join(APP, n), tmp = `${to}.${process.pid}.tmp`;
		fs.copyFileSync(ctx.asAbsolutePath(path.join('relay', n)), tmp);
		fs.chmodSync(tmp, n === 'claude-relay' ? 0o755 : 0o644);
		fs.renameSync(tmp, to); // 실행 중인 데몬은 이미 읽은 코드로 계속 돈다
	}
	// node 가 PATH 에 없는 서버를 위해 VS Code Server 의 node 위치를 적어 둔다.
	if (path.basename(process.execPath) === 'node') fs.writeFileSync(path.join(APP, 'node-path'), `${process.execPath}\n`);
}
const check = () => new Promise((ok, no) => execFile(BIN, ['list'], { timeout: 15000 }, (e, _, err) => (e ? no(new Error((err || e.message).trim())) : ok())));

// tmux 처럼 VS Code 밖의 터미널에서도 명령을 쓰게 한다. 같은 이름의 다른 파일은 건드리지 않는다.
function link(on) {
	try {
		let now = null;
		try { now = fs.readlinkSync(LINK); } catch (e) { if (e.code !== 'ENOENT') return; }
		if (on && !(now && !isOurs(now))) { if (now) fs.unlinkSync(LINK); fs.mkdirSync(path.dirname(LINK), { recursive: true }); fs.symlinkSync(BIN, LINK); }
		if (!on && now === BIN) fs.unlinkSync(LINK);
	} catch { /* 없어도 VS Code 안에서는 쓸 수 있다 */ }
}

async function reload(text) {
	if (await vscode.window.showInformationMessage(text, '창 새로 고침') === '창 새로 고침') await vscode.commands.executeCommand('workbench.action.reloadWindow');
}

async function enable(ctx) {
	if (process.platform === 'win32') return void vscode.window.showErrorMessage('Claude Relay는 Windows를 지원하지 않습니다. 서버나 컨테이너에 연결된 창에서 켜세요.');
	if (!vscode.extensions.getExtension('anthropic.claude-code')) return void vscode.window.showErrorMessage('이 서버에 Claude Code 확장이 없습니다. 먼저 이 창에서 Claude Code를 설치하세요.');
	try { install(ctx); await check(); } catch (e) { return void vscode.window.showErrorMessage(`Claude Relay를 켜지 못했습니다. ${e.message}`); }
	const before = claude().inspect('claudeProcessWrapper')?.globalValue || '';
	if (before && !isOurs(before)) {
		const yes = '바꾸기';
		if (await vscode.window.showWarningMessage('Claude Code에 이미 다른 실행 프로그램이 지정되어 있습니다. relay로 바꿀까요?', { modal: true, detail: `지금 값: ${before}\nrelay를 끄면 이 값으로 되돌립니다.` }, yes) !== yes) return;
	}
	if (!isOurs(before)) remember({ before: before || undefined });
	await claude().update('claudeProcessWrapper', BIN, vscode.ConfigurationTarget.Global);
	if (!isOn()) return void vscode.window.showErrorMessage(`설정을 바꿨지만 적용되지 않았습니다. claudeCode.claudeProcessWrapper 값을 확인하세요. (지금: ${wrapper() || '비어 있음'})`);
	link(true);
	await reload('Claude Relay를 켰습니다. 창을 새로 고치면 적용됩니다. 지금 작업 중인 Claude 대화가 있으면 끝난 뒤에 하세요.');
}

async function disable() {
	const live = relay.list();
	let stop = false;
	if (live.length) {
		const all = '모두 종료하고 끄기', keep = '그대로 두고 끄기';
		const r = await vscode.window.showWarningMessage(`실행 중인 대화가 ${live.length}개 있습니다.`, { modal: true, detail: '종료해도 대화 기록은 남습니다. 그대로 두면 창 없이 계속 돌고, 그동안 Claude 확장에서는 "다른 곳에서 열려 있음"으로 나옵니다.' }, all, keep);
		if (!r) return;
		stop = r === all;
	}
	await claude().update('claudeProcessWrapper', state().before || undefined, vscode.ConfigurationTarget.Global);
	remember({ before: undefined });
	if (stop) await Promise.all(live.map((x) => relay.stop(x.sid)));
	link(false);
	await reload('Claude Relay를 껐습니다. 창을 새로 고치면 Claude Code가 원래 방식으로 돌아갑니다.');
}

class Chats {
	constructor() { this.changed = new vscode.EventEmitter(); this.onDidChangeTreeData = this.changed.event; this.titles = new Map(); this.last = ''; }
	// 대화 기록은 바뀌었을 때만 다시 읽는다.
	title(sid) {
		const old = this.titles.get(sid);
		const file = (old && old.file) || transcripts(relay.CLAUDE_HOME).find((f) => f.sid === sid)?.file;
		if (!file) return null;
		let at = 0;
		try { at = fs.statSync(file).mtimeMs; } catch { this.titles.delete(sid); return null; }
		if (!old || old.at !== at) this.titles.set(sid, { file, at, title: titleOf(file) });
		return this.titles.get(sid).title;
	}
	rows() {
		return relay.list().map((x) => ({ ...x, title: this.title(x.sid) }))
			.filter((x) => x.title || x.terminals) // 확장이 미리 띄워 둔 빈 대화는 뺀다
			.sort((a, b) => b.at - a.at);
	}
	refresh() {
		const rows = this.rows();
		const now = JSON.stringify(rows.map((x) => [x.sid, x.title, x.panels, x.terminals, x.running, x.waiting, x.phone]));
		if (now !== this.last) { this.last = now; this.changed.fire(); }
		return rows;
	}
	getChildren(x) { return x ? [] : this.rows(); }
	getTreeItem(x) {
		const t = new vscode.TreeItem(x.title || '새 대화');
		const state = x.waiting ? '답 기다림' : x.running ? '작업 중' : '쉬는 중';
		const on = [x.panels && 'VS Code', x.terminals && '터미널', x.phone && '휴대폰'].filter(Boolean).join(' · ') || '연결된 화면 없음';
		t.id = x.sid;
		t.description = `${state} · ${on}`;
		t.iconPath = new vscode.ThemeIcon(x.waiting ? 'bell-dot' : x.running ? 'loading~spin' : 'comment');
		t.tooltip = `${x.title || '새 대화'}\n${state} · ${on}\n${x.cwd}\n${x.sid}`;
		t.contextValue = 'chat';
		t.command = { command: 'claudeRelay.open', title: '', arguments: [x] };
		return t;
	}
}

function terminal(args, name, cwd) {
	// 다시 열 때 VS Code 가 빈 셸로 되살리지 않게 isTransient 로 연다. 대화는 목록에서 다시 열 수 있다.
	vscode.window.createTerminal({ name, shellPath: BIN, shellArgs: args, cwd, iconPath: new vscode.ThemeIcon('comment-discussion'), location: { viewColumn: vscode.ViewColumn.Beside }, isTransient: true }).show();
}

function activate(ctx) {
	const chats = new Chats();
	const view = vscode.window.createTreeView('claudeRelay.chats', { treeDataProvider: chats });
	const bar = vscode.window.createStatusBarItem('claudeRelay.status', vscode.StatusBarAlignment.Right, 90);
	bar.name = 'Claude Relay';
	const tick = () => {
		const on = isOn(), rows = chats.refresh();
		vscode.commands.executeCommand('setContext', 'claudeRelay.on', on);
		const wait = rows.filter((x) => x.waiting).length;
		bar.text = on ? `$(broadcast) Relay${rows.length ? ` ${rows.length}` : ''}${wait ? ` $(bell-dot) ${wait}` : ''}` : '$(circle-slash) Relay 꺼짐';
		bar.tooltip = on ? `실행 중인 Claude 대화 ${rows.length}개${wait ? `, 답을 기다리는 대화 ${wait}개` : ''}` : 'VS Code를 꺼도 Claude 대화를 계속 돌리려면 켜세요.';
		bar.command = on ? 'claudeRelay.chats.focus' : 'claudeRelay.enable';
		bar.show();
	};
	const pick = async (x) => {
		if (x && x.sid) return x;
		const rows = chats.rows();
		if (rows.length < 2) { if (!rows.length) vscode.window.showInformationMessage('실행 중인 대화가 없습니다.'); return rows[0]; }
		return (await vscode.window.showQuickPick(rows.map((r) => ({ label: r.title || '새 대화', description: r.cwd, r })), { placeHolder: '대화 고르기' }))?.r;
	};
	const run = (id, fn) => ctx.subscriptions.push(vscode.commands.registerCommand(`claudeRelay.${id}`, async (...a) => { try { await fn(...a); } catch (e) { vscode.window.showErrorMessage(`Claude Relay: ${e.message}`); } tick(); }));
	run('enable', () => enable(ctx));
	run('disable', disable);
	run('refresh', () => { chats.last = ''; });
	run('newInTerminal', () => { install(ctx); terminal(['new'], 'Claude: 새 대화', vscode.workspace.workspaceFolders?.[0]?.uri.fsPath); });
	run('attach', async (x) => { x = await pick(x); if (x) terminal(['attach', x.sid], `Claude: ${(x.title || '새 대화').slice(0, 20)}`, x.cwd); });
	run('open', async (x) => {
		const folders = (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath);
		if (!folders.some((f) => x.cwd === f || x.cwd.startsWith(`${f}/`))) {
			const go = '새 창에서 폴더 열기';
			if (await vscode.window.showInformationMessage(`이 대화는 다른 폴더(${x.cwd})에서 시작했습니다.`, go, '터미널에서 열기').then((r) => { if (r === '터미널에서 열기') terminal(['attach', x.sid], 'Claude', x.cwd); return r; }) === go) await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(x.cwd).with({ scheme: vscode.workspace.workspaceFolders?.[0]?.uri.scheme || 'file', authority: vscode.workspace.workspaceFolders?.[0]?.uri.authority || '' }), { forceNewWindow: true });
			return;
		}
		await vscode.commands.executeCommand('claude-vscode.editor.open', x.sid);
	});
	const end = async (list, what) => {
		const yes = '종료';
		if (await vscode.window.showWarningMessage(`${what} 종료할까요?`, { modal: true, detail: `${list.some((x) => x.running || x.waiting) ? '작업 중인 대화가 있습니다. 하던 작업이 중단됩니다.\n' : ''}대화 기록은 남고, 나중에 다시 열 수 있습니다.` }, yes) !== yes) return;
		await Promise.all(list.map((x) => relay.stop(x.sid)));
	};
	run('stop', async (x) => { x = await pick(x); if (x) await end([x], `"${x.title || '새 대화'}" 대화를`); });
	run('stopAll', async () => { const all = relay.list(); if (all.length) await end(all, `실행 중인 대화 ${all.length}개를 모두`); else vscode.window.showInformationMessage('실행 중인 대화가 없습니다.'); });

	ctx.environmentVariableCollection.prepend('PATH', `${APP}${path.delimiter}`);
	ctx.environmentVariableCollection.description = 'claude-relay 명령을 터미널에서 쓸 수 있게 합니다.';
	if (isOn()) { try { install(ctx); link(true); } catch (e) { vscode.window.showErrorMessage(`Claude Relay 파일을 갱신하지 못했습니다. ${e.message}`); } }
	const timer = setInterval(tick, 2000);
	ctx.subscriptions.push(view, bar, { dispose: () => clearInterval(timer) }, vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration('claudeCode.claudeProcessWrapper')) tick(); }));
	tick();
	if (!isOn() && !state().offered && process.platform !== 'win32') {
		remember({});
		vscode.window.showInformationMessage('Claude Relay를 켤까요? VS Code를 꺼도 이 서버에서 Claude 대화가 계속 돌고, 터미널에서도 같은 대화를 쓸 수 있습니다.', '켜기', '나중에').then((r) => { if (r === '켜기') vscode.commands.executeCommand('claudeRelay.enable'); });
	}
}
module.exports = { activate, deactivate() {} };
