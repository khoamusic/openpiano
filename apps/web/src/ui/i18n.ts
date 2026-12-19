/**
 * Vietnamese interface layer (khoamusic fork).
 *
 * The upstream app writes all its labels in English. Instead of editing every
 * string in the upstream files (which would make "Sync fork" painful), this
 * module watches the page and swaps known English labels for Vietnamese ones.
 * Switching back to English restores the original text.
 */

export type Lang = 'vi' | 'en'

const STORAGE_KEY = 'openpiano-lang'

/** Exact labels, keyed by the English text with collapsed whitespace. */
const WORDS: Record<string, string> = {
  // Header and transport
  'Open MIDI': 'Mở MIDI',
  'Open a MIDI file': 'Mở một file MIDI',
  'Export video': 'Xuất video',
  About: 'Giới thiệu',
  'About KhoaPiano': 'Giới thiệu KhoaPiano',
  'A 3D upright piano in the browser, prepared by Khoa Music for music lessons. Open any MIDI file, change the tempo, and export the performance as an MP4 video.':
    'Đàn piano đứng 3D chạy ngay trên trình duyệt, do Khoa Music biên soạn cho giờ học âm nhạc. Mở file MIDI bất kỳ, chỉnh tempo và xuất phần trình diễn thành video MP4.',
  'Prepared by': 'Biên soạn',
  'Source code & license': 'Nguồn gốc & giấy phép',
  'Based on the open-source project': 'Phát triển từ dự án mã nguồn mở',
  'by Xueqiao Xu (qiao) and the OpenPiano Contributors,':
    'của tác giả Xueqiao Xu (qiao) và các cộng tác viên OpenPiano,',
  'MIT License': 'giấy phép MIT',
  'Sound, music and 3D model credits are listed below.':
    'Nguồn tiếng đàn, bản nhạc và mô hình 3D ghi ở bên dưới.',
  'Original source': 'Mã nguồn gốc',
  'KhoaPiano source': 'Mã nguồn KhoaPiano',
  'Piano sound license': 'Giấy phép tiếng đàn',
  'View on GitHub': 'Xem trên GitHub',
  'GitHub repository': 'Kho mã trên GitHub',
  Play: 'Phát',
  Pause: 'Tạm dừng',
  'Next piece': 'Bài tiếp theo',
  'Previous piece': 'Bài trước',
  Seek: 'Tua',
  Mute: 'Tắt tiếng',
  Unmute: 'Bật tiếng',
  Volume: 'Âm lượng',
  Speed: 'Tốc độ',
  'Fine tune': 'Chỉnh mịn',
  Practice: 'Luyện tập',
  'Both hands': 'Cả hai tay',
  'Right hand': 'Tay phải',
  'Left hand': 'Tay trái',
  'Transpose (semitones)': 'Dịch giọng (nửa cung)',
  'Lower by a semitone': 'Hạ nửa cung',
  'Raise by a semitone': 'Nâng nửa cung',
  'Count-in before playing': 'Đếm nhịp trước khi đàn',
  'Falling notes': 'Nốt rơi',
  'Sheet music': 'Bản nhạc',
  Nothing: 'Không',
  'Show above the piano': 'Hiện phía trên đàn',
  'Above the piano': 'Phía trên đàn',
  'Open a MusicXML file (MuseScore: File → Export → MusicXML) to show the sheet music.':
    'Mở file MusicXML (trong MuseScore: File → Export → MusicXML) để hiện bản nhạc.',
  'This sheet has no notes to play.': 'Bản nhạc này không có nốt nào để đàn.',
  Frame: 'Khung hình',
  'Landscape 16:9 (YouTube)': 'Ngang 16:9 (YouTube)',
  'Portrait 9:16 (TikTok, Shorts)': 'Dọc 9:16 (TikTok, Shorts)',
  'Title at the start': 'Tiêu đề đầu video',
  'Khoa Music logo': 'Logo Khoa Music',
  Camera: 'Góc máy',
  Hands: 'Bàn tay',
  'Show the hands': 'Hiện bàn tay',
  'Hide the hands': 'Ẩn bàn tay',
  Cinematic: 'Điện ảnh',
  'Exit cinematic': 'Thoát chế độ điện ảnh',
  'Full screen': 'Toàn màn hình',
  'Exit full screen': 'Thoát toàn màn hình',
  // Camera views
  Auto: 'Tự động',
  Treble: 'Bè cao',
  Bass: 'Bè trầm',
  'Key level': 'Ngang phím',
  Action: 'Bộ máy đàn',
  Overhead: 'Từ trên cao',
  'First person': 'Góc người chơi',
  'Switch cameras automatically with the music': 'Tự đổi góc máy theo nhạc',
  // Library
  Pieces: 'Danh sách bài',
  'Choose a piece': 'Chọn bài',
  'Find a composer or a piece': 'Tìm tác giả hoặc tên bài',
  'No piece matches.': 'Không tìm thấy bài nào.',
  // Agent mode
  'Agent mode': 'Chế độ AI',
  'Agent connected': 'AI đã kết nối',
  'Agent playing': 'AI đang chơi',
  'Enter Agent mode': 'Vào chế độ AI',
  'Return to Agent mode': 'Quay lại chế độ AI',
  'Switch to manual mode': 'Chuyển sang điều khiển tay',
  'Switch to manual player controls': 'Chuyển sang điều khiển tay',
  Manual: 'Thủ công',
  Agent: 'AI',
  // Export dialog
  Resolution: 'Độ phân giải',
  'Frame rate': 'Số hình/giây',
  Quality: 'Chất lượng',
  Low: 'Thấp',
  Standard: 'Vừa',
  High: 'Cao',
  'Very high': 'Rất cao',
  Range: 'Đoạn xuất',
  'Entire piece': 'Cả bài',
  '10 seconds from here': '10 giây từ chỗ đang dừng',
  'From here to the end': 'Từ chỗ đang dừng đến hết bài',
  'Your browser creates the video on this device. Leave the tab open.':
    'Trình duyệt tự dựng video ngay trên máy này. Hãy để nguyên tab cho đến khi xong.',
  'Render video': 'Dựng video',
  'Save video': 'Lưu video',
  'Preparing video': 'Đang chuẩn bị video',
  'Rendering audio': 'Đang dựng âm thanh',
  'Rendering video': 'Đang dựng hình',
  'Saving video': 'Đang lưu video',
  'MP4 ready': 'Đã xong MP4',
  'WEBM ready': 'Đã xong WEBM',
  Stereo: 'Âm thanh stereo',
  Muted: 'Tắt tiếng',
  // Common buttons
  Close: 'Đóng',
  Cancel: 'Huỷ',
  Copy: 'Sao chép',
  Copied: 'Đã chép',
  'Copy failed': 'Chép không được',
  'Copy link': 'Chép liên kết',
  'Copy MCP config': 'Chép cấu hình MCP',
  // Status and drop zone
  'Preparing the piano': 'Đang chuẩn bị đàn',
  'Reading the score': 'Đang đọc bản nhạc',
  'Drop your MIDI file': 'Thả file MIDI vào đây',
  'The file stays on this device.': 'File chỉ nằm trên máy của bạn, không tải lên mạng.',
  // About dialog
  'An open-front 3D concert upright piano for the browser. Drop any MIDI file, explore 332 classical works, or let an AI agent play live over WebMCP and MCP.':
    'Cây đàn piano đứng 3D mở mặt trước, chạy ngay trên trình duyệt. Thả vào bất kỳ file MIDI nào, nghe 332 tác phẩm cổ điển, hoặc để AI chơi trực tiếp qua WebMCP và MCP.',
  Sound: 'Âm thanh',
  Motion: 'Chuyển động',
  Privacy: 'Riêng tư',
  Agents: 'AI',
  '48 kHz lossless Salamander Grand': 'Đàn Salamander Grand 48 kHz không nén',
  'Biomechanical fingering & 88-key action': 'Ngón tay mô phỏng thật & bộ máy 88 phím',
  '100% local MIDI, zero uploads': 'MIDI xử lý 100% trên máy, không tải lên',
  'Current score': 'Bản nhạc hiện tại',
  Score: 'Bản nhạc',
  'Music credits': 'Nguồn bản nhạc',
  'Model credits': 'Nguồn mô hình 3D',
  'Full guide': 'Hướng dẫn đầy đủ',
  'Connect an AI agent (MCP)': 'Kết nối AI (MCP)',
  Add: 'Thêm',
  // Messages
  'Cannot read this file.': 'Không đọc được file này.',
  'This file could not load. Choose a MIDI file.':
    'Không mở được file này. Hãy chọn một file MIDI.',
  'Cannot read the score. Try a different MIDI file.':
    'Không đọc được bản nhạc. Hãy thử file MIDI khác.',
  'No piano notes fit on the keyboard.': 'Không có nốt nào nằm trong phạm vi bàn phím.',
  'Choose a Standard MIDI File (.mid or .midi).': 'Hãy chọn file MIDI chuẩn (.mid hoặc .midi).',
  'Drop one MIDI file at a time.': 'Mỗi lần chỉ thả một file MIDI.',
  'Export failed. Try a smaller size.': 'Xuất video không được. Hãy thử độ phân giải nhỏ hơn.',
  'This browser cannot encode this size. Try 720p in a recent version of Chrome.':
    'Trình duyệt không xuất được cỡ này. Hãy thử 720p trên Chrome bản mới.',
  'This video is large. Choose a shorter range or a smaller size.':
    'Video quá lớn. Hãy chọn đoạn ngắn hơn, độ phân giải hoặc chất lượng thấp hơn.',
  'Choose a point before the end of the score.': 'Hãy chọn vị trí trước khi bài kết thúc.',
  'The player makes a video now. Try again later.': 'Đang xuất video, hãy thử lại sau.',
  'The piano sounds could not load.': 'Không tải được tiếng đàn.',
  'This browser could not play the audio.': 'Trình duyệt không phát được âm thanh.',
  'Some cameras could not load. Reload to try again.':
    'Một số góc máy không tải được. Hãy tải lại trang.',
  'The piano needs WebGL 2. Enable hardware acceleration and reload.':
    'Đàn cần WebGL 2. Hãy bật tăng tốc phần cứng trong trình duyệt rồi tải lại trang.',
  'This piece could not load. Try again.': 'Không tải được bài này. Hãy thử lại.',
  'An agent sent this music. Select Play to hear it.': 'AI vừa gửi bản nhạc. Bấm Phát để nghe.',
}

