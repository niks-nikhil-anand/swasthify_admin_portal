export interface AuthApiErrorBody {
  code?: string;
  error?: string;
}

export function fetchWithTimeout(input: RequestInfo | URL, init?: RequestInit, timeoutMs?: number): Promise<Response>;
export function readAuthApiErrorBody(response: Response): Promise<AuthApiErrorBody>;
export function getAuthErrorMessage(status: number, code?: string): string;
export function parseRetryAfter(value: string | null, now?: number): number | null;
export function formatRetryDuration(totalSeconds: number): string;
