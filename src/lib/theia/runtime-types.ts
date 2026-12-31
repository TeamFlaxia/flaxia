// Flaxia Theia runtime types: the status a page renders and the options the
// runtime boots with.
import type { DisplayMode } from 'unkernel/web';
import type { NativeComputeBridge } from '../native-compute.ts';

export type TheiaPhase =
  | 'idle'
  | 'checking'
  | 'booting'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'stopped'
  | 'unsupported'
  | 'error';

export interface TheiaStatus {
  phase: TheiaPhase;
  message: string;
  /**
   * How far the boot is, 0 to 1, when the kernel reports a measurable step
   * (a download's bytes); null while it is indeterminate (compiling, starting).
   */
  progress?: number | null;
}

export interface TheiaRuntimeOptions {
  accountId: string;
  imageUrl: string;
  wispServers: string[];
  /** Native compute bridge override; `undefined` resolves the default platform bridge. */
  nativeCompute?: NativeComputeBridge | null;
  onStatus?: (status: TheiaStatus) => void;
  onLog?: (line: string) => void;
  /** A user-facing note (the data disk had to be reset). */
  onNotice?: (message: string) => void;
  onDisplayChange?: (mode: DisplayMode | null) => void;
}
