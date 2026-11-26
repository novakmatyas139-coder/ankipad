// Reads Anki .apkg / .colpkg files (legacy schema 11 and the newer zstd/protobuf schema 18).
import { decodeProto, pstr, pnum, pmsg, pfloats, r32 } from './proto.js';
import { dayNum, dayStartMs, DEFAULT_CONF, normalizeConf } from './scheduler.js';

let sqlPromise;
export function getSQL() {
  sqlPromise ||= initSqlJs({ locateFile: (f) => 'lib/' + f });
  return sqlPromise;
}

const isZstd = (u) => u && u.length > 4 && u[0] === 0x28 && u[1] === 0xb5 && u[2] === 0x2f && u[3] === 0xfd;
const unzstd = (u) => (isZstd(u) ? fzstd.decompress(u) : u);
const td = new TextDecoder();

function rows(db, sql) {
  const r = db.exec(sql);
  if (!r.length) return [];
  const { columns, values } = r[0];
  return values.map((v) => Object.fromEntries(columns.map((c, i) => [c, v[i]])));
}

function hasTable(db, name) {
  return rows(db, `select name from sqlite_master where type='table' and name='${name}'`).length > 0;
}

// sql.js cannot register Anki's custom "unicase" collation; drop it from the schema so tables stay readable.
function stripUnicase(db) {
  const n = rows(db, "select count(*) as n from sqlite_master where sql like '%unicase%'")[0].n;
  if (!n) return;
  const v = db.exec('pragma schema_version')[0].values[0][0];
  db.exec('pragma writable_schema=ON');
  db.exec("delete from sqlite_master where type='index' and sql like '%unicase%'");
  db.exec("update sqlite_master set sql=replace(sql,'COLLATE unicase','') where sql like '%unicase%'");
  db.exec(`pragma schema_version=${v + 1}`);
  db.exec('pragma writable_schema=OFF');
}

const MIME = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff', avif: 'image/avif', heic: 'image/heic',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav', flac: 'audio/flac', spx: 'audio/ogg',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', m4v: 'video/mp4', ogv: 'video/ogg',
  ttf: 'font/ttf', otf: 'font/otf', woff: 'font/woff', woff2: 'font/woff2', css: 'text/css', js: 'text/javascript',
  html: 'text/html', txt: 'text/plain', json: 'application/json', pdf: 'application/pdf',
};
export const mimeFor = (name) => MIME[(name.split('.').pop() || '').toLowerCase()] || 'application/octet-stream';

function parseLegacyConf(id, c) {
  return normalizeConf({
    id: Number(id), name: c.name,
    new: { perDay: c.new?.perDay, delays: c.new?.delays, ints: c.new?.ints, initialFactor: c.new?.initialFactor },
    lapse: { delays: c.lapse?.delays, mult: c.lapse?.mult, minInt: c.lapse?.minInt, leechFails: c.lapse?.leechFails, leechAction: c.lapse?.leechAction },
    rev: { perDay: c.rev?.perDay, ease4: c.rev?.ease4, ivlFct: c.rev?.ivlFct, maxIvl: c.rev?.maxIvl, hardFactor: c.rev?.hardFactor },
    desiredRetention: c.desiredRetention,
  });
}

function parseProtoConf(id, name, blob) {
  const m = decodeProto(blob);
  const f = (n) => (m[n] ? r32(m[n][0]) : undefined);
  return normalizeConf({
    id, name,
    new: {
      perDay: pnum(m, 9, 20), delays: (pfloats(m, 1) || [1, 10]).map(r32),
      ints: [pnum(m, 18, 1) || 1, pnum(m, 19, 4) || 4], initialFactor: Math.round((f(11) || 2.5) * 1000),
    },
    lapse: {
      delays: (pfloats(m, 2) || [10]).map(r32), mult: f(14) ?? 0, minInt: pnum(m, 17, 1) || 1,
      leechFails: pnum(m, 22, 8), leechAction: pnum(m, 21, 0),
    },
    rev: {
      perDay: pnum(m, 10, 200), ease4: f(12) || 1.3, ivlFct: f(15) || 1, maxIvl: pnum(m, 16, 36500) || 36500,
      hardFactor: f(13) || 1.2,
    },
    desiredRetention: f(37) || 0.9,
  });
}

