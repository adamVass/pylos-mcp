import type { Readable } from 'node:stream'
import MailComposer from 'nodemailer/lib/mail-composer/index.js'
import type { Config } from '../config.js'
import { BYTES_PER_KB } from '../safety/limits.js'
import { renderQuote, type ProposedAttachment } from '../safety/outgoing.js'
import { renderHtmlQuote } from '../safety/quote-html.js'
import type { ImapSession } from './client.js'
import { ToolError } from '../errors.js'
import { readQuotedOriginal, readReplyHeaders, type ReplyHeaders, type ReplyRef } from './reply.js'
import {
  DOWNLOAD_CHUNK_BYTES,
  capBytes,
  capExceededMidTransfer,
  downloadPart,
  resolvePartForDownload,
} from './message.js'
import { downloadName, type InlineImage } from './parts.js'

export interface PartRef {
  folder: string
  uid: number
  partId: string
}

export interface DraftArgs {
  subject: string
  body: string
  to?: string[]
  cc?: string[]
  attachments?: PartRef[]
  inReplyTo?: ReplyRef
  quoteOriginal?: boolean
}

export interface PreparedBody {
  body: string
  thread?: ReplyHeaders
  html?: string
  inlineImages?: (InlineImage & { folder: string; uid: number })[]
  notes: string[]
}

export interface DraftResult {
  folder: string
  uid: number | null
  recipients: string[]
  notes: string[]
}

interface ComposedAttachment {
  filename: string | false
  content: Buffer
  contentType: string
  cid?: string
  contentDisposition?: 'inline'
}

// a person reads the whole body in a SEND_CONFIRM dialog, and real mail is a few kB
const MAX_OUTGOING_BODY_KB = 64

const SOURCE_GONE = 'the source message of an attachment is no longer available. It may have been moved or deleted'

/**
 * Shared by every draft and send in flight, because the MCP SDK runs tool calls
 * concurrently and each holds its attachments in memory until the message is
 * appended or sent.
 */
export class ComposeBudget {
  reserved = 0
}

/** one composition's share of the budget, so release returns exactly what it took */
class Claim {
  private held = 0

  constructor(
    private readonly budget: ComposeBudget,
    private readonly maxAttachmentMb: number,
  ) {}

  // check and increment with no await between them, the inFlight pattern in smtp.ts
  take(bytes: number): void {
    const limit = capBytes(this.maxAttachmentMb)
    if (this.held + bytes > limit) {
      throw new ToolError(
        'cap_exceeded',
        `the attachments together are larger than MAX_ATTACHMENT_MB (${this.maxAttachmentMb} MB) allows for one message. Nothing was saved or sent`,
      )
    }
    if (this.budget.reserved + bytes > limit) {
      throw new ToolError(
        'cap_exceeded',
        'another message with attachments is being composed right now. Try again when it has finished',
      )
    }
    this.budget.reserved += bytes
    this.held += bytes
  }

  release(): void {
    this.budget.reserved -= this.held
    this.held = 0
  }
}

export async function createDraft(
  session: ImapSession,
  cfg: Config,
  args: DraftArgs,
  budget: ComposeBudget,
): Promise<DraftResult> {
  const recipients = [...(args.to ?? []), ...(args.cc ?? [])]
  if (cfg.draftsNoRecipients && recipients.length > 0) {
    throw new ToolError('policy', 'drafts are configured to carry no recipients (DRAFTS_NO_RECIPIENTS=true)')
  }

  const prepared = await prepareBody(session, cfg, args, { allowOriginal: true })
  const { message, release } = await composeFromArgs(session, cfg, args, prepared, budget)
  try {
    const folder = await session.specialUse('\\Drafts', 'Drafts')

    // Selected, not merely connected: imapflow drops any APPEND flag the SELECTED
    // mailbox does not permit, whatever the destination is. Fetching an attachment
    // leaves its source folder selected, so appending through a bare client would
    // validate `\Draft` against that folder's permanent flags and could silently
    // save a draft that is not flagged as one.
    const appended = await session.withMailbox(folder, async (client) => {
      try {
        return await client.append(folder, message, ['\\Draft'])
      } catch {
        throw new ToolError('server', 'the server refused to save the draft to the Drafts folder')
      }
    })

    // imapflow answers `false` when it never sent the command at all, which is not
    // the same as an APPEND the server accepted without reporting a UID
    if (!appended) throw new ToolError('server', 'the draft was not saved. The APPEND was never sent')

    return { folder, uid: appended.uid ?? null, recipients, notes: prepared.notes }
  } finally {
    release()
  }
}

