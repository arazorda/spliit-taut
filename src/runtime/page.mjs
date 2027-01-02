// What the browser offers and Taut's library does not.

export const origin = () => location.origin
export const canShare = () => navigator.canShare?.({ url: location.href, text: "Spliit" }) ?? false
export const share = (text, url) => void navigator.share({ text, url }).catch(() => {})
export const setTheme = (name) => globalThis.setTheme(name)
export const keepLanguage = (code) => {
  document.cookie = `NEXT_LOCALE=${code}; path=/; max-age=31536000; samesite=lax`
}

/** Saves the QR code on the page, with the logo on it, as a picture: four times as large, because scanners miss codes with uneven squares. */
export function saveCode(name) {
  const copy = document.getElementById('qr-code').cloneNode(true)
  copy.setAttribute('shape-rendering', 'crispEdges')
  copy.setAttribute('width', 1024)
  copy.setAttribute('height', 1024)
  const code = new Image()
  code.onload = () => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1024
    const pen = canvas.getContext('2d')
    pen.drawImage(code, 0, 0)
    pen.drawImage(document.getElementById('qr-logo'), 416, 416, 192, 192)
    const link = document.createElement('a')
    link.download = `${name}-qr-code.png`
    link.href = canvas.toDataURL('image/png')
    link.click()
  }
  code.src = 'data:image/svg+xml,' + encodeURIComponent(new XMLSerializer().serializeToString(copy))
}

const WINDOWS = '.popup-end'

/** The keys of every menu and small window: Escape closes, and in a menu the arrows, Home and End move. */
export function listenForKeys() {
  addEventListener('keydown', (event) => {
    const popup = document.querySelector(WINDOWS)
    if (!popup) return
    const items = [...popup.querySelectorAll('[role="menuitem"]')]
    const last = items.length - 1
    const at = items.indexOf(document.activeElement)
    const to = { ArrowDown: Math.min(at + 1, last), ArrowUp: at < 0 ? last : Math.max(at - 1, 0), Home: 0, End: last }[event.key]
    if (last >= 0 && to !== undefined) items[to].focus()
    else if (event.key === 'Escape' || (event.key === 'Tab' && last >= 0)) {
      popup.parentElement.querySelector('[aria-haspopup]')?.focus()
      popup.previousElementSibling.click()
    } else return
    event.preventDefault()
  })
}
