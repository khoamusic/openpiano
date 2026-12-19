import { inject } from '@vercel/analytics'
import {
  ChevronsUpDown,
  Clapperboard,
  FileMusic,
  GraduationCap,
  Hand,
  Info,
  Languages,
  Maximize,
  Minimize,
  Pause,
  Play,
  Search,
  SkipBack,
  SkipForward,
  Upload,
  Video,
  Volume2,
  VolumeX,
  X,
  createIcons,
} from 'lucide'
import { agentTools, connectMcpBridge, shareTools } from '@openpiano/agent'
import { labels } from '@openpiano/motion'
import type { View } from '@openpiano/motion'
import { findPieceFromLocation, firstPiece, piecePath, pieces } from '@openpiano/score'
import type { Piece } from '@openpiano/score'
import { imageUrl } from '@openpiano/stage'
import { beatOf, createCountIn } from './app/count-in'
import { createFallsOverlay } from './app/falling'
import { createSheetView } from './app/sheet'
import { PlayerController } from './app/player'
import type { HandPart } from './app/player'
import { createChrome } from './ui/chrome'
import { button, dialog, el, input } from './ui/dom'
import { bindExportDialog } from './ui/export-dialog'
import { startI18n } from './ui/i18n'
import { createLibrary } from './ui/library'
import { bindFileDrop, bindShortcuts } from './ui/shortcuts'
import { bindPopover, createRadioGroup, createTimeline } from './ui/transport'

if (!/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) {
  inject({ mode: 'production' })
}

const playerRoot = el('player')
const canvas = el<HTMLCanvasElement>('scene')
const detailsDialog = dialog('details')

let player: PlayerController
const library = createLibrary(pieces, (piece) => void player.load(piece, true))
const closeSpeeds = bindPopover('speed', 'speeds')
const closeCameras = bindPopover('camera', 'cameras')
const closePractice = bindPopover('practice', 'practicePop')
const chrome = createChrome(
  () => player?.resize(),
  () => {
    library.close()
    closeSpeeds()
    closePractice()
  },
)
const timeline = createTimeline()

const SPEED_PRESETS = {
  '0.5': '0.5×',
  '0.75': '0.75×',
  '1.0': '1×',
  '1.25': '1.25×',
  '1.5': '1.5×',
  '2.0': '2×',
} as const
const SPEED_KEYS = Object.keys(SPEED_PRESETS) as (keyof typeof SPEED_PRESETS)[]

const setCameraRadio = createRadioGroup<View>(
  'angles',
  labels,
  chrome.motionReduced ? 'treble' : 'auto',
  (view) => player.setView(view),
  (view) => (view === 'auto' ? '' : imageUrl(view)),
)
const setSpeedRadio = createRadioGroup<keyof typeof SPEED_PRESETS>(
  'rates',
  SPEED_PRESETS,
  '1.0',
  (rate) => player.setSpeed(Number(rate)),
)

let historyMode: 'replace' | 'push' = 'replace'

function syncPieceUrl(piece: Piece | undefined, mode: 'replace' | 'push') {
  const next = new URL(location.href)
  next.searchParams.delete('piece')
  next.searchParams.delete('p')
  next.pathname = piece ? piecePath(piece) : '/'
  const target = next.pathname + next.search + next.hash
  const current = location.pathname + location.search + location.hash
  if (target === current) return
  try {
    if (mode === 'push') history.pushState({ piece: piece?.path ?? null }, '', target)
    else history.replaceState({ piece: piece?.path ?? null }, '', target)
  } catch {
    // Ignore restricted history APIs (e.g. opaque origins).
  }
}

player = new PlayerController({
  canvas,
  pieces,
  chrome,
  timeline,
  onPieceChange: (piece) => {
    syncPractice()
    if (player && !player.hasSheet) sheet.clear()
    library.setCurrent(piece)
    syncPieceUrl(piece, historyMode)
    historyMode = 'push'
  },
  onViewChange: setCameraRadio,
  onSpeedChange: (speed) => {
    setSpeedRadio(SPEED_KEYS.find((k) => Number(k) === speed))
    showTempo()
  },
})

