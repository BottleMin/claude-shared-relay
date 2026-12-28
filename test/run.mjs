// 임시 HOME 과 가짜 API 로 protocol.mjs 를 돌린다. claude 는 CLAUDE_BIN 또는 PATH 에서 찾는다.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const here = import.meta.dirname;
let bin = process.env.CLAUDE_BIN;
if (!bin) { try { bin = execFileSync('sh', ['-c', 'command -v claude'], { encoding: 'utf8' }).trim(); } catch { console.error('claude 를 찾지 못했습니다. npm install -g @anthropic-ai/claude-code 로 설치하거나 CLAUDE_BIN 을 지정하세요.'); process.exit(1); } }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-test-'));
for (const d of ['home', 'ws']) fs.mkdirSync(path.join(tmp, d));
// 이 셸에 있는 Claude 설정이 시험에 섞이지 않게 필요한 것만 넘긴다.
const env = { PATH: process.env.PATH, HOME: path.join(tmp, 'home'), CLAUDE_RELAY_DIR: path.join(tmp, 'relay'), CLAUDE_BIN: bin, TEST_CWD: path.join(tmp, 'ws'), CLAUDE_RELAY_ORPHAN_MS: '2000',
	ANTHROPIC_API_KEY: 'dummy-not-a-key', ANTHROPIC_BASE_URL: 'http://127.0.0.1:18999', DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
const api = spawn(process.execPath, [path.join(here, 'mock-api.mjs')], { stdio: 'inherit' });
await new Promise((r) => setTimeout(r, 800));
const code = await new Promise((r) => spawn(process.execPath, [path.join(here, 'protocol.mjs')], { stdio: 'inherit', env }).on('exit', r));
try { execFileSync(path.join(here, '../relay/claude-relay'), ['stop', '--all'], { env }); } catch { /* 이미 끝남 */ }
api.kill();
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(code ?? 1);
