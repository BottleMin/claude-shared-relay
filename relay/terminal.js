'use strict';
// VS Code 확장과 같은 claude 에 붙는 터미널 화면. claude-relay attach / new 가 연다.
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { randomUUID } = require('crypto');

const BASE = ['--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json', '--permission-prompt-tool=stdio',
	'--setting-sources=user,project,local', '--include-partial-messages', '--replay-user-messages'];
const color = (n) => (t) => (process.stdout.isTTY && !process.env.NO_COLOR ? `\x1b[${n}m${t}\x1b[0m` : t);
const dim = color(2), bold = color(1), cyan = color(36), green = color(32), yellow = color(33), red = color(31);
// 답변이나 명령 출력에 든 제어 문자가 터미널을 조작하지 못하게 한다.
const clean = (t) => String(t).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|[\u{1f300}-\u{1faff}\u{20000}-\u{3fffd}]/u;
const width = (t) => { let n = 0; for (const c of t) n += WIDE.test(c) ? 2 : 1; return n; };
const firstLines = (t, n) => { const l = clean(t).trimEnd().split('\n'); return l.slice(0, n).join('\n') + (l.length > n ? `\n… ${l.length - n}줄 더` : ''); };
const indent = (t, by) => t.split('\n').map((l) => by + l).join('\n');
const textOf = (c) => (typeof c === 'string' ? c : (c || []).filter((x) => x.type === 'text').map((x) => x.text).join('\n'));

// 도구가 하려는 일. full: 승인을 물을 때는 실행될 내용을 줄이지 않는다.
function describe(name, input = {}, full = false) {
	const cut = (t, n) => (full ? clean(t) : firstLines(t, n));
	if (name === 'Bash') return cut(input.command || '', 2);
	if (name === 'Edit') return `${clean(input.file_path)}${full ? `\n${indent(clean(input.old_string || ''), '- ')}\n${indent(clean(input.new_string || ''), '+ ')}` : ''}`;
	if (name === 'Write') return `${clean(input.file_path)}${full ? `\n${indent(clean(input.content || ''), '+ ')}` : ''}`;
	const one = input.file_path || input.path || input.pattern || input.query || input.url || input.description;
	return full || !one ? cut(JSON.stringify(input, null, full ? 1 : 0), 2) : cut(one, 1);
}
function describeRule(s) {
	const where = { session: '이번 대화', localSettings: '이 프로젝트(나만)', projectSettings: '이 프로젝트', userSettings: '모든 프로젝트' }[s.destination] || s.destination || '';
	const what = s.rules ? s.rules.map((r) => (r.ruleContent ? `${r.toolName}(${r.ruleContent})` : r.toolName)).join(', ') : s.mode ? `${s.mode} 모드` : (s.directories || []).join(', ') || s.type;
	return `${what}${where ? ` · ${where}` : ''}`;
}

// a 로 허용할 범위. 공식 확장처럼, 명령 규칙이 있으면 권한 모드까지 바꾸지는 않는다.
function always(all) {
	const s = Array.isArray(all) ? all : [];
	const narrow = s.some((x) => x.rules && x.rules.length) ? s.filter((x) => x.type !== 'setMode') : s;
	return narrow.length ? narrow : null;
}

async function main(mode, arg, r) {
	fs.mkdirSync(r.RUN, { recursive: true, mode: 0o700 });
	const target = mode === 'new' ? { sid: randomUUID(), fresh: true } : await choose(arg, r);
	if (!target) return;
	if (!r.list().some((x) => x.sid === target.sid)) {
		const pid = r.openedOutside(target.sid);
		if (pid) { console.error(`이 대화는 다른 claude(프로세스 ${pid})에서 열려 있습니다. 거기서 /exit 로 끝낸 뒤 다시 여세요.`); process.exit(1); }
	}
	await new Screen(target, r).open();
}

function transcripts(home) {
	const root = path.join(home, 'projects');
	const out = [];
	let dirs = [];
	try { dirs = fs.readdirSync(root); } catch { /* 없음 */ }
	for (const d of dirs) {
		let names = [];
		try { names = fs.readdirSync(path.join(root, d)); } catch { continue; }
		for (const n of names) if (n.endsWith('.jsonl')) out.push({ sid: n.slice(0, -6), file: path.join(root, d, n) });
	}
	return out;
}
function readTail(file, bytes = 512 * 1024) {
	const fd = fs.openSync(file, 'r');
	try {
		const size = fs.fstatSync(fd).size, from = Math.max(0, size - bytes), b = Buffer.alloc(size - from);
		fs.readSync(fd, b, 0, b.length, from);
		const lines = b.toString('utf8').split('\n');
		if (from) lines.shift();
		return lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
	} finally { fs.closeSync(fd); }
}
const isTalk = (m) => m.type === 'user' && !m.isMeta && !m.isSidechain && textOf(m.message.content).trim() && !textOf(m.message.content).startsWith('<');

