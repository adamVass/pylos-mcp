import type { ImapFlow, MessageAddressObject } from 'imapflow'
import type { Config } from '../config.js'
import type { ImapSession } from './client.js'
import type { SendArgs } from './smtp.js'
import type { ReplyRef } from './reply.js'

export interface RecipientCheck {
  unfamiliar: string[]
  unchecked: string[]
}

// the owner is waiting on the dialog, so a slow server costs a note, not the send
const LOOKUP_TIMEOUT_MS = 10_000
const MAX_MATCHES = 20

/**
 * A note for the owner, never a gate. Addresses come back as the request wrote
 * them, never as the mailbox spells them.
 */
export async function checkRecipients(
  session: ImapSession,
  cfg: Config,
  args: SendArgs,
  timeoutMs = LOOKUP_TIMEOUT_MS,
): Promise<RecipientCheck> {
  const asWritten = new Map<string, string>()
  for (const r of [...args.to, ...(args.cc ?? [])]) {
    if (!asWritten.has(r.toLowerCase())) asWritten.set(r.toLowerCase(), r)
  }
  asWritten.delete(cfg.user.toLowerCase())

  const verdicts = new Map<string, 'known' | 'unfamiliar'>()
  let expired = false
  const lookups = async () => {
    const participants = args.inReplyTo
      ? await replyParticipants(session, args.inReplyTo).catch(() => undefined)
      : new Set<string>()
    for (const key of asWritten.keys()) if (participants?.has(key)) verdicts.set(key, 'known')
    const rest = [...asWritten.keys()].filter((key) => !verdicts.has(key))
    if (rest.length === 0) return
    const sent = await session.specialUse('\\Sent', 'Sent')
    await session.withMailbox(sent, async (client) => {
      // a mailbox selected earlier shows mail filed since by another client only after a sync
      await client.noop()
      for (const key of rest) {
        if (expired) return
        const found = await writtenTo(client, key).catch(() => undefined)
        if (found) verdicts.set(key, 'known')
        // a reply whose participants could not be read leaves the address unchecked, not unfamiliar
        else if (found === false && participants) verdicts.set(key, 'unfamiliar')
      }
    })
  }

  let timer: NodeJS.Timeout | undefined
  await Promise.race([
    lookups().catch(() => undefined),
    new Promise((resolve) => {
      timer = setTimeout(resolve, timeoutMs)
    }),
  ])
  clearTimeout(timer)
  expired = true

  const listed = (verdict: 'unfamiliar' | undefined) =>
    [...asWritten].filter(([key]) => verdicts.get(key) === verdict).map(([, address]) => address)
  return { unfamiliar: listed('unfamiliar'), unchecked: listed(undefined) }
}

async function replyParticipants(session: ImapSession, ref: ReplyRef): Promise<Set<string>> {
  const original = await session.withMailbox(ref.folder, (client) =>
    client.fetchOne(String(ref.uid), { envelope: true }, { uid: true }),
  )
  if (!original) throw new Error('original gone')
  const { from, to, cc } = original.envelope ?? {}
  return addressesOf([from, to, cc])
}

/** undefined when the search failed or matched more than was verified */
async function writtenTo(client: ImapFlow, address: string): Promise<boolean | undefined> {
  const uids = await client.search({ or: [{ to: address }, { cc: address }] }, { uid: true })
  if (uids === false) return undefined
  const newest = [...uids].sort((a, b) => b - a).slice(0, MAX_MATCHES)
  if (newest.length === 0) return false
  // SEARCH matches substrings, so ss@bank.co would otherwise pass on mail to boss@bank.com
  const messages = await client.fetchAll(newest, { envelope: true }, { uid: true })
  if (messages.some((m) => addressesOf([m.envelope?.to, m.envelope?.cc]).has(address))) return true
  return uids.length > newest.length ? undefined : false
}

function addressesOf(lists: (MessageAddressObject[] | undefined)[]): Set<string> {
  return new Set(lists.flatMap((list) => list ?? []).flatMap((a) => (a.address ? [a.address.toLowerCase()] : [])))
}
