export const BACKEND_LABELS: Readonly<Record<string, string>>;

export function backendLabel(backend: string | null | undefined): string | null;

/** Name and version together. A version already inside the name is not repeated. */
export function engineLabel(backend: string | null | undefined, version?: string | null): string | null;

/** Registry engine unless the probe recorded a versioned measurement. */
export function preferRegistryEngine(
  stored: string | null | undefined,
  record: { backend?: string | null; engineVersion?: string | null; gitCommit?: string | null } | null | undefined,
): string | null;
