// Allow CSS custom properties in style objects (used by AlignUI checkbox and switch).
import 'react'

declare module 'react' {
  interface CSSProperties {
    [key: `--${string}`]: string | number
  }
}
