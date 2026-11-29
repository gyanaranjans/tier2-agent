/**
 * Slack request signing (v0). Ported from Tier2's routes/slack.ts.
 * HMAC-SHA256 over `v0:<timestamp>:<raw body>`, five-minute replay window,
 * verified with crypto.subtle.verify (constant time).
 */
export async function verifySlackSignature(
  body: string,
  signature: string | null | undefined,
  timestamp: string | null | undefined,
  signingSecret: string,
  nowSeconds = Date.now() / 1000,
): Promise<boolean> {
  if (!signature || !timestamp || !signingSecret) return false
  const ts = Number(timestamp)
  if (!Number.isFinite(ts) || Math.abs(nowSeconds - ts) > 300) return false
  if (!/^v0=[0-9a-f]{64}$/i.test(signature)) return false
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', encoder.encode(signingSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify'])
  const sig = new Uint8Array(signature.slice(3).match(/.{2}/g)!.map((b) => parseInt(b, 16)))
  return crypto.subtle.verify('HMAC', key, sig, encoder.encode(`v0:${timestamp}:${body}`))
}