// Fine tempo control with the beats per minute of the score (khoamusic fork).
function showTempo() {
  const speed = player?.piano.speed ?? 1
  input('tempoFine').value = String(speed)
  el('tempoValue').textContent = speed + '×'
  const bpm = player?.score?.bpm
  const line = el('tempoBpm')
  line.hidden = !bpm
  if (bpm) {
    line.textContent =
      'Tempo: ♩ = ' + Math.round(bpm * speed) + ' · original ♩ = ' + Math.round(bpm)
  }
}
input('tempoFine').oninput = () => {
  player.setSpeed(Math.round(input('tempoFine').valueAsNumber * 100) / 100)
}
button('speed').addEventListener('click', showTempo)

// Practice tools (khoamusic fork): one hand, transposition, count-in and falling notes.
const PRACTICE_KEY = 'khoapiano-practice'
const saved: { countIn?: boolean; falls?: boolean; display?: 'falls' | 'sheet' | 'off' } = (() => {
  try {
    return JSON.parse(localStorage.getItem(PRACTICE_KEY) ?? '{}')
  } catch {
    return {}
  }
})()
function savePractice() {
  try {
    localStorage.setItem(
      PRACTICE_KEY,
      JSON.stringify({ countIn: input('countInToggle').checked, display }),
    )
  } catch {
    // Storage can be unavailable in private windows.
  }
}
const setHandRadio = createRadioGroup<HandPart>(
  'handParts',
  { both: 'Both hands', right: 'Right hand', left: 'Left hand' },
  'both',
  (part) => player.setHandPart(part),
)
function syncPractice() {
  if (!player) return
  setHandRadio(player.handPart)
  const shift = player.transpose
  el('transValue').textContent = shift > 0 ? '+' + shift : shift < 0 ? '−' + -shift : '0'
}
button('practice').addEventListener('click', syncPractice)
button('transDown').onclick = async () => {
  await player.setTranspose(player.transpose - 1)
  syncPractice()
}
button('transUp').onclick = async () => {
  await player.setTranspose(player.transpose + 1)
  syncPractice()
}
const countIn = createCountIn(
  () => beatOf(player.score?.bpm, player.score?.meter, player.piano.speed),
  el('countIn'),
)
input('countInToggle').checked = !!saved.countIn
player.countIn = saved.countIn ? countIn : undefined
input('countInToggle').onchange = () => {
  player.countIn = input('countInToggle').checked ? countIn : undefined
  savePractice()
}
const falls = createFallsOverlay(el<HTMLCanvasElement>('falls'))
const sheet = createSheetView(el('sheet'), () => player.draw())
type Display = 'falls' | 'sheet' | 'off'
let display: Display = saved.display ?? (saved.falls ? 'falls' : 'off')
function setDisplay(mode: Display) {
  display = mode
  falls.show(mode === 'falls')
  sheet.show(mode === 'sheet')
  savePractice()
  player.draw()
}
const setDisplayRadio = createRadioGroup<Display>(
  'displayMode',
  { falls: 'Falling notes', sheet: 'Sheet music', off: 'Nothing' },
  display,
  setDisplay,
)
setDisplay(display)
setDisplayRadio(display)
player.sheetVideo = (width, height) => sheet.video(width, height)
player.sheetLoader = async (file) => {
  const score = await sheet.load(file)
  // A sheet is what the teacher opened it for: show it.
  if (display !== 'sheet') {
    setDisplay('sheet')
    setDisplayRadio('sheet')
  }
  return score
}
player.onFrame = (t) => {
  const shot = player.shotAt(t)
  falls.render(player.playedNotes, t, player.piano.speed, shot)
  sheet.render(t, el('screen'))
}
window.addEventListener('resize', () => player.draw())

window.addEventListener('popstate', () => {
  const target = findPieceFromLocation(pieces, location)
  if (!target || target === player.piece) return
  historyMode = 'replace'
  void player.load(target, player.playing)
})

// Transport controls
button('play').onclick = () => void player.toggle()
button('previous').onclick = () => player.step(-1)
button('next').onclick = () => player.step(1)
input('seek').oninput = () => player.seek(input('seek').valueAsNumber)
input('volume').oninput = () => player.setVolume(input('volume').valueAsNumber)
button('mute').onclick = () => player.toggleMute()

