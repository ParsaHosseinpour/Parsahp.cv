import type {
  AnyRawRoundInput,
  ApiCompleteResponse,
  ApiErrorResponse,
  ApiRoundStartResponse,
  ApiRoundSubmitResponse,
  ApiStateResponse,
  ApiTelemetryResponse,
  RoundIndex,
  WsServerMessage,
} from '../../shared/protocol';
import { getOrCreateClientId, saveClientId } from './storage';

export class ApiError extends Error {
  public readonly status: number;
  public readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

function buildHeaders(includeJson = false): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Calibrate-Client': getOrCreateClientId(),
  };
  if (includeJson) {
    headers['Content-Type'] = 'application/json';
  }
  return headers;
}

async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  const text = await res.text();
  let parsed: unknown = null;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }
  if (!res.ok) {
    const errBody = parsed as Partial<ApiErrorResponse> | null;
    throw new ApiError(
      errBody?.error || `Request failed (${res.status})`,
      res.status,
      errBody?.code
    );
  }
  return parsed as T;
}

export async function fetchDailyState(): Promise<{
  state: ApiStateResponse;
  rttMs: number;
}> {
  const t0 = performance.now();
  const res = await fetch('/api/state', {
    method: 'GET',
    headers: buildHeaders(false),
    cache: 'no-store',
  });
  const state = await parseJsonOrThrow<ApiStateResponse>(res);
  const rttMs = Math.max(1, Math.round(performance.now() - t0));
  if (state.clientId) {
    saveClientId(state.clientId);
  }
  return { state, rttMs };
}

export async function notifyRoundStart(
  roundIdx: RoundIndex,
  dateUTC?: string
): Promise<ApiRoundStartResponse | null> {
  try {
    const res = await fetch('/api/round/start', {
      method: 'POST',
      headers: buildHeaders(true),
      body: JSON.stringify({ roundIdx, dateUTC }),
    });
    return await parseJsonOrThrow<ApiRoundStartResponse>(res);
  } catch {
    return null;
  }
}

export async function submitDailyRound(
  roundIdx: RoundIndex,
  input: AnyRawRoundInput,
  dateUTC?: string
): Promise<{ result: ApiRoundSubmitResponse; rttMs: number }> {
  const t0 = performance.now();
  const res = await fetch('/api/round', {
    method: 'POST',
    headers: buildHeaders(true),
    body: JSON.stringify({ roundIdx, input, dateUTC }),
  });
  const result = await parseJsonOrThrow<ApiRoundSubmitResponse>(res);
  const rttMs = Math.max(1, Math.round(performance.now() - t0));
  return { result, rttMs };
}

export async function completeDailyRun(
  dateUTC?: string
): Promise<{ result: ApiCompleteResponse; rttMs: number }> {
  const t0 = performance.now();
  const res = await fetch('/api/complete', {
    method: 'POST',
    headers: buildHeaders(true),
    body: JSON.stringify({ dateUTC }),
  });
  const result = await parseJsonOrThrow<ApiCompleteResponse>(res);
  const rttMs = Math.max(1, Math.round(performance.now() - t0));
  return { result, rttMs };
}

export async function fetchTelemetry(): Promise<{
  telemetry: ApiTelemetryResponse;
  rttMs: number;
}> {
  const t0 = performance.now();
  const res = await fetch('/api/telemetry', {
    method: 'GET',
    headers: buildHeaders(false),
    cache: 'no-store',
  });
  const telemetry = await parseJsonOrThrow<ApiTelemetryResponse>(res);
  const rttMs = Math.max(1, Math.round(performance.now() - t0));
  return { telemetry, rttMs };
}

export interface CalibrateSocketCallbacks {
  onMessage: (msg: WsServerMessage) => void;
  onStatusChange?: (connected: boolean) => void;
}

export class CalibrateSocket {
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private attempt = 0;
  private destroyed = false;
  private readonly callbacks: CalibrateSocketCallbacks;
  private readonly handleOnline = (): void => {
    if (this.destroyed) return;
    this.attempt = 0;
    this.connect();
  };
  private readonly handleVisibility = (): void => {
    if (this.destroyed || typeof document === 'undefined') return;
    if (document.visibilityState === 'visible') {
      this.attempt = 0;
      this.connect();
    }
  };

  constructor(callbacks: CalibrateSocketCallbacks) {
    this.callbacks = callbacks;
    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.handleOnline);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.handleVisibility);
    }
  }

  public connect(): void {
    if (this.destroyed || typeof window === 'undefined') return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${window.location.host}/api/ws`;

    try {
      const ws = new WebSocket(url);
      this.ws = ws;

      ws.addEventListener('open', () => {
        if (this.destroyed) {
          ws.close();
          return;
        }
        this.attempt = 0;
        this.callbacks.onStatusChange?.(true);
      });

      ws.addEventListener('message', (event) => {
        if (this.destroyed || typeof event.data !== 'string') return;
        try {
          const parsed = JSON.parse(event.data) as WsServerMessage;
          if (parsed && typeof parsed.type === 'string') {
            this.callbacks.onMessage(parsed);
          }
        } catch {
          // Ignore malformed frame
        }
      });

      ws.addEventListener('close', () => {
        this.ws = null;
        this.callbacks.onStatusChange?.(false);
        this.scheduleReconnect();
      });

      ws.addEventListener('error', () => {
        // Close event handles reconnect cleanly
      });
    } catch {
      this.callbacks.onStatusChange?.(false);
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.destroyed || typeof window === 'undefined') return;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
    }
    const delayMs = Math.min(15_000, 1000 * Math.pow(2, Math.min(this.attempt, 4)));
    this.attempt += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delayMs);
  }

  public destroy(): void {
    this.destroyed = true;
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.handleOnline);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibility);
    }
    if (this.reconnectTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore close error
      }
      this.ws = null;
    }
  }
}
