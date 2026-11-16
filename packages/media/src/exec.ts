import { spawn } from 'node:child_process';

/** Paths to the ffmpeg binaries. Defaults resolve from PATH. */
export interface MediaTools {
  readonly ffmpeg: string;
  readonly ffprobe: string;
}

export const DEFAULT_TOOLS: MediaTools = { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' };

export type MediaErrorCode =
  | 'tool_failed'
  | 'unreadable'
  | 'unsupported_format'
  | 'unsupported_codec'
  | 'too_long'
  | 'too_large'
  | 'too_many_screenshots'
  | 'invalid_clip'
  | 'gif_too_large';

/** Clear, typed media errors (PRD F-2: unsupported formats get a clear message). */
export class MediaError extends Error {
  override readonly name = 'MediaError';
  readonly code: MediaErrorCode;

  constructor(code: MediaErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export interface ToolResult {
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs a binary without a shell (arguments are never interpolated into a command line). */
export function runTool(
  binary: string,
  args: readonly string[],
  options: { timeoutMs?: number } = {},
): Promise<ToolResult> {
  const timeoutMs = options.timeoutMs ?? 10 * 60_000;
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { windowsHide: true });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(new MediaError('tool_failed', `Could not run ${binary}: ${error.message}`));
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      const out = Buffer.concat(stdout).toString('utf8');
      const err = Buffer.concat(stderr).toString('utf8');
      if (code === 0) {
        resolve({ stdout: out, stderr: err });
        return;
      }
      const reason = signal === null ? `exit code ${String(code)}` : `signal ${signal}`;
      const tail = err.trim().split(/\r?\n/).slice(-5).join(' | ');
      reject(new MediaError('tool_failed', `${binary} failed (${reason}): ${tail}`));
    });
  });
}

/** Like runTool, but returns stdout as bytes (raw video frames, PCM). */
export function runToolRaw(
  binary: string,
  args: readonly string[],
  options: { timeoutMs?: number } = {},
): Promise<Buffer> {
  const timeoutMs = options.timeoutMs ?? 10 * 60_000;
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { windowsHide: true });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(new MediaError('tool_failed', `Could not run ${binary}: ${error.message}`));
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve(Buffer.concat(stdout));
        return;
      }
      const reason = signal === null ? `exit code ${String(code)}` : `signal ${signal}`;
      const tail = Buffer.concat(stderr)
        .toString('utf8')
        .trim()
        .split(/\r?\n/)
        .slice(-5)
        .join(' | ');
      reject(new MediaError('tool_failed', `${binary} failed (${reason}): ${tail}`));
    });
  });
}

/** Formats milliseconds as ffmpeg seconds with millisecond precision. */
export function seconds(ms: number): string {
  return (ms / 1000).toFixed(3);
}
