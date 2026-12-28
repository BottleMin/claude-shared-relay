// 한 대화를 VS Code 와 터미널의 공식 claude 에서 번갈아 열 때 경고도 막힘도 없고, claude 가 늘 하나인지 본다.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs'; import net from 'node:net'; import path from 'node:path';
import { RELAY, CLAUDE, CWD, Panel, alive, begin, check, disk, failed, init, isAsk, rec, refusal, registered, run, sleep, tmux, until } from './panel.mjs';

const WARNING = /also open in|can't see each other/;
const sessions = path.join(process.env.HOME, '.claude/sessions');
// 이 대화를 열고 있는 살아 있는 claude 들
const open = (sid) => fs.readdirSync(sessions).filter((n) => n.endsWith('.json')).map((n) => registered(n.slice(0, -5))).filter((r) => r?.sessionId === sid && alive(r.pid));
const cliOf = (sid) => open(sid).find((r) => r.entrypoint === 'cli');
const idle = (sid) => until(() => { const r = cliOf(sid); return r?.status === 'idle' ? r : null; });

let n = 0;
class Shell { // README 대로 claude 를 감싼 사용자의 셸
  constructor(cwd = CWD) {
    this.pane = tmux('new-session', '-d', '-P', '-F', '#{pane_id}', '-s', `sh${n++}`, '-x', '180', '-y', '45', '-c', cwd, 'bash', '--norc', '--noprofile');
    this.run(`PS1='$ '; claude() { '${RELAY}' claude "$@"; }`);
  }
  key(...k) { tmux('send-keys', '-t', this.pane, ...k); }
  run(text) { tmux('send-keys', '-t', this.pane, '-l', text); this.key('Enter'); }
  async type(text) { tmux('send-keys', '-t', this.pane, '-l', text); await sleep(400); this.key('Enter'); }
  text() { return tmux('capture-pane', '-p', '-S', '-200', '-t', this.pane).split('\n').map((l) => l.trim()).filter(Boolean).join(' '); }
  sees(re, ms) { return until(() => re.test(this.text()), ms); }
}
const clean = async (sh, sid) => { const r = await idle(sid); await sleep(700); return !!r && open(sid).length === 1 && !WARNING.test(sh.text()); };

async function backAndForth() {
  const { p, sid } = await begin('from vscode'); const old = rec(sid).claude; const sh = new Shell(); let code = null; p.closed.then((c) => { code = c; });
  sh.run(`claude --resume ${sid}`); check('VS Code 에 열린 채로 claude --resume: 경고 없이 열리고 claude 는 하나', await clean(sh, sid) && !alive(old), sh.text().slice(-200));
  check('열려 있던 VS Code 패널은 오류 없이 닫힘 (0)', !!(await until(() => code !== null, 3000)) && code === 0, `${code}`);
  await sh.type('from terminal'); await until(() => /from terminal[\s\S]*REPLY/.test(disk(sid))); const cli = await idle(sid);
  const b = new Panel([`--resume=${sid}`]); const i = await init(b); check('터미널에 열린 채로 VS Code 에서 열기: 막히지 않고 이어받음', i?.subtype === 'success' && !alive(cli.pid) && open(sid).length === 1, b.err.slice(0, 200));
  check('터미널에는 옮겨간 이유와 되돌리는 명령이 남음', await sh.sees(/옮겨갔습니다.*claude --resume/, 3000));
  b.say('vscode again'); await b.wait((m) => m.type === 'result');
  sh.run('claude -c'); check('claude -c: 경고 없음', await clean(sh, sid), sh.text().slice(-200));
  const kept = disk(sid).trim().split('\n').map(JSON.parse), byId = new Map(kept.filter((m) => m.uuid).map((m) => [m.uuid, m])); let m = kept.filter((x) => x.type === 'assistant').at(-1), chain = ''; while (m) { chain += JSON.stringify(m.message || ''); m = byId.get(m.parentUuid); }
  check('기록이 갈라지지 않고 한 줄기', ['from vscode', 'from terminal', 'vscode again'].every((t) => chain.includes(t)));
  sh.key('C-z'); await sleep(800); sh.run('echo SHELL-$((40+2))'); check('Ctrl+Z 로 셸에 나갔다가', await sh.sees(/SHELL-42/, 4000)); sh.run('fg'); await sleep(800); await sh.type('after fg'); check('fg 로 돌아옴', !!(await until(() => /after fg/.test(disk(sid)))));
}

async function insideClaude() {
  const ws = path.join(CWD, 'pick'); fs.mkdirSync(ws); const seen = path.join(process.env.HOME, 'user-hook');
  fs.writeFileSync(path.join(process.env.HOME, '.claude/settings.json'), JSON.stringify({ hooks: { SessionStart: [{ matcher: 'resume', hooks: [{ type: 'command', command: `touch ${seen}` }] }] } }));
  const one = await begin('ALPHA talk'); const a = new Shell(); a.run('claude'); await a.sees(/auto mode|shortcuts|manual mode/, 10000); await sleep(500);
  await a.type(`/resume ${one.sid}`); check('claude 안에서 /resume: 경고 없음', await clean(a, one.sid), a.text().slice(-200)); check('사용자가 설정한 훅도 그대로 돎', fs.existsSync(seen));
  a.key('C-c'); a.key('C-c'); await until(() => !open(one.sid).length);
  const two = await begin('BRAVO talk'); const b = new Shell(); b.run('claude --resume'); await b.sees(/BRAVO/, 10000); await sleep(800); b.key('Enter');
  check('claude --resume 목록에서 고르기: 경고 없음', await clean(b, two.sid), b.text().slice(-200));
}

