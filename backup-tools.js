/* Dependency-free backup, ZIP, CSV and GEDCOM helpers. Store-only ZIPs keep the
   backup portable and let the browser include the actual media bytes. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.FamilyTreeBackupTools = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const toBytes = value => value instanceof Uint8Array ? value : value instanceof ArrayBuffer ? new Uint8Array(value) : encoder.encode(String(value));
  const safeName = value => String(value || 'file').replace(/[^\w. -]+/g, '_').slice(0, 120);
  const PERSON_IMPORT_FIELDS = ['name','dhivehi_name','alternative_names','nickname','gender','birth','death','birth_precision','birth_place','nationality','atoll','island','current_island','house','current_house_name','historical_house_names','occupation','education','bio','notes','living_status','privacy_level'];
  const RELATIONSHIP_IMPORT_FIELDS = ['parent_id','child_id','relationship_type','status','start_date','end_date','notes'];
  const EVENT_IMPORT_FIELDS = ['person_id','event_type','title','description','event_date','date_precision','location','source'];
  const MEDIA_IMPORT_FIELDS = ['id','storage_path','media_type','title','caption','taken_date','location','mime_type','byte_size','is_primary'];
  const TAG_IMPORT_FIELDS = ['media_id','person_id'];
  function copyAllowed(record, fields) {
    return Object.fromEntries(fields.filter(field => Object.prototype.hasOwnProperty.call(record || {}, field) && (typeof record[field] === 'string' || typeof record[field] === 'number' || typeof record[field] === 'boolean')).map(field => [field, record[field]]));
  }

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }
  function u16(value) { return new Uint8Array([value & 255, (value >>> 8) & 255]); }
  function u32(value) { return new Uint8Array([value & 255, (value >>> 8) & 255, (value >>> 16) & 255, (value >>> 24) & 255]); }
  function concat(parts) { const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0)); let offset = 0; parts.forEach(part => { out.set(part, offset); offset += part.length; }); return out; }

  function createZip(entries) {
    const local = [], central = []; let offset = 0;
    entries.forEach(entry => {
      const name = encoder.encode(entry.name);
      const data = toBytes(entry.data);
      const crc = crc32(data);
      const header = concat([new Uint8Array([0x50,0x4b,0x03,0x04]), u16(20), u16(0), u16(0), u16(0), u16(0), u32(crc), u32(data.length), u32(data.length), u16(name.length), u16(0), name]);
      local.push(header, data);
      central.push(concat([new Uint8Array([0x50,0x4b,0x01,0x02]), u16(20), u16(20), u16(0), u16(0), u16(0), u16(0), u32(crc), u32(data.length), u32(data.length), u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset), name]));
      offset += header.length + data.length;
    });
    const centralBytes = concat(central);
    const end = concat([new Uint8Array([0x50,0x4b,0x05,0x06]), u16(0), u16(0), u16(entries.length), u16(entries.length), u32(centralBytes.length), u32(offset), u16(0)]);
    return concat([...local, centralBytes, end]);
  }

  function readZip(bytes) {
    const data = toBytes(bytes), view = new DataView(data.buffer, data.byteOffset, data.byteLength), files = {};
    let offset = 0;
    while (offset + 30 <= data.length && view.getUint32(offset, true) === 0x04034b50) {
      const method = view.getUint16(offset + 8, true), compressed = view.getUint32(offset + 18, true), nameLength = view.getUint16(offset + 26, true), extraLength = view.getUint16(offset + 28, true);
      const name = decoder.decode(data.slice(offset + 30, offset + 30 + nameLength));
      const start = offset + 30 + nameLength + extraLength;
      if (method !== 0) throw new Error('This backup uses an unsupported compressed ZIP entry.');
      files[name] = data.slice(start, start + compressed);
      offset = start + compressed;
    }
    if (!Object.keys(files).length) throw new Error('The ZIP backup is empty or invalid.');
    return files;
  }

  function validateBackup(payload) {
    if (!payload || typeof payload !== 'object' || !Array.isArray(payload.people) || !Array.isArray(payload.relationships)) throw new Error('Backup must contain people and relationships arrays.');
    payload.people = payload.people.map(person => ({ id: String(person?.id || ''), ...copyAllowed(person, PERSON_IMPORT_FIELDS) })).filter(person => person.id && person.name);
    payload.relationships = payload.relationships.map(link => copyAllowed(link, RELATIONSHIP_IMPORT_FIELDS));
    payload.events = payload.events?.map(event => copyAllowed(event, EVENT_IMPORT_FIELDS));
    payload.media = payload.media?.map(media => copyAllowed(media, MEDIA_IMPORT_FIELDS));
    payload.media_tags = payload.media_tags?.map(tag => copyAllowed(tag, TAG_IMPORT_FIELDS));
    const ids = new Set(payload.people.map(person => person.id));
    payload.relationships.forEach(link => { if (!ids.has(link.parent_id) || !ids.has(link.child_id) || link.parent_id === link.child_id) throw new Error('Backup contains a relationship with an unknown or self-referencing endpoint.'); });
    if (payload.events && !Array.isArray(payload.events)) throw new Error('Backup events must be an array.');
    if (payload.media && !Array.isArray(payload.media)) throw new Error('Backup media must be an array.');
    return { people: payload.people.length, relationships: payload.relationships.length, events: payload.events?.length || 0, media: payload.media?.length || 0 };
  }

  function csv(people) {
    const columns = ['name','dhivehi_name','birth','death','gender','atoll','island','house','occupation','privacy_level'];
    const quote = value => `"${String(value ?? '').replace(/"/g, '""')}"`;
    return [columns.join(','), ...(people || []).map(person => columns.map(column => quote(person[column])).join(','))].join('\r\n');
  }

  function parseGedcom(input) {
    const people = [], families = [], byRef = new Map(); let current = null;
    const lines = String(input || '').replace(/^\ufeff/, '').split(/\r?\n/);
    lines.forEach(line => {
      const match = line.match(/^(\d+)\s+(?:@([^@]+)@\s+)?([^ ]+)(?:\s+(.*))?$/); if (!match) return;
      const level = Number(match[1]), ref = match[2], tag = match[3], value = (match[4] || '').trim();
      if (level === 0 && tag === 'INDI') { current = { ref, person: { id: ref, name: value || 'Unnamed', alternative_names: '', birth: '', death: '', bio: '' }, familiesAsChild: [], familiesAsSpouse: [] }; people.push(current.person); byRef.set(ref, current); return; }
      if (level === 0 && tag === 'FAM') { current = { ref, family: { ref, husband: null, wife: null, children: [] } }; families.push(current.family); return; }
      if (!current) return;
      const target = current.person || current.family;
      if (current.person) {
        if (level === 1 && tag === 'NAME') target.name = value.replace(/\s*\/.*\//, '').trim() || target.name;
        else if (level === 1 && tag === 'BIRT') current.section = 'birth';
        else if (level === 1 && tag === 'DEAT') current.section = 'death';
        else if (level === 1 && tag === 'NOTE') target.bio = value;
        else if (level === 1 && tag === 'FAMC') current.familiesAsChild.push(value.replace(/@/g, ''));
        else if (level === 1 && tag === 'FAMS') current.familiesAsSpouse.push(value.replace(/@/g, ''));
        else if (level === 2 && tag === 'DATE' && current.section) { target[current.section] = value; current.section = null; }
      } else {
        if (level === 1 && tag === 'HUSB') target.husband = value.replace(/@/g, '');
        else if (level === 1 && tag === 'WIFE') target.wife = value.replace(/@/g, '');
        else if (level === 1 && tag === 'CHIL') target.children.push(value.replace(/@/g, ''));
      }
    });
    const relationships = [], seen = new Set();
    const add = (parent_id, child_id, relationship_type) => { const key = `${parent_id}|${child_id}|${relationship_type}`; if (parent_id && child_id && parent_id !== child_id && !seen.has(key)) { seen.add(key); relationships.push({ parent_id, child_id, relationship_type }); } };
    families.forEach(family => { [family.husband, family.wife].filter(Boolean).forEach(parent => family.children.forEach(child => add(parent, child, 'parent'))); if (family.husband && family.wife) add(family.husband, family.wife, 'spouse'); });
    return { people, relationships, warnings: lines.filter(line => /^\d+\s+/.test(line) && !/\b(NAME|BIRT|DEAT|DATE|NOTE|FAMC|FAMS|HUSB|WIFE|CHIL|INDI|FAM)\b/.test(line)).slice(0, 20) };
  }

  function exportGedcom(people, links) {
    const visible = (people || []).filter(person => !person.deleted_at), lines = ['0 HEAD', '1 CHAR UTF-8', '1 SOUR FamilyTree'];
    visible.forEach((person, index) => { const ref = `I${index + 1}`; person.__gedcomRef = ref; lines.push(`0 @${ref}@ INDI`, `1 NAME ${person.name || 'Unnamed'}`); if (person.birth) lines.push('1 BIRT', `2 DATE ${person.birth}`); if (person.death) lines.push('1 DEAT', `2 DATE ${person.death}`); if (person.bio) lines.push(`1 NOTE ${String(person.bio).replace(/\r?\n/g, ' ')}`); });
    const byId = new Map(visible.map(person => [person.id, person])), families = new Map();
    (links || []).filter(link => !link.deleted_at && link.relationship_type === 'spouse').forEach(link => { const a = byId.get(link.parent_id), b = byId.get(link.child_id); if (!a || !b) return; families.set(`${a.id}|${b.id}`, { a, b, children: [] }); });
    (links || []).filter(link => !link.deleted_at && link.relationship_type === 'parent').forEach(link => { const parent = byId.get(link.parent_id), child = byId.get(link.child_id); if (!parent || !child) return; let family = [...families.values()].find(item => item.a.id === parent.id || item.b.id === parent.id); if (!family) { family = { a: parent, b: null, children: [] }; families.set(`${parent.id}|`, family); } family.children.push(child); });
    let familyIndex = 1; families.forEach(family => { const ref = `F${familyIndex++}`; lines.push(`0 @${ref}@ FAM`, family.a && `1 HUSB @${family.a.__gedcomRef}@`, family.b && `1 WIFE @${family.b.__gedcomRef}@`, ...family.children.map(child => `1 CHIL @${child.__gedcomRef}@`)); });
    lines.push('0 TRLR'); visible.forEach(person => { delete person.__gedcomRef; }); return lines.filter(Boolean).join('\r\n');
  }

  return { crc32, createZip, readZip, validateBackup, csv, parseGedcom, exportGedcom, safeName };
}));