/**
 * Runs before any attachment is fetched, so an unknown original costs no
 * download, and before a SEND_CONFIRM dialog, so the body shown is the body sent.
 */
export async function prepareBody(
  session: ImapSession,
  cfg: Config,
  args: DraftArgs,
  opts?: { allowOriginal?: boolean },
): Promise<PreparedBody> {
  refuseLongBody(args.body)
  if (!args.inReplyTo) {
    if (args.quoteOriginal) {
      throw new ToolError(
        'policy',
        'quote_original needs in_reply_to, the message being answered. Nothing was saved or sent',
      )
    }
    return { body: args.body, notes: [] }
  }
  if (!args.quoteOriginal) {
    return { body: args.body, thread: await readReplyHeaders(session, args.inReplyTo), notes: [] }
  }

  const recipients = [...(args.to ?? []), ...(args.cc ?? [])]
  const ref = args.inReplyTo
  const wantHtml = opts?.allowOriginal === true && cfg.quoteFormat === 'original'
  const { headers, quote, html, htmlFallback } = await readQuotedOriginal(session, ref, recipients, cfg.user, wantHtml)
  const plain = (because: string | undefined): PreparedBody => {
    const body = `${args.body}\n\n${renderQuote(quote, cfg.detect)}`
    refuseLongBody(body)
    return {
      body,
      thread: headers,
      notes: because ? [`The original was quoted as plain text, because ${because}.`] : [],
    }
  }
  if (!wantHtml) return plain(undefined)
  if (!html) return plain(htmlFallback)

  const rendered = renderHtmlQuote(quote, html.body, args.body, cfg.detect, cfg.replyStyle)
  const images = html.images.filter((image) => rendered.cids.includes(image.contentId.toLowerCase()))
  if (images.reduce((sum, image) => sum + image.declaredBytes, 0) > capBytes(cfg.maxAttachmentMb)) {
    return plain('its images are over MAX_ATTACHMENT_MB')
  }

  const body = `${args.body}\n\n${renderQuote({ ...quote, body: html.body, bodyIsHtml: true }, cfg.detect)}`
  refuseLongBody(body)
  return {
    body,
    thread: headers,
    html: rendered.html,
    inlineImages: images.map((image) => ({ ...image, folder: ref.folder, uid: ref.uid })),
    notes: [
      "The quote keeps the original's formatting and images, and its images may load from the internet when the draft is opened.",
      ...(rendered.hiddenChars > 0
        ? [`The original hid at least ${rendered.hiddenChars} characters, and they travel with the quote.`]
        : []),
    ],
  }
}

function refuseLongBody(body: string): void {
  const bytes = Buffer.byteLength(body)
  if (bytes <= MAX_OUTGOING_BODY_KB * BYTES_PER_KB) return
  throw new ToolError(
    'cap_exceeded',
    `the message body is ${Math.ceil(bytes / BYTES_PER_KB)} kB, over the ${MAX_OUTGOING_BODY_KB} kB limit for an outgoing message. Nothing was saved or sent`,
  )
}

/** attachments are fetched before composing, because a message that went out without one cannot be recalled */
export async function composeFromArgs(
  session: ImapSession,
  cfg: Config,
  args: DraftArgs,
  prepared: PreparedBody,
  budget: ComposeBudget,
): Promise<{ message: Buffer; release: () => void }> {
  const { attachments, release } = await collectAttachments(
    session,
    cfg,
    args.attachments ?? [],
    budget,
    prepared.inlineImages,
  )
  try {
    const message = await composeMessage(cfg, {
      ...prepared.thread,
      to: args.to,
      cc: args.cc,
      subject: args.subject,
      body: prepared.body,
      html: prepared.html,
      attachments,
    })
    return { message, release }
  } catch (err) {
    release()
    throw err
  }
}

