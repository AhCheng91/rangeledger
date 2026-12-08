export class UpstreamError extends Error {
  status: number;
  body: string;
  constructor(message: string, status: number, body = '') {
    super(message);
    this.name = 'UpstreamError';
    this.status = status;
    this.body = body;
  }
}

export interface FetchOptions {
  timeoutMs?: number;
  retries?: number;
  headers?: Record<string, string>;
  method?: 'GET' | 'POST';
  body?: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** JSON fetch with timeout, bounded retries and exponential backoff. Never logs the request headers. */
export async function fetchJson<T>(url: string, opts: FetchOptions = {}): Promise<T> {
  const { timeoutMs = 15_000, retries = 2, headers = {}, method = 'GET', body } = opts;
  let lastErr: unknown;

  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method,
        body,
        headers: { accept: 'application/json', ...headers },
        signal: controller.signal,
      });
      const text = await res.text();
      if (!res.ok) {
        const retryable = res.status === 429 || res.status >= 500;
        if (retryable && attempt < retries) {
          await sleep(350 * Math.pow(2, attempt));
          continue;
        }
        throw new UpstreamError(`Upstream ${res.status} for ${new URL(url).pathname}`, res.status, text.slice(0, 400));
      }
      try {
        return JSON.parse(text) as T;
      } catch {
        throw new UpstreamError(`Invalid JSON from ${new URL(url).pathname}`, 502, text.slice(0, 200));
      }
    } catch (err) {
      lastErr = err;
      const isAbort = err instanceof Error && err.name === 'AbortError';
      const isHttp = err instanceof UpstreamError && !(err.status === 429 || err.status >= 500);
      if (isHttp) throw err;
      if (attempt < retries) {
        await sleep((isAbort ? 250 : 400) * Math.pow(2, attempt));
        continue;
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Upstream request failed');
}

export function withQuery(base: string, params: Record<string, string | number | boolean | undefined>): string {
  const url = new URL(base);
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === '') continue;
    url.searchParams.set(k, String(v));
  }
  return url.toString();
}
