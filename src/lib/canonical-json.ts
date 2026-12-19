function jsonStringBytes(value: string, remaining: number): number {
  let bytes = 2;
  if (value.length + bytes > remaining) throw new Error("Canonical JSON exceeds byte limit");
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code === 34 || code === 92 || code === 8 || code === 9 || code === 10 || code === 12 || code === 13) {
      bytes += 2;
    } else if (code < 32) {
      bytes += 6;
    } else if (code < 128) {
      bytes++;
    } else if (code < 2048) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index++;
      } else {
        bytes += 6;
      }
    } else {
      bytes += code >= 0xdc00 && code <= 0xdfff ? 6 : 3;
    }
    if (bytes > remaining) throw new Error("Canonical JSON exceeds byte limit");
  }
  return bytes;
}

// Only lossless JSON values are accepted. Bound the encoded size before allocating it.
export function canonicalJson(value: unknown, maxBytes: number): string {
  const parts: string[] = [];
  const parents = new Set<object>();
  let remaining = maxBytes;
  function append(text: string, byteLength = text.length) {
    remaining -= byteLength;
    if (remaining < 0) throw new Error("Canonical JSON exceeds byte limit");
    parts.push(text);
  }
  function appendString(text: string) {
    const byteLength = jsonStringBytes(text, remaining);
    append(JSON.stringify(text), byteLength);
  }
  function visit(current: unknown, depth: number) {
    if (depth > 64) throw new Error("Canonical JSON exceeds depth limit");
    if (current === null || typeof current === "boolean") {
      append(String(current));
    } else if (typeof current === "string") {
      appendString(current);
    } else if (typeof current === "number") {
      if (!Number.isFinite(current)) throw new Error("Canonical JSON requires finite numbers");
      append(JSON.stringify(current));
    } else if (typeof current === "object") {
      if (parents.has(current) || Object.getOwnPropertySymbols(current).length > 0) {
        throw new Error("Canonical JSON rejects cycles and symbols");
      }
      parents.add(current);
      if (Array.isArray(current)) {
        if (current.length > remaining) throw new Error("Canonical JSON exceeds byte limit");
        if (Object.keys(current).length !== current.length) throw new Error("Canonical JSON rejects sparse arrays");
        append("[");
        for (let index = 0; index < current.length; index++) {
          if (index > 0) append(",");
          const descriptor = Object.getOwnPropertyDescriptor(current, String(index));
          if (!descriptor || !("value" in descriptor)) throw new Error("Canonical JSON rejects getters");
          visit(descriptor.value, depth + 1);
        }
        append("]");
      } else {
        const prototype = Object.getPrototypeOf(current);
        if (prototype !== Object.prototype && prototype !== null) {
          throw new Error("Canonical JSON requires plain objects");
        }
        append("{");
        const keys = Object.keys(current).sort();
        for (let index = 0; index < keys.length; index++) {
          if (index > 0) append(",");
          appendString(keys[index]);
          append(":");
          const descriptor = Object.getOwnPropertyDescriptor(current, keys[index]);
          if (!descriptor || !("value" in descriptor)) throw new Error("Canonical JSON rejects getters");
          visit(descriptor.value, depth + 1);
        }
        append("}");
      }
      parents.delete(current);
    } else {
      throw new Error("Canonical JSON rejects non-JSON values");
    }
  }
  visit(value, 0);
  return parts.join("");
}
