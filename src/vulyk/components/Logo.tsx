// Векторный логотип VULYK (из Vulyk.svg) с тремя режимами анимации:
//  intro — прорисовка контуров буква за буквой, затем заливка (прелоадер, loop — «дыхание» пока грузится);
//  idle  — спокойное состояние: волна прыжков V→U→L→Y→K, Y делает сальто, K «пинает»;
//  static — без анимации.
const LETTERS = [
  { id: 'v', d: 'M726 60 L843 60 L880 61 L880 63 L824 153 L703 454 L637 532 L547 453 L429 153 L374 61 L529 62 L628 335 L681 178 Z' },
  { id: 'u', d: 'M428 459 L430 462 L430 735 L440 746 L502 746 L512 735 L512 468 L631 552 L631 782 L571 846 L359 847 L300 782 L300 566 L288 547 Z' },
  { id: 'l', d: 'M795 459 L796 735 L993 736 L993 738 L923 843 L652 843 L653 545 Z' },
  { id: 'y', d: 'M128 857 L316 857 L407 981 L417 971 L496 859 L655 860 L478 1077 L478 1210 L318 1210 L318 1076 L156 893 L123 859 Z' },
  { id: 'k', d: 'M677 858 L784 859 L783 994 L921 858 L1113 858 L1039 931 L933 1029 L1096 1210 L893 1210 L783 1084 L781 1210 L616 1210 L616 930 L671 859 Z' },
]

export function VulykLogo({ mode = 'idle', loop = false, color = 'currentColor', className = '' }: {
  mode?: 'intro' | 'idle' | 'static'
  loop?: boolean
  color?: string
  className?: string
}) {
  return (
    <svg
      className={`vlogo ${mode}${loop ? ' loop' : ''} ${className}`}
      viewBox="40 20 1110 1230"
      fill={color}
      style={{ color }}
      aria-label="VULYK"
      role="img"
    >
      {LETTERS.map((l, i) => (
        <path key={l.id} className={l.id} d={l.d} pathLength={1} style={{ ['--i' as string]: i }} />
      ))}
    </svg>
  )
}

export function Preloader() {
  return (
    <div className="preloader" role="status" aria-live="polite">
      <div className="logo-wrap">
        <VulykLogo mode="intro" loop color="#171617" />
      </div>
    </div>
  )
}
