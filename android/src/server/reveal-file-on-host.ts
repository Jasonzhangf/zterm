import { spawn } from 'child_process';
import { basename, dirname } from 'path';
import { pathToFileURL } from 'url';

function escapeAppleScriptString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * Show a confirmation popup on the host OS after a file arrives, and upon user confirmation,
 * open the host file manager at the file's directory and focus/select the file
 * (Finder on macOS, Explorer on Windows, FileManager1/xdg-open on Linux).
 * Best-effort and non-blocking so daemon I/O never stalls.
 */
export function revealFileOnHost(filePath: string): void {
  const safePath = String(filePath || '').trim();
  if (!safePath) return;
  const fileName = basename(safePath);

  try {
    if (process.platform === 'darwin') {
      const escapedName = escapeAppleScriptString(fileName);
      const escapedPath = escapeAppleScriptString(safePath);
      const script = [
        'tell application "System Events"',
        '  activate',
        `  set dlg to display dialog "已收到远端文件：" & return & "${escapedName}" & return & return & "保存位置：${escapedPath}" with title "ZTerm 收到文件" buttons {"取消", "打开所在目录"} default button "打开所在目录" giving up after 60`,
        'end tell',
        'if (gave up of dlg is false) and (button returned of dlg is "打开所在目录") then',
        `  do shell script "open -R " & quoted form of "${escapedPath}"`,
        '  tell application "Finder" to activate',
        'end if',
      ].join('\n');
      const popup = spawn('osascript', ['-e', script], { detached: true, stdio: 'ignore' });
      popup.on('error', () => {});
      popup.unref();
      return;
    }

    if (process.platform === 'win32') {
      const winPath = safePath.replace(/\//g, '\\').replace(/'/g, "''");
      const psName = fileName.replace(/'/g, "''");
      const psScript = [
        'Add-Type -AssemblyName System.Windows.Forms;',
        `$res = [System.Windows.Forms.MessageBox]::Show("已收到远端文件：${psName}\`n\`n是否打开所在目录并聚焦该文件？", "ZTerm 收到文件", [System.Windows.Forms.MessageBoxButtons]::YesNo, [System.Windows.Forms.MessageBoxIcon]::Information);`,
        `if ($res -eq [System.Windows.Forms.DialogResult]::Yes) { Start-Process explorer.exe -ArgumentList "/select,${winPath}" }`,
      ].join(' ');
      const popup = spawn('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', psScript], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      popup.on('error', () => {});
      popup.unref();
      return;
    }

    const env = { ...process.env, DISPLAY: process.env.DISPLAY || ':99' };
    const fileUrl = pathToFileURL(safePath).toString();
    const dbus = spawn(
      'dbus-send',
      [
        '--session',
        '--dest=org.freedesktop.FileManager1',
        '--type=method_call',
        '/org/freedesktop/FileManager1',
        'org.freedesktop.FileManager1.ShowItems',
        `array:string:${fileUrl}`,
        'string:',
      ],
      { detached: true, stdio: 'ignore', env },
    );
    dbus.on('error', () => {
      const fallback = spawn('xdg-open', [dirname(safePath)], { detached: true, stdio: 'ignore', env });
      fallback.on('error', () => {});
      fallback.unref();
    });
    dbus.on('exit', (code) => {
      if (code && code !== 0) {
        const fallback = spawn('xdg-open', [dirname(safePath)], { detached: true, stdio: 'ignore', env });
        fallback.on('error', () => {});
        fallback.unref();
      }
    });
    dbus.unref();
  } catch {
    // Non-fatal: file is already persisted in Downloads
  }
}
