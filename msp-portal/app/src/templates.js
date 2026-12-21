// Svarbibliotek: faste svar (type reply) og løsningstekster (type close) til sager. Rettes på /templates.
// Pladsholdere som {fornavn} og {sagsnr} udfyldes, når teksterne vises på en sag (fill). En løsningstekst kan have en lukkekode;
// den følger fanens sagstype. kind NULL = fanen Global (alle sagstyper), hvor lukkekoden vælges på sagen.
const { db, getSettings, setSetting } = require('./db');
const K = require('./cases');
const CC = require('./closecodes');

db.exec(`
CREATE TABLE IF NOT EXISTS case_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, title TEXT NOT NULL, category TEXT, kind TEXT,
  body TEXT NOT NULL, close_code TEXT, active INTEGER NOT NULL DEFAULT 1,
  updated_by INTEGER, updated_at TEXT DEFAULT (datetime('now'))
);
`);

const TYPES = { reply: 'Fast svar', close: 'Løsningstekst' };
const FIELDS = { fornavn: 'fornavnet på den, der oprettede sagen (ellers kundens kontaktperson)', kunde: 'kundens navn', sagsnr: 'sagsnummeret', sagstype: 'incident, change, projekt eller problem', din_sagstype: 'dit incident, din change, dit projekt eller dit problem', emne: 'sagens titel', mig: 'dit navn', firma: 'jeres firmanavn' };

const SEED = [
  ['reply', 'Modtaget, vi kigger på det', 'Start', null, 'Hej {fornavn}\n\nTak for din henvendelse. Vi er gået i gang med at undersøge det og vender tilbage, så snart vi ved mere.\n\nVenlig hilsen\n{mig}'],
  ['reply', 'Vi mangler oplysninger', 'Start', 'incident', 'Hej {fornavn}\n\nFor at komme videre har vi brug for lidt mere at gå efter:\n\n- Hvornår startede problemet?\n- Rammer det én eller flere personer eller enheder?\n- Står der en fejlbesked? Send gerne et skærmbillede.\n\nVenlig hilsen\n{mig}'],
  ['reply', 'Genstart udstyret', 'Fejlsøgning', 'incident', 'Hej {fornavn}\n\nVil du prøve at tage strømmen fra udstyret i 30 sekunder og sætte den til igen? Der kan gå op til 5 minutter, før det er oppe.\n\nSkriv gerne her i sagen, om det hjalp.\n\nVenlig hilsen\n{mig}'],
  ['reply', 'Vi aftaler et besøg', 'Besøg', null, 'Hej {fornavn}\n\nVi er nødt til at komme forbi for at løse det. Hvilke dage og tidspunkter passer jer bedst, og hvem skal vi spørge efter, når vi kommer?\n\nVenlig hilsen\n{mig}'],
  ['reply', 'Virker det nu?', 'Opfølgning', 'incident', 'Hej {fornavn}\n\nVi har rettet fejlen og mener, at det virker igen. Vil du prøve og skrive her i sagen, om alt er, som det skal være?\n\nVenlig hilsen\n{mig}'],
  ['close', 'Udstyr genstartet', 'Netværk', 'incident', 'Udstyret svarede ikke og er blevet genstartet. Derefter er forbindelsen testet, og alt kører normalt igen.', 'Løst – fejl rettet'],
  ['close', 'Indstilling rettet', 'Netværk', 'incident', 'Fejlen skyldtes en forkert indstilling. Den er rettet, og vi har testet, at det virker.', 'Løst – konfiguration ændret'],
  ['close', 'Defekt udstyr skiftet', 'Netværk', 'incident', 'Enheden var defekt og er skiftet til en ny. Den nye enhed er sat op på samme måde og testet.', 'Løst – udstyr udskiftet'],
  ['close', 'Fejl hos internetudbyderen', 'Internet', 'incident', 'Fejlen lå hos internetudbyderen og er rettet dér. Forbindelsen er stabil igen, og der er ikke ændret noget i jeres netværk.'],
  ['close', 'Vejledning givet', 'Brugere', 'incident', 'Vi har gennemgået, hvordan det gøres, og det virker nu. Skriv endelig, hvis spørgsmålet dukker op igen.', 'Løst – vejledning givet'],
  ['close', 'Intet svar', 'Opfølgning', 'incident', 'Vi har ikke hørt fra jer og går derfor ud fra, at problemet er løst. Er det ikke tilfældet, så svar i sagen, og den åbnes igen.', 'Intet svar fra kunden'],
  ['close', 'Gennemført som planlagt', 'Ændringer', 'change', 'Ændringen er gennemført som planlagt og testet bagefter. Der er ingen kendte følger.', 'Gennemført som planlagt'],
];
const ins = db.prepare('INSERT INTO case_templates(type,title,category,kind,body,close_code,updated_by) VALUES (@type,@title,@category,@kind,@body,@close_code,@updated_by)');
if (!getSettings()['templates.seeded']) db.transaction(() => {
  for (const [type, title, category, kind, body, code] of SEED) ins.run({ type, title, category, kind, body, close_code: code && CC.visible(kind).includes(code) ? code : null, updated_by: null });
  setSetting('templates.seeded', '1');
})();

