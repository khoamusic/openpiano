import {
  AudioBufferSource,
  BufferTarget,
  CanvasSource,
  Mp4OutputFormat,
  Output,
  WebMOutputFormat,
  canEncodeAudio,
  canEncodeVideo,
} from 'mediabunny'
import type { Piano } from '@openpiano/audio'
import type { View } from '@openpiano/motion'
import type { Piece } from '@openpiano/score'
import type { Stage } from '@openpiano/stage'
import { drawFalls, fallsRect } from './falling'
import type { PlayedNote } from '@openpiano/score'

export interface RenderJob {
  canvas: HTMLCanvasElement
  piano: Piano
  stage: Stage
  view: View
  title: string
  piece?: Piece
  width: number
  fps: number
  /** A bitrate multiplier: 1 is the standard quality. */
  quality?: number
  /** khoamusic fork: a 9:16 frame for TikTok and Shorts. `width` is then the frame height. */
  portrait?: boolean
  /** khoamusic fork: overlays drawn over the piano. */
  overlay?: Overlay
  from: number
  to: number
  signal: AbortSignal
  progress: (fraction: number, task: string) => void
}

export interface Overlay {
  /** The piece. A portrait video shows it above the notes. */
  title?: { name: string; composer: string }
  /** Show a title card at the start of the video. */
  titleCard?: boolean
  /** The brand logo and name in a corner. */
  logo?: HTMLImageElement
  brand?: string
  /** Falling notes above the piano. */
  falls?: readonly PlayedNote[]
  /** Draws the sheet music band at time `t`. */
  sheet?: (
    ctx: CanvasRenderingContext2D,
    rect: { x: number; y: number; w: number; h: number },
    t: number,
  ) => void
}

const SERIF = "'Newsreader', 'Iowan Old Style', Georgia, serif"
const SANS = "'DM Sans', system-ui, sans-serif"

function fitText(
  ctx: CanvasRenderingContext2D,
  text: string,
  font: (px: number) => string,
  px: number,
  max: number,
) {
  let size = px
  ctx.font = font(size)
  while (size > 8 && ctx.measureText(text).width > max) {
    size *= 0.92
    ctx.font = font(size)
  }
  return size
}

/** Draw the logo with the brand name. `align` places the group around `x`. */
function drawBrand(
  ctx: CanvasRenderingContext2D,
  logo: HTMLImageElement | undefined,
  brand: string,
  x: number,
  y: number,
  height: number,
  align: 'left' | 'center' | 'right',
) {
  const logoW = logo ? (logo.naturalWidth / logo.naturalHeight) * height : 0
  ctx.font = `500 ${height * 0.52}px ${SANS}`
  const textW = brand ? ctx.measureText(brand).width : 0
  const gap = logo && brand ? height * 0.35 : 0
  const total = logoW + gap + textW
  const left = align === 'left' ? x : align === 'center' ? x - total / 2 : x - total
  if (logo) ctx.drawImage(logo, left, y, logoW, height)
  if (brand) {
    ctx.fillStyle = '#f3e3c6'
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'left'
    ctx.fillText(brand, left + logoW + gap, y + height * 0.53)
  }
}

/** The title card: full strength for 2.5 seconds, then a 1 second fade. */
function drawTitle(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  seconds: number,
  overlay: Overlay,
) {
  const title = overlay.title
  if (!title || !overlay.titleCard || seconds > 3.5) return
  const alpha = seconds < 2.5 ? 1 : 1 - (seconds - 2.5)
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.fillStyle = 'rgba(6, 5, 4, 0.82)'
  ctx.fillRect(0, 0, W, H)
  const unit = Math.min(W, H)
  const cy = H * 0.47
  const logoH = unit * 0.16
  if (overlay.logo) {
    const lw = (overlay.logo.naturalWidth / overlay.logo.naturalHeight) * logoH
    ctx.drawImage(overlay.logo, W / 2 - lw / 2, cy - logoH * 1.9, lw, logoH)
  }
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = '#fff4e2'
  fitText(ctx, title.name, (px) => `500 ${px}px ${SERIF}`, unit * 0.085, W * 0.86)
  ctx.fillText(title.name, W / 2, cy)
  if (title.composer) {
    ctx.fillStyle = '#e9c58d'
    fitText(ctx, title.composer, (px) => `400 ${px}px ${SANS}`, unit * 0.042, W * 0.8)
    ctx.fillText(title.composer, W / 2, cy + unit * 0.085)
  }
  if (overlay.brand) {
    ctx.fillStyle = 'rgba(243, 227, 198, 0.75)'
    ctx.font = `500 ${unit * 0.03}px ${SANS}`
    ctx.fillText(overlay.brand, W / 2, cy + unit * 0.17)
  }
  ctx.restore()
}

