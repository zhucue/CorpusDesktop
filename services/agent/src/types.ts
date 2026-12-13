/** Wire types from contracts/p2.md §五. */

import type { KwicTable } from './components.ts';
import type { SearchDefinition, SearchRef } from './search.ts';

export type Scope = { corpus_id: string } | { subcorpus_id: string } | null;

export interface Session {
  id: string; project_id: string; owner_id: string; title: string; scope: Scope;
  state: 'idle' | 'running'; created_at: string; updated_at: string; message_count: number;
}

export type Part =
  | { type: 'text'; text: string }
  | { type: 'ui'; lang: string }
  | { type: 'thinking'; text: string };

/** What a write tool would do, shown on the confirm card (contracts/p2.md 第十二节). */
export interface Proposal { title: string; lines: string[] }

export interface ToolCall {
  id: string; name: string; args: unknown;
  /** needs_confirmation: a write tool proposed but not run; confirmed / declined: the user's answer to it. */
  state: 'running' | 'succeeded' | 'failed' | 'cancelled' | 'needs_confirmation' | 'confirmed' | 'declined';
  result_summary: string;
  args_summary?: string;
  error_message?: string;
  /** Execution calls point to the proposal in the previous message. */
  proposal_id?: string;
  result_ref?: { kind: string; id: string; order?: ReturnType<typeof KwicTable.props.parse>['order'] };
  duration_ms: number;
  confirm?: Proposal;
}

/** The page the drawer was opened on (contracts/p7.md §三): given to the model before the question, not shown. */
export interface PageContext {
  page: 'word' | 'overview' | 'corpora' | 'search' | 'stats' | 'annotate' | 'knowledge' | 'results' | 'jobs' | 'assistant' | 'settings' | 'help';
  label: string;
  word?: string;
  search?: SearchRef;
  /** At most 20. */
  hit_ids?: string[];
  scope: SearchDefinition['scope'] | null;
}

export interface Message {
  id: string; role: 'user' | 'assistant'; content: string; parts: Part[]; tool_calls: ToolCall[];
  created_at: string; duration_ms?: number | null;
  /** The user stopped this run. */
  stopped?: boolean;
  /** The run failed: the `error` event it ended with (contracts/p2.md 第十二节). */
  error?: { code: string; message: string };
  /** Scope at send time. Older messages lack it, whereas null means explicitly unscoped. */
  scope?: Scope;
  /** User messages sent from a page: the context the model saw with this question. */
  context?: PageContext;
}
