// The training every surface reads, in one place: Garmin's activities while a Garmin account is
// linked, openGym's for the days Garmin has nothing for, and openGym's plan.
import { parseRange } from '@/modules/analytics/service'
import { syncIfStale as syncGarminIfStale } from '@/modules/integration/garmin/sync'
import { syncIfStale as syncOpenGymIfStale } from '@/modules/integration/opengym'
import { trainingView } from '@/modules/integration/training'
import { withUser } from '@/server/api'
import { json, route } from '@/server/http'

export const GET = route(async (req) => {
  const { db, user } = await withUser(req)
  const { from, to } = parseRange(new URL(req.url).searchParams)
  // neither sync is waited for: the page shows what is stored, and the run refreshes it for the next one
  void syncGarminIfStale(db, user.id).catch(() => {})
  void syncOpenGymIfStale(db, user.id).catch(() => {})
  return json(await trainingView(db, user.id, from, to))
})
