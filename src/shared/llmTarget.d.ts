export function benchBaseUrl(
  target: { baseUrl?: string } | null | undefined,
  fallback: { host: string; port: number; tls?: boolean }
): string;

export function formatLlmBaseUrl(target: {
  host: string;
  port: number;
  tls?: boolean;
}): string;

export function parseLlmTargetInput(
  hostInput: unknown,
  portInput?: unknown,
  tlsInput?: unknown
): { host: string; port: number; tls: boolean };
