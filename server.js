require("dotenv").config();
const express = require("express");
const path = require("path");
const { createValidationAccess } = require("./src/services/validationAccess");
const { createValidationLogStore } = require("./src/services/validationLogStore");
const { createMirrorVoiceComparison } = require("./src/services/mirrorVoiceComparisonService");
const { contrastSets, getContrastSet, STORY_STAGES } = require("./src/config/contrastSets");
const { analyzeAzureRaw } = require("./src/services/contrastAnalysisService");
const { assessPronunciationFromWav, recognizeEnglishFromWav, assertAzureConfig } = require("./src/services/azurePronunciationService");
const { compareAttempts } = require("./src/services/contrastSessionService");
const { synthesizeJapaneseSpeech, synthesizeEnglishModelSpeech, synthesizeEnglishModelSpeechWav, synthesizeJapaneseSpeechWithSegmentTimings } = require("./src/services/azureTtsService");
const { analyzePitchFromWav, analyzeExpressiveness } = require("./src/services/audioPitchService");
const { buildDeviationTimeline, buildDeviationTimelineFromSpans } = require("./src/services/pitchAlignmentService");
const { buildNeutralVoiceScriptFromSegments, buildJapaneseMirrorPitchAnalysis, findMeaning } = require("./src/services/mirrorGeneratorService");
const app = express();
const PORT = Number(process.env.PORT || 3003);
// Azure App Service 等でGitHub連携デプロイを使う場合、デプロイのたびにアプリコード
// フォルダ(__dirname配下)が展開し直されるため、そこに書いたログは消えてしまう。
// VALIDATION_LOG_DIR を設定すれば、デプロイの影響を受けない永続領域
// (例: Azure App Service Linuxの /home/logs) にログを保存できる。
const LOG_DIR = process.env.VALIDATION_LOG_DIR || path.join(__dirname, "logs");
const VALIDATION_LOG_FILE = path.join(LOG_DIR, "validation-log.jsonl");

// ピッチ判定モデル基準化用: モデル音声(TTS)を毎回合成/評価すると遅くコストもかかるため、
// referenceText 単位でモデル側のWAVとAzure単語タイムスタンプをプロセス内キャッシュする。
// 合成/評価に失敗した場合はキャッシュに残さず、次回リクエストで再試行する。
const modelPitchReferenceCache = new Map();

async function getModelPitchReference(referenceText) {
  const cacheKey = referenceText.trim();
  if (!cacheKey) return null;
  if (modelPitchReferenceCache.has(cacheKey)) return modelPitchReferenceCache.get(cacheKey);

  const promise = (async () => {
    const modelSpeech = await synthesizeEnglishModelSpeechWav({ text: cacheKey });
    const modelAssessment = await assessPronunciationFromWav(modelSpeech.audio, cacheKey);
    return { wavBuffer: modelSpeech.audio, raw: modelAssessment.raw };
  })().catch((error) => {
    console.warn(`[pitch] model reference unavailable for "${cacheKey}":`, String(error.message || error));
    return null;
  });

  modelPitchReferenceCache.set(cacheKey, promise);
  const result = await promise;
  if (!result) modelPitchReferenceCache.delete(cacheKey);
  return result;
}

function parseJsonQuery(value) {
  if (!value) return null;
  try {
    return JSON.parse(String(value));
  } catch {
    return null;
  }
}

const validationAccess = createValidationAccess();
const validationStore = createValidationLogStore(VALIDATION_LOG_FILE);

app.use(express.json({ limit: "1mb" }));
app.use("/api/assess", express.raw({ type: ["audio/wav", "audio/x-wav", "application/octet-stream"], limit: "8mb" }));
app.use(express.static(path.join(__dirname, "public")));
app.use("/speech-sdk", express.static(path.join(__dirname, "node_modules", "microsoft-cognitiveservices-speech-sdk", "distrib", "browser")));

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    app: "Accent Mirror",
    version: "0.12.0-timeline-voice-script",
    port: PORT
  });
});

app.get("/api/contrast-sets", (_req, res) => {
  res.json({ contrastSets, storyStages: STORY_STAGES });
});

app.get("/api/validation-session", validationAccess.status);
app.post("/api/validation-session", validationAccess.login);
require("./src/services/recordingCorpus").installRecordingCorpusRoutes(app, express, validationAccess, path.join(LOG_DIR, "recording-corpus-v1"));

