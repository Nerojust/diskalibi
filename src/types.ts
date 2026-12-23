export type Folder = {
  bytes: number;
  /** Bytes in files created during the last 7 days. */
  recentBytes: number;
  /** False when something inside could not be, or was not, measured. */
  complete: boolean;
};

export type Skip = { path: string; reason: 'permission' | 'private' | 'other-volume' | 'error' };

export type Scan = {
  version: 1;
  takenAt: number;
  root: string;
  free: number;
  total: number;
  folders: Record<string, Folder>;
  skipped: Skip[];
  /** False when the scan was interrupted. */
  complete: boolean;
};

export type Growth = { path: string; bytes: number; estimated: boolean };

export type Identity = { dev: number; ino: number };

export type Action = { type: 'delete' } | { type: 'trash' } | { type: 'command'; argv: string[] };
