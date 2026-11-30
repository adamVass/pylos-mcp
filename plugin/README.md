# pylos-mcp

**Your mail client shows you the message. pylos-mcp shows your assistant what it hides.**

Warnings: `sender_mismatch`, `hidden_text`, `instruction_patterns`, `mixed_script`, `encoded_blob`

Reads and drafts by default. Sending starts off. No bcc anywhere.

```
/plugin install pylos-mcp --marketplace adamVass/pylos-mcp
```

## What this plugin runs and sends

The plugin starts `pylos-mcp` from npm at the version this plugin pins, which needs Node.js 22 or newer. It connects only to your provider's IMAP and SMTP servers, plus Microsoft's sign-in for Outlook and Microsoft 365. pylos sends nothing anywhere else. Claude Code keeps your password in the system credential store, and it reaches only your mail server.

The Outlook sign-in keeps a refresh token file in a `pylos-mcp` folder in your user config directory. Uninstalling the plugin does not delete it, so remove the file yourself to sign out.

Reading and drafting are on by default and everything else is off. The [limits the server enforces](https://github.com/adamVass/pylos-mcp#what-this-can-never-do) hold whatever you turn on.

The plugin's settings form has no field for `EMAIL_PASSWORD_CMD`. If you keep your password in a keychain, use the [`claude mcp add` setup](https://github.com/adamVass/pylos-mcp#quick-start) in the main README instead.

Everything else, from provider setup to every setting, is in the [main README](https://github.com/adamVass/pylos-mcp#readme).
