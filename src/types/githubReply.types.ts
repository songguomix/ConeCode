/** Types shared by the renderer, preload, main process and tests for the GitHub reply assistant. */

export type ReplyLanguage = 'auto' | 'zh' | 'en';

export interface ReplyThreadSummary {
  number: number;
  title: string;
  isPullRequest: boolean;
  author: string;
  labels: string[];
  comments: number;
  updatedAt: string;
  url: string;
}

export interface ReplyComment {
  id: number;
  author: string;
  body: string;
  createdAt: string;
}

export interface ReplyThreadContext extends ReplyThreadSummary {
  repo: string;
  state: string;
  body: string;
  recentComments: ReplyComment[];
}

export interface ReplyListRequest {
  repo: string;
  token?: string;
}

export interface ReplyContextRequest {
  repo: string;
  token?: string;
  number: number;
}

export interface ReplyPostRequest {
  repo: string;
  token?: string;
  number: number;
  body: string;
}

export interface ReplyListResult {
  ok: boolean;
  items: ReplyThreadSummary[];
  message?: string;
}

export interface ReplyContextResult {
  ok: boolean;
  context?: ReplyThreadContext;
  message?: string;
}

export interface ReplyPostResult {
  ok: boolean;
  id?: number;
  url?: string;
  message: string;
}

export type PrCheckState = 'success' | 'failure' | 'pending' | 'none';

/** CI checks and mergeability snapshot for one open pull request. */
export interface PrCheckSummary {
  number: number;
  title: string;
  author: string;
  draft: boolean;
  labels: string[];
  updatedAt: string;
  url: string;
  headSha: string;
  mergeable: boolean | null;
  mergeableState: string;
  checkState: PrCheckState;
  checksTotal: number;
  failedChecks: string[];
  pendingChecks: number;
  /** Set when GitHub refused the check-runs request (e.g. missing Checks permission). */
  checksMessage?: string;
  summary: string;
}

export interface PrCheckRequest {
  repo: string;
  token?: string;
  limit?: number;
}

export interface PrCheckListResult {
  ok: boolean;
  items: PrCheckSummary[];
  message?: string;
}

export type PrMergeMethod = 'merge' | 'squash' | 'rebase';

export interface PrMergeRequest {
  repo: string;
  token?: string;
  number: number;
  /** GitHub merge strategy. The UI defaults to squash to keep the target branch clean. */
  method?: PrMergeMethod;
  /** Optional head SHA prevents merging a PR after its head changed. */
  sha?: string;
}

export interface PrMergeResult {
  ok: boolean;
  merged?: boolean;
  sha?: string;
  message: string;
}

/** Open GitHub issue (or PR when requested) pulled into the local Bot task queue. */
export interface BotTaskCandidate {
  number: number;
  title: string;
  body: string;
  isPullRequest: boolean;
  author: string;
  labels: string[];
  assignees: string[];
  comments: number;
  updatedAt: string;
  url: string;
}

export interface PullTasksRequest {
  repo: string;
  token?: string;
  /** Match ANY of these labels (case-insensitive); empty pulls all open items. */
  labels?: string[];
  /** GitHub assignee login passed to the issues API. */
  assignee?: string;
  includePrs?: boolean;
  limit?: number;
}

export interface PullTasksResult {
  ok: boolean;
  items: BotTaskCandidate[];
  message?: string;
}
