# Changelog

Notable changes to pylos-mcp. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.8.0] - 2026-12-14

### Added

- With `SEND_CONFIRM=true`, the dialog names recipients with no earlier mail in your Sent folder, other than your own address and the participants of the message being replied to. Recipients that could not be checked are named too. It is a note and never blocks a send.

### Changed

- `instruction_patterns` looks for the structure and wording of text written for an AI instead of a short list of fixed phrases: chat template tokens, forged context markers, tool call text, unusual spacing, imitated server output, greetings to an AI, instruction overrides and task redirection. Phrases split by separators, spaced out letters or a client's line wrapping are still found, and so is text inside a code block. The note names the categories found instead of counting phrases, for example `instruction_patterns (greeting to an AI, instruction override in body)`.

## [1.7.0] - 2026-12-10

### Added

- `REPLY_STYLE` sets the font, size and color of the text above a quoted original in HTML reply drafts, such as `Arial, 10pt, #3C3C3C`, so replies match what you type in your mail client. It can be set per account and has a field in the Claude Desktop form.

### Changed

- With `QUOTE_FORMAT=original`, the text above the quote is now set at 11pt by default.

## [1.6.1] - 2026-11-30

### Added

- A Claude Code plugin, installed with `/plugin install pylos-mcp --marketplace adamVass/pylos-mcp`. It sets pylos up through a settings form and keeps the password in the system credential store.

### Fixed

- On Windows, a password printed by `EMAIL_PASSWORD_CMD` no longer keeps a trailing carriage return that made sign-in fail.

## [1.6.0] - 2026-11-30

### Added

- `QUOTE_FORMAT=original` makes reply drafts quote the original as it was, with its formatting, fonts and embedded images, so the reply looks like the rest of the thread in your mail client. The assistant still reads only plain text, and the draft result says when the original hid text, which then travels along as in any normal reply. It falls back to a plain quote, with a note, when the original has no HTML version or is too large. `send_email` keeps the plain quote. The default, `plain`, is unchanged.
- A prerelease tag such as `v1.5.0-rc.1` publishes to npm under `next`, skips the MCP registry and marks its GitHub release as a pre-release.

### Changed

- A smaller install, from about 130 packages to about 40. Version 2 of the MCP SDK leaves out the web server parts pylos never used, which were behind nearly every dependency security alert. Tools, settings and behavior are unchanged.
- nodemailer 10.6.1 and zod 4.6.7, with their upstream security fixes.

## [1.4.1] - 2026-11-24

### Fixed

- Some Claude Desktop versions pass a setting left empty in the form as its placeholder text, such as `${user_config.provider}`, and the server refused to start. Such placeholders now count as unset.

## [1.4.0] - 2026-11-03

### Added

- `--demo` serves a sample inbox instead of a real one, so the warnings can be tried in any client without an account. It reads no settings and connects to no mail server. Reading and drafting work as usual, and drafts stay in memory until the server stops.

## [1.3.0] - 2026-10-20

### Added

- One server can read several mailboxes. `ACCOUNTS=personal,work` names them, and each account's settings take its name as a suffix, such as `EMAIL_USER__WORK`. Every tool then takes a required `account`, and each tool lists only the accounts whose capabilities allow it. A call reaches only the account it names, so attachments, replies and quotes never cross between accounts. The send cap counts sends from all accounts together. Without `ACCOUNTS`, configuration and tools stay as they are.

## [1.2.0] - 2026-10-15

### Added

- `quote_original` on `create_draft` and `send_email` adds the original message below a reply, the way mail clients quote it. The server reads the original itself and leaves out text its HTML hid. It refuses when a recipient was not on the original, or when the original is too long to quote whole. Off by default. With `SEND_CONFIRM=true`, the dialog shows the quote and which message it came from.

### Changed

- A message body for `create_draft` and `send_email` can be at most 64 kB, quote included. Longer bodies were accepted before and are now refused, since a confirmation dialog that long is not read in full.

## [1.1.0] - 2026-10-14

### Added

- `SEND_CONFIRM=true` shows every message `send_email` would send in a confirmation dialog first, with its recipients, subject, attachments and whole body, and sends it only if you accept. It uses MCP elicitation, so clients that cannot show the dialog are refused and drafts remain the way to go there. Claude Desktop does not show these dialogs yet. Off by default.

## [1.0.1] - 2026-10-12

### Changed

- The README is shorter and explains the lethal trifecta, and which of its three parts pylos leaves out. Outlook setup moved to `docs/providers.md`, the details of each suspicion warning to SECURITY.md, and development notes to CONTRIBUTING.md.
- A new logo, in the README and as the icon clients and the Claude Desktop bundle show.

## [1.0.0] - 2026-10-11

The first stable release. SECURITY.md says what stays stable within 1.x and which versions get security fixes.

### Added

