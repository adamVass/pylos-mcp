import { expect, it } from 'vitest'
import { loadConfig } from '../../src/config.js'
import { renderHtmlQuote } from '../../src/safety/quote-html.js'
import { makeUntrusted } from '../../src/safety/untrusted.js'

const { detect } = loadConfig({ EMAIL_USER: 'a@x.example', EMAIL_PASSWORD: 'pw', IMAP_HOST: 'localhost' })

it('writes the model body and sender name as text and carries the original around them', () => {
  const original =
    '<html><head><meta http-equiv="refresh" content="0"><style>p{color:red}</style></head>' +
    '<body><script>alert(1)</script><base href="https://x.example/"><p>quoted</p><img src="cid:Logo@x"></body></html>'
  const quote = {
    from: makeUntrusted('"Jane <b>" <jane@example.com>'),
    sent: new Date('2026-10-14T09:12:00Z'),
    body: makeUntrusted(''),
    bodyIsHtml: true,
  }
  expect(renderHtmlQuote(quote, makeUntrusted(original), 'Hi <b>there</b>\nBye', detect)).toEqual({
    html:
      '<!DOCTYPE html><html><head><style>p{color:red}</style></head><body>' +
      '<div style="font-family:Aptos,Calibri,Arial,sans-serif;font-size:11pt">Hi &lt;b&gt;there&lt;/b&gt;<br>Bye<br><br>' +
      'On Wed, 14 Oct 2026 09:12:00 GMT, &quot;Jane &lt;b&gt;&quot; &lt;jane@example.com&gt; wrote:</div>' +
      '<p>quoted</p><img src="cid:Logo@x"></body></html>',
    cids: ['logo@x'],
    hiddenChars: 0,
  })
})

it('a deeply nested original is capped instead of overflowing the stack', () => {
  const quote = { from: makeUntrusted('Ann'), sent: null, body: makeUntrusted(''), bodyIsHtml: true }
  const deep = makeUntrusted(`<body>${'<div>'.repeat(100_000)}x</body>`)
  expect(() => renderHtmlQuote(quote, deep, 'Hi', detect)).not.toThrow()
})

it('writes the reply style on the block, family first', () => {
  const quote = { from: makeUntrusted('Ann'), sent: null, body: makeUntrusted(''), bodyIsHtml: true }
  const style = { family: 'Arial', sizePt: 10.5, color: '#3C3C3C' }
  expect(renderHtmlQuote(quote, makeUntrusted('<body>q</body>'), 'Hi', detect, style).html).toBe(
    '<!DOCTYPE html><html><head></head><body>' +
      `<div style="font-family:'Arial',Aptos,Calibri,Arial,sans-serif;font-size:10.5pt;color:#3C3C3C">Hi<br><br>On an unknown date, Ann wrote:</div>` +
      'q</body></html>',
  )
})
