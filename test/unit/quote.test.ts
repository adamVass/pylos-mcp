import { Readable } from 'node:stream'
import { expect, it } from 'vitest'
import { ComposeBudget, composeFromArgs, prepareBody } from '../../src/core/draft.js'
import { SendState, sendEmail } from '../../src/core/smtp.js'
import type { SendProposal } from '../../src/safety/outgoing.js'
import { confirmSendConfig, fakeClient, fakeSession } from './helpers.js'

const REF = { folder: 'INBOX', uid: 7 }
const QUOTED = 'Thanks\n\nOn Wed, 14 Oct 2026 09:12:00 GMT, Ann <ann@x.example> wrote:\n> hello'

const cfg = confirmSendConfig({ EMAIL_USER: 'me@x.example', CAPABILITIES: 'drafts,send', QUOTE_FORMAT: 'original' })

function original(body = 'hello\r\n') {
  const events: string[] = []
  const client = fakeClient({
    events,
    body: [Buffer.from(body)],
    message: {
      uid: 7,
      headers: Buffer.from('Message-ID: <orig@x.example>\r\n\r\n'),
      envelope: {
        date: new Date('2026-10-14T09:12:00Z'),
        from: [{ name: 'Ann', address: 'ann@x.example' }],
        to: [{ address: 'bob@x.example' }],
        replyTo: [{ address: 'list@x.example' }],
      },
      bodyStructure: { part: '1', type: 'text/plain', size: Buffer.byteLength(body) },
    },
  })
  return { events, session: fakeSession(client) }
}

const reply = { subject: 'Re: s', body: 'Thanks', inReplyTo: REF, quoteOriginal: true }

it('a quoted reply carries the original below the body and threads to it', async () => {
  const { session } = original()
  const prepared = await prepareBody(session, cfg, {
    ...reply,
    to: ['ANN@x.example', 'me@x.example'],
    cc: ['list@x.example'],
  })
  expect(prepared).toEqual({
    body: QUOTED,
    thread: { inReplyTo: '<orig@x.example>', references: ['<orig@x.example>'] },
    notes: [],
  })
})

it('a recipient who was not on the original is refused before the body is downloaded', async () => {
  const { events, session } = original()
  const refused = prepareBody(session, cfg, { ...reply, to: ['ann@x.example', 'eve@x.example'] })
  await expect(refused).rejects.toThrow(/recipients were not on it: eve@x\.example\. Nothing was saved/)
  expect(events).toEqual(['fetch'])
})

it('an original too long to quote whole is refused, not cut', async () => {
  const { session } = original('x'.repeat(600_000))
  await expect(prepareBody(session, cfg, { ...reply, to: ['ann@x.example'] })).rejects.toThrow(
    /too long to quote whole/,
  )
})

it('quote_original without in_reply_to, and a long body with no quote, are refused before any IMAP work', async () => {
  const { events, session } = original()
  await expect(prepareBody(session, cfg, { subject: 's', body: 'b', quoteOriginal: true })).rejects.toThrow(
    /needs in_reply_to/,
  )
  await expect(prepareBody(session, cfg, { subject: 's', body: 'x'.repeat(64_001) })).rejects.toThrow(
    'the message body is 65 kB, over the 64 kB limit',
  )
  expect(events).toEqual([])
})

it('the owner is shown the quote and its source, and the original is not read again after they accept', async () => {
  const { events, session } = original()
  let shown: SendProposal | undefined
  const send = sendEmail(
    session,
    cfg,
    new SendState(),
    { ...reply, to: ['ann@x.example'] },
    new ComposeBudget(),
    async (p) => {
      shown = p
      events.push('confirm')
      return true
    },
  )
  await expect(send).rejects.toMatchObject({ code: 'connect' })
  expect(events).toEqual(['fetch', 'download', 'confirm'])
  expect(shown).toMatchObject({ body: QUOTED, quotedFrom: REF })
})

it('a client that cannot show the dialog is refused before the original is read', async () => {
  const { events, session } = original()
  const send = sendEmail(session, cfg, new SendState(), { ...reply, to: ['ann@x.example'] }, new ComposeBudget())
  await expect(send).rejects.toThrow(/cannot show a confirmation dialog/)
  expect(events).toEqual([])
})

const NOTE_FORMATTING =
  "The quote keeps the original's formatting and images, and its images may load from the internet when the draft is opened."
const HTML = '<html><head><style>p{color:red}</style></head><body><p>hello</p><img src="cid:Logo@x"></body></html>'
const PNG = (id: string, part: string, size = 100) => ({
  part,
  type: 'image/png',
  id: `<${id}>`,
  disposition: 'inline',
  size,
})

const HTML_FILE_BESIDE_PLAIN = [
  { part: '1', type: 'text/plain', size: 10 },
  { part: '2', type: 'text/html', disposition: 'inline', dispositionParameters: { filename: 'report.html' }, size: 50 },
]

