// A file under construction, kept as Blobs: the browser may move them to disk, so a long film does
// not have to fit in the memory of the page.

export class FileParts {
  constructor() {
    this.list = [];
    this.size = 0;
    this.writable = new WritableStream({ write: ({ data, position }) => this.write(data, position) });
  }

  write(data, position) {
    if (position >= this.size) {
      if (position > this.size) this.list.push(new Blob([new Uint8Array(position - this.size)]));
      this.list.push(new Blob([data]));
      this.size = position + data.byteLength;
      return;
    }
    // Written back over an earlier point: the index, when the film is complete.
    const end = position + data.byteLength;
    const next = [];
    let p = 0;
    let put = false;
    for (const b of this.list) {
      const q = p + b.size;
      if (q <= position || p >= end) {
        if (p >= end && !put) { next.push(new Blob([data])); put = true; }
        next.push(b);
      } else {
        if (p < position) next.push(b.slice(0, position - p));
        if (!put) { next.push(new Blob([data])); put = true; }
        if (q > end) next.push(b.slice(end - p));
      }
      p = q;
    }
    if (!put) next.push(new Blob([data]));
    this.list = next;
    this.size = Math.max(this.size, end);
  }

  blob(type) { return new Blob(this.list, { type }); }
}