- `get_thread` lists the conversation a message belongs to, from its own folder, INBOX and Sent, oldest first, each message once and at most 50.
- `get_email` warns with `dmarc_fail` when your own mail server's DMARC check on the message failed. Only the header your provider wrote counts, recognized by its server name, which the presets know for Gmail, Outlook, mailbox.org, GMX, Posteo and Fastmail. `AUTHSERV_ID` sets it elsewhere, and `FLAG_DMARC_FAIL=false` turns the warning off.
- `IMAP_STARTTLS=true` connects to servers that offer IMAP only through STARTTLS, such as Proton Bridge in its default mode. The switch to TLS has to succeed before the login is sent, and a server that does not offer it is refused.
- Each release's Claude Desktop bundle comes with a signed build attestation, `pylos-mcp.mcpb.sigstore.json`, which `gh attestation verify` checks.
- `llms-install.md` walks an AI agent such as Cline through setting the server up.
- The server reports its description, website and icon to clients, and the MCP registry entry carries the icon too, so directories can show the logo.

### Changed

- Requires Node.js 22 or later, since Node 20 has reached its end of life. SECURITY.md now says which Node versions are supported and what stays stable within 1.x.
- The README starts with install buttons and per client setup, compares the approach with gaps email servers can have, and answers common questions.
- One description everywhere: "Email MCP server for Gmail, Outlook and any IMAP mailbox, hardened against prompt injection".
- The Claude Desktop form mentions that `*` lets sending reach anyone.
- Attachments download in 1 MB pieces instead of 64 kB, so a 25 MB file takes about 25 round trips to the server rather than about 500.
- `get_email` fetches the message headers only when there is a receiving server's verdict to read in them, and attachment downloads fetch only the message structure.
- The Sent and Drafts folders are looked up once per connection instead of on every draft, send and thread.

### Security

- Three checks on text a sender controls took time growing with the square of its length: a From display name, an inline style value and a body full of invalid bytes. One crafted message could stall the server for several seconds per call. All three now run in linear time.
- Release builds and tests run without the npm publishing identity, and only the packed tarball reaches the step that publishes. A compromised development dependency can no longer publish a version.

## [0.6.0] - 2026-10-11

### Added

- Outlook.com and Microsoft 365 accounts work with `PROVIDER=outlook`. The first tool call opens Microsoft's sign-in in the browser, and the sign-in is kept and renewed without asking again. `MS_CLIENT_ID` and `MS_TENANT` point it at an app registered in an organization's own tenant.
- Each release carries `pylos-mcp.mcpb`, a Claude Desktop bundle that installs the server in one click.

### Changed

- Provider presets carry their own SMTP port. `outlook` sends over STARTTLS on port 587, and every other preset stays on 465.

## [0.5.0] - 2026-10-10

### Added

- `create_draft` and `send_email` take `in_reply_to` with the original's folder and uid, so a reply carries the headers mail clients use to thread it under the original. The server builds the threading headers itself and never takes recipients from the original. After a reply is sent, the original is marked as answered, and the result says so if that could not be done.
- `get_email` shows when a message was sent and when it was received, and a Cc line.
- `search_emails` takes `flagged_only`.
- Text parts the body does not show, such as the second half of a body split around an image, are listed with the attachments instead of disappearing.

### Changed

- Search results show the date each message was received, which is the date `since` and `before` filter on.
- Base64 attachments are listed at about the size of the file they hold, rather than its larger encoded size.
- `MAX_ATTACHMENT_MB` now caps all the attachments of one message together, and of every message being composed at once. Ten 25 MB attachments no longer fit in one call.

### Security

- `<img` in plain text is defused like Markdown images, so a client that renders the result fetches no tracking pixel.
- An HTML document sent as plain text is converted and inspected like any HTML mail, so text it hides now raises a warning.
- Hidden text nested about 500 levels deep could reach the model without a warning, in fragments and in full HTML documents. The text is now converted from exactly what the hidden-text check inspected.
- More Cyrillic letters that pass for Latin ones raise `mixed_script`.
- HTML inside xmp, noscript, iframe, noembed, noframes and plaintext elements is inspected and converted as ordinary text, so it can no longer slip hidden text past the warning or replace the message body.

### Fixed

- A forwarded message could be shown as the body of the message forwarding it. It is now listed as a downloadable `.eml`.
- A message with an empty plain-text part showed no text. Its HTML version is used instead.
- An attachment whose name contained `![` was saved under a different name from the one reported.

## [0.4.1] - 2026-10-09

### Fixed

- A message whose Date header could not be parsed made `get_email` fail with an internal error, and took down every `search_emails` page it appeared on. Its date now shows as unknown.

### Changed

- The README opens with an animated example of what the server finds in one message, and the setup instructions now come before the security details.

## [0.4.0] - 2026-10-08

### Security

- The fence markers around mailbox content now carry a random tag chosen for each tool call, repeated on a reminder line after the content, so a lookalike closing marker typed into a message no longer reads as the real one.
- Markdown image syntax in message text is defused, so a client that renders Markdown no longer fetches an image through it.
- Saved attachments are readable by their owner only, and on macOS carry the quarantine flag, so a saved app goes through Gatekeeper before it runs.

### Added

- `get_email` warns with `mixed_script` when a word mixes Latin letters with Cyrillic or Greek lookalikes. `FLAG_MIXED_SCRIPT` turns it off.

### Changed

