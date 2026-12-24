// Server start-up hook (Next.js): runs the reminder loops in the Node server (water every five
// minutes, supplement doses every minute). Only users who turned them on and have a device. Also
// runs Garmin's background sync, which is not a reminder and is not switched off with them.
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs' && process.env.NODE_ENV !== 'test') {
    const v = process.env.LOGIN_REQUIRED
    if (v !== undefined && v !== '' && !['1', 'true', 'yes', 'on'].includes(v.toLowerCase()))
      console.warn('LOGIN_REQUIRED=false: this server runs WITHOUT sign-in. Anyone who can reach it reads and changes the data. Keep it on your own network or VPN.')
    stopCleanly()
    await startGarminLoop()
  }
  if (process.env.NEXT_RUNTIME !== 'nodejs' || process.env.NODE_ENV === 'test' || process.env.REMINDERS === 'off') return
  const g = globalThis as unknown as { __onReminders?: boolean }
  if (g.__onReminders) return
  g.__onReminders = true
  const { getDb } = await import('./db')
  const { fastingTick, logReminderTick, proteinNudgeTick, supplementTick, weighInTick, waterTick, weeklyTick } = await import('./modules/push/service')
  const run = async () => {
    try {
      await waterTick(await getDb())
    } catch (e) {
      console.error('water reminders:', (e as Error).message)
    }
    try {
      await weeklyTick(await getDb())
    } catch (e) {
      console.error('weekly summary:', (e as Error).message)
    }
    try {
      await fastingTick(await getDb())
    } catch (e) {
      console.error('fasting:', (e as Error).message)
    }
    try {
      await logReminderTick(await getDb())
    } catch (e) {
      console.error('log reminder:', (e as Error).message)
    }
    try {
      await proteinNudgeTick(await getDb())
    } catch (e) {
      console.error('protein nudge:', (e as Error).message)
    }
    try {
      await weighInTick(await getDb())
    } catch (e) {
      console.error('weigh-in reminder:', (e as Error).message)
    }
  }
  // doses are due at a minute, so this one looks every minute (cheap: only opted-in users)
  const runSupp = async () => {
    try {
      await supplementTick(await getDb())
    } catch (e) {
      console.error('supplement reminders:', (e as Error).message)
    }
  }
  setTimeout(run, 30_000)
  setInterval(run, 5 * 60_000)
  setInterval(runSupp, 60_000)
}

// Garmin's background sync: every linked account is offered a sync, each in its own try/catch. It is
// not a reminder, so REMINDERS=off does not turn it off; it still runs in the Node server only, and
// never under NODE_ENV=test.
async function startGarminLoop() {
  const g = globalThis as unknown as { __onGarmin?: boolean }
  if (g.__onGarmin) return
  g.__onGarmin = true
  const { getDb } = await import('./db')
  const { garminTick } = await import('./modules/integration/garmin/sync')
  const runGarmin = async () => {
    try {
      await garminTick(await getDb())
    } catch (e) {
      console.error('garmin sync:', (e as Error).message)
    }
  }
  setTimeout(runGarmin, 30_000)
  setInterval(runGarmin, 6 * 60 * 60_000)
}

// `docker stop` sends SIGTERM. Node as PID 1 ignores it without a handler, so Docker waited 10 s and
// killed the server (exit 137), and outside Docker it ended with 143. Close the database (PGlite
// writes its files out) and leave with 0; a stuck close does not hold the shutdown up for long.
function stopCleanly() {
  const g = globalThis as unknown as { __onStop?: boolean }
  if (g.__onStop) return
  g.__onStop = true
  let stopping = false
  const stop = (sig: string) => {
    if (stopping) return
    stopping = true
    console.log(`${sig}: closing the database and stopping`)
    setTimeout(() => process.exit(0), 5_000).unref()
    import('./db')
      .then(({ closeDb }) => closeDb())
      .catch((e) => console.error('closing the database:', (e as Error).message))
      .finally(() => process.exit(0))
  }
  process.on('SIGTERM', () => stop('SIGTERM'))
  process.on('SIGINT', () => stop('SIGINT'))
}
