import {validAttachments} from './attachments';
import {validFailure} from './failure';
import {defaults, type Message, type Setup} from './types';

export const HISTORY_KEY = 'llm-dashboard-conversations-v1';
export const MAX_CONVERSATIONS = 30;
export const MAX_HISTORY_BYTES = 4_500_000;
export interface Conversation {id: string; modelId: string; title: string; createdAt: number; updatedAt: number; messages: Message[]; setup: Setup}
export function newConversation(modelId: string, setup: Setup): Conversation {
  const now = Date.now();
  return {id: `${now.toString(36)}-${Math.random().toString(36).slice(2)}`, modelId, title: 'New conversation', createdAt: now, updatedAt: now, messages: [], setup: {...setup}};
}
export function parseConversations(raw: string | null): Conversation[] {
  if (!raw) return [];
  if (new TextEncoder().encode(raw).length > MAX_HISTORY_BYTES) throw new Error('Saved conversation history exceeds its limit');
  const records = JSON.parse(raw);
  if (!Array.isArray(records)) throw new Error('Invalid conversation history');
  return records.slice(0, MAX_CONVERSATIONS).filter(c =>
    typeof c?.id === 'string' && typeof c?.modelId === 'string' && typeof c?.title === 'string' && Number.isFinite(c?.createdAt) && Number.isFinite(c?.updatedAt) &&
    Array.isArray(c.messages) && c.messages.every((m: Message) => ['system', 'user', 'assistant', 'tool'].includes(m?.role) && typeof m.content === 'string' && validAttachments(m.attachments) && validFailure(m.failure) && (m.reasoning == null || typeof m.reasoning === 'string') &&
      (m.tool_calls == null || Array.isArray(m.tool_calls) && m.tool_calls.every(t => typeof t?.id === 'string' && t.type === 'function' && typeof t.function?.name === 'string' && typeof t.function?.arguments === 'string'))) &&
    c.setup && ['system', 'temperature', 'top_p', 'max_tokens', 'thinking', 'tools'].every(key => typeof c.setup[key] === 'string') &&
    ['reasoning_effort', 'presence_penalty', 'thinking_budget'].every(key => c.setup[key] == null || typeof c.setup[key] === 'string')
  ).map(c => ({...c, setup: {...defaults(), ...c.setup}}));
}
export function boundedConversations(records: Conversation[], activeId: string): Conversation[] {
  const nonempty = records.filter(c => c.messages.length).sort((a, b) => b.updatedAt - a.updatedAt);
  const active = nonempty.find(c => c.id === activeId);
  const kept = nonempty.slice(0, MAX_CONVERSATIONS);
  if (active && !kept.includes(active)) kept.splice(kept.length - 1, 1, active);
  while (new TextEncoder().encode(JSON.stringify(kept)).length > MAX_HISTORY_BYTES) {
    if (kept.length <= 1) throw new Error('This conversation is too large to save; export it as JSON');
    let oldestOther = kept.length - 1;
    if (kept[oldestOther].id === activeId) oldestOther--;
    kept.splice(oldestOther, 1);
  }
  return kept;
}

function optionalText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export interface TurnIdentity {
  modelName?: string | null;
  engine?: string | null;
  /** Probe backend id such as `vllm`. A stored copy of this id yields to the registry engine. */
  protocolEngine?: string | null;
}

/**
 * A stored probe backend id (`vllm`) is the fallback for an unnamed OpenAI server.
 * When the Models page names a registry engine for the same target, that name replaces it.
 */
export function upgradeStoredEngine(
  stored: string | undefined,
  live: string | null | undefined,
  protocol: string | null | undefined,
  sameTarget: boolean,
): string | undefined {
  const current = optionalText(stored);
  const next = optionalText(live);
  const probe = optionalText(protocol);
  if (!current) return sameTarget ? next : undefined;
  if (sameTarget && next && probe && current === probe && next !== probe) return next;
  return current;
}

/** Fill missing model and engine on a saved assistant reply. */
export function backfillTurnIdentity(message: Message, identity: TurnIdentity | null): Message {
  if (message.role !== 'assistant') return message;
  const modelName = optionalText(message.modelName) || optionalText(identity?.modelName);
  const engine = upgradeStoredEngine(message.engine, identity?.engine, identity?.protocolEngine, identity != null);
  if (modelName === message.modelName && engine === message.engine) return message;
  const next = {...message};
  if (modelName) next.modelName = modelName; else delete next.modelName;
  if (engine) next.engine = engine; else delete next.engine;
  return next;
}

export function conversationTimestamp(at: number): string {
  const date = new Date(at);
  return date.toLocaleDateString(undefined, {month: 'short', day: 'numeric'}) + ' ' +
    date.toLocaleTimeString(undefined, {hour: '2-digit', minute: '2-digit', hourCycle: 'h23'});
}
