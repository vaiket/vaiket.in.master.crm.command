/** Bounded, punctuation-aware text framing for incremental voice synthesis. */
export class VoicePhrases {
  private pending = "";
  private total = 0;

  constructor(private readonly maxPhraseChars = 180, private readonly maxTotalChars = 3000) {}

  push(delta: string): string[] {
    this.total += delta.length;
    if (this.total > this.maxTotalChars) throw new Error("Voice response text exceeded its limit.");
    this.pending += delta;
    const ready: string[] = [];
    while (this.pending.length) {
      const natural = this.naturalBoundary();
      const boundary = natural || (this.pending.length >= this.maxPhraseChars ? this.wordBoundary() : 0);
      if (!boundary) break;
      const phrase = this.pending.slice(0, boundary).trim();
      this.pending = this.pending.slice(boundary).trimStart();
      if (phrase) ready.push(phrase);
    }
    return ready;
  }

  finish(): string[] {
    const phrase = this.pending.trim();
    this.pending = "";
    return phrase ? [phrase] : [];
  }

  private naturalBoundary(): number {
    if (this.pending.length < 24) return 0;
    const limit = Math.min(this.pending.length, this.maxPhraseChars);
    for (let i = 23; i < limit; i++) {
      const character = this.pending[i];
      if (character === "\n") return i + 1;
      if (/[!?।॥.]/u.test(character) && /\s/u.test(this.pending[i + 1] ?? "")) return i + 1;
      if (/[,;:]/u.test(character) && i >= 55 && /\s/u.test(this.pending[i + 1] ?? "")) return i + 1;
    }
    return 0;
  }

  private wordBoundary(): number {
    const index = this.pending.lastIndexOf(" ", this.maxPhraseChars);
    return index >= 24 ? index + 1 : this.maxPhraseChars;
  }
}
