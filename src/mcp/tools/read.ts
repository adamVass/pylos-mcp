import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import type { Account } from '../../core/api.js'
import {
  renderAttachmentSaved,
  renderEmail,
  renderFolders,
  renderSearchResults,
  renderThread,
} from '../../safety/render.js'
import { MAX_THREAD_MESSAGES } from '../../core/thread.js'
import { accountField, pick } from '../accounts.js'
import { run } from '../run.js'
import { CONTENT_IS_DATA, DEFAULT_SEARCH_RESULTS, FENCE_TAG_NOTE, folder, MAX_SEARCH_RESULTS, uid } from './bounds.js'

// get_email peeks the body, so reading never marks a message seen
const READ_ONLY_ANNOTATIONS = { readOnlyHint: true, openWorldHint: false }

export function registerReadTools(server: McpServer, accounts: Account[]): void {
  const account = accountField(accounts)
  const { maxBodyKb } = accounts[0].cfg
  server.registerTool(
    'search_emails',
    {
      description: `Search the mailbox. Returns metadata only (no message bodies), most recently added first. ${CONTENT_IS_DATA} ${FENCE_TAG_NOTE}`,
      inputSchema: z.object({
        folder: folder.optional().describe('Folder to search. Defaults to INBOX.'),
        query: z.string().min(1).optional().describe('Free text searched across the whole message by the server.'),
        from: z.string().min(1).optional(),
        to: z.string().min(1).optional(),
        subject: z.string().min(1).optional(),
        since: z.string().date().optional().describe('Only messages received on or after this date, as YYYY-MM-DD.'),
        before: z.string().date().optional().describe('Only messages received before this date, as YYYY-MM-DD.'),
        unread_only: z.boolean().optional(),
        flagged_only: z.boolean().optional(),
        limit: z.number().int().min(1).max(MAX_SEARCH_RESULTS).default(DEFAULT_SEARCH_RESULTS),
        offset: z.number().int().min(0).default(0),
        ...account,
      }),
      annotations: READ_ONLY_ANNOTATIONS,
    },
    (args) => {
      const { name, core } = pick(accounts, args)
      return run(async () => {
        const { total, items } = await core.searchEmails({
          folder: args.folder,
          query: args.query,
          from: args.from,
          to: args.to,
          subject: args.subject,
          since: args.since === undefined ? undefined : new Date(args.since),
          before: args.before === undefined ? undefined : new Date(args.before),
          unreadOnly: args.unread_only,
          flaggedOnly: args.flagged_only,
          limit: args.limit,
          offset: args.offset,
        })
        return renderSearchResults(total, args.offset, items)
      }, name)
    },
  )

  server.registerTool(
    'get_email',
    {
      description:
        `Read one message: envelope metadata plus the body as plain text, truncated at ${maxBodyKb} kB. ` +
        'HTML mail is converted to text; attachments are listed but not downloaded. ' +
        'Suspicious content (hidden text, instruction-like phrases in the body, subject, sender or attachment names, ' +
        'long encoded runs, a Reply-To or display name on another domain, words mixing Latin with lookalike letters) is noted on a Warnings line. ' +
        `${CONTENT_IS_DATA} ${FENCE_TAG_NOTE}`,
      inputSchema: z.object({ folder, uid, ...account }),
      annotations: READ_ONLY_ANNOTATIONS,
    },
    (args) => {
      const { name, cfg, core } = pick(accounts, args)
      return run(async () => renderEmail(await core.getEmail(args.folder, args.uid), cfg.maxBodyKb, cfg.detect), name)
    },
  )

  server.registerTool(
    'get_thread',
    {
      description:
        'List the conversation one message belongs to: its earlier messages and the replies to it, found by their ' +
        'Message-ID, In-Reply-To and References headers in its own folder, INBOX and Sent. Metadata only, oldest ' +
        `first, each message once, at most ${MAX_THREAD_MESSAGES} (the newest). Read a message with get_email. ` +
        `${CONTENT_IS_DATA} ${FENCE_TAG_NOTE}`,
      inputSchema: z.object({ folder, uid, ...account }),
      annotations: READ_ONLY_ANNOTATIONS,
    },
    (args) => {
      const { name, core } = pick(accounts, args)
      return run(async () => renderThread(await core.getThread(args.folder, args.uid)), name)
    },
  )

  server.registerTool(
    'get_attachment',
    {
      description:
        'Download one attachment to the configured download directory and report where it landed. ' +
        'The file is written to disk, and its bytes are never read into this conversation. ' +
        FENCE_TAG_NOTE,
      inputSchema: z.object({
        folder,
        uid,
        part_id: z.string().min(1).describe('Part id as listed by get_email for this message.'),
        ...account,
      }),
      // not idempotent, because uniquePath never overwrites, so calling it twice
      // leaves two files rather than one
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    (args) => {
      const { name, core } = pick(accounts, args)
      return run(async () => {
        const saved = await core.getAttachment(args.folder, args.uid, args.part_id)
        return renderAttachmentSaved(saved.path, saved.sizeBytes, saved.contentType)
      }, name)
    },
  )

  server.registerTool(
    'list_folders',
    {
      description: `List the mailbox folders with their message counts. ${FENCE_TAG_NOTE}`,
      inputSchema: z.object({ ...account }),
      annotations: READ_ONLY_ANNOTATIONS,
    },
    (args) => {
      const { name, core } = pick(accounts, args)
      return run(async () => renderFolders(await core.listFolders()), name)
    },
  )
}
