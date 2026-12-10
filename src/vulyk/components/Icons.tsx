import type { ReactNode, SVGProps } from 'react'

type P = SVGProps<SVGSVGElement>
const S = ({ children, ...p }: P & { children: ReactNode }) => (
  <svg className="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden {...p}>
    {children}
  </svg>
)

export const I = {
  home: (p: P) => <S {...p}><path d="M4 10.5 12 4l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5.5h-5V20H5a1 1 0 0 1-1-1z" /></S>,
  grid: (p: P) => <S {...p}><rect x="4" y="4" width="7" height="7" rx="1.6" /><rect x="13" y="4" width="7" height="7" rx="1.6" /><rect x="4" y="13" width="7" height="7" rx="1.6" /><rect x="13" y="13" width="7" height="7" rx="1.6" /></S>,
  stack: (p: P) => <S {...p}><path d="m12 4 8 4-8 4-8-4z" /><path d="m4 12 8 4 8-4" /><path d="m4 16 8 4 8-4" /></S>,
  calendar: (p: P) => <S {...p}><rect x="4" y="5" width="16" height="15" rx="2.5" /><path d="M8 3v4M16 3v4M4 10h16" /></S>,
  chart: (p: P) => <S {...p}><path d="M5 20V10M10 20V5M15 20v-7M20 20v-4" /></S>,
  file: (p: P) => <S {...p}><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M9 13h6M9 17h4" /></S>,
  log: (p: P) => <S {...p}><path d="M8 6h12M8 12h12M8 18h12" /><circle cx="4" cy="6" r=".6" fill="currentColor" /><circle cx="4" cy="12" r=".6" fill="currentColor" /><circle cx="4" cy="18" r=".6" fill="currentColor" /></S>,
  settings: (p: P) => <S {...p}><path d="M12 15.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4Z" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z" /></S>,
  plus: (p: P) => <S {...p}><path d="M12 5v14M5 12h14" /></S>,
  bell: (p: P) => <S {...p}><path d="M6 9a6 6 0 1 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9" /><path d="M10 20a2 2 0 0 0 4 0" /></S>,
  search: (p: P) => <S {...p}><circle cx="11" cy="11" r="6.5" /><path d="m20 20-3.8-3.8" /></S>,
  chevron: (p: P) => <S {...p}><path d="m9 6 6 6-6 6" /></S>,
  chevronDown: (p: P) => <S {...p}><path d="m6 9 6 6 6-6" /></S>,
  left: (p: P) => <S {...p}><path d="m15 6-6 6 6 6" /></S>,
  right: (p: P) => <S {...p}><path d="m9 6 6 6-6 6" /></S>,
  x: (p: P) => <S {...p}><path d="M6 6l12 12M18 6 6 18" /></S>,
  check: (p: P) => <S {...p}><path d="m5 12.5 4.5 4.5L19 7.5" /></S>,
  eye: (p: P) => <S {...p}><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" /><circle cx="12" cy="12" r="3" /></S>,
  heart: (p: P) => <S {...p}><path d="M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.3a4.3 4.3 0 0 1 7.5 2.5C19.5 15.4 12 20 12 20Z" /></S>,
  comment: (p: P) => <S {...p}><path d="M20 12a8 8 0 0 1-11.6 7.1L4 20l1-4.2A8 8 0 1 1 20 12Z" /></S>,
  share: (p: P) => <S {...p}><path d="M14 5h5v5M19 5l-8 8M18 14v4a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h4" /></S>,
  users: (p: P) => <S {...p}><circle cx="9" cy="8.5" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0" /><path d="M16 5.2a3.5 3.5 0 0 1 0 6.6M18.5 20a6.5 6.5 0 0 0-3-5.5" /></S>,
  sparkle: (p: P) => <S {...p}><path d="M12 3.5 13.8 9 19.5 10.8 13.8 12.6 12 18.5 10.2 12.6 4.5 10.8 10.2 9z" /><path d="M19 3v3M17.5 4.5h3" /></S>,
  upload: (p: P) => <S {...p}><path d="M12 16V4M7 9l5-5 5 5" /><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" /></S>,
  video: (p: P) => <S {...p}><rect x="3" y="6" width="13" height="12" rx="2.5" /><path d="m16 10 5-3v10l-5-3" /></S>,
  image: (p: P) => <S {...p}><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><circle cx="9" cy="10" r="1.8" /><path d="m20.5 16-5-5-9 8.5" /></S>,
  text: (p: P) => <S {...p}><path d="M5 6h14M5 12h14M5 18h9" /></S>,
  clock: (p: P) => <S {...p}><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></S>,
  trash: (p: P) => <S {...p}><path d="M4.5 7h15M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4.5h6V7" /></S>,
  retry: (p: P) => <S {...p}><path d="M20 11a8 8 0 1 0-2.3 5.7" /><path d="M20 4v7h-7" /></S>,
  link: (p: P) => <S {...p}><path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1" /><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1" /></S>,
  external: (p: P) => <S {...p}><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></S>,
  lock: (p: P) => <S {...p}><rect x="5" y="11" width="14" height="9.5" rx="2.5" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></S>,
  shield: (p: P) => <S {...p}><path d="M12 3.5 19 6v5.5c0 4.5-3 7.7-7 9-4-1.3-7-4.5-7-9V6z" /></S>,
  logout: (p: P) => <S {...p}><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 16l-4-4 4-4M6 12h10" /></S>,
  menu: (p: P) => <S {...p}><path d="M4 7h16M4 12h16M4 17h16" /></S>,
  dots: (p: P) => <S {...p}><circle cx="12" cy="5.5" r=".9" fill="currentColor" /><circle cx="12" cy="12" r=".9" fill="currentColor" /><circle cx="12" cy="18.5" r=".9" fill="currentColor" /></S>,
  arrowUp: (p: P) => <S {...p}><path d="M12 19V5M6 11l6-6 6 6" /></S>,
  arrowDown: (p: P) => <S {...p}><path d="M12 5v14M6 13l6 6 6-6" /></S>,
  flame: (p: P) => <S {...p}><path d="M12 21c-4 0-6.5-2.6-6.5-6.2 0-4.3 4-6.5 4.5-10.3 2.6 1.6 3.4 4 3.2 6 1-.6 1.7-1.7 1.8-3 1.7 1.6 3.5 4.2 3.5 7.3C18.5 18.4 16 21 12 21Z" /></S>,
  alert: (p: P) => <S {...p}><path d="M12 4 2.8 19.5h18.4z" /><path d="M12 10v4.5M12 17.2v.1" /></S>,
  info: (p: P) => <S {...p}><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5M12 8v.1" /></S>,
  download: (p: P) => <S {...p}><path d="M12 4v11M7 10l5 5 5-5M4 19h16" /></S>,
  printer: (p: P) => <S {...p}><path d="M7 9V4h10v5M7 17H5a1 1 0 0 1-1-1v-5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v5a1 1 0 0 1-1 1h-2" /><rect x="7" y="14" width="10" height="6" rx="1" /></S>,
  grip: (p: P) => <S {...p}><circle cx="9" cy="7" r=".9" fill="currentColor" /><circle cx="15" cy="7" r=".9" fill="currentColor" /><circle cx="9" cy="12" r=".9" fill="currentColor" /><circle cx="15" cy="12" r=".9" fill="currentColor" /><circle cx="9" cy="17" r=".9" fill="currentColor" /><circle cx="15" cy="17" r=".9" fill="currentColor" /></S>,
  pencil: (p: P) => <S {...p}><path d="m4 20 4.5-1L19 8.5a2.1 2.1 0 0 0-3-3L5.5 16z" /></S>,
  key: (p: P) => <S {...p}><circle cx="8" cy="15" r="4" /><path d="m11 12 8.5-8.5M16 7l2.5 2.5M14 9l2 2" /></S>,
  inbox: (p: P) => <S {...p}><path d="M4 13.5 6.2 5.6A2 2 0 0 1 8.1 4h7.8a2 2 0 0 1 1.9 1.6L20 13.5V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" /><path d="M4 13.5h4.5l1.2 2.2h4.6l1.2-2.2H20" /></S>,
  reply: (p: P) => <S {...p}><path d="M9.5 6 4 11.5 9.5 17" /><path d="M4.5 11.5H14a6 6 0 0 1 6 6V19" /></S>,
  send: (p: P) => <S {...p}><path d="M20.5 3.5 10 14" /><path d="m20.5 3.5-6.5 17-4-6.5-6.5-4z" /></S>,
  globe: (p: P) => <S {...p}><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.5 2.4 3.6 5.2 3.6 8.5s-1.1 6.1-3.6 8.5c-2.5-2.4-3.6-5.2-3.6-8.5s1.1-6.1 3.6-8.5Z" /></S>,
}

