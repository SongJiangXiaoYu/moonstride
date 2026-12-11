/**
 * Read-only helpers over kernel config/health shapes (no RPC, no state).
 * Approval mode is stored in KernelConfig.permissions.approval_mode:
 * 'auto'（始终授权）/ 'confirm'（需确认）/ 'deny'（拒绝工具）.
 */
import type { HealthResult, KernelConfig } from '@moonstride/shared';

export type ApprovalMode = 'auto' | 'confirm' | 'deny';

export function getApprovalMode(config: KernelConfig | null): ApprovalMode {
  const perms = (config?.permissions ?? {}) as Record<string, unknown>;
  const m = perms.approval_mode;
  return m === 'auto' || m === 'deny' ? m : 'confirm';
}

/** config/set patch that switches the approval mode (keeps other permissions). */
export function approvalPatch(config: KernelConfig | null, mode: ApprovalMode): Record<string, unknown> {
  const perms = (config?.permissions ?? {}) as Record<string, unknown>;
  return { permissions: { ...perms, approval_mode: mode } };
}

/** 内核工作目录名：app/health 带回 workspace/workspace_dir/cwd 则取末段目录名，否则「工作区」。 */
export function workspaceName(health: HealthResult | null): string {
  const raw = health?.workspace ?? health?.workspace_dir ?? health?.cwd;
  if (typeof raw === 'string' && raw.trim()) {
    const seg = raw.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).pop();
    return seg && seg.trim() ? seg : raw.trim();
  }
  return '工作区';
}
