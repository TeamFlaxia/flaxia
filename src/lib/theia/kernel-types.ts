// Minimal Theia kernel interfaces shared by the browser runtime and the native
// host adapter. unkernel's KernelHandle stays assignable to TheiaKernel.
import type { DisplayFrame, Evdev } from 'unkernel/web';

export interface TheiaPty {
  readonly output: ReadableStream<Uint8Array>;
  write(data: string | Uint8Array): Promise<void> | void;
  resize(cols: number, rows: number): void;
  close(): Promise<void> | void;
}

export interface TheiaExecResult {
  stdout?: string | Uint8Array;
  stderr?: string | Uint8Array;
  exitCode?: number | null;
  signal?: number | null;
}

export interface TheiaExecOptions {
  user?: string | number;
  timeout?: number;
  signal?: AbortSignal;
  encoding?: 'utf8' | 'buffer';
}

export interface TheiaSpawnOptions {
  cols?: number;
  rows?: number;
  timeout?: number;
  user?: string | number;
}

export interface TheiaKernel {
  readonly cmdline?: string;
  readonly exited: Promise<unknown>;
  exec(file: string, args?: string[], options?: TheiaExecOptions): Promise<TheiaExecResult>;
  spawn(command?: string, args?: string[], options?: TheiaSpawnOptions): Promise<TheiaPty>;
  sync(options?: { timeout?: number }): Promise<unknown>;
  stop(): Promise<unknown>;
  readonly evdev?: Evdev;
  frame?(out?: Uint8ClampedArray): DisplayFrame | null;
  readFrame?(out?: Uint8ClampedArray): Promise<DisplayFrame | null>;
  readonly frameSeq?: number;
  requestFrame?(): void;
}
