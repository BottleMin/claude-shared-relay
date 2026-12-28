// 확장이 claude 를 띄우는 방식 그대로 relay 를 실행하는 가짜 VS Code 창과, 시험들이 함께 쓰는 것.
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs'; import path from 'node:path';
export const RELAY = path.resolve(import.meta.dirname, '../relay/claude-relay'), CLAUDE = process.env.CLAUDE_BIN, CWD = process.env.TEST_CWD;
// 새 HOME 이면 가짜 키를 승인해 둔다. 이미 쓰는 HOME 은 건드리지 않는다.
const conf = path.join(process.env.HOME, '.claude.json');
if (!fs.existsSync(conf)) fs.writeFileSync(conf, JSON.stringify({ hasCompletedOnboarding: true, theme: 'light', projects: { [fs.realpathSync(CWD)]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } }, customApiKeyResponses: { approved: [process.env.ANTHROPIC_API_KEY.slice(-20)], rejected: [] } }));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const alive = (p) => { try { process.kill(p, 0); return true; } catch { return false; } };
export const run = path.join(process.env.CLAUDE_RELAY_DIR, 'run');
export const rec = (sid) => { try { return JSON.parse(fs.readFileSync(path.join(run, `${sid}.json`), 'utf8')); } catch { return null; } };
let bad = 0; export const failed = () => bad; export const check = (name, ok, more = '') => { if (!ok) bad++; console.log(`${ok ? '통과' : '실패'}  ${name}${more ? `  (${more})` : ''}`); };
export class Panel {
  constructor(extra = [], mode = 'default', env = {}) {
    this.out = []; this.err = '';
    this.p = spawn(RELAY, [CLAUDE, '--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json', '--permission-prompt-tool=stdio', '--setting-sources=user,project,local', `--permission-mode=${mode}`, '--include-partial-messages', '--replay-user-messages', ...extra], { cwd: CWD, env: { ...process.env, CLAUDE_CODE_ENTRYPOINT: 'claude-vscode', ...env } });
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
export const disk = (sid) => { const root = path.join(process.env.HOME, '.claude/projects'); for (const d of fs.readdirSync(root)) { const f = path.join(root, d, `${sid}.jsonl`); if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8'); } return ''; };

// tmux 를 터미널로 쓰는 시험들이 함께 쓰는 것
export const tmux = (...a) => spawnSync('tmux', a, { encoding: 'utf8' }).stdout.trim();
export const moved = (sid) => { try { return JSON.parse(fs.readFileSync(path.join(run, `${sid}.tmux`), 'utf8')); } catch { return null; } };
export const registered = (pid) => { try { return JSON.parse(fs.readFileSync(path.join(process.env.HOME, '.claude/sessions', `${pid}.json`), 'utf8')); } catch { return null; } };
export const until = async (f, ms = 20000) => { for (const t = Date.now() + ms; Date.now() < t; await sleep(100)) { const v = f(); if (v) return v; } return null; };
export const inTmux = (sid, ms) => until(() => { const r = moved(sid); return r && registered(r.claude)?.status === 'idle' && !rec(sid) ? r : null; }, ms);
export const type = async (r, text) => { tmux('send-keys', '-t', r.pane, '-l', text); await sleep(400); tmux('send-keys', '-t', r.pane, 'Enter'); };
export const status = (r, want) => until(() => registered(r.claude)?.status === want);
export const init = (p) => p.ask({ subtype: 'initialize' });
export const isAsk = (m) => m.type === 'control_request' && m.request.subtype === 'can_use_tool';
export async function begin(text = 'hello', env) { const p = new Panel([], 'default', env); await init(p); p.say(text); await p.wait((m) => m.type === 'result'); return { p, sid: p.out.find((m) => m.type === 'system' && m.subtype === 'init').session_id }; }
export const refusal = async (sid, ms) => { const p = new Panel([`--resume=${sid}`]); await Promise.race([p.closed, sleep(ms)]); const e = p.err; await p.kill(); return e; };
