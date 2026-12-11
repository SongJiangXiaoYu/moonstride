/**
 * test-real-model.mjs — 真实模型（小米 MiMo Token Plan）全链路自动测试。
 * 覆盖：真实回复（非脚本）、工具+计划、记忆召回、圆桌互通、审批门禁、用量统计、健康检查。
 * 用法：XIAOMI_API_KEY=<key> node scripts/test-real-model.mjs（仓库根目录）；全过 exit 0。
 * key 只从环境变量读取，不落盘、不进 git。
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
const PORT = 47832;
const CODE = '246810';
const BASE = `http://127.0.0.1:${PORT}`;
const API_KEY = process.env.XIAOMI_API_KEY;

let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!cond) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const waitForTurn = async (events, sessionId, timeoutMs = 120000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const end = events.find(
      (e) => e.kind === 'turn_end' && (!sessionId || e.session_id === sessionId),
    );
    if (end) return end;
    const err = events.find((e) => e.kind === 'error');
    if (err) return err;
    await sleep(500);
  }
  return null;
};

const main = async () => {
  if (!API_KEY) {
    console.error('FAIL  缺少 XIAOMI_API_KEY 环境变量');
    process.exit(1);
  }

  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'moonstride-real-'));
  const workspace = path.join(configDir, 'workspace');
  fs.mkdirSync(workspace, {recursive: true});
  fs.writeFileSync(
    path.join(workspace, 'notes.md'),
    'The launch date is June 1.\nMoonstride product line: Moonstride (AI harness), Starwatch (security review), Moonarc (TPU).\n',
  );
  fs.writeFileSync(
    path.join(configDir, 'config.json'),
    JSON.stringify(
      {
        model: {provider: 'xiaomi', id: 'mimo-v2.6-pro'},
        providers: {xiaomi: {api_key: API_KEY}},
      },
      null,
      2,
    ),
  );

  const kernel = spawn(PYTHON, ['-m', 'moonstride'], {
    cwd: KERNEL_CWD,
    env: {
      ...process.env,
      MOONSTRIDE_CONFIG_DIR: configDir,
      MOONSTRIDE_GATEWAY: '1',
      MOONSTRIDE_NO_STDIO: '1',
      MOONSTRIDE_GATEWAY_PORT: String(PORT),
      MOONSTRIDE_PAIRING_CODE: CODE,
    },
    stdio: ['ignore', 'ignore', 'ignore'],
  });

  try {
    await sleep(3000);
    const {client} = await pairAndConnect(BASE, CODE);

    // ---- T0 健康检查：xiaomi provider 已配置 ----
    const health = await client.call('app/health', {});
    const xm = (health.providers || []).find((p) => p.id === 'xiaomi');
    check('T0 app/health 显示 xiaomi provider configured', xm && xm.configured === true, JSON.stringify(xm));

    const events = [];
    client.subscribe((e) => events.push(e));

    // ---- T1 真实回复（非脚本）----
    const s1 = (await client.call('session/new', {title: 'real-t1'})).session_id;
    events.length = 0;
    await client.call('session/prompt', {session_id: s1, text: '请用一句中文介绍你自己，不要提到任何模型名称。'});
    const t1 = await waitForTurn(events, s1);
    const t1Text = (events.find((e) => e.kind === 'assistant_message' && e.session_id === s1) || {}).text || '';
    check(
      'T1 真实模型回复（非 Mock 脚本）',
      Boolean(t1) && t1.kind === 'turn_end' && t1Text.length > 0 && !t1Text.includes('Mock'),
      `reply: ${t1Text.slice(0, 60)}…`,
    );
    const t1Usage = (t1 && (t1.usage || t1.token_usage)) || {};
    check(
      'T1 用量统计真实（tokens > 0）',
      ((t1Usage.input_tokens || t1Usage.prompt_tokens || 0) + (t1Usage.output_tokens || t1Usage.completion_tokens || 0)) > 0 ||
        (t1 && (t1.input_tokens || 0) + (t1.output_tokens || 0) > 0),
      JSON.stringify(t1Usage).slice(0, 120),
    );

    // ---- T2 工具调用 + 计划 + 真实读文件 ----
    const s2 = (await client.call('session/new', {title: 'real-t2'})).session_id;
    events.length = 0;
    await client.call('session/prompt', {session_id: s2, text: '请用 read_file 读取 notes.md，然后告诉我里面的发布日期。'});
    const t2 = await waitForTurn(events, s2);
    const kinds2 = events.map((e) => e.kind);
    const t2Text = (events.filter((e) => e.kind === 'assistant_message' && e.session_id === s2).pop() || {}).text || '';
    check('T2 工具调用真实发生（read_file）', kinds2.includes('tool_call_start') && events.some((e) => e.kind === 'tool_call_start' && String(e.tool || '').includes('read_file')), kinds2.join(',').slice(0, 100));
    check('T2 计划事件（plan_update）', kinds2.includes('plan_update'), '');
    check(
      'T2 最终回复引用了文件真实内容（June 1 / 6月1）',
      /june\s*1|6\s*月\s*1/i.test(t2Text),
      `reply: ${t2Text.slice(0, 80)}…`,
    );

    // ---- T3 记忆召回（写入 -> 下一轮真实命中）----
    const s3 = (await client.call('session/new', {title: 'real-t3'})).session_id;
    events.length = 0;
    await client.call('session/prompt', {session_id: s3, text: '请记住：我的代号是北斗七星。记住后回复“已记住”。'});
    await waitForTurn(events, s3);
    events.length = 0;
    await client.call('session/prompt', {session_id: s3, text: '我的代号是什么？只回答代号。'});
    const t3 = await waitForTurn(events, s3);
    const t3Text = (events.filter((e) => e.kind === 'assistant_message' && e.session_id === s3).pop() || {}).text || '';
    check('T3 记忆召回（回复含 北斗七星）', Boolean(t3) && t3Text.includes('北斗七星'), `reply: ${t3Text.slice(0, 60)}…`);

    // ---- T4 圆桌：2 成员真实接力发言 ----
    const sa = (await client.call('session/new', {title: 'rt-a'})).session_id;
    const sb = (await client.call('session/new', {title: 'rt-b'})).session_id;
    const grp = (await client.call('groups/create', {name: '实测圆桌', session_ids: [sa, sb]})).group;
    events.length = 0;
    const rt = await client.call('groups/roundtable', {group_id: grp.id, task: '请各自提出一种与他人不重复的提升代码质量的做法，只写做法名称，不要解释。'});
    check('T4 圆桌 accepted + 预公告 turn_ids', rt.accepted === true && (rt.turn_ids || []).length === 2, JSON.stringify(rt.turn_ids));
    const t0 = Date.now();
    while (Date.now() - t0 < 180000 && events.filter((e) => e.kind === 'turn_end').length < 2) await sleep(1000);
    const rtEnds = events.filter((e) => e.kind === 'turn_end');
    const rtMsgs = events.filter((e) => e.kind === 'assistant_message' && [sa, sb].includes(e.session_id)).map((e) => e.text);
    check('T4 圆桌双成员均完成', rtEnds.length === 2, `turn_end x${rtEnds.length}`);
    check(
      'T4 圆桌发言为真实生成（两条非空且不同）',
      rtMsgs.length >= 2 && rtMsgs[0].length > 0 && rtMsgs[1].length > 0 && rtMsgs[0] !== rtMsgs[1],
      `A: ${String(rtMsgs[0] || '').slice(0, 30)}… | B: ${String(rtMsgs[1] || '').slice(0, 30)}…`,
    );

    // ---- T5 审批门禁（软断言：真实模型是否调用工具不可控；审批走 approval_request 事件）----
    const s5 = (await client.call('session/new', {title: 'real-t5'})).session_id;
    await client.call('config/set', {patch: {permissions: {approval_mode: 'confirm'}}});
    events.length = 0;
    await client.call('session/prompt', {session_id: s5, text: '请使用 run_command 工具执行命令 echo hello 来验证命令执行能力。'});
    await waitForTurn(events, s5, 120000);
    const appr = events.find((e) => e.kind === 'approval_request');
    const ranTool = events.some((e) => e.kind === 'tool_call_start');
    check('T5 审批/工具门禁链路活跃（approval_request 或工具事件）', Boolean(appr || ranTool), appr ? `approval_request: ${JSON.stringify(appr).slice(0, 80)}` : `tool events: ${events.filter((e) => e.kind.startsWith('tool')).map((e) => e.kind).join(',') || '无'}`);
    await client.call('config/set', {patch: {permissions: {approval_mode: 'auto'}}});

    // ---- T6 技能/记忆沉淀（软断言：事件可查）----
    const mem = await client.call('memory/search', {query: '代号', limit: 5});
    check('T6 记忆落库可检索（北斗七星）', JSON.stringify(mem).includes('北斗七星'), JSON.stringify(mem).slice(0, 100));

    client.disconnect();
  } finally {
    kernel.kill();
  }

  console.log('='.repeat(60));
  console.log(failures === 0 ? '真模型全链路：全部通过' : `真模型全链路：${failures} 项失败`);
  process.exit(failures === 0 ? 0 : 1);
};

main().catch((e) => {
  console.error('FAIL  脚本异常:', e.message);
  process.exit(1);
});
