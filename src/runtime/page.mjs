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

const pause = (ms) => new Promise((done) => setTimeout(done, ms))

/** Waits until the message has been seen for 5 seconds. Time does not count while the pointer or the focus is on it. */
export async function toastOver(key) {
  await pause(100)
  for (let left = 5000; left > 0; await pause(100)) {
    const toast = document.getElementById('toast-' + key)
    if (!toast) return
    if (!toast.matches(':hover, :focus-within') && !document.hidden) left -= 100
  }
}

const stop = (stream) => stream?.getTracks().forEach((track) => track.stop())

export async function startCamera() {
  let stream
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
    const video = document.getElementById('camera')
    if (!video) throw new Error('The window was closed')
    video.srcObject = stream
    await video.play()
    return ''
  } catch (error) {
    stop(stream)
    return error.name
  }
}

/** Chrome on Android and Safari on the Mac can read codes themselves. The others load a reader for it. */
async function codeReader() {
  if ((await globalThis.BarcodeDetector?.getSupportedFormats())?.includes('qr_code')) {
    const detector = new BarcodeDetector({ formats: ['qr_code'] })
    return async (video) => (await detector.detect(video))[0]?.rawValue
  }
  if (!globalThis.jsQR) {
    await new Promise((done, fail) => document.head.append(Object.assign(document.createElement('script'), { src: '/jsqr.js', onload: done, onerror: fail })))
  }
  const pen = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  return (video) => {
    const scale = Math.min(1, 800 / Math.max(video.videoWidth, video.videoHeight))
    const width = (pen.canvas.width = Math.round(video.videoWidth * scale))
    const height = (pen.canvas.height = Math.round(video.videoHeight * scale))
    pen.drawImage(video, 0, 0, width, height)
    return globalThis.jsQR(pen.getImageData(0, 0, width, height).data, width, height)?.data
  }
}

export async function readCode() {
  const video = document.getElementById('camera')
  const stream = video?.srcObject
  try {
    const read = await codeReader()
    while (video?.isConnected) {
      const text = video.videoWidth && (await read(video))
      if (text) return text
      await pause(100)
    }
  } catch (error) {
    console.error(error)
  } finally {
    stop(stream)
  }
  return ''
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
