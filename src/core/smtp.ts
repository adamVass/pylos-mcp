// The only module in this server that transmits mail.

import { createTransport } from 'nodemailer'
import { passwordOf, SMTP_IMPLICIT_TLS_PORT, type Config } from '../config.js'
import { APP_PASSWORD_ADVICE, TLS_CA_ADVICE, ToolError, errorCode } from '../errors.js'
import type { SendProposal } from '../safety/outgoing.js'
import type { SentCopy } from '../safety/render.js'
import type { ImapSession } from './client.js'
import { checkAllowlist } from './address.js'
import {
  composeFromArgs,
  describeAttachments,
  prepareBody,
  type ComposeBudget,
  type DraftArgs,
  type PreparedBody,
} from './draft.js'
import { checkRecipients } from './known-recipients.js'
import { markAnswered } from './mailbox-ops.js'
import type { ReplyRef } from './reply.js'
import { secureOptions } from './tls.js'

/**
 * `inFlight` exists because the MCP SDK dispatches tool handlers through
 * `Promise.resolve().then()` and serializes nothing, so two send_email calls
 * are genuinely concurrent. A cap that counted only settled sends would let
 * every call in flight at `sent === cap - 1` through.
 */
export class SendState {
  sent = 0
  inFlight = 0
  // one dialog at a time, so a model looping on send_email cannot stack them up
  confirming = false
}

export interface SendArgs extends DraftArgs {
  to: string[]
}

/** resolves true only when the owner accepted, and never for a dialog that failed or timed out */
export type Confirm = (proposal: SendProposal) => Promise<boolean>

export interface SendResult {
  accepted: string[]
  /**
   * nodemailer resolves when only SOME recipients are refused, so without
   * `rejected` a partly failed send reads as a clean one.
   */
  rejected: string[]
  sent: number
  copy: SentCopy
  /** set only for a reply, and `answered` is false when the original could not be marked */
  reply?: { ref: ReplyRef; answered: boolean }
}

export async function sendEmail(
  session: ImapSession,
  cfg: Config,
  state: SendState,
  args: SendArgs,
  budget: ComposeBudget,
  confirm?: Confirm,
): Promise<SendResult> {
  const smtp = smtpTarget(cfg)
  const recipients = [...args.to, ...(args.cc ?? [])]

  // Both policy checks settle before any attachment is fetched, so a call that
  // was never going to be sent does no IMAP work and leaks nothing to the relay.
  // No allowlist means closed, not open: enabling send is the risky act, so the
  // guardrail stands until deliberately configured away.
  if (cfg.sendAllowlist === undefined) {
    throw new ToolError(
      'policy',
      'sending is closed: SEND_ALLOWLIST is not configured. Set SEND_ALLOWLIST=name@example.com,*@example.org to choose who can be addressed, or SEND_ALLOWLIST=* to allow anyone',
    )
  }
  const outsideAllowlist = checkAllowlist(recipients, cfg.sendAllowlist)
  if (outsideAllowlist.length > 0) {
    throw new ToolError(
      'policy',
      `recipients not in SEND_ALLOWLIST: ${outsideAllowlist.join(', ')}. Add them to SEND_ALLOWLIST, or set SEND_ALLOWLIST=* to allow anyone`,
    )
  }

  let confirmed: PreparedBody | undefined
  if (cfg.sendConfirm) {
    // never ask the owner about a send the cap would refuse anyway
    refuseAtCap(cfg, state)
    confirmed = await confirmSend(session, cfg, state, args, confirm)
  }

  const relayed = await relay(session, cfg, state, smtp, args, recipients, confirmed, budget)

  // held until the copy is filed, because the composed message still holds the encoded bytes
  try {
    // after the relay accepted and before the copy is filed, and never a reason to report the send as failed
    const reply = args.inReplyTo && { ref: args.inReplyTo, answered: await markAnswered(session, args.inReplyTo) }

    return {
      accepted: relayed.info.accepted.map(addressOf),
      // `rejected` only, never `rejectedErrors`: those carry the server's own
      // response text, which is what sendFailure exists to keep out.
      rejected: relayed.info.rejected.map(addressOf),
      sent: relayed.sent,
      copy: await saveCopy(session, cfg, relayed.message),
      reply,
    }
  } finally {
    relayed.release()
  }
}

