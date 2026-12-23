export type Folder = {
  bytes: number;
  /** Bytes in files created during the last 7 days. */
  recentBytes: number;
  /** Latest time anything inside changed. */
  newest: number;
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
  /** This disk does not record when files were created. */
  undated?: boolean;
};

export type Growth = { path: string; bytes: number; estimated: boolean };

export type Identity = { dev: number; ino: number };

export type Action = { type: 'delete' } | { type: 'trash' } | { type: 'command'; argv: string[] };

export type Rule = {
  id: string;
  name: string;
  /** Relative to the home folder. */
  path: string;
  items: 'whole' | 'children' | 'files';
  why: string;
  cost: string;
  /** Skip while any of these run. */
  processes: string[];
  /** In commands, <home> is replaced with the home folder. */
  action: Action;
  review?: boolean;
  /** Official documentation that justifies the rule. */
  source: string;
};

export type Item = {
  ruleId: string;
  name: string;
  path: string;
  within: string;
  bytes: number;
  why: string;
  cost: string;
  action: Action;
  identity: Identity;
  /** Latest change inside when it was reviewed. Anything later blocks removal. */
  newest: number;
  /** Programs that must not be running when it is removed. */
  processes: string[];
  /** Always starts false: only a person's choice, or --yes with a named rule, sets it. */
  selected: boolean;
  /** Might matter to someone: only a person may confirm it, never --yes. */
  review: boolean;
  /** For build folders: the project beside it, and when its files last changed. */
  project?: string;
  projectNewest?: number;
};

export type Plan = {
  items: Item[];
  skipped: { name: string; reason: string; bytes: number }[];
  /** Folders macOS did not let us search. */
  blocked: string[];
};

export type Limits = { large: number; installer: number; cache: number };

export type Outcome = {
  path: string;
  ruleId: string;
  /** Space this really took off the disk, or moved to the Trash. */
  bytes: number;
  result: 'removed' | 'trashed' | 'skipped' | 'failed';
  reason?: string;
};

export type Receipt = { at: number; expected: number; freed: number; inTrash: number; outcomes: Outcome[]; notes: string[] };
