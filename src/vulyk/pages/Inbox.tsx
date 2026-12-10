import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { AnimatePresence, motion } from 'motion/react'
import { supabase } from '../lib/supabase'
import { ApiError, inboxRefresh, inboxReply } from '../lib/api'
import { useI18n } from '../i18n'
import { useStore } from '../lib/store'
import type { Account, InboxItem, InboxThreadState } from '../lib/types'
import { I, Plat } from '../components/Icons'
import { Segmented, initials, useConfirm, useToast } from '../components/ui'
import { usePin } from '../components/Pin'
import { errText } from '../components/Shell'

type Thread = {
  key: string
  account: Account | undefined
  accountId: string
  threadKey: string
  kind: InboxItem['kind']
  items: InboxItem[]
  last: InboxItem
  unread: number
  done: boolean
}
type KindFilter = 'all' | 'comment' | 'dm'
type StateFilter = 'open' | 'unread' | 'done'

const LIMIT = 2000

export default function Inbox() {
  const i18n = useI18n()
  const { t, fill, rel, compact } = i18n
  const store = useStore()
  const toast = useToast()
  const nav = useNavigate()
  const [params, setParams] = useSearchParams()
  const [items, setItems] = useState<InboxItem[] | null>(null)
  const [states, setStates] = useState<InboxThreadState[]>([])
  const [kind, setKind] = useState<KindFilter>('all')
  const [state, setState] = useState<StateFilter>('open')
  const [platform, setPlatform] = useState<string>('')
  const [accountId, setAccountId] = useState<string>('')
  const [q, setQ] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const selected = params.get('t')

  const load = useCallback(async () => {
    const [{ data: it }, { data: st }] = await Promise.all([
      supabase.from('inbox_items').select('*').eq('deleted', false).order('created_at', { ascending: false }).limit(LIMIT),
      supabase.from('inbox_threads').select('*'),
    ])
    setItems((it ?? []) as InboxItem[])
    setStates((st ?? []) as InboxThreadState[])
  }, [])

  useEffect(() => { load() }, [load])

  // живые обновления: вебхук или опрос записали новое — перечитываем (с паузой, чтобы не дёргать базу пачкой)
  useEffect(() => {
    let tm: ReturnType<typeof setTimeout> | undefined
    const bump = () => { clearTimeout(tm); tm = setTimeout(load, 350) }
    const ch = supabase.channel('vulyk-inbox-page')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'inbox_items' }, bump)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'inbox_threads' }, bump)
      .subscribe()
    const id = setInterval(() => !document.hidden && load(), 90_000)
    return () => { clearTimeout(tm); clearInterval(id); supabase.removeChannel(ch) }
  }, [load])

  const threads = useMemo<Thread[]>(() => {
    if (!items) return []
    const doneMap = new Map(states.map((s) => [`${s.account_id}|${s.thread_key}`, s]))
    const map = new Map<string, InboxItem[]>()
    for (const it of items) {
      const k = `${it.account_id}|${it.thread_key}`
      if (!map.has(k)) map.set(k, [])
      map.get(k)!.push(it)
    }
    const list: Thread[] = []
    for (const [key, arr] of map) {
      arr.sort((a, b) => a.created_at.localeCompare(b.created_at))
      const last = arr[arr.length - 1]
      list.push({
        key, accountId: last.account_id, threadKey: last.thread_key, kind: last.kind, items: arr, last,
        account: store.accountById.get(last.account_id),
        unread: arr.filter((x) => !x.from_me && !x.read_by.includes(store.me.id)).length,
        done: !!doneMap.get(key)?.done_at,
      })
    }
    return list.sort((a, b) => b.last.created_at.localeCompare(a.last.created_at))
  }, [items, states, store.accountById, store.me.id])

  const visible = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return threads.filter((th) => {
      if (kind === 'comment' && th.kind === 'dm') return false
      if (kind === 'dm' && th.kind !== 'dm') return false
      if (state === 'open' && th.done) return false
      if (state === 'done' && !th.done) return false
      if (state === 'unread' && !th.unread) return false
      if (platform && th.account?.platform !== platform) return false
      if (accountId && th.accountId !== accountId) return false
      if (needle) {
        const hay = (th.items.map((x) => `${x.author_name ?? ''} ${x.text ?? ''}`).join(' ') + ' ' + (th.last.post_text ?? '')).toLowerCase()
        if (!hay.includes(needle)) return false
      }
      return true
    })
  }, [threads, kind, state, platform, accountId, q])

  const current = threads.find((x) => x.key === selected) ?? null
  const counts = {
    open: threads.filter((x) => !x.done).length,
    unread: threads.filter((x) => x.unread).length,
    done: threads.filter((x) => x.done).length,
  }
  const metaAccounts = store.accounts.filter((a) => a.provider === 'meta')
  const platforms = [...new Set(metaAccounts.map((a) => a.platform))]

  function open(th: Thread) {
    const p = new URLSearchParams(params)
    p.set('t', th.key)
    setParams(p, { replace: !!selected })
  }
  function closeThread() {
    const p = new URLSearchParams(params)
    p.delete('t')
    setParams(p)
  }

  async function refresh() {
    setRefreshing(true)
    try {
      const r = await inboxRefresh()
      await load()
      toast(r.skipped ? t.inbox.refreshedRecently : t.inbox.refreshed)
    } catch (e) { toast(errText(e, i18n), 'err') }
    setRefreshing(false)
  }

  if (!metaAccounts.length && items && !items.length) {
    return (
      <div className="card">
        <div className="empty">
          <span className="kpi-ico" style={{ width: 52, height: 52, borderRadius: 16 }}><I.inbox style={{ width: 24, height: 24 }} /></span>
          <b>{t.inbox.emptyTitle}</b>
          <p>{t.inbox.emptyText}</p>
          <button className="btn btn-dark" onClick={() => nav('/settings?tab=accounts')}><I.link />{t.inbox.connectMeta}</button>
        </div>
      </div>
    )
  }

  return (
    <div className="inbox-page">
      <div className="page-head">
        <div>
          <h1>{t.inbox.title}</h1>
          <p>{store.settings.last_inbox_poll?.at ? fill(t.inbox.lastPoll, { time: rel(store.settings.last_inbox_poll.at) }) : t.inbox.subtitle}</p>
        </div>
        <div className="page-actions">
          <button className="btn btn-light" onClick={refresh} disabled={refreshing}>
            <motion.span animate={refreshing ? { rotate: 360 } : { rotate: 0 }} transition={refreshing ? { repeat: Infinity, duration: 0.9, ease: 'linear' } : {}} style={{ display: 'grid' }}><I.retry /></motion.span>{t.common.refresh}
          </button>
        </div>
      </div>

      <div className={`inbox${current ? ' has-thread' : ''}`}>
        {/* ───── Список диалогов ───── */}
        <div className="card inbox-list">
          <div className="inbox-filters">
            <div className="searchbox sunken-search">
              <I.search style={{ width: 15, height: 15 }} />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t.inbox.search} aria-label={t.inbox.search} />
            </div>
            <Segmented id="inbox-kind" value={kind} onChange={setKind} options={[
              { value: 'all', label: t.inbox.all },
              { value: 'comment', label: t.inbox.comments },
              { value: 'dm', label: t.inbox.messages },
            ]} />
            <div className="hstack" style={{ gap: 6 }}>
              {(['open', 'unread', 'done'] as StateFilter[]).map((s) => (
                <button key={s} className={`chip-toggle sm${state === s ? ' on' : ''}`} onClick={() => setState(s)}>
                  {t.inbox.state[s]}<span className="chip-count">{counts[s]}</span>
                </button>
              ))}
            </div>
            {(platforms.length > 1 || metaAccounts.length > 1) && (
              <div className="hstack" style={{ gap: 6, flexWrap: 'nowrap' }}>
                <select className="select sm" value={platform} onChange={(e) => { setPlatform(e.target.value); setAccountId('') }} aria-label={t.inbox.platform}>
                  <option value="">{t.inbox.allPlatforms}</option>
                  {platforms.map((p) => <option key={p} value={p}>{t.platform[p] ?? p}</option>)}
                </select>
                <select className="select sm" value={accountId} onChange={(e) => setAccountId(e.target.value)} aria-label={t.nav.accounts}>
                  <option value="">{t.inbox.allAccounts}</option>
                  {metaAccounts.filter((a) => !platform || a.platform === platform).map((a) => <option key={a.id} value={a.id}>{t.platform[a.platform]} · {a.display_name || a.handle}</option>)}
                </select>
              </div>
            )}
          </div>
          <div className="inbox-scroll">
            {items === null && <p className="muted" style={{ padding: 12 }}>{t.common.loading}</p>}
            {items && !visible.length && (
              <div className="empty" style={{ padding: '36px 12px' }}>
                <I.check style={{ width: 22, height: 22, color: 'var(--ink)' }} />
                <b>{state === 'done' ? t.inbox.noneDone : t.inbox.allClear}</b>
                <p>{t.inbox.allClearText}</p>
              </div>
            )}
            <AnimatePresence initial={false}>
              {visible.map((th) => (
                <motion.button key={th.key} layout="position" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}
                  className={`thread-row${th.key === selected ? ' active' : ''}${th.unread ? ' unread' : ''}`} onClick={() => open(th)}>
                  <ThreadAvatar th={th} />
                  <span className="thread-main">
                    <span className="thread-top">
                      <b className="ellipsis">{threadTitle(th, t)}</b>
                      <span className="thread-time">{rel(th.last.created_at)}</span>
                    </span>
                    <span className="thread-sub ellipsis">
                      {th.kind !== 'dm' && <span className="thread-kind">{th.kind === 'mention' ? t.inbox.mention : fill(t.inbox.nComments, { n: compact(th.items.filter((x) => !x.from_me).length) })} · </span>}
                      {th.last.from_me && <span className="muted">{t.inbox.you}: </span>}
                      {th.last.text || attachmentLabel(th.last, t)}
                    </span>
                    <span className="thread-acc">
                      <Plat platform={th.account?.platform ?? th.last.platform} />
                      <span className="ellipsis">{th.account?.display_name || th.account?.handle || '—'}</span>
                      {th.done && <span className="pill" style={{ height: 18, fontSize: 10.5 }}>{t.inbox.state.done}</span>}
                    </span>
                  </span>
                  {th.unread > 0 && <span className="badge">{th.unread}</span>}
                </motion.button>
              ))}
            </AnimatePresence>
          </div>
        </div>

        {/* ───── Диалог ───── */}
        <div className="card inbox-thread">
          {current ? <Conversation key={current.key} th={current} onBack={closeThread} reload={load} /> : (
            <div className="empty" style={{ margin: 'auto' }}>
              <span className="kpi-ico" style={{ width: 48, height: 48, borderRadius: 15 }}><I.inbox style={{ width: 22, height: 22 }} /></span>
              <b>{t.inbox.pick}</b>
              <p>{t.inbox.pickText}</p>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function threadTitle(th: Thread, t: ReturnType<typeof useI18n>['t']) {
  if (th.kind === 'dm') return th.items.find((x) => !x.from_me && x.author_name)?.author_name ?? t.inbox.unknownContact
  if (th.kind === 'mention') return t.inbox.mention
  const txt = th.items.find((x) => x.post_text)?.post_text
  return txt ? `«${txt.replace(/\s+/g, ' ').slice(0, 60)}»` : t.inbox.post
}

function attachmentLabel(it: InboxItem, t: ReturnType<typeof useI18n>['t']) {
  if (it.attachments?.length) return it.attachments[0].type === 'video' ? t.inbox.video : t.inbox.photo
  return '—'
}

function ThreadAvatar({ th }: { th: Thread }) {
  const other = th.items.find((x) => !x.from_me)
  if (th.kind === 'dm') return <Avatar name={other?.author_name ?? '?'} src={other?.author_avatar} />
  const thumb = th.items.find((x) => x.post_thumb)?.post_thumb
  return thumb ? <span className="thread-thumb"><img src={thumb} alt="" loading="lazy" referrerPolicy="no-referrer" /></span>
    : <span className="thread-thumb"><I.comment /></span>
}

function Avatar({ name, src, me }: { name: string; src?: string | null; me?: boolean }) {
  const [bad, setBad] = useState(false)
  return (
    <span className={`avatar sm${me ? ' me' : ''}`}>
      {src && !bad ? <img src={src} alt="" onError={() => setBad(true)} referrerPolicy="no-referrer" /> : initials(name || '?')}
    </span>
  )
}

/* ───────────── Диалог ───────────── */
function Conversation({ th, onBack, reload }: { th: Thread; onBack: () => void; reload: () => Promise<void> }) {
  const i18n = useI18n()
  const { t, fill, dateTime } = i18n
  const store = useStore()
  const toast = useToast()
  const pin = usePin()
  const confirm = useConfirm()
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [replyTo, setReplyTo] = useState<InboxItem | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const acc = th.account
  const isDm = th.kind === 'dm'
  const disconnected = !acc || acc.status === 'disconnected'
  const canReply = !disconnected && th.kind !== 'mention'
  const lastTheirs = [...th.items].reverse().find((x) => !x.from_me)
  const dmWindowClosed = isDm && lastTheirs && Date.now() - new Date(lastTheirs.created_at).getTime() > 24 * 3600e3

  // открыли — отмечаем прочитанным
  useEffect(() => {
    const ids = th.items.filter((x) => !x.from_me && !x.read_by.includes(store.me.id)).map((x) => x.id)
    if (ids.length) supabase.rpc('mark_inbox_read', { p_ids: ids }).then(() => store.reload(['inbox']))
  }, [th.items.length]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }, [th.items.length])

  // комментарии: ветки «верхний комментарий → ответы»
  const tree = useMemo(() => {
    if (isDm) return []
    const byExt = new Map(th.items.map((x) => [x.ext_id, x]))
    const rootOf = (x: InboxItem): InboxItem => {
      let cur = x
      for (let i = 0; i < 8 && cur.parent_ext_id && byExt.has(cur.parent_ext_id); i++) cur = byExt.get(cur.parent_ext_id)!
      return cur
    }
    const groups = new Map<string, { root: InboxItem; replies: InboxItem[] }>()
    for (const x of th.items) {
      const r = rootOf(x)
      if (!groups.has(r.ext_id)) groups.set(r.ext_id, { root: r, replies: [] })
      if (r !== x) groups.get(r.ext_id)!.replies.push(x)
    }
    return [...groups.values()].sort((a, b) => a.root.created_at.localeCompare(b.root.created_at))
  }, [th.items, isDm])

  async function send() {
    const body = text.trim()
    if (!body || sending) return
    const target = isDm ? lastTheirs ?? th.last : replyTo ?? th.items.filter((x) => !x.from_me).at(-1) ?? th.last
    setSending(true)
    try {
      await inboxReply(target.id, body)
      setText('')
      setReplyTo(null)
      await reload()
    } catch (e) {
      toast(errText(e, i18n), 'err')
    }
    setSending(false)
  }
  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send() }
  }
  async function moderate(it: InboxItem, op: 'hide' | 'unhide' | 'delete') {
    if (op === 'delete' && !(await confirm(t.inbox.deleteConfirm, { danger: true, ok: t.common.delete }))) return
    try {
      await pin('inbox_moderate', { item_id: it.id, op })
      toast(t.common.done)
      reload()
    } catch (e) { if (!(e instanceof ApiError && e.code === 'cancelled')) toast(errText(e, i18n), 'err') }
  }
  async function toggleDone() {
    const { error } = await supabase.rpc('set_inbox_done', { p_account: th.accountId, p_thread: th.threadKey, p_done: !th.done })
    if (error) return toast(errText(error, i18n), 'err')
    toast(th.done ? t.inbox.reopened : t.inbox.markedDone)
    reload()
  }
  function startReply(it: InboxItem) {
    setReplyTo(it)
    const name = it.author_name ? (th.account?.platform === 'facebook' ? '' : `@${it.author_name} `) : ''
    if (name && !text.startsWith(name)) setText(name + text)
    setTimeout(() => inputRef.current?.focus(), 30)
  }

  const permalink = isDm ? null : th.items.find((x) => x.post_permalink)?.post_permalink
  const postText = th.items.find((x) => x.post_text)?.post_text
  const thumb = th.items.find((x) => x.post_thumb)?.post_thumb
  const title = threadTitle(th, t)
  const appLink = isDm ? dmAppLink(acc) : null

  // обычная функция, не компонент: иначе при наборе текста сообщения пересоздаются и мигают
  const msg = (it: InboxItem, reply?: boolean) => {
    const sender = it.sent_by ? store.adminById.get(it.sent_by) : undefined
    return (
      <motion.div key={it.id} className={`cmt${reply ? ' reply' : ''}${it.from_me ? ' mine' : ''}${it.hidden ? ' hidden' : ''}`} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}>
        <Avatar name={it.from_me ? (acc?.display_name || acc?.handle || 'me') : (it.author_name ?? '?')} src={it.from_me ? acc?.avatar_url : it.author_avatar} me={it.from_me} />
        <div className="cmt-body">
          <div className="cmt-head">
            <b>{it.from_me ? (acc?.display_name || acc?.handle) : (it.author_name ?? t.inbox.unknownContact)}</b>
            {it.from_me && sender && <span className="muted small">{fill(t.inbox.sentBy, { name: sender.display_name || sender.email })}</span>}
            <span className="muted small" title={dateTime(it.created_at)}>{i18n.rel(it.created_at)}</span>
            {it.hidden && <span className="pill" style={{ height: 18, fontSize: 10.5 }}>{t.inbox.hiddenPill}</span>}
          </div>
          {it.text && <div className="cmt-text">{it.text}</div>}
          <Attachments it={it} />
          {!isDm && canReply && (
            <div className="cmt-actions">
              {!it.from_me && <button onClick={() => startReply(it)}><I.reply />{t.inbox.reply}</button>}
              {!it.from_me && <button onClick={() => moderate(it, it.hidden ? 'unhide' : 'hide')}><I.eye />{it.hidden ? t.inbox.unhide : t.inbox.hide}</button>}
              {(it.from_me || acc?.platform !== 'threads') && <button className="danger" onClick={() => moderate(it, 'delete')}><I.trash />{t.common.delete}</button>}
              {it.permalink && <a href={it.permalink} target="_blank" rel="noreferrer noopener"><I.external />{t.common.open}</a>}
            </div>
          )}
        </div>
      </motion.div>
    )
  }

  return (
    <div className="conv">
      <div className="conv-head">
        <button className="icon-btn conv-back" onClick={onBack} aria-label={t.common.back}><I.left /></button>
        {isDm ? <Avatar name={title} src={th.items.find((x) => !x.from_me)?.author_avatar} /> : <Plat platform={acc?.platform ?? th.last.platform} />}
        <div style={{ minWidth: 0, flex: 1 }}>
          <b className="ellipsis" style={{ display: 'block' }}>{title}</b>
          <span className="muted small ellipsis" style={{ display: 'block' }}>
            {t.platform[acc?.platform ?? ''] ?? th.last.platform} · {acc?.display_name || acc?.handle || '—'} · {isDm ? t.inbox.dmKind : th.kind === 'mention' ? t.inbox.mention : t.inbox.commentsKind}
          </span>
        </div>
        <div className="hstack" style={{ gap: 6, flexWrap: 'nowrap' }}>
          {permalink && <a className="btn btn-ghost btn-sm" href={permalink} target="_blank" rel="noreferrer noopener"><I.external /><span className="hide-sm">{t.inbox.openPost}</span></a>}
          {appLink && <a className="btn btn-ghost btn-sm" href={appLink} target="_blank" rel="noreferrer noopener"><I.external /><span className="hide-sm">{t.inbox.openApp}</span></a>}
          <button className={`btn btn-sm ${th.done ? 'btn-light' : 'btn-dark'}`} onClick={toggleDone}><I.check />{th.done ? t.inbox.reopen : t.inbox.done}</button>
        </div>
      </div>

      <div className="conv-scroll" ref={scrollRef}>
        {!isDm && (postText || thumb) && (
          <div className="conv-post">
            {thumb && <img src={thumb} alt="" referrerPolicy="no-referrer" />}
            <div style={{ minWidth: 0 }}>
              <div className="muted small" style={{ marginBottom: 2 }}>{t.inbox.post}</div>
              <div className="conv-post-text">{postText || '—'}</div>
            </div>
          </div>
        )}
        {isDm ? (
          <div className="bubbles">
            {th.items.map((it, idx) => {
              const prev = th.items[idx - 1]
              const gap = !prev || new Date(it.created_at).getTime() - new Date(prev.created_at).getTime() > 3600e3
              return (
                <div key={it.id}>
                  {gap && <div className="bubble-day">{dateTime(it.created_at)}</div>}
                  <motion.div className={`bubble${it.from_me ? ' mine' : ''}`} initial={{ opacity: 0, y: 6, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} title={dateTime(it.created_at)}>
                    {it.text && <span>{it.text}</span>}
                    <Attachments it={it} />
                  </motion.div>
                </div>
              )
            })}
          </div>
        ) : (
          <div className="cmts">
            {tree.map(({ root, replies }) => (
              <div key={root.id} className="cmt-group">
                {msg(root)}
                {replies.map((r) => msg(r, true))}
              </div>
            ))}
          </div>
        )}
      </div>

      {canReply ? (
        <div className="composer">
          {dmWindowClosed && <div className="warn-line" style={{ marginBottom: 8 }}><I.info />{t.inbox.windowClosed}</div>}
          {isDm && acc?.platform === 'threads' && <div className="warn-line" style={{ marginBottom: 8 }}><I.info />{t.inbox.threadsNoDm}</div>}
          <AnimatePresence>{replyTo && !isDm && (
            <motion.div className="reply-chip" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}>
              <I.reply /><span className="ellipsis">{fill(t.inbox.replyingTo, { name: replyTo.author_name ?? '—' })}: {replyTo.text}</span>
              <button className="icon-btn" style={{ width: 22, height: 22 }} onClick={() => setReplyTo(null)} aria-label={t.common.cancel}><I.x style={{ width: 13, height: 13 }} /></button>
            </motion.div>
          )}</AnimatePresence>
          <div className="composer-row">
            <textarea ref={inputRef} className="textarea" rows={1} value={text} maxLength={2000}
              placeholder={isDm ? t.inbox.writeMessage : t.inbox.writeReply}
              onChange={(e) => setText(e.target.value)} onKeyDown={onKey} disabled={sending} />
            <button className="btn btn-dark composer-send" onClick={send} disabled={!text.trim() || sending} aria-label={t.inbox.send}>
              {sending ? <motion.span animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 0.8, ease: 'linear' }} style={{ display: 'grid' }}><I.retry /></motion.span> : <I.send />}
            </button>
          </div>
          <div className="muted small" style={{ marginTop: 6 }}>{t.inbox.enterHint}</div>
        </div>
      ) : (
        <div className="composer"><div className="warn-line"><I.info />{disconnected ? t.inbox.disconnected : t.inbox.mentionNoReply}</div></div>
      )}
    </div>
  )
}

function Attachments({ it }: { it: InboxItem }) {
  const list = (it.attachments ?? []).filter((a) => a.url)
  if (!list.length) return null
  return (
    <div className="atts">
      {list.map((a, i) => a.type === 'video'
        ? <video key={i} src={a.url!} controls preload="metadata" playsInline />
        : a.type === 'file' ? <a key={i} className="pill" href={a.url!} target="_blank" rel="noreferrer noopener"><I.file />{a.name ?? 'file'}</a>
        : <a key={i} href={a.url!} target="_blank" rel="noreferrer noopener"><img src={a.url!} alt="" loading="lazy" referrerPolicy="no-referrer" /></a>)}
    </div>
  )
}

function dmAppLink(acc: Account | undefined) {
  if (!acc) return null
  if (acc.platform === 'instagram') return 'https://www.instagram.com/direct/inbox/'
  if (acc.platform === 'facebook') return `https://business.facebook.com/latest/inbox/all?asset_id=${encodeURIComponent(acc.escendo_id)}`
  return null
}