function htmlOriginal(
  html: string,
  structure: Record<string, unknown>[],
  htmlSize = html.length,
  children: Record<string, unknown>[] = [
    {
      part: '1',
      type: 'multipart/alternative',
      childNodes: [
        { part: '1.1', type: 'text/plain', size: 10 },
        { part: '1.2', type: 'text/html', size: htmlSize },
      ],
    },
  ],
) {
  const bytes: Record<string, Buffer> = {
    '1': Buffer.from('plain twin'),
    '1.1': Buffer.from('plain twin'),
    '1.2': Buffer.from(html),
    '2': Buffer.from(html),
  }
  const message = {
    uid: 7,
    headers: Buffer.from('Message-ID: <orig@x.example>\r\n\r\n'),
    envelope: {
      date: new Date('2026-10-14T09:12:00Z'),
      from: [{ name: 'Ann', address: 'ann@x.example' }],
      to: [{ address: 'bob@x.example' }],
    },
    bodyStructure: { type: 'multipart/mixed', childNodes: [...children, ...structure] },
  }
  const client = {
    fetchOne: async () => message,
    download: async (_uid: string, part: string) => ({
      content: Readable.from([bytes[part] ?? Buffer.alloc(100, 1)]),
      meta: {},
    }),
  }
  return fakeSession(client)
}

const draftArgs = { ...reply, to: ['ann@x.example'] }

it('an original mode draft carries the original as HTML and its referenced inline images, without filenames', async () => {
  const forwarded = {
    part: '3',
    type: 'message/rfc822',
    childNodes: [PNG('Logo@x', '3.1')],
  }
  const session = htmlOriginal(HTML, [PNG('logo@x', '2'), PNG('other@x', '4'), forwarded, PNG('Logo@x', '5', 0)])
  const prepared = await prepareBody(session, cfg, draftArgs, { allowOriginal: true })

  expect(prepared.inlineImages).toEqual([
    { partId: '2', contentId: 'logo@x', declaredBytes: 100, folder: 'INBOX', uid: 7 },
  ])
  expect(prepared.body).toBe('Thanks\n\nOn Wed, 14 Oct 2026 09:12:00 GMT, Ann <ann@x.example> wrote:\n> hello')
  expect(prepared.notes).toEqual([NOTE_FORMATTING])

  const { message, release } = await composeFromArgs(session, cfg, draftArgs, prepared, new ComposeBudget())
  release()
  const source = message.toString()
  expect(source).toContain('multipart/related')
  expect(source).toContain('Content-ID: <logo@x>')
  expect(source).not.toContain('filename')
})

it('the note counts the hidden characters and quotes nothing', async () => {
  const hidden = `<body><p style="display:none">${'secret '.repeat(10)}</p><p>hello</p></body>`
  const prepared = await prepareBody(htmlOriginal(hidden, []), cfg, draftArgs, { allowOriginal: true })
  expect(prepared.notes).toEqual([
    NOTE_FORMATTING,
    'The original hid at least 69 characters, and they travel with the quote.',
  ])
})

it.each([
  ['HTML over 512 kB', () => htmlOriginal(HTML, [], 600_000), 'its HTML is over 512 kB'],
  [
    'images over the cap',
    () => htmlOriginal(HTML, [PNG('logo@x', '2', 30_000_000)]),
    'its images are over MAX_ATTACHMENT_MB',
  ],
  ['no HTML part', () => original().session, 'it has no HTML version'],
  [
    'an HTML file beside a plain body',
    () => htmlOriginal(HTML, [], HTML.length, HTML_FILE_BESIDE_PLAIN),
    'it has no HTML version',
  ],
])('%s gives a plain quote and a note', async (_name, session, because) => {
  const prepared = await prepareBody(session(), cfg, draftArgs, { allowOriginal: true })
  expect(prepared.html).toBeUndefined()
  expect(prepared.inlineImages).toBeUndefined()
  expect(prepared.body).toMatch(/^Thanks\n\nOn Wed, 14 Oct 2026 09:12:00 GMT, Ann <ann@x\.example> wrote:\n> /)
  expect(prepared.notes).toEqual([`The original was quoted as plain text, because ${because}.`])
})

it('send_email quotes plain text even under QUOTE_FORMAT=original', async () => {
  let shown: SendProposal | undefined
  const send = sendEmail(
    htmlOriginal(HTML, [PNG('logo@x', '2')]),
    cfg,
    new SendState(),
    draftArgs,
    new ComposeBudget(),
    async (p) => {
      shown = p
      return true
    },
  )
  await expect(send).rejects.toMatchObject({ code: 'connect' })
  expect(shown?.body).toBe('Thanks\n\nOn Wed, 14 Oct 2026 09:12:00 GMT, Ann <ann@x.example> wrote:\n> plain twin')
})
