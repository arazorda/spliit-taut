// The picture that an iPhone or iPad shows while the installed app starts. They read it from the page, not from the manifest.
const icon = new Image()
icon.onload = () => {
  const scale = window.devicePixelRatio || 1
  const sides = [screen.width * scale, screen.height * scale]
  for (const orientation of ['portrait', 'landscape']) {
    const canvas = document.createElement('canvas')
    ;[canvas.width, canvas.height] = orientation === 'portrait' ? sides : sides.toReversed()
    const pen = canvas.getContext('2d')
    pen.fillStyle = '#047857'
    pen.fillRect(0, 0, canvas.width, canvas.height)
    const [width, height] = [icon.width, icon.height].map((side) => (side * scale) / 3)
    pen.drawImage(icon, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height)
    const link = document.createElement('link')
    link.rel = 'apple-touch-startup-image'
    link.media = `screen and (orientation: ${orientation})`
    link.href = canvas.toDataURL('image/png')
    document.head.append(link)
  }
}
icon.src = '/logo-with-text.png'
