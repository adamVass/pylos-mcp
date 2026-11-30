#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { loadAccounts, type ParsedAccount } from './accounts.js'
import { ConfigError } from './config.js'
import { openAccounts } from './core/api.js'
import { openDemo } from './demo/core.js'
import { buildServer } from './mcp/server.js'

/** exits before any ImapSession or transport exists, so a bad config never opens a socket */
function loadAccountsOrExit(): ParsedAccount[] {
  try {
    return loadAccounts(process.env)
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error('pylos-mcp: ' + err.message)
      process.exit(1)
    }
    throw err
  }
}

async function main(): Promise<void> {
  // one session per account, but the send cap and compose budget span all of them
  const { accounts, close } = process.argv.includes('--demo') ? openDemo() : openAccounts(loadAccountsOrExit())
  const server = buildServer(accounts)

  let closing = false
  const shutdown = (): void => {
    if (closing) return
    closing = true
    close().finally(() => process.exit(0))
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
  // a client may close the pipe without a signal, and the open IMAP connection
  // would keep an orphan alive holding one of the account's connection slots
  process.stdin.once('end', shutdown)
  // a failed stdout write closes the transport and pauses stdin, so 'end' never comes
  server.server.onclose = shutdown

  // stdout carries MCP protocol frames exclusively, so every diagnostic in this
  // codebase goes to stderr
  await server.connect(new StdioServerTransport())
}

main().catch((err) => {
  console.error('pylos-mcp: unexpected error', err)
  process.exit(1)
})
