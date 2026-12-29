import {promptLabelFromMessage, requestForHistory} from './attachments';
import {upgradeStoredEngine} from './conversations';
import type {Message} from './types';

export const REPLAY_HISTORY_KEY = 'llm-dashboard-replays-v1';
export const REPLAY_DELETED_KEY = 'llm-dashboard-replays-deleted-v1';
export const MAX_REPLAY_RUNS = 100;
export const MAX_REPLAY_BYTES = 2_500_000;
export const MAX_DELETED_REPLAYS = 200;

function sameUserContent(content: unknown, user: string): boolean {
  if (content === user) return true;
  if (!Array.isArray(content)) return false;
  const texts = content.flatMap(part => part && typeof part === 'object' && (part as {type?: unknown}).type === 'text' && typeof (part as {text?: unknown}).text === 'string' ? [(part as {text: string}).text] : []);
  if (user === '') return content.length > 0;
  return texts.includes(user);
}

export interface ReplayRun {
  id: string;
  modelId: string;
  conversationId: string;
  /** Index of the original user message, for matching its saved reply. */
  messageIndex?: number;
  at: number;
  user: string;
  system: string;
  temperature: string;
  top_p: string;
  max_tokens: number;
  thinkingEnabled: boolean | null;
  effortLabel: string;
  request: Record<string, unknown>;
  status: 'ready' | 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  source?: 'conversation-history';
  lastReplayAt?: number;
  result?: string;
  durationMs?: number;
  generatedTokens?: number | null;
  estimatedTokens?: boolean;
  generationTps?: number | null;
  estimatedGenerationTps?: boolean;
  totalTokens?: number | null;
  estimatedTotalTokens?: boolean;
  /** Display name of the model that served the original prompt. */
  modelName?: string;
  /** Engine id that served the original prompt. */
  engine?: string;
  /** User-prompt title when the typed text is empty, such as an attached filename. */
  promptLabel?: string;
}

export interface ReplayIdentity {
  modelId: string;
  modelName?: string | null;
  engine?: string | null;
  protocolEngine?: string | null;
}

export interface DeletedReplays {
  ids: string[];
  turns: string[];
}

function optionalText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function replayTurnKey(conversationId: string, messageIndex: number): string {
  return `${conversationId}:${messageIndex}`;
}

/** Fill missing model and engine from the saved request or the currently selected target. */
export function backfillReplayRun(run: ReplayRun, identity: ReplayIdentity | null): ReplayRun {
  const requestModel = optionalText(run.request?.model);
  const sameTarget = identity != null && run.modelId === identity.modelId;
  const modelName = optionalText(run.modelName) || requestModel || (sameTarget ? optionalText(identity.modelName) : undefined);
  const engine = upgradeStoredEngine(run.engine, identity?.engine, identity?.protocolEngine, sameTarget);
  if (modelName === run.modelName && engine === run.engine) return run;
  return {...run, ...(modelName ? {modelName} : {}), ...(engine ? {engine} : {})};
}

function requestUserContent(run: ReplayRun): unknown {
  const messages = Array.isArray(run.request?.messages) ? run.request.messages as {role?: unknown; content?: unknown}[] : [];
  return [...messages].reverse().find(message => message?.role === 'user')?.content;
}

/** Title shown in the Prompt runs table. File-only prompts use the attached filename. */
export function replayPromptLabel(run: ReplayRun, message?: Pick<Message, 'content' | 'attachments'> | null): string {
  return optionalText(run.promptLabel) || promptLabelFromMessage(message, requestUserContent(run)) || run.user;
}

/** Fill a missing file-only prompt title from the saved conversation or request. */
export function backfillReplayPrompt(run: ReplayRun, message?: Pick<Message, 'content' | 'attachments'> | null): ReplayRun {
  if (optionalText(run.user) || optionalText(run.promptLabel)) return run;
  const promptLabel = replayPromptLabel(run, message);
  if (!promptLabel || promptLabel === run.user) return run;
  return {...run, promptLabel};
}

