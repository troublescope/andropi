<p align="center">
  <img src="assets/brand/logo.png" width="120" alt="AndroPI logo">
</p>

<h1 align="center">AndroPI</h1>

<p align="center">An AI coding agent that runs on your Android phone.<br>
Write, run, preview and deploy code without a laptop.</p>

<p align="center">
  <a href="https://play.google.com/store/apps/details?id=com.imtaqin.andropi"><b>Google Play</b></a> ·
  <a href="https://github.com/imtaqin/andropi/releases/latest"><b>APK downloads</b></a> ·
  <a href="https://andropi.imtaqin.id"><b>Website</b></a>
</p>

<p align="center">
  <img src="store/en/screenshots-panorama.png" alt="AndroPI screenshots">
</p>

AndroPI puts the [pi coding agent](https://github.com/earendil-works/pi) on Android. The agent runs locally in a
bundled Node.js runtime. It reads and writes files, runs shell commands in a real Debian or Alpine container,
searches the web, and ships your project to GitHub Pages, Vercel or your own server. You bring the model:
Anthropic, OpenAI, Gemini, OpenRouter and the other providers pi supports — or your own OpenAI- or
Anthropic-compatible endpoint.

## Features

- **Chat with a coding agent.** Replies stream in real time, with code blocks, tool calls and a live HTML
  preview that updates while the agent writes the page.
- **Bring your own endpoint.** Connect a gateway that speaks OpenAI Chat Completions or Anthropic Messages,
  or a local OpenAI-compatible server such as Ollama, LM Studio or vLLM.
- **Linux container.** Debian or Alpine through proot, so `apt`, `pip` and `npm` work. It is on by default and is
  the agent's shell.
- **Projects.** Each chat can use its own folder, or you can open any folder on the phone. The app includes a file
  explorer, a code editor, project search, a diff view and a checkpoint/undo for every agent run.
- **Git and GitHub.** Sign in with GitHub's device code, then clone repositories, commit, push, pick branches,
  turn issues into pull requests and follow GitHub Actions runs.
- **Deploy.** GitHub Pages, Vercel, or SSH/rsync to your own servers. Dev servers can be shared with a public tunnel.
- **Terminal.** Multi-tab terminal with SSH to saved servers.
- **Agent controls.**
  - Approval modes: ask for everything, ask for risky actions only, or bypass all approvals.
  - Plan mode, message queue, and fork or edit-and-resend on any message.
  - Background tasks and schedules.
  - MCP servers, skills (with a searchable skills catalogue), prompt templates and slash commands.
- **Everyday use.**
  - Image and file attachments, and voice input.
  - Share to AndroPI from other apps; home screen widget and Quick Settings tile.
  - Notifications.
  - Usage and cost tracking with a daily budget, and automatic fallback to another model.
  - App lock, encrypted tokens, and backup and restore.
  - Themes and accents, English and Bahasa Indonesia.
- **Web search that survives DNS blocking.** DNS-over-HTTPS for the agent's network access.

## Custom providers

In **Settings → Models & providers → Add endpoint**, enter a name and choose the protocol your server exposes:

| Protocol | Example base URL | Chat request |
| --- | --- | --- |
| OpenAI Chat Completions | `https://gateway.example.com/v1` | `POST /v1/chat/completions` |
| Anthropic Messages (Claude) | `https://gateway.example.com/anthropic` | `POST /anthropic/v1/messages` |
| OpenAI Responses | `https://gateway.example.com/v1` | `POST /v1/responses` |

Provide an API key if the server requires one, then tap **Fetch models from the server**, or enter model IDs
manually (one per line). Save the endpoint and select one of its models from the chat's model picker.
Use HTTPS when connecting to an endpoint that requires a key.

## OpenRouter models

Connect the built-in **OpenRouter** provider and open the chat's model picker to refresh its catalog.
The refresh button next to **Providers** checks immediately; if the network is unavailable, the last list
stays usable. Pi gets an updated catalog from pi.dev and uses OpenRouter's account-specific model list
when available. This is separate from updating the Pi engine. **Fetch models from the server** for a
custom endpoint lists the model IDs returned by that endpoint.

## Firecrawl for web fetch

In **Settings → Web & DNS → Web fetch**, save a [Firecrawl API key](https://www.firecrawl.dev/app/api-keys).
`web_fetch` then uses Firecrawl to return Markdown for eligible public page URLs. Those URLs are sent to
Firecrawl and may consume credits. Requests with query parameters, IP addresses, common local hostnames,
or common raw-file paths go directly to the site. If Firecrawl fails, the agent tries a direct fetch.
Remove the key to use direct fetch only. This does not change `web_search` or its Brave and Tavily settings.

## Build

Requirements: Flutter (stable), Node.js 22.19+, Python 3 with `lief`, the Android SDK/NDK, and an Android 8+ device
(arm64, armv7 or x86_64). The repo's `mise.toml` installs all of it for this checkout only — [mise](https://mise.jdx.dev)
pins Flutter, JDK 17, the Android command-line tools, Node and Python without touching the machine's global
environment:

```bash
mise install                                # the toolchain, installed per checkout
mise x -- python -m pip install lief        # for tool/bundle_runtime.py
mise x -- sdkmanager --licenses             # accept the SDK licences once
mise x -- sdkmanager platform-tools "platforms;android-36" "build-tools;36.0.0" "ndk;28.2.13676358"
```

On Windows, do this once per shell before step 2: build scripts shell out to `python`, and the WindowsApps
App Execution Alias otherwise answers it with "Python was not found". `bin/python.cmd` forwards to the mise Python.

```powershell
$env:PATH = "$PWD\bin;$env:PATH"
```

```bash
# 1. Native runtime: node, git, ssh, rsync, curl, proot, ... from the Termux repository, repackaged as jniLibs
#    for arm64-v8a, armeabi-v7a and x86_64 (pass ABI names to build only some)
mise x -- python tool/bundle_runtime.py

# 2. The agent host (TypeScript), bundled into android/app/src/main/assets/agent.zip
cd agent && mise x -- npm ci && mise x -- node build.mjs && cd ..

# 3. The app. Two flavors:
#    full: GitHub builds, with "All files access" so projects can live in any folder on the phone
#    play: Google Play builds, without it (projects live in the app's workspace)
mise x -- flutter pub get
mise x -- flutter build apk --flavor full --release --split-per-abi --target-platform android-arm,android-arm64,android-x64
mise x -- flutter build appbundle --flavor play --release --target-platform android-arm,android-arm64,android-x64
```

Steps 1 and 2 generate files that are not in the repository (`jniLibs/`, `agent.zip`). Run them again after you
change `tool/` or `agent/`.

GitHub Actions checks Flutter, runs agent tests, and builds the agent bundle on pushes to `main` and on pull
requests. To run the checks locally with the pinned toolchain: `mise run check`, then
`cd agent && mise x -- npm ci && mise x -- npm test`.

## Signed APKs

The **Signed Android APK** workflow builds a universal `full` APK for arm64, armv7 and x86_64 on `main`.
It signs the APK on a separate runner, verifies the release certificate, and uploads the APK and `SHA256SUMS`
as the `andropi-signed-apk` Actions artifact.

```bash
gh workflow run android-apk.yml --ref main
gh run list --workflow android-apk.yml --branch main
gh run download <run-id> --name andropi-signed-apk
sha256sum -c SHA256SUMS
```

Maintainers configure an `android-signing` GitHub environment restricted to `main`. It needs the Actions
secrets `ANDROPI_KEYSTORE_BASE64` (a base64-encoded PKCS#12 keystore with alias `andropi-release`) and
`ANDROPI_KEYSTORE_PASSWORD` (the store and key password), plus the environment variable
`ANDROPI_SIGNER_SHA256` (the lowercase SHA-256 digest of the signing certificate in DER format).
Keep a protected backup of the same signing key. To update on Android, install the new universal APK over the
previous one **without uninstalling**. It must have the same application ID and signer and a newer Android
version code (the number after `+` in `pubspec.yaml`). An APK from this fork cannot update an upstream or Play
installation signed with a different key. By default the workflow delivers an Actions artifact; it does not
publish a release or update a device automatically.

### Publish from GitHub Actions

After CI passes on `main`, run `gh workflow run android-apk.yml --ref main -f publish=true`. A separate job
publishes the verified APK and checksums to GitHub Releases using the version name from the APK (`vX.Y.Z`).
The publishing job does not receive the signing key. This does not publish to Google Play.

### Updating the embedded Pi

Pi is bundled in the APK; updating a separate Termux/npm installation does not change it. From the checkout:

```bash
cd agent
mise x -- npm install --save-exact @earendil-works/pi-coding-agent@latest
mise x -- npm test
mise x -- node build.mjs
```

The bundle uses `package-lock.json` and boots the packaged host before creating `agent.zip`. Review the Pi
release notes and both npm manifest changes, then bump the app version and version code in `pubspec.yaml`.
After CI passes on `main`, dispatch **Signed Android APK** with the same signing environment. On first launch
after installation, the app replaces its bundled agent while keeping sessions, settings and workspaces.

## Layout

| Path | What it is |
| --- | --- |
| `lib/` | Flutter app (UI in `lib/ui`, agent client in `lib/agent`) |
| `agent/src/` | Node host that runs pi and talks to the app over JSON lines |
| `agent/skills/` | Skills bundled with the app |
| `android/` | Kotlin side: runtime extraction, foreground service, share targets, widget, tile |
| `tool/` | Runtime bundler and the `box` container launcher |
| `store/` | Play Store assets (English and Indonesian) |

## Credits

- [pi](https://github.com/earendil-works/pi): the coding agent (MIT)
- [Termux packages](https://github.com/termux/termux-packages): the Android builds of Node.js, git, OpenSSH, proot
  and other tools bundled at build time, each under its own license
- [Storyset](https://storyset.com): illustrations
- [Lucide](https://lucide.dev) and [Simple Icons](https://simpleicons.org): icons
- [Geist](https://vercel.com/font): fonts (OFL)

## License

[MIT](LICENSE) © imtaqin ([@fdciabdul](https://github.com/fdciabdul))
