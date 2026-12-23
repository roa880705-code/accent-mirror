// Local vowel lengthening is distinct from vowel insertion and overall speech rate.
// Use the already assessed model recording, never scores alone. Thresholds are
// provisional until paired real recordings have been checked in Accent Mirror Lab.
function compareVowelDurations(userRaw, modelRaw) {
  const user = userRaw?.NBest?.[0]?.Words;
  const model = modelRaw?.NBest?.[0]?.Words;
  if (!Array.isArray(user) || !Array.isArray(model) || user.length !== model.length || user.length < 3) return [];
  const wordKey = (w) => String(w?.Word || "").toLowerCase().replace(/[^a-z]/g, "");
  if (user.some((w, i) => !wordKey(w) || wordKey(w) !== wordKey(model[i]))) return [];
  const ms = (item) => Number(item?.Duration ?? item?.duration) / 10000;
  const score = (item) => Number(item?.PronunciationAssessment?.AccuracyScore ?? item?.AccuracyScore ?? NaN);
  const wordOK = (w) => (w?.PronunciationAssessment?.ErrorType || "None") === "None" && score(w) >= 75;
  const name = (p) => String(p?.Phoneme ?? p?.phoneme ?? "").toLowerCase();
  const phones = (w) => w?.Phonemes?.length ? w.Phonemes : (w?.Syllables || []).flatMap((s) => s.Phonemes || []);
  const median = (a) => {
    const sorted = a.slice().sort((x, y) => x - y);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  };
  const validMs = (n) => Number.isFinite(n) && n >= 35 && n <= 2000;
  const events = [];
  user.forEach((word, i) => {
    const ref = model[i];
    if (!wordOK(word) || !wordOK(ref)) return;
    const up = phones(word), mp = phones(ref);
    if (!up.length || up.length !== mp.length || up.some((p, j) => !name(p) || name(p) !== name(mp[j]))) return;
    const baseline = user.flatMap((other, k) => {
      if (i === k || !wordOK(other) || !wordOK(model[k]) || !validMs(ms(other)) || !validMs(ms(model[k]))) return [];
      return [ms(other) / ms(model[k])];
    });
    if (baseline.length < 2) return;
    const rateRatio = median(baseline);
    if (!Number.isFinite(rateRatio) || rateRatio < 0.4 || rateRatio > 3) return;
    up.forEach((p, j) => {
      const phoneme = name(p), actual = ms(p), modelMs = ms(mp[j]);
      // Compare sustained vowel phones, not stops, closures or consonant duration.
      if (!/[aeiouæəʌɪʊɛɑɔɜɒ]/u.test(phoneme) || !validMs(actual) || !validMs(modelMs) || !(score(p) >= 75) || !(score(mp[j]) >= 75)) return;
      const expected = modelMs * rateRatio;
      const ratio = actual / expected;
      if (ratio < 1.8 || actual - expected < 100) return;
      const level = ratio >= 2.5 && actual - expected >= 180 ? "high" : "medium";
      events.push({
        key: `${wordKey(word)}:model-vowel-length:${j}`,
        type: "length", basis: "model-relative-duration", word: word.Word, phone: phoneme,
        wordIndex: i, phoneIndex: j, level, strength: level === "high" ? "strong" : "weak",
        confidence: "medium", voiceEligible: true,
        durationEvidence: { userMs: Math.round(actual), modelMs: Math.round(modelMs), expectedMs: Math.round(expected), ratio: Number(ratio.toFixed(2)), rateRatio: Number(rateRatio.toFixed(2)) },
        label: `${word.Word} の母音が局所的に長い`,
        detail: `${word.Word} の ${phoneme} は約${Math.round(actual)}ms（模範約${Math.round(modelMs)}ms、他の語の速度で補正後約${Math.round(expected)}ms、${ratio.toFixed(1)}倍）。局所的な母音の伸びの候補です。`,
        action: "対応する日本語の母音の長さに反映する。"
      });
    });
  });
  return events;
}
module.exports = { compareVowelDurations };