app.get("/api/validation-logs", validationAccess.requireAccess, async (req, res) => {
  try {
    const logs = await validationStore.recent(req.query.limit || 100);
    res.json({ ok: true, file: "logs/validation-log.jsonl", count: logs.length, logs });
  } catch (e) {
    res.status(500).json({ error: "Validation log read failed", detail: String(e.message || e) });
  }
});

app.post("/api/validation-logs", validationAccess.requireAccess, async (req, res) => {
  try {
    if (!req.is("application/json")) return res.status(415).json({ error: "JSON required" });
    const log = req.body?.log || req.body;
    if (!log || typeof log !== "object" || Array.isArray(log)) {
      return res.status(400).json({ error: "validation log object is required" });
    }
    if (typeof log.id !== "string" || !log.id || log.id.length > 160 || !["match", "miss", "unsure"].includes(log.verdict)) return res.status(400).json({ error: "valid id and verdict are required" });
    const saved = await validationStore.append(log);
    res.json({ ok: true, file: "logs/validation-log.jsonl", id: saved.id, savedAt: saved.serverReceivedAt });
  } catch (e) {
    res.status(500).json({ error: "Validation log save failed", detail: String(e.message || e) });
  }
});

app.get("/api/speech-token", async (_req, res) => {
  try {
    const { key, region } = assertAzureConfig();
    const r = await fetch(`https://${encodeURIComponent(region)}.api.cognitive.microsoft.com/sts/v1.0/issueToken`, {
      method: "POST",
      headers: {
        "Ocp-Apim-Subscription-Key": key,
        "Content-Type": "application/x-www-form-urlencoded",
        "Content-Length": "0"
      }
    });
    if (!r.ok) return res.status(r.status).json({ error: "Azure token error", detail: await r.text() });
    res.json({ token: await r.text(), region });
  } catch(e) {
    res.status(e.statusCode || 500).json({ error: "Azure接続エラー", detail: String(e.message || e) });
  }
});

app.post("/api/assess", async (req, res) => {
  try {
    const contrastSet = getContrastSet(req.query.contrastSetId || req.query.referenceText);
    const referenceText = String(req.query.referenceText || contrastSet.text || "").trim();

    if (!referenceText) return res.status(400).json({ error: "referenceText is required" });
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) return res.status(400).json({ error: "WAV audio body is required" });

    const recordingDurationMs = Number(req.query.durationMs || 0) || null;
    const rhythmHints = parseJsonQuery(req.query.rhythmHints) || {};
    const [azureResult, freeRecognition, modelReference] = await Promise.all([
      assessPronunciationFromWav(req.body, referenceText),
      recognizeEnglishFromWav(req.body).catch((error) => ({ text: "", raw: {}, error: String(error.message || error) })),
      getModelPitchReference(referenceText)
    ]);

    // ピッチ判定はモデル音声基準(deviation = userSemitone - modelSemitone)を優先し、
    // モデル参照が使えない場合のみ自己相対の旧ロジックにフォールバックする
    // (フォールバック時は mirrorGeneratorService 側で低信頼度=表示のみに格下げされる)。
    let intonationFeatures = modelReference
      ? buildDeviationTimeline({
          modelWavBuffer: modelReference.wavBuffer,
          modelRaw: modelReference.raw,
          userWavBuffer: req.body,
          userRaw: azureResult.raw
        })
      : { available: false, reason: "model-reference-unavailable" };
    if (!intonationFeatures.available) {
      intonationFeatures = analyzePitchFromWav(req.body);
    }

    // 感情をどれだけ込めているかの「程度」をミラーへ反映するための指標。
    // モデル比較(deviation)とは別に、録音そのもの(話者内)のピッチ・音量の
    // 動的レンジを見るので、モデル参照の有無に関わらず常に計算できる。
    // ただしextractPitchTrackは計算コストがあり、上のbuildDeviationTimelineが
    // 既に同じユーザー音声で一度計算済み(userTrack)のことが多いため、二重に
    // 計算せずそれを再利用する(実機フィードバック: 診断が時々止まって進まない=
    // 負荷の高い環境で二重計算が処理時間を押し上げていた可能性への対応)。
    const expressiveness = analyzeExpressiveness(intonationFeatures.userTrack || req.body);

    const analysis = analyzeAzureRaw(azureResult.raw, { ...contrastSet, text: referenceText }, {
      recordingDurationMs,
      rhythmHints,
      intonationFeatures,
      modelRaw: modelReference?.raw,
      expressiveness,
      freeRecognizedText: freeRecognition.text || "",
      freeRecognitionError: freeRecognition.error || ""
    });

    res.json({
      version: "0.12.0-timeline-voice-script",
      referenceText,
      contrastSet,
      scores: {
        ...analysis.scores,
        pronunciation: Math.round(Number(azureResult.assessment.pronunciationScore) || 0)
      },
      recognizedText: azureResult.text || analysis.recognizedText,
      freeRecognizedText: freeRecognition.text || "",
      utteranceCheck: analysis.utteranceCheck,
      scoreInterpretation: analysis.scoreInterpretation,
      wordDiagnostics: analysis.wordDiagnostics,
      consonantAvg: analysis.consonantAvg,
      consonantMin: analysis.consonantMin,
      intonationFeatures,
      recordingDurationMs,
      rhythmHints,
      criticalConcerns: analysis.criticalConcerns,
      blindSpotJudgment: analysis.blindSpotJudgment,
      conclusion: analysis.conclusion,
      nextDecision: analysis.nextDecision,
      mirrorPreview: analysis.mirrorPreview,
      mirror: analysis.mirror,
      flags: {
        muffled: analysis.muffled,
        couldBlindSpot: analysis.couldBlindSpot
      },
      raw: azureResult.raw
    });
  } catch (e) {
    res.status(e.statusCode || 500).json({ error: "Assessment failed", detail: String(e.message || e) });
  }
});

