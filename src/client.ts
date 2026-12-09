import type { Config } from "./config.js";

export class AtlassianApiError extends Error {
  constructor(
    readonly status: number,
    readonly method: string,
    readonly path: string,
    readonly body: string,
  ) {
    super(`${method} ${path} failed with HTTP ${status}: ${summarizeErrorBody(body)}`);
  }
}

/** Pulls the human-readable part out of Jira/Confluence error payloads. */
function summarizeErrorBody(body: string): string {
  try {
    const j = JSON.parse(body);
    const parts: string[] = [];
    if (Array.isArray(j.errorMessages)) parts.push(...j.errorMessages);
    if (j.errors && typeof j.errors === "object" && !Array.isArray(j.errors)) {
      for (const [k, v] of Object.entries(j.errors)) parts.push(`${k}: ${v}`);
    }
    if (Array.isArray(j.errors)) {
      for (const e of j.errors) parts.push(e.title ?? e.detail ?? e.message ?? JSON.stringify(e));
    }
    if (j.message) parts.push(j.message);
    if (parts.length) return parts.join("; ");
  } catch {
    /* not JSON */
  }
  return body.slice(0, 1000) || "(empty body)";
}

export class AtlassianClient {
  private readonly authHeader: string;

  constructor(readonly config: Config) {
    this.authHeader =
      "Basic " + Buffer.from(`${config.email}:${config.apiToken}`).toString("base64");
  }

  async request<T = any>(
    method: "GET" | "POST" | "PUT",
    path: string,
    body?: unknown,
    query?: Record<string, string | undefined>,
  ): Promise<T> {
    const url = new URL(this.config.siteUrl + path);
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v !== undefined) url.searchParams.set(k, v);
    }
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: this.authHeader,
        Accept: "application/json",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) throw new AtlassianApiError(res.status, method, path, text);
    return (text ? JSON.parse(text) : undefined) as T;
  }

  get<T = any>(path: string, query?: Record<string, string | undefined>) {
    return this.request<T>("GET", path, undefined, query);
  }
  post<T = any>(path: string, body: unknown) {
    return this.request<T>("POST", path, body);
  }
  put<T = any>(path: string, body: unknown) {
    return this.request<T>("PUT", path, body);
  }
}