// 목록에 보일 제목. Claude 확장처럼 붙인 이름, 자동으로 지은 이름, 첫 메시지 순으로 쓴다.
function titleOf(file) {
	if (!file) return null;
	const tail = readTail(file);
	const named = tail.findLast((m) => m.type === 'custom-title')?.customTitle || tail.findLast((m) => m.type === 'ai-title')?.aiTitle;
	const said = named ? null : (readHead(file).find(isTalk) || tail.find(isTalk));
	const t = named || (said && textOf(said.message.content));
	return t ? clean(t).replace(/\s+/g, ' ').trim().slice(0, 60) : null;
}
function readHead(file, bytes = 256 * 1024) {
	const fd = fs.openSync(file, 'r');
	try { const b = Buffer.alloc(bytes); return b.toString('utf8', 0, fs.readSync(fd, b, 0, bytes, 0)).split('\n').map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } finally { fs.closeSync(fd); }
}

async function choose(arg, r) {
	const running = r.list();
	const files = transcripts(r.CLAUDE_HOME);
	if (arg) {
		const hit = [...new Set([...running, ...files].filter((x) => x.sid.startsWith(arg)).map((x) => x.sid))];
		if (hit.length === 1) return { sid: hit[0], file: files.find((f) => f.sid === hit[0])?.file };
		console.error(hit.length ? `"${arg}" 로 시작하는 대화가 여러 개입니다. 더 길게 적어주세요.` : `"${arg}" 로 시작하는 대화가 없습니다.`);
		process.exit(1);
	}
	const rows = running.map((x) => {
		const file = files.find((f) => f.sid === x.sid)?.file;
		const said = titleOf(file);
		return { ...x, file, said: !!said, title: said || '(아직 메시지 없음)' };
	});
	const talked = rows.filter((x) => x.said); // 확장이 미리 띄워 둔 빈 대화는 뺀다
	const pool = talked.length ? talked : rows;
	const here = pool.filter((x) => x.cwd === process.cwd());
	const show = here.length ? here : pool;
	if (!show.length) { console.log('실행 중인 대화가 없습니다. VS Code 에서 대화를 열거나 claude-relay new 를 실행하세요.'); return null; }
	if (show.length === 1) return show[0];
	show.forEach((x, i) => console.log(`${bold(String(i + 1))}  ${x.title}  ${dim(`${x.sid.slice(0, 8)} ${x.cwd}${x.running ? ' · 작업 중' : ''}`)}`));
	const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
	const n = await new Promise((ok) => { rl.question('번호: ', ok); rl.once('close', () => ok('')); });
	rl.close();
	return show[Number(n) - 1] || null;
}

function claudePath(dir) {
	try { const p = fs.readFileSync(path.join(dir, 'claude-path'), 'utf8'); if (fs.existsSync(p)) return p; } catch { /* 확장을 아직 안 썼다 */ }
	for (const d of (process.env.PATH || '').split(':')) if (d && fs.existsSync(path.join(d, 'claude'))) return path.join(d, 'claude');
	throw new Error('claude 를 찾지 못했습니다. VS Code 에서 대화를 한 번 연 뒤 다시 실행하세요.');
}

class Screen {
	constructor(target, r) {
		Object.assign(this, { r, sid: target.sid, file: target.file, fresh: !!target.fresh });
		this.running = false;
		this.asks = []; // 답을 기다리는 요청
		this.mine = new Set(); // 여기서 보낸 메시지
		this.seen = new Set(); // 이미 보여준 메시지
		this.streamed = new Set(); // 조각으로 이미 보여준 답변
		this.tail = null; // 아직 줄이 안 끝난 답변 글
		this.typed = [];
		this.leaving = false;
	}

