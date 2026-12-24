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
  assert.equal(m.topQuirks.find(q => q.id === event.id).japaneseSegmentText, "こん");
  const opener = m.voiceScript.segments.find(s => s.role === "greeting-opening-syllable-1of3");
  const other = m.voiceScript.segments.find(s => s.role === "greeting-introduction");
  assert.notEqual(opener.text, opener.sourceText);
  assert.equal(event.syllablePosition.slot3, 0);
  assert.ok(m.voiceScript.segments.filter(s => /^greeting-opening-syllable-[23]/.test(s.role)).every(s => s.text === s.sourceText));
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
  const opener = m.voiceScript.segments.find(s => s.role === "greeting-opening-syllable-3of3");
  const other = m.voiceScript.segments.find(s => s.role === "greeting-introduction");
  assert.match(opener.text, /ー/);
  assert.equal(event.syllablePosition.slot3, 2);
  assert.ok(m.voiceScript.segments.filter(s => /^greeting-opening-syllable-[12]/.test(s.role)).every(s => s.text === s.sourceText));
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

function requestRaw({ word = -1, phone = -1, score = 40, duration = null } = {}) {
  const names = ["Could", "you", "help", "me"];
  const specs = [[["k", 65], ["ʊ", 100], ["d", 75]], [["j", 60], ["u", 100]], [["h", 80], ["ɛ", 100], ["l", 80], ["p", 65]], [["m", 70], ["i", 150]]];
  let offset = 0;
  const Words = names.map((Word, i) => {
    const start = offset;
    const Phonemes = specs[i].map(([Phoneme, ms], j) => {
      const target = word === i && phone === j;
      const Duration = (target && duration !== null ? duration : ms) * 10000;
      const result = { Phoneme, Offset: offset, Duration, PronunciationAssessment: { AccuracyScore: target ? score : 100 } };
      offset += Duration; return result;
    });
    const Duration = offset - start; offset += 200000;
    return { Word, Offset: start, Duration, Phonemes, PronunciationAssessment: { AccuracyScore: i === word ? 80 : 100, ErrorType: "None" } };
  });
  return { NBest: [{ Words, PronunciationAssessment: { AccuracyScore: 95, FluencyScore: 98, CompletenessScore: 100, ProsodyScore: 89, PronScore: 95 } }] };
}
function analyzeRequest(user, model = null) {
  return analyzeAzureRaw(user, getContrastSet("lab-could"), { modelRaw: model, freeRecognizedText: "Could you help me?", recordingDurationMs: 1600, rhythmHints: {} }).mirror;
}
test("Could's final d maps to the END of the Japanese request ending, not the beginning of the sentence", () => {
  const m = analyzeRequest(requestRaw({ word: 0, phone: 2, duration: 30 }));
  const event = m.mirrorLocalEvents.events.find(e => e.key === "could:final-d-weak");
  assert.ok(event);
  assert.equal(event.syllablePosition.slot3, 2);
  assert.deepEqual(event.targetRoles, ["request-ending"]);
  const target = m.voiceScript.segments.find(s => s.role === "request-ending-syllable-3of3");
  assert.equal(target.sourceText, "すか？");
  assert.notEqual(target.text, target.sourceText);
  assert.equal(m.topQuirks.find(q=>q.id===event.id).japaneseSegmentText, target.sourceText);
  assert.ok(m.voiceScript.segments.filter(s => s !== target).every(s => s.text === s.sourceText), JSON.stringify(m.voiceScript.segments));
});
test("help h/l/p map to three separate slots inside 手伝って", () => {
  for (const [phone, key, duration, slot, expected] of [
    [0, "help:h-weak", 80, 0, "て"],
    [2, "help:l-weak", 35, 1, "つだ"],
    [3, "help:final-p-weak", 40, 2, "って"]
  ]) {
    const m = analyzeRequest(requestRaw({ word: 2, phone, duration }));
    const event = m.mirrorLocalEvents.events.find(e => e.key === key);
    assert.ok(event, key);
    assert.deepEqual(event.targetRoles, ["request-action"]);
    assert.equal(event.syllablePosition.slot3, slot, key);
    const target = m.voiceScript.segments.find(s => s.role === `request-action-syllable-${slot + 1}of3`);
    assert.equal(target.sourceText, expected);
    assert.notEqual(target.text, target.sourceText, key);
    assert.ok(m.voiceScript.segments.filter(s=>s!==target).every(s=>s.text===s.sourceText), key + JSON.stringify(m.voiceScript.segments));
    assert.equal(m.topQuirks.find(q=>q.id===event.id).japaneseSegmentText, expected);
  }
});
test("explicit added vowel keeps katakana category and never moves from help's final slot", () => {
  const m = analyzeRequest(requestRaw({ word: 2, phone: 3, duration: 130 }));
  const event = m.mirrorLocalEvents.events.find(e => e.key === "help:final-p-vowel-added");
  assert.ok(event);
  assert.equal(event.issueType, "katakana_delivery");
  assert.equal(event.syllablePosition.slot3, 2);
  const target = m.voiceScript.segments.find(s=>s.role==="request-action-syllable-3of3");
  assert.notEqual(target.text,target.sourceText);
  assert.ok(m.voiceScript.segments.filter(s=>s!==target).every(s=>s.text===s.sourceText));
});
test("natural request does not add artificial syllable boundaries", () => {
  const m = analyzeRequest(requestRaw());
  assert.equal(m.voiceScript.segments.some(s=>s.role.includes("-syllable-")), false);
});
test("an idiom's first and last phones refer to different areas of the Japanese idiom", () => {
  for (const [wordIndex, phoneIndex, slot, expected] of [[1,0,0,"はじ"],[4,1,2,"して。"]]) {
    const user = raw();
    user.NBest[0].Words[wordIndex].Phonemes[phoneIndex].PronunciationAssessment.AccuracyScore = 40;
    user.NBest[0].Words[wordIndex].PronunciationAssessment.AccuracyScore = 80;
    const m = analyze(user);
    const event = m.mirrorLocalEvents.events.find(e=>String(e.word).toLowerCase()===greeting[wordIndex].toLowerCase() && e.syllablePosition?.positionKnown);
    assert.ok(event);
    assert.equal(event.syllablePosition.positionUnit,"idiom");
    assert.equal(event.syllablePosition.slot3,slot);
    assert.equal(m.topQuirks.find(q=>q.id===event.id).japaneseSegmentText,expected);
  }
});
test("the same explicit mirror translation is used from natural read to distorted read", () => {
  const {findMeaning,buildNeutralVoiceScriptFromSegments}=require("../src/services/mirrorGeneratorService");
  const {COULD_HELP_ME}=require("../src/config/mirrorTranslations");
  const clean=analyzeRequest(requestRaw());
  const weak=analyzeRequest(requestRaw({word:3,phone:0}));
  assert.equal(clean.meaningJapanese,COULD_HELP_ME.japanese);
  assert.equal(weak.meaningJapanese,clean.meaningJapanese);
  assert.equal(clean.mirrorJapanese,COULD_HELP_ME.mirrorJapanese);
  assert.equal(weak.mirrorJapanese,clean.mirrorJapanese);
  assert.equal(findMeaning("Could you help me?").mirrorJapanese,clean.mirrorJapanese);
  assert.equal(findMeaning("Could you help me").mirrorJapanese,clean.mirrorJapanese);
  assert.equal(getContrastSet("lab-could").mirrorJapanese,clean.mirrorJapanese);
  assert.equal(clean.voiceScript.segments.map(s=>s.sourceText).join(""),clean.mirrorJapanese);
  const neutral=buildNeutralVoiceScriptFromSegments(weak.voiceScript);
  assert.equal(neutral.segments.map(s=>s.text).join(""),"わたしを手伝ってもらえますか？");
});
test("me's weak m affects only the beginning of 私 and never its particle", () => {
  const m = analyzeRequest(requestRaw({word:3,phone:0}));
  const event = m.mirrorLocalEvents.events.find(e=>e.word?.toLowerCase()==="me");
  assert.ok(event);
  assert.deepEqual(event.targetRoles,["request-object"]);
  assert.equal(event.voiceEligible,true);
  assert.equal(event.syllablePosition.slot3,0);
  const target=m.voiceScript.segments.find(s=>s.role==="request-object-syllable-1of3");
  assert.equal(target.sourceText,"わ");
  assert.notEqual(target.text,target.sourceText);
  assert.equal(m.topQuirks.find(q=>q.id===event.id).japaneseSegmentText,"わ");
  assert.ok(m.voiceScript.segments.filter(s=>s!==target).every(s=>s.text===s.sourceText));
  const timeline=m.mirrorTimeline.phonemeTimeline.find(w=>w.word.toLowerCase()==="me");
  assert.deepEqual(timeline.roles,["request-object"]);
});
test("me's extended vowel affects only the end of 私, not を or the request ending", () => {
  const m=analyzeRequest(requestRaw({word:3,phone:1,score:100,duration:400}),requestRaw());
  const event=m.mirrorLocalEvents.events.find(e=>e.word?.toLowerCase()==="me" && e.basis==="model-relative-duration");
  assert.ok(event);
  assert.equal(event.issueType,"length");
  assert.equal(event.syllablePosition.slot3,2);
  const target=m.voiceScript.segments.find(s=>s.role==="request-object-syllable-3of3");
  assert.equal(target.sourceText,"し");
  assert.match(target.text,/ー/);
  assert.ok(m.voiceScript.segments.filter(s=>s!==target).every(s=>s.text===s.sourceText));
  assert.equal(target.breakAfterMs,0,"the particle remains attached");
  assert.equal(m.topQuirks.find(q=>q.id===event.id).japaneseSegmentText,"し");
});
test("the explicit mirror translation does not invent me for different utterances", () => {
  const {findMeaning}=require("../src/services/mirrorGeneratorService");
  assert.equal(findMeaning("Could you help him?").mirrorJapanese,undefined);
  assert.equal(findMeaning("Could you help him?").japanese,"彼を手伝ってもらえますか？");
  assert.equal(findMeaning("Could you help?").mirrorJapanese,undefined);
  assert.equal(findMeaning("Could you help?").japanese,"手伝ってもらえますか？");
});
test("me's low vowel score alone never becomes consonant weakening", () => {
  const m=analyzeRequest(requestRaw({word:3,phone:1,score:40}));
  const events=m.mirrorLocalEvents.events.filter(e=>e.word?.toLowerCase()==="me");
  const event=events.find(e=>e.issueType==="vowel_weakness");
  assert.ok(event,JSON.stringify(events));
  assert.equal(event.voiceEligible,false);
  assert.equal(event.syllablePosition.slot3,2);
  assert.equal(events.some(e=>e.issueType==="consonant_or_phonics"),false);
  assert.ok(m.voiceScript.segments.every(s=>s.text===s.sourceText),JSON.stringify(m.voiceScript.segments));
});
