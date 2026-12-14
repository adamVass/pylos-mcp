import { expect, it } from 'vitest'
import { checkRecipients } from '../../src/core/known-recipients.js'
import { confirmSendConfig, fakeSession } from './helpers.js'

const cfg = confirmSendConfig()
const REPLY = { folder: 'INBOX', uid: 7 }
const SENT = [{ uid: 1, envelope: { to: [{ address: 'Boss@Bank.example' }], cc: [{ address: 'team@x.example' }] } }]
const ORIGINAL = {
  uid: 7,
  envelope: {
    from: [{ address: 'sender@x.example' }],
    to: [{ address: 'a@x.example' }],
    cc: [{ address: 'colleague@x.example' }],
  },
}

type Search = (query: { or: { to: string }[] }) => Promise<number[] | false>

// substring matching, as IMAP SEARCH does
const searchSent: Search = async ({ or }) =>
  SENT.filter((m) => [...m.envelope.to, ...m.envelope.cc].some((p) => p.address.toLowerCase().includes(or[0].to))).map(
    (m) => m.uid,
  )

function mailbox(
  over: { search?: Search; fetchOne?: () => Promise<unknown>; fetchAll?: (uids: number[]) => Promise<unknown[]> } = {},
) {
  const client = {
    search: searchSent,
    fetchAll: async (uids: number[]) => SENT.filter((m) => uids.includes(m.uid)),
    fetchOne: async () => ORIGINAL,
    noop: async () => {},
    ...over,
  }
  return fakeSession(client, { specialUse: async () => 'Sent' })
}

const send = (to: string[], cc: string[] = [], inReplyTo?: typeof REPLY) => ({
  to,
  cc,
  inReplyTo,
  subject: 's',
  body: 'b',
})

it('own address, reply participants and earlier Sent recipients are known, matched exactly and caselessly', async () => {
  const args = send(
    ['A@x.example', 'Sender@x.example', 'boss@bank.example', 'ss@bank.exampl'],
    ['colleague@x.example', 'TEAM@x.example', 'stranger@y.example'],
    REPLY,
  )
  expect(await checkRecipients(mailbox(), cfg, args)).toEqual({
    unfamiliar: ['ss@bank.exampl', 'stranger@y.example'],
    unchecked: [],
  })
})

it('a failed lookup leaves the address unchecked, never known', async () => {
  const session = mailbox({
    fetchOne: async () => false,
    search: async (query) => {
      if (query.or[0].to === 'broken@y.example') throw new Error('NO')
      return searchSent(query)
    },
  })
  const args = send(['boss@bank.example', 'sender@x.example', 'broken@y.example'], [], REPLY)
  expect(await checkRecipients(session, cfg, args)).toEqual({
    unfamiliar: [],
    unchecked: ['sender@x.example', 'broken@y.example'],
  })
})

it('a lookup that outlasts the deadline leaves the address unchecked', async () => {
  const session = mailbox({ search: () => new Promise(() => {}) })
  expect(await checkRecipients(session, cfg, send(['stranger@y.example']), 10)).toEqual({
    unfamiliar: [],
    unchecked: ['stranger@y.example'],
  })
})

it('more matches than are verified, none of them exact, leaves the address unchecked', async () => {
  const near = Array.from({ length: 25 }, (_, i) => ({
    uid: i + 1,
    envelope: { to: [{ address: 'boss@bank.example' }] },
  }))
  const session = mailbox({
    search: async () => near.map((m) => m.uid),
    fetchAll: async (uids: number[]) => near.filter((m) => uids.includes(m.uid)),
  })
  expect(await checkRecipients(session, cfg, send(['ss@bank.exampl']))).toEqual({
    unfamiliar: [],
    unchecked: ['ss@bank.exampl'],
  })
})
