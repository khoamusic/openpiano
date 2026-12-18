import { parseMidi } from '@openpiano/score'
import type { MidiScore, PlayedNote } from '@openpiano/score'
import { planPerformance } from '@openpiano/fingering'

export interface WorkerRequest {
  bytes: ArrayBuffer
  name: string
  /** Semitones to move every note (khoamusic fork). */
  transpose?: number
  /** A score read from MusicXML on the main thread (khoamusic fork). */
  score?: MidiScore
}

export type WorkerResponse =
  { score: MidiScore; notes: PlayedNote[]; skipped: number } | { error: string }

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  try {
    const score = event.data.score ?? parseMidi(event.data.bytes, event.data.name)
    const shift = Math.round(event.data.transpose ?? 0)
    if (shift) {
      // Keep the notes that stay on the 88 keys and number them again in order.
      score.notes = score.notes
        .map((note) => ({ ...note, pitch: note.pitch + shift }))
        .filter((note) => note.pitch >= 21 && note.pitch <= 108)
      score.notes.forEach((note, index) => (note.id = index))
    }
    const performance = planPerformance(score.notes, score.pedals)
    if (!performance.notes.length) throw new Error('No piano notes fit on the keyboard.')
    const response: WorkerResponse = {
      score,
      notes: performance.notes,
      skipped: performance.unplayed.length,
    }
    self.postMessage(response)
  } catch (err) {
    const response: WorkerResponse = {
      error: err instanceof Error ? err.message : 'Cannot read this file.',
    }
    self.postMessage(response)
  }
}
