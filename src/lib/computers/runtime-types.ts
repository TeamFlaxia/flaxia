// Flaxia Computers runtime types: the status a page renders and the
// options the runtime boots with.
import type { DisplayMode } from 'unkernel/web';

export type ComputersPhase =
  | 'idle'
  | 'checking'
  | 'booting'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'stopped'
  | 'unsupported'
  | 'error';

export interface ComputersStatus {
  phase: ComputersPhase;
  message: string;
  /**
   * How far the boot is, 0 to 1, when the kernel reports a measurable step
   * (a download's bytes); null while it is indeterminate (compiling, starting).
   * The boot indicator draws it as a ring, as unkernel's does.
   */
  progress?: number | null;
}

export interface ComputersRuntimeOptions {
  accountId: string;
  imageUrl: string;
  wispServers: string[];
  /** The page element the Wayland desktop lives in (wland owns its children). */
  desktop: HTMLElement;
  onStatus?: (status: ComputersStatus) => void;
  onLog?: (line: string) => void;
  /** A user-facing note (the desktop disk fell back to the bundled one). */
  onNotice?: (message: string) => void;
  onWindowsChange?: () => void;
  onDisplayChange?: (mode: DisplayMode | null) => void;
  onAudioChange?: () => void;
}
