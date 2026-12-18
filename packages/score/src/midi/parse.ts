import type { Note, Pedal, Score } from '../types'

export interface MidiScore extends Score {
  warnings: string[]
  /** The first tempo of the file in quarter notes per minute, when the file uses tempo. */
  bpm?: number
  /** The first time signature of the file, as [beats, beat unit], for example [3, 4]. */
  meter?: [number, number]
}

// A short tail lets the last dampers and the room come to rest.
const tail = 1.5

class Reader {
  private position = 0
  private readonly bytes: Uint8Array
  constructor(bytes: Uint8Array) {
    this.bytes = bytes
  }

  get done() {
    return this.position === this.bytes.length
  }

  byte() {
    if (this.done) throw new Error('The MIDI file ends inside an event.')
    return this.bytes[this.position++]
  }

  number(length: number) {
    let value = 0
    while (length--) value = 256 * value + this.byte()
    return value
  }

  variable() {
    let value = 0
    for (let i = 0; i < 4; i++) {
      const next = this.byte()
      value = 128 * value + (next & 127)
      if (next < 128) return value
    }
    throw new Error('The MIDI file contains an invalid event length or time.')
  }

  take(count: number) {
    const end = this.position + count
    if (end > this.bytes.length) throw new Error('Part of the MIDI file is missing.')
    const bytes = this.bytes.subarray(this.position, end)
    this.position = end
    return bytes
  }
}

interface Event {
  tick: number
  track: number
  // Use FF for tempo, with microseconds per quarter note in `value`.
  status: number
  key: number
  value: number
}

function clean(value: string) {
  return value
    .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .trim()
    .slice(0, 128)
}

function readTrack(reader: Reader, track: number, events: Event[]) {
  let name = ''
  let tick = 0
  let running = 0
  let ended = false
  let meter: [number, number] | undefined
  while (!reader.done) {
    tick += reader.variable()
    const first = reader.byte()
    if (first >= 128) running = first < 240 ? first : 0
    if (first === 255) {
      const type = reader.byte()
      const payload = reader.take(reader.variable())
      if (type === 47) {
        ended = true
        break
      }
      if (type === 3 && track === 0 && !name) {
        const decoded = new TextDecoder().decode(payload.subarray(0, 512))
        name = clean(decoded)
      }
      if (type === 88 && payload.length >= 2 && !meter && payload[0]! > 0 && payload[1]! < 7) {
        meter = [payload[0]!, 2 ** payload[1]!]
      }
      if (type === 81) {
        const tempo = payload.length === 3 ? new Reader(payload).number(3) : 0
        if (!tempo) throw new Error('The MIDI file contains an invalid tempo.')
        events.push({ tick, track, status: 255, key: 0, value: tempo })
      }
    } else if (first === 240 || first === 247) {
      reader.take(reader.variable())
    } else {
      if (!running) throw new Error('The MIDI file contains an invalid event status.')
      const command = running >> 4
      const key = first < 128 ? first : reader.byte()
      const value = command === 12 || command === 13 ? 0 : reader.byte()
      if (key > 127 || value > 127) throw new Error('The MIDI event has invalid data.')
      const relevantControl =
        command === 11 && (key === 64 || key === 120 || key === 121 || key >= 123)
      if (command === 8 || command === 9 || relevantControl) {
        events.push({ tick, track, status: running, key, value })
      }
    }
    if (events.length > 1000000) throw new Error('This MIDI file has more than one million events.')
  }
  return { name, tick, ended, meter }
}

function timeUnit(division: number) {
  if (!division) throw new Error('The MIDI file has no timing resolution.')
  if (division < 0x8000) return 0
  // SMPTE uses a signed frame code. Code -29 denotes 29.97 drop frame.
  const code = 256 - (division >> 8)
  const subframes = division & 255
  if (![24, 25, 29, 30].includes(code) || subframes === 0) {
    throw new Error('The MIDI file has an invalid frame rate.')
  }
  return 1 / ((code === 29 ? 30000 / 1001 : code) * subframes)
}

function titleFor(name: string, fileName: string) {
  const stem = clean(fileName.replace(/^.*[\\/]/, '').replace(/\.(midi?|kar)$/i, ''))
  if (
    !name ||
    /^(tempo( track)?|conductor|piano|grand piano|untitled|track[ _-]*\d*)$/i.test(name)
  ) {
    return stem || 'Untitled'
  }
  return name
}

