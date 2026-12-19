import { labels } from '@openpiano/motion'
import type { PlayerController } from '../app/player'
import type { Chrome } from './chrome'
import { button, dialog, el, select } from './dom'

/** Wire the video export dialog, progress indicator, cancellation, and download link. */
const logo = new Image()
logo.src = '/logo-kp.png'

export function bindExportDialog(player: PlayerController, chrome: Chrome): HTMLDialogElement {
  const movieDialog = dialog('movie')
  const saveLink = el<HTMLAnchorElement>('save')
  let cancel: AbortController | undefined

  function revokeBlob() {
    if (saveLink.hasAttribute('href')) URL.revokeObjectURL(saveLink.href)
    saveLink.removeAttribute('href')
  }

  button('export').onclick = () => {
    if (!player.score || !player.stage || player.rendering) return
    player.stop()
    revokeBlob()
    el('options').hidden = false
    el('encoding').hidden = true
    el('exportCaption').textContent =
      labels[player.view] +
      ' · ' +
      player.piano.speed +
      '× · ' +
      (player.piano.volume ? 'Stereo' : 'Muted')
    // The video shows what the screen shows above the piano.
    const show = el<HTMLSelectElement>('optShow')
    const sheetOption = show.querySelector<HTMLOptionElement>('option[value=sheet]')!
    sheetOption.disabled = !player.hasSheet
    show.value =
      !el('sheet').hidden && player.hasSheet ? 'sheet' : !el('falls').hidden ? 'falls' : 'off'
    movieDialog.showModal()
  }

  movieDialog.oncancel = (e) => {
    if (player.rendering) {
      e.preventDefault()
      cancel?.abort()
    }
  }
  movieDialog.onclose = () => {
    cancel?.abort()
    revokeBlob()
  }
  const requestClose = () => {
    if (player.rendering) cancel?.abort()
    else movieDialog.close()
  }
  button('cancel').onclick = requestClose
  const closeIcon = movieDialog.querySelector<HTMLButtonElement>('[data-close]')
  if (closeIcon) closeIcon.onclick = requestClose

  el('options').onsubmit = async (e) => {
    e.preventDefault()
    if (player.rendering || !player.score || !player.stage) return
    const score = player.score
    const stage = player.stage
    const range = select('interval').value
    const from = range === 'full' || player.piano.time >= score.duration ? 0 : player.piano.time
    const to =
      range === 'clip' ? Math.min(score.duration, from + 10 * player.piano.speed) : score.duration
    const width = Number(select('resolution').value)
    const fps = Number(select('fps').value)
    const quality = Number(select('quality').value) || 1
    const portrait = select('videoFrame').value === 'portrait'
    const withLogo = el<HTMLInputElement>('optLogo').checked
    if (withLogo) await logo.decode().catch(() => undefined)
    const overlay = {
      title: { name: score.title || player.label, composer: player.composer },
      titleCard: el<HTMLInputElement>('optTitle').checked,
      ...(withLogo && logo.naturalWidth ? { logo, brand: 'Khoa Music' } : {}),
      ...(el<HTMLSelectElement>('optShow').value === 'falls' ? { falls: player.playedNotes } : {}),
    }
    // The sheet is laid out again for the size of the video.
    const sheetBand = portrait
      ? { w: Math.round((width * 9) / 16) * 0.94, h: width * 0.27 }
      : { w: width * 0.94, h: ((width * 9) / 16) * 0.3 }
    const sheetVideo =
      el<HTMLSelectElement>('optShow').value === 'sheet' && player.sheetVideo
        ? await player.sheetVideo(Math.round(sheetBand.w), Math.round(sheetBand.h))
        : undefined
    if (sheetVideo) Object.assign(overlay, { sheet: sheetVideo.draw })

    cancel = new AbortController()
    const signal = cancel.signal
    player.setRendering(true)
    el('options').hidden = true
    el('encoding').hidden = false
    saveLink.hidden = true
    button('cancel').textContent = 'Cancel'

    const progress = (value: number, task: string) => {
      el<HTMLProgressElement>('progress').value = value
      el('percent').textContent = task + ' · ' + Math.round(value * 100) + '%'
    }
    progress(0, 'Preparing video')

    try {
      const { makeMovie } = await import('../app/movie')
      const { blob, extension } = await makeMovie({
        piano: player.piano,
        canvas: player.canvas,
        stage,
        from,
        to,
        width,
        fps,
        quality,
        portrait,
        overlay,
        signal,
        view: player.view,
        title: player.label,
        piece: player.piece,
        progress,
      })
      signal.throwIfAborted()
      saveLink.href = URL.createObjectURL(blob)
      saveLink.download =
        (player.label || 'KhoaPiano').replace(/[^\p{L}\p{N}_. (),'-]/gu, '_').slice(0, 150) +
        '.' +
        extension
      el('percent').textContent =
        extension.toUpperCase() + ' ready · ' + (blob.size / 1e6).toFixed(1) + ' MB'
      button('cancel').textContent = 'Close'
      saveLink.hidden = false
      saveLink.focus()
    } catch (err) {
      if (!signal.aborted) {
        chrome.notify(err instanceof Error ? err.message : 'Export failed. Try a smaller size.')
      }
      movieDialog.close()
    } finally {
      sheetVideo?.done()
      cancel = undefined
      player.setRendering(false)
    }
  }

  return movieDialog
}
