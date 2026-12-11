/**
 * index.tsx — 入口。
 * 参数：--mock（MockRpc）/ --demo-once（演示一轮后退出）/ --kernel <cmd>（覆盖内核命令）。
 * 默认 spawn 内核：MOONSTRIDE_PYTHON 或内置 python 路径，args=['-m','moonstride']，cwd=../kernel。
 * 非 TTY（管道/CI）走纯文本 fallback，保证可输出可退出。
 */
import {spawn} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {render} from 'ink';
import {App} from './components/App.js';
import {KernelRpc, type RpcClient} from './rpc.js';
import {MockRpc} from './mock.js';
import {logoArt, paint, PROTOCOL_VERSION, VERSION} from './theme.js';

const DEFAULT_PYTHON =
  '<LOCAL_PATH>';

interface ParsedArgs {
  mock: boolean;
  demoOnce: boolean;
  kernelCmd: string | null;
}

function parseArgs(argv: string[]): ParsedArgs {
  let mock = false;
  let demoOnce = false;
  let kernelCmd: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--mock') mock = true;
    else if (a === '--demo-once') demoOnce = true;
    else if (a === '--kernel' && argv[i + 1]) {
      kernelCmd = argv[i + 1];
      i += 1;
    }
  }
  return {mock, demoOnce, kernelCmd};
}

/** 非 TTY 纯文本 fallback：流式打印事件，一轮结束后退出码 0 */
async function runPlain(rpc: RpcClient, demoOnce: boolean): Promise<void> {
  const out = (s: string): void => {
    process.stdout.write(s);
  };

  out('\n');
  for (const line of logoArt) out('  ' + line + '\n');
  out(
    '\n  MOONSTRIDE v' +
      VERSION +
      ' · ' +
      (demoOnce ? 'mock demo (plain fallback)' : 'plain mode') +
      ' · ' +
      PROTOCOL_VERSION +
      '\n',
  );
  out('  ' + '='.repeat(56) + '\n\n');

  let finish!: () => void;
  const finished = new Promise<void>((res) => {
    finish = res;
  });

  // tool_call_end 不带 tool 字段（协议），用 call_id → tool 映射
  const callTools = new Map<string, string>();

  rpc.onEvent((ev) => {
    switch (ev.kind) {
      case 'status':
        out(`  ${paint.dim('·')} ${String(ev.text ?? '')}\n`);
        break;
      case 'turn_start':
        out(`  ${paint.dim('── turn ' + String(ev.turn_id ?? ''))}\n`);
        break;
      case 'assistant_delta':
        out(String(ev.text ?? ''));
        break;
      case 'assistant_message':
        out('\n');
        break;
      case 'tool_call_start': {
        const callId = String(ev.call_id ?? '');
        callTools.set(callId, String(ev.tool ?? ''));
        out(
          `\n  ${paint.cyan('⚙')} ${paint.bold(String(ev.tool ?? ''))} ${paint.dim(String(ev.args_preview ?? ''))}\n`,
        );
        break;
      }
      case 'tool_call_end': {
        const ok = Boolean(ev.ok);
        const toolName = callTools.get(String(ev.call_id ?? '')) ?? String(ev.tool ?? '');
        out(
          `    ${ok ? paint.green('✓') : paint.red('✗')} ${toolName} · ${String(ev.duration_ms ?? '')}ms\n`,
        );
        const preview = String(ev.result_preview ?? '');
        if (preview) out(`    ${paint.dim(preview)}\n`);
        break;
      }
      case 'memory_written':
        out(
          `  ${paint.yellow('✦')} 记忆写入 #${String(ev.id ?? '')} [${String(ev.type ?? '')}] ${String(ev.summary ?? '')}\n`,
        );
        break;
      case 'turn_end': {
        const usage = (ev.usage ?? {}) as {input_tokens?: number; output_tokens?: number};
        out(
          `\n  ${paint.dim(
            '── 结束 · ' +
              String(usage.input_tokens ?? 0) +
              ' in / ' +
              String(usage.output_tokens ?? 0) +
              ' out · $' +
              Number(ev.cost_usd ?? 0).toFixed(4) +
              ' · ' +
              String(ev.duration_ms ?? '') +
              'ms',
          )}\n`,
        );
        finish();
        break;
      }
      case 'error':
        out(`  ${paint.red('!')} ${String(ev.message ?? '')}\n`);
        break;
      default:
        // 未知 kind / 未知字段：忽略
        break;
    }
  });

  // 兜底：保证 15 秒内退出
  const safety = setTimeout(() => finish(), 11000);

  try {
    const health = (await rpc.request('app/health')) as {kernel_version?: string};
    out(`  ${paint.dim('kernel: ' + String(health?.kernel_version ?? 'unknown'))}\n\n`);
    const sess = (await rpc.request('session/new', {title: 'demo'})) as {session_id?: string};
    const sid = String(sess?.session_id ?? '');
    const promptDone = rpc
      .request('session/prompt', {
        session_id: sid,
        text: '演示：介绍 Moonstride 的流式渲染与工具卡片',
      })
      .catch(() => undefined);
    await Promise.race([promptDone, finished]);
    finish();
    await promptDone;
  } catch (err) {
    out(`  plain mode error: ${err instanceof Error ? err.message : String(err)}\n`);
  } finally {
    clearTimeout(safety);
    out('\n  demo complete · exit 0\n');
    // 等 stdout 排空再退出，避免管道截断
    process.stdout.write('', () => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 1500).unref();
  }
}

async function main(): Promise<void> {
  const {mock, demoOnce, kernelCmd} = parseArgs(process.argv.slice(2));

  const distDir = path.dirname(fileURLToPath(import.meta.url));
  const uiRoot = path.resolve(distDir, '..');
  const kernelCwd = path.resolve(uiRoot, '..', 'kernel');

  let rpc: RpcClient;
  if (mock) {
    // 非 TTY 演示适当加速，TTY 保持正常节奏
    const speed = demoOnce && !process.stdout.isTTY ? 0.3 : 1;
    rpc = new MockRpc({speed});
  } else {
    const exe = kernelCmd || process.env.MOONSTRIDE_PYTHON || DEFAULT_PYTHON;
    const kernel = new KernelRpc(exe, ['-m', 'moonstride'], kernelCwd);
    // 优雅退出：杀内核子进程
    const killChild = (): void => {
      try {
        if (kernel.child.exitCode === null) kernel.child.kill();
      } catch {
        /* ignore */
      }
      // Windows 下确认终止进程树
      if (process.platform === 'win32' && kernel.child.pid) {
        try {
          spawn('taskkill', ['/pid', String(kernel.child.pid), '/T', '/F'], {stdio: 'ignore'});
        } catch {
          /* ignore */
        }
      }
    };
    process.once('exit', killChild);
    process.once('SIGINT', killChild);
    process.once('SIGTERM', killChild);
    rpc = kernel;
  }

  const cleanup = (): void => {
    try {
      rpc.close();
    } catch {
      /* ignore */
    }
  };

  const interactive = Boolean(process.stdout.isTTY && process.stdin.isTTY);
  if (!interactive) {
    await runPlain(rpc, demoOnce);
    return; // runPlain 内部保证退出
  }

  const app = render(<App rpc={rpc} demoOnce={demoOnce} onExit={cleanup} />);
  const onSigint = (): void => {
    cleanup();
    app.unmount();
    process.exit(0);
  };
  process.once('SIGINT', onSigint);
  await app.waitUntilExit();
  cleanup();
  process.exit(0);
}

main().catch((err: unknown) => {
  process.stderr.write(`moonstride-ui fatal: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
  process.exit(1);
});
