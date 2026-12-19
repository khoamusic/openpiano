/**
 * Falling notes in the style of a piano roll (khoamusic fork).
 *
 * Glowing bars fall onto a glossy 88-key keyboard. Where a bar meets its key the key lights up,
 * a flash and a beam of light appear, and coloured smoke rises. The right hand is gold and the
 * left hand is blue.
 *
 * Every effect is a function of the score time, with no state between frames, so the live overlay
 * and the exported video show the same picture at the same moment.
 */
import { views } from '@openpiano/motion'
import type { Angle } from '@openpiano/motion'
import type { Hand, PlayedNote } from '@openpiano/score'

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

const LOW = 21
const HIGH = 108
const BLACK = new Set([1, 3, 6, 8, 10])

interface Palette {
  /** Bar body, bar highlight, glow and smoke. */
  bar: string
  light: string
  deep: string
  rgb: [number, number, number]
}
const PALETTE: Record<Hand, Palette> = {
  right: { bar: '#e7b96f', light: '#fff1cf', deep: '#a8783a', rgb: [255, 196, 110] },
  left: { bar: '#6fb0ec', light: '#dff0ff', deep: '#2f6fae', rgb: [110, 180, 255] },
}

/** Real seconds that a bar takes to fall from the top of the panel to the keys. */
export const FALL_SECONDS = 3
/** Real seconds that a puff of smoke lives. */
const SMOKE_LIFE = 1.3
/** Real seconds between two puffs while a key is held. */
const SMOKE_EVERY = 0.07

interface KeyShape {
  x: number
  w: number
  black: boolean
}

function layout(width: number): KeyShape[] {
  let whites = 0
  for (let p = LOW; p <= HIGH; p++) if (!BLACK.has(p % 12)) whites++
  const white = width / whites
  const keys: KeyShape[] = []
  let index = 0
  for (let p = LOW; p <= HIGH; p++) {
    if (BLACK.has(p % 12)) {
      const w = white * 0.58
      keys[p] = { x: index * white - w / 2, w, black: true }
    } else {
      keys[p] = { x: index * white, w: white, black: false }
      index++
    }
  }
  return keys
}

/** The last index whose note starts at or before `time`, for notes sorted by time. */
function lastBefore(notes: readonly PlayedNote[], time: number) {
  let low = 0
  let high = notes.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (notes[mid]!.time <= time) low = mid + 1
    else high = mid
  }
  return low - 1
}

/** A repeatable random number in [0, 1) for a note, a puff and a property. */
function random(a: number, b: number, c: number) {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35)
  h = Math.imul(h ^ (h >>> 15) ^ (c * 0x27d4eb2f), 0x165667b1)
  h ^= h >>> 13
  h = Math.imul(h, 0x5bd1e995)
  h ^= h >>> 15
  return (h >>> 0) / 4294967296
}

