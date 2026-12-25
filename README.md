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

## Lab: Azure / OpenAI / Gemini voice comparison (experimental)

The ordinary practice and Azure analysis flows are unchanged. In the authenticated
Lab, record once, assess once, then generate A/B/C from the same finalized Japanese
voice script. Two distinct takes per provider may be generated manually. Each
take can be replayed locally and rated by kind, location/scope, intensity and
naturalness. Log revisions retain comparison metadata and ratings under
`lab.voiceComparison.takes`; no audio files are stored in those logs.

Configuration (server environment only, never put keys in the browser):
- Keep existing Azure and validation-log settings.
- `OPENAI_API_KEY`: OpenAI API project with access to `gpt-realtime-2.1-mini`.
- `GEMINI_API_KEY`: Gemini API project with access to `gemini-3.8-flash-tts`.
- `LAB_GENERATIVE_VOICE_ENABLED=true`: enable only after cost approval.
  Without this setting the two generative providers are disabled, even if keys exist.
- The authenticated comparison endpoint counts up to 18 generation requests per
  Japan calendar day, one concurrently, two takes per provider/attempt. This
  is an in-process safety limit, not a billing cap; restarts reset the count.
  Failed provider requests count and are not automatically retried. Azure's
  existing internal style fallback can still perform a second provider call.
- Track billing using the provider dashboards. The logs contain latency, response
  size, duration when available, and usage token counters when provided, not a
  guaranteed per-request invoice amount.
- New services receive only the Japanese voice script and limited delivery
  instructions, not original English audio, diagnosis JSON, or feedback.
  Different voices and probabilistic prosody make this an experimental,
  listener-judged comparison; fine local timing/pitch control is not guaranteed.

Checks: `npm ci`, `npm run check`, `npm run smoke:v012`, `npm run test:validation`,
`node --test scripts/test-mirror-root.js`, `npm run test:comparison`.
The comparison tests mock provider requests and do not incur charges. After
deployment to a test environment, verify authentication, provider key/model
access, iPhone audio playback and log synchronization before judging voice quality.

### ミラー用和訳の設計原則（explicit-object-v1）

通常の自然な和訳と、英語の単語・イディオムの癖を局所的に移せるミラー用和訳を区別する。
ミラー用和訳は癖の有無に依存せず、模範・学習者ミラー両方で同じ訳文を用いる。
意味の対応が確定した語句を優先し、その語句内で前・中・後を反映する。省略される語は、
自然な表現で明示できる場合に限り明示し、無関係な語句に癖を転嫁しない。
最初の実装は Could you help me?（通常：手伝ってもらえますか？／ミラー：私を手伝ってもらえますか？）。
me の対応先は「私（わたし）」で、助詞「を」には局所的な癖を移さない。
録音収集の日本語訳は録音ごとに保存する。旧録音の訳文や音声を新しい訳文に置換しない。

### Lab のガイド付き検証（lab-guided-patterns-v1）

検証英文は iPhone のネイティブ選択欄を避け、選択中の英文を常時表示するボタンと
12英文のボタン一覧で選ぶ。Could you help me? に限り、自然読み・me の m の弱化・
me の母音引き伸ばしの3パターンを選択できる。自由設定と他の11英文の従来の設定も残す。
録音開始時の選択を `lab.guidedPattern`（版・ID・対象・種類・期待結果）および
`lab.condition`・`lab.intended` に記録し、診断APIには一切渡さない。
同じパターンを繰り返すか、次の検証パターンへ進むかを選べる。
保存済み録音の取り込み時は元の録音条件を維持し、ガイド付きパターンへ自動分類しない。
