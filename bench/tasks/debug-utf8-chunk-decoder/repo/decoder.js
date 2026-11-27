class FrameDecoder {
  constructor() { this.buf = ''; }
  push(chunk) {
    this.buf += chunk.toString('utf8');
    const parts = this.buf.split('\n');
    this.buf = parts.pop();
    return parts;
  }
}
module.exports = { FrameDecoder };