/**
 * Without the two disable flags, a `path` or `href` reaching an attachment
 * object would turn composing into a local-file read and an outbound HTTP
 * request. Nothing in either caller sets those fields today, so this is the
 * single lock that survives someone later adding one.
 */
async function composeMessage(
  cfg: Config,
  message: {
    to?: string[]
    cc?: string[]
    subject: string
    body: string
    html?: string
    attachments: ComposedAttachment[]
    inReplyTo?: string
    references?: string[]
  },
): Promise<Buffer> {
  return new MailComposer({
    from: cfg.user,
    to: message.to,
    cc: message.cc,
    subject: message.subject,
    inReplyTo: message.inReplyTo,
    references: message.references,
    text: message.body,
    html: message.html,
    attachments: message.attachments,
    disableFileAccess: true,
    disableUrlAccess: true,
  })
    .compile()
    .build()
}

export async function collectAttachments(
  session: ImapSession,
  cfg: Config,
  refs: PartRef[],
  budget: ComposeBudget,
  images: NonNullable<PreparedBody['inlineImages']> = [],
): Promise<{ attachments: ComposedAttachment[]; release: () => void }> {
  const claim = new Claim(budget, cfg.maxAttachmentMb)
  try {
    const attachments: ComposedAttachment[] = []
    for (const ref of refs) attachments.push(await fetchPart(session, cfg, ref, claim))
    for (const image of images) {
      const part = await fetchPart(session, cfg, image, claim)
      // no filename, so a reader of the saved draft does not list the image as an attachment
      attachments.push({ ...part, filename: false, cid: image.contentId, contentDisposition: 'inline' })
    }
    return { attachments, release: () => claim.release() }
  } catch (err) {
    claim.release()
    throw err
  }
}

/** names and declared sizes from the bodystructure, with the declared size cap applied and no download */
export async function describeAttachments(
  session: ImapSession,
  cfg: Config,
  refs: PartRef[],
): Promise<ProposedAttachment[]> {
  const described: ProposedAttachment[] = []
  for (const ref of refs) {
    const part = await session.withMailbox(ref.folder, (client) =>
      resolvePartForDownload(client, ref.uid, ref.partId, cfg.maxAttachmentMb),
    )
    described.push({
      filename: downloadName(part.node),
      declaredBytes: part.node.size,
      encoding: part.node.encoding,
      folder: ref.folder,
      uid: ref.uid,
    })
  }
  return described
}

/**
 * The filename comes from the source message and is untrusted, yet passed
 * through unaltered: MailComposer RFC 2231-encodes it into the
 * Content-Disposition header, so a name carrying CRLF cannot forge a header,
 * and rewriting it would silently change data in a message the user sends.
 */
async function fetchPart(session: ImapSession, cfg: Config, ref: PartRef, claim: Claim): Promise<ComposedAttachment> {
  return session.withMailbox(ref.folder, async (client) => {
    const part = await resolvePartForDownload(client, ref.uid, ref.partId, cfg.maxAttachmentMb)
    const declared = part.node.size ?? 0
    claim.take(declared)

    const download = await downloadPart(client, ref.uid, part.id, { chunkSize: DOWNLOAD_CHUNK_BYTES }, SOURCE_GONE)

    return {
      filename: downloadName(part.node),
      content: await readAll(download.content, cfg.maxAttachmentMb, claim, declared),
      contentType: download.meta?.contentType ?? part.node.type,
    }
  })
}

/** checked while streaming, because the server's declared size is only a claim */
async function readAll(stream: Readable, maxAttachmentMb: number, claim: Claim, declared: number): Promise<Buffer> {
  const limit = capBytes(maxAttachmentMb)
  const chunks: Buffer[] = []
  let seen = 0

  try {
    // `for await` destroys the stream on an early exit, so the cap throw below
    // leaves no backpressure on the connection every later call shares
    for await (const chunk of stream) {
      seen += (chunk as Buffer).length
      if (seen > limit) throw capExceededMidTransfer(maxAttachmentMb)
      if (seen > declared) claim.take(Math.min((chunk as Buffer).length, seen - declared))
      chunks.push(chunk as Buffer)
    }
  } catch (err) {
    if (err instanceof ToolError) throw err
    throw new ToolError('server', 'the attachment transfer ended before the part was complete')
  }
  return Buffer.concat(chunks)
}
