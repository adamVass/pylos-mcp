# Releasing

Every step here is run manually by the repository owner. Nothing in CI publishes on its own.

## Sequence

1. Date the release in `CHANGELOG.md`. After tagging, the release workflow drafts a GitHub Release on the tag with the Claude Desktop bundle, `pylos-mcp.mcpb`, attached, along with its signed build attestation, `pylos-mcp.mcpb.sigstore.json`. Paste the same section into it and publish it, which is where people watching the repository see it, and what the README's download link points at.
2. Review and commit. The tree ships exactly what was reviewed.
3. Check the version. `package.json` carries the version npm will publish, `manifest.json` the version of the bundle, and `plugin/.claude-plugin/plugin.json` the version of the Claude directory plugin plus the `pylos-mcp@<version>` pin in its `npx` arguments. The release workflow's guard refuses a tag that disagrees with any of them.
4. Wait for the commit's CI run to be green on Linux, macOS and Windows, because the release workflow tests on Linux only. Then push a signed version tag. `.github/workflows/release.yml` runs the gates again and publishes through npm trusted publishing, which attaches provenance, something a local `npm publish` cannot produce and that cannot be added to a version afterwards. The build and tests run in a job without the publishing identity, and only the packed tarball reaches the job that publishes. The `files` field limits the package to `dist`. `package.json` ships alongside it, `mcpName` included, which is what makes a registry listing possible.

   The workflow holds no npm token. It publishes only because the package's trusted publisher on npmjs.com (Settings, Trusted Publisher, GitHub Actions) names `adamVass/pylos-mcp` and `release.yml`. npm expires a new trusted publisher entry that has not published within two days, so add or replace one right before tagging.

5. Verify the one-liner. From a clean directory, `npx -y pylos-mcp` should start and immediately fail with the configuration error naming `EMAIL_USER`, which proves the published binary resolves and runs.
6. Push `main`. The repository is the plugin's marketplace, so the plugin pin reaches Claude Code users from `main`, and pushing it before npm has the version would leave their server failing to start. The tag push already carried the commit to the release workflow.

## Registry listings

The npm package is the source of truth. Listings point at it, so they all come after `npm publish`.

The one piece that cannot wait is the name. `package.json` carries `mcpName`, and the registry validates it against the package it finds on npm, so a version published without it can never be listed under that version. It is in the tree already as `io.github.adamVass/pylos-mcp`. That is the form GitHub-based authentication requires, and it has to match the authenticated account's username exactly, capital V included, because the registry compares the two as plain strings.

- Official MCP registry: the release workflow's `registry` job publishes `server.json` once npm has the version, signing in with the run's own GitHub identity, so no login or token is involved. `server.json`'s `name` has to equal `mcpName`, and the tag check refuses a tag its `version` disagrees with.
- PulseMCP, Glama, mcp.so: web submission forms that take the npm package name and the repository URL.
- Claude directory: the portal tracks the `directory` branch, not `main`. The directory scans on push, before npm has the version, and a failed scan holds later versions for review until an Anthropic reviewer clears the plugin. So once npm publish is verified, run `git push origin vX.Y.Z^{commit}:refs/heads/directory`, then click Publish in the portal. Each version waits on a reviewer, so fixes reach plugin users later than npm users.
