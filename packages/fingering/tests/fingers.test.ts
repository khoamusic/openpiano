import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import type { Note } from '@openpiano/score'
import { assign } from '../src/fingers'
import { groupAttacks } from '../src/attacks'
import { line } from './fixtures'

function digits(notes: Note[], left = false) {
  return assign(left ? 'left' : 'right', groupAttacks(notes), [])
    .sort((a, b) => a.time - b.time || a.pitch - b.pitch)
    .map((note) => note.finger)
    .join('')
}

test('Chords use a stable shape with no crossing', () => {
  assert.equal(digits(line([[60, 64, 67]])), '135')
  assert.equal(digits(line([[64, 67, 72]])), '125')
  assert.equal(digits(line([[67, 72, 76]])), '135')
  assert.equal(digits(line([[60, 64, 67, 72]])), '1235')
  assert.equal(digits(line([[48, 52, 55, 60]]), true), '5421')
  assert.equal(digits(line([[48, 55, 60]]), true), '521')
})

test('A stream of repeated notes alternates two fingers (khoamusic fork)', () => {
  assert.equal(digits(line(Array(9).fill(60), 0.09)), '121212121')
  assert.equal(digits(line(Array(9).fill(60), 0.3)), '121212121')
  // Notes a whole second apart are separate strikes: one finger is fine.
  assert.match(digits(line(Array(4).fill(60), 1)), /^([123])\1{3}$/)
})

test('Short groups of repeated notes walk across the fingers (khoamusic fork)', () => {
  assert.equal(digits(line([74, 74, 74, 74, 76], 0.25)), '54323')
  assert.equal(digits(line([67, 67, 67, 65], 0.25)), '2343')
  assert.equal(digits(line([71, 71, 70, 70, 69, 69], 0.2)), '232323')
})

test('A trill stays under two fingers', () => {
  assert.equal(digits(line([60, 62, 60, 62, 60, 62], 0.09)), '232323')
  assert.equal(digits(line([60, 62, 60, 62, 60, 62], 0.09), true), '323232')
})

test('A held note leaves the other fingers free for a moving voice', () => {
  const notes = line([60, 64, 65, 67, 65, 64], 0.2)
  notes[0].duration = 2
  assert.match(digits(notes), /^1[2345]{5}$/)
})

test('Alberti bass returns to the same fingers', () => {
  const notes = line([48, 55, 52, 55, 48, 55, 52, 55], 0.14)
  assert.equal(digits(notes, true), '51315131')
})

test('Keep the thumb free to pass under a chord on two black keys', () => {
  const phrase = line([67, [63, 66], 69, 75, 78, 81], 0.34, 0.325)
  const hand = digits(phrase)
  assert.notEqual(hand[1], '1')
  assert.equal(hand[3], '1')
})

test('The fingers stay in order as a broken chord goes up', () => {
  const phrase = line([70, 65, [63, 67], 70, 75, 74, 72, 70, 69], 0.4, 0.37)
  const hand = digits(phrase)
  // The top note of the chord goes from G to B flat and then E flat.
  assert.ok(hand[3] < hand[4] && hand[4] < hand[5], hand)
})

test('The thumb stays below the other fingers at the turn of a broken chord', () => {
  const phrase = line([75, 72, 67, 63, 67, 72, 75, 67], 0.2, 0.19)
  const hand = digits(phrase)
  assert.ok(hand[2] > hand[3] && hand[4] > hand[3], hand)
})

function checkDirections(row: number[], right: string, left: string) {
  for (const step of [0.1, 0.32]) {
    for (const isLeft of [false, true]) {
      const expected = isLeft ? left : right
      assert.equal(digits(line(row, step), isLeft), expected)
      assert.equal(digits(line([...row].reverse(), step), isLeft), [...expected].reverse().join(''))
    }
  }
}

test('Two octaves of C major repeat the thumb positions in both hands', () => {
  const scale = [60, 62, 64, 65, 67, 69, 71, 72, 74, 76, 77, 79, 81, 83, 84]
  checkDirections(scale, '123123412312345', '543213214321321')
})

test('The thumb passes on white keys in each major scale', () => {
  const major = [0, 2, 4, 5, 7, 9, 11, 12]
  for (let key = 60; key < 72; key++) {
    const pitches = major.map((n) => key + n)
    for (const hand of [false, true]) {
      const fingers = digits(line(pitches), hand)
      assert.equal(fingers.slice(1, -1).includes('5'), false)
      for (let i = 0; i < pitches.length; i++) {
        if ([1, 3, 6, 8, 10].includes(pitches[i] % 12)) assert.notEqual(fingers[i], '1')
      }
    }
  }
})

test('The middle finger takes each black key in a chromatic scale', () => {
  const row = Array.from({ length: 13 }, (_, i) => 60 + i)
  checkDirections(row, '1313123131312', '1313213131321')
})

test('An arpeggio uses a regular group of fingers for each octave', () => {
  checkDirections([60, 64, 67, 72, 76, 79, 84], '1231235', '5421421')
  checkDirections([63, 67, 70, 75, 79, 82, 87], '2124124', '2142142')
})