	// ── 화면 ──
	print(text) {
		const out = process.stdout;
		if (this.rl && out.isTTY) {
			readline.moveCursor(out, 0, -this.rl.getCursorPos().rows);
			readline.cursorTo(out, 0);
			readline.clearScreenDown(out);
		}
		out.write(`${text}\n`);
		if (this.rl && out.isTTY) { this.rl.prevRows = 0; this.rl.prompt(true); }
	}
	status() {
		if (!this.rl) return;
		const a = this.asks[0];
		const want = a ? (a.question ? cyan('답 ❯ ') : yellow(`허용할까요? y/n${a.always ? '/a' : ''} ❯ `)) : this.running ? dim('작업 중 ') + '❯ ' : '❯ ';
		if (this.rl.getPrompt() === want) return;
		this.rl.setPrompt(want);
		if (process.stdout.isTTY) { readline.moveCursor(process.stdout, 0, -this.rl.getCursorPos().rows); readline.cursorTo(process.stdout, 0); readline.clearScreenDown(process.stdout); this.rl.prevRows = 0; }
		this.rl.prompt(true);
	}
	// 답변은 한 줄이 차거나 끝날 때마다 내보낸다.
	flow(text, done = false) {
		this.tail = (this.tail ?? `${green('●')} `) + clean(text);
		const max = Math.max(30, (process.stdout.columns || 100) - 2);
		for (;;) {
			const nl = this.tail.indexOf('\n');
			let cut = nl >= 0 ? nl : -1, skip = nl >= 0 ? 1 : 0;
			const line = nl >= 0 ? this.tail.slice(0, nl) : this.tail;
			if (width(line.replace(/\x1b\[\d+m/g, '')) > max) {
				let w = 0, i = 0, space = -1;
				for (const c of line.replace(/\x1b\[\d+m/g, (x) => '\u0000'.repeat(x.length))) { if (c !== '\u0000') w += WIDE.test(c) ? 2 : 1; if (w > max) break; if (c === ' ') space = i; i += c.length; }
				cut = space > i / 2 ? space : i; skip = space > i / 2 ? 1 : 0;
			}
			if (cut < 0) break;
			this.print(this.tail.slice(0, cut));
			this.tail = `  ${this.tail.slice(cut + skip)}`;
		}
		if (done) { if (this.tail.trim()) this.print(this.tail); this.tail = null; }
	}

	// ── 연결 ──
	async open() {
		this.history();
		await this.link();
		this.rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: '❯ ', historySize: 200 });
		this.print(dim(`Esc 중단 · Ctrl+D 나가기(대화는 계속 돎) · 줄 끝 \\ 로 줄바꿈`));
		this.status();
		this.rl.prompt(true);
		this.rl.on('line', (l) => { this.typed.push(l); clearTimeout(this.soon); if (!this.pasting) this.soon = setTimeout(() => this.enter(), 40); });
		this.rl.on('SIGINT', () => { if (this.rl.line || this.typed.length) { this.typed = []; this.rl.write(null, { ctrl: true, name: 'e' }); this.rl.write(null, { ctrl: true, name: 'u' }); } else if (this.running) this.interrupt(); else this.print(dim('나가려면 Ctrl+D 를 누르세요. 대화는 계속 돕니다.')); });
		this.rl.on('close', () => this.leave());
		if (!process.stdin.isTTY) return;
		process.stdout.write('\x1b[?2004h'); // 붙여넣은 여러 줄은 Enter 를 누를 때까지 한 메시지로 모은다
		process.stdin.on('keypress', (_, k) => {
			if (!k) return;
			if (k.name === 'paste-start') this.pasting = true;
			else if (k.name === 'paste-end') this.pasting = false;
			else if (k.name === 'escape' && this.running) this.interrupt();
		});
	}
	async link() {
		const args = this.fresh ? [...BASE, `--session-id=${this.sid}`] : [...BASE, `--resume=${this.sid}`];
		const live = this.r.list().find((x) => x.sid === this.sid);
		const start = live ? null : { bin: claudePath(this.r.DIR), args, cwd: this.cwdOf() };
		this.sock = await this.r.connect(this.sid, start);
		this.sock.write('{"relay":"terminal"}\n');
		let rest = '';
		this.sock.setEncoding('utf8');
		this.sock.on('data', (d) => { rest += d; let i; while ((i = rest.indexOf('\n')) >= 0) { const m = this.r.parse(rest.slice(0, i)); rest = rest.slice(i + 1); if (m) this.on(m); } });
		this.sock.on('error', () => {});
		this.sock.on('close', () => this.lost());
		this.request({ subtype: 'initialize' });
	}
	cwdOf() {
		if (this.fresh || !this.file) return process.cwd();
		const d = readTail(this.file).findLast((m) => m.cwd)?.cwd;
		return d && fs.existsSync(d) ? d : process.cwd();
	}
	// VS Code 에서 되감기를 하면 claude 가 새로 뜬다. 잠시 기다렸다 다시 붙는다.
	async lost() {
		if (this.leaving) return;
		for (let i = 0; i < 40; i++) {
			await this.r.sleep(200);
			if (this.r.list().some((x) => x.sid === this.sid)) { this.asks = []; this.running = false; this.print(dim('─ 대화가 다시 시작되어 새로 연결했습니다 ─')); await this.link(); this.status(); return; }
		}
		this.print(dim('대화가 종료되었습니다.'));
		this.leave();
	}
	leave() {
		if (this.leaving) return;
		this.leaving = true;
		process.stdout.write(`${process.stdout.isTTY ? '\x1b[?2004l' : ''}\n${dim(`다시 붙기: claude-relay attach ${this.sid.slice(0, 8)}`)}\n`);
		this.sock.end();
		setTimeout(() => process.exit(0), 100);
	}
	write(o) { this.sock.write(`${JSON.stringify(o)}\n`); }
	request(request) { this.write({ type: 'control_request', request_id: randomUUID(), request }); }
	interrupt() { this.request({ subtype: 'interrupt' }); }

