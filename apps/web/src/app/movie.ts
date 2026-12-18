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
  from: number
  to: number
  signal: AbortSignal
  progress: (fraction: number, task: string) => void
}

const SAMPLE_CREDIT =
  'Piano samples from Accurate-Salamander Grand Piano V6.3 (Chisato Yamauchi, Hiroharu Narikawa, Jeff Learman), ' +
  'adapted from Salamander Grand Piano V3 by Alexander Holm. CC BY 3.0. ' +
  'https://archive.org/details/SalamanderGrandPianoV3 https://creativecommons.org/licenses/by/3.0/'

export async function makeMovie(job: RenderJob) {
  const { signal, width, canvas, piano, stage, from, to, progress, piece } = job
  const fps = job.fps
  const speed = piano.speed
  const height = (width * 9) / 16
  const duration = (to - from) / speed
  const baseRate =
    (width >= 3840 ? 36_000_000 : width >= 1920 ? 13_000_000 : 6_500_000) * (job.quality ?? 1)
  const videoRate = Math.round(baseRate * Math.sqrt(fps / 24))
  const audioRate = 192_000
  const video = { width, height, frameRate: fps, bitrate: videoRate }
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
  stage.size(width, height)
  const output = new Output({
    format: mp4 ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : new WebMOutputFormat(),
    target: new BufferTarget(),
  })
  const source = new CanvasSource(canvas, {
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
      stage.frame(from + (i * speed) / fps, job.view, (0.5 * speed) / fps)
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