app.post("/api/contrast-session", (req, res) => {
  try {
    const attempts = Array.isArray(req.body?.attempts) ? req.body.attempts : [];
    res.json(compareAttempts(attempts));
  } catch (e) {
    res.status(500).json({ error: "Contrast session failed", detail: String(e.message || e) });
  }
});

// 模範日本語ミラーの訳文は、録音・診断結果(wordDiagnostics等)に依存せず、参照英文
// だけで決まる(findMeaningは発音スコアを一切見ない)。そのため、録音前でも
// Model English/模範ミラーを単独で聞けるように、訳文だけを返す軽量エンドポイントを
// 用意する(実機フィードバック: "録音をしなくても、模範ミラー音声を聞けるようにして
// ほしい")。
app.post("/api/model-mirror-text", (req, res) => {
  try {
    const contrastSet = getContrastSet(req.body?.contrastSetId || req.body?.referenceText);
    const referenceText = String(req.body?.referenceText || contrastSet.text || "").trim();
    if (!referenceText) return res.status(400).json({ error: "referenceText is required" });

    const meaning = findMeaning(referenceText);
    if (!meaning?.japanese) return res.status(404).json({ error: "No Japanese meaning found for this text" });

    res.json({ meaningJapanese: meaning.japanese, mirrorJapanese: meaning.mirrorJapanese || meaning.japanese });
  } catch (e) {
    res.status(e.statusCode || 500).json({ error: "Model mirror text failed", detail: String(e.message || e) });
  }
});

// 学習者のミラー音声プロフィール(性別・年代・場面)に合わせて、Model English(お手本の
// 英語音声)・模範日本語ミラーの両方の話し方を「教科書的な読み上げ」ではなく、実際の
// 会話の場面に近い自然な速さ・話し方に近づける(実機フィードバック: "現在の模範ミラー
// 音声の読み上げは教科書的な読み上げ方だと思う。ビジネスシーンであればビジネス
// パーソンが使うような言い回し、性別ぽい言い回しに")。性別は別の話者(Neural voice)を
// 選ぶ方が違いとして明確なのに対し、年代・場面を専用の話者で表現できる確証がないため
// (Azureの年代・場面別ボイスは公式に保証された特性ではない)、年代・場面は同じ話者の
// まま速度・ピッチ・mstts:express-as styleを揺らす方法に留める。styleは話者によって
// 対応可否が異なりここでは確証が持てないため、azureTtsService.synthesizeSpeech側で
// 対応していない場合は自動的にstyleなしへフォールバックする。
const MODEL_VOICE_BY_GENDER = { male: "en-US-GuyNeural", female: "en-US-JennyNeural" };
const SCENE_DELIVERY = {
  daily: { style: "chat", rateDelta: 2 },
  friend: { style: "chat", rateDelta: 4 },
  business: { style: "", rateDelta: -2 },
  travel: { style: "chat", rateDelta: 2 }
};
const AGE_DELIVERY = {
  teens: { rateDelta: 4, pitchDelta: 2 },
  "20s": { rateDelta: 0, pitchDelta: 0 },
  "30s": { rateDelta: -3, pitchDelta: -2 }
};
function formatSignedPercent(value) {
  const rounded = Math.round(value);
  return `${rounded >= 0 ? "+" : ""}${rounded}%`;
}

