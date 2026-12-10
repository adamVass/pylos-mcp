import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { loadConfig, ConfigError, MICROSOFT_CLIENT_ID } from '../../src/config.js'

const BASE = { EMAIL_USER: 'a@mailbox.org', EMAIL_PASSWORD: 'pw', PROVIDER: 'mailbox.org' }

const nodeCmd = (stdout: string) => `"${process.execPath}" -e "process.stdout.write('${stdout}')"`

describe('loadConfig', () => {
  it('fills IMAP host/port from provider preset', () => {
    const c = loadConfig(BASE)
    expect(c.imap).toEqual({ host: 'imap.mailbox.org', port: 993, starttls: false })
  })
  it('password presets send on 465', () => {
    expect(loadConfig({ ...BASE, CAPABILITIES: 'send' }).smtp).toEqual({ host: 'smtp.mailbox.org', port: 465 })
  })
  it('defaults capabilities to read+drafts', () => {
    expect([...loadConfig(BASE).capabilities].sort()).toEqual(['drafts', 'read'])
  })
  it('parses CAPABILITIES and always includes read', () => {
    const c = loadConfig({ ...BASE, CAPABILITIES: 'manage,sieve-read' })
    expect(c.capabilities.has('read')).toBe(true)
    expect(c.capabilities.has('drafts')).toBe(false)
    expect(c.sieve).toEqual({ host: 'imap.mailbox.org', port: 4190 })
  })
  it('rejects unknown capability names', () => {
    expect(() => loadConfig({ ...BASE, CAPABILITIES: 'send,sudo' })).toThrow(ConfigError)
  })
  it('requires SMTP settings when send is enabled and no preset provides them', () => {
    expect(() =>
      loadConfig({
        EMAIL_USER: 'a@x.example',
        EMAIL_PASSWORD: 'pw',
        IMAP_HOST: 'mail.x.example',
        CAPABILITIES: 'send',
      }),
    ).toThrow(ConfigError)
  })
  it('explicit IMAP_HOST/IMAP_PORT override the preset', () => {
    const c = loadConfig({ ...BASE, IMAP_HOST: 'other.example', IMAP_PORT: '1993' })
    expect(c.imap).toEqual({ host: 'other.example', port: 1993, starttls: false })
  })
  it('IMAP_STARTTLS starts on 143 unless IMAP_PORT says otherwise, and takes only true or false', () => {
    expect(loadConfig({ ...BASE, IMAP_STARTTLS: 'true' }).imap).toEqual({
      host: 'imap.mailbox.org',
      port: 143,
      starttls: true,
    })
    expect(loadConfig({ ...BASE, IMAP_STARTTLS: 'true', IMAP_PORT: '1143' }).imap.port).toBe(1143)
    expect(() => loadConfig({ ...BASE, IMAP_STARTTLS: 'yes' })).toThrow(ConfigError)
  })
  it('REPLY_STYLE parses in any order and rejects anything else', () => {
    expect(loadConfig({ ...BASE, REPLY_STYLE: '#3C3C3C, 10.5pt ,Segoe UI' }).replyStyle).toEqual({
      family: 'Segoe UI',
      sizePt: 10.5,
      color: '#3C3C3C',
    })
    for (const bad of ['20pt', '#fff', "Ari'al", 'Arial;color:red']) {
      expect(() => loadConfig({ ...BASE, REPLY_STYLE: bad })).toThrow(`REPLY_STYLE part "${bad}" is not a size`)
    }
    expect(() => loadConfig({ ...BASE, REPLY_STYLE: '10pt, 12pt' })).toThrow(
      'REPLY_STYLE gives more than one size, at "12pt"',
    )
  })
  it('QUOTE_FORMAT defaults to plain and takes only plain or original', () => {
    expect(loadConfig(BASE).quoteFormat).toBe('plain')
    expect(loadConfig({ ...BASE, QUOTE_FORMAT: 'original' }).quoteFormat).toBe('original')
    expect(() => loadConfig({ ...BASE, QUOTE_FORMAT: 'html' })).toThrow('QUOTE_FORMAT must be "plain" or "original"')
  })
  it('requires a host from either PROVIDER or IMAP_HOST', () => {
    expect(() => loadConfig({ EMAIL_USER: 'a@x.example', EMAIL_PASSWORD: 'pw' })).toThrow(ConfigError)
  })
  it('rejects unknown PROVIDER values', () => {
    expect(() => loadConfig({ ...BASE, PROVIDER: 'aol' })).toThrow(ConfigError)
  })
  it('requires exactly one of EMAIL_PASSWORD / EMAIL_PASSWORD_CMD', () => {
    expect(() => loadConfig({ EMAIL_USER: 'a@x.example', PROVIDER: 'gmail' })).toThrow(ConfigError)
    expect(() => loadConfig({ ...BASE, EMAIL_PASSWORD_CMD: 'echo x' })).toThrow(ConfigError)
  })
  // an empty password that loads fine fails later at the server as an opaque auth
  // error, pointing the reader at the credentials rather than the unset variable
  it('rejects an empty password from either source', () => {
    expect(() => loadConfig({ ...BASE, EMAIL_PASSWORD: '' })).toThrow(/EMAIL_PASSWORD/)
    expect(() => loadConfig({ ...BASE, EMAIL_PASSWORD: '   ' })).toThrow(/EMAIL_PASSWORD/)
    expect(() =>
      loadConfig({ EMAIL_USER: 'a@x.example', PROVIDER: 'mailbox.org', EMAIL_PASSWORD_CMD: nodeCmd('') }),
    ).toThrow(/EMAIL_PASSWORD_CMD/)
  })
  it('strips one trailing newline from the password command output, LF or CRLF', () => {
    const env = { EMAIL_USER: 'a@x.example', PROVIDER: 'mailbox.org' }
    expect(loadConfig({ ...env, EMAIL_PASSWORD_CMD: 'echo secret' }).password).toBe('secret')
    expect(loadConfig({ ...env, EMAIL_PASSWORD_CMD: nodeCmd('secret\\r\\n') }).password).toBe('secret')
  })
  it('parses knobs with defaults', () => {
    const c = loadConfig(BASE)
    expect(c.maxBodyKb).toBe(64)
    expect(c.maxAttachmentMb).toBe(25)
    expect(c.sendSessionCap).toBe(5)
    expect(c.draftsNoRecipients).toBe(false)
    expect(c.sendConfirm).toBe(false)
    expect(path.isAbsolute(c.downloadDir)).toBe(true) // ~ expanded
  })
  it('SEND_SAVE_COPY defaults on and rejects non-boolean values', () => {
    expect(loadConfig(BASE).sendSaveCopy).toBe(true)
    expect(loadConfig({ ...BASE, SEND_SAVE_COPY: 'false' }).sendSaveCopy).toBe(false)
    expect(() => loadConfig({ ...BASE, SEND_SAVE_COPY: 'no' })).toThrow(ConfigError)
  })
  it('lowercases SEND_ALLOWLIST entries', () => {
    const c = loadConfig({ ...BASE, CAPABILITIES: 'send', SEND_ALLOWLIST: 'Bob@X.example, *@Corp.example' })
    expect(c.sendAllowlist).toEqual(['bob@x.example', '*@corp.example'])
  })
  // a bare domain looks like it opens the gate and silently matches nobody
  it('rejects SEND_ALLOWLIST entries that can never match', () => {
    for (const entry of ['corp.example', '@corp.example', 'bob', '*@*.corp.example']) {
      expect(
        () => loadConfig({ ...BASE, CAPABILITIES: 'send', SEND_ALLOWLIST: `bob@x.example, ${entry}` }),
        entry,
      ).toThrow(ConfigError)
    }
    expect(loadConfig({ ...BASE, CAPABILITIES: 'send', SEND_ALLOWLIST: '*' }).sendAllowlist).toEqual(['*'])
  })
  it('an unreadable TLS_CA_FILE fails at startup, not at the first tool call', () => {
    expect(() => loadConfig({ ...BASE, TLS_CA_FILE: '/nonexistent/ca.pem' })).toThrow(ConfigError)
  })
  it('rejects non-numeric ports and knobs', () => {
    expect(() => loadConfig({ ...BASE, IMAP_PORT: 'abc' })).toThrow(ConfigError)
    expect(() => loadConfig({ ...BASE, MAX_BODY_KB: '-1' })).toThrow(ConfigError)
  })
  // asserted as the whole sub-object, so a field renamed on either side shows up
  it('flag detectors default on, stripping defaults off, extra patterns default empty', () => {
    expect(loadConfig(BASE).detect).toEqual({
      hiddenText: true,
      instructionPatterns: true,
      encodedBlobs: true,
      senderMismatch: true,
      mixedScript: true,
      dmarcFail: true,
      stripHiddenText: false,
      extraPatterns: [],
    })
  })
  it('presets name their receiving server, and AUTHSERV_ID replaces the list', () => {
    expect(loadConfig(BASE).authservIds).toEqual(['incoming_mbo'])
    expect(loadConfig({ ...BASE, PROVIDER: 'fastmail' }).authservIds).toEqual(['.messagingengine.com'])
    expect(loadConfig({ ...BASE, PROVIDER: 'icloud' }).authservIds).toEqual([])
    expect(loadConfig({ ...BASE, AUTHSERV_ID: ' MX.Example.org , .relay.example ' }).authservIds).toEqual([
      'mx.example.org',
      '.relay.example',
    ])
    expect(loadConfig({ ...BASE, AUTHSERV_ID: ' , ' }).authservIds).toEqual(['incoming_mbo'])
    expect(() => loadConfig({ ...BASE, AUTHSERV_ID: '.' })).toThrow(ConfigError)
    expect(() => loadConfig({ ...BASE, AUTHSERV_ID: 'mx example' })).toThrow(ConfigError)
    expect(loadConfig({ ...BASE, FLAG_DMARC_FAIL: 'false' }).detect.dmarcFail).toBe(false)
  })
  it('FLAG_EXTRA_PATTERNS splits on pipes, trims, lowercases and drops empties', () => {
    const cfg = loadConfig({ ...BASE, FLAG_EXTRA_PATTERNS: ' Reply Only In Base64 | | do the secret step ' })
    expect(cfg.detect.extraPatterns).toEqual(['reply only in base64', 'do the secret step'])
  })
  it('treats empty env values as unset', () => {
    expect(loadConfig({ ...BASE, IMAP_HOST: '' }).imap.host).toBe('imap.mailbox.org')
    expect(loadConfig({ ...BASE, PROVIDER: '', IMAP_HOST: 'mail.x.example' }).imap.host).toBe('mail.x.example')
    expect(loadConfig({ ...BASE, MAX_BODY_KB: '' }).maxBodyKb).toBe(64)
    expect(loadConfig({ ...BASE, SEND_SAVE_COPY: '' }).sendSaveCopy).toBe(true)
    expect([...loadConfig({ ...BASE, CAPABILITIES: '' }).capabilities].sort()).toEqual(['drafts', 'read'])
  })
  it('treats an unfilled ${user_config.*} placeholder as unset', () => {
    const cfg = loadConfig({
      ...BASE,
      PROVIDER: '${user_config.provider}',
      IMAP_HOST: 'mail.x.example',
      SEND_ALLOWLIST: '${user_config.send_allowlist}',
    })
    expect(cfg.imap.host).toBe('mail.x.example')
    expect(cfg.sendAllowlist).toBeUndefined()
    expect(loadConfig({ ...BASE, IMAP_HOST: 'x${user_config.imap_host}' }).imap.host).toBe('x${user_config.imap_host}')
  })
  it('STRIP_HIDDEN_TEXT=true with FLAG_HIDDEN_TEXT=false is refused as inert', () => {
    expect(() => loadConfig({ ...BASE, STRIP_HIDDEN_TEXT: 'true', FLAG_HIDDEN_TEXT: 'false' })).toThrow(ConfigError)
    expect(loadConfig({ ...BASE, STRIP_HIDDEN_TEXT: 'true' }).detect.stripHiddenText).toBe(true)
  })
})

