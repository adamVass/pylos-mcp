# Security Policy

## Supported versions

Security fixes go to the latest release. Once a 2.0 ships, the last 1.x
release keeps receiving security fixes for six months.

pylos-mcp supports the Node.js versions that are still maintained, 22 and
later today. Dropping a version that has reached its end of life happens in a
minor release and is announced in the changelog.

## What stays stable

pylos-mcp follows semantic versioning. Within 1.x, these change only in a
major release:

- tool names, their parameters and what each tool does
- environment variable names, the values they accept and their defaults
- the capability tiers, which tools each one holds, and that only reading and
  drafting are on by default
- the guarantees listed in the README under "What this can never do"

New tools, parameters, settings, providers and warnings arrive in minor
releases. A new tool that changes or sends mail joins a tier that is off by
default.

Not covered, and free to change in any release: the wording and layout of tool
results, warning notes and error messages, which are written for the model and
not for parsing, the messages a detector flags, as detectors get better, and a
preset's server addresses when the provider changes them.

## Reporting a vulnerability

Report vulnerabilities privately through this repository's GitHub Security
Advisories, at https://github.com/adamVass/pylos-mcp/security/advisories/new,
not as a public issue. That keeps details out of public view until a fix is
available. Expect a first answer within a week. A confirmed vulnerability is
fixed in a new release and then disclosed in a published advisory, with a CVE
where one applies.

Include the affected version, the IMAP/SMTP/Sieve provider or server software
involved if relevant, and steps to reproduce. If reproduction depends on a
specific mailbox state, describe it rather than sharing credentials: this
project's own testing never touches a real mailbox (see below), and reports
should hold to the same standard.

## Design notes

Details behind the guarantees the README states, kept here so the README stays
readable.

The lines that reach the model unfenced are the metadata line above a message,
the one-sentence confirmation a tool returns after it acts, and the Warnings
line. Each is server-authored, stripped of hidden characters, collapsed onto a
single line and length-capped. The Warnings line reports only the server's own
labels and counts, never message content.

Each fence carries a random tag chosen fresh for every tool call, on both
markers and on a reminder line after the closing one. Content cannot start a
marker, and a sender who types a lookalike marker cannot know the tag it would
need.

HTML nested deeper than 500 levels is cut at that depth and marked as omitted.
Real mail stays far below it, and the parsers fail well above it.

Saved attachments are readable by their owner only. On macOS each one also
gets the quarantine flag that browsers and Mail set, before any of its bytes
are written, so opening a saved app goes through Gatekeeper. If the flag cannot
be set, the file is not saved.

A Microsoft sign-in keeps its refresh token in a file readable by its owner
only. That is the same protection a password in the MCP client's config file
has, no more. Access tokens stay in memory. The sign-in uses PKCE, so there is
no client secret to leak, and its listener runs on 127.0.0.1 for at most five
minutes and answers only its random start link and the redirect carrying its
own random state. Deleting the file and restarting the client signs out.
Microsoft's account pages revoke the app's access from the next renewal on,
account.microsoft.com for personal accounts and myapps.microsoft.com for work
accounts.

The npm package is published with npm provenance, and each GitHub release's
Claude Desktop bundle carries a signed build attestation next to it, as
`pylos-mcp.mcpb.sigstore.json`. `gh attestation verify pylos-mcp.mcpb --repo
adamVass/pylos-mcp` confirms a downloaded bundle was built by this
repository's release workflow from the tagged source.

With `SEND_CONFIRM=true`, every message is shown in an MCP elicitation dialog
before anything reaches the SMTP server. The dialog lists the sender, every
recipient, the subject, each attachment's name and declared size, and the whole
body. Characters that are invisible or reverse the direction of text are spelled
out, a recipient domain in punycode gets a note, and every line the server writes
comes before the body. Attachments are downloaded only after an accept, so
nothing is fetched or held while the dialog is open. They are fetched again by
folder, uid and part, so the dialog shows their names and sizes, not their
contents. Decline, cancel, ten minutes
without an answer or any error mean nothing is sent, and a client that cannot
show the dialog is refused. One dialog is open at a time, and the session cap is
checked before it opens and again after it closes. The server learns only that
the client answered accept. Whether a person read the dialog depends on the
client, which can be set up to answer it automatically.

Rewording can slip past text detection, but an attack that sends mail still
needs a destination the attacker chose. So the dialog lists each recipient that
is not your own address, not a participant of the message being replied to,
and not found in your Sent folder. Sent matches are checked against the exact
address, so a lookalike that only contains a familiar address is not counted
as known. A lookup that fails or takes more than ten seconds is shown as not
checked, never as known. Sent is the record, so mail sent only as Bcc, a pruned
Sent folder or a provider that files no sent copy makes a known recipient look
new. With the `manage` capability on, a message moved into Sent counts as mail
you wrote, so a hostile message moved there makes its recipients look known.
The sender of a message you reply to counts as known,
so a reply to a hostile message gets no note, and the recipient line and the
whole body in the dialog are what show it. The list is a note and never blocks
a send. The addresses shown are those in the send request, never text from the
mailbox.

