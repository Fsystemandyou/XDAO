import { spawn, type ChildProcess } from 'node:child_process';

/**
 * Ends a program together with everything it started. On Windows kill() ends only the program
 * itself: yt-dlp's ffmpeg, or the tool behind a shell, would keep running and keep us waiting.
 */
export function killTree(child: ChildProcess): void {
  if (process.platform === 'win32' && child.pid) {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => undefined);
  } else {
    child.kill();
  }
}