async function waitsForVSCode() {
  const { p, sid } = await begin(); const old = rec(sid).claude; p.out.length = 0; p.say('SLOW job'); await p.wait((m) => m.type === 'stream_event');
  const sh = new Shell(); sh.run(`claude --resume ${sid}`); const said = await sh.sees(/아직 작업 중/, 5000);
  check('VS Code 가 작업 중이면 끄지 않고 기다림', said && alive(old) && !cliOf(sid), sh.text().slice(-200)); await p.wait((m) => m.type === 'result');
  check('끝나면 경고 없이 열리고 답변은 온전함', await clean(sh, sid) && /SLOW-END/.test(disk(sid)), sh.text().slice(-200));
}

async function waitsForApproval() {
  const { p, sid } = await begin(); p.say('TOOL run'); const q = await p.wait(isAsk); const sh = new Shell(); sh.run(`claude --resume ${sid}`);
  check('승인 대기 중이면 알려주고 기다림', await sh.sees(/승인이나 답을 기다리고/, 5000) && !cliOf(sid)); sh.key('C-c'); await sleep(500); sh.run('echo SHELL-$((40+2))'); await sh.sees(/SHELL-42/, 3000);
  p.out.length = 0; p.w({ type: 'control_response', response: { subtype: 'success', request_id: q.request_id, response: { behavior: 'allow', updatedInput: q.request.input } } }); const done = await p.wait((m) => m.type === 'result'); await sleep(1500);
  check('Ctrl+C 로 그만두면 VS Code 가 그대로 이어감', !!done && !!rec(sid) && !cliOf(sid));
}

async function waitsForTasks() {
  const { p, sid } = await begin(); const old = rec(sid).claude; p.out.length = 0; p.say('TOOLBG run'); await p.wait((m) => m.type === 'result'); const sh = new Shell(); sh.run(`claude --resume ${sid}`);
  check('백그라운드 명령이 돌면 끄지 않고 기다림', await sh.sees(/백그라운드 작업이/, 5000) && alive(old) && !cliOf(sid), sh.text().slice(-200));
  check('백그라운드 명령이 끝나면 열림', await clean(sh, sid) && /<status>completed/.test(disk(sid)), sh.text().slice(-200));
}

async function terminalBusy(text, want, message) {
  const { p, sid } = await begin(); await p.kill(); const sh = new Shell(); sh.run(`claude --resume ${sid} --permission-mode default`); await idle(sid); await sleep(300); await sh.type(text); const r = await until(() => { const x = cliOf(sid); return x?.status === want ? x : null; });
  const e = await refusal(sid, 26000); check(`터미널이 ${want} 이면 끄지 않고 알려줌`, message.test(e) && !!r && alive(r.pid), e.slice(0, 150) || sh.text().slice(-200));
}

async function neverKillsStrangers() {
  const { p, sid } = await begin(); await p.kill(); execFileSync(RELAY, ['stop', sid]); const other = spawn('sleep', ['60']); const f = path.join(sessions, `${other.pid}.json`);
  const left = (startedAt) => fs.writeFileSync(f, JSON.stringify({ pid: other.pid, sessionId: sid, kind: 'interactive', entrypoint: 'cli', status: 'idle', startedAt }));
  left(Date.now() - 60000); const e = await refusal(sid, 5000); check('PID 를 물려받은 무관한 프로세스는 끄지 않음', alive(other.pid) && /다른 claude/.test(e), e.slice(0, 100)); other.kill(); fs.rmSync(f);
}

async function oldRelay() {
  const sid = '0ddba11d-0000-4000-8000-000000000000'; fs.writeFileSync(path.join(run, `${sid}.json`), JSON.stringify({ sid, pid: process.pid, claude: 0 })); const s = net.createServer((c) => c.on('error', () => {}).resume()).listen(path.join(run, `${sid}.sock`));
  const sh = new Shell(); sh.run(`claude --resume ${sid}`); check('업데이트 전 relay 면 멈춰 있지 않고 방법을 알려줌', await sh.sees(/업데이트 전의 relay.*claude-relay stop/, 6000)); s.close(); fs.rmSync(path.join(run, `${sid}.json`), { force: true });
}

async function passesThrough() {
  const sh = new Shell(); sh.run('claude --version'); check('다른 호출은 그대로 통과', await sh.sees(/\d+\.\d+\.\d+ \(Claude Code\)/, 5000)); const q = new Shell(); q.run(`claude "it's a TEST"`); await q.sees(/it's a TEST/, 8000); check('질문의 따옴표가 깨지지 않음', !!(await until(() => fs.readdirSync(path.join(process.env.HOME, '.claude/projects')).some((d) => fs.readdirSync(path.join(process.env.HOME, '.claude/projects', d)).some((x) => x.endsWith('.jsonl') && /"it's a TEST"/.test(fs.readFileSync(path.join(process.env.HOME, '.claude/projects', d, x), 'utf8')))))));
}

await backAndForth(); // claude -c 는 가장 최근 대화를 열어서 먼저 혼자 돌린다
await Promise.all([insideClaude(), waitsForVSCode(), waitsForApproval(), waitsForTasks(), terminalBusy('TOOL now', 'waiting', /답을 기다리고/), terminalBusy('SLOW LONG', 'busy', /아직 작업 중/), neverKillsStrangers(), oldRelay(), passesThrough()]);
process.exit(failed() ? 1 : 0);
