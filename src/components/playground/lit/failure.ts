/** A model-server refusal or a reply that died, kept on the turn that caused it. */
export interface RequestFailure {
  title: string;
  summary: string;
  /** Text returned by the model server, or the browser error, unchanged. */
  detail: string;
  status: number | null;
}

/** Extra context for a browser or network drop, such as a phone sleeping mid-reply. */
export interface FailureContext {
  pageHidden?: boolean;
}

const BROWSER_NETWORK_FAILURE = /^(load failed|failed to fetch|fetch failed|networkerror when attempting to fetch resource\.?|network request failed|the internet connection appears to be offline\.?)$/i;

/** Safari reports `Load failed`; Chrome reports `Failed to fetch`. Neither is an engine refusal. */
export function isBrowserNetworkFailure(detail: string, status: number | null = null): boolean {
  if (status != null) return false;
  return BROWSER_NETWORK_FAILURE.test(detail.replace(/\s+/g, ' ').trim());
}

export function failureDetailLabel(failure: RequestFailure): 'Browser' | 'Engine' {
  return isBrowserNetworkFailure(failure.detail, failure.status) ? 'Browser' : 'Engine';
}

export function validFailure(value: unknown): value is RequestFailure | undefined {
  if (value == null) return true;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const failure = value as RequestFailure;
  if (typeof failure.title !== 'string' || !failure.title || failure.title.length > 160) return false;
  if (typeof failure.summary !== 'string' || !failure.summary || failure.summary.length > 500) return false;
  if (typeof failure.detail !== 'string' || !failure.detail || failure.detail.length > 2000) return false;
  return failure.status == null || Number.isInteger(failure.status) && failure.status >= 100 && failure.status <= 599;
}

/**
 * Plain-language account of a failed request. `detail` is the engine text.
 * `phase` is `refused` when nothing was generated, `partial` when a reply had already started.
 */
export function describeRequestFailure(detail: string, status: number | null, phase: 'refused' | 'partial', context: FailureContext = {}): RequestFailure {
  const engine = detail.replace(/\s+/g, ' ').trim().slice(0, 2000) || 'The model server did not explain the failure.';
  const http = status == null ? '' : ` HTTP ${status}.`;
  if (isBrowserNetworkFailure(engine, status)) {
    const slept = context.pageHidden === true;
    if (phase === 'partial') {
      return {
        title: 'Reply interrupted',
        summary: slept
          ? 'The phone or browser went to sleep, or the page was hidden, and the connection dropped after generation had started. Partial output is kept.'
          : 'The browser lost the connection after generation had started. Partial output is kept.',
        detail: engine,
        status,
      };
    }
    return {
      title: 'Connection lost',
      summary: slept
        ? 'The phone or browser went to sleep, or the page was hidden, and the connection dropped before a reply started.'
        : 'The browser lost the connection before a reply started.',
      detail: engine,
      status,
    };
  }
  if (phase === 'partial') {
    return {
      title: 'Reply failed',
      summary: `The model server stopped this reply after generation had started.${http}`,
      detail: engine,
      status,
    };
  }
  if (/image input|--vision|cannot read images|no vision|does not support images|unsupported image/i.test(engine)) {
    return {
      title: 'Images were not accepted',
      summary: `The model server refused the image before generation started. Image input is not enabled on this server.${http}`,
      detail: engine,
      status,
    };
  }
  if (/context window|context length|maximum context|too many tokens|prompt is too long/i.test(engine)) {
    return {
      title: 'Prompt does not fit',
      summary: `The model server refused the request before generation started because the prompt does not fit its context window.${http}`,
      detail: engine,
      status,
    };
  }
  if (status === 413 || /payload too large|entity too large|request entity too large/i.test(engine)) {
    return {
      title: 'Request is too large',
      summary: `The model server refused the request before generation started. The message and attachments are larger than it accepts.${http}`,
      detail: engine,
      status,
    };
  }
  if (status === 401 || status === 403) {
    return {
      title: 'Request was not authorized',
      summary: `The model server rejected the credentials for this request.${http}`,
      detail: engine,
      status,
    };
  }
  return {
    title: 'Request refused',
    summary: `The model server rejected this request before a reply started.${http}`,
    detail: engine,
    status,
  };
}

/** A thrown `RequestFailure` stays as it is. Any other error is classified with `phase`. */
export function asRequestFailure(err: unknown, phase: 'refused' | 'partial' = 'refused', context: FailureContext = {}): RequestFailure {
  if (validFailure(err) && err) return err;
  const message = err instanceof Error ? err.message : String(err);
  return describeRequestFailure(message, null, phase, context);
}

/** Read an OpenAI-style error body. The engine message is kept as `detail`. */
export async function failureFromResponse(response: Response): Promise<RequestFailure> {
  const text = await response.text();
  let detail = text.trim();
  try {
    const parsed = JSON.parse(text) as {detail?: unknown; error?: unknown; message?: unknown};
    const raw = parsed.detail ?? (parsed.error && typeof parsed.error === 'object' ? (parsed.error as {message?: unknown}).message : parsed.error) ?? parsed.message ?? text;
    detail = typeof raw === 'string' ? raw : JSON.stringify(raw);
  } catch { /* a plain-text error body */ }
  return describeRequestFailure(detail, response.status, 'refused');
}