export function parseDeletedReplays(raw: string | null): DeletedReplays {
  if (!raw) return {ids: [], turns: []};
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== 'object') throw new Error('Invalid deleted prompt runs');
  const record = value as {ids?: unknown; turns?: unknown};
  const ids = Array.isArray(record.ids) ? record.ids.filter((id): id is string => typeof id === 'string') : [];
  const turns = Array.isArray(record.turns) ? record.turns.filter((turn): turn is string => typeof turn === 'string') : [];
  return {ids: ids.slice(-MAX_DELETED_REPLAYS), turns: turns.slice(-MAX_DELETED_REPLAYS)};
}

export function boundedDeletedReplays(ids: Iterable<string>, turns: Iterable<string>): DeletedReplays {
  return {ids: [...new Set(ids)].slice(-MAX_DELETED_REPLAYS), turns: [...new Set(turns)].slice(-MAX_DELETED_REPLAYS)};
}

function validRun(value: unknown): value is ReplayRun {
  if (!value || typeof value !== 'object') return false;
  const run = value as ReplayRun;
  const messages = run.request && Array.isArray(run.request.messages) ? run.request.messages as {role?: string; content?: unknown}[] : [];
  return typeof run.id === 'string' && typeof run.modelId === 'string' && typeof run.conversationId === 'string' &&
    Number.isFinite(run.at) && typeof run.user === 'string' && typeof run.system === 'string' &&
    typeof run.temperature === 'string' && typeof run.top_p === 'string' && Number.isInteger(run.max_tokens) &&
    (typeof run.thinkingEnabled === 'boolean' || run.thinkingEnabled === null) && typeof run.effortLabel === 'string' &&
    messages.some(message => message.role === 'user' && sameUserContent(message.content, run.user)) &&
    messages.every(message => message.role !== 'system' || message.content === run.system) &&
    ['ready', 'queued', 'running', 'completed', 'failed', 'cancelled'].includes(run.status);
}

export function parseReplayRuns(raw: string | null): ReplayRun[] {
  if (!raw) return [];
  if (new TextEncoder().encode(raw).length > MAX_REPLAY_BYTES) throw new Error('Saved replay history exceeds its size limit');
  const values: unknown = JSON.parse(raw);
  if (!Array.isArray(values)) throw new Error('Invalid replay history');
  return values.filter(validRun).sort((a, b) => a.at - b.at).slice(-MAX_REPLAY_RUNS).map(run => {
    const next: ReplayRun = {...run};
    const modelName = optionalText(run.modelName);
    const engine = optionalText(run.engine);
    const promptLabel = optionalText(run.promptLabel);
    if (modelName) next.modelName = modelName; else delete next.modelName;
    if (engine) next.engine = engine; else delete next.engine;
    if (promptLabel) next.promptLabel = promptLabel; else delete next.promptLabel;
    return next.status === 'queued' || next.status === 'running'
      ? {...next, status: 'cancelled', result: 'Browser closed before replay finished'}
      : next;
  });
}

/** Replay row written to browser storage. The in-memory run still has its image. */
export function historyReplay(run: ReplayRun): ReplayRun {
  return {...run, request: requestForHistory(run.request)};
}

export function boundedReplayRuns(values: ReplayRun[]): ReplayRun[] {
  let runs = [...values].sort((a, b) => a.at - b.at).slice(-MAX_REPLAY_RUNS);
  while (runs.length && new TextEncoder().encode(JSON.stringify(runs)).length > MAX_REPLAY_BYTES) runs = runs.slice(1);
  return runs;
}

export function replayConcurrencyLimit(modelId: string, engine: string | null | undefined): number {
  if (modelId === 'qwen3.8-flash-next-tensorfold' || engine === 'tensorfold') return 8;
  if (modelId === 'qwen3.8-flash-next' && engine === 'vllm') return 16;
  return 1;
}
