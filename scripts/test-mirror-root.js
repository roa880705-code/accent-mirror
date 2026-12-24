const { test } = require("node:test");
const assert = require("node:assert/strict");
const { analyzeAzureRaw } = require("../src/services/contrastAnalysisService");
const { compareVowelDurations } = require("../src/services/durationComparisonService");
const { getContrastSet } = require("../src/config/contrastSets");
const greeting = ["Hi", "nice", "to", "meet", "you"];
const base = [[["h", 80], ["aɪ", 150]], [["n", 60], ["aɪ", 100], ["s", 90]], [["t", 70], ["ə", 70]], [["m", 70], ["i", 120], ["t", 90]], [["j", 60], ["u", 180]]];
function raw({ scale = 1, word = -1, phone = -1, extra = 0, weak = false, mismatch = false, missing = false } = {}) {
  let offset = 0;
  const Words = greeting.map((name, i) => {
    const start = offset;
    const Phonemes = base[i].map(([Phoneme, duration], j) => {
      const Duration = (duration * scale + (word === i && phone === j ? extra : 0)) * 10000;
      const p = { Phoneme: mismatch && i === 0 && j === 1 ? "ɛ" : Phoneme, Offset: offset, Duration, PronunciationAssessment: { AccuracyScore: weak && i === 0 && j === 0 ? 68 : 97 } };
      if (missing && i === 0 && j === 1) delete p.PronunciationAssessment;
      offset += Duration; return p;
    });
    const Duration = offset - start; offset += 200000;
    return { Word: name, Offset: start, Duration, Phonemes, PronunciationAssessment: { AccuracyScore: weak && i === 0 ? 82 : 97, ErrorType: "None" } };
  });
  return { NBest: [{ Words, PronunciationAssessment: { AccuracyScore: 95, FluencyScore: 98, CompletenessScore: 100, ProsodyScore: 89, PronScore: 95 } }] };
}
function analyze(user, model = null) {
  return analyzeAzureRaw(user, getContrastSet("greet-hi"), { modelRaw: model, freeRecognizedText: "Hi, nice to meet you.", recordingDurationMs: 2800, rhythmHints: {} }).mirror;
}
test("greeting has one shared alignment for diagnosis, display and voice", () => {
  const m = analyze(raw({ weak: true }));
  const event = m.mirrorLocalEvents.events.find(e => e.word?.toLowerCase() === "hi" && e.issueType === "consonant_or_phonics");
  assert.ok(event);
  assert.deepEqual(event.targetRoles, ["greeting-opening"]);
  assert.deepEqual(m.mirrorTimeline.phonemeTimeline[0].roles, event.targetRoles);
  assert.equal(m.topQuirks.find(q => q.id === event.id).japaneseSegmentText, "こんにちは、");
  const opener = m.voiceScript.segments.find(s => s.role === "greeting-opening");
  const other = m.voiceScript.segments.find(s => s.role === "greeting-introduction");
  assert.notEqual(opener.text, opener.sourceText);
  assert.equal(other.text, other.sourceText);
});
test("normal, uniformly slow, mismatch, absent model and unscored phones do not produce relative vowel events", () => {
  assert.deepEqual(compareVowelDurations(raw(), raw()), []);
  assert.deepEqual(compareVowelDurations(raw({ scale: 2 }), raw()), []);
  assert.deepEqual(compareVowelDurations(raw({ word: 0, phone: 1, extra: 200, mismatch: true }), raw()), []);
  assert.deepEqual(compareVowelDurations(raw(), null), []);
  assert.deepEqual(compareVowelDurations(raw({ word: 0, phone: 1, extra: 200, missing: true }), raw()), []);
  assert.deepEqual(compareVowelDurations(raw({ word: 0, phone: 0, extra: 200 }), raw()), []);
});
test("a high-score local vowel extension is detected, uses length type, maps to Hi only", () => {
  const m = analyze(raw({ word: 0, phone: 1, extra: 200 }), raw());
  const event = m.mirrorLocalEvents.events.find(e => e.basis === "model-relative-duration");
  assert.ok(event);
  assert.equal(event.issueType, "length");
  assert.deepEqual(event.targetRoles, ["greeting-opening"]);
  assert.equal(event.durationEvidence.userMs, 350);
  const opener = m.voiceScript.segments.find(s => s.role === "greeting-opening");
  const other = m.voiceScript.segments.find(s => s.role === "greeting-introduction");
  assert.match(opener.text, /ー/);
  assert.equal(other.text, other.sourceText);
  assert.equal(opener.rate, other.rate, "local length should not slow the whole utterance");
  assert.equal(m.topQuirks.find(q => q.id === event.id).japaneseSegmentText, opener.sourceText);
});

test("a low-confidence could d check remains analysis-only instead of being silently promoted", () => {
  const user = raw();
  user.NBest[0].Words = [
    { Word: "Could", Offset: 0, Duration: 3100000, PronunciationAssessment: { AccuracyScore: 97, ErrorType: "None" },
      Phonemes: [
        { Phoneme: "k", Offset: 0, Duration: 600000, PronunciationAssessment: { AccuracyScore: 95 } },
        { Phoneme: "u", Offset: 600000, Duration: 1000000, PronunciationAssessment: { AccuracyScore: 95 } },
        { Phoneme: "d", Offset: 1600000, Duration: 1200000, PronunciationAssessment: { AccuracyScore: 73 } }
      ] }
  ];
  const m = analyzeAzureRaw(user, { text: "Could", critical: ["could"] }, { freeRecognizedText: "Could" }).mirror;
  const event = m.mirrorLocalEvents.events.find(e => e.key === "could:final-d-check");
  assert.ok(event);
  assert.equal(event.voiceEligible, false);
  assert.equal(m.topQuirks.find(q => q.id === event.id).voiceEligible, false);
});
