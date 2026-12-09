import { markdownToAdf } from "marklassian";

export type AdfDoc = { version: 1; type: "doc"; content: any[] };

/** Formats a caller may use for body text. */
export const JIRA_FORMATS = ["markdown", "adf"] as const;
export const CONFLUENCE_FORMATS = ["markdown", "adf", "storage", "wiki"] as const;
export type JiraFormat = (typeof JIRA_FORMATS)[number];
export type ConfluenceFormat = (typeof CONFLUENCE_FORMATS)[number];

export function parseAdf(value: string): AdfDoc {
  let doc: any;
  try {
    doc = JSON.parse(value);
  } catch (e) {
    throw new Error(`Body format is "adf" but the value is not valid JSON: ${(e as Error).message}`);
  }
  if (doc?.type !== "doc" || !Array.isArray(doc.content)) {
    throw new Error(`ADF body must be a JSON object with type "doc" and a content array`);
  }
  return { version: 1, ...doc };
}

/** Converts a body to an ADF document (Jira v3 accepts only ADF for rich-text fields). */
export function toAdf(value: string, format: JiraFormat): AdfDoc {
  return format === "adf" ? parseAdf(value) : (markdownToAdf(value) as AdfDoc);
}

/** Converts a body to a Confluence v2 `{representation, value}` body. */
export function toConfluenceBody(
  value: string,
  format: ConfluenceFormat,
): { representation: "atlas_doc_format" | "storage" | "wiki"; value: string } {
  switch (format) {
    case "markdown":
    case "adf":
      return { representation: "atlas_doc_format", value: JSON.stringify(toAdf(value, format)) };
    case "storage":
      return { representation: "storage", value };
    case "wiki":
      return { representation: "wiki", value };
  }
}

/** Joins two ADF documents (existing first) for append/prepend. */
export function concatAdf(first: AdfDoc | null | undefined, second: AdfDoc | null | undefined): AdfDoc {
  return {
    version: 1,
    type: "doc",
    content: [...(first?.content ?? []), ...(second?.content ?? [])],
  };
}