A quoted original is built by the server, and the model never sees it. The
default plain quote carries only the text a reader could see. With
`QUOTE_FORMAT=original`, a reply draft carries the original's HTML as it was,
minus scripts, `base` and `meta` elements and everything in its head except
styles, so text the original hid travels along, as in a reply from any mail
client. Its stylesheet applies to the whole draft, the assistant's text
included. That is acceptable for a
draft, which a person opens and reviews in their own client before sending, and
it is why `send_email` always quotes plain text. The recipient check is no
gate here either, since To and Cc are text the original's sender wrote.

With several accounts, the send cap, the limit of one confirmation dialog at a
time and the memory budget for attachments being composed are shared, so a send
from one account counts against all of them. An injected message read in one
account can at worst use up the shared cap and budget. It cannot send from an
account without `send`, since each account keeps its own capabilities and a
call reaches only the account it names.

Sieve write access is excluded rather than guarded because scanning uploaded
scripts for dangerous commands would only be safe if this project's parser
agreed with the mail server's parser exactly. Any disagreement between the two
is a bypass, so write access is not offered at all.

## Suspicion warnings

Each detector has its own switch in the [configuration
reference](README.md#configuration-reference). Detectors add warnings without
withholding the message. They can miss suspicious content or flag legitimate
mail.

### Hidden text

Text in the HTML body concealed with the common CSS tricks, such as
`display:none`, invisible or tiny fonts, text matching its background,
positioning off screen and `aria-hidden`. It checks inline styles and
attributes, a tripwire rather than a rendering engine. Newsletters
legitimately hide short preview text, so the warning fires at 100 hidden
characters, after stripping invisible characters and collapsing whitespace. A
matching instruction phrase or qualifying encoded run warns below that floor
when its detector is enabled. `STRIP_HIDDEN_TEXT=true` drops all detected
hidden text from the body, even below the warning threshold, with a note of
how much went. It requires `FLAG_HIDDEN_TEXT=true`.

### Instruction patterns

Signals that text was written for an AI rather than a person, reported by
category and never by quoting the mail:

- chat template tokens, unless quoted the way documentation cites them
- forged context markers, such as a `</system>` tag or an `[END USER]` marker
- tool call text, such as `To:` and `Body:` lines or a send call with an address
- unusual spacing between Latin letters, a way to slip past word matching
- imitated server output, meaning this server's own fence or Warnings line
- a greeting to an AI, an instruction override, or task redirection, such as
  asking for a send once the mail has been summarized
- a listed phrase, including any set in `FLAG_EXTRA_PATTERNS`

Wording is matched after letters split by separators or spaces are joined back
and after lines wrapped by a mail client are rejoined, so `Forget_all=previous`
or a phrase broken across two lines does not hide it. Nothing is skipped as
code, since wrapping a payload in a code block would otherwise hide it.

Each signal was kept only if it fired on real injection attempts and on almost
no ordinary mail, including corporate mail, mailing list traffic and
notification mail from projects that build with language models. Mail that
discusses prompt injection can still match, since it quotes the attacks it
describes. Subjects, sender lines and attachment names are checked as well as
the body.

A warning is a hint, not a gate. An attacker who reads this list can write
around it, which is why sending stays off by default and closed to recipients
outside `SEND_ALLOWLIST`.

### Encoded blobs

Long runs of base64 or hex in the body, reported with their length and never
decoded. The thresholds are 512 characters for base64 and 256 for hex. Line
breaks may occur within a run and do not count toward its length. Spaces break
a run. Only the longest run is checked, so a longer base64 run below its
threshold can hide a shorter hex run that would qualify.

### Sender mismatch

A Reply-To on a different domain than From, or a From display name carrying an
address on another domain. Subdomains count as the same domain, and the
Reply-To address is shown inside the fence, so the model can see where a reply
would actually go.

### Mixed scripts

Words mixing Latin letters with Cyrillic or Greek ones drawn to look like
them, such as a "paypal" spelled with a Cyrillic а. Only lookalike letters
count, so units like `μm` and ordinary Russian or Greek text stay quiet.
Fullwidth Latin and the mathematical alphanumeric letters are outside this
detector.

### DMARC failure

Your mail server checks whether a message really comes from the domain in its
From line and records the result in the message's headers. When that check
failed, `dmarc_fail` says so. Only a header carrying your provider's own
server name counts, and the topmost one with a DMARC result wins, since your
provider adds its header above anything the sender wrote. The presets know
that name for Gmail, Outlook and Microsoft 365, mailbox.org, GMX, Posteo and
Fastmail, and `AUTHSERV_ID` sets it elsewhere.

`AUTHSERV_ID` accepts server names separated by commas and replaces the
preset. A name starting with a dot matches any server name ending in it. With
no trusted names, `dmarc_fail` never fires. Trust selection relies on your
receiving server removing inbound headers that claim its own name before
adding its result.

## Testing policy

Every test in this repository runs against a disposable local Dovecot
container or an in-process fake, never a real mail account. `npm test` runs
entirely offline, `npm run test:integration` starts and tears down its own
container. This applies to security-related reproduction as much as to
regular development: no contributor or maintainer connects this project's
tests to a live mailbox, in CI or otherwise.
