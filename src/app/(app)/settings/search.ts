// What the search field on the settings root looks through: every page and the settings on it,
// by the words the person sees (in their language). A hit opens the page the setting is on.
import type { MessageKey } from '@/i18n'

export interface SettingsEntry {
  /** where a tap goes */
  href: string
  /** the setting's own words */
  key: MessageKey
  /** the page it is on, shown under it (absent for the page itself) */
  page?: MessageKey
  /** not in the app on the phone alone (accounts, servers), or only there */
  local?: 'never' | 'only'
  admin?: boolean
}

const page = (id: string, title: MessageKey, keys: (MessageKey | [MessageKey, Partial<SettingsEntry>])[]): SettingsEntry[] => [
  { href: `/settings/${id}`, key: title },
  ...keys.map((k) => (typeof k === 'string' ? { href: `/settings/${id}`, key: k, page: title } : { href: `/settings/${id}`, key: k[0], page: title, ...k[1] })),
]

export const SETTINGS_INDEX: SettingsEntry[] = [
  ...page('targets', 'settings.targets', ['settings.recalc', 'how.title', 'dayT.title', 'split.title', 'perKg.enable', 'settings.targetsHistory']),
  ...page('rings', 'rings.title', ['rings.add', 'rings.colour', 'rings.goal']),
  ...page('drinks', 'drinks.title', ['drinks.goal', 'drinks.reminders', 'fast.title']),
  ...page('meals', 'settings.meals', ['settings.addMeal']),
  { href: '/settings/plan', key: 'mplan.title', page: 'settings.meals' },
  { href: '/supplements', key: 'tab.supplements' },
  ...page('notifications', 'notif.title', ['notif.reminders', 'drinks.push.enable', 'supp.remind', 'push.log.setting', 'push.weigh.setting', 'push.protein.setting', 'push.week.setting', 'notif.quiet', 'notif.test']),
  ...page('general', 'settings.general', ['settings.language', 'offc.title', 'allergen.title', 'settings.units', 'settings.unitSystem', 'settings.energy', 'settings.dayStart']),
  ...page('look', 'look.title', ['settings.theme', 'look.accent', 'look.textSize', 'look.motion']),
  { href: '/settings/today', key: 'today.custom.title', page: 'look.title' },
  { href: '/settings/today', key: 'ovs.compact', page: 'today.custom.title' },
  { href: '/settings/today', key: 'ovs.tiles', page: 'today.custom.title' },
  { href: '/settings/today', key: 'ovs.more', page: 'today.custom.title' },
  { href: '/settings/today', key: 'today.custom.card.pmeals', page: 'today.custom.title' },
  { href: '/settings/stats', key: 'stats.custom.title', page: 'look.title' },
  ...page('photos', 'settings.ai', ['settings.aiProvider', 'settings.aiConsent', 'settings.retention', ['ai.setup', { admin: true }], ['ai.cost.title', { admin: true }], ['ai.cc.title', { admin: true, local: 'never' }]]),
  ...page('data', 'settings.data', ['settings.export', 'settings.privacy', 'settings.tokens', 'share.settingsTitle', 'pair.row', ['gm.title', { local: 'never' }], ['local.backupTitle', { local: 'only' }]]),
  ...page('import', 'import.title', []),
  ...page('account', 'settings.account', ['auth.displayName', ['settings.passkeys', { local: 'never' }], ['device.row', { local: 'never' }], ['settings.sessions', { local: 'never' }], ['settings.password', { local: 'never' }], 'settings.delete', ['settings.invites', { admin: true, local: 'never' }]]),
  { href: '/welcome?from=settings', key: 'settings.rerunSetup' },
  ...page('tutorials', 'tour.tutorials', ['tour.flow.tour', 'tour.flow.meal', 'tour.flow.recipe', 'tour.flow.supps']),
  { href: '/about', key: 'settings.about' },
]

/** Lower case, no accents, so "energie" finds "Énergie". */
export const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')

/**
 * The entries whose words (or whose page's words) contain every word of the query. Hits in the
 * setting's own words come before hits that only match the page it is on.
 */
export function searchSettings(q: string, t: (k: MessageKey) => string, opts: { local: boolean; admin: boolean }): SettingsEntry[] {
  const words = fold(q).split(/\s+/).filter(Boolean)
  if (!words.length) return []
  const own: SettingsEntry[] = []
  const viaPage: SettingsEntry[] = []
  for (const e of SETTINGS_INDEX) {
    if (e.admin && !opts.admin) continue
    if (e.local === 'never' && opts.local) continue
    if (e.local === 'only' && !opts.local) continue
    const title = fold(t(e.key))
    if (words.every((w) => title.includes(w))) own.push(e)
    else if (e.page && words.every((w) => (title + ' ' + fold(t(e.page!))).includes(w))) viaPage.push(e)
  }
  return [...own, ...viaPage].slice(0, 12)
}
