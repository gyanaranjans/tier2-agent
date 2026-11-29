import type { Context } from 'hono'
import * as v from 'valibot'

export async function parseBody<TSchema extends v.GenericSchema>(
  c: Context<any>,
  schema: TSchema,
): Promise<{ ok: true; data: v.InferOutput<TSchema> } | { ok: false; response: Response }> {
  let raw: unknown
  try {
    raw = await c.req.json()
  } catch {
    return { ok: false, response: c.json({ error: 'Send a JSON body.' }, 400) }
  }
  const result = v.safeParse(schema, raw)
  if (!result.success) {
    const issue = result.issues[0]
    const path = issue?.path?.map((p) => String(p.key)).join('.')
    return { ok: false, response: c.json({ error: path ? `${path}: ${issue!.message}` : issue?.message ?? 'Invalid request.' }, 400) }
  }
  return { ok: true, data: result.output }
}
