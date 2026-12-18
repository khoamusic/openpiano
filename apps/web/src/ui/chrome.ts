import { piecePath } from '@openpiano/score'
import type { MidiScore, Piece } from '@openpiano/score'
import type { View } from '@openpiano/motion'
import { labels } from '@openpiano/motion'
import { button, el, input, labelTime } from './dom'

export interface Chrome {
  readonly motionReduced: boolean
  readonly isFullscreen: boolean
  readonly isCinemaFrame: boolean
  readonly isAgentMode: boolean
  readonly isAudioHeld: boolean
  show(): void
  setStatus(message?: string): void
  notify(message: string, duration?: number): void
  clearNotice(): void
  setPlaying(playing: boolean): void
  setLoading(loading: boolean, hasScore: boolean): void
  setPending(pending: boolean): void
  setBooted(): void
  setAgentConnected(connected: boolean): void
  setAgentMode(active: boolean): void
  setAudioHeld(held: boolean): void
  setCamera(view: View): void
  setSpeed(speed: number): void
  setVolume(level: number): void
  setHands(shown: boolean): void
  setFullscreen(enabled: boolean): void
  setCinemaFrame(wide: boolean): void
  showPieceName(title: string, composer?: string): void
  showScoreDetails(info: {
    score: MidiScore
    title: string
    composer: string
    piece?: Piece
    warnings: readonly string[]
  }): string
}

