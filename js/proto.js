// Minimal protobuf decoder (enough for Anki's notetype/template/deck/media configs).
const td = new TextDecoder();

export function decodeProto(buf) {
  const out = {};
  let i = 0;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const varint = () => {
    let result = 0, mul = 1, b;
    do {
      b = buf[i++];
      result += (b & 0x7f) * mul;
      mul *= 128;
    } while (b & 0x80);
    return result;
  };
  while (i < buf.length) {
    const key = varint();
    const field = Math.floor(key / 8), wt = key & 7;
    let val;
    if (wt === 0) val = varint();
    else if (wt === 1) { val = view.getFloat64(i, true); i += 8; }
    else if (wt === 2) { const len = varint(); val = buf.subarray(i, i + len); i += len; }
    else if (wt === 5) { val = view.getFloat32(i, true); i += 4; }
    else throw new Error('Unsupported protobuf wire type ' + wt);
    (out[field] ||= []).push(val);
  }
  return out;
}

export const pstr = (msg, f, def = '') => (msg[f] ? td.decode(msg[f][0]) : def);
export const pnum = (msg, f, def = 0) => (msg[f] ? msg[f][0] : def);
export const pmsg = (msg, f) => (msg[f] ? decodeProto(msg[f][0]) : null);

// Packed (or repeated) float32 field
export function pfloats(msg, f) {
  if (!msg[f]) return null;
  const res = [];
  for (const v of msg[f]) {
    if (typeof v === 'number') res.push(v);
    else {
      const dv = new DataView(v.buffer, v.byteOffset, v.byteLength);
      for (let k = 0; k + 4 <= v.byteLength; k += 4) res.push(dv.getFloat32(k, true));
    }
  }
  return res;
}

// Round floats coming from float32 (e.g. 1.2999999523 -> 1.3)
export const r32 = (x) => Math.round(x * 10000) / 10000;
