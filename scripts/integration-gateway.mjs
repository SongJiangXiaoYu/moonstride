/**
 * integration-gateway.mjs — shared 的 HttpRpc 客户端 ↔ 内核网关 端到端互通验收。
 * 覆盖：鉴权 401、配对换 token、session/prompt(202 accepted) + SSE 事件流、记忆往返、错码拒绝。
 * 用法：node scripts/integration-gateway.mjs（仓库根目录）；全过 exit 0。
 */
import {spawn} from 'node:child_process';
import {pairAndConnect} from '../shared/dist/index.js';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const PYTHON =
  process.env.MOONSTRIDE_PYTHON ||
  '<LOCAL_PATH>';
const KERNEL_CWD = path.resolve(process.cwd(), 'kernel');
const PORT = 47831;
const CODE = '135791';
const BASE = `http://127.0.0.1:${PORT}`;

let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!cond) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const main = async () => {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'moonstride-gw-'));
  const workspace = path.join(configDir, 'workspace');
  fs.mkdirSync(workspace, {recursive: true});
  fs.writeFileSync(path.join(workspace, 'notes.md'), 'The launch date is June 1.\n');

  const kernel = spawn(PYTHON, ['-m', 'moonstride'], {
    cwd: KERNEL_CWD,
    env: {
      ...process.env,
      MOONSTRIDE_CONFIG_DIR: configDir,
      MOONSTRIDE_GATEWAY: '1',
      MOONSTRIDE_GATEWAY_PORT: String(PORT),
      MOONSTRIDE_PAIRING_CODE: CODE,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  kernel.stderr.on('data', () => {});

  try {
    // 等网关就绪
    let ready = false;
    for (let i = 0; i < 50 && !ready; i++) {
      try {
        await fetch(`${BASE}/rpc`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{}'});
        ready = true;
      } catch {
        await sleep(200);
      }
    }
    check('gateway listening', ready, BASE);

    // 1. 无 token → 401
    const noAuth = await fetch(`${BASE}/rpc`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'app/health', params: {}}),
    });
    check('POST /rpc without token -> 401', noAuth.status === 401, `status=${noAuth.status}`);

    // 2. 错误配对码被拒
    let badRejected = false;
    try {
      await pairAndConnect(BASE, '000000', {reconnect: {maxDelayMs: 500}});
    } catch {
      badRejected = true;
    }
    check('wrong pairing code rejected', badRejected);

    // 3. 正确配对 → 拿 token 建连
    const {client, token} = await pairAndConnect(BASE, CODE, {reconnect: {maxDelayMs: 500}});
    check('pairAndConnect returns token', typeof token === 'string' && token.length === 64);

    // 4. app/health 带 token
    const health = await client.call('app/health', {});
    check('app/health ok via HttpRpc', health.ok === true, `kernel_version=${health.kernel_version}`);

    // 5. 事件订阅 + session/prompt（202 accepted 模式）
    const events = [];
    client.subscribe((e) => events.push(e));
    await sleep(100); // 让 SSE 流建立
    const {session_id} = await client.call('session/new', {title: 'gw-e2e'});
    const accepted = await client.call('session/prompt', {session_id, text: '请读取 notes.md'});
    check("session/prompt returns accepted", accepted.accepted === true && typeof accepted.turn_id === 'string', JSON.stringify(accepted));

    // 等终态事件 turn_end
    let terminal = null;
    for (let i = 0; i < 100 && !terminal; i++) {
      terminal = events.find((e) => e.kind === 'turn_end' || e.kind === 'error');
      if (!terminal) await sleep(100);
    }
    check('turn_end received via SSE', terminal && terminal.kind === 'turn_end', terminal ? terminal.kind : 'timeout');

    const kinds = events.map((e) => e.kind);
    const idx = (k) => kinds.indexOf(k);
    const order =
      idx('turn_start') >= 0 &&
      idx('turn_start') < idx('tool_call_start') &&
      idx('tool_call_start') < idx('tool_call_end') &&
      idx('tool_call_end') < idx('assistant_message') &&
      idx('assistant_message') < idx('turn_end');
    check('event order via SSE', order, kinds.join(','));
    const toolEnd = events.find((e) => e.kind === 'tool_call_end');
    check('tool really executed (reads seeded notes.md)', toolEnd && toolEnd.ok === true && String(toolEnd.result_preview).includes('launch date is June 1'));

    // 6. 记忆往返
    const put = await client.call('memory/put', {type: 'semantic', content: '网关互通验收写入的记忆', confidence: 0.9});
    const found = await client.call('memory/search', {query: '网关互通', limit: 5});
    check('memory roundtrip', typeof put.id === 'number' && found.items.some((m) => m.id === put.id));

    client.disconnect();
  } finally {
    try {
      spawn('taskkill', ['/pid', String(kernel.pid), '/T', '/F'], {stdio: 'ignore'});
    } catch {
      /* ignore */
    }
  }

  console.log(failures === 0 ? '\nGATEWAY E2E: ALL PASS' : `\nGATEWAY E2E: ${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
};

main().catch((err) => {
  console.error('GATEWAY E2E CRASHED:', err);
  process.exit(1);
});