/** Manages HUD chrome, idle auto-hide, notifications, and metadata labels. */
export function createChrome(onResize: () => void, onCloseManualPanels?: () => void): Chrome {
  const player = el('player')
  const busy = el('busy')
  const play = button('play')
  const motionReduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  const portrait = matchMedia('(orientation: portrait) and (min-height: 541px)')

  let playing = false
  let loadingState = true
  let hasScoreState = false
  let agentConnected = false
  let agentMode = false
  let audioHeld = false
  let idleTimer = 0
  let noticeTimer = 0

  function syncAgentLabel() {
    el('agentLabel').textContent = playing
      ? 'Agent playing'
      : agentConnected
        ? 'Agent connected'
        : 'Agent mode'
  }

  function syncDisabledControls() {
    const manualOff = agentMode
    button('open').disabled = manualOff
    button('about').disabled = manualOff
    button('export').disabled = manualOff || loadingState || !hasScoreState
    button('previous').disabled = manualOff
    button('next').disabled = manualOff
    button('score').disabled = manualOff
    input('seek').disabled = manualOff
    button('speed').disabled = manualOff
    play.disabled = loadingState || !hasScoreState
  }

  function closeManualPanels() {
    onCloseManualPanels?.()
    el('drop').hidden = true
    for (const id of ['details', 'movie']) {
      const dlg = document.getElementById(id) as HTMLDialogElement | null
      if (!dlg?.open) continue
      // Never abort an active video export when an agent queries or connects.
      if (id === 'movie' && !el('encoding').hidden && el('save').hidden) continue
      dlg.close()
    }
  }

  function setAgentConnected(connected: boolean) {
    agentConnected = connected
    button('enterAgent').hidden = agentMode || !connected
    syncAgentLabel()
  }

  function setAgentMode(active: boolean) {
    agentMode = active
    player.classList.toggle('agent', active)
    el('agentBar').hidden = !active
    button('enterAgent').hidden = active || !agentConnected
    if (active) closeManualPanels()
    else setAudioHeld(false)
    syncAgentLabel()
    syncDisabledControls()
    show()
  }

  function setAudioHeld(held: boolean) {
    audioHeld = held
    player.classList.toggle('audio-held', held)
    if (held) show()
  }

  const root = document.documentElement
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const inOverlay = !!document.querySelector('.pop:not([hidden]),dialog[open]')
      if (
        e.key === 'Tab' ||
        (inOverlay &&
          (e.key === 'ArrowUp' ||
            e.key === 'ArrowDown' ||
            e.key === 'ArrowLeft' ||
            e.key === 'ArrowRight'))
      ) {
        root.dataset.focus = 'keyboard'
      }
    },
    true,
  )
  document.addEventListener(
    'pointerdown',
    () => {
      root.dataset.focus = 'pointer'
    },
    true,
  )

  function show() {
    player.classList.remove('quiet')
    clearTimeout(idleTimer)
    if (playing && !motionReduced) {
      idleTimer = window.setTimeout(() => {
        if (portrait.matches && !player.classList.contains('wide')) return
        const kbFocus =
          root.dataset.focus === 'keyboard' && !!document.querySelector(':focus-visible')
        if (
          !kbFocus &&
          !document.querySelector(
            '.pop:not([hidden]),dialog[open],.chrome button:hover,input:hover',
          )
        ) {
          player.classList.add('quiet')
        }
      }, 2800)
    }
  }

  portrait.addEventListener('change', show)
  for (const name of ['pointermove', 'pointerdown', 'focusin']) {
    document.addEventListener(name, show, { passive: true })
  }

  function showPieceName(title: string, composer = '') {
    el('title').textContent = title
    el('composer').textContent = composer
    el('composer').hidden = !composer
    // A long title gets a smaller size in the portrait layout.
    el('score').classList.toggle('long', title.length > 28)
  }

  function setFullscreen(enabled: boolean) {
    player.classList.toggle('wide', enabled)
    const text = enabled ? 'Exit full screen' : 'Full screen'
    button('full').title = text + ' (F)'
    button('full').setAttribute('aria-label', text)
    show()
    onResize()
  }

  let cinemaTimer = 0
  function setCinemaFrame(wide: boolean) {
    const changed = player.classList.contains('cinema') !== wide
    if (changed) {
      player.classList.add('cinema-animating')
      clearTimeout(cinemaTimer)
      cinemaTimer = window.setTimeout(() => {
        player.classList.remove('cinema-animating')
      }, 620)
    }
    player.classList.toggle('cinema', wide)
    const text = wide ? 'Exit cinematic' : 'Cinematic'
    button('frame').title = text + ' (W)'
    button('frame').setAttribute('aria-label', text)
    button('frame').setAttribute('aria-pressed', String(wide))
    show()
    onResize()
  }

  return {
    motionReduced,
    get isFullscreen() {
      return player.classList.contains('wide')
    },
    get isCinemaFrame() {
      return player.classList.contains('cinema')
    },
    get isAgentMode() {
      return agentMode
    },
    get isAudioHeld() {
      return audioHeld
    },
    show,
    setStatus(message = '') {
      el('status').textContent = message
      busy.hidden = !message
    },
    notify(message: string, duration = 5000) {
      clearTimeout(noticeTimer)
      el('notice').hidden = false
      el('notice').textContent = message
      noticeTimer = window.setTimeout(() => {
        el('notice').hidden = true
      }, duration)
    },
    clearNotice() {
      clearTimeout(noticeTimer)
      el('notice').hidden = true
    },
    setPlaying(value: boolean) {
      playing = value
      if (value) setAudioHeld(false)
      player.classList.toggle('playing', value)
      syncAgentLabel()
      show()
      play.title = value ? 'Pause (Space)' : 'Play (Space)'
      play.setAttribute('aria-label', value ? 'Pause' : 'Play')
    },
    setLoading(loading: boolean, hasScore: boolean) {
      loadingState = loading
      hasScoreState = hasScore
      syncDisabledControls()
    },
    setPending(pending: boolean) {
      player.classList.toggle('pending', pending)
    },
    setBooted() {
      player.classList.remove('boot')
    },
    setAgentConnected,
    setAgentMode,
    setAudioHeld,
    setCamera(view: View) {
      el('angleName').textContent = labels[view]
      button('camera').title = 'Camera: ' + labels[view] + ' (C)'
      button('camera').setAttribute('aria-label', 'Camera: ' + labels[view])
    },
    setSpeed(speed: number) {
      el('rateName').textContent = speed + '×'
      button('speed').title = 'Speed: ' + speed + '×'
      button('speed').setAttribute('aria-label', 'Speed: ' + speed + '×')
    },
    setVolume(level: number) {
      input('volume').value = String(level)
      input('volume').style.setProperty('--v', level * 100 + '%')
      player.classList.toggle('muted', !level)
      button('mute').setAttribute('aria-label', level ? 'Mute' : 'Unmute')
      button('mute').title = level ? 'Mute (M)' : 'Unmute (M)'
    },
    setHands(shown: boolean) {
      button('hands').title = (shown ? 'Hide the hands' : 'Show the hands') + ' (H)'
      button('hands').setAttribute('aria-pressed', String(shown))
    },
    setFullscreen,
    setCinemaFrame,
    showPieceName,
    showScoreDetails({ score, title, composer, piece, warnings }) {
      showPieceName(title, composer)
      el('detailTitle').textContent = title
      const label = composer ? composer + ' - ' + title : title
      document.title = label + ' · KhoaPiano'
      const count = score.notes.length
      el('caption').textContent =
        (composer ? composer + ' · ' : '') +
        labelTime(score.duration) +
        ' · ' +
        count.toLocaleString() +
        (count === 1 ? ' note' : ' notes')

      const creditLine = el('credit')
      const permalinkLine = el('permalink')
      if (piece) {
        const authorLink = document.createElement('a')
        authorLink.href = piece.source
        authorLink.target = '_blank'
        authorLink.rel = 'noopener'
        authorLink.textContent = piece.author
        const licenseLink = document.createElement('a')
        licenseLink.href = piece.licenseUrl
        licenseLink.target = '_blank'
        licenseLink.rel = 'noopener'
        licenseLink.textContent = piece.license
        creditLine.replaceChildren('MIDI by ', authorLink, ' · ', licenseLink)
        creditLine.hidden = false

        const deepPath = piecePath(piece)
        const deepUrl = location.origin + deepPath
        const linkEl = document.createElement('a')
        linkEl.href = deepPath
        linkEl.textContent = deepUrl.replace(/^https?:\/\//, '')
        linkEl.onclick = (e) => {
          if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
            e.preventDefault()
          }
        }
        const copyBtn = document.createElement('button')
        copyBtn.type = 'button'
        copyBtn.className = 'copy-link'
        copyBtn.textContent = 'Copy link'
        let resetTimer = 0
        copyBtn.onclick = async () => {
          try {
            await navigator.clipboard.writeText(deepUrl)
            copyBtn.textContent = 'Copied'
            clearTimeout(resetTimer)
            resetTimer = window.setTimeout(() => {
              copyBtn.textContent = 'Copy link'
            }, 1800)
          } catch {
            copyBtn.textContent = 'Copy failed'
          }
        }
        permalinkLine.replaceChildren(linkEl, copyBtn)
        permalinkLine.hidden = false
      } else {
        creditLine.replaceChildren()
        creditLine.hidden = true
        permalinkLine.replaceChildren()
        permalinkLine.hidden = true
      }

      el('warnings').hidden = !warnings.length
      el('warnings').textContent = warnings.join(' ')
      return label
    },
  }
}
