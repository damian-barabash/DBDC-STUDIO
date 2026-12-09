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
  accountById: Map<string, Account>
  adminById: Map<string, Profile>
  reload: (what?: ('groups' | 'accounts' | 'settings' | 'alerts' | 'admins' | 'me')[]) => Promise<void>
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

  const reload = useCallback(async (what?: ('groups' | 'accounts' | 'settings' | 'alerts' | 'admins' | 'me')[]) => {
    const all = !what
    const jobs: PromiseLike<unknown>[] = []
    if (all || what!.includes('groups')) jobs.push(supabase.from('groups').select('*').order('sort').then(({ data }) => setGroups(data ?? [])))
    if (all || what!.includes('accounts')) jobs.push(supabase.from('accounts').select('*').order('sort').then(({ data }) => setAccounts(data ?? [])))
    if (all || what!.includes('settings')) jobs.push(supabase.from('settings').select('key,value').then(({ data }) => setSettings(Object.fromEntries((data ?? []).map((r) => [r.key, r.value])))))
    if (all || what!.includes('alerts')) jobs.push(supabase.from('alerts').select('*').order('created_at', { ascending: false }).limit(40).then(({ data }) => setAlerts(data ?? [])))
    if (all || what!.includes('admins')) jobs.push(supabase.from('admins').select('*').order('created_at').then(({ data }) => setAdmins((data ?? []) as Profile[])))
    if (all || what!.includes('me')) jobs.push(supabase.from('profiles').select('id,email,display_name,lang,is_owner,must_change_password,created_at').eq('id', initialMe.id).single().then(({ data }) => data && setMe(data as Profile)))
    await Promise.all(jobs)
  }, [initialMe.id])

  useEffect(() => { reload() }, [reload])

  // Новые алерты и изменения аккаунтов подтягиваем раз в минуту, пока вкладка открыта
  useEffect(() => {
    const id = setInterval(() => { if (!document.hidden) reload(['alerts', 'accounts', 'settings']) }, 60_000)
    return () => clearInterval(id)
  }, [reload])

  const value = useMemo<Store>(() => ({
    me, admins, groups, accounts, settings, alerts,
    visibleAccounts: accounts.filter((a) => !a.hidden),
    accountById: new Map(accounts.map((a) => [a.id, a])),
    adminById: new Map(admins.map((a) => [a.id, a])),
    reload, setGroups, setAccounts,
  }), [me, admins, groups, accounts, settings, alerts, reload])

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}
