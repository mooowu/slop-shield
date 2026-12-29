(function (SS) {
  'use strict';

  // A multiple of 3, so the base64 of each chunk concatenates without padding,
  // and small enough for String.fromCharCode.apply.
  const CHUNK = 0x6000;

  function build(keys) {
    const hashes = Float64Array.from(keys, (key) => SS.hash.hash53(key)).sort();
    let n = 0;
    for (let i = 0; i < hashes.length; i++) {
      if (n === 0 || hashes[i] !== hashes[n - 1]) hashes[n++] = hashes[i];
    }
    return n === hashes.length ? hashes : hashes.slice(0, n);
  }

  function has(index, key) {
    const target = SS.hash.hash53(key);
    let lo = 0;
    let hi = index.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const value = index[mid];
      if (value === target) return true;
      if (value < target) lo = mid + 1;
      else hi = mid - 1;
    }
    return false;
  }

  function encode(index) {
    const bytes = new Uint8Array(index.buffer, index.byteOffset, index.byteLength);
    const parts = [];
    for (let i = 0; i < bytes.length; i += CHUNK) {
      parts.push(btoa(String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK))));
    }
    return parts.join('');
  }

  function decode(b64) {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new Float64Array(bytes.buffer);
  }

  class Matcher {
    constructor(index, allowKeys) {
      this.index = index;
      this.allow = new Set(allowKeys);
    }

    has(key) {
      return !this.allow.has(key) && has(this.index, key);
    }

    hasAny(keys) {
      if (this.index.length === 0) return false;
      if (this.allow.size > 0) {
        for (let i = 0; i < keys.length; i++) if (this.allow.has(keys[i])) return false;
      }
      for (let i = 0; i < keys.length; i++) if (has(this.index, keys[i])) return true;
      return false;
    }
  }

  SS.index = { build, has, encode, decode };
  SS.Matcher = Matcher;
})((globalThis.SS = globalThis.SS || {}));
if (typeof module !== 'undefined') module.exports = globalThis.SS;