button('about').onclick = () => {
  if (player.score) player.stop()
  detailsDialog.showModal()
}
{
  const copyMcp = button('copyMcp')
  let resetTimer = 0
  copyMcp.onclick = async () => {
    try {
      await navigator.clipboard.writeText(el('mcpSnippet').textContent ?? '')
      copyMcp.textContent = 'Copied'
      clearTimeout(resetTimer)
      resetTimer = window.setTimeout(() => {
        copyMcp.textContent = 'Copy'
      }, 1800)
    } catch {
      copyMcp.textContent = 'Copy failed'
    }
  }
}
document.querySelectorAll<HTMLButtonElement>('[data-close]').forEach((btn) => {
  const dlg = btn.closest('dialog')
  if (dlg && dlg.id !== 'movie') btn.onclick = () => dlg.close()
})

// Display mode toggles
button('full').onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen()
    else if (chrome.isFullscreen) chrome.setFullscreen(false)
    else if (playerRoot.requestFullscreen) await playerRoot.requestFullscreen()
    else chrome.setFullscreen(true)
  } catch {
    chrome.setFullscreen(!chrome.isFullscreen)
  }
}
document.addEventListener('fullscreenchange', () =>
  chrome.setFullscreen(!!document.fullscreenElement),
)
button('frame').onclick = () => chrome.setCinemaFrame(!chrome.isCinemaFrame)
chrome.setCinemaFrame(false)
button('hands').onclick = () => player.setHandsShown(!player.handsShown)

const movieDialog = bindExportDialog(player, chrome)
bindFileDrop({ player, chrome, detailsDialog, movieDialog })
bindShortcuts({
  player,
  chrome,
  library,
  closePopovers: () => {
    library.close()
    closeSpeeds()
    closeCameras()
    closePractice()
  },
})

createIcons({
  icons: {
    Upload,
    SkipBack,
    SkipForward,
    Play,
    Pause,
    Volume2,
    VolumeX,
    Maximize,
    Minimize,
    ChevronsUpDown,
    FileMusic,
    GraduationCap,
    Info,
    Search,
    X,
    Clapperboard,
    Video,
    Hand,
    Languages,
  },
})
startI18n()

let manualOverride = false
let bridgeWasConnected = false
let webmcpActive = false
const tools = agentTools(player.toAgentPort())
const bridge = connectMcpBridge(tools, {
  onStateChange(state) {
    if (state === 'connected') {
      bridgeWasConnected = true
      chrome.setAgentConnected(true)
      if (!manualOverride && !player.rendering) chrome.setAgentMode(true)
    } else if (state === 'disconnected' || state === 'disabled') {
      if (!bridgeWasConnected) return
      bridgeWasConnected = false
      if (!webmcpActive) {
        manualOverride = false
        chrome.setAgentConnected(false)
        chrome.setAgentMode(false)
      }
    }
  },
})
const READ_ONLY_TOOLS = new Set(tools.filter((t) => t.readOnly).map((t) => t.name))
shareTools(tools, bridge, {
  onToolCall(name) {
    if (READ_ONLY_TOOLS.has(name) || player.rendering) return
    webmcpActive = true
    chrome.setAgentConnected(true)
    if (!manualOverride) chrome.setAgentMode(true)
  },
})
button('exitAgent').onclick = () => {
  manualOverride = true
  chrome.setAgentMode(false)
}
button('enterAgent').onclick = () => {
  manualOverride = false
  chrome.setAgentMode(true)
}

// Show the initial piece name before controls fade in so layout never shifts on load.
const first = findPieceFromLocation(pieces, location) ?? firstPiece()
chrome.showPieceName(first.title, first.composer)
void Promise.race([
  Promise.allSettled(
    ['"DM Sans"', 'Newsreader'].map((family) => document.fonts.load('1em ' + family)),
  ),
  new Promise((done) => setTimeout(done, 3000)),
]).then(() => chrome.setBooted())
void player.load(first)

// A handle for automated checks: open the page with ?debug to reach the player from the console.
if (new URLSearchParams(location.search).has('debug')) {
  Object.assign(window, { khoaPlayer: player })
}
