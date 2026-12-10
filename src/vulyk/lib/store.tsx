import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { supabase } from './supabase'
import type { Account, Alert, Group, Profile } from './types'

export interface Store {
  me: Profile
  admins: Profile[]
  groups: Group[]
  accounts: Account[]
  visibleAccounts: Account[]
  settings: Record<string, any>
  alerts: Alert[]
  /** непрочитанные сообщения и комментарии в инбоксе (для значка в меню) */
  inboxUnread: number
  hasMeta: boolean
  accountById: Map<string, Account>
  adminById: Map<string, Profile>
  reload: (what?: ('groups' | 'accounts' | 'settings' | 'alerts' | 'admins' | 'me' | 'inbox')[]) => Promise<void>
  setGroups: (g: Group[]) => void
  setAccounts: (a: Account[]) => void
}

const Ctx = createContext<Store | null>(null)
export const useStore = () => {
  const v = useContext(Ctx)
  if (!v) throw new Error('StoreProvider missing')
  return v
}

export function StoreProvider({ me: initialMe, children }: { me: Profile; children: ReactNode }) {
  const [me, setMe] = useState(initialMe)
  const [admins, setAdmins] = useState<Profile[]>([])
  const [groups, setGroups] = useState<Group[]>([])
  const [accounts, setAccounts] = useState<Account[]>([])
  const [settings, setSettings] = useState<Record<string, any>>({})
  const [alerts, setAlerts] = useState<Alert[]>([])
  const [inboxUnread, setInboxUnread] = useState(0)

  const reload = useCallback(async (what?: ('groups' | 'accounts' | 'settings' | 'alerts' | 'admins' | 'me' | 'inbox')[]) => {
    const all = !what
    const jobs: PromiseLike<unknown>[] = []
    if (all || what!.includes('groups')) jobs.push(supabase.from('groups').select('*').order('sort').then(({ data }) => setGroups(data ?? [])))
    if (all || what!.includes('accounts')) jobs.push(supabase.from('accounts').select('*').order('sort').then(({ data }) => setAccounts(data ?? [])))
    if (all || what!.includes('settings')) jobs.push(supabase.from('settings').select('key,value').then(({ data }) => setSettings(Object.fromEntries((data ?? []).map((r) => [r.key, r.value])))))
    if (all || what!.includes('alerts')) jobs.push(supabase.from('alerts').select('*').order('created_at', { ascending: false }).limit(40).then(({ data }) => setAlerts(data ?? [])))
    if (all || what!.includes('admins')) jobs.push(supabase.from('admins').select('*').order('created_at').then(({ data }) => setAdmins((data ?? []) as Profile[])))
    if (all || what!.includes('me')) jobs.push(supabase.from('profiles').select('id,email,display_name,lang,is_owner,must_change_password,created_at').eq('id', initialMe.id).single().then(({ data }) => data && setMe(data as Profile)))
    if (all || what!.includes('inbox')) jobs.push(supabase.from('inbox_items').select('id', { count: 'exact', head: true })
      .eq('from_me', false).eq('deleted', false).not('read_by', 'cs', `{${initialMe.id}}`).then(({ count }) => setInboxUnread(count ?? 0)))
    await Promise.all(jobs)
  }, [initialMe.id])

  useEffect(() => { reload() }, [reload])

  // Новые алерты и изменения аккаунтов подтягиваем раз в минуту, пока вкладка открыта
  useEffect(() => {
    const id = setInterval(() => { if (!document.hidden) reload(['alerts', 'accounts', 'settings', 'inbox']) }, 60_000)
    return () => clearInterval(id)
  }, [reload])

  // Инбокс — живые обновления: новый комментарий или сообщение сразу меняет счётчик
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined
    const ch = supabase.channel('vulyk-inbox-count')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'inbox_items' }, () => {
        clearTimeout(t)
        t = setTimeout(() => reload(['inbox']), 500)
      })
      .subscribe()
    return () => { clearTimeout(t); supabase.removeChannel(ch) }
  }, [reload])

  const value = useMemo<Store>(() => ({
    me, admins, groups, accounts, settings, alerts, inboxUnread,
    hasMeta: accounts.some((a) => a.provider === 'meta'),
    visibleAccounts: accounts.filter((a) => !a.hidden),
    accountById: new Map(accounts.map((a) => [a.id, a])),
    adminById: new Map(admins.map((a) => [a.id, a])),
    reload, setGroups, setAccounts,
  }), [me, admins, groups, accounts, settings, alerts, inboxUnread, reload])

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}