/** Read a Standard MIDI File. All output times are in score seconds. */
export function parseMidi(data: ArrayBuffer, fileName: string): MidiScore {
  if (data.byteLength > 64 * 1024 * 1024) throw new Error('Choose a MIDI file smaller than 64 MB.')
  const file = new Reader(new Uint8Array(data))
  if (data.byteLength < 14 || file.number(4) !== 0x4d546864) {
    throw new Error('Choose a Standard MIDI File (.mid or .midi).')
  }
  const header = new Reader(file.take(file.number(4)))
  const format = header.number(2)
  const count = header.number(2)
  const division = header.number(2)
  if (format !== 0 && format !== 1) throw new Error('Use a MIDI format 0 or 1 file.')
  if (!count || (!format && count !== 1)) throw new Error('The MIDI track count is invalid.')
  const fixedStep = timeUnit(division)
  const events: Event[] = []
  const warnings: string[] = []
  let tracks = 0
  let title = ''
  let meter: [number, number] | undefined
  let lastTick = 0
  let missingEnd = false
  while (tracks < count) {
    if (file.done) throw new Error('A MIDI track is missing.')
    const id = file.number(4)
    const bytes = file.take(file.number(4))
    if (id !== 0x4d54726b) continue
    const info = readTrack(new Reader(bytes), tracks++, events)
    title ||= info.name
    meter ??= info.meter
    lastTick = Math.max(lastTick, info.tick)
    missingEnd ||= !info.ended
  }
  if (missingEnd) warnings.push('A track has no end marker.')

  events.sort((a, b) => a.tick - b.tick)
  const hasMelody = events.some(
    ({ status, value }) => status >> 4 === 9 && status !== 153 && value > 0,
  )
  const attacks: Note[] = []
  const pedals: Pedal[] = []
  const held = Array.from({ length: 16 }, () => new Map<number, Note[]>())
  const damper = new Map<number, number>()
  let outside = 0
  let percussion = 0
  let seconds = 0
  let previousTick = 0
  let step = fixedStep || 0.5 / division
  let firstTempo = 0
  function lift(channel: number) {
    const start = damper.get(channel)
    if (start == null) return
    if (seconds > start) pedals.push({ time: start, duration: seconds - start, channel })
    damper.delete(channel)
  }
  function releaseAll(channel: number, minimum = 0.001) {
    for (const queue of held[channel].values()) {
      for (const note of queue) note.duration = Math.max(minimum, seconds - note.time)
    }
    held[channel].clear()
  }

  // Integrate the tempo once across all tracks. Keep physical key releases
  // separate from the damper pedal so the player can move to another key.
  for (const { tick, status, key, value, track } of events) {
    seconds += (tick - previousTick) * step
    previousTick = tick
    if (status === 255) {
      if (!fixedStep) step = value / 1000000 / division
      if (!firstTempo) firstTempo = value
      continue
    }
    const channel = status & 15
    const command = status >> 4
    if (hasMelody && channel === 9) {
      if (command === 9 && value > 0) percussion++
      continue
    }
    if (command === 11) {
      if (key === 64 && value >= 64) {
        if (!damper.has(channel)) damper.set(channel, seconds)
      } else if (key === 64 || key === 120 || key === 121) {
        lift(channel)
      }
      if (key === 120 || key >= 123) releaseAll(channel)
      continue
    }
    const attack = command === 9 && value > 0
    if (key < 21 || key > 108) {
      if (attack) outside++
      continue
    }
    const active = held[channel]
    const queue = active.get(key) ?? []
    if (attack) {
      if (queue.length >= 256) throw new Error('Too many notes overlap on one key.')
      const note = {
        id: 0,
        pitch: key,
        time: seconds,
        duration: 0,
        velocity: value / 127,
        channel,
        track,
      }
      attacks.push(note)
      queue.push(note)
      active.set(key, queue)
    } else if (queue.length) {
      const index = Math.max(
        0,
        queue.findIndex((note) => note.track === track),
      )
      const [note] = queue.splice(index, 1)
      note.duration = Math.max(0.001, seconds - note.time)
      if (!queue.length) active.delete(key)
    }
  }

  if (!attacks.length) throw new Error('No notes are in the 88-key piano range (A0 to C8).')
  if (outside)
    warnings.push(`Skipped ${outside} ${outside === 1 ? 'note' : 'notes'} outside A0 to C8.`)
  if (percussion) warnings.push('Skipped the percussion part on MIDI channel 10.')
  seconds += (lastTick - previousTick) * step
  if (held.some((keys) => keys.size))
    warnings.push('Some notes have no release. They stop at the end.')
  for (let channel = 0; channel < 16; channel++) {
    releaseAll(channel, 0.25)
    lift(channel)
  }

  // Two staves can share a unison. A physical key has only one hammer.
  const notes: Note[] = []
  let duration = 0
  attacks.sort((a, b) => a.time - b.time || a.pitch - b.pitch)
  for (const note of attacks) {
    duration = Math.max(duration, note.time + note.duration)
    const last = notes.at(-1)
    if (last && last.time === note.time && last.pitch === note.pitch) {
      last.velocity = Math.max(last.velocity, note.velocity)
      last.duration = Math.max(last.duration, note.duration)
    } else {
      note.id = notes.length
      notes.push(note)
    }
  }
  pedals.sort((a, b) => a.time - b.time || a.channel - b.channel)
  for (const pedal of pedals) duration = Math.max(duration, pedal.time + pedal.duration)
  const bpm = fixedStep ? undefined : firstTempo ? 60000000 / firstTempo : 120
  return {
    notes,
    pedals,
    title: titleFor(title, fileName),
    duration: duration + tail,
    warnings,
    ...(bpm ? { bpm } : {}),
    ...(meter ? { meter } : {}),
  }
}
