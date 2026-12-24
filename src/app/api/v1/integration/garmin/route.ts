// The linked Garmin account: what it is, linking it from the ticket the user brings back, unlinking it.
import { connect, connectSchema, disconnect, status } from '@/modules/integration/garmin/sync'
import { withUser } from '@/server/api'
import { body, json, route } from '@/server/http'

/** The account as it stands. Never carries a session, a token or a ticket. */
export const GET = route(async (req) => {
  const { db, user } = await withUser(req)
  return json(await status(db, user.id))
})

/** Link an account from a pasted ticket. A refusal (the region, the ticket, a run already under way) is answered as it is. */
export const POST = route(async (req) => {
  const { db, user } = await withUser(req)
  const input = await body(req, connectSchema)
  return json(await connect(db, user.id, input))
})

/** Unlink the account; with `removeImported=1` everything Garmin put here goes with it. */
export const DELETE = route(async (req) => {
  const { db, user } = await withUser(req)
  await disconnect(db, user.id, new URL(req.url).searchParams.get('removeImported') === '1')
  return json({ ok: true })
})
