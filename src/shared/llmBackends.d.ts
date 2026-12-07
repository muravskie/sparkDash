export const BACKEND_LABELS: Readonly<Record<string, string>>;

export function backendLabel(backend: string | null | undefined): string | null;

/** Name and version together. A version already inside the name is not repeated. */
export function engineLabel(backend: string | null | undefined, version?: string | null): string | null;