/** Keyboard key names shown in tooltips such as "Play (Space)". */
const KEYS: Record<string, string> = { Space: 'phím cách' }

/** Labels with numbers or names inside them. */
const PATTERNS: [RegExp, (m: RegExpMatchArray) => string][] = [
  [/^Speed: (.+)$/, (m) => 'Tốc độ: ' + m[1]],
  [/^Camera: (.+)$/, (m) => 'Góc máy: ' + (word(m[1]!) ?? m[1])],
  [/^([\d.,]+) notes?$/, (m) => m[1] + ' nốt'],
  [/^original (.+)$/, (m) => 'gốc ' + m[1]],
  [/^MIDI by$/, () => 'MIDI của'],
  [
    /^The hands do not play (\d+) notes? that/,
    (m) =>
      `Bàn tay không bấm ${m[1]} nốt (trùng phím, quá xa hoặc quá nhanh). Âm thanh vẫn có đủ các nốt đó.`,
  ],
  [/^Could not load the (.+)$/, (m) => 'Không tải được ' + m[1]],
  // A tooltip with a shortcut: "Mute (M)" or "Play (Space)".
  [
    /^(.+) \(([^()]+)\)$/,
    (m) => {
      const base = word(m[1]!)
      return base ? `${base} (${KEYS[m[2]!] ?? m[2]})` : ''
    },
  ],
]