/** Монохромные значки площадок */
export function PlatformGlyph({ platform }: { platform: string }) {
  switch (platform) {
    case 'tiktok':
      return <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden><path d="M16.6 3c.4 2.2 1.7 3.6 3.9 3.8v3.1c-1.4.1-2.7-.3-3.9-1.1v6.3c0 3.6-2.6 6-5.8 6S5 18.7 5 15.4c0-3.5 3-6 6.6-5.5v3.2c-1.7-.4-3.3.6-3.3 2.3 0 1.3 1 2.4 2.5 2.4 1.6 0 2.6-1.1 2.6-3V3z" /></svg>
    case 'instagram':
      return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden><rect x="3.5" y="3.5" width="17" height="17" rx="5" /><circle cx="12" cy="12" r="4" /><circle cx="17.3" cy="6.7" r="1" fill="currentColor" stroke="none" /></svg>
    case 'facebook':
      return <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden><path d="M13.5 21v-7.5H16l.4-3h-2.9V8.6c0-.9.3-1.5 1.5-1.5h1.5V4.4c-.3 0-1.2-.1-2.3-.1-2.3 0-3.8 1.4-3.8 3.9v2.3H8v3h2.4V21z" /></svg>
    case 'threads':
      return <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden><path d="M16.9 11.2c1.6.8 2.7 2.1 2.9 3.8.4 3.2-2.3 6-6.7 6-4.8 0-7.6-3.3-7.6-9s2.9-9 7.6-9c3.5 0 6 1.7 7 4.9l-2 .6c-.8-2.4-2.5-3.5-5-3.5-3.5 0-5.4 2.5-5.4 7s1.9 7 5.4 7c3.1 0 4.7-1.6 4.5-3.7-.1-.9-.6-1.6-1.4-2.1-.2 2.6-1.7 4-4.2 4-2.2 0-3.7-1.3-3.6-3.2.1-2 1.8-3.3 4.4-3.3.7 0 1.3 0 1.9.1-.2-1.2-1-1.8-2.3-1.8-1 0-1.7.3-2.2 1l-1.6-1.2c.8-1.2 2.1-1.8 3.8-1.8 2.4 0 4 1.4 4.3 4zm-4.2 1.2c-1.4 0-2.2.5-2.3 1.3 0 .8.7 1.3 1.7 1.3 1.4 0 2.2-.9 2.4-2.5-.6-.1-1.2-.1-1.8-.1z" /></svg>
    default:
      return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><circle cx="12" cy="12" r="8" /></svg>
  }
}

export function Plat({ platform, size, light }: { platform: string; size?: 'lg'; light?: boolean }) {
  return (
    <span className={`plat${size ? ' ' + size : ''}${light ? ' light' : ''}`} title={platform}>
      <PlatformGlyph platform={platform} />
    </span>
  )
}