describe('PROVIDER=outlook', () => {
  const OUTLOOK = { EMAIL_USER: 'jane@outlook.example', PROVIDER: 'outlook' }
  const IMAP = 'https://outlook.office.com/IMAP.AccessAsUser.All'
  const SMTP = 'https://outlook.office.com/SMTP.Send'

  it('signs in through Microsoft on the Outlook hosts, asking for send rights only with send', () => {
    const read = loadConfig(OUTLOOK)
    expect(read.imap).toEqual({ host: 'outlook.office365.com', port: 993, starttls: false })
    expect(read.password).toBeUndefined()
    expect(read.microsoft).toEqual({
      clientId: MICROSOFT_CLIENT_ID,
      tenant: 'common',
      scopes: ['offline_access', IMAP],
    })

    const send = loadConfig({ ...OUTLOOK, CAPABILITIES: 'send' })
    expect(send.smtp).toEqual({ host: 'smtp.office365.com', port: 587 })
    expect(send.microsoft?.scopes).toEqual(['offline_access', IMAP, SMTP])
  })

  it('takes an organization app from MS_CLIENT_ID and MS_TENANT', () => {
    const c = loadConfig({
      ...OUTLOOK,
      MS_CLIENT_ID: 'ABCDEF01-2345-6789-abcd-ef0123456789',
      MS_TENANT: 'contoso.onmicrosoft.com',
    })
    expect(c.microsoft?.clientId).toBe('ABCDEF01-2345-6789-abcd-ef0123456789')
    expect(c.microsoft?.tenant).toBe('contoso.onmicrosoft.com')
  })

  it('refuses settings that cannot apply to a Microsoft sign-in', () => {
    expect(() => loadConfig({ ...OUTLOOK, EMAIL_PASSWORD: 'pw' })).toThrow(
      new ConfigError('PROVIDER=outlook signs in through the browser. Remove EMAIL_PASSWORD and EMAIL_PASSWORD_CMD'),
    )
    // refused before the command would run
    expect(() => loadConfig({ ...OUTLOOK, EMAIL_PASSWORD_CMD: 'exit 1' })).toThrow(
      new ConfigError('PROVIDER=outlook signs in through the browser. Remove EMAIL_PASSWORD and EMAIL_PASSWORD_CMD'),
    )
    expect(() => loadConfig({ ...OUTLOOK, CAPABILITIES: 'sieve-read' })).toThrow(
      new ConfigError('Microsoft does not offer Sieve. Remove sieve-read from CAPABILITIES'),
    )
    expect(() => loadConfig({ ...BASE, MS_TENANT: 'common' })).toThrow(
      new ConfigError('MS_CLIENT_ID and MS_TENANT apply only with PROVIDER=outlook'),
    )
    expect(() => loadConfig({ ...OUTLOOK, MS_TENANT: 'evil/../x' })).toThrow(
      new ConfigError('MS_TENANT must be a tenant ID or domain, got "evil/../x"'),
    )
    expect(() => loadConfig({ ...OUTLOOK, MS_CLIENT_ID: 'nope' })).toThrow(
      new ConfigError('MS_CLIENT_ID must be an application (client) ID, got "nope"'),
    )
  })
})