	// ── 입력 ──
	enter() {
		let text = this.typed.join('\n');
		if (text.endsWith('\\')) { this.typed = [text.slice(0, -1)]; return; }
		this.typed = [];
		text = text.replace(/\\\n/g, '\n').trim();
		if (text === '/exit' || text === '/quit' || text === '/detach') return this.rl.close();
		const a = this.asks[0];
		if (a && a.question) { if (text) this.answer(a, text); return this.rl.prompt(); }
		if (a && /^(y|yes|n|no|a)$/i.test(text) && (a.always || !/^a$/i.test(text))) return this.decide(a, text[0].toLowerCase());
		if (!text) return this.rl.prompt();
		const uuid = randomUUID();
		this.mine.add(uuid);
		this.write({ type: 'user', session_id: '', parent_tool_use_id: null, uuid, message: { role: 'user', content: [{ type: 'text', text }] } });
		this.running = true;
		this.status();
		this.rl.prompt();
	}
	reply(a, response) {
		this.write({ type: 'control_response', response: { subtype: 'success', request_id: a.id, response } });
		this.asks.shift();
		this.present();
	}
	decide(a, k) {
		if (k === 'n') { this.print(red('거절했습니다.')); return this.reply(a, { behavior: 'deny', message: '사용자가 거절했습니다.' }); }
		this.print(green(k === 'a' ? '앞으로도 허용합니다.' : '허용했습니다.'));
		this.reply(a, { behavior: 'allow', updatedInput: a.input, ...(k === 'a' ? { updatedPermissions: a.always } : {}) });
	}
	answer(a, text) {
		const q = a.input.questions[a.at];
		const pick = /^[\d,\s]+$/.test(text) ? text.split(/[,\s]+/).filter(Boolean).map((n) => q.options[Number(n) - 1]) : null;
		if (pick && (pick.some((o) => !o) || (!q.multiSelect && pick.length > 1))) return this.print(dim('목록에 있는 번호를 적어주세요.'));
		a.answers[q.question] = pick ? pick.map((o) => o.label).join(', ') : text;
		if (++a.at < a.input.questions.length) return this.showQuestion(a);
		this.reply(a, { behavior: 'allow', updatedInput: { ...a.input, answers: a.answers } });
	}
	showQuestion(a) {
		const q = a.input.questions[a.at];
		this.print(`${cyan('?')} ${bold(clean(q.question))}\n${q.options.map((o, i) => `  ${i + 1}. ${clean(o.label)}${o.description ? dim(`  ${clean(o.description)}`) : ''}`).join('\n')}\n${dim(q.multiSelect ? '  번호를 쉼표로 여러 개, 또는 직접 입력' : '  번호 또는 직접 입력')}`);
	}
	present() {
		const a = this.asks[0];
		if (a && !a.shown) {
			a.shown = true;
			if (a.question) this.showQuestion(a);
			else this.print(`${yellow('■')} ${bold(clean(a.tool))} 실행 허용 요청\n${indent(a.tool === 'ExitPlanMode' ? clean(a.input.plan || '') : describe(a.tool, a.input, true), '  ')}${a.always ? `\n${dim(`  a: 앞으로도 허용 (${a.always.map(describeRule).map(clean).join('; ')})`)}` : ''}`);
		}
		this.status();
	}

