import type { ChatUsage, ToolCall } from './types';

export const PENDING_TURN_KEY = 'llm-dashboard-playground-turn-v1';

export interface PendingTurn {
  turnId: string;
  conversationId: string;
  sparkId: string;
}

export interface TurnSnapshot {
  id: string;
  sparkId: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  content: string;
  reasoning: string;
  toolCalls: ToolCall[];
  finish: string | null;
  usage: ChatUsage | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

export function newTurnId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `turn-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function readPendingTurn(): PendingTurn | null {
  try {
    const raw = localStorage.getItem(PENDING_TURN_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as PendingTurn;
    if (typeof value?.turnId !== 'string' || typeof value?.conversationId !== 'string' || typeof value?.sparkId !== 'string') return null;
    return value;
  } catch {
    return null;
  }
}

export function writePendingTurn(pending: PendingTurn): void {
  localStorage.setItem(PENDING_TURN_KEY, JSON.stringify(pending));
}

export function clearPendingTurn(turnId?: string): void {
  const current = readPendingTurn();
  if (turnId && current && current.turnId !== turnId) return;
  localStorage.removeItem(PENDING_TURN_KEY);
}

export function validTurnSnapshot(value: unknown): value is TurnSnapshot {
  if (!value || typeof value !== 'object') return false;
  const snap = value as TurnSnapshot;
  return typeof snap.id === 'string'
    && typeof snap.content === 'string'
    && typeof snap.reasoning === 'string'
    && Array.isArray(snap.toolCalls)
    && (snap.status === 'running' || snap.status === 'completed' || snap.status === 'failed' || snap.status === 'cancelled');
}