/** Soft round sprites for light and smoke, one per hand, drawn once. */
const sprites = new Map<Hand, HTMLCanvasElement>()
function sprite(hand: Hand) {
  let canvas = sprites.get(hand)
  if (canvas) return canvas
  canvas = document.createElement('canvas')
  canvas.width = canvas.height = 64
  const ctx = canvas.getContext('2d')!
  const [r, g, b] = PALETTE[hand].rgb
  const glow = ctx.createRadialGradient(32, 32, 0, 32, 32, 32)
  glow.addColorStop(0, `rgba(255, 255, 255, 1)`)
  glow.addColorStop(0.18, `rgba(${r}, ${g}, ${b}, 0.9)`)
  glow.addColorStop(0.5, `rgba(${r}, ${g}, ${b}, 0.28)`)
  glow.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`)
  ctx.fillStyle = glow
  ctx.fillRect(0, 0, 64, 64)
  sprites.set(hand, canvas)
  return canvas
}

/**
 * A beam of light above a held key, one per hand, drawn once. It fades both upward and toward
 * its sides, brightest along the middle, so it has no hard edges.
 */
const beams = new Map<Hand, HTMLCanvasElement>()
function beamSprite(hand: Hand) {
  let canvas = beams.get(hand)
  if (canvas) return canvas
  const W = 64
  const H = 128
  canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')!
  const [r, g, b] = PALETTE[hand].rgb
  const image = ctx.createImageData(W, H)
  for (let yy = 0; yy < H; yy++) {
    // 0 at the top, 1 at the key; eased so the light gathers near the key.
    const v = (yy / (H - 1)) ** 1.6
    for (let xx = 0; xx < W; xx++) {
      const u = (xx + 0.5) / W - 0.5
      // A bell across the width: full in the middle, nothing at the sides.
      const across = Math.exp(-((u / 0.2) ** 2))
      const a = v * across
      const i = (yy * W + xx) * 4
      image.data[i] = r
      image.data[i + 1] = g
      image.data[i + 2] = b
      image.data[i + 3] = Math.round(255 * a)
    }
  }
  ctx.putImageData(image, 0, 0)
  beams.set(hand, canvas)
  return canvas
}

function rounded(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, Math.max(0, Math.min(r, w / 2, h / 2)))
}

/**
 * Draw the falling notes and the keyboard into `rect`.
 *
 * `t` is the score time and `speed` the playback speed, so bars and smoke move at the same pace on
 * screen at every speed.
 */
export function drawFalls(
  ctx: CanvasRenderingContext2D,
  rect: Rect,
  notes: readonly PlayedNote[],
  t: number,
  speed: number,
  shade = true,
) {
  const { x, y, w, h } = rect
  const keys = layout(w)
  const white = w / 52
  // Long keys, close to a real keyboard: a white key is about 5.6 times as long as it is wide.
  const keyH = Math.min(h * 0.36, white * 5.6)
  const felt = Math.max(2, keyH * 0.07)
  const fallH = h - keyH - felt
  const lineY = y + fallH
  const keyY = lineY + felt
  const ahead = FALL_SECONDS * speed
  const unit = Math.max(1, w / 1400)

  ctx.save()
  ctx.beginPath()
  ctx.rect(x, y, w, h)
  ctx.clip()

  // Background of the falling area.
  if (shade) {
    const fade = ctx.createLinearGradient(0, y, 0, lineY)
    fade.addColorStop(0, 'rgba(6, 5, 4, 0)')
    fade.addColorStop(0.2, 'rgba(6, 5, 4, 0.5)')
    fade.addColorStop(1, 'rgba(8, 6, 5, 0.82)')
    ctx.fillStyle = fade
    ctx.fillRect(x, y, w, fallH)
  }
  // Faint guides at each C and F help the eye find the octaves.
  for (let p = 24; p <= HIGH; p += 12) {
    ctx.fillStyle = 'rgba(255, 240, 214, 0.07)'
    ctx.fillRect(x + keys[p]!.x, y, unit, fallH)
    if (p + 5 <= HIGH) {
      ctx.fillStyle = 'rgba(255, 240, 214, 0.03)'
      ctx.fillRect(x + keys[p + 5]!.x, y, unit, fallH)
    }
  }

  // Collect the notes in view: bars that have not ended and smoke that has not faded.
  const smokeWindow = (SMOKE_LIFE + 0.1) * speed
  const pressed = new Map<number, PlayedNote>()
  const visible: PlayedNote[] = []
  const last = lastBefore(notes, t + ahead)
  for (let i = last; i >= 0; i--) {
    const note = notes[i]!
    if (note.time < t - 40) break
    const end = Math.max(note.release, note.time + 0.05)
    if (end + smokeWindow <= t) continue
    visible.push(note)
    if (note.time <= t && end > t) pressed.set(note.pitch, note)
  }

  // Bars, with a glow in the colour of the hand.
  ctx.shadowBlur = white * 0.9
  for (const note of visible) {
    const end = Math.max(note.release, note.time + 0.05)
    if (end <= t) continue
    const key = keys[note.pitch]
    if (!key) continue
    const color = PALETTE[note.hand]
    const inset = key.black ? key.w * 0.04 : key.w * 0.1
    const bx = x + key.x + inset
    const bw = key.w - inset * 2
    const top = Math.max(y - 6, lineY - ((end - t) / ahead) * fallH)
    const bottom = Math.min(lineY, lineY - ((note.time - t) / ahead) * fallH)
    const bh = Math.max(3, bottom - top)
    const body = ctx.createLinearGradient(bx, 0, bx + bw, 0)
    body.addColorStop(0, key.black ? color.deep : color.bar)
    body.addColorStop(0.45, color.light)
    body.addColorStop(1, key.black ? color.deep : color.bar)
    ctx.shadowColor = `rgba(${color.rgb.join(',')}, 0.75)`
    rounded(ctx, bx, top, bw, bh, bw * 0.3)
    ctx.fillStyle = body
    ctx.globalAlpha = key.black ? 0.92 : 1
    ctx.fill()
  }
  ctx.globalAlpha = 1
  ctx.shadowBlur = 0

  // Light: a beam above each held key and a flash when the bar lands.
  ctx.globalCompositeOperation = 'lighter'
  for (const note of pressed.values()) {
    const key = keys[note.pitch]!
    const cx = x + key.x + key.w / 2
    const beamH = fallH * 0.55
    // The beam fades upward and toward its sides, so it shows no edges.
    ctx.globalAlpha = 0.4
    ctx.drawImage(beamSprite(note.hand), cx - key.w * 1.3, lineY - beamH, key.w * 2.6, beamH)
    const since = (t - note.time) / speed
    const flash = Math.max(0, 1 - since / 0.35)
    const size = white * (2.2 + 3.2 * flash)
    ctx.globalAlpha = 0.55 + 0.45 * flash
    ctx.drawImage(sprite(note.hand), cx - size / 2, lineY - size / 2, size, size)
  }

  // Smoke: puffs rise from the key while it is held and drift away after.
  for (const note of visible) {
    const key = keys[note.pitch]
    if (!key || note.time > t) continue
    const end = Math.max(note.release, note.time + 0.05)
    const img = sprite(note.hand)
    const cx = x + key.x + key.w / 2
    const step = SMOKE_EVERY * speed
    const lastPuff = Math.floor((Math.min(t, end) - note.time) / step)
    const firstPuff = Math.max(0, Math.ceil((t - SMOKE_LIFE * speed - note.time) / step))
    for (let k = Math.min(lastPuff, firstPuff + 40); k >= firstPuff; k--) {
      const age = (t - (note.time + k * step)) / speed
      for (let j = 0; j < (k === 0 ? 5 : 1); j++) {
        const life = SMOKE_LIFE * (0.6 + 0.4 * random(note.id, k, j * 7 + 1))
        if (age < 0 || age > life) continue
        const p = age / life
        const drift = (random(note.id, k, j * 7 + 2) - 0.5) * white * 2.4
        const sway = Math.sin(age * 5 + random(note.id, k, j * 7 + 3) * 6) * white * 0.35
        const rise = fallH * (0.18 + 0.22 * random(note.id, k, j * 7 + 4)) * (1 - (1 - p) ** 2)
        const size = white * (0.9 + 2.6 * p) * (k === 0 ? 1.3 : 1)
        ctx.globalAlpha = 0.42 * (1 - p) ** 1.6
        ctx.drawImage(img, cx + drift * p + sway - size / 2, lineY - rise - size / 2, size, size)
      }
    }
  }
  ctx.globalAlpha = 1
  ctx.globalCompositeOperation = 'source-over'

  // Felt strip above the keys and a gold rail.
  const feltFill = ctx.createLinearGradient(0, lineY, 0, keyY)
  feltFill.addColorStop(0, '#d9b277')
  feltFill.addColorStop(0.25, '#5b1717')
  feltFill.addColorStop(1, '#2a0909')
  ctx.fillStyle = feltFill
  ctx.fillRect(x, lineY, w, felt)

  // White keys: ivory with a gloss on top, a shaded front lip and gaps between keys.
  const lip = keyH * 0.1
  const ivory = ctx.createLinearGradient(0, keyY, 0, keyY + keyH)
  ivory.addColorStop(0, '#d8ccb8')
  ivory.addColorStop(0.06, '#fffaf0')
  ivory.addColorStop(0.7, '#f3ebdc')
  ivory.addColorStop(1, '#e2d6c2')
  for (let p = LOW; p <= HIGH; p++) {
    const key = keys[p]!
    if (key.black) continue
    const down = pressed.get(p)
    const kx = x + key.x + unit * 0.6
    const kw = key.w - unit * 1.2
    const sink = down ? keyH * 0.03 : 0
    if (down) {
      const color = PALETTE[down.hand]
      const lit = ctx.createLinearGradient(0, keyY, 0, keyY + keyH)
      lit.addColorStop(0, color.deep)
      lit.addColorStop(0.12, color.light)
      lit.addColorStop(0.75, color.bar)
      lit.addColorStop(1, color.deep)
      ctx.fillStyle = lit
    } else {
      ctx.fillStyle = ivory
    }
    rounded(ctx, kx, keyY + sink, kw, keyH - sink - lip * 0.2, white * 0.12)
    ctx.fill()
    // The front lip shows the thickness of the key.
    ctx.fillStyle = down ? 'rgba(0, 0, 0, 0.25)' : 'rgba(120, 100, 75, 0.35)'
    ctx.fillRect(kx, keyY + keyH - lip, kw, lip * (down ? 0.5 : 1))
    // A soft gloss near the top of a resting key. It fades out before the end of the black
    // keys, so no hard edge shows below them; a lit key is already bright enough.
    if (!down) {
      const top = keyY + keyH * 0.08
      const gloss = ctx.createLinearGradient(0, top, 0, top + keyH * 0.45)
      gloss.addColorStop(0, 'rgba(255, 255, 255, 0.5)')
      gloss.addColorStop(1, 'rgba(255, 255, 255, 0)')
      ctx.fillStyle = gloss
      ctx.fillRect(kx + kw * 0.12, top, kw * 0.18, keyH * 0.45)
    }
  }

  // Black keys: glossy ebony with a bevel, a light edge and a shadow on the white keys.
  const blackH = keyH * 0.62
  for (let p = LOW; p <= HIGH; p++) {
    const key = keys[p]!
    if (!key.black) continue
    const down = pressed.get(p)
    const kx = x + key.x
    const sink = down ? blackH * 0.04 : 0
    ctx.shadowColor = 'rgba(0, 0, 0, 0.55)'
    ctx.shadowBlur = white * 0.35
    ctx.shadowOffsetX = white * 0.08
    ctx.shadowOffsetY = white * 0.12
    const ebony = ctx.createLinearGradient(0, keyY, 0, keyY + blackH)
    if (down) {
      const color = PALETTE[down.hand]
      ebony.addColorStop(0, color.deep)
      ebony.addColorStop(0.6, color.bar)
      ebony.addColorStop(1, color.deep)
    } else {
      ebony.addColorStop(0, '#3a332c')
      ebony.addColorStop(0.55, '#161210')
      ebony.addColorStop(1, '#050403')
    }
    ctx.fillStyle = ebony
    rounded(ctx, kx, keyY - felt * 0.3 + sink, key.w, blackH, key.w * 0.14)
    ctx.fill()
    ctx.shadowColor = 'transparent'
    ctx.shadowBlur = 0
    ctx.shadowOffsetX = 0
    ctx.shadowOffsetY = 0
    // The top face of the key, lighter than its slope at the front.
    const face = ctx.createLinearGradient(0, keyY, 0, keyY + blackH * 0.8)
    face.addColorStop(0, down ? 'rgba(255, 255, 255, 0.35)' : 'rgba(255, 255, 255, 0.16)')
    face.addColorStop(1, 'rgba(255, 255, 255, 0.02)')
    ctx.fillStyle = face
    rounded(ctx, kx + key.w * 0.14, keyY + sink, key.w * 0.72, blackH * 0.8, key.w * 0.1)
    ctx.fill()
    // A thin highlight on the left edge.
    ctx.fillStyle = 'rgba(255, 255, 255, 0.22)'
    ctx.fillRect(
      kx + key.w * 0.1,
      keyY + sink + blackH * 0.06,
      Math.max(1, key.w * 0.06),
      blackH * 0.7,
    )
  }

  // A soft shade under the felt gives the keys depth.
  const shadow = ctx.createLinearGradient(0, keyY, 0, keyY + keyH * 0.12)
  shadow.addColorStop(0, 'rgba(0, 0, 0, 0.35)')
  shadow.addColorStop(1, 'rgba(0, 0, 0, 0)')
  ctx.fillStyle = shadow
  ctx.fillRect(x, keyY, w, keyH * 0.12)

  // The glow of the lit keys spills onto their neighbours.
  ctx.globalCompositeOperation = 'lighter'
  for (const note of pressed.values()) {
    const key = keys[note.pitch]!
    const size = white * 3
    ctx.globalAlpha = 0.35
    ctx.drawImage(
      sprite(note.hand),
      x + key.x + key.w / 2 - size / 2,
      keyY + keyH * 0.25 - size / 2,
      size,
      size,
    )
  }
  ctx.globalAlpha = 1
  ctx.globalCompositeOperation = 'source-over'
  ctx.restore()
}

// Where the 3D keyboard is: 52 white keys of 23.5 mm centred on x = 0, the key tops at y = 24 mm,
// the front edge at z = 0 and the back edge at z = -150 mm.
const HALF_WIDTH = 611
const KEY_TOP = 24
const KEY_BACK = -150
/** Cameras that face the keyboard. The other cameras see it at a slant. */
const FRONTAL = new Set<Angle>(['pov', 'intimate'])

/** The point of the 16:9 picture, from 0 to 1, where a camera sees a point of the piano. */
function project(angle: Angle, [px, py, pz]: [number, number, number]): [number, number] {
  const [eye, look, fov] = views[angle] as unknown as [number[], number[], number]
  const f = [look[0]! - eye[0]!, look[1]! - eye[1]!, look[2]! - eye[2]!]
  const fl = Math.hypot(f[0]!, f[1]!, f[2]!)
  const fx = f[0]! / fl
  const fy = f[1]! / fl
  const fz = f[2]! / fl
  // Right = forward × up, up = right × forward, with the world up along y.
  const rl = Math.hypot(fz, fx)
  const rx = -fz / rl
  const rz = fx / rl
  const ux = -rz * fy
  const uy = rz * fx - rx * fz
  const uz = rx * fy
  const dx = px - eye[0]!
  const dy = py - eye[1]!
  const dz = pz - eye[2]!
  const depth = dx * fx + dy * fy + dz * fz
  const tan = Math.tan((fov * Math.PI) / 360)
  const nx = (dx * rx + dz * rz) / (depth * tan * (16 / 9))
  const ny = (dx * ux + dy * uy + dz * uz) / (depth * tan)
  return [(nx + 1) / 2, (1 - ny) / 2]
}

/**
 * The rectangle for the falling notes inside the picture `scene`, below `top`.
 *
 * With a camera that faces the keyboard, the drawn keyboard sits on the back edge of the 3D
 * keyboard and has its width, so every bar falls onto its own key. With a slanted camera the notes
 * stay above the whole keyboard. Returns undefined when there is too little room.
 */
export function fallsRect(angle: Angle, scale: number, scene: Rect, top: number): Rect | undefined {
  const zoom = ([u, v]: [number, number]): [number, number] => [
    0.5 + (u - 0.5) * scale,
    0.5 + (v - 0.5) * scale,
  ]
  const left = zoom(project(angle, [-HALF_WIDTH, KEY_TOP, KEY_BACK]))
  const right = zoom(project(angle, [HALF_WIDTH, KEY_TOP, KEY_BACK]))
  let x = scene.x
  let w = scene.w
  let bottom: number
  if (FRONTAL.has(angle)) {
    x = scene.x + left[0] * scene.w
    w = (right[0] - left[0]) * scene.w
    bottom = scene.y + left[1] * scene.h
  } else {
    // Leave room above the highest key for the hands.
    bottom = scene.y + (Math.min(left[1], right[1]) - 0.09) * scene.h
  }
  const h = bottom - top
  if (h < scene.h * 0.18) return undefined
  return { x, y: top, w, h }
}

/** The live overlay above the piano. It covers the whole screen area under the header. */
export function createFallsOverlay(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d')!
  let shown = false

  return {
    get shown() {
      return shown
    },
    show(value: boolean) {
      shown = value
      canvas.hidden = !value
      if (!value) ctx.clearRect(0, 0, canvas.width, canvas.height)
    },
    render(
      notes: readonly PlayedNote[],
      t: number,
      speed: number,
      shot: { angle: Angle; scale: number } | undefined,
    ) {
      if (!shown) return
      const ratio = Math.min(devicePixelRatio || 1, 2)
      const box = canvas.getBoundingClientRect()
      const w = Math.round(box.width * ratio)
      const h = Math.round(box.height * ratio)
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w
        canvas.height = h
      }
      ctx.clearRect(0, 0, w, h)
      const art = canvas.parentElement?.querySelector('#scene')?.getBoundingClientRect()
      if (!art || !shot) return
      // The header floats over the top 64 pixels of the window.
      const top = Math.max(0, 64 - box.top)
      const scene = {
        x: (art.left - box.left) * ratio,
        y: (art.top - box.top) * ratio,
        w: art.width * ratio,
        h: art.height * ratio,
      }
      const rect = fallsRect(shot.angle, shot.scale, scene, top * ratio)
      if (rect) drawFalls(ctx, rect, notes, t, speed)
    },
  }
}
