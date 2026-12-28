// VS Code 가 꺼진 대화가 tmux 의 공식 claude 로 넘어가고 돌아오는지, 넘기면 안 되는 때에 가만히 있는지 본다.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs'; import path from 'node:path';
import { RELAY, Panel, alive, begin, check, disk, failed, inTmux, init, isAsk, moved, rec, refusal, registered, run, sleep, status, tmux, type, until } from './panel.mjs';


async function roundTrip() {
  const { p, sid } = await begin(); await p.ask({ subtype: 'set_permission_mode', mode: 'acceptEdits' }); p.out.length = 0;
  p.say('SLOW job'); await p.wait((m) => m.type === 'stream_event' && /part2 /.test(JSON.stringify(m))); const pid = rec(sid).claude; await p.kill(); await sleep(3000);
  check('답변 중에는 넘기지 않음', rec(sid)?.claude === pid && !moved(sid));
  const r = await inTmux(sid, 25000);
  check('답변이 끝나면 tmux 의 공식 claude 로 넘어감', r && registered(r.claude)?.entrypoint === 'cli' && registered(r.claude)?.sessionId === sid && tmux('display', '-p', '-t', r.pane, '#{session_name}') === 'claude');
  if (!r) return;
  check('답변이 끝까지 남고 이전 프로세스는 끝남', /SLOW-END/.test(disk(sid)) && !alive(pid));
  await sleep(500); check('권한 모드가 이어짐', /accept edits on/.test(tmux('capture-pane', '-p', '-t', r.pane)));
  check('list 에 tmux 로 나옴', new RegExp(`${sid}.*tmux`).test(execFileSync(RELAY, ['list'], { encoding: 'utf8' })));
  await type(r, 'from tmux'); await until(() => /from tmux[\s\S]*REPLY/.test(disk(sid))); await status(r, 'idle');
  const b = new Panel([`--resume=${sid}`]); const i = await init(b); check('VS Code 로 돌아오면 tmux 의 claude 를 끝내고 이어받음', i?.subtype === 'success' && !alive(r.claude) && !moved(sid) && !!rec(sid), b.err.slice(0, 150));
  b.say('back again'); await b.wait((m) => m.type === 'result'); check('기록 하나에 모두 이어짐', ['hello', 'SLOW job', 'from tmux', 'back again'].every((t) => disk(sid).includes(t)));
  await b.kill(); const again = await inTmux(sid); check('다시 닫으면 다시 넘어감', !!again); if (!again) return;
  const c = new Panel([`--resume=${sid}`]); await init(c); await c.kill(); check('tmux 에서 가져온 대화는 보기만 하고 닫아도 돌아감', !!(await inTmux(sid)));
}

async function keeps() {
  const { p, sid } = await begin(); p.say('TOOL run'); await p.wait(isAsk); await p.kill();
  const g = await begin('hello'); g.p.out.length = 0; g.p.say('TOOLBG run'); await g.p.wait((m) => m.type === 'result'); await g.p.kill();
  const off = await begin('hello', { CLAUDE_RELAY_TMUX: '0' }); await off.p.kill();
  const seen = await begin('hello'); await sleep(7500);
  const log = fs.readFileSync(path.join(run, `${g.sid}.log`), 'utf8'); check('백그라운드 명령이 도는 동안 끝내지 않음', !!rec(g.sid) && !/end:/.test(log), log.split('\n').at(-2));
  check('화면이 붙어 있으면 넘기지 않음', rec(seen.sid)?.panels === 1 && !moved(seen.sid)); await seen.p.kill();
  check('승인 대기 중이면 넘기지 않음', rec(sid)?.waiting === true && !moved(sid));
  check('CLAUDE_RELAY_TMUX=0 이면 넘기지 않음', !!rec(off.sid) && !moved(off.sid));
  check('백그라운드 명령이 끝나면 넘어감', !!(await inTmux(g.sid)) && /<status>completed/.test(disk(g.sid)));
}

const screen = (r) => tmux('capture-pane', '-p', '-t', r.pane).split('\n').filter((l) => l.trim()).slice(-8).join(' ⏎ ');
async function handedOver() { const { p, sid } = await begin(); await p.kill(); const r = await inTmux(sid); if (!r) throw new Error(`tmux 로 넘어가지 않음: ${sid}`); return { r, sid }; }

async function refusesWaiting() {
  const { r, sid } = await handedOver(); await type(r, 'TOOL now'); await status(r, 'waiting'); const e = await refusal(sid, 8000);
  check('tmux 에서 승인 대기 중이면 끄지 않고 알려줌', /답을 기다리고/.test(e) && alive(r.claude), e ? '' : screen(r));
}

async function refusesBusy() {
  const { r, sid } = await handedOver(); await type(r, 'SLOW LONG'); await status(r, 'busy'); const e = await refusal(sid, 26000);
  check('tmux 에서 작업 중이면 끄지 않고 알려줌', /아직 작업 중/.test(e) && alive(r.claude), e ? '' : screen(r));
}

async function clears() {
  const { r, sid } = await handedOver(); await type(r, '/clear'); const other = await until(() => registered(r.claude)?.sessionId !== sid); const o = new Panel([`--resume=${sid}`]); const i = await init(o);
  check('tmux 에서 /clear 한 뒤 옛 대화를 열어도 tmux 의 새 대화는 그대로', other && i?.subtype === 'success' && alive(r.claude), other ? o.err.slice(0, 150) : screen(r)); await o.kill();
}

async function attaches() {
  const { r, sid } = await handedOver(); const outer = (...a) => spawnSync('tmux', ['-L', 'outer', ...a], { encoding: 'utf8' }).stdout;
  outer('new-session', '-d', '-s', 'me', '-x', '150', '-y', '40', 'env', '-u', 'TMUX', '-u', 'TMUX_PANE', RELAY, 'attach', sid.slice(0, 8));
  check('attach 로 tmux 의 공식 화면이 열림', !!(await until(() => /REPLY/.test(outer('capture-pane', '-p', '-t', 'me')) && /for agents/.test(outer('capture-pane', '-p', '-t', 'me')), 8000)));
  const current = () => tmux('display', '-p', '-t', '=claude:', '#{pane_id}'); tmux('new-window', '-t', '=claude:', RELAY, 'attach', sid);
  await sleep(300); check('tmux 안에서 attach 하면 그 창으로 옮겨감', !!(await until(() => current() === r.pane, 8000)), current()); outer('kill-server');
}

async function endsUnused() {
  const { p, sid } = await begin('hello', { CLAUDE_RELAY_TMUX: '0' }); await p.kill(); execFileSync(RELAY, ['stop', sid]);
  const v = new Panel([`--resume=${sid}`]); await init(v); await v.kill(); await until(() => !rec(sid), 12000); check('기록만 열어 본 대화는 끝내고 tmux 창을 만들지 않음', !rec(sid) && !moved(sid));
}

await Promise.all([roundTrip(), keeps(), refusesWaiting(), refusesBusy(), clears(), attaches(), endsUnused()]);
process.exit(failed() ? 1 : 0);