const SKIP = 'script,style,code,pre,textarea,[data-i18n-skip],.work'
const ATTRIBUTES = ['aria-label', 'title', 'placeholder'] as const

let lang: Lang = 'vi'
const textMemo = new WeakMap<Text, { en: string; vi: string }>()
const attrMemo = new WeakMap<Element, Map<string, { en: string; vi: string }>>()
const listeners = new Set<(lang: Lang) => void>()

function word(text: string): string | undefined {
  return WORDS[text]
}

/** Translate a label, or return undefined when it is not a known label. */
export function translate(text: string): string | undefined {
  const core = text.replace(/\s+/g, ' ').trim()
  if (!core) return undefined
  const direct = WORDS[core]
  if (direct) return direct
  for (const [pattern, make] of PATTERNS) {
    const match = core.match(pattern)
    if (match) {
      const out = make(match)
      if (out) return out
    }
  }
  if (core.includes(' · ')) {
    let changed = false
    const parts = core.split(' · ').map((part) => {
      const out = translate(part)
      if (out) changed = true
      return out ?? part
    })
    if (changed) return parts.join(' · ')
  }
  return undefined
}

function skipped(node: Node): boolean {
  const parent = node instanceof Element ? node : node.parentElement
  return !parent || parent.closest(SKIP) !== null
}

