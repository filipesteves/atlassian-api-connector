import type { AtlassianClient } from "./client.js";
import { concatAdf, toAdf, type AdfDoc, type JiraFormat } from "./content.js";

const enc = encodeURIComponent;

export type BodyMode = "replace" | "append" | "prepend";

export interface CreateIssueInput {
  projectKey: string;
  issueType: string;
  summary: string;
  description?: string;
  descriptionFormat?: JiraFormat;
  parentKey?: string;
  labels?: string[];
  priority?: string;
  assigneeAccountId?: string;
  extraFields?: Record<string, unknown>;
}

export async function createIssue(client: AtlassianClient, input: CreateIssueInput) {
  const fields: Record<string, unknown> = {
    project: { key: input.projectKey },
    issuetype: { name: input.issueType },
    summary: input.summary,
  };
  if (input.description !== undefined)
    fields.description = toAdf(input.description, input.descriptionFormat ?? "markdown");
  if (input.parentKey) fields.parent = { key: input.parentKey };
  if (input.labels) fields.labels = input.labels;
  if (input.priority) fields.priority = { name: input.priority };
  if (input.assigneeAccountId) fields.assignee = { accountId: input.assigneeAccountId };
  Object.assign(fields, input.extraFields ?? {});

  const res = await client.post<{ id: string; key: string }>("/rest/api/3/issue", { fields });
  return {
    key: res.key,
    id: res.id,
    url: `${client.config.siteUrl}/browse/${res.key}`,
  };
}

export interface EditIssueInput {
  issueKey: string;
  summary?: string;
  description?: string;
  descriptionFormat?: JiraFormat;
  descriptionMode?: BodyMode;
  labels?: string[];
  addLabels?: string[];
  removeLabels?: string[];
  priority?: string;
  assigneeAccountId?: string | null;
  parentKey?: string;
  extraFields?: Record<string, unknown>;
}

export async function editIssue(client: AtlassianClient, input: EditIssueInput) {
  if (input.labels && (input.addLabels?.length || input.removeLabels?.length)) {
    throw new Error("Use either `labels` (replace all) or `addLabels`/`removeLabels`, not both.");
  }
  const fields: Record<string, unknown> = {};
  const update: Record<string, unknown[]> = {};

  if (input.summary !== undefined) fields.summary = input.summary;
  if (input.description !== undefined) {
    const incoming = toAdf(input.description, input.descriptionFormat ?? "markdown");
    const mode = input.descriptionMode ?? "replace";
    if (mode === "replace") {
      fields.description = incoming;
    } else {
      const current = await client.get<{ fields: { description: AdfDoc | null } }>(
        `/rest/api/3/issue/${enc(input.issueKey)}`,
        { fields: "description" },
      );
      const existing = current.fields.description;
      fields.description =
        mode === "append" ? concatAdf(existing, incoming) : concatAdf(incoming, existing);
    }
  }
  if (input.labels) fields.labels = input.labels;
  const labelOps = [
    ...(input.addLabels ?? []).map((l) => ({ add: l })),
    ...(input.removeLabels ?? []).map((l) => ({ remove: l })),
  ];
  if (labelOps.length) update.labels = labelOps;
  if (input.priority) fields.priority = { name: input.priority };
  if (input.assigneeAccountId !== undefined)
    fields.assignee = input.assigneeAccountId === null ? null : { accountId: input.assigneeAccountId };
  if (input.parentKey) fields.parent = { key: input.parentKey };
  Object.assign(fields, input.extraFields ?? {});

  const changed = [...Object.keys(fields), ...Object.keys(update)];
  if (!changed.length) throw new Error("Nothing to change: pass at least one field to edit.");

  const body: Record<string, unknown> = {};
  if (Object.keys(fields).length) body.fields = fields;
  if (Object.keys(update).length) body.update = update;
  await client.put(`/rest/api/3/issue/${enc(input.issueKey)}`, body);
  return {
    key: input.issueKey,
    url: `${client.config.siteUrl}/browse/${input.issueKey}`,
    changedFields: [...new Set(changed)],
  };
}

export async function addComment(
  client: AtlassianClient,
  input: { issueKey: string; body: string; format?: JiraFormat },
) {
  const res = await client.post<{ id: string }>(`/rest/api/3/issue/${enc(input.issueKey)}/comment`, {
    body: toAdf(input.body, input.format ?? "markdown"),
  });
  return {
    issueKey: input.issueKey,
    commentId: res.id,
    url: `${client.config.siteUrl}/browse/${input.issueKey}?focusedCommentId=${res.id}`,
  };
}

export async function editComment(
  client: AtlassianClient,
  input: { issueKey: string; commentId: string; body: string; format?: JiraFormat },
) {
  await client.put(
    `/rest/api/3/issue/${enc(input.issueKey)}/comment/${enc(input.commentId)}`,
    { body: toAdf(input.body, input.format ?? "markdown") },
  );
  return {
    issueKey: input.issueKey,
    commentId: input.commentId,
    url: `${client.config.siteUrl}/browse/${input.issueKey}?focusedCommentId=${input.commentId}`,
  };
}

/**
 * Links two issues so that Jira reads "<fromIssueKey> <link type's outward phrase> <toIssueKey>",
 * e.g. "PROJ-1 blocks PROJ-2" for type "Blocks". Done as an issue edit on fromIssueKey, where
 * `outwardIssue` is unambiguous; then re-reads the issue to report the link as Jira recorded it.
 */
export async function linkIssues(
  client: AtlassianClient,
  input: { fromIssueKey: string; linkType: string; toIssueKey: string },
) {
  await client.put(`/rest/api/3/issue/${enc(input.fromIssueKey)}`, {
    update: {
      issuelinks: [{ add: { type: { name: input.linkType }, outwardIssue: { key: input.toIssueKey } } }],
    },
  });

  const issue = await client.get<{ fields: { issuelinks?: any[] } }>(
    `/rest/api/3/issue/${enc(input.fromIssueKey)}`,
    { fields: "issuelinks" },
  );
  const recorded = (issue.fields.issuelinks ?? [])
    .filter((l) => l.outwardIssue?.key === input.toIssueKey || l.inwardIssue?.key === input.toIssueKey)
    .map((l) =>
      l.outwardIssue
        ? `${input.fromIssueKey} ${l.type?.outward} ${l.outwardIssue.key}`
        : `${input.fromIssueKey} ${l.type?.inward} ${l.inwardIssue.key}`,
    );
  return {
    fromIssueKey: input.fromIssueKey,
    toIssueKey: input.toIssueKey,
    linksBetweenTheseIssues: recorded,
    url: `${client.config.siteUrl}/browse/${input.fromIssueKey}`,
  };
}
