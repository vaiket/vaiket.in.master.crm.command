// ITU-T G.711 μ-law bytes decoded to signed 16-bit PCM samples.
export function muLawToPcm(input: Buffer) {
  const output = Buffer.alloc(input.length * 2);
  for (let i = 0; i < input.length; i++) {
    const value = (~input[i]) & 0xff;
    const sign = value & 0x80;
    const exponent = (value >> 4) & 0x07;
    const mantissa = value & 0x0f;
    let sample = ((mantissa << 3) + 0x84) << exponent;
    sample -= 0x84;
    output.writeInt16LE(sign ? -sample : sample, i * 2);
  }
  return output;
}
