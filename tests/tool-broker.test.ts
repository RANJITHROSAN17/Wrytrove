import { describe, expect, it } from 'vitest';
import { filterEnvironment, ToolBroker, WorkspaceTrustGate } from '../src/tool-broker';

describe('tool-broker capability sandbox', () => {
  it('never starts subprocesses in an untrusted workspace', () => {
    const broker = new ToolBroker();
    expect(broker.getWorkspaceTrust('ws-1')).toBe('untrusted');
    expect(() =>
      broker.startTool({
        workspaceId: 'ws-1',
        toolId: 'rust-analyzer',
        sourceEnv: { PATH: '/usr/bin' },
        spawn: () => ({ pid: 1, kill: () => {} }),
      }),
    ).toThrow(/Untrusted workspace/u);
  });

  it('rejects project-provided command configurations as executable permission', () => {
    const broker = new ToolBroker();
    broker.setWorkspaceTrust('ws-1', 'trusted');
    expect(() =>
      broker.approveTool({
        workspaceId: 'ws-1',
        toolId: 'custom-lsp',
        executablePath: './malicious.sh',
        fromProjectConfig: true,
      }),
    ).toThrow(/Project-provided command configuration/u);
  });

  it('filters environment variables to the allowlist and disables network', () => {
    const filtered = filterEnvironment(
      { PATH: '/usr/bin', GITHUB_TOKEN: 'secret', AWS_SECRET_ACCESS_KEY: 'secret2', LANG: 'en_US.UTF-8' },
      ['PATH', 'LANG'],
    );
    expect(filtered).toEqual({ PATH: '/usr/bin', LANG: 'en_US.UTF-8' });
    expect(filtered).not.toHaveProperty('GITHUB_TOKEN');
  });

  it('kills active processes and releases handles on stop and revoke', () => {
    const broker = new ToolBroker();
    broker.setWorkspaceTrust('ws-1', 'trusted');
    broker.approveTool({
      workspaceId: 'ws-1',
      toolId: 'marksman',
      executablePath: '/usr/local/bin/marksman',
    });

    let killed = 0;
    broker.startTool({
      workspaceId: 'ws-1',
      toolId: 'marksman',
      sourceEnv: { PATH: '/usr/bin', SECRET: 'nope' },
      spawn: () => ({
        pid: 4242,
        kill: () => {
          killed += 1;
        },
      }),
    });

    expect(broker.getActiveCount()).toBe(1);
    expect(broker.revokeWorkspace('ws-1')).toBe(1);
    expect(killed).toBe(1);
    expect(broker.getActiveCount()).toBe(0);
  });

  it('keeps external tool execution disabled by default per workspace root in WorkspaceTrustGate', () => {
    const gate = new WorkspaceTrustGate();
    expect(gate.registerWorkspace('native:/notes', 'notes')).toBe('untrusted');
    expect(gate.canExecuteTool('native:/notes', 'marksman')).toBe(false);
    expect(gate.listRoots()).toEqual([
      {
        workspaceId: 'native:/notes',
        label: 'notes',
        trust: 'untrusted',
        approvedTools: 0,
        activeTools: 0,
      },
    ]);
    expect(() =>
      gate.setTrust('native:/notes', 'trusted', { fromProjectConfig: true }),
    ).toThrow(/Project configuration files cannot grant workspace trust/u);

    expect(gate.setTrust('native:/notes', 'trusted')).toBe('trusted');
    gate.broker.approveTool({
      workspaceId: 'native:/notes',
      toolId: 'marksman',
      executablePath: '/usr/bin/marksman',
    });
    expect(gate.canExecuteTool('native:/notes', 'marksman')).toBe(true);

    let killed = 0;
    const session = gate.broker.startTool({
      workspaceId: 'native:/notes',
      toolId: 'marksman',
      sourceEnv: { PATH: '/usr/bin', SECRET_KEY: 'hidden' },
      spawn: () => ({ pid: 99, kill: () => { killed += 1; } }),
    });
    expect(session.policy.allowNetwork).toBe(false);
    expect(session.env).toEqual({ PATH: '/usr/bin' });
    expect(gate.listRoots()[0]).toMatchObject({ trust: 'trusted', approvedTools: 1, activeTools: 1 });

    expect(gate.unregisterWorkspace('native:/notes')).toBe(1);
    expect(killed).toBe(1);
    expect(gate.getTrust('native:/notes')).toBe('untrusted');
    expect(gate.canExecuteTool('native:/notes', 'marksman')).toBe(false);
  });
});
