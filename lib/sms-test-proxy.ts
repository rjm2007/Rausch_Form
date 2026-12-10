// Server side of the dashboard "SMS agent test" chat (sandbox). The route app/api/crm/sms-test-chat/reply
// checks the staff session, then forwards the body to the backend with the secret header. The browser
// never sees the key. Pure helpers (no Next imports) so node --test can run them.
//
// Server env (docker-compose dashboard service):
//   SMS_TEST_KEY          same value as the backend's SMS_TEST_KEY; unset/empty = feature off (404)
//   SMS_TEST_BACKEND_URL  backend base URL on the compose network, default http://api:8000

export const BACKEND_PATH = "/api/v1/sms/test-chat/reply";
export const DEFAULT_BACKEND_URL = "http://api:8000";
export const MAX_BODY_CHARS = 200_000; // the backend caps a chat at 40k characters; JSON escaping adds some
export const TIMEOUT_MS = 90_000;

export type ProxyEnv = { SMS_TEST_KEY?: string; SMS_TEST_BACKEND_URL?: string; [name: string]: string | undefined };

export function proxyConfig(env: ProxyEnv): { key: string; url: string } | null {
  const key = (env.SMS_TEST_KEY ?? "").trim();
  if (!key) return null;
  const base = (env.SMS_TEST_BACKEND_URL ?? "").trim() || DEFAULT_BACKEND_URL;
  if (!/^https?:\/\//i.test(base)) return null;
  return { key, url: base.replace(/\/+$/, "") + BACKEND_PATH };
}

/** The request body as a JSON object, or a plain-words reason it was refused. */
export function parseBody(raw: string): { ok: true; body: Record<string, unknown> } | { ok: false; status: number; detail: string } {
  if (raw.length > MAX_BODY_CHARS) return { ok: false, status: 413, detail: "This chat is too long to send. Reset it or start a new chat." };
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return { ok: false, status: 400, detail: "The test chat request was not valid." }; }
  if (!data || typeof data !== "object" || Array.isArray(data)) return { ok: false, status: 400, detail: "The test chat request was not valid." };
  const record = data as Record<string, unknown>;
  if (!record.scenario || typeof record.scenario !== "object" || !Array.isArray(record.new_texts) || !Array.isArray(record.history)) {
    return { ok: false, status: 400, detail: "The test chat request was not valid." };
  }
  return { ok: true, body: record };
}

/** Status + body the browser gets for a backend answer. Backend 404 = feature off there too. */
export function relay(status: number, data: unknown): { status: number; body: unknown } {
  if (status >= 200 && status < 300) return { status: 200, body: data };
  const detail = data && typeof data === "object" && typeof (data as { detail?: unknown }).detail === "string"
    ? (data as { detail: string }).detail : undefined;
  if (status === 404) return { status: 404, body: { detail: "The SMS test chat is turned off on the server." } };
  if (status === 401 || status === 403) return { status: 502, body: { detail: "The dashboard and the SMS agent server keys do not match." } };
  if (status === 429 || status === 400 || status === 413 || status === 422) return { status, body: { detail: detail ?? "The SMS agent refused this request." } };
  if (status === 503) return { status: 503, body: { detail: detail ?? "The AI key (OPENAI_API_KEY) is not set on the server." } };
  return { status: 502, body: { detail: detail ?? "The SMS agent server had a problem answering." } };
}
