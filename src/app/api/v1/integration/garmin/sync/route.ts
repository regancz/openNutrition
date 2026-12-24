// The refresh the person asks for. A first backfill is minutes of paced requests, so this waits a
// minute and then says the run is under way: the run itself goes on, untouched, and its outcome is
// on the link either way.
import { sync } from '@/modules/integration/garmin/sync'
import { withUser } from '@/server/api'
import { json, route } from '@/server/http'

/** How long a request waits for the run before it answers. */
const WAIT_MS = 60_000
/** What the wait answers with: a value no run can ever resolve to. */
const WAITED = Symbol('waited')

export const POST = route(async (req) => {
  const { db, user } = await withUser(req)
  const run = sync(db, user.id)
  let timer: ReturnType<typeof setTimeout> | undefined
  const minute = new Promise<typeof WAITED>((resolve) => {
    timer = setTimeout(() => resolve(WAITED), WAIT_MS)
  })
  try {
    // nothing here stops the run, and the race holds a handler on it: a failure that arrives after
    // the answer is not an unhandled rejection, it is already recorded on the link
    const result = await Promise.race([run, minute])
    if (result === WAITED) return json({ status: 'running' }, { status: 202 })
    return json(result)
  } finally {
    clearTimeout(timer)
  }
})