const SAMPLE_CREDIT =
  'Piano samples from Accurate-Salamander Grand Piano V6.3 (Chisato Yamauchi, Hiroharu Narikawa, Jeff Learman), ' +
  'adapted from Salamander Grand Piano V3 by Alexander Holm. CC BY 3.0. ' +
  'https://archive.org/details/SalamanderGrandPianoV3 https://creativecommons.org/licenses/by/3.0/'

export async function makeMovie(job: RenderJob) {
  const { signal, width, canvas, piano, stage, from, to, progress, piece } = job
  const fps = job.fps
  const speed = piano.speed
  // The stage always draws 16:9. A portrait video places it inside a 9:16 frame.
  const portrait = !!job.portrait
  const outW = portrait ? Math.round((width * 9) / 16 / 2) * 2 : width
  const outH = portrait ? width : (width * 9) / 16
  const stageW = outW
  const stageH = Math.round((stageW * 9) / 16 / 2) * 2
  const overlay = job.overlay ?? {}
  const duration = (to - from) / speed
  const baseRate =
    (width >= 3840 ? 36_000_000 : width >= 1920 ? 13_000_000 : 6_500_000) * (job.quality ?? 1)
  const videoRate = Math.round(baseRate * Math.sqrt(fps / 24))
  const audioRate = 192_000
  const video = { width: outW, height: outH, frameRate: fps, bitrate: videoRate }
  const audio = { sampleRate: 48000, numberOfChannels: 2, bitrate: audioRate }
  const mp4 = (await canEncodeVideo('avc', video)) && (await canEncodeAudio('aac', audio))
  if (!mp4 && !((await canEncodeVideo('vp9', video)) && (await canEncodeAudio('opus', audio)))) {
    throw Error('This browser cannot encode this size. Try 720p in a recent version of Chrome.')
  }
  if (duration <= 0) throw Error('Choose a point before the end of the score.')
  if ((duration * videoRate) / 8 > 1_200_000_000) {
    throw Error('This video is large. Choose a shorter range or a smaller size.')
  }
  await stage.ready
  signal.throwIfAborted()
  stage.size(stageW, stageH)
  const frame = document.createElement('canvas')
  frame.width = outW
  frame.height = outH
  const ctx = frame.getContext('2d')!
  await document.fonts.ready
  const output = new Output({
    format: mp4 ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : new WebMOutputFormat(),
    target: new BufferTarget(),
  })
  const source = new CanvasSource(frame, {
    codec: mp4 ? 'avc' : 'vp9',
    bitrate: videoRate,
    keyFrameInterval: 2,
  })
  const soundtrack = new AudioBufferSource({ codec: mp4 ? 'aac' : 'opus', bitrate: audioRate })
  output.addVideoTrack(source, { frameRate: fps })
  output.addAudioTrack(soundtrack)
  const comment = piece
    ? `${SAMPLE_CREDIT} MIDI sequence by ${piece.author} (${piece.source}), ${piece.license}, ${piece.licenseUrl}`
    : SAMPLE_CREDIT
  output.setMetadataTags({ title: job.title, comment })
  const brandH = Math.round(Math.min(outW, outH) * 0.05)
  function compose(
    ctx: CanvasRenderingContext2D,
    scene: HTMLCanvasElement,
    t: number,
    seconds: number,
  ) {
    ctx.fillStyle = '#060504'
    ctx.fillRect(0, 0, outW, outH)
    if (!portrait) {
      ctx.drawImage(scene, 0, 0, outW, outH)
      if (overlay.sheet) {
        overlay.sheet(ctx, { x: outW * 0.03, y: outH * 0.025, w: outW * 0.94, h: outH * 0.3 }, t)
      }
      if (overlay.falls) {
        const shot = stage.shotAt(t, job.view)
        const rect = fallsRect(shot.angle, shot.scale, { x: 0, y: 0, w: outW, h: outH }, 0)
        if (rect) drawFalls(ctx, rect, overlay.falls, t, speed)
      }
      if (overlay.logo || overlay.brand) {
        ctx.save()
        ctx.globalAlpha = 0.85
        drawBrand(
          ctx,
          overlay.logo,
          overlay.brand ?? '',
          outW - brandH * 0.8,
          brandH * 0.7,
          brandH,
          'right',
        )
        ctx.restore()
      }
    } else {
      // Top: title. Middle: falling notes. Then the piano. Bottom: brand.
      const head = Math.round(outH * 0.12)
      const fallsH = overlay.falls ? Math.round(outH * 0.4) : 0
      const sheetH = overlay.sheet ? Math.round(outH * 0.27) : 0
      const sceneY = overlay.falls
        ? head + fallsH
        : overlay.sheet
          ? head + sheetH + Math.round(outH * 0.04)
          : Math.round((outH - stageH) / 2)
      ctx.drawImage(scene, 0, sceneY, outW, stageH)
      if (overlay.sheet) {
        overlay.sheet(ctx, { x: outW * 0.03, y: head, w: outW * 0.94, h: sheetH }, t)
      }
      if (overlay.falls) {
        drawFalls(ctx, { x: 0, y: head, w: outW, h: fallsH }, overlay.falls, t, speed, false)
      }
      const title = overlay.title
      if (title) {
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillStyle = '#fff4e2'
        fitText(ctx, title.name, (px) => `500 ${px}px ${SERIF}`, outW * 0.065, outW * 0.88)
        ctx.fillText(title.name, outW / 2, head * 0.42)
        if (title.composer) {
          ctx.fillStyle = '#e9c58d'
          fitText(ctx, title.composer, (px) => `400 ${px}px ${SANS}`, outW * 0.036, outW * 0.8)
          ctx.fillText(title.composer, outW / 2, head * 0.78)
        }
      }
      if (overlay.logo || overlay.brand) {
        const bottom = sceneY + stageH
        const y = bottom + (outH - bottom) / 2 - brandH * 0.75
        drawBrand(ctx, overlay.logo, overlay.brand ?? '', outW / 2, y, brandH * 1.5, 'center')
      }
    }
    drawTitle(ctx, outW, outH, seconds, overlay)
  }
  await output.start()
  try {
    progress(0, 'Rendering audio')
    const samples = await piano.render({ from, to, speed, sampleRate: 48000, signal })
    signal.throwIfAborted()
    await soundtrack.add(samples)
    soundtrack.close()
    const count = Math.ceil(duration * fps)
    for (let i = 0; i < count; i++) {
      signal.throwIfAborted()
      const t = from + (i * speed) / fps
      stage.frame(t, job.view, (0.5 * speed) / fps)
      compose(ctx, canvas, t, i / fps)
      // Keep the last frame on the same grid. A shorter interval can
      // round down to zero when the container uses one tick per frame.
      await source.add(i / fps, 1 / fps)
      if (i % 4 === 0) {
        progress((i + 1) / count, 'Rendering video')
        await new Promise<void>((r) => setTimeout(r, 0))
      }
    }
    progress(1, 'Saving video')
    signal.throwIfAborted()
    await output.finalize()
    const type = mp4 ? 'video/mp4' : 'video/webm'
    return { blob: new Blob([output.target.buffer!], { type }), extension: mp4 ? 'mp4' : 'webm' }
  } catch (err) {
    if (output.state === 'started') await output.cancel()
    throw err
  }
}
