'use client'
// The linked Garmin account: the person signs in on Garmin's own page, pastes back the ticket that
// page hands out, and from then on keeps the link in step from here. Only what the status route
// answers is ever shown: never a session, a token or a ticket.
import { useState } from 'react'
import { useApp } from '@/components/AppProvider'
import { Row, Section, Segmented, errorText, toast } from '@/components/ui'
import { ApiError, api, invalidate, useApi } from '@/lib/client/api'
import { IS_LOCAL } from '@/lib/client/local'
import type { T } from '@/i18n'
// what GET /api/v1/integration/garmin answers; a type import, erased at compile time, so no server module reaches the client bundle
import type { GarminStatus } from '@/modules/integration/garmin/sync'

/** The refusals a person can do something about; anything else reads as the shared error text. */
export function refusal(e: unknown, t: T): string {
  if (e instanceof ApiError) {
    // a sync or a connect holds the account (garmin_sync_running), or it is being unlinked (garmin_sync_cancelled)
    if (e.status === 409) return t('gm.error.busy')
    if (e.code === 'garmin_region_unsupported') return t('gm.error.region')
    if (e.code === 'garmin_bad_ticket' || e.code === 'garmin_ticket_rejected') return t('gm.error.ticket')
    if (e.code === 'garmin_session_rejected' || e.code === 'garmin_reauth') return t('gm.error.session')
  }
  return errorText(e, t)
}

/** Everything that reads what Garmin wrote gets it again. */
const refresh = () => invalidate('/api/v1/integration/garmin', '/api/v1/body-weights', '/api/v1/analytics/', '/api/v1/integration/training')

export function GarminSection() {
  // the app on the phone alone has no server to keep a Garmin session: nothing to show, nothing to ask
  if (IS_LOCAL) return null
  return <GarminPanel />
}

function GarminPanel() {
  const { t, fmt } = useApp()
  const st = useApi<GarminStatus>('/api/v1/integration/garmin')
  const [region, setRegion] = useState<'intl' | 'cn'>('intl')
  const [ticket, setTicket] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const data = st.data
  const run = async (what: string, fn: () => Promise<void>) => {
    // one action at a time: a second tap on a row while a run is in flight does nothing
    if (busy !== null) return
    setBusy(what)
    try {
      await fn()
    } catch (e) {
      toast(refusal(e, t), true)
    } finally {
      setBusy(null)
      // a refused run leaves its reason on the link, so the rows below have to read it again
      refresh()
    }
  }
  return (
    // the notice is part of the section whether or not an account is linked: it says what this integration is
    <Section title={t('gm.title')} footer={<>{t('gm.footer')}<br />{t('gm.notice')}</>}>
      {!data ? (
        <div className="skeleton" style={{ height: 120 }} />
      ) : data.linked ? (
        <>
          <Row icon="heart" tint="var(--teal)" title={t('gm.linked', { name: data.remoteName ?? 'Garmin' })} />
          <Row
            icon="repeat"
            tint="var(--blue)"
            title={busy === 'sync' ? t('common.loading') : t('gm.syncNow')}
            subtitle={data.lastError ? <span className="miss">{data.lastError}</span> : data.lastSyncAt ? t('gm.lastSync', { when: `${fmt.date(data.lastSyncAt.slice(0, 10))} ${fmt.time(data.lastSyncAt)}` }) : undefined}
            onClick={() =>
              void run('sync', async () => {
                // a first backfill is minutes of paced requests: the route answers 202 and the run goes on by itself
                const r = await api<{ changed?: number; status?: string }>('/api/v1/integration/garmin/sync', { method: 'POST' })
                toast(r.status === 'running' ? t('gm.syncRunning') : t('gm.synced', { n: r.changed ?? 0 }))
              })
            }
          />
          {data.backfilling && <Row icon="clock" tint="var(--grey)" title={t('gm.backfilling')} />}
          {data.needsReauth && (
            // unlink only: everything Garmin imported stays, and the next connect carries on from the last sync instead of importing the history again
            <Row icon="warning" tint="var(--orange)" title={t('gm.reauth')} onClick={() => void run('reauth', async () => { await api('/api/v1/integration/garmin', { method: 'DELETE' }) })} />
          )}
          <Row
            title={<span className="text-[var(--red-t)]">{t('gm.disconnect')}</span>}
            onClick={() => {
              if (window.confirm(t('gm.disconnectConfirm'))) void run('off', async () => { await api('/api/v1/integration/garmin?removeImported=1', { method: 'DELETE' }) })
            }}
          />
        </>
      ) : (
        <div className="p-4">
          <p className="small muted mb-3">{t('gm.intro')}</p>
          <span className="lbl">{t('gm.region')}</span>
          <div className="mb-3">
            <Segmented value={region} onChange={setRegion} label={t('gm.region')} options={[{ value: 'intl', label: t('gm.region.intl') }, { value: 'cn', label: t('gm.region.cn') }]} />
          </div>
          {region === 'cn' ? (
            <p className="small muted">{t('gm.cn.unsupported')}</p>
          ) : (
            <>
              <a className="btn tinted" href={data.signInUrl} target="_blank" rel="noreferrer noopener">{t('gm.open')}</a>
              <ol className="og-steps small muted my-3">
                <li>{t('gm.step1')}</li>
                <li>{t('gm.step2')}</li>
                <li>{t('gm.step3')}</li>
              </ol>
              <label className="lbl" htmlFor="gm-ticket">{t('gm.paste')}</label>
              <input id="gm-ticket" className="field on2 mb-3" autoCapitalize="off" autoComplete="off" spellCheck={false} maxLength={4096} value={ticket} onChange={(e) => setTicket(e.target.value)} />
              {/* the route wants four characters once trimmed: less is not worth a request */}
              <button className="btn primary" disabled={busy !== null || ticket.trim().length < 4} onClick={() => void run('link', async () => { await api('/api/v1/integration/garmin', { body: { region, ticket } }); setTicket('') })}>
                {busy === 'link' ? t('common.loading') : t('gm.connect')}
              </button>
            </>
          )}
        </div>
      )}
    </Section>
  )
}
