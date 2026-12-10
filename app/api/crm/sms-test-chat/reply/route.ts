import { getAuthenticatedUser } from "@/lib/auth";
import { parseBody, proxyConfig, relay, TIMEOUT_MS } from "@/lib/sms-test-proxy";

export const dynamic = "force-dynamic";

/**
 * SMS agent test chat (sandbox): forwards one reply request to the backend with the secret
 * X-SMS-Test-Key header (server env only). Nothing is texted or saved; the backend is stateless.
 * 401 signed out; 404 feature off (SMS_TEST_KEY unset); 400/413 bad body; 429 rate limit; 502/504 backend.
 * No message text is logged.
 */
export async function POST(request: Request) {
  if (!(await getAuthenticatedUser())) return Response.json({ detail: "Please sign in again." }, { status: 401 });
  const config = proxyConfig(process.env);
  if (!config) return Response.json({ detail: "The SMS test chat is turned off on the server." }, { status: 404 });

  const parsed = parseBody(await request.text());
  if (!parsed.ok) return Response.json({ detail: parsed.detail }, { status: parsed.status });

  let response: Response;
  try {
    response = await fetch(config.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-SMS-Test-Key": config.key },
      body: JSON.stringify(parsed.body),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    console.error("sms test chat: backend", timedOut ? "timed out" : "unreachable");
    return Response.json({ detail: timedOut ? "Elliot took too long to answer." : "The SMS agent server could not be reached." }, { status: timedOut ? 504 : 502 });
  }
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) console.error("sms test chat: backend status", response.status);
  const { status, body } = relay(response.status, data);
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
