import { DomUtils, parseDocument } from 'htmlparser2'
import type { ReplyStyle } from '../config.js'
import { capDepth, type DetectOptions, inspectHtml } from './detect.js'
import { attribution, type QuoteSource } from './outgoing.js'
import { readUntrusted, type UntrustedText } from './untrusted.js'

// Outlook falls back to Times New Roman without one
const FONT = 'Aptos,Calibri,Arial,sans-serif'
const CID_SRC = /^\s*cid:/i

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ESCAPES[c])
}

// a client could act on these wherever they sit, and none of them is content
const DROPPED = new Set(['script', 'base', 'meta'])

/**
 * The model's body and the attribution are escaped text, and only the original's
 * own markup is carried. Its stylesheet still applies to the whole document,
 * which is why this mode is for drafts a person reviews, never for send.
 */
export function renderHtmlQuote(
  q: QuoteSource,
  html: UntrustedText,
  modelBody: string,
  detect: DetectOptions,
  style?: ReplyStyle,
): { html: string; cids: string[]; hiddenChars: number } {
  const raw = readUntrusted(html)
  const doc = parseDocument(raw)
  // the serializer recurses, so a deeply nested original would overflow the stack
  capDepth(doc)
  for (const el of DomUtils.findAll((e) => DROPPED.has(e.name), doc.children)) DomUtils.removeElement(el)

  const head = DomUtils.findOne((e) => e.name === 'head', doc.children)
  const styles = head ? DomUtils.findAll((e) => e.name === 'style', head.children) : []
  const container =
    DomUtils.findOne((e) => e.name === 'body', doc.children) ??
    DomUtils.findOne((e) => e.name === 'html', doc.children) ??
    doc
  const content = container.children.filter((node) => !(DomUtils.isTag(node) && node.name === 'head'))

  const cids = new Set<string>()
  for (const el of DomUtils.findAll((e) => CID_SRC.test(e.attribs.src ?? ''), content)) {
    cids.add(el.attribs.src.replace(CID_SRC, '').trim().toLowerCase())
  }

  const message = escapeHtml(modelBody.replace(/\r\n?/g, '\n')).replace(/\n/g, '<br>')
  const family = style?.family ? `'${style.family}',${FONT}` : FONT
  const css = `font-family:${family};font-size:${style?.sizePt ?? 11}pt${style?.color ? `;color:${style.color}` : ''}`
  const block = `<div style="${css}">${message}<br><br>${escapeHtml(attribution(q))}</div>`
  const inspected = inspectHtml(raw, { ...detect, stripHiddenText: false })

  return {
    html: `<!DOCTYPE html><html><head>${DomUtils.getOuterHTML(styles)}</head><body>${block}${DomUtils.getOuterHTML(content)}</body></html>`,
    cids: [...cids],
    // what travels with the quote, so FLAG_HIDDEN_TEXT, which governs reading, does not silence it
    hiddenChars: inspected.hiddenChars,
  }
}
