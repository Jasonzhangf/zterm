import { Writable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import type { SessionChannel, SessionConnectionEvent } from './connection.js';
import {
  detectExecShell,
  extractMarkedOutput,
  runExecSession,
  wrapExecCommand,
} from './exec-session.js';

describe('exec-session helpers', () => {
  it('preserves declared shells and defaults Windows hosts to PowerShell', () => {
    expect(detectExecShell('jason-hw-desktop | Windows x64 | PowerShell | 0.1.6')).toBe('powershell');
    expect(detectExecShell('coder2 | Ubuntu 22.04 x64 | tmux | 0.1.6')).toBe('posix');
    expect(detectExecShell('opwrt-1 | OpenWrt x86_64 | ash | lite-0.1.6')).toBe('posix');
    expect(detectExecShell('Build workstation', 'win32')).toBe('powershell');
    expect(detectExecShell('Build workstation', 'windows')).toBe('powershell');
    expect(detectExecShell('Build workstation | Windows | WSL | 0.1.6', 'win32')).toBe('posix');
    expect(detectExecShell('Build workstation', 'linux')).toBe('posix');
    expect(detectExecShell('Legacy host')).toBe('posix');
  });

  it('wraps commands with base64 without literal marker collision or comment truncation', () => {
    const posixCmd = 'echo hi # trailing comment\necho line2';
    const posixB64 = Buffer.from(posixCmd, 'utf8').toString('base64');
    const posix = wrapExecCommand(posixCmd, 'abcd1234', 'posix');
    expect(posix).not.toContain('__ZT_abcd1234_S__');
    expect(posix).not.toContain('__ZT_abcd1234_E:');
    expect(posix).toContain(posixB64);
    expect(posix).toContain('base64 -d');
    expect(posix.endsWith('\r')).toBe(true);

    const psCmd = 'Write-Output "hi" # trailing comment\nGet-Date';
    const psB64 = Buffer.from(psCmd, 'utf8').toString('base64');
    const ps = wrapExecCommand(psCmd, 'abcd1234', 'powershell');
    expect(ps).not.toContain('__ZT_abcd1234_S__');
    expect(ps).not.toContain('__ZT_abcd1234_E:');
    expect(ps).toContain(psB64);
    expect(ps).toContain('FromBase64String');
    expect(ps.endsWith('\r')).toBe(true);
  });

  it('extracts stdout and exit code strictly between markers', () => {
    const lines = [
      'root@opwrt:~# printf ...',
      '__ZT_deadbeef_S__',
      'Linux opwrt 6.6.10 x86_64',
      'up 2 days',
      '__ZT_deadbeef_E:0__',
      'root@opwrt:~# ',
    ];
    expect(extractMarkedOutput(lines, 'deadbeef')).toEqual({
      matched: true,
      exitCode: 0,
      output: 'Linux opwrt 6.6.10 x86_64\nup 2 days',
    });

    const failed = [
      '__ZT_deadbeef_S__',
      'cat: missing: No such file',
      '__ZT_deadbeef_E:2__',
    ];
    expect(extractMarkedOutput(failed, 'deadbeef')).toEqual({
      matched: true,
      exitCode: 2,
      output: 'cat: missing: No such file',
    });
  });

  it('returns partial output when end marker has not arrived yet', () => {
    const lines = ['__ZT_cafe1234_S__', 'line 1', 'line 2'];
    expect(extractMarkedOutput(lines, 'cafe1234')).toEqual({
      matched: false,
      partialOutput: 'line 1\nline 2',
    });
  });
});

describe('exec session readiness', () => {
  it.each(['before', 'after'] as const)('dispatches once when the first body arrives %s openExisting returns', async (timing) => {
    let onEvent: (event: SessionConnectionEvent) => void = () => {};
    const channel: SessionChannel = {
      id: 'exec-channel',
      sessionName: 'work',
      stableId: 'tmux:work-id',
      send: vi.fn(),
      sendBinary: vi.fn(),
      close: vi.fn(),
    };
    const emitBody = (revision: number) => onEvent({
      type: 'channel-message',
      channelId: channel.id,
      message: {
        type: 'buffer-sync',
        payload: {
          revision,
          startIndex: 0,
          endIndex: 1,
          availableStartIndex: 0,
          availableEndIndex: 1,
          cols: 80,
          rows: 24,
          cursorKeysApp: false,
          cursor: null,
          lines: [{ i: 0, t: 'shell ready' }],
        },
      },
    });
    const connection = {
      onEvent(listener: (event: SessionConnectionEvent) => void) {
        onEvent = listener;
        return () => { onEvent = () => {}; };
      },
      async openExisting() {
        onEvent({
          type: 'channel-opened',
          channelId: channel.id,
          sessionName: channel.sessionName,
          stableId: channel.stableId,
        });
        if (timing === 'before') emitBody(1);
        return channel;
      },
      close: vi.fn(),
    };
    const abort = new AbortController();
    const output = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
    const running = runExecSession({
      binding: {
        account: { relayBaseUrl: 'http://localhost', userId: 'test' },
        server: { daemonHostId: 'host', deviceId: 'device', displayName: 'tmux fixture' },
        session: { backend: 'tmux', name: channel.sessionName, stableId: channel.stableId },
        widthMode: 'mirror-fixed',
      },
      connection,
      command: 'printf exec-ready',
      stdout: output,
      stderr: output,
      signal: abort.signal,
    });
    try {
      await vi.waitFor(() => expect(channel.send).toHaveBeenCalledWith(expect.objectContaining({
        type: 'body-subscription',
      })));
      if (timing === 'after') emitBody(1);
      const inputs = () => vi.mocked(channel.send).mock.calls.filter(([message]) => message.type === 'input');
      await vi.waitFor(() => expect(inputs()).toHaveLength(1), { timeout: 300 });
      expect(inputs()[0]?.[0]).toMatchObject({
        payload: {
          data: expect.stringContaining(Buffer.from('printf exec-ready', 'utf8').toString('base64')),
        },
      });
      emitBody(2);
      expect(inputs()).toHaveLength(1);
    } finally {
      abort.abort();
      await running;
    }
  });

  it('sends Ctrl-C interrupt on timeout after dispatch and reports unready channel before dispatch', async () => {
    let onEvent: (event: SessionConnectionEvent) => void = () => {};
    const channel: SessionChannel = {
      id: 'exec-timeout-channel',
      sessionName: 'main',
      stableId: 'tmux:main-id',
      send: vi.fn(),
      sendBinary: vi.fn(),
      close: vi.fn(),
    };
    const connection = {
      onEvent(listener: (event: SessionConnectionEvent) => void) {
        onEvent = listener;
        return () => { onEvent = () => {}; };
      },
      async openExisting() {
        onEvent({
          type: 'channel-opened',
          channelId: channel.id,
          sessionName: channel.sessionName,
          stableId: channel.stableId,
        });
        onEvent({
          type: 'channel-message',
          channelId: channel.id,
          message: {
            type: 'buffer-sync',
            payload: {
              revision: 1,
              startIndex: 0,
              endIndex: 1,
              availableStartIndex: 0,
              availableEndIndex: 1,
              cols: 80,
              rows: 24,
              cursorKeysApp: false,
              cursor: null,
              lines: [{ i: 0, t: 'shell ready' }],
            },
          },
        });
        return channel;
      },
      close: vi.fn(),
    };
    const output = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
    const res = await runExecSession({
      binding: {
        account: { relayBaseUrl: 'http://localhost', userId: 'test' },
        server: { daemonHostId: 'host', deviceId: 'device', displayName: 'tmux fixture' },
        session: { backend: 'tmux', name: channel.sessionName, stableId: channel.stableId },
        widthMode: 'mirror-fixed',
      },
      connection,
      command: 'sleep 10',
      timeoutMs: 30,
      stdout: output,
      stderr: output,
    });
    expect(res.exitCode).toBe(124);
    expect(res.message).toContain('已发送中断信号');
    const sentInputs = vi.mocked(channel.send).mock.calls
      .filter(([msg]) => msg.type === 'input')
      .map(([msg]) =>
        msg.type === 'input'
          ? (typeof msg.payload === 'string' ? msg.payload : msg.payload.data)
          : '',
      );
    expect(sentInputs.some((data) => data === '\x03')).toBe(true);
    expect(connection.close).toHaveBeenCalledWith('exec-complete');

    const unreadyConn = {
      onEvent: () => () => {},
      openExisting: () => new Promise<SessionChannel>(() => {}),
      close: vi.fn(),
    };
    const unreadyRes = await runExecSession({
      binding: {
        account: { relayBaseUrl: 'http://localhost', userId: 'test' },
        server: { daemonHostId: 'host', deviceId: 'device', displayName: 'tmux fixture' },
        session: { backend: 'tmux', name: 'main', stableId: 'tmux:main-id' },
        widthMode: 'mirror-fixed',
      },
      connection: unreadyConn,
      command: 'echo ok',
      timeoutMs: 25,
      stdout: output,
      stderr: output,
    });
    expect(unreadyRes.exitCode).toBe(124);
    expect(unreadyRes.message).toContain('通道未就绪');
  });
});
