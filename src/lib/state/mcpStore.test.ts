import { beforeEach, expect, it, vi } from 'vitest';
import { acp, mcp, secrets } from '@/lib/adapters';
import { platformRuntime } from '@/lib/platform/runtime';
import { claudeConnected, useMcpStore } from './mcpStore';
import { useSettingsStore } from './settingsStore';

const settings = () => useSettingsStore.getState().settings;
const TOKEN = 'mcp-pairing-token';

beforeEach(async () => {
  vi.restoreAllMocks();
  vi.spyOn(platformRuntime.capabilities, 'mcpServer', 'get').mockReturnValue(true);
  vi.spyOn(mcp, 'start').mockResolvedValue(22601);
  vi.spyOn(mcp, 'stop').mockResolvedValue();
  await secrets.remove(TOKEN);
  await useSettingsStore
    .getState()
    .update({ mcpEnabled: false, mcpConfiguredClients: [], mcpScope: 'write' });
  useMcpStore.setState({
    status: { running: false, port: null, error: null },
    error: null,
    claude: null,
  });
});

it('connects and disconnects Claude in one step each, with a new secret each time', async () => {
  const connect = vi
    .spyOn(mcp, 'connectClaude')
    .mockResolvedValue({ code: true, desktop: false });
  const disconnect = vi.spyOn(mcp, 'disconnectClaude').mockResolvedValue();

  await useMcpStore.getState().setClaude(true);
  const first = await secrets.get(TOKEN);
  expect(connect).toHaveBeenLastCalledWith(22601, first, false);
  expect(claudeConnected(settings())).toBe(true);
  // The first connection starts by reading only.
  expect(settings().mcpScope).toBe('read');

  await useMcpStore.getState().setClaude(false);
  expect(disconnect).toHaveBeenCalledOnce();
  expect(mcp.stop).toHaveBeenCalledOnce();
  expect(claudeConnected(settings())).toBe(false);

  await useSettingsStore.getState().update({ mcpScope: 'write' });
  await useMcpStore.getState().setClaude(true);
  expect(await secrets.get(TOKEN)).not.toBe(first);
  expect(settings().mcpScope).toBe('write');
});

it('leaves nothing running when Claude could not be connected', async () => {
  vi.spyOn(mcp, 'connectClaude').mockRejectedValue('CLAUDE_NOT_FOUND');
  await useMcpStore.getState().setClaude(true);
  expect(useMcpStore.getState().error).toBe('CLAUDE_NOT_FOUND');
  expect(useMcpStore.getState().status.running).toBe(false);
  expect(settings().mcpEnabled).toBe(false);
});

it('corrects the entries at launch, and notices that they were taken out', async () => {
  await useSettingsStore
    .getState()
    .update({ mcpEnabled: true, mcpConfiguredClients: ['claude-desktop', 'codex'] });
  vi.spyOn(mcp, 'status').mockResolvedValue({ running: false, port: null, error: null });
  const connect = vi
    .spyOn(mcp, 'connectClaude')
    .mockResolvedValueOnce({ code: false, desktop: true })
    .mockResolvedValueOnce({ code: false, desktop: false });
  await useMcpStore.getState().initialize();
  expect(connect).toHaveBeenLastCalledWith(22601, expect.any(String), true);
  expect(claudeConnected(settings())).toBe(true);

  await useMcpStore.getState().initialize();
  expect(claudeConnected(settings())).toBe(false);
  // Codex, set up in 2.0, keeps its way in until the student closes it.
  expect(settings().mcpEnabled).toBe(true);
});

it('tells the open chat at once that changes are off', async () => {
  const told = vi.spyOn(acp, 'readOnly').mockResolvedValue();
  await useMcpStore.getState().setScope('read');
  expect(told).toHaveBeenLastCalledWith(true);
  await useMcpStore.getState().setScope('write');
  expect(told).toHaveBeenLastCalledWith(false);
  expect(mcp.start).not.toHaveBeenCalled();
});
