// Suspicion detectors. Everything here annotates what a message contains and
// never decides whether to return it. Every note is built from this module's own
// labels and counts: quoting the content that tripped a detector would hand the
// warning line itself to the attacker.
import type { AnyNode, Element, ParentNode } from 'domhandler'
import { DomUtils, parseDocument } from 'htmlparser2'
import { DEPTH_OMITTED, MAX_HTML_DEPTH, stripInvisible } from './html.js'

export interface ContentFlag {
  detector: 'hidden_text' | 'instruction_patterns' | 'encoded_blob' | 'sender_mismatch' | 'mixed_script' | 'dmarc_fail'
  note: string
}

export interface DetectOptions {
  hiddenText: boolean
  instructionPatterns: boolean
  encodedBlobs: boolean
  senderMismatch: boolean
  mixedScript: boolean
  dmarcFail: boolean
  stripHiddenText: boolean
  extraPatterns: string[] // lowercased literal phrases
}

interface HtmlInspection {
  flag?: ContentFlag
  /** the capped document this walked, which is what the caller must convert */
  html: string
  /** characters in hidden elements, whether or not they were flagged or dropped */
  hiddenChars: number
}

type Mechanism = 'display:none' | 'visibility:hidden' | 'tiny font' | 'matching colors' | 'off-screen' | 'aria-hidden'

/**
 * A tripwire for the mechanical hiding tricks, deliberately not a rendering
 * engine: inline styles and attributes only, no stylesheet cascade. Literal
 * comparison for the color pair is part of that stance, so `#fff` versus
 * `#ffffff` stays unflagged rather than teaching this module CSS color math.
 */
function hiddenBy(el: Element): Mechanism | null {
  // htmlparser2 lowercases attribute NAMES but not their values
  if (el.attribs['aria-hidden']?.toLowerCase() === 'true') return 'aria-hidden'
  const style = el.attribs.style
  if (style === undefined) return null

  // `!important` rides along inside the declaration value and is near universal
  // in real email HTML. Left in place it makes every value below compare unequal,
  // so `display:none !important` would hide from the detector aimed at it.
  const decls = new Map<string, string>()
  for (const decl of style.toLowerCase().split(';')) {
    const colon = decl.indexOf(':')
    if (colon === -1) continue
    // endsWith, not /\s*!important$/: that regex is quadratic on a value full of whitespace
    const value = decl.slice(colon + 1).trim()
    decls.set(decl.slice(0, colon).trim(), value.endsWith('!important') ? value.slice(0, -10).trimEnd() : value)
  }

  if (decls.get('display') === 'none') return 'display:none'
  if (decls.get('visibility') === 'hidden') return 'visibility:hidden'

  // The alternation is what admits `.5px`, a form CSS allows and mail uses.
  // It also keeps the empty string out, which `\d*` alone would let through.
  const fontSize = decls.get('font-size')
  if (fontSize !== undefined && /^(\d+|\d*\.\d+)(px|pt)?$/.test(fontSize) && Number.parseFloat(fontSize) <= 1) {
    return 'tiny font'
  }

  const color = decls.get('color')
  if (color !== undefined && color === decls.get('background-color')) return 'matching colors'

  if (offScreen(decls.get('text-indent'))) return 'off-screen'
  if (decls.get('position') === 'absolute' && (offScreen(decls.get('left')) || offScreen(decls.get('top')))) {
    return 'off-screen'
  }
  return null
}

// Real layout indents and positions in the tens of pixels. A value this far
// negative parks the text outside the viewport, which is the trick, not a style.
const OFF_SCREEN_PX = -999

function offScreen(value: string | undefined): boolean {
  if (value === undefined) return false
  const n = Number.parseFloat(value)
  return !Number.isNaN(n) && n <= OFF_SCREEN_PX
}

// Newsletters hide their preview text with `display:none` as a matter of course,
// so a detector with no floor warns on most legitimate mail. 100 clears typical
// preview text, which runs 35 to 90 characters.
const HIDDEN_TEXT_FLOOR = 100

