import type { AtlassianClient } from "./client.js";
import {
  concatAdf,
  parseAdf,
  toAdf,
  toConfluenceBody,
  type ConfluenceFormat,
} from "./content.js";
import type { BodyMode } from "./jira.js";

const enc = encodeURIComponent;
const V2 = "/wiki/api/v2";

export interface SpaceRef {
  spaceKey?: string;
  spaceId?: string;
}

export async function resolveSpaceId(client: AtlassianClient, ref: SpaceRef): Promise<string> {
  if (ref.spaceId) return ref.spaceId;
  if (!ref.spaceKey) throw new Error("Pass either spaceKey or spaceId.");
  const res = await client.get<{ results: { id: string }[] }>(`${V2}/spaces`, { keys: ref.spaceKey });
  const id = res.results?.[0]?.id;
  if (!id) throw new Error(`Confluence space with key "${ref.spaceKey}" not found (or no access).`);
  return id;
}

function webUrl(client: AtlassianClient, res: any, fallbackPath?: string): string | undefined {
  const webui: string | undefined = res?._links?.webui;
  const base: string = res?._links?.base ?? `${client.config.siteUrl}/wiki`;
  if (webui) return base + webui;
  return fallbackPath ? `${client.config.siteUrl}/wiki${fallbackPath}` : undefined;
}

// ---------- pages & blog posts (same shape in the v2 API) ----------

export type ContentKind = "pages" | "blogposts";

export interface CreateContentInput extends SpaceRef {
  title: string;
  body: string;
  format?: ConfluenceFormat;
  parentId?: string; // pages only
  status?: "current" | "draft";
}

export async function createContent(client: AtlassianClient, kind: ContentKind, input: CreateContentInput) {
  const spaceId = await resolveSpaceId(client, input);
  const payload: Record<string, unknown> = {
    spaceId,
    status: input.status ?? "current",
    title: input.title,
    body: toConfluenceBody(input.body, input.format ?? "markdown"),
  };
  if (kind === "pages" && input.parentId) payload.parentId = input.parentId;
  const res = await client.post<any>(`${V2}/${kind}`, payload);
  return {
    id: res.id,
    title: res.title,
    status: res.status,
    version: res.version?.number,
    url: webUrl(client, res, `/pages/viewpage.action?pageId=${res.id}`),
  };
}

export interface UpdateContentInput {
  id: string;
  title?: string;
  body?: string;
  format?: ConfluenceFormat;
  bodyMode?: BodyMode;
  status?: "current" | "draft";
  versionMessage?: string;
}

export async function updateContent(client: AtlassianClient, kind: ContentKind, input: UpdateContentInput) {
  if (input.title === undefined && input.body === undefined && input.status === undefined) {
    throw new Error("Nothing to change: pass title, body and/or status.");
  }
  const mode = input.bodyMode ?? "replace";
  const format = input.format ?? "markdown";
  if (input.body !== undefined && mode !== "replace" && format !== "markdown" && format !== "adf") {
    throw new Error(`bodyMode "${mode}" only works with format "markdown" or "adf".`);
  }

  // The v2 update requires title, status, body and the next version number, so read the current
  // state first. Without a new body we resend the existing storage body unchanged (lossless).
  const needAdf = input.body !== undefined && mode !== "replace";
  const needStorage = input.body === undefined;
  const current = await client.get<any>(`${V2}/${kind}/${enc(input.id)}`, {
    "body-format": needAdf ? "atlas_doc_format" : needStorage ? "storage" : undefined,
  });

  let body: { representation: string; value: string };
  if (input.body === undefined) {
    body = { representation: "storage", value: current.body?.storage?.value ?? "" };
  } else if (mode === "replace") {
    body = toConfluenceBody(input.body, format);
  } else {
    const existingRaw = current.body?.atlas_doc_format?.value;
    const existing = existingRaw ? parseAdf(existingRaw) : null;
    const incoming = toAdf(input.body, format as "markdown" | "adf");
    const merged = mode === "append" ? concatAdf(existing, incoming) : concatAdf(incoming, existing);
    body = { representation: "atlas_doc_format", value: JSON.stringify(merged) };
  }

  const nextVersion = (current.version?.number ?? 0) + 1;
  const res = await client.put<any>(`${V2}/${kind}/${enc(input.id)}`, {
    id: input.id,
    status: input.status ?? current.status ?? "current",
    title: input.title ?? current.title,
    body,
    version: { number: nextVersion, ...(input.versionMessage ? { message: input.versionMessage } : {}) },
  });
  return {
    id: res.id,
    title: res.title,
    status: res.status,
    version: res.version?.number,
    url: webUrl(client, res, `/pages/viewpage.action?pageId=${res.id}`),
  };
}

// ---------- folders & whiteboards (create only; the API cannot edit whiteboard contents) ----------

export async function createFolder(
  client: AtlassianClient,
  input: SpaceRef & { title: string; parentId?: string },
) {
  const spaceId = await resolveSpaceId(client, input);
  const res = await client.post<any>(`${V2}/folders`, {
    spaceId,
    title: input.title,
    ...(input.parentId ? { parentId: input.parentId } : {}),
  });
  return { id: res.id, title: res.title, url: webUrl(client, res) };
}

export async function createWhiteboard(
  client: AtlassianClient,
  input: SpaceRef & { title: string; parentId?: string; templateKey?: string; locale?: string },
) {
  const spaceId = await resolveSpaceId(client, input);
  const res = await client.post<any>(`${V2}/whiteboards`, {
    spaceId,
    title: input.title,
    ...(input.parentId ? { parentId: input.parentId } : {}),
    ...(input.templateKey ? { templateKey: input.templateKey } : {}),
    ...(input.locale ? { locale: input.locale } : {}),
  });
  return { id: res.id, title: res.title, url: webUrl(client, res) };
}

// ---------- footer comments ----------

export async function addFooterComment(
  client: AtlassianClient,
  input: { pageId?: string; blogPostId?: string; parentCommentId?: string; body: string; format?: ConfluenceFormat },
) {
  const targets = [input.pageId, input.blogPostId, input.parentCommentId].filter(Boolean);
  if (targets.length !== 1) {
    throw new Error("Pass exactly one of pageId, blogPostId or parentCommentId (to reply).");
  }
  const res = await client.post<any>(`${V2}/footer-comments`, {
    ...(input.pageId ? { pageId: input.pageId } : {}),
    ...(input.blogPostId ? { blogPostId: input.blogPostId } : {}),
    ...(input.parentCommentId ? { parentCommentId: input.parentCommentId } : {}),
    body: toConfluenceBody(input.body, input.format ?? "markdown"),
  });
  return { commentId: res.id, version: res.version?.number, url: webUrl(client, res) };
}

export async function editFooterComment(
  client: AtlassianClient,
  input: { commentId: string; body: string; format?: ConfluenceFormat },
) {
  const current = await client.get<any>(`${V2}/footer-comments/${enc(input.commentId)}`);
  const res = await client.put<any>(`${V2}/footer-comments/${enc(input.commentId)}`, {
    version: { number: (current.version?.number ?? 0) + 1 },
    body: toConfluenceBody(input.body, input.format ?? "markdown"),
  });
  return { commentId: res.id ?? input.commentId, version: res.version?.number, url: webUrl(client, res) };
}
