// 확장이 claude 를 띄우는 방식 그대로 relay 를 실행해 실제 claude 와 시험한다.
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs'; import path from 'node:path';
const RELAY = path.resolve(import.meta.dirname, '../relay/claude-relay'), CLAUDE = process.env.CLAUDE_BIN, CWD = process.env.TEST_CWD;
// 새 HOME 이면 가짜 키를 승인해 둔다. 이미 쓰는 HOME 은 건드리지 않는다.
const conf = path.join(process.env.HOME, '.claude.json');
if (!fs.existsSync(conf)) fs.writeFileSync(conf, JSON.stringify({ hasCompletedOnboarding: true, customApiKeyResponses: { approved: [process.env.ANTHROPIC_API_KEY.slice(-20)], rejected: [] } }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (p) => { try { process.kill(p, 0); return true; } catch { return false; } };
const run = path.join(process.env.CLAUDE_RELAY_DIR, 'run');
const rec = (sid) => { try { return JSON.parse(fs.readFileSync(path.join(run, `${sid}.json`), 'utf8')); } catch { return null; } };
let bad = 0; const check = (name, ok, more = '') => { if (!ok) bad++; console.log(`${ok ? '통과' : '실패'}  ${name}${more ? `  (${more})` : ''}`); };
class Panel {
  constructor(extra = [], mode = 'default') {
    this.out = []; this.err = '';
    this.p = spawn(RELAY, [CLAUDE, '--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json', '--permission-prompt-tool=stdio', '--setting-sources=user,project,local', `--permission-mode=${mode}`, '--include-partial-messages', '--replay-user-messages', ...extra], { cwd: CWD, env: { ...process.env, CLAUDE_CODE_ENTRYPOINT: 'claude-vscode' } });
    let rest = ''; this.p.stdout.on('data', (d) => { rest += d; let i; while ((i = rest.indexOf('\n')) >= 0) { try { this.out.push(JSON.parse(rest.slice(0, i))); } catch { console.log('?', rest.slice(0, 200)); } rest = rest.slice(i + 1); } });
    this.p.stderr.on('data', (d) => { this.err += d; }); this.closed = new Promise((r) => this.p.on('exit', r));
  }
  w(o) { this.p.stdin.write(JSON.stringify(o) + '\n'); }
  async wait(f, ms = 25000) { for (const t = Date.now() + ms; Date.now() < t;) { const m = this.out.find(f); if (m) return m; await sleep(40); } return null; }
  async ask(request, ms) { const id = randomUUID().slice(0, 8); this.w({ type: 'control_request', request_id: id, request }); return (await this.wait((m) => m.type === 'control_response' && m.response.request_id === id, ms))?.response; }
  say(text) { this.w({ type: 'user', session_id: '', parent_tool_use_id: null, uuid: randomUUID(), message: { role: 'user', content: [{ type: 'text', text }] } }); }
  text() { return this.out.filter((m) => m.type === 'assistant').flatMap((m) => m.message.content).map((c) => c.text || '').join('|'); }
  async kill() { this.p.kill('SIGKILL'); await this.closed; }
}
const disk = (sid) => { const root = path.join(process.env.HOME, '.claude/projects'); for (const d of fs.readdirSync(root)) { const f = path.join(root, d, `${sid}.jsonl`); if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8'); } return ''; };

let a = new Panel(); const i1 = await a.ask({ subtype: 'initialize' });
check('새 대화 시작 (initialize)', i1?.subtype === 'success', a.err.slice(0, 200));
a.say('hello'); await a.wait((m) => m.type === 'result'); const sid = a.out.find((m) => m.type === 'system' && m.subtype === 'init').session_id; const pid = rec(sid).claude;
check('메시지와 답변', /REPLY/.test(a.text()), a.text());

a.say('SLOW please'); await a.wait((m) => m.type === 'stream_event' && /part3/.test(JSON.stringify(m))); await a.kill();
await sleep(300); check('답변 중 창 강제 종료 → claude 생존', alive(pid) && rec(sid).panels === 0);
let b = new Panel([`--resume=${sid}`]); const i2 = await b.ask({ subtype: 'initialize' });
check('재연결: 같은 claude 프로세스', rec(sid)?.claude === pid && i2?.subtype === 'success', `pid ${pid}`);
await b.wait((m) => m.type === 'result'); const ev = b.out.filter((m) => m.type === 'stream_event').map((m) => m.event.delta?.text || '').join('');
check('재연결: 진행 중이던 답변을 처음부터 끝까지 받음', ev === Array.from({ length: 12 }, (_, i) => `part${i + 1} `).join('') + 'SLOW-END', ev.slice(0, 40) + '…');
check('재연결: 답변이 한 번만 옴', (b.text().match(/SLOW-END/g) || []).length === 1);

b.out.length = 0; b.say('SLOW again'); await b.wait((m) => m.type === 'stream_event' && /part2 /.test(JSON.stringify(m))); await b.kill(); await sleep(300); check('창이 닫힌 직후에도 작업 중', rec(sid).running && !rec(sid).panels); for (let i = 0; i < 200 && rec(sid).running; i++) await sleep(100); await sleep(300);
check('창 없이 작업 완료 → 기록에 저장', (disk(sid).match(/SLOW-END/g) || []).length === 2 && rec(sid).running === false);

let c = new Panel([`--resume=${sid}`]); await c.ask({ subtype: 'initialize' }); c.say('TOOL run'); const q = await c.wait((m) => m.type === 'control_request' && m.request.subtype === 'can_use_tool'); await c.kill(); await sleep(300);
check('권한 요청 중 창 종료 → 승인 대기 유지', rec(sid).waiting === true && !fs.existsSync(path.join(CWD, 'relay-proof.txt')));
let d = new Panel([`--resume=${sid}`]); await d.ask({ subtype: 'initialize' }); const q2 = await d.wait((m) => m.type === 'control_request' && m.request.subtype === 'can_use_tool');
check('새 창에 같은 권한 요청이 다시 뜸', q2?.request_id === q.request_id);
d.w({ type: 'control_response', response: { subtype: 'success', request_id: q2.request_id, response: { behavior: 'allow', updatedInput: q2.request.input } } }); await d.wait((m) => m.type === 'result');
check('새 창에서 승인 → 실행', fs.existsSync(path.join(CWD, 'relay-proof.txt')) && /TOOL-DONE/.test(d.text()));

d.out.length = 0; d.say('SLOW stop me'); await d.wait((m) => m.type === 'stream_event' && /part2 /.test(JSON.stringify(m))); await d.ask({ subtype: 'interrupt' }); const r = await d.wait((m) => m.type === 'result', 5000);
check('중단', !!r && !/SLOW-END/.test(d.text()));
const rc = await d.ask({ subtype: 'remote_control', enabled: true }, 15000);
console.log('참고  remote_control 요청에 대한 claude 의 답:', JSON.stringify(rc)?.slice(0, 260));

{ // 두 화면이 한 대화를 함께 본다
  const e = new Panel([`--resume=${sid}`]); await e.ask({ subtype: 'initialize' });
  check('두 화면이 같은 claude에 동시에 연결', rec(sid).panels === 2 && rec(sid).claude === pid);
  d.out.length = e.out.length = 0; e.say('from second'); await Promise.all([d.wait((m) => m.type === 'result'), e.wait((m) => m.type === 'result')]);
  check('한쪽이 보낸 메시지와 답변이 다른 쪽에도 보임', d.out.some((m) => m.type === 'user' && JSON.stringify(m).includes('from second')) && /REPLY/.test(d.text()) && /REPLY/.test(e.text()));
  fs.rmSync(path.join(CWD, 'relay-proof.txt'), { force: true }); d.out.length = e.out.length = 0; d.say('TOOL both'); const isAsk = (m) => m.type === 'control_request' && m.request.subtype === 'can_use_tool';
  const [q3, q4] = await Promise.all([d.wait(isAsk), e.wait(isAsk)]); check('권한 요청이 두 화면에 모두 뜸', q3 && q3.request_id === q4?.request_id);
  e.w({ type: 'control_response', response: { subtype: 'success', request_id: q4.request_id, response: { behavior: 'allow', updatedInput: q4.request.input } } });
  check('한쪽에서 승인하면 다른 쪽 요청은 닫힘', !!(await d.wait((m) => m.type === 'control_cancel_request' && m.request_id === q3.request_id, 4000)));
  d.w({ type: 'control_response', response: { subtype: 'success', request_id: q3.request_id, response: { behavior: 'deny', message: 'late' } } }); await d.wait((m) => m.type === 'result');
  check('늦은 답은 무시되고 한 번만 실행', fs.existsSync(path.join(CWD, 'relay-proof.txt')) && /TOOL-DONE/.test(d.text()));
  const [x, y] = await Promise.all([d.ask({ subtype: 'set_permission_mode', mode: 'default' }), e.ask({ subtype: 'mcp_status' })]); check('화면마다 자기 요청의 답만 받음', x?.subtype === 'success' && y?.subtype === 'success' && !('mcpServers' in (x.response || {})) && 'mcpServers' in y.response);
  await d.kill(); await sleep(300); e.out.length = 0; e.say('still here'); await e.wait((m) => m.type === 'result'); check('한쪽을 닫아도 다른 쪽은 계속', /REPLY/.test(e.text()) && rec(sid).panels === 1); await e.kill();
}

const u = new Panel(); await u.ask({ subtype: 'initialize' }); const before = fs.readdirSync(run).filter((n) => n.endsWith('.json')).length; await u.kill(); await sleep(7000);
check('안 쓴 빈 대화는 정리됨', fs.readdirSync(run).filter((n) => n.endsWith('.json')).length === before - 1);
check('다른 호출은 그대로 통과 (--version)', /Claude Code/.test(execFileSync(RELAY, [CLAUDE, '--version'], { encoding: 'utf8' })));

{ // /clear, 분기, 되감기, 터미널에서 열린 대화
  const g = new Panel(); await g.ask({ subtype: 'initialize' }); g.say('one'); await g.wait((m) => m.type === 'result'); g.say('two'); await g.wait((m) => m.type === 'result' && g.out.filter((x) => x.type === 'result').length > 1);
  const s1 = g.out.find((m) => m.type === 'system' && m.subtype === 'init').session_id; const gp = rec(s1).claude;
  await g.kill(); const fk = new Panel([`--resume=${s1}`, '--fork-session']); await fk.ask({ subtype: 'initialize' }); fk.say('forked'); await fk.wait((m) => m.type === 'result'); const fs1 = fk.out.find((m) => m.type === 'system' && m.subtype === 'init').session_id;
  check('분기: 새 id와 새 프로세스, 원본은 그대로', fs1 !== s1 && rec(fs1)?.claude !== gp && alive(gp)); await fk.kill();
  const at = disk(s1).split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((m) => m.type === 'assistant').uuid;
  const rw = new Panel([`--resume=${s1}`, `--resume-session-at=${at}`]); await rw.ask({ subtype: 'initialize' }); rw.say('rewound'); await rw.wait((m) => m.type === 'result');
  check('되감기: 이전 프로세스를 끝내고 다시 시작', !alive(gp) && rec(s1) && rec(s1).claude !== gp && /REPLY/.test(rw.text()));
  const cp = rec(s1).claude; rw.out.length = 0; rw.say('/clear'); await sleep(2500); rw.say('fresh'); await rw.wait((m) => m.type === 'assistant'); await sleep(500);
  const s2 = rw.out.findLast((m) => m.type === 'system' && m.subtype === 'init')?.session_id; await rw.kill();
  const cl = new Panel([`--resume=${s2}`]); await cl.ask({ subtype: 'initialize' }); check('/clear: 새 id로 이어지고 재연결됨', s2 !== s1 && rec(s2)?.claude === cp && !rec(s1), `${s1.slice(0, 8)} → ${s2?.slice(0, 8)}`); await cl.kill();
  const reg = path.join(process.env.HOME, '.claude/sessions', `${process.pid}.json`); fs.writeFileSync(reg, JSON.stringify({ pid: process.pid, sessionId: s1 }));
  const t = new Panel([`--resume=${s1}`]); await Promise.race([t.closed, sleep(5000)]); check('터미널에서 열린 대화는 거절 (이중 실행 방지)', /터미널/.test(t.err) && !rec(s1)); fs.unlinkSync(reg);
}
{ // 다시 붙은 창은 지금의 권한 모드를 안다
  const h = new Panel(); const first = await h.ask({ subtype: 'initialize' }); h.say('SLOW mode'); await h.wait((m) => m.type === 'stream_event' && /part2 /.test(JSON.stringify(m))); const s3 = h.out.find((m) => m.type === 'system' && m.subtype === 'init').session_id;
  await h.ask({ subtype: 'set_permission_mode', mode: 'acceptEdits' }); await sleep(300); await h.kill();
  const k = new Panel([`--resume=${s3}`]); const again = await k.ask({ subtype: 'initialize' }); const replayed = await k.wait((m) => m.type === 'system' && m.subtype === 'init', 3000);
  check('재연결: 바뀐 권한 모드를 받음', first.response.current_permission_mode === 'default' && again.response.current_permission_mode === 'acceptEdits', again.response.current_permission_mode);
  check('재연결: 작업 중에 다시 받는 init 도 지금 모드', replayed?.permissionMode === 'acceptEdits', replayed?.permissionMode); await k.kill();
}

{ // 컨테이너가 강제로 꺼진 뒤 남은 PID 를 다른 프로세스가 쓰는 경우
  const g = new Panel(); await g.ask({ subtype: 'initialize' }); g.say('before crash'); await g.wait((m) => m.type === 'result'); await sleep(300); const s4 = g.out.find((m) => m.type === 'system' && m.subtype === 'init').session_id; const old = rec(s4);
  process.kill(old.pid, 'SIGKILL'); process.kill(old.claude, 'SIGKILL'); await g.closed; await sleep(1100); // macOS 의 ps 는 시작 시각을 초 단위로만 준다
  const other = spawn('sleep', ['60']), sessions = path.join(process.env.HOME, '.claude/sessions'), f = path.join(run, `${s4}.json`);
  const reuse = (r) => fs.writeFileSync(f, JSON.stringify({ ...r, pid: other.pid, claude: other.pid }));
  // claude 가 남긴 등록 파일도 같은 PID 를 가리킨다
  const reg = path.join(sessions, `${other.pid}.json`); fs.writeFileSync(reg, JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(sessions, `${old.claude}.json`), 'utf8')), pid: other.pid })); fs.rmSync(path.join(sessions, `${old.claude}.json`));
  reuse(old); execFileSync(RELAY, ['stop', s4]); await sleep(200); check('PID 재사용: stop 이 무관한 프로세스를 끄지 않음', other.exitCode === null && other.signalCode === null);
  if (other.signalCode === null) {
    const n = new Panel([`--resume=${s4}`]); const i = await n.ask({ subtype: 'initialize' }, 10000); check('PID 재사용: 대화가 다시 열림', i?.subtype === 'success' && rec(s4)?.claude !== other.pid, n.err.slice(0, 120)); await n.kill();
    execFileSync(RELAY, ['stop', s4]); fs.writeFileSync(reg, JSON.stringify({ pid: other.pid, sessionId: s4, procStart: 'another process' })); reuse(old);
    const t = new Panel([`--resume=${s4}`]); await Promise.race([t.closed, sleep(5000)]); check('PID 재사용: 그 PID 의 진짜 claude 는 여전히 거절', /터미널/.test(t.err)); await t.kill();
    const { started, ...v040 } = old; reuse(v040); check('0.4.0 이 남긴 기록은 PID 로만 판단', execFileSync(RELAY, ['list'], { encoding: 'utf8' }).includes(s4));
  }
  fs.rmSync(reg, { force: true }); fs.rmSync(f, { force: true }); other.kill();
}
execFileSync(RELAY, ['stop', '--all'], { stdio: 'inherit' }); check('stop --all 뒤 남은 프로세스 없음', !alive(pid));
console.log(bad ? `\n실패 ${bad}개` : '\n모두 통과'); process.exit(bad ? 1 : 0);