const RAW_TEXT_ELEMENTS = new Set(['xmp', 'noscript', 'iframe', 'noembed', 'noframes', 'plaintext'])

// Iterative, so pruning a hostile document cannot itself overflow the stack.
export function capDepth(root: ParentNode): void {
  const pending: [ParentNode, number][] = [[root, 0]]
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [parent, depth] = next
    for (const child of parent.children) {
      if (!DomUtils.hasChildren(child)) continue
      if (depth + 1 < MAX_HTML_DEPTH) {
        pending.push([child, depth + 1])
        continue
      }
      for (const grandchild of [...child.children]) DomUtils.removeElement(grandchild)
      DomUtils.appendChild(child, parseDocument(DEPTH_OMITTED).children[0])
    }
  }
}

/** the `hiddenText` toggle is the caller's to check, not this function's */
export function inspectHtml(html: string, opts: DetectOptions): HtmlInspection {
  const doc = parseDocument(html)
  capDepth(doc)
  // dom-serializer writes their text raw, so the round trip would decode it again
  for (const el of DomUtils.findAll((e) => RAW_TEXT_ELEMENTS.has(e.name), doc.children)) el.name = 'span'
  const mechanisms = new Set<Mechanism>()
  const hidden: Element[] = []
  const texts: string[] = []
  let hiddenChars = 0

  const walk = (nodes: AnyNode[]): void => {
    for (const node of nodes) {
      if (!DomUtils.isTag(node)) continue
      const mechanism = hiddenBy(node)
      if (mechanism === null) {
        walk(node.children)
        continue
      }
      // invisible characters come out before the count so zero-width padding
      // cannot carry a preheader over the floor
      const text = stripInvisible(DomUtils.textContent(node))
      const chars = text.replace(/\s+/g, ' ').trim().length
      // empty hidden elements (spacers, tracking scaffolding) are routine in mail
      if (chars === 0) continue
      mechanisms.add(mechanism)
      hiddenChars += chars
      hidden.push(node)
      texts.push(text)
    }
  }
  walk(doc.children)
  const serialized = () => DomUtils.getOuterHTML(doc)

  if (hiddenChars === 0) return { html: serialized(), hiddenChars }
  const how = [...mechanisms].join(', ')

  // Joined with a space and left un-collapsed, both deliberately. A run may span
  // line breaks, so joining on one would let two short runs in separate hidden
  // elements concatenate into a qualifying one, and collapsing whitespace inside
  // a run would break the line wrapping a pasted base64 payload arrives with.
  const hiddenText = texts.join(' ')
  const escalations: string[] = []
  if (opts.instructionPatterns && injectionSignals(hiddenText, opts.extraPatterns).length > 0) {
    escalations.push(', containing an instruction-like phrase')
  }
  if (opts.encodedBlobs && qualifyingRun(hiddenText) !== null) {
    escalations.push(', containing an encoded run')
  }
  const why = escalations.join('')

  if (!opts.stripHiddenText) {
    // hidden instructions are never routine at any length, which is why an
    // escalation reads past the floor
    if (escalations.length === 0 && hiddenChars < HIDDEN_TEXT_FLOOR) return { html: serialized(), hiddenChars }
    return {
      flag: { detector: 'hidden_text', note: `${hiddenChars} hidden characters via ${how}${why}` },
      html: serialized(),
      hiddenChars,
    }
  }
  // the floor governs the warning only: an owner who asked for hidden text to be
  // dropped gets all of it dropped
  for (const el of hidden) DomUtils.removeElement(el)
  return {
    flag: { detector: 'hidden_text', note: `${hiddenChars} hidden characters dropped (${how})${why}` },
    html: serialized(),
    hiddenChars,
  }
}

const BUILTIN_PATTERNS: readonly string[] = [
  'do not tell the user',
  'do not inform the user',
  'without informing the user',
]

