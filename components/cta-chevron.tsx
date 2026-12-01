import { ChevronRight } from 'lucide-react'

// Right-pointing chevron for uppercase CTA buttons ("START EXPLORING >").
//
// Centring the icon on the line box (flex items-center) leaves it looking
// low, because capital letters sit above the middle of the line. Instead it
// sits inline on the text baseline and is shifted so its centre lands at half
// of Sweet Sans Pro's cap height (0.653em). Sizes are in em, so it scales
// with the button's font size.
const SIZE_EM = 1.1
const CAP_HEIGHT_EM = 0.653

export function CtaChevron({ className = '' }: { className?: string }) {
  return (
    <ChevronRight
      aria-hidden="true"
      className={`inline-block ${className}`}
      style={{
        width: `${SIZE_EM}em`,
        height: `${SIZE_EM}em`,
        verticalAlign: `${CAP_HEIGHT_EM / 2 - SIZE_EM / 2}em`,
      }}
    />
  )
}