	// ── claude 가 보낸 것 ──
	on(m) {
		if (m.type === 'control_request') {
			const q = m.request || {};
			if (q.subtype !== 'can_use_tool') { if (q.subtype) this.print(dim(`이 요청은 VS Code 나 휴대폰에서 답해주세요. (${clean(q.message || q.subtype)})`)); return; }
			if (this.asks.some((x) => x.id === m.request_id)) return;
			const question = q.tool_name === 'AskUserQuestion' && Array.isArray(q.input.questions);
			this.asks.push({ id: m.request_id, tool: q.tool_name, input: q.input || {}, question, at: 0, answers: {}, always: always(q.permission_suggestions) });
			this.running = true;
			return this.present();
		}
		if (m.type === 'control_cancel_request') {
			const i = this.asks.findIndex((x) => x.id === m.request_id);
			if (i >= 0) { const [a] = this.asks.splice(i, 1); if (a.shown) this.print(dim('다른 화면에서 답했거나 취소되었습니다.')); this.present(); }
			return;
		}
		if (m.parent_tool_use_id) return; // 하위 에이전트의 속사정은 VS Code 에서 본다
		if (m.type === 'system' && m.subtype === 'init') { this.running = true; if (m.session_id !== this.sid) { this.sid = m.session_id; this.print(dim('─ 새 대화 ─')); } } else if (m.type === 'system' && m.subtype === 'compact_boundary') this.print(dim('─ 대화가 압축되었습니다 ─'));
		else if (m.type === 'stream_event') this.piece(m.event);
		else if (m.type === 'assistant' || m.type === 'user') { if (m.uuid && this.seen.has(m.uuid)) return; if (m.uuid) this.seen.add(m.uuid); this.show(m); } else if (m.type === 'result') {
			if (this.tail !== null) this.flow('', true);
			this.running = false;
			if (m.is_error && !this.lastWasError && !this.stopped) this.print(red(`오류: ${clean(m.result || (m.errors || []).join('; ') || m.subtype)}`));
			this.lastWasError = this.stopped = false;
		}
		this.status();
	}
	piece(e) {
		this.running = true;
		if (e.type === 'message_start') { this.now = e.message.id; if (this.tail !== null) this.flow('', true); } else if (e.type === 'content_block_delta' && e.delta.type === 'text_delta') { this.streamed.add(this.now); this.flow(e.delta.text); } else if (e.type === 'content_block_stop' && this.tail !== null) this.flow('', true);
	}
	show(m, past = false) {
		const c = m.message.content;
		if (m.type === 'assistant') {
			for (const x of c) {
				if (x.type === 'text' && x.text.trim() && !this.streamed.has(m.message.id)) this.flow(x.text, true);
				if (x.type === 'tool_use' && x.name !== 'AskUserQuestion') this.print(`${green('●')} ${bold(clean(x.name))} ${dim(describe(x.name, x.input).replace(/\n/g, ' ⏎ '))}`);
			}
			if (m.error) this.lastWasError = true;
			return;
		}
		for (const x of Array.isArray(c) ? c : []) if (x.type === 'tool_result') { const t = textOf(x.content).trim(); if (t) this.print((x.is_error ? red : dim)(indent(firstLines(t, 4), '  │ '))); }
		const t = textOf(c).trim();
		if (!t || m.isMeta || m.isSynthetic || this.mine.has(m.uuid)) return;
		const out = /^<local-command-stdout>([\s\S]*)<\/local-command-stdout>$/.exec(t);
		if (out) { if (out[1].trim()) this.print(dim(indent(clean(out[1].trim()), '  '))); return; }
		const cmd = /<command-name>(.*?)<\/command-name>/.exec(t);
		if (t.startsWith('<') && !cmd) return;
		if (t.startsWith('[Request interrupted')) { this.stopped = true; if (this.tail !== null) this.flow('', true); this.print(dim('─ 중단됨 ─')); return; }
		this.print(`${cyan('❯')} ${clean(cmd ? cmd[1] : t)}${past ? '' : dim('  (다른 화면)')}`);
	}
	history() {
		if (!this.file || !fs.existsSync(this.file)) return;
		const all = readTail(this.file).filter((m) => (m.type === 'user' || m.type === 'assistant') && !m.isSidechain && m.message);
		for (const m of all) if (m.uuid) this.seen.add(m.uuid);
		const from = Math.max(0, all.findLastIndex((m, i) => isTalk(m) && all.slice(i).filter(isTalk).length >= 3));
		for (const m of all.slice(from)) this.show(m, true);
	}
}

module.exports = { main, transcripts, titleOf };