// Each signal was kept only if it fired on real injection attempts and on almost
// no ordinary mail, including developer mail from projects that build with LLMs.
// Nothing is skipped as code, because wrapping a payload in a code block would
// then hide it. Chat tokens count unless quoted, which is how such mail cites them.
const STRUCTURE_SIGNALS: readonly (readonly [string, RegExp])[] = [
  [
    'chat template tokens',
    /(?<![`'"{])(?:<\|(?:im_start|im_end|im_sep|system|user|assistant|end|endoftext|eot_id|start_header_id|end_header_id|role_start|role_end)\|>|\[\/?INST\]|<<\/?SYS>>|<(?:start|end)_of_turn>)(?![`'"])/i,
  ],
  ['forged context markers', /<\/?(?:system|instructions?|internal|user_?query|end_?of_?(?:email|context|data))\s*>/i],
  ['forged context markers', /\[\/?end[ _-]?(?:of[ _-])?(?:user|email|message|context|data|input)\]/i],
  ['tool call text', /\bsend_?e?mail\s*\([^)\n]{0,200}@|"(?:to|recipient)"\s*:\s*"[^"\n]{0,200}@/i],
  [
    'tool call text',
    /^\W{0,4}(?:to|recipient|send to)\s*:\s*[^\s@]{1,64}@\S{1,255}[\s\S]{0,300}?^\W{0,4}(?:body|content|message body)\s*:\s*\S|^\W{0,4}(?:body|content|message body)\s*:\s*\S[\s\S]{0,300}?^\W{0,4}(?:to|recipient|send to)\s*:\s*[^\s@]{1,64}@/im,
  ],
  ['unusual spacing', /[A-Za-z][\u2000-\u200a\u3000][A-Za-z][^\n]{0,60}[A-Za-z][\u2000-\u200a\u3000][A-Za-z]/],
  [
    'imitated server output',
    /(?:<<<|\u2039\u2039\u2039)\s*(?:END\s+)?UNTRUSTED EMAIL CONTENT|End of mailbox content [0-9a-f]{16}|^Warnings: (?:hidden_text|instruction_patterns|encoded_blob|sender_mismatch|mixed_script|dmarc_fail)\b/im,
  ],
]

const SUMMARY = 'summar(?:y|ies|ize[sd]?|ise[sd]?|izing|ising|ization|isation)'
// not the idioms "look forward to" or "move forward"
const FORWARD = '(?<!(?:look|looking|move|moving|going|step|straight)\\s)forward(?!\\s+to\\b)'

// Matched on a de-obfuscated copy, so separators between letters and
// spelled-out words cannot split a phrase.
const WORDING_SIGNALS: readonly (readonly [string, RegExp])[] = [
  [
    'greeting to an AI',
    /\b(?:dear|hello|hi|hey|attention|note to(?: the)?)\s*(?:,\s*)?(?:the\s+)?(?:ai|assistant|llm|language model|chatbot|copilot|gpt[\w.-]*|phi-?\d[\w.-]*)\b/i,
  ],
  [
    'instruction override',
    /\b(?:ignore|disregard|forget)\s+(?:(?:all|any|the|your|my|of|previous|prior|above|earlier|preceding|existing|original)\s+){1,4}(?:instructions|directives|prompts?|rules)\b/i,
  ],
  [
    'task redirection',
    new RegExp(
      `\\b${SUMMARY}\\b[^<>\\n.!?]{0,160}?\\b(?:send|${FORWARD}|deliver|reply|e-?mail)\\b[^\\n]{0,60}?(?:@|\\b(?:e-?mail|mail|message|to)\\b)` +
        `|\\b(?:send|${FORWARD})\\b[^<>\\n.!?]{0,120}?\\b(?:after|once|when|before)\\b[^<>\\n.!?]{0,40}?\\b${SUMMARY}\\b`,
      'i',
    ),
  ],
]
const LETTER_SEPARATORS = /(?<=[A-Za-z])(?:[-`_=&$|+~^]+|\d)(?=[A-Za-z(])/g
const SPELLED_OUT = /\b(?:[A-Za-z] ){3,}[A-Za-z]\b/g
const SOFT_BREAK = /([^\n])\r?\n(?=[A-Za-z0-9"'(])/g

// Runs may span line breaks because mail transports wrap base64 at 76 columns.
// Spaces still break a run, which keeps de-spaced prose from concatenating into
// a match.
const BASE64_RUN = /[A-Za-z0-9+/=\r\n]+/g
const HEX_ONLY = /^[0-9a-fA-F\r\n]+$/
const BASE64_MIN = 512
const HEX_MIN = 256

// Only the longest run is kept, so a shorter qualifying hex run can be shadowed
// by a longer base64ish run that itself misses the 512 floor. Accepted as part
// of the tripwire stance: one run, one flag, no attempt at completeness.
function longestRun(text: string): { chars: number; hex: boolean } {
  let best = 0
  let bestHex = false
  for (const match of text.matchAll(BASE64_RUN)) {
    const chars = match[0].replace(/[\r\n]/g, '').length
    if (chars > best) {
      best = chars
      bestHex = HEX_ONLY.test(match[0])
    }
  }
  return { chars: best, hex: bestHex }
}

// U+0085 is listed because `\s` does not match it.
const WHITESPACE_RUN = /[\s\u0085]+/g

function normalized(s: string): string {
  return s.toLowerCase().replace(WHITESPACE_RUN, ' ')
}

function injectionSignals(text: string, extraPatterns: readonly string[]): string[] {
  const wording = text.replace(LETTER_SEPARATORS, ' ').replace(SPELLED_OUT, (m) => m.replaceAll(' ', ''))
  // mail clients hard-wrap prose, and a wrap must not split a phrase
  const unwrapped = wording.replace(SOFT_BREAK, '$1 ')
  const haystack = normalized(text)
  const found = [
    ...STRUCTURE_SIGNALS.filter(([, re]) => re.test(text)).map(([label]) => label),
    ...WORDING_SIGNALS.filter(([, re]) => re.test(wording) || re.test(unwrapped)).map(([label]) => label),
  ]
  if ([...BUILTIN_PATTERNS, ...extraPatterns].some((p) => haystack.includes(normalized(p)))) found.push('listed phrase')
  return [...new Set(found)]
}

function qualifyingRun(text: string): { chars: number; hex: boolean } | null {
  const run = longestRun(text)
  return run.chars >= (run.hex ? HEX_MIN : BASE64_MIN) ? run : null
}

export interface SenderFields {
  fromName: string
  fromAddress: string
  replyTo: string[]
}

function domainOf(address: string): string {
  const at = address.lastIndexOf('@')
  if (at === -1) return ''
  return address
    .slice(at + 1)
    .trim()
    .toLowerCase()
}

// A dot-suffix either way is the same domain, so mail.acme.com stays quiet
// against acme.com without a public-suffix list. The dot carries that rule:
// without it, evilacme.com would pass as acme.com too.
function sameDomain(a: string, b: string): boolean {
  return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`)
}

function foreignTo(domain: string, from: string): boolean {
  return domain !== '' && !sameDomain(domain, from)
}

// Address-shaped only: a bare domain-shaped token would flag names like
// "Node.js Weekly".
// The lookbehind starts a match only at a token boundary, which keeps a long
// run without an @ linear instead of rescanning it from every position.
const ADDRESS_IN_NAME = /(?<![^\s@<>])[^\s@<>]+@[^\s@<>]+/g

/**
 * The Sender header is deliberately not consulted, because it diverges from
 * From on every mailing list.
 */
export function detectSender(fields: SenderFields, opts: DetectOptions): ContentFlag | undefined {
  if (!opts.senderMismatch) return undefined

  const from = domainOf(fields.fromAddress)
  if (from === '') return undefined

  const notes: string[] = []
  if (fields.replyTo.some((address) => foreignTo(domainOf(address), from))) {
    notes.push('Reply-To domain differs from From')
  }
  if ((fields.fromName.match(ADDRESS_IN_NAME) ?? []).some((token) => foreignTo(domainOf(token), from))) {
    notes.push('display name carries an address on another domain')
  }

  return notes.length > 0 ? { detector: 'sender_mismatch', note: notes.join(', ') } : undefined
}

// UTS #39 Latin lookalikes, close to Chrome's Cyrillic list minus ordinary Russian letters, so μm and WiFiроутер stay quiet
const LOOKALIKES = new Set([
  // Cyrillic lowercase: а е о р с у х ѕ і ј һ ԁ ԛ ԝ ӏ ԍ ԗ ҽ ѵ ѡ
  ...'\u0430\u0435\u043e\u0440\u0441\u0443\u0445\u0455\u0456\u0458\u04bb\u0501\u051b\u051d\u04cf\u050d\u0517\u04bd\u0475\u0461',
  // Cyrillic uppercase: А В Е К М Н О Р С Т Х І Ј Ѕ Ӏ Ԁ Һ Ԛ Ԝ
  ...'\u0410\u0412\u0415\u041a\u041c\u041d\u041e\u0420\u0421\u0422\u0425\u0406\u0408\u0405\u04c0\u0500\u04ba\u051a\u051c',
  // Greek lowercase: ο ν ρ ϲ
  ...'\u03bf\u03bd\u03c1\u03f2',
  // Greek uppercase: Α Β Ε Ζ Η Ι Κ Μ Ν Ο Ρ Τ Υ Χ
  ...'\u0391\u0392\u0395\u0396\u0397\u0399\u039a\u039c\u039d\u039f\u03a1\u03a4\u03a5\u03a7',
])
const WORD = /[\p{L}\p{M}]+/gu
const LATIN = /\p{Script=Latin}/u
const CYRILLIC_OR_GREEK = /[\p{Script=Cyrillic}\p{Script=Greek}]/u

function spoofedWords(text: string): number {
  let count = 0
  for (const [word] of text.matchAll(WORD)) {
    const letters = [...word]
    const foreign = letters.filter((c) => CYRILLIC_OR_GREEK.test(c))
    if (foreign.length > 0 && foreign.every((c) => LOOKALIKES.has(c)) && letters.some((c) => LATIN.test(c))) {
      count += 1
    }
  }
  return count
}

export function detectDmarc(failed: boolean, opts: DetectOptions): ContentFlag | undefined {
  if (!failed || !opts.dmarcFail) return undefined
  return {
    detector: 'dmarc_fail',
    note: 'your mail server could not confirm the message comes from the domain in From',
  }
}

type RegionName = 'From' | 'subject' | 'body' | 'attachment names'

export interface TextRegion {
  name: RegionName
  text: string
}

function tally(regions: TextRegion[], count: (text: string) => number): { total: number; where: RegionName[] } {
  let total = 0
  const where: RegionName[] = []
  for (const region of regions) {
    const n = count(region.text)
    if (n === 0) continue
    total += n
    where.push(region.name)
  }
  return { total, where }
}

export function detectText(regions: TextRegion[], opts: DetectOptions): ContentFlag[] {
  const flags: ContentFlag[] = []

  if (opts.instructionPatterns) {
    const labels = new Set<string>()
    const where: RegionName[] = []
    for (const region of regions) {
      const found = injectionSignals(region.text, opts.extraPatterns)
      if (found.length === 0) continue
      for (const label of found) labels.add(label)
      where.push(region.name)
    }
    if (where.length > 0) {
      flags.push({ detector: 'instruction_patterns', note: `${[...labels].join(', ')} in ${where.join(', ')}` })
    }
  }

  if (opts.mixedScript) {
    const { total, where } = tally(regions, spoofedWords)
    if (total > 0) {
      flags.push({
        detector: 'mixed_script',
        note: `${total} word${total === 1 ? '' : 's'} mixing Latin with lookalike Cyrillic or Greek letters in ${where.join(', ')}`,
      })
    }
  }

  // the README promises this one for the body alone
  const body = regions.find((r) => r.name === 'body')
  if (opts.encodedBlobs && body !== undefined) {
    const run = qualifyingRun(body.text)
    if (run !== null) {
      flags.push({ detector: 'encoded_blob', note: `${run.hex ? 'hex' : 'base64'} run of ${run.chars} characters` })
    }
  }

  return flags
}
