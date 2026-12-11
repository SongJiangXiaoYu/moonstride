/** Cross-platform VITE_MOCK=1 vite build (npm scripts run via cmd.exe on Windows). */
import { spawnSync } from 'node:child_process';

const result = spawnSync('npx', ['vite', 'build'], {
  stdio: 'inherit',
  shell: true,
  env: { ...process.env, VITE_MOCK: '1' },
});
process.exit(result.status ?? 1);