async function relay(
  session: ImapSession,
  cfg: Config,
  state: SendState,
  smtp: { host: string; port: number },
  args: SendArgs,
  recipients: string[],
  confirmed: PreparedBody | undefined,
  budget: ComposeBudget,
) {
  // Reserved against the cap, not merely counted after the fact. The check and
  // the reservation are one synchronous step with no await between them, which
  // is what makes them atomic on a single-threaded runtime.
  refuseAtCap(cfg, state)
  state.inFlight += 1
  let release = (): void => {}

  try {
    // the allowlist and cap settled before any IMAP work, and no relay socket opens before this
    const prepared = confirmed ?? (await prepareBody(session, cfg, args))
    const composed = await composeFromArgs(session, cfg, args, prepared, budget)
    release = composed.release
    // transmitted and filed as the same bytes, so the Sent copy is exactly what recipients received, Message-ID included
    const { message } = composed

    // fetched before the relay call that sendFailure wraps, so a sign-in request reaches the caller as written
    const auth = session.tokens
      ? { type: 'OAuth2' as const, user: cfg.user, accessToken: await session.tokens.accessToken() }
      : { user: cfg.user, pass: passwordOf(cfg) }

    const info = await transport(cfg, smtp, auth)
      .sendMail({
        envelope: { from: cfg.user, to: recipients },
        raw: message,
        disableFileAccess: true,
        disableUrlAccess: true,
      })
      .catch((err: unknown) => {
        throw sendFailure(err, `${smtp.host}:${smtp.port}`, session.tokens !== undefined)
      })

    // Only once the server has taken the message: a send the relay refused must
    // not cost a slot. The total is captured WITH the increment rather than read
    // back later, or a concurrent send settling in between would make each call
    // report the other's position in the budget.
    const sent = (state.sent += 1)

    return { info, message, sent, release }
  } catch (err) {
    release()
    throw err
  } finally {
    // Released whichever way the send went, and before the copy is filed rather
    // than after: once the increment lands the cap is accounted on `sent`, so
    // holding the slot through the IMAP append would count the same message
    // twice and falsely refuse a concurrent send at the boundary.
    state.inFlight -= 1
  }
}

function refuseAtCap(cfg: Config, state: SendState): void {
  if (state.sent + state.inFlight >= cfg.sendSessionCap) {
    throw new ToolError(
      'policy',
      `session send cap reached (SEND_SESSION_CAP=${cfg.sendSessionCap}). Restart the server to send again`,
    )
  }
}

/**
 * Both refusals come before any IMAP work, and `confirming` is held across
 * preparing the body, so only one quoted original is in memory at a time.
 * Attachments are described but not downloaded, so nothing is held against the
 * compose budget while the dialog waits on a person.
 */
async function confirmSend(
  session: ImapSession,
  cfg: Config,
  state: SendState,
  args: SendArgs,
  confirm: Confirm | undefined,
): Promise<PreparedBody> {
  if (!confirm) {
    throw new ToolError(
      'policy',
      'SEND_CONFIRM is on, and this client cannot show a confirmation dialog, so nothing was sent. Save the message with create_draft instead, or the account owner can set SEND_CONFIRM=false',
    )
  }
  if (state.confirming) {
    throw new ToolError(
      'policy',
      'another message is waiting for the account owner to confirm it. Try again once they have answered',
    )
  }
  state.confirming = true
  try {
    const prepared = await prepareBody(session, cfg, args)
    const proposal: SendProposal = {
      account: cfg.account,
      from: cfg.user,
      to: args.to,
      cc: args.cc ?? [],
      subject: args.subject,
      body: prepared.body,
      attachments: await describeAttachments(session, cfg, args.attachments ?? []),
      inReplyTo: args.inReplyTo,
      quotedFrom: args.quoteOriginal ? args.inReplyTo : undefined,
      ...(await checkRecipients(session, cfg, args)),
    }
    const accepted = await confirm(proposal).catch(() => false)
    if (!accepted) {
      throw new ToolError(
        'policy',
        'the account owner did not accept this message in the confirmation dialog, so nothing was sent. Do not send it again unless they ask',
      )
    }
    return prepared
  } finally {
    state.confirming = false
  }
}

