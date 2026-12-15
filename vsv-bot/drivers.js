import fs from 'fs';
import path from 'path';

const DRIVERS_FILE = path.resolve('drivers.json');

function isValidVal(v) {
  const s = String(v || '').trim();
  return Boolean(s && s !== 'Chưa có thông tin');
}

export function normDriverName(name) {
  return String(name || '').trim().replace(/\s+/g, ' ').toUpperCase();
}

export function normPhone(phone) {
  return String(phone || '').replace(/\D/g, '');
}

export function normPlate(plate) {
  return String(plate || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
}

export function loadDriversDb(filePath = DRIVERS_FILE) {
  if (!fs.existsSync(filePath)) {
    return { byNamePhone: {}, byNamePlate: {} };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return {
      byNamePhone: raw?.byNamePhone && typeof raw.byNamePhone === 'object' ? raw.byNamePhone : {},
      byNamePlate: raw?.byNamePlate && typeof raw.byNamePlate === 'object' ? raw.byNamePlate : {}
    };
  } catch {
    return { byNamePhone: {}, byNamePlate: {} };
  }
}

export function saveDriversDb(db, filePath = DRIVERS_FILE) {
  fs.writeFileSync(filePath, JSON.stringify(db, null, 2));
}

function upsertProfile(map, key, row) {
  if (!key) return false;
  const prev = map[key] || {};
  const next = {
    tenTaiXe: isValidVal(row.tenTaiXe) ? String(row.tenTaiXe).trim() : (prev.tenTaiXe || ''),
    soDienThoai: isValidVal(row.soDienThoai) ? String(row.soDienThoai).trim() : (prev.soDienThoai || ''),
    bienSoXe: isValidVal(row.bienSoXe) ? String(row.bienSoXe).trim() : (prev.bienSoXe || ''),
    cccd: isValidVal(row.cccd) ? String(row.cccd).trim() : (prev.cccd || ''),
    gplx: isValidVal(row.gplx) ? String(row.gplx).trim() : (prev.gplx || '')
  };
  if (
    prev.tenTaiXe === next.tenTaiXe &&
    prev.soDienThoai === next.soDienThoai &&
    prev.bienSoXe === next.bienSoXe &&
    prev.cccd === next.cccd &&
    prev.gplx === next.gplx
  ) {
    return false;
  }
  next.updatedAt = Date.now();
  map[key] = next;
  return true;
}

export function learnDriversFromRows(rows, db) {
  let dirty = false;
  for (const row of rows || []) {
    if (!row || !isValidVal(row.tenTaiXe)) continue;
    const name = normDriverName(row.tenTaiXe);
    const phone = normPhone(row.soDienThoai);
    const plate = normPlate(row.bienSoXe);
    const hasUseful = isValidVal(row.cccd) || isValidVal(row.gplx) || isValidVal(row.soDienThoai);
    if (!hasUseful) continue;
    if (phone && upsertProfile(db.byNamePhone, `${name}|${phone}`, row)) dirty = true;
    if (plate && upsertProfile(db.byNamePlate, `${name}|${plate}`, row)) dirty = true;
  }
  return dirty;
}

export function hydrateRowsWithDrivers(rows, db) {
  let hydratedCount = 0;
  for (const row of rows || []) {
    if (!row || !isValidVal(row.tenTaiXe)) continue;
    const name = normDriverName(row.tenTaiXe);
    const plate = normPlate(row.bienSoXe);
    const recPlate = plate ? db.byNamePlate[`${name}|${plate}`] : null;
    let changed = false;

    if (!isValidVal(row.soDienThoai) && isValidVal(recPlate?.soDienThoai)) {
      row.soDienThoai = recPlate.soDienThoai;
      changed = true;
    }

    const phone = normPhone(row.soDienThoai);
    const recPhone = phone ? db.byNamePhone[`${name}|${phone}`] : null;
    if (!recPhone && !recPlate) continue;

    const cccdFill =
      (isValidVal(recPhone?.cccd) ? recPhone.cccd : '') ||
      (isValidVal(recPlate?.cccd) ? recPlate.cccd : '');
    if (!isValidVal(row.cccd) && cccdFill) {
      row.cccd = cccdFill;
      changed = true;
    }

    const gplxFill =
      (isValidVal(recPhone?.gplx) ? recPhone.gplx : '') ||
      (isValidVal(recPlate?.gplx) ? recPlate.gplx : '');
    if (!isValidVal(row.gplx) && gplxFill) {
      row.gplx = gplxFill;
      changed = true;
    }
    if (changed) hydratedCount++;
  }
  return hydratedCount;
}

export function syncDriversAndHydrate(rows, filePath = DRIVERS_FILE) {
  const db = loadDriversDb(filePath);
  const dirty = learnDriversFromRows(rows, db);
  if (dirty) saveDriversDb(db, filePath);
  const hydratedCount = hydrateRowsWithDrivers(rows, db);
  return { hydratedCount, learnedSaved: dirty };
}

export function seedDriversFromSent(sent, filePath = DRIVERS_FILE) {
  if (!sent || typeof sent !== 'object') return false;
  const rows = [];
  for (const dayMap of Object.values(sent)) {
    if (!dayMap || typeof dayMap !== 'object') continue;
    for (const entry of Object.values(dayMap)) {
      if (entry?.fields && typeof entry.fields === 'object') {
        rows.push(entry.fields);
      }
    }
  }
  if (!rows.length) return false;
  const db = loadDriversDb(filePath);
  const dirty = learnDriversFromRows(rows, db);
  if (dirty) saveDriversDb(db, filePath);
  return dirty;
}

export function getDriversCount(filePath = DRIVERS_FILE) {
  return listDrivers({}, filePath).length;
}

export function listDrivers({ query = '', missingCccdOnly = false } = {}, filePath = DRIVERS_FILE) {
  const db = loadDriversDb(filePath);
  const merged = new Map();
  const addEntry = (rec) => {
    if (!rec || !isValidVal(rec.tenTaiXe)) return;
    const name = normDriverName(rec.tenTaiXe);
    const phone = normPhone(rec.soDienThoai);
    const plate = normPlate(rec.bienSoXe);
    const uid = phone ? `${name}|P:${phone}` : `${name}|X:${plate}`;
    const prev = merged.get(uid) || {};
    merged.set(uid, {
      tenTaiXe: isValidVal(rec.tenTaiXe) ? String(rec.tenTaiXe).trim() : (prev.tenTaiXe || ''),
      soDienThoai: isValidVal(rec.soDienThoai) ? String(rec.soDienThoai).trim() : (prev.soDienThoai || ''),
      bienSoXe: isValidVal(rec.bienSoXe) ? String(rec.bienSoXe).trim() : (prev.bienSoXe || ''),
      cccd: isValidVal(rec.cccd) ? String(rec.cccd).trim() : (prev.cccd || ''),
      gplx: isValidVal(rec.gplx) ? String(rec.gplx).trim() : (prev.gplx || ''),
      updatedAt: Math.max(Number(rec.updatedAt || 0), Number(prev.updatedAt || 0))
    });
  };
  for (const rec of Object.values(db.byNamePhone)) addEntry(rec);
  for (const rec of Object.values(db.byNamePlate)) addEntry(rec);

  let list = [...merged.values()];
  if (missingCccdOnly) {
    list = list.filter((d) => !isValidVal(d.cccd));
  }
  const kw = String(query || '').trim().toLowerCase();
  if (kw) {
    const kwNorm = kw.replace(/[^a-z0-9]/gi, '');
    list = list.filter((d) => {
      const hay = `${d.tenTaiXe} ${d.soDienThoai} ${d.bienSoXe} ${d.cccd} ${d.gplx}`.toLowerCase();
      if (hay.includes(kw)) return true;
      if (kwNorm && `${normPhone(d.soDienThoai)} ${normPlate(d.bienSoXe).toLowerCase()}`.includes(kwNorm)) {
        return true;
      }
      return false;
    });
  }
  return list.sort((a, b) => a.tenTaiXe.localeCompare(b.tenTaiXe, 'vi'));
}

export function upsertManualDriver(profile, filePath = DRIVERS_FILE) {
  const db = loadDriversDb(filePath);
  const dirty = learnDriversFromRows([profile], db);
  if (dirty) saveDriversDb(db, filePath);
  return { saved: true, dirty };
}

export function removeDriverProfile(rec, filePath = DRIVERS_FILE) {
  if (!rec || !isValidVal(rec.tenTaiXe)) return false;
  const db = loadDriversDb(filePath);
  const name = normDriverName(rec.tenTaiXe);
  const phone = normPhone(rec.soDienThoai);
  const plate = normPlate(rec.bienSoXe);
  let deleted = false;
  if (phone && db.byNamePhone[`${name}|${phone}`]) {
    delete db.byNamePhone[`${name}|${phone}`];
    deleted = true;
  }
  if (plate && db.byNamePlate[`${name}|${plate}`]) {
    delete db.byNamePlate[`${name}|${plate}`];
    deleted = true;
  }
  if (deleted) saveDriversDb(db, filePath);
  return deleted;
}
