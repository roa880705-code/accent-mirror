# Accent Mirror v0.12.0 Timeline Voice Script

Accent Mirror is a Japanese listener-facing pronunciation mirror.

Concept:

> Not how you speak. How they hear.

This prototype is not a simple pronunciation score app. It diagnoses how a learner's English may be heard, then turns that into a Japanese mirror experience.

## Current Architecture

- Browser microphone recording
- Node.js + Express local API
- Azure Speech Pronunciation Assessment
- Azure TTS for Japanese Mirror Voice
- API-first design, suitable for a future iPhone app:

```text
iPhone app -> API server -> Azure Speech / Azure TTS -> app response
```

Azure keys must stay on the API server, not inside the iPhone app.

## v0.12.0 Focus

v0.12.0 adds `Timeline Voice Script`.

The mirror engine now builds:

- `mirrorTimeline.phonemeTimeline`
  - word
  - phoneme
  - score
  - startMs
  - durationMs
  - vowel/consonant class

- `mirrorTimeline.japaneseMirrorTimeline`
  - source word
  - kana mirror
  - severity
  - reason
  - timing
  - pauseAfterMs

- `mirrorTimeline.pitchOverlay`
  - intonation status
  - early/final Hz
  - rise/fall in semitones

- `voiceScript`
  - Japanese voice segments
  - per-segment rate/pitch
  - real pause durations from the timeline

This is the bridge from:

```text
English phoneme analysis -> Japanese kana mirror -> Japanese Mirror Voice
```

## Current Test Phrase Coverage

The acoustic kana renderer currently has hand-tuned support for:

- Could
- you
- help
- me

Examples:

- final `d` only in `could`: `クドゥ(?)`
- long vowel + strong final `d`: `クルド?`
- weak `l` in `help`: `ヘウプ`
- weak `l` and `p` in `help`: `ヘウ`

## Run

Double-click:

```text
start-3003-visible.cmd
```

Or run from this folder:

```powershell
node server.js
```

Then open:

```text
http://localhost:3003/
```

Health check:

```text
http://localhost:3003/api/health
```

## Check

PowerShell may block `npm.ps1`, so use:

```powershell
node --check server.js
node --check src/services/mirrorGeneratorService.js
node --check src/services/azureTtsService.js
node --check public/app.js
```

or double-click:

```text
check-v012.cmd
```

## Next Product Step

Use real validation attempts to tune:

- kana mirror accuracy
- pause mapping
- weak-consonant Japanese voice behavior
- pitch/final-contour mapping
- more natural Japanese TTS voice selection




## Smartphone validation feedback (developer only)

- Feedback entered in a quirk card or validation field is saved on this device immediately.
- Entries are synchronized after a short pause, using one stable entry ID per assessment. Failed network requests remain pending. Use the reconnect button or reload after connecting.
- For private cross-device access, set `VALIDATION_ACCESS_KEY` in server environment variables (a randomly generated secret of at least 24 characters). Do not include it in source or URLs. Enter it in the developer validation form once per browser; an HttpOnly session cookie is valid for 30 days. If unconfigured, the server log endpoints are disabled; feedback stays on the device. There is no audio recording upload to the log store.
- **Before changing Render settings or deploying:** export the existing validation logs, including the current Render instance's records, to a private backup. Do not commit real validation data to GitHub.
- For persistent storage, attach a Render persistent disk at `/var/data` after approving the cost, and set `VALIDATION_LOG_DIR=/var/data/accent-mirror`. A path environment variable alone does not make storage persistent. Restore the backup into `/var/data/accent-mirror/validation-log.jsonl` before relying on the new deployment. Do not overwrite a newer disk file; merge by ID/revision.
- After deployment, verify that unauthenticated GET/POST `/api/validation-logs` return 401, that the owner can log in on both devices, and that a synthetic test entry remains after a restart. Use only synthetic test data and do not publish logs.
- For development: `npm run test:validation` exercises the access guard, durable revision store, and frontend autosave/retry without Azure requests. Keep the existing smoke test for the mirror engine.

The validation login protects diagnostic logs only. It is not end-user account authentication or a general API quota system; separately address those before public release.
