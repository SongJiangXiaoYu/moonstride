/**
 * Smoke test for the compiled @moonstride/shared dist:
 *   1. markdown-lite parsing → block AST
 *   2. MockRpc scripted stream → event sequence + terminal turn_end
 */
import { parseMarkdown, inlineToText, MockRpc, isKind, KERNEL_EVENT_KINDS } from '../dist/index.js';

const md = `# 标题

一段 **粗体**、*强调* 与 \`行内代码\` 的文本。

- 列表项一
- 列表项二

\`\`\`ts
const x: number = 1;
\`\`\`
`;

console.log('== markdown-lite AST ==');
const blocks = parseMarkdown(md);
console.log(JSON.stringify(blocks, null, 2));
console.log(
  'block kinds:',
  blocks.map((b) => b.type).join(','),
  '| heading text:',
  inlineToText(blocks[0].children),
);

console.log('\n== MockRpc scripted stream ==');
const rpc = new MockRpc({ withApproval: false, stepMs: 30 });
const seen = [];
let resolveDone;
const done = new Promise((r) => (resolveDone = r));

rpc.subscribe((e) => {
  const d = isKind(e, 'assistant_delta');
  const t = isKind(e, 'tool_call_end');
  const m = isKind(e, 'memory_written');
  const end = isKind(e, 'turn_end');
  seen.push(e.kind);
  if (d) process.stdout.write(`delta(${JSON.stringify(d.text.slice(0, 12))}) `);
  else if (t) console.log(`\ntool_end(call=${t.call_id}, ok=${t.ok}, ${t.duration_ms}ms)`);
  else if (m) console.log(`memory_written(id=${m.id}, type=${m.type}, "${m.summary}")`);
  else if (end) {
    console.log(
      `turn_end(turn=${end.turn_id}, usage=${end.usage.input_tokens}in/${end.usage.output_tokens}out, $${end.cost_usd}, ${end.duration_ms}ms)`,
    );
    resolveDone();
  }
});

await rpc.connect();
console.log('connection state:', rpc.state);
const accepted = await rpc.call('session/prompt', { session_id: 'mock-session', text: '演示一次流式回合' });
console.log('prompt accepted:', JSON.stringify(accepted));
await done;

console.log('\nevent kinds seen:', seen.join(' -> '));
const known = seen.filter((k) => KERNEL_EVENT_KINDS.includes(k));
console.log('all kinds known:', known.length === seen.length);
const health = await rpc.call('app/health', {});
console.log('health.ok:', health.ok, '| providers:', health.providers.length, '| models:', health.models.length);
rpc.disconnect();
console.log('SMOKE OK');
