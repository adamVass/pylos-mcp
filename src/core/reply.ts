import type { MessageEnvelopeObject } from 'imapflow'
import { ToolError } from '../errors.js'
import type { QuoteSource } from '../safety/outgoing.js'
import { makeUntrusted, type UntrustedText } from '../safety/untrusted.js'
import { formatAddress } from './address.js'
import type { ImapSession } from './client.js'
import { BYTES_PER_KB } from '../safety/limits.js'
import { HEADER_PART, headerValues, wasCut } from './headers.js'
import { downloadText, readBody } from './message.js'
import { inlineImages, type InlineImage, leafParts, quotableHtml } from './parts.js'

export interface ReplyRef {
  folder: string
  uid: number
}

export interface ReplyHeaders {
  inReplyTo: string
  references: string[]
}

// RFC 5322 §3.6.4 lets a long chain drop its middle, so the root and the latest stay
const MAX_REFERENCES = 20
const MAX_ID_CHARS = 250
// raw, not converted: Outlook HTML carries far more markup than text
const QUOTE_READ_KB = 512

const ORIGINAL_GONE = 'the message to reply to was not found. It may have been moved or deleted'
const NO_MESSAGE_ID =
  'the message to reply to has no usable Message-ID, so a reply could not be threaded. Nothing was saved or sent'

const ID_TOKEN = /<[^<>]*>/g
// printable ASCII only: nodemailer negotiates SMTPUTF8 from envelope addresses
// alone, so a raw UTF-8 id would reach an ASCII-only relay unannounced. The
// first class leaves out @ so a token full of them is rejected in linear time
const MESSAGE_ID = /^<[\x21-\x3B\x3D\x3F\x41-\x7E]*@[\x21-\x3B\x3D\x3F-\x7E]*>$/

function validIds(value: string): string[] {
  return (value.match(ID_TOKEN) ?? []).filter((id) => id.length <= MAX_ID_CHARS && MESSAGE_ID.test(id))
}

export function threadHeaders(headerBlock: Buffer): ReplyHeaders {
  const messageId = validIds(headerValues(headerBlock, 'message-id').join(' '))[0]
  if (messageId === undefined) throw new ToolError('policy', NO_MESSAGE_ID)

  const references = validIds(headerValues(headerBlock, 'references').join(' '))
  const inReplyTo = validIds(headerValues(headerBlock, 'in-reply-to').join(' '))
  // a cut lost the newest end of the chain, which In-Reply-To still names
  const parents = wasCut(headerBlock)
    ? [...references.slice(0, 1), ...inReplyTo]
    : references.length > 0
      ? references
      : inReplyTo

  const chain = [...new Set(parents.filter((id) => id !== messageId)), messageId]
  return {
    inReplyTo: messageId,
    references: chain.length <= MAX_REFERENCES ? chain : [chain[0], ...chain.slice(-(MAX_REFERENCES - 1))],
  }
}

export async function readReplyHeaders(session: ImapSession, ref: ReplyRef): Promise<ReplyHeaders> {
  // BODY.PEEK, so reading the original never marks it read
  const original = await session.withMailbox(ref.folder, (client) =>
    client.fetchOne(String(ref.uid), { bodyParts: [HEADER_PART] }, { uid: true }),
  )
  if (!original) throw new ToolError('not_found', ORIGINAL_GONE)

  return threadHeaders(original.headers ?? Buffer.alloc(0))
}

export interface QuotedOriginal {
  headers: ReplyHeaders
  quote: QuoteSource
  html?: { body: UntrustedText; images: InlineImage[] }
  /** why `html` is missing, as the clause that follows "because" in the draft's note */
  htmlFallback?: string
}

/**
 * The participant check narrows accidental disclosure and is not a gate: the
 * envelope is the original sender's text, and SEND_ALLOWLIST stays the gate.
 */
export async function readQuotedOriginal(
  session: ImapSession,
  ref: ReplyRef,
  recipients: string[],
  self: string,
  wantHtml = false,
): Promise<QuotedOriginal> {
  return session.withMailbox(ref.folder, async (client) => {
    const original = await client.fetchOne(
      String(ref.uid),
      { envelope: true, bodyStructure: true, bodyParts: [HEADER_PART] },
      { uid: true },
    )
    if (!original) throw new ToolError('not_found', ORIGINAL_GONE)
    const headers = threadHeaders(original.headers ?? Buffer.alloc(0))
    refuseOutsiders(recipients, original.envelope, self)

    const body = await readBody(client, original.uid, leafParts(original.bodyStructure), QUOTE_READ_KB)
    if (body.cutShort) {
      throw new ToolError(
        'cap_exceeded',
        `the original is longer than ${QUOTE_READ_KB} kB, too long to quote whole. Nothing was saved or sent. Leave quote_original off and quote the relevant part in the body`,
      )
    }
    const quote = {
      from: makeUntrusted(formatAddress(original.envelope?.from?.[0])),
      sent: original.envelope?.date ?? null,
      body: makeUntrusted(body.text),
      bodyIsHtml: body.isHtml,
    }
    if (!wantHtml) return { headers, quote }

    const parts = leafParts(original.bodyStructure)
    const htmlPart = quotableHtml(parts)
    const tooBig = `its HTML is over ${QUOTE_READ_KB} kB`
    if (!htmlPart) return { headers, quote, htmlFallback: 'it has no HTML version' }
    if ((htmlPart.node.size ?? 0) > QUOTE_READ_KB * BYTES_PER_KB) return { headers, quote, htmlFallback: tooBig }

    const html = await downloadText(client, original.uid, htmlPart, QUOTE_READ_KB)
    if (html.cutShort) return { headers, quote, htmlFallback: tooBig }
    return { headers, quote, html: { body: makeUntrusted(html.text), images: inlineImages(parts) } }
  })
}

/** names only the caller's recipients, never the envelope, which is sender text */
function refuseOutsiders(recipients: string[], envelope: MessageEnvelopeObject | undefined, self: string): void {
  const onOriginal = [envelope?.from, envelope?.to, envelope?.cc, envelope?.replyTo]
    .flatMap((list) => list ?? [])
    .map((a) => a.address?.toLowerCase())
  const known = new Set([self.toLowerCase(), ...onOriginal])
  const outside = recipients.filter((r) => !known.has(r.toLowerCase()))
  if (outside.length > 0) {
    throw new ToolError(
      'policy',
      `quote_original copies the original message, and these recipients were not on it: ${outside.join(', ')}. Nothing was saved or sent. Leave quote_original off, or quote the part they need in the body`,
    )
  }
}