function deliveryForProfile(profile) {
  const scene = SCENE_DELIVERY[profile?.scene] || SCENE_DELIVERY.daily;
  const age = AGE_DELIVERY[profile?.age] || AGE_DELIVERY["20s"];
  return {
    style: scene.style,
    rate: formatSignedPercent(scene.rateDelta + age.rateDelta),
    pitch: formatSignedPercent(age.pitchDelta)
  };
}

app.post("/api/model-voice", async (req, res) => {
  try {
    const contrastSet = getContrastSet(req.body?.contrastSetId || req.body?.referenceText);
    const text = String(req.body?.referenceText || contrastSet.text || "").trim();
    if (!text) return res.status(400).json({ error: "referenceText is required" });

    const genderVoice = MODEL_VOICE_BY_GENDER[req.body?.gender];
    const delivery = deliveryForProfile(req.body || {});
    const voice = req.body?.voice || genderVoice || process.env.MODEL_TTS_VOICE || "en-US-JennyNeural";
    const rate = req.body?.rate || process.env.MODEL_TTS_RATE || delivery.rate;
    const pitch = req.body?.pitch || process.env.MODEL_TTS_PITCH || delivery.pitch;
    const style = req.body?.style || process.env.MODEL_TTS_STYLE || delivery.style;

    console.log(`[model-voice] engine=azure voice=${voice} rate=${rate} pitch=${pitch} style=${style || "(none)"}`);
    const result = await synthesizeEnglishModelSpeech({ text, voice, rate, pitch, style });
    res.setHeader("Content-Type", result.contentType);
    res.setHeader("X-Accent-Mirror-Voice", result.voice);
    res.setHeader("X-Accent-Mirror-Spoken-Text", encodeURIComponent(result.spokenText));
    res.setHeader("X-Accent-Mirror-Voice-Plan", encodeURIComponent(JSON.stringify(result.ssmlPlan || {})));
    res.send(result.audio);
  } catch (e) {
    console.error("[model-voice] request failed entirely:", String(e.message || e));
    res.status(e.statusCode || 500).json({ error: "Model voice failed", detail: String(e.message || e) });
  }
});

// Lab-only provider comparison; ordinary practice continues to use /api/mirror-voice.
const comparisonService = createMirrorVoiceComparison({
  azureSpeech: (plan, voice) => synthesizeJapaneseSpeech({
    text: plan.transcript, voice, rate: plan.rate, pitch: plan.pitch,
    pausePattern: plan.pausePattern, style: process.env.MIRROR_TTS_STYLE || deliveryForProfile(plan.profile).style,
    styleDegree: plan.styleDegree, voiceScript: {version:"timeline-voice-0.1",segments:plan.segments}
  })
});
app.get("/api/lab/voice-comparison", validationAccess.requireAccess, (_req,res) => {
  res.json(comparisonService.status());
});
app.post("/api/lab/voice-comparison", validationAccess.requireAccess, async (req,res) => {
  if (!req.is("application/json")) return res.status(415).json({error:"JSON required"});
  try {
    const result = await comparisonService.generate(req.body);
    res.setHeader("Content-Type", result.contentType);
    res.setHeader("X-Accent-Mirror-Comparison", encodeURIComponent(JSON.stringify(result.metadata)));
    res.send(result.audio);
  } catch (error) {
    const status = error.statusCode || 500;
    res.status(status).json({error:status === 500 ? "比較音声の生成に失敗しました。" : error.message});
  }
});