/**
 * Runs only after the relay accepted the message, and never throws: the message
 * already left, so a copy that could not be filed is a fact to report rather
 * than a failure to raise.
 */
async function saveCopy(session: ImapSession, cfg: Config, message: Buffer): Promise<SentCopy> {
  if (!cfg.sendSaveCopy) return { status: 'off' }
  try {
    const folder = await session.specialUse('\\Sent', 'Sent')
    const appended = await session.withMailbox(folder, (client) => client.append(folder, message, ['\\Seen']))
    return appended ? { status: 'saved', folder } : { status: 'failed' }
  } catch {
    return { status: 'failed' }
  }
}

function smtpTarget(cfg: Config): { host: string; port: number } {
  if (!cfg.smtp) throw new ToolError('server', 'SMTP is not configured. Set SMTP_HOST or PROVIDER')
  return cfg.smtp
}

function addressOf(recipient: string | { address: string }): string {
  return typeof recipient === 'string' ? recipient : recipient.address
}

function transport(
  cfg: Config,
  smtp: { host: string; port: number },
  auth: { user: string; pass: string } | { type: 'OAuth2'; user: string; accessToken: string },
) {
  return createTransport({
    host: smtp.host,
    port: smtp.port,
    // implicit TLS on 465, STARTTLS otherwise, and requireTLS makes that second
    // case fail closed instead of falling back to a cleartext session against a
    // server that does not offer the upgrade
    secure: smtp.port === SMTP_IMPLICIT_TLS_PORT,
    requireTLS: true,
    auth,
    // stdout is reserved for the MCP protocol, so nodemailer must never write to it
    logger: false,
    tls: secureOptions(smtp.host, cfg.tlsCaFile),
  })
}

/**
 * Built from the category and the configured host/port only: the underlying
 * error carries the server's own response text, which is attacker-controllable
 * on a relay the user does not run.
 */
function sendFailure(err: unknown, target: string, microsoft: boolean): ToolError {
  switch (errorCode(err)) {
    case 'EAUTH':
    case 'ENOAUTH':
      if (microsoft) {
        return new ToolError(
          'auth',
          'Microsoft refused sending for EMAIL_USER. On work accounts an administrator may need to turn on SMTP AUTH for this mailbox.',
        )
      }
      return new ToolError(
        'auth',
        `the SMTP server rejected the credentials. Check EMAIL_USER and the password; ${APP_PASSWORD_ADVICE}`,
      )
    case 'EDNS':
      return new ToolError('connect', `could not resolve the SMTP host in ${target}. Check SMTP_HOST`)
    case 'ETIMEDOUT':
      return new ToolError('connect', `timed out talking to ${target}. Check the network and any firewall`)
    case 'ETLS':
    case 'EREQUIRETLS':
      return new ToolError(
        'connect',
        `TLS could not be established with ${target}. If this is a private server with its own CA, ${TLS_CA_ADVICE}. The message was not sent in the clear`,
      )
    case 'ECONNECTION':
    case 'ESOCKET':
      return new ToolError(
        'connect',
        `could not establish an SMTP connection to ${target}. Check SMTP_HOST and SMTP_PORT`,
      )
    case 'EENVELOPE':
      return new ToolError(
        'server',
        `${target} refused the sender or one of the recipients, so nothing was sent. Check the addresses`,
      )
    default:
      return new ToolError('server', `${target} did not accept the message, so nothing was sent`)
  }
}
