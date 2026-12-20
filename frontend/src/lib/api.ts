import type {
  EndpointCreate,
  EndpointCreatedResponse,
  EndpointResponse,
  EndpointUpdate,
  EventDetailResponse,
  EventListResponse,
  EventStatus,
  HealthResponse,
  ReplayResponse,
  SchemaPatchApproveRequest,
  SchemaPatchApproveResponse,
  SchemaPatchDetailResponse,
  SchemaPatchListResponse,
  SchemaPatchPreviewRequest,
  SchemaPatchPreviewResponse,
  SchemaPatchStatus,
  StatsResponse,
} from "../types/api";

const ADMIN_API_KEY_STORAGE_KEY = "hookguard_admin_api_key";

type UnauthorizedHandler = (detail: string) => void;
let onUnauthorized: UnauthorizedHandler | null = null;

export function getAdminApiKey(): string {
  try {
    return window.sessionStorage.getItem(ADMIN_API_KEY_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

export function setAdminApiKey(key: string): void {
  try {
    const trimmed = key.trim();
    if (trimmed) {
      window.sessionStorage.setItem(ADMIN_API_KEY_STORAGE_KEY, trimmed);
    } else {
      window.sessionStorage.removeItem(ADMIN_API_KEY_STORAGE_KEY);
    }
  } catch {
    /* ignore storage restrictions */
  }
}

export function setUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  onUnauthorized = handler;
}

export class ApiError extends Error {
  status: number;
  detail: string;

  constructor(status: number, detail: string) {
    super(detail);
    this.name = "ApiError";
    this.status = status;
    this.detail = detail;
  }
}

interface FastApiValidationIssue {
  loc?: Array<string | number>;
  msg?: string;
}

export function formatApiErrorDetail(payload: unknown, fallback: string): string {
  if (typeof payload === "string" && payload.trim()) {
    return payload.trim();
  }
  if (payload && typeof payload === "object" && "detail" in payload) {
    const detail = (payload as { detail: unknown }).detail;
    if (typeof detail === "string" && detail.trim()) {
      return detail;
    }
    if (Array.isArray(detail)) {
      const formatted = detail
        .map((item) => {
          if (typeof item === "string") return item;
          if (item && typeof item === "object") {
            const issue = item as FastApiValidationIssue;
            const loc = Array.isArray(issue.loc)
              ? issue.loc.filter((part) => part !== "body").join(".")
              : "";
            const msg = typeof issue.msg === "string" ? issue.msg : JSON.stringify(item);
            return loc ? `${loc}: ${msg}` : msg;
          }
          return String(item);
        })
        .filter(Boolean);
      if (formatted.length > 0) {
        return formatted.join("; ");
      }
    }
    if (detail && typeof detail === "object") {
      try {
        return JSON.stringify(detail);
      } catch {
        return fallback;
      }
    }
  }
  return fallback;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const apiKey = url.startsWith("/api/") ? getAdminApiKey() : "";
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: {
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...(apiKey ? { "X-API-Key": apiKey } : {}),
        ...(init?.headers ?? {}),
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Network request failed.";
    throw new ApiError(0, `Network error: ${msg}`);
  }

  const contentType = response.headers.get("content-type") ?? "";
  const isJson = contentType.includes("application/json");
  let body: unknown = null;
  if (response.status !== 204) {
    try {
      body = isJson ? await response.json() : await response.text();
    } catch {
      body = null;
    }
  }

  if (!response.ok) {
    const fallback = response.statusText || `HTTP ${response.status} error`;
    const detail = formatApiErrorDetail(body, fallback);
    if (response.status === 401 && url.startsWith("/api/")) {
      onUnauthorized?.(detail);
    }
    throw new ApiError(response.status, detail);
  }

  return body as T;
}

export function getErrorMessage(err: unknown): { status: number | null; message: string } {
  if (err instanceof ApiError) {
    return { status: err.status || null, message: err.detail };
  }
  if (err instanceof Error) {
    return { status: null, message: err.message };
  }
  return { status: null, message: "An unexpected error occurred." };
}

export const api = {
  async getHealth(): Promise<HealthResponse> {
    const response = await fetch("/health");
    const body = (await response.json()) as HealthResponse;
    return body;
  },

  getStats(): Promise<StatsResponse> {
    return requestJson<StatsResponse>("/api/stats");
  },

  listEndpoints(): Promise<EndpointResponse[]> {
    return requestJson<EndpointResponse[]>("/api/endpoints");
  },

  createEndpoint(data: EndpointCreate): Promise<EndpointCreatedResponse> {
    return requestJson<EndpointCreatedResponse>("/api/endpoints", {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  updateEndpoint(endpointId: string, data: EndpointUpdate): Promise<EndpointResponse> {
    return requestJson<EndpointResponse>(`/api/endpoints/${endpointId}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    });
  },

  listEvents(params: {
    endpoint_id?: string;
    status?: EventStatus;
    schema_patch_id?: string;
    limit?: number;
    offset?: number;
  }): Promise<EventListResponse> {
    const qs = new URLSearchParams();
    if (params.endpoint_id) qs.set("endpoint_id", params.endpoint_id);
    if (params.status) qs.set("status", params.status);
    if (params.schema_patch_id) qs.set("schema_patch_id", params.schema_patch_id);
    if (params.limit !== undefined) qs.set("limit", String(params.limit));
    if (params.offset !== undefined) qs.set("offset", String(params.offset));
    const query = qs.toString();
    return requestJson<EventListResponse>(`/api/events${query ? `?${query}` : ""}`);
  },

  getEvent(eventId: string): Promise<EventDetailResponse> {
    return requestJson<EventDetailResponse>(`/api/events/${eventId}`);
  },

  replayEvent(eventId: string): Promise<ReplayResponse> {
    return requestJson<ReplayResponse>(`/api/events/${eventId}/replay`, {
      method: "POST",
    });
  },

  listSchemaPatches(params: {
    endpoint_id?: string;
    status?: SchemaPatchStatus;
    limit?: number;
    offset?: number;
  }): Promise<SchemaPatchListResponse> {
    const qs = new URLSearchParams();
    if (params.endpoint_id) qs.set("endpoint_id", params.endpoint_id);
    if (params.status) qs.set("status", params.status);
    if (params.limit !== undefined) qs.set("limit", String(params.limit));
    if (params.offset !== undefined) qs.set("offset", String(params.offset));
    const query = qs.toString();
    return requestJson<SchemaPatchListResponse>(`/api/schema-patches${query ? `?${query}` : ""}`);
  },

  getSchemaPatch(patchId: string): Promise<SchemaPatchDetailResponse> {
    return requestJson<SchemaPatchDetailResponse>(`/api/schema-patches/${patchId}`);
  },

  previewSchemaPatch(
    patchId: string,
    body: SchemaPatchPreviewRequest,
  ): Promise<SchemaPatchPreviewResponse> {
    return requestJson<SchemaPatchPreviewResponse>(`/api/schema-patches/${patchId}/preview`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  approveSchemaPatch(
    patchId: string,
    body: SchemaPatchApproveRequest,
  ): Promise<SchemaPatchApproveResponse> {
    return requestJson<SchemaPatchApproveResponse>(`/api/schema-patches/${patchId}/approve`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  rejectSchemaPatch(patchId: string): Promise<SchemaPatchDetailResponse> {
    return requestJson<SchemaPatchDetailResponse>(`/api/schema-patches/${patchId}/reject`, {
      method: "POST",
    });
  },
};
