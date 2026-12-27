import assert from "node:assert/strict";
import { muLawToPcm } from "../lib/telephony/pcmu.ts";

// Reference G.711 μ-law codewords, including both digital-silence codes.
const vectors = new Map([
  [0xff, 0], [0x7f, 0],
  [0xfe, 8], [0x7e, -8],
  [0xd5, 716], [0x55, -716],
  [0x80, 32124], [0x00, -32124],
]);
for (const [codeword, expected] of vectors) {
  assert.equal(muLawToPcm(Buffer.from([codeword])).readInt16LE(0), expected, `PCMU codeword ${codeword.toString(16)}`);
}
const decoded = muLawToPcm(Buffer.from(Array.from({ length: 256 }, (_, index) => index)));
assert.equal(decoded.length, 512);
for (let codeword = 0; codeword < 128; codeword++) {
  assert.equal(decoded.readInt16LE(codeword * 2) + decoded.readInt16LE((codeword + 128) * 2), 0);
}
console.log("G.711 PCMU reference vectors and all 128 sign pairs passed.");
