import { describe, expect, it } from 'vitest';
import { buildScreenshotHelperLaunchAgentPlistXml } from './screenshot-helper-launch-agent.js';

describe('buildScreenshotHelperLaunchAgentPlistXml', () => {
  it('pins helper launch agent to GUI session and launches the helper runner script', () => {
    const xml = buildScreenshotHelperLaunchAgentPlistXml({
      label: 'com.zterm.mac.screenshot-helper',
      launchRunner: '/Users/fanzhang/.wterm/bin/zterm-screenshot-helper-run',
      stdoutPath: '/Users/fanzhang/.wterm/logs/screenshot-helper-stdout.log',
      stderrPath: '/Users/fanzhang/.wterm/logs/screenshot-helper-stderr.log',
    });

    expect(xml).toContain('<string>com.zterm.mac.screenshot-helper</string>');
    expect(xml).toContain('<string>/Users/fanzhang/.wterm/bin/zterm-screenshot-helper-run</string>');
    expect(xml).toContain('<key>RunAtLoad</key>');
    expect(xml).toContain('<string>Interactive</string>');
    expect(xml).toContain('<string>Aqua</string>');
  });
});