- Instruction-like phrases are matched regardless of extra spaces or line breaks, and are also looked for in subjects, sender lines and attachment names.
- Headings in HTML mail keep their original case instead of being converted to capitals.
- Table rows in HTML mail each get their own line, with cells separated, instead of running together into one word that could raise false warnings.
- Updated nodemailer to 10, which clears the last open audit advisory.

### Fixed

- A message nesting its HTML thousands of levels deep could not be read. Content past 500 levels is now cut and marked.

## [0.3.0] - 2026-10-08

A configuration that loaded on 0.2.0 can now fail at startup, if `SEND_ALLOWLIST` holds an entry that never matched anything or `TLS_CA_FILE` is unreadable. The error names the variable to fix. With `delete` off, `move_email` no longer accepts Trash as a destination.

### Security

- A message could forge the end of the untrusted-content fence by placing certain invisible characters, such as U+034F, variation selectors or Hangul fillers, between the `<` characters of the closing marker. Invisible characters are now matched by Unicode's Default_Ignorable_Code_Point property instead of a hand-maintained list, and the marker check also spans combining marks and format characters.
- `get_attachment` printed the saved path, which ends in a filename the sender chose, outside the fence. The path is now fenced, and the content type is printed only when it is a plain MIME type.
- A Reply-To display name carrying an address on the From domain could suppress the Reply-To mismatch warning. The warning now compares the actual Reply-To address.
- With `manage` on and `delete` off, `move_email` could still move a message into Trash. It now refuses Trash unless `delete` is enabled too.

### Fixed

- A body or Sieve script cut at the size limit could arrive without its truncation marker when HTML conversion or invisible-character stripping brought it back under the limit. The marker now follows whether the download itself was cut.
- A message declaring thousands of attachments produced an unbounded listing. `get_email` lists the first 50 and says how many more exist.
- `delete_email` on a message already in Trash reported a successful move. It now says the message is already there.
- The server now exits when the client closes its input, instead of lingering with an open IMAP connection.
- Attachments whose filenames exceeded the filesystem's limit could not be saved. Long names are now shortened, keeping the extension.
- A certificate issued for another hostname produced advice about `TLS_CA_FILE`, which cannot fix that. The error now names the mismatch.

### Changed

- `SEND_ALLOWLIST` entries that could never match, such as a bare domain, now fail at startup instead of silently refusing every send.
- An unreadable `TLS_CA_FILE` now fails at startup instead of at the first tool call.
- `EMAIL_PASSWORD_CMD` has 60 seconds to finish, so a command waiting on input no longer hangs startup.
- Updated the MCP SDK and transitive dependencies to clear security advisories. The remaining nodemailer advisory needs a major version upgrade and is left for the next release.

## [0.2.0] - 2026-09-01

### Added

- `get_email` warns with `sender_mismatch` when Reply-To is on a different domain from From, or when the display name carries an address on another domain. `FLAG_SENDER_MISMATCH` turns it off.
- `get_email` shows a fenced Reply-To line whenever it differs from From.

## [0.1.1] - 2026-08-10

### Fixed

- Empty environment variables are treated as unset, since bundle managers fill optional fields left blank with empty strings.

### Changed

- The MCP registry manifest is tracked in the repository.
- First release published from a version tag, with npm provenance.

## [0.1.0] - 2026-08-07

### Added

- Initial release: an IMAP email server for MCP clients that fences all mailbox content as untrusted data and never passes raw HTML to the model.
- Read tools are always on and drafting starts on. Managing, sending, deleting and read-only Sieve access each stay off until enabled.
- Sending is refused until `SEND_ALLOWLIST` names who may be addressed, and is capped per session.
- Warnings for hidden text, instruction-like phrases and long encoded runs.
- Provider presets for Gmail, iCloud, Yahoo, GMX, Fastmail, mailbox.org and Posteo.

[1.8.0]: https://github.com/adamVass/pylos-mcp/compare/v1.7.0...v1.8.0
[1.7.0]: https://github.com/adamVass/pylos-mcp/compare/v1.6.1...v1.7.0
[1.6.1]: https://github.com/adamVass/pylos-mcp/compare/v1.6.0...v1.6.1
[1.6.0]: https://github.com/adamVass/pylos-mcp/compare/v1.4.1...v1.6.0
[1.4.1]: https://github.com/adamVass/pylos-mcp/compare/v1.4.0...v1.4.1
[1.4.0]: https://github.com/adamVass/pylos-mcp/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/adamVass/pylos-mcp/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/adamVass/pylos-mcp/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/adamVass/pylos-mcp/compare/v1.0.1...v1.1.0
[1.0.1]: https://github.com/adamVass/pylos-mcp/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/adamVass/pylos-mcp/compare/v0.6.0...v1.0.0
[0.6.0]: https://github.com/adamVass/pylos-mcp/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/adamVass/pylos-mcp/compare/v0.4.1...v0.5.0
[0.4.1]: https://github.com/adamVass/pylos-mcp/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/adamVass/pylos-mcp/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/adamVass/pylos-mcp/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/adamVass/pylos-mcp/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/adamVass/pylos-mcp/releases/tag/v0.1.1