function applyText(node: Text) {
  if (skipped(node)) return
  const memo = textMemo.get(node)
  if (lang === 'en') {
    // Write only real changes: writing the same text would wake the observer again.
    if (memo && node.data === memo.vi && memo.en !== memo.vi) node.data = memo.en
    return
  }
  if (memo && node.data === memo.vi) return
  const out = translate(node.data)
  if (!out) return
  const lead = node.data.match(/^\s*/)![0]
  const trail = node.data.match(/\s*$/)![0]
  const vi = lead + out + trail
  if (vi === node.data) return
  textMemo.set(node, { en: node.data, vi })
  node.data = vi
}

function applyAttributes(element: Element) {
  if (element.closest('[data-i18n-skip]')) return
  for (const name of ATTRIBUTES) {
    const value = element.getAttribute(name)
    if (value == null) continue
    let memos = attrMemo.get(element)
    const memo = memos?.get(name)
    if (lang === 'en') {
      if (memo && value === memo.vi && memo.en !== memo.vi) element.setAttribute(name, memo.en)
      continue
    }
    if (memo && value === memo.vi) continue
    const out = translate(value)
    if (!out || out === value) continue
    if (!memos) attrMemo.set(element, (memos = new Map()))
    memos.set(name, { en: value, vi: out })
    element.setAttribute(name, out)
  }
}

function walk(root: Node) {
  if (root instanceof Text) return applyText(root)
  if (root instanceof Element) applyAttributes(root)
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Text) applyText(node)
    else if (node instanceof Element) applyAttributes(node)
  }
}

export function currentLang(): Lang {
  return lang
}

/** Call `listener` now and whenever the language changes. */
export function onLangChange(listener: (lang: Lang) => void) {
  listeners.add(listener)
  listener(lang)
}

export function setLang(next: Lang) {
  lang = next
  document.documentElement.lang = next
  try {
    localStorage.setItem(STORAGE_KEY, next)
  } catch {
    // Storage can be unavailable in private windows.
  }
  walk(document.body)
  for (const listener of listeners) listener(next)
}

/** Translate the page now and keep translating what the app writes later. */
export function startI18n() {
  let saved: string | null = null
  try {
    saved = localStorage.getItem(STORAGE_KEY)
  } catch {
    saved = null
  }
  const asked = new URLSearchParams(location.search).get('lang')
  const initial: Lang = asked === 'en' || asked === 'vi' ? asked : saved === 'en' ? 'en' : 'vi'

  new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'characterData') applyText(record.target as Text)
      else if (record.type === 'attributes') applyAttributes(record.target as Element)
      else for (const node of record.addedNodes) walk(node)
    }
  }).observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: [...ATTRIBUTES],
  })

  const toggle = document.getElementById('lang')
  const name = document.getElementById('langName')
  onLangChange((value) => {
    // The button names the language it switches to.
    if (name) name.textContent = value === 'vi' ? 'EN' : 'VI'
  })
  if (toggle) toggle.onclick = () => setLang(lang === 'vi' ? 'en' : 'vi')
  setLang(initial)
}