export async function parsePackage(arrayBuffer, progress = () => {}) {
  progress('Rozbaluji soubor…');
  const files = fflate.unzipSync(new Uint8Array(arrayBuffer));
  const meta = files.meta ? decodeProto(files.meta) : null;
  const pkgVersion = meta ? pnum(meta, 1, 1) : 1;

  let colBytes;
  if (files['collection.anki21b']) colBytes = unzstd(files['collection.anki21b']);
  else if (files['collection.anki21']) colBytes = files['collection.anki21'];
  else if (files['collection.anki2']) colBytes = files['collection.anki2'];
  else throw new Error('Soubor neobsahuje kolekci Anki (chybí collection.anki2).');

  progress('Načítám databázi…');
  const SQL = await getSQL();
  const db = new SQL.Database(colBytes);
  try {
    stripUnicase(db);
    const colRow = rows(db, 'select * from col')[0];
    const crtDay = dayNum(colRow.crt * 1000, 0);
    const notetypes = [], decks = [], dconf = [];

    if (hasTable(db, 'notetypes') && rows(db, 'select count(*) as n from notetypes')[0].n > 0) {
      const fields = rows(db, 'select ntid, ord, name from fields');
      const tmpls = rows(db, 'select ntid, ord, name, config from templates');
      for (const nt of rows(db, 'select id, name, config from notetypes')) {
        const c = decodeProto(nt.config);
        notetypes.push({
          id: nt.id, name: nt.name, kind: pnum(c, 1, 0), sortf: pnum(c, 2, 0), css: pstr(c, 3),
          latexPre: pstr(c, 5), latexPost: pstr(c, 6),
          fields: fields.filter((f) => f.ntid === nt.id).sort((a, b) => a.ord - b.ord).map((f) => f.name),
          templates: tmpls.filter((t) => t.ntid === nt.id).sort((a, b) => a.ord - b.ord).map((t) => {
            const tc = decodeProto(t.config);
            return { name: t.name, ord: t.ord, qfmt: pstr(tc, 1), afmt: pstr(tc, 2) };
          }),
        });
      }
      for (const d of rows(db, 'select id, name, kind from decks')) {
        const k = decodeProto(d.kind);
        const normal = pmsg(k, 1);
        decks.push({ id: d.id, name: d.name.split('\x1f').join('::'), confId: normal ? pnum(normal, 1, 1) || 1 : 1, dyn: !normal });
      }
      if (hasTable(db, 'deck_config')) {
        for (const c of rows(db, 'select id, name, config from deck_config')) dconf.push(parseProtoConf(c.id, c.name, c.config));
      }
    } else {
      const models = JSON.parse(colRow.models || '{}');
      for (const m of Object.values(models)) {
        notetypes.push({
          id: Number(m.id), name: m.name, kind: m.type || 0, sortf: m.sortf || 0, css: m.css || '',
          latexPre: m.latexPre || '', latexPost: m.latexPost || '',
          fields: [...m.flds].sort((a, b) => a.ord - b.ord).map((f) => f.name),
          templates: [...m.tmpls].sort((a, b) => a.ord - b.ord).map((t) => ({ name: t.name, ord: t.ord, qfmt: t.qfmt, afmt: t.afmt })),
        });
      }
      for (const d of Object.values(JSON.parse(colRow.decks || '{}'))) {
        decks.push({ id: Number(d.id), name: d.name, confId: d.conf || 1, dyn: !!d.dyn });
      }
      for (const [id, c] of Object.entries(JSON.parse(colRow.dconf || '{}'))) dconf.push(parseLegacyConf(id, c));
    }
    if (!dconf.length) dconf.push({ ...DEFAULT_CONF });

    progress('Načítám poznámky a karty…');
    const notes = rows(db, 'select id, guid, mid, mod, tags, flds from notes').map((n) => ({
      id: n.id, guid: n.guid, mid: n.mid, mod: n.mod * 1000,
      tags: (n.tags || '').trim().split(/\s+/).filter(Boolean),
      flds: n.flds.split('\x1f'),
    }));

    const confById = new Map(dconf.map((c) => [c.id, c]));
    const deckById = new Map(decks.map((d) => [d.id, d]));
    const hasData = rows(db, 'pragma table_info(cards)').some((c) => c.name === 'data');
    const cardRows = rows(db, `select id, nid, did, ord, mod, type, queue, due, ivl, factor, reps, lapses, left, odue, odid, flags${hasData ? ', data' : ''} from cards`);
    const cards = cardRows.map((c) => {
      let did = c.did, due = c.due;
      if (c.odid) { did = c.odid; due = c.odue || c.due; }
      let data = {};
      try { data = c.data ? JSON.parse(c.data) : {}; } catch { /* ignore */ }
      const conf = confById.get(deckById.get(did)?.confId) || DEFAULT_CONF;
      const card = {
        id: c.id, nid: c.nid, did, ord: c.ord, mod: c.mod * 1000,
        type: c.type, due: 0, ivl: c.ivl, factor: c.factor || 2500, reps: c.reps, lapses: c.lapses,
        left: c.left % 1000, flags: c.flags & 7, susp: c.queue === -1, bury: 0,
        fsrs: data.s && data.d ? { s: data.s, d: data.d } : null,
        lastReview: data.lrt ? data.lrt * 1000 : 0,
      };
      if (card.type === 0) card.due = due;
      else if (card.type === 2) {
        card.due = crtDay + due;
        if (!card.lastReview) card.lastReview = dayStartMs(card.due - card.ivl, 0);
      } else {
        // learning: queue 1 => seconds, queue 3 => day number
        card.due = due > 1e9 ? due * 1000 : dayStartMs(crtDay + due, 4);
        const steps = card.type === 3 ? conf.lapse.delays : conf.new.delays;
        if (card.left > steps.length || card.left <= 0) card.left = Math.max(1, steps.length);
      }
      return card;
    });

    const revlog = hasTable(db, 'revlog')
      ? rows(db, 'select id, cid, ease, ivl, lastIvl, factor, time, type from revlog')
      : [];

    progress('Načítám média…');
    const media = [];
    if (files.media) {
      const raw = unzstd(files.media);
      let entries = [];
      if (raw[0] === 0x7b) {
        entries = Object.entries(JSON.parse(td.decode(raw))).map(([zip, name]) => ({ zip, name }));
      } else {
        const m = decodeProto(raw);
        entries = (m[1] || []).map((e, idx) => {
          const em = decodeProto(e);
          return { zip: String(em[255] ? em[255][0] : idx), name: pstr(em, 1) };
        });
      }
      for (const { zip, name } of entries) {
        const bytes = files[zip];
        if (!bytes || !name) continue;
        const data = pkgVersion >= 3 ? unzstd(bytes) : bytes;
        media.push({ name: name.normalize('NFC'), blob: new Blob([data], { type: mimeFor(name) }) });
      }
    }

    return { notetypes, decks, dconf, notes, cards, revlog, media };
  } finally {
    db.close();
  }
}
