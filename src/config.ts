import { execFileSync } from "node:child_process";

export const KEYCHAIN_SERVICE = "atlassian-api-connector";

export interface Config {
  siteUrl: string; // e.g. https://your-site.atlassian.net (no trailing slash)
  email: string;
  apiToken: string;
}

function readKeychainToken(email: string): string | undefined {
  if (process.platform !== "darwin") return undefined;
  try {
    return execFileSync(
      "/usr/bin/security",
      ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", email, "-w"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
  } catch {
    return undefined;
  }
}

/**
 * Reads config from env vars. The API token comes from ATLASSIAN_API_TOKEN if set,
 * otherwise from the macOS Keychain (service "atlassian-api-connector", account = email).
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const rawSite = env.ATLASSIAN_SITE_URL?.trim();
  const email = env.ATLASSIAN_EMAIL?.trim();
  const missing: string[] = [];
  if (!rawSite) missing.push("ATLASSIAN_SITE_URL");
  if (!email) missing.push("ATLASSIAN_EMAIL");
  if (missing.length) {
    throw new Error(`Missing required environment variable(s): ${missing.join(", ")}`);
  }

  let siteUrl = rawSite!.replace(/\/+$/, "");
  if (!/^https?:\/\//.test(siteUrl)) siteUrl = `https://${siteUrl}`;

  const apiToken = env.ATLASSIAN_API_TOKEN?.trim() || readKeychainToken(email!);
  if (!apiToken) {
    throw new Error(
      `No API token found. Set ATLASSIAN_API_TOKEN, or store it in the macOS Keychain with:\n` +
        `  security add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${email} -w "$(pbpaste)"   (token copied to clipboard first)`,
    );
  }
  return { siteUrl, email: email!, apiToken };
}