// Tilføjet i 0.60: en global løsningstekst og tekster til de faner, der var tomme
if (!getSettings()['templates.seeded2']) db.transaction(() => {
  for (const [type, title, category, kind, body, code] of [
    ['close', 'Løst', null, null, 'Hej {fornavn}\n\n{Din_sagstype} {sagsnr} er løst: {emne}\n\nSkriv endelig, hvis der stadig er noget, der driller.\n\nVenlig hilsen\n{mig}'],
    ['reply', 'Status på projektet', 'Status', 'project', 'Hej {fornavn}\n\nHer er en kort status på projektet:\n\n- Færdigt: \n- I gang: \n- Næste skridt: \n\nVenlig hilsen\n{mig}'],
    ['close', 'Projekt leveret', null, 'project', 'Hej {fornavn}\n\nProjektet er afsluttet og leveret som aftalt. Skriv endelig, hvis I opdager noget, der mangler.\n\nVenlig hilsen\n{mig}', 'Leveret'],
    ['close', 'Årsag fundet og fjernet', null, 'problem', 'Årsagen er fundet og fjernet. Enheden er fulgt bagefter uden nye udfald.', 'Årsag fundet og fjernet'],
  ]) ins.run({ type, title, category, kind, body, close_code: code && CC.visible(kind).includes(code) ? code : null, updated_by: null });
  setSetting('templates.seeded2', '1');
})();

const get = (id) => db.prepare('SELECT * FROM case_templates WHERE id=?').get(id);
const ORDER = 'ORDER BY category IS NULL, category COLLATE NOCASE, title COLLATE NOCASE';
// Faner på siden: global (kind NULL) og én pr. sagstype
const tabOf = (kind) => kind || 'global';
const TABS = { global: 'Global', ...Object.fromEntries(Object.entries(K.KINDS).map(([k, v]) => [k, v.label])) };
const list = (type, tab) => db.prepare(`SELECT * FROM case_templates WHERE type=? AND kind IS ? ${ORDER}`).all(type, K.KINDS[tab] ? tab : null);
const counts = () => Object.fromEntries(Object.keys(TABS).map((k) => [k, db.prepare('SELECT COUNT(*) n FROM case_templates WHERE kind IS ?').get(K.KINDS[k] ? k : null).n]));
const categories = () => db.prepare("SELECT DISTINCT category c FROM case_templates WHERE category IS NOT NULL ORDER BY category COLLATE NOCASE").all().map((r) => r.c);

// Lukkekoden skal findes på sagstypen (en skjult kode beholdes, hvis den ikke ændres). Globale tekster har ingen kode.
function fields(b, old = null) {
  const type = TYPES[b.type] ? b.type : 'reply';
  const title = String(b.title || '').replace(/\s+/g, ' ').trim().slice(0, 120), body = String(b.body || '').replace(/\r\n/g, '\n').trim().slice(0, 4000);
  if (!title || !body) throw new Error('Skriv både titel og tekst.');
  const kind = K.KINDS[b.kind] ? b.kind : null, code = String(b.close_code || '');
  const close_code = type === 'close' && kind && code && (CC.visible(kind).includes(code) || (old && old.kind === kind && old.close_code === code)) ? code : null;
  return { type, title, body, kind, close_code, category: String(b.category || '').replace(/\s+/g, ' ').trim().slice(0, 60) || null };
}
function save(id, b, userId) {
  const old = id ? get(id) : null;
  if (id && !old) throw new Error('Skabelonen findes ikke.');
  const f = { ...fields(b, old), updated_by: userId };
  if (!old) return get(ins.run(f).lastInsertRowid);
  db.prepare("UPDATE case_templates SET type=@type,title=@title,category=@category,kind=@kind,body=@body,close_code=@close_code,updated_by=@updated_by,updated_at=datetime('now') WHERE id=@id").run({ ...f, id: old.id });
  return get(old.id);
}
const setActive = (id, on) => db.prepare('UPDATE case_templates SET active=? WHERE id=?').run(on ? 1 : 0, id);
const remove = (id) => db.prepare('DELETE FROM case_templates WHERE id=?').run(id);

// Ukendte pladsholdere bliver stående. Uden fornavn fjernes mellemrummet foran også ("Hej {fornavn}" → "Hej").
function fill(body, v) {
  return String(body).replace(/( ?)\{(\w+)\}/g, (m, sp, key) => {
    const k = key[0].toLowerCase() + key.slice(1); // {Din_sagstype} giver stort begyndelsesbogstav
    if (!Object.hasOwn(v, k)) return m;
    const x = key === k ? v[k] : v[k].charAt(0).toUpperCase() + v[k].slice(1);
    return x ? sp + x : '';
  });
}
// Aktive skabeloner til en sag (sagstypens egne før de globale), med pladsholderne udfyldt
function forTicket(t, user) {
  const c = db.prepare('SELECT name, contact_name FROM customers WHERE id=?').get(t.customer_id);
  const by = t.created_by && db.prepare("SELECT name FROM users WHERE id=? AND role='customer'").get(t.created_by);
  const v = { fornavn: String(by?.name || c?.contact_name || '').trim().split(/\s+/)[0], kunde: c?.name || '', sagsnr: K.ref(t), sagstype: K.KINDS[K.kindOf(t)].label.toLowerCase(), din_sagstype: `${K.kindOf(t) === 'change' ? 'din' : 'dit'} ${K.KINDS[K.kindOf(t)].label.toLowerCase()}`, emne: t.subject, mig: user.name, firma: getSettings().company_name || '' };
  const of = (type) => db.prepare(`SELECT * FROM case_templates WHERE type=? AND active=1 AND (kind IS NULL OR kind=?) ORDER BY kind IS NULL, ${ORDER.slice(9)}`).all(type, K.kindOf(t)).map((x) => ({ ...x, text: fill(x.body, v), group: x.kind ? x.category || '' : ['Global', x.category].filter(Boolean).join(' · ') }));
  return { reply: of('reply'), close: of('close') };
}

module.exports = { TYPES, FIELDS, TABS, tabOf, counts, get, list, categories, save, setActive, remove, fill, forTicket };
