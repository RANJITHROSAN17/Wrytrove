export type WorkspaceTrustState = 'untrusted' | 'trusted';

export interface ToolResourcePolicy {
  readonly allowedEnvKeys: readonly string[];
  readonly allowNetwork: boolean;
  readonly maxStdoutBytes: number;
  readonly maxStderrBytes: number;
  readonly timeoutMs: number;
}

export const DEFAULT_TOOL_POLICY: ToolResourcePolicy = {
  allowedEnvKeys: ['PATH', 'LANG', 'LC_ALL'],
  allowNetwork: false,
  maxStdoutBytes: 256 * 1024,
  maxStderrBytes: 64 * 1024,
  timeoutMs: 30_000,
};

export interface ToolApprovalRequest {
  readonly workspaceId: string;
  readonly toolId: string;
  readonly executablePath: string;
  readonly fromProjectConfig?: boolean;
}

export interface BrokeredProcessHandle {
  readonly pid: number;
  kill(): void;
}

export interface ActiveToolSession {
  readonly workspaceId: string;
  readonly toolId: string;
  readonly executablePath: string;
  readonly env: Readonly<Record<string, string>>;
  readonly policy: ToolResourcePolicy;
  readonly handle: BrokeredProcessHandle;
}

export function filterEnvironment(
  sourceEnv: Readonly<Record<string, string | undefined>>,
  allowedKeys: readonly string[],
): Record<string, string> {
  const allow = new Set(allowedKeys);
  const filtered: Record<string, string> = {};
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (allow.has(key) && typeof value === 'string') {
      filtered[key] = value;
    }
  }
  return filtered;
}

export class ToolBroker {
  private trustByWorkspace = new Map<string, WorkspaceTrustState>();
  private approvals = new Map<string, string>(); // `${workspaceId}::${toolId}` -> executablePath
  private active = new Map<string, ActiveToolSession>();

  private key(workspaceId: string, toolId: string): string {
    return `${workspaceId}::${toolId}`;
  }

  getWorkspaceTrust(workspaceId: string): WorkspaceTrustState {
    return this.trustByWorkspace.get(workspaceId) ?? 'untrusted';
  }

  setWorkspaceTrust(workspaceId: string, state: WorkspaceTrustState): void {
    this.trustByWorkspace.set(workspaceId, state);
    if (state === 'untrusted') {
      this.revokeWorkspace(workspaceId);
    }
  }

  approveTool(req: ToolApprovalRequest): void {
    if (req.fromProjectConfig) {
      throw new Error('Project-provided command configuration cannot grant executable permission.');
    }
    if (!req.executablePath.trim()) {
      throw new Error('Executable path must be non-empty.');
    }
    if (this.getWorkspaceTrust(req.workspaceId) !== 'trusted') {
      throw new Error('Cannot approve tool in an untrusted workspace.');
    }
    this.approvals.set(this.key(req.workspaceId, req.toolId), req.executablePath);
  }

  startTool(input: {
    workspaceId: string;
    toolId: string;
    sourceEnv: Readonly<Record<string, string | undefined>>;
    policy?: Partial<ToolResourcePolicy>;
    spawn: (executablePath: string, env: Record<string, string>, policy: ToolResourcePolicy) => BrokeredProcessHandle;
  }): ActiveToolSession {
    if (this.getWorkspaceTrust(input.workspaceId) !== 'trusted') {
      throw new Error('Untrusted workspace: subprocess execution is disabled.');
    }
    const k = this.key(input.workspaceId, input.toolId);
    const executablePath = this.approvals.get(k);
    if (!executablePath) {
      throw new Error(`Tool "${input.toolId}" is not explicitly approved for workspace "${input.workspaceId}".`);
    }

    const policy: ToolResourcePolicy = {
      ...DEFAULT_TOOL_POLICY,
      ...input.policy,
      allowNetwork: false, // Network remains disabled by default in the broker.
    };
    const env = filterEnvironment(input.sourceEnv, policy.allowedEnvKeys);
    const handle = input.spawn(executablePath, env, policy);

    const session: ActiveToolSession = {
      workspaceId: input.workspaceId,
      toolId: input.toolId,
      executablePath,
      env,
      policy,
      handle,
    };
    this.active.set(k, session);
    return session;
  }

