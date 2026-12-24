"use strict";

// Keep the natural translation separate from the stable, pronunciation-friendly
// mirror translation. Only explicitly reviewed mappings may expose implicit words.
// Never insert a pronoun because an accent was detected; the clean and altered
// voices must start from the same sentence.
const COULD_HELP_ME = Object.freeze({
  english: "Could you help me?",
  japanese: "手伝ってもらえますか？",
  mirrorJapanese: "私を手伝ってもらえますか？",
  translationVersion: "explicit-object-v1"
});

module.exports = { COULD_HELP_ME };
