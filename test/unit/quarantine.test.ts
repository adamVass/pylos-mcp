import { execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { loadConfig } from '../../src/config.js'
import { getAttachment } from '../../src/core/message.js'
import { fakeClient, fakeSession } from './helpers.js'

it.runIf(process.platform === 'darwin')('flags a saved attachment with the real quarantine xattr', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pylos-quarantine-'))
  const client = fakeClient({
    message: {
      uid: 7,
      bodyStructure: {
        part: '1',
        type: 'application/pdf',
        disposition: 'attachment',
        dispositionParameters: { filename: 'report.pdf' },
        size: 5,
      },
    },
    body: [Buffer.from('hello')],
    meta: { contentType: 'application/pdf' },
  })
  const config = loadConfig({
    EMAIL_USER: 'a@mailbox.org',
    EMAIL_PASSWORD: 'pw',
    PROVIDER: 'mailbox.org',
    DOWNLOAD_DIR: dir,
  })

  const saved = await getAttachment(fakeSession(client), config, 'INBOX', 7, '1')

  const flag = execFileSync('/usr/bin/xattr', ['-p', 'com.apple.quarantine', saved.path], { encoding: 'utf8' })
  expect(flag).toMatch(/^0081;[0-9a-f]+;pylos-mcp;/)
})
