'use client'
// Privacy notice. Operators fill in their details with PRIVACY_OPERATOR, PRIVACY_CONTACT and
// PRIVACY_BACKUP_RETENTION (see .env.example); nothing here needs editing.
import { useApi } from '@/lib/client/api'
import { PublicShell } from '../PublicShell'

export default function PrivacyPage() {
  const r = useApi<{
    sources: { id: string; name: string; live: boolean }[]
    operator?: { name: string | null; contact: string | null; backupRetention: string | null }
    ai: { provider: string; thirdParty: boolean }
  }>('/api/v1/sources')
  const live = r.data?.sources.filter((s) => s.live) ?? []
  const op = r.data?.operator
  return (
    <PublicShell title="Privacy">
      <article className="grid gap-4 text-[0.9375rem] leading-relaxed">
        <section><h2 className="font-semibold mb-1">Who runs this server</h2>
          <p>
            {op?.name ? <>This server is run by <b>{op.name}</b>{op.contact ? <>, reachable at <b>{op.contact}</b></> : null}. </> : r.data ? <>The person running this server has not added their name yet. Ask whoever sent you the link. </> : null}
            openNutrition is self-hosted software, so the operator, not the openNutrition project, looks after this instance and your data on it.
          </p>
        </section>
        <section><h2 className="font-semibold mb-1">What is stored</h2><p>Your account (email, name, password hash), your diary entries, recipes, saved meals, supplements and intakes, body weight, targets and settings. Meal photos are stored only if you choose a retention period in Settings; by default they are deleted right after analysis. Everything is stored in this server&apos;s database.</p></section>
        <section><h2 className="font-semibold mb-1">What leaves this server</h2>
          <ul className="list-disc ps-5">
            {live.map((s) => (
              <li key={s.id}>{s.name}: only the barcode or search words you look up, when you scan or press the online search button. No account data.</li>
            ))}
            {r.data && r.data.ai.provider !== 'none' && (
              <li>AI photo analysis ({r.data.ai.provider}): the meal photo you submit, resized and without metadata. {r.data.ai.thirdParty ? 'This provider runs outside this server; you must opt in in Settings first.' : 'The operator runs this provider on their own infrastructure.'}</li>
            )}
            {!live.length && r.data?.ai.provider === 'none' && <li>Nothing. No online sources are enabled.</li>}
          </ul>
        </section>
        <section><h2 className="font-semibold mb-1">Garmin</h2><p>If you connect a Garmin account in Settings, this server reads your weight, body composition, activities, sleep, HRV, stress and heart rate from Garmin and stores them in its database. Nothing from your diary or your account here is sent to Garmin, and you sign in on Garmin&apos;s own page, so your Garmin password never reaches this server. Disconnecting removes the link; &quot;remove what Garmin imported&quot; deletes the stored rows too, and weights you entered by hand stay.</p></section>
        <section><h2 className="font-semibold mb-1">No tracking</h2><p>No advertising, no analytics, no tracking pixels and no telemetry. Product images from Open Food Facts load from their servers when shown.</p></section>
        <section><h2 className="font-semibold mb-1">Your rights</h2><p>Export everything (JSON, or CSV for spreadsheets) and delete your account in Settings at any time. Deleting removes your data from the database. {op?.backupRetention ? <>Backups still hold it for up to {op.backupRetention}.</> : <>Backups the operator made may still hold it for a while; ask them how long.</>}</p></section>
        <section><h2 className="font-semibold mb-1">Not medical advice</h2><p>openNutrition shows the data you enter and label data from public databases. Targets are set by you. Nothing in the app is medical or dietary advice.</p></section>
      </article>
    </PublicShell>
  )
}