app.post("/api/mirror-voice", async (req, res) => {
  try {
    const confidence = String(req.body?.confidence || "").toLowerCase();
    const source = req.body?.source === "meaning" ? "meaning" : "voice";
    const text = source === "meaning" ? req.body?.meaningJapanese : req.body?.voiceText;
    const voice = req.body?.voice || process.env.MIRROR_TTS_VOICE || "ja-JP-NanamiNeural";
    // 模範日本語ミラー(source: "model-japanese-mirror")は、癖の反映を行わない
    // 「正しい発音の基準」のはずが、rate/pitch固定("+0%"/"+0Hz")の平板な読み上げに
    // なっていた。実際のミラー音声(癖の反映を含む、voicePlanで計算済みのrate/pitch)
    // はそのまま使い、模範日本語ミラーの時だけ場面・性別・年代に応じた自然な
    // 話し方(deliveryForProfile)に置き換える。
    const isModelMirror = req.body?.source === "model-japanese-mirror";
    const delivery = deliveryForProfile(req.body?.profile || {});
    const rate = isModelMirror ? (process.env.MIRROR_TTS_RATE || delivery.rate) : (req.body?.rate || "-4%");
    const pitch = isModelMirror ? (process.env.MIRROR_TTS_PITCH || delivery.pitch) : (req.body?.pitch || "+0Hz");
    const pausePattern = req.body?.pausePattern || "plain";
    const style = req.body?.style || process.env.MIRROR_TTS_STYLE || delivery.style;
    // 実際のミラー音声(癖の反映)だけ、学習者の録音の表現力(expressiveness)から
    // 計算したstyledegreeをそのまま渡す。模範日本語ミラーは常に既定の度合い
    // (styledegree指定なし=1)にする。
    const styleDegree = isModelMirror ? undefined : req.body?.styleDegree;
    const voiceScript = req.body?.voiceScript && Array.isArray(req.body.voiceScript.segments)
      ? req.body.voiceScript
      : null;

    console.log(`[mirror-voice] engine=azure voice=${voice} rate=${rate} pitch=${pitch} style=${style || "(none)"}`);
    const result = await synthesizeJapaneseSpeech({ text, voice, rate, pitch, pausePattern, style, styleDegree, voiceScript });
    res.setHeader("Content-Type", result.contentType);
    res.setHeader("X-Accent-Mirror-Voice", result.voice);
    res.setHeader("X-Accent-Mirror-Spoken-Text", encodeURIComponent(result.spokenText));
    res.setHeader("X-Accent-Mirror-Confidence", confidence || "unknown");
    res.setHeader("X-Accent-Mirror-Voice-Plan", encodeURIComponent(JSON.stringify(result.ssmlPlan || {})));
    res.send(result.audio);
  } catch (e) {
    console.error("[mirror-voice] request failed entirely:", String(e.message || e));
    res.status(e.statusCode || 500).json({ error: "Mirror voice failed", detail: String(e.message || e) });
  }
});
app.post("/api/mirror-pitch-contour", async (req, res) => {
  try {
    const voiceScript = req.body?.voiceScript;
    if (!voiceScript || !Array.isArray(voiceScript.segments) || !voiceScript.segments.length) {
      return res.status(400).json({ error: "voiceScript with segments is required" });
    }

    const voice = req.body?.voice || process.env.MIRROR_TTS_VOICE || "ja-JP-NanamiNeural";
    const neutralVoiceScript = buildNeutralVoiceScriptFromSegments(voiceScript);

    const [neutral, mirror] = await Promise.all([
      synthesizeJapaneseSpeechWithSegmentTimings({ voiceScript: neutralVoiceScript, voice }),
      synthesizeJapaneseSpeechWithSegmentTimings({ voiceScript, voice })
    ]);

    const intonationFeatures = buildDeviationTimelineFromSpans({
      modelWavBuffer: neutral.audio,
      modelSpans: neutral.spans,
      userWavBuffer: mirror.audio,
      userSpans: mirror.spans
    });

    res.json({
      intonationFeatures,
      analysis: buildJapaneseMirrorPitchAnalysis(intonationFeatures)
    });
  } catch (e) {
    res.status(e.statusCode || 500).json({ error: "Mirror pitch contour failed", detail: String(e.message || e) });
  }
});

app.listen(PORT, () => console.log(`Accent Mirror v0.12.0 Timeline Voice Script: http://localhost:${PORT}`));

