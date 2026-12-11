/**
 * integration-check.mjs — UI 的 KernelRpc 客户端 ↔ 真实 Python 内核 端到端互通验收。
 * 用法：node scripts/integration-check.mjs （从 ui/ 目录）
 * 全部通过 exit 0，任一失败 exit 1。
 */
import {KernelRpc} from '../dist/rpc.js';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const PYTHON =
  process.env.MOONSTRIDE_PYTHON ||
  '<LOCAL_PATH>';
const KERNEL_CWD = path.resolve(process.cwd(), '..', 'kernel');

let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!cond) failures++;
};

const main = async () => {
  // 隔离配置目录，避免污染 ~/.moonstride
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'moonstride-e2e-'));
  process.env.MOONSTRIDE_CONFIG_DIR = configDir;
  // 种入 mock provider 将要读取的 workspace 文件，让工具真实执行成功
  const workspace = path.join(configDir, 'workspace');
  fs.mkdirSync(workspace, {recursive: true});
  fs.writeFileSync(path.join(workspace, 'notes.md'), 'The launch date is June 1.\n');
  console.log(`config dir: ${configDir}`);
  console.log(`kernel cwd: ${KERNEL_CWD}`);

  const rpc = new KernelRpc(PYTHON, ['-m', 'moonstride'], KERNEL_CWD);
  const events = [];
  rpc.onEvent((ev) => events.push(ev));

  try {
    // 1. 健康检查
    const health = await rpc.request('app/health');
    check('app/health ok', health.ok === true, `kernel_version=${health.kernel_version}`);
    check('providers present', Array.isArray(health.providers) && health.providers.some((p) => p.id === 'mock' && p.configured));
    check('tools present', Array.isArray(health.tools) && health.tools.some((t) => t.name === 'run_shell' && t.requires_approval === true));

    // 2. 会话 + prompt（mock provider：先工具调用后最终回答）
    const {session_id} = await rpc.request('session/new', {title: 'e2e'});
    check('session/new', typeof session_id === 'string' && session_id.length > 0, session_id);

    const result = await rpc.request('session/prompt', {session_id, text: '请读取 hello.txt'});
    check("session/prompt status='done'", result.status === 'done', `status=${result.status}`);
    check('usage fields', result.usage && typeof result.usage.input_tokens === 'number' && typeof result.usage.output_tokens === 'number');
    check('cost_usd is number', typeof result.cost_usd === 'number');

    // 3. 事件顺序契约
    const kinds = events.map((e) => e.kind);
    const idx = (k) => kinds.indexOf(k);
    const order =
      idx('turn_start') >= 0 &&
      idx('turn_start') < idx('tool_call_start') &&
      idx('tool_call_start') < idx('tool_call_end') &&
      idx('tool_call_end') < idx('assistant_message') &&
      idx('assistant_message') < idx('turn_end');
    check('event order turn_start→tool_call_start→tool_call_end→assistant_message→turn_end', order, kinds.join(','));
    const toolEnd = events.find((e) => e.kind === 'tool_call_end');
    check('tool actually executed (tool_call_end.ok)', toolEnd && toolEnd.ok === true, `result_preview=${String(toolEnd?.result_preview).slice(0, 60)}`);
    check('tool result is real (reads seeded file)', toolEnd && String(toolEnd.result_preview).includes('launch date is June 1'));
    const finalMsg = events.find((e) => e.kind === 'assistant_message');
    check('assistant_message non-empty', finalMsg && typeof finalMsg.text === 'string' && finalMsg.text.length > 0);

    // 4. 记忆往返
    const {id} = await rpc.request('memory/put', {type: 'semantic', content: 'e2e 集成检查写入的记忆条目', confidence: 0.9});
    check('memory/put', typeof id === 'number');
    const found = await rpc.request('memory/search', {query: '集成检查', limit: 5});
    check('memory/search finds it', Array.isArray(found.items) && found.items.some((m) => m.id === id));

    // 5. 历史与 trace
    const hist = await rpc.request('session/history', {session_id});
    check('session/history has user+assistant', hist.messages?.some((m) => m.role === 'user') && hist.messages?.some((m) => m.role === 'assistant'));
    const trace = await rpc.request('trace/list', {session_id, limit: 50});
    check('trace/list non-empty', Array.isArray(trace.events) && trace.events.length > 0);
  } finally {
    rpc.close();
  }

  console.log(failures === 0 ? '\nE2E INTEGRATION: ALL PASS' : `\nE2E INTEGRATION: ${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
};

main().catch((err) => {
  console.error('E2E INTEGRATION CRASHED:', err);
  process.exit(1);
});