  stopTool(workspaceId: string, toolId: string): boolean {
    const k = this.key(workspaceId, toolId);
    const session = this.active.get(k);
    if (!session) return false;
    session.handle.kill();
    this.active.delete(k);
    return true;
  }

  revokeWorkspace(workspaceId: string): number {
    let stopped = 0;
    for (const [k, session] of this.active.entries()) {
      if (session.workspaceId === workspaceId) {
        session.handle.kill();
        this.active.delete(k);
        stopped += 1;
      }
    }
    for (const k of Array.from(this.approvals.keys())) {
      if (k.startsWith(`${workspaceId}::`)) {
        this.approvals.delete(k);
      }
    }
    return stopped;
  }

  getActiveCount(): number {
    return this.active.size;
  }

  isToolApproved(workspaceId: string, toolId: string): boolean {
    return this.getWorkspaceTrust(workspaceId) === 'trusted'
      && this.approvals.has(this.key(workspaceId, toolId));
  }

  listApprovedTools(workspaceId: string): { toolId: string; executablePath: string }[] {
    if (this.getWorkspaceTrust(workspaceId) !== 'trusted') return [];
    const prefix = `${workspaceId}::`;
    const out: { toolId: string; executablePath: string }[] = [];
    for (const [k, executablePath] of this.approvals.entries()) {
      if (k.startsWith(prefix)) {
        out.push({ toolId: k.slice(prefix.length), executablePath });
      }
    }
    return out;
  }

  getWorkspaceActiveCount(workspaceId: string): number {
    let count = 0;
    for (const session of this.active.values()) {
      if (session.workspaceId === workspaceId) count += 1;
    }
    return count;
  }
}

export interface WorkspaceTrustDescriptor {
  readonly workspaceId: string;
  readonly label: string;
  readonly trust: WorkspaceTrustState;
  readonly approvedTools: number;
  readonly activeTools: number;
}

/**
 * Per-session workspace trust gate consumed by `Workbench`:
 * - Every newly opened workspace root begins `untrusted` with external execution disabled.
 * - Project configuration files can never escalate trust or approve commands.
 * - Revoking trust or removing a root kills active processes and clears approvals immediately.
 */
export class WorkspaceTrustGate {
  private roots = new Map<string, string>(); // workspaceId -> display label

  constructor(readonly broker: ToolBroker = new ToolBroker()) {}

  registerWorkspace(workspaceId: string, label: string): WorkspaceTrustState {
    if (!this.roots.has(workspaceId)) {
      this.roots.set(workspaceId, label);
      this.broker.setWorkspaceTrust(workspaceId, 'untrusted');
    } else {
      this.roots.set(workspaceId, label);
    }
    return this.broker.getWorkspaceTrust(workspaceId);
  }

  unregisterWorkspace(workspaceId: string): number {
    this.roots.delete(workspaceId);
    const stopped = this.broker.revokeWorkspace(workspaceId);
    this.broker.setWorkspaceTrust(workspaceId, 'untrusted');
    return stopped;
  }

  clear(): number {
    let totalStopped = 0;
    for (const workspaceId of Array.from(this.roots.keys())) {
      totalStopped += this.unregisterWorkspace(workspaceId);
    }
    return totalStopped;
  }

  getTrust(workspaceId: string): WorkspaceTrustState {
    return this.broker.getWorkspaceTrust(workspaceId);
  }

  setTrust(workspaceId: string, state: WorkspaceTrustState, options?: { fromProjectConfig?: boolean }): WorkspaceTrustState {
    if (options?.fromProjectConfig) {
      throw new Error('Project configuration files cannot grant workspace trust.');
    }
    if (!this.roots.has(workspaceId)) {
      throw new Error(`Unknown workspace root "${workspaceId}".`);
    }
    this.broker.setWorkspaceTrust(workspaceId, state);
    return this.broker.getWorkspaceTrust(workspaceId);
  }

  canExecuteTool(workspaceId: string, toolId: string): boolean {
    return this.broker.isToolApproved(workspaceId, toolId);
  }

  listRoots(): WorkspaceTrustDescriptor[] {
    return Array.from(this.roots.entries()).map(([workspaceId, label]) => ({
      workspaceId,
      label,
      trust: this.broker.getWorkspaceTrust(workspaceId),
      approvedTools: this.broker.listApprovedTools(workspaceId).length,
      activeTools: this.broker.getWorkspaceActiveCount(workspaceId),
    }));
  }
}
