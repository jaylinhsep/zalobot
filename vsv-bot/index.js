import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { Telegraf } from 'telegraf';
import { registerDashboardActions } from './dashboard.js';

const BOT_TOKEN = process.env.BOT_TOKEN;
if (!BOT_TOKEN) {
  console.error('[vsv-bot] Missing BOT_TOKEN in .env');
  process.exit(1);
}

const ADMIN_IDS = new Set(
  (process.env.ADMIN_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
);
const PUSH_URL = (process.env.LOCAL_PUSH_URL || 'http://127.0.0.1:3005').replace(/\/+$/, '');
const XUAT_API_URL = 'https://huuhoanet.jaywoodstore.workers.dev/?refresh=1';
const CONFIG_FILE = path.resolve('config.json');
const SENT_FILE = path.resolve('sent.json');
const RETRY_INTERVAL_MS = 15 * 60 * 1000; // 15 phut cho Hang Nhap (N)
const XUAT_INTERVAL_MS = 5 * 60 * 1000;   // 5 phut cho Hang Xuat (X)

function loadConfig() {
  if (!fs.existsSync(CONFIG_FILE)) {
    const init = {
      schedule: '18:00',
      delayMs: 1500,
      lastRunDate: '',
      activeTargetDate: '',
      nextCheckAt: 0,
      xuatEnabled: true,
      xuatLoaiCont: "20' + 40'VS",
      xuatNextCheckAt: 0,
      xuatReportChatId: '',
      xuatReportThreadId: 0,
      xuatReportChatTitle: '',
      customers: []
    };
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(init, null, 2));
    return init;
  }
  const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  if (cfg.xuatEnabled === undefined) cfg.xuatEnabled = true;
  if (!cfg.xuatLoaiCont || cfg.xuatLoaiCont === "20'") cfg.xuatLoaiCont = "20' + 40'VS";
  if (cfg.xuatNextCheckAt === undefined) cfg.xuatNextCheckAt = 0;
  if (cfg.xuatReportChatId === undefined) cfg.xuatReportChatId = '';
  if (cfg.xuatReportThreadId === undefined) cfg.xuatReportThreadId = 0;
  if (cfg.xuatReportChatTitle === undefined) cfg.xuatReportChatTitle = '';
  if (cfg.xuatSkipDate === undefined) cfg.xuatSkipDate = '';
  return cfg;
}

function getDefaultXuatDates(cfg, vnParts) {
  if (cfg.xuatSkipDate === vnParts.todayYmd) return [vnParts.tomorrowYmd];
  return [vnParts.todayYmd, vnParts.tomorrowYmd];
}

function saveConfig(cfg) {
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2));
}

function loadSent() {
  if (!fs.existsSync(SENT_FILE)) return {};
  try {
    return JSON.parse(fs.readFileSync(SENT_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function saveSent(sent) {
  const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  for (const dateKey of Object.keys(sent)) {
    if (dateKey < cutoff) delete sent[dateKey];
  }
  fs.writeFileSync(SENT_FILE, JSON.stringify(sent, null, 2));
}

function getVnNowParts() {
  const now = new Date();
  const fmt = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(d);
  const hm = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(now);
  return {
    todayYmd: fmt(now),
    tomorrowYmd: fmt(new Date(now.getTime() + 1 * 24 * 60 * 60 * 1000)),
    day2Ymd: fmt(new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000)),
    hm
  };
}

function parseDateArg(arg) {
  const { todayYmd, tomorrowYmd, day2Ymd } = getVnNowParts();
  if (!arg) return { dateYmd: null, consumed: false };
  const lower = arg.toLowerCase();
  if (lower === 'today' || lower === 'homnay') return { dateYmd: todayYmd, consumed: true };
  if (lower === 'tomorrow' || lower === 'ngaymai') return { dateYmd: tomorrowYmd, consumed: true };
  if (lower === 'ngaymot' || lower === 'day2') return { dateYmd: day2Ymd, consumed: true };
  if (/^\d{4}-\d{2}-\d{2}$/.test(arg)) return { dateYmd: arg, consumed: true };
  return { dateYmd: null, consumed: false };
}

function isRowComplete(row) {
  const plate = String(row.bienSoXe || '').trim();
  const driver = String(row.tenTaiXe || '').trim();
  const phone = String(row.soDienThoai || '').trim();
  return Boolean(plate && driver && driver !== 'Chưa có thông tin' && phone);
}

function isXuatRowComplete(row) {
  const plate = String(row.bienSoXe || '').trim();
  const driver = String(row.tenTaiXe || '').trim();
  const phone = String(row.soDienThoai || '').trim();
  const soCont = String(row.soCont || '').trim();
  const soSeal = String(row.soSeal || '').trim();
  if (!(plate && driver && driver !== 'Chưa có thông tin' && phone && soCont && soSeal)) {
    return false;
  }
  const dvv = String(row.donViVc || '').trim().toUpperCase();
  if (dvv === 'VIETSUN') {
    const cccd = String(row.cccd || '').trim();
    const gplx = String(row.gplx || '').trim();
    if (!cccd || cccd === 'Chưa có thông tin' || !gplx || gplx === 'Chưa có thông tin') {
      return false;
    }
  }
  return true;
}

function formatYmdToDmy(ymd) {
  const parts = String(ymd || '').split('-');
  return parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : String(ymd || '');
}

function formatEmptyPickup(row) {
  const noiLay = String(row.noiLayCont || '').trim();
  const loai = String(row.loaiCont || '').trim();
  if (noiLay && loai && !noiLay.includes(loai.replace("'", ''))) {
    return `${noiLay} (${loai})`;
  }
  return noiLay || loai || 'Chưa rõ';
}

function formatXuatRow(row) {
  const noiCapRong = row.noiLayCont || row.loaiCont ? formatEmptyPickup(row) : '';
  const tenLaiXe = row.tenTaiXe && row.tenTaiXe !== 'Chưa có thông tin' ? row.tenTaiXe : '';
  return [
    `THÔNG TIN ĐÓNG HÀNG NGÀY ${formatYmdToDmy(row.ngayTraHang)}:`,
    `- Khách hàng: ${row.khachHang || ''}`,
    `- Kho ĐÓNG: ${row.khoTra || row.khachHang || ''}`,
    `- Địa chỉ: ${row.diaChi || ''}`,
    `- Số cont: ${row.soCont || ''}\t\t- Số seal: ${row.soSeal || ''}`,
    `- Nơi cấp rỗng: ${noiCapRong}`,
    `- Thời gian dự kiến tới kho: `,
    `- Số xe: ${row.bienSoXe || ''}`,
    `- Tên Lái Xe: ${tenLaiXe}`,
    `- Số CMND: ${row.cccd || ''}     Nơi cấp: Cục QLHC & TTXH`,
    `- Số GPLX: ${row.gplx || ''}           Nơi cấp:SỞ GTVT`,
    `- SĐT: ${row.soDienThoai || ''}`
  ].join('\n');
}

const XUAT_40_START_DATE = '2026-12-12';

function matchXuatLoaiCont(row, loaiContFilter) {
  const f = String(loaiContFilter || "20' + 40'VS").trim().toUpperCase();
  if (f === 'ALL') return true;
  const val = String(row.loaiCont || '').trim().toUpperCase();
  const ngay = String(row.ngayTraHang || '').trim();
  const dvv = String(row.donViVc || '').trim().toUpperCase();
  if (val.includes('20')) return true;
  if (val.includes('40') && f.includes('40')) {
    return ngay >= XUAT_40_START_DATE && dvv === 'VIETSUN';
  }
  return false;
}

function getXuatTripKey(row) {
  const id = String(row.idPo || '').trim();
  if (id) return `X|${id}`;
  return [
    'X',
    row.chuHang || '',
    row.ngayTraHang || '',
    row.chuyenTau || '',
    row.khoTra || '',
    row.khachHang || '',
    row.diaChi || ''
  ].join('|');
}

function getXuatSnapshot(row) {
  return {
    bienSoXe: String(row.bienSoXe || '').trim(),
    tenTaiXe: String(row.tenTaiXe || '').trim(),
    soDienThoai: String(row.soDienThoai || '').trim(),
    soCont: String(row.soCont || '').trim(),
    soSeal: String(row.soSeal || '').trim(),
    cccd: String(row.cccd || '').trim(),
    gplx: String(row.gplx || '').trim(),
    noiCapRong: row.noiLayCont || row.loaiCont ? formatEmptyPickup(row) : '',
    khoTra: String(row.khoTra || '').trim(),
    diaChi: String(row.diaChi || '').trim()
  };
}

function normalizeSealForCompare(seal) {
  const s = String(seal || '').trim();
  if (!s) return '';
  const digitsOnly = s.replace(/\D/g, '');
  const hasLetters = /[A-Za-zÀ-ỹ]/.test(s);
  if (hasLetters && digitsOnly) return digitsOnly;
  return s.replace(/\s+/g, '').toUpperCase();
}

function getXuatDriverSig(row) {
  const s = getXuatSnapshot(row);
  return [
    s.bienSoXe,
    s.tenTaiXe,
    s.soDienThoai,
    s.soCont,
    normalizeSealForCompare(s.soSeal),
    s.cccd,
    s.gplx
  ].join('|');
}

function getPrevXuatSnapshot(prev) {
  if (prev?.fields) return prev.fields;
  const parts = String(prev?.sig || '').split('|');
  return {
    bienSoXe: parts[0] ?? '',
    tenTaiXe: parts[1] ?? '',
    soDienThoai: parts[2] ?? '',
    soCont: parts[3] ?? '',
    soSeal: parts[4] ?? '',
    cccd: parts[5] ?? '',
    gplx: parts[6] ?? '',
    noiCapRong: parts.length > 7 ? parts[7] : undefined,
    khoTra: parts.length > 8 ? parts[8] : undefined,
    diaChi: parts.length > 9 ? parts[9] : undefined
  };
}

function buildXuatChangeLabels(prev, row) {
  const oldSnap = getPrevXuatSnapshot(prev);
  const curSnap = getXuatSnapshot(row);
  const labels = [];
  if (
    oldSnap.bienSoXe !== curSnap.bienSoXe ||
    oldSnap.tenTaiXe !== curSnap.tenTaiXe ||
    oldSnap.soDienThoai !== curSnap.soDienThoai ||
    oldSnap.cccd !== curSnap.cccd ||
    oldSnap.gplx !== curSnap.gplx
  ) {
    labels.push('CẬP NHẬT THÔNG TIN TÀI XẾ');
  }
  if (oldSnap.soCont !== curSnap.soCont) {
    labels.push('CẬP NHẬT SỐ CONT');
  }
  if (normalizeSealForCompare(oldSnap.soSeal) !== normalizeSealForCompare(curSnap.soSeal)) {
    labels.push('CẬP NHẬT SỐ SEAL');
  }
  return labels;
}

async function fetchXuatRows(targetDates, loaiContFilter = "20'") {
  const dateSet = new Set(Array.isArray(targetDates) ? targetDates : [targetDates]);
  const res = await fetch(XUAT_API_URL, { cache: 'no-store', signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (!data.ok) throw new Error(data.error || 'API error');
  return (data.rows || []).filter(
    (r) =>
      dateSet.has(String(r.ngayTraHang || '').trim()) &&
      String(r.nhapXuat || '').trim().toUpperCase() === 'X' &&
      matchXuatLoaiCont(r, loaiContFilter)
  );
}

function filterXuatRowsForRule(allRows, c) {
  let list = allRows;
  const owner = String(c.chuhang || 'ALL').trim().toUpperCase();
  if (owner && owner !== 'ALL') {
    list = list.filter((r) => String(r.chuHang || '').trim().toUpperCase() === owner);
  }
  if (!c.khachFilter) return list;
  const kw = c.khachFilter.toLowerCase();
  return list.filter((r) =>
    String((c.filterField === 'khoTra' ? r.khoTra : r.khachHang) || '').toLowerCase().includes(kw)
  );
}

function getTripKey(c, row) {
  return [
    c.chuhang,
    row.ngayTraHang || '',
    row.chuyenTau || '',
    row.soCont || '',
    row.khoTra || '',
    row.khachHang || '',
    row.diaChi || '',
    row.hangHoa || ''
  ].join('|');
}

function getRulePriority(c) {
  if (c.filterField === 'khoTra') return 0;
  if (c.khachFilter) return 1;
  return 2;
}

function filterRowsForRule(allRows, c) {
  if (!c.khachFilter) return allRows;
  const kw = c.khachFilter.toLowerCase();
  return allRows.filter((r) =>
    String((c.filterField === 'khoTra' ? r.khoTra : r.khachHang) || '').toLowerCase().includes(kw)
  );
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

async function recallZaloMessage(zaloId, prev) {
  if (!prev || prev.msgId == null) {
    return { ok: false, skipped: true, error: 'missing_msg_id' };
  }
  try {
    const r = await fetch(`${PUSH_URL}/recall`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(15000),
      body: JSON.stringify({
        zaloId,
        type: 1,
        msgId: prev.msgId,
        cliMsgId: prev.cliMsgId || 0
      })
    });
    const j = await r.json().catch(() => ({ ok: r.ok }));
    if (!r.ok || !j.ok) {
      return { ok: false, skipped: false, error: j.error || `HTTP ${r.status}` };
    }
    return { ok: true, skipped: false };
  } catch (err) {
    return { ok: false, skipped: false, error: err.message };
  }
}

async function recallExportBatch(targetYmd, maxAgeMinutes = null) {
  const sent = loadSent();
  const dayMap = sent[targetYmd];
  if (!dayMap || typeof dayMap !== 'object') {
    return { total: 0, okCount: 0, failCount: 0, skippedNoId: 0, sampleErrors: [] };
  }
  const now = Date.now();
  const cutoff = maxAgeMinutes != null ? now - maxAgeMinutes * 60 * 1000 : 0;
  const entries = Object.entries(dayMap).filter(([k, v]) => {
    if (!k.startsWith('X|') || !v || v.msgId == null) return false;
    if (maxAgeMinutes != null && Number(v.updatedAt || 0) < cutoff) return false;
    return true;
  });

  let okCount = 0;
  let failCount = 0;
  let skippedNoId = 0;
  const sampleErrors = [];

  for (const [rKey, entry] of entries) {
    const zaloId = rKey.split('|')[1];
    const res = await recallZaloMessage(zaloId, entry);
    if (res.ok) {
      okCount++;
      await new Promise((r) => setTimeout(r, 400));
    } else if (res.skipped) {
      skippedNoId++;
    } else {
      failCount++;
      if (sampleErrors.length < 3) sampleErrors.push(res.error || 'Lỗi không xác định');
    }
    dayMap[rKey] = {
      ...entry,
      msgId: res.ok || res.skipped ? null : entry.msgId,
      cliMsgId: res.ok || res.skipped ? 0 : (entry.cliMsgId || 0),
      skipped: true,
      recalledAt: Date.now()
    };
  }
  if (entries.length > 0) saveSent(sent);
  return { total: entries.length, okCount, failCount, skippedNoId, sampleErrors };
}

function getRowKey(c, row) {
  return `${c.zaloId}|${getTripKey(c, row)}`;
}

function formatRow(row) {
  return [
    'THÔNG TIN GIAO HÀNG:',
    `- Ngày trả hàng: ${row.ngayTraHang ?? ''}`,
    `- Chuyến tàu: ${row.chuyenTau ?? ''}`,
    `- Kho trả: ${row.khoTra ?? ''}`,
    `- Địa Chỉ: ${row.diaChi ?? ''}`,
    `- Số Cont: ${row.soCont ?? ''}`,
    `- Số Seal: ${row.soSeal ?? ''}`,
    `- Biển Số Xe: ${row.bienSoXe ?? ''}`,
    `- Tên Tài Xế: ${row.tenTaiXe ?? ''}`,
    `- Số Điện Thoại: ${row.soDienThoai ?? ''}`
  ].join('\n');
}

async function fetchRowsByDate(chuhang, targetYmd) {
  const url = `https://track.jaywoodstore.workers.dev/?chuhang=${encodeURIComponent(chuhang)}&refresh=1`;
  const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (!data.ok) throw new Error(data.error || 'API error');
  // Chi lay Hang Nhap (N) dung ngay muc tieu
  return (data.rows || []).filter(
    (r) =>
      String(r.ngayTraHang || '').trim() === targetYmd &&
      String(r.nhapXuat || '').trim().toUpperCase() === 'N'
  );
}

let isRunning = false;

async function runForCustomers(targetKey = null, forcedTargetYmd = null) {
  if (isRunning) return { text: '⏳ Bot đang chạy một lượt gửi khác, vui lòng đợi...', pendingTotal: -1 };
  isRunning = true;
  try {
    const cfg = loadConfig();
    const sent = loadSent();
    const targetYmd = forcedTargetYmd || getVnNowParts().tomorrowYmd;
    if (!sent[targetYmd]) sent[targetYmd] = {};

    const enabledAll = cfg.customers
      .filter((c) => c.enabled !== false && (c.nhapXuat || 'N') === 'N')
      .sort((a, b) => getRulePriority(a) - getRulePriority(b));

    const matchTarget = (c) => {
      if (!targetKey) return true;
      const kw = targetKey.toUpperCase();
      return c.chuhang.toUpperCase() === kw || String(c.khachFilter || '').toUpperCase().includes(kw);
    };

    if (!enabledAll.some(matchTarget)) {
      return { text: '⚠️ Chưa có cấu hình nào khớp.', pendingTotal: 0, targetYmd };
    }

    const rowsByChuhang = new Map();
    for (const ch of [...new Set(enabledAll.map((c) => c.chuhang))]) {
      rowsByChuhang.set(ch, await fetchRowsByDate(ch, targetYmd));
    }

    const claimedTrips = new Set();
    const missingBlocks = [];
    const changedBlocks = [];
    const doneBlocks = [];
    const emptyNames = [];
    const errorBlocks = [];
    let pendingTotal = 0;
    let totalTripsAll = 0;
    let totalSentAll = 0;
    let totalMissingTrips = 0;
    let doneTripSum = 0;

    for (const c of enabledAll) {
      const shortName = c.khachFilter
        ? `${c.khachFilter}${c.filterField === 'khoTra' ? ' (Kho)' : ''}`
        : c.chuhang;
      const safeName = escapeHtml(shortName);
      const matchedRows = filterRowsForRule(rowsByChuhang.get(c.chuhang) || [], c);

      const rows = [];
      for (const row of matchedRows) {
        const tKey = getTripKey(c, row);
        if (claimedTrips.has(tKey)) continue;
        claimedTrips.add(tKey);
        rows.push(row);
      }

      if (!matchTarget(c)) continue;

      try {
        if (rows.length === 0) {
          emptyNames.push(`• ${safeName}`);
          continue;
        }

        let newlySent = 0;
        let updatedSent = 0;
        let alreadySent = 0;
        let missingInfo = 0;
        const missingConts = [];

        for (const row of rows) {
          const rKey = getRowKey(c, row);
          const driverSig = [row.bienSoXe, row.tenTaiXe, row.soDienThoai]
            .map((v) => String(v || '').trim())
            .join('|');
          const prev = sent[targetYmd][rKey];

          if (prev && typeof prev === 'number') {
            alreadySent++;
            continue;
          }
          if (prev && prev.sig === driverSig) {
            alreadySent++;
            continue;
          }
          if (!isRowComplete(row)) {
            missingInfo++;
            missingConts.push(String(row.soCont || '').trim() || String(row.khoTra || 'chưa rõ').trim());
            continue;
          }

          let prefix = '';
          if (prev && prev.sig !== driverSig) {
            await recallZaloMessage(c.zaloId, prev);
            prefix = '🔄 CẬP NHẬT THÔNG TIN TÀI XẾ:\n';
          }

          const text = prefix + formatRow(row);
          const r = await fetch(`${PUSH_URL}/send`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: AbortSignal.timeout(20000),
            body: JSON.stringify({ zaloId: c.zaloId, type: 1, text })
          });
          const j = await r.json();
          if (!j.ok) throw new Error(j.error || 'Push failed');

          sent[targetYmd][rKey] = {
            sig: driverSig,
            msgId: j.msgId ?? null,
            cliMsgId: j.cliMsgId ?? 0,
            updatedAt: Date.now()
          };
          saveSent(sent);

          if (prev) updatedSent++;
          else newlySent++;
          await new Promise((res) => setTimeout(res, cfg.delayMs || 1500));
        }

        const totalSentNow = alreadySent + newlySent + updatedSent;
        totalTripsAll += rows.length;
        totalSentAll += totalSentNow;
        pendingTotal += missingInfo;

        if (newlySent > 0 || updatedSent > 0) {
          const parts = [];
          if (newlySent > 0) parts.push(`<b>+${newlySent}</b> mới`);
          if (updatedSent > 0) parts.push(`🔄 <b>${updatedSent}</b> đổi tài xế`);
          changedBlocks.push(`• <b>${safeName}</b> — ${parts.join(' · ')} (<code>${totalSentNow}/${rows.length}</code>)`);
        }

        if (missingInfo > 0) {
          totalMissingTrips += missingInfo;
          const contBadges = missingConts.slice(0, 6).map((x) => `<code>${escapeHtml(x)}</code>`).join(', ');
          const extra = missingConts.length > 6 ? ` <i>(+${missingConts.length - 6})</i>` : '';
          missingBlocks.push(`• <b>${safeName}</b> — <code>${totalSentNow}/${rows.length}</code> (thiếu <b>${missingInfo}</b>)\n  └ ${contBadges}${extra}`);
        } else {
          doneTripSum += rows.length;
          doneBlocks.push(`• <b>${safeName}</b> — <code>${totalSentNow}/${rows.length}</code>`);
        }
      } catch (err) {
        pendingTotal++;
        errorBlocks.push(`• <b>${safeName}</b>: <code>${escapeHtml(err.message)}</code>`);
      }
    }

    const sections = [
      `📊 <i>Tổng: <b>${totalTripsAll}</b> chuyến · Đã gửi: <b>${totalSentAll}</b> · Thiếu TT: <b>${totalMissingTrips}</b></i>`
    ];
    if (missingBlocks.length) {
      sections.push(`⏳ <b>CÒN THIẾU THÔNG TIN (${missingBlocks.length} khách · ${totalMissingTrips} chuyến)</b>\n<blockquote>${missingBlocks.join('\n')}</blockquote>`);
    }
    if (changedBlocks.length) {
      sections.push(`📤 <b>VỪA GỬI / CẬP NHẬT LƯỢT NÀY</b>\n<blockquote>${changedBlocks.join('\n')}</blockquote>`);
    }
    if (doneBlocks.length) {
      sections.push(`✅ <b>ĐÃ GỬI ĐỦ (${doneBlocks.length} khách · ${doneTripSum} chuyến)</b>\n<blockquote expandable>${doneBlocks.join('\n')}</blockquote>`);
    }
    if (errorBlocks.length) {
      sections.push(`❌ <b>LỖI (${errorBlocks.length})</b>\n<blockquote>${errorBlocks.join('\n')}</blockquote>`);
    }
    if (emptyNames.length) {
      sections.push(`⚪ <b>KHÔNG CÓ CHUYẾN (${emptyNames.length} khách)</b>\n<blockquote expandable>${emptyNames.join('\n')}</blockquote>`);
    }

    return { text: sections.join('\n\n'), pendingTotal, targetYmd };
  } finally {
    isRunning = false;
  }
}

process.on('unhandledRejection', (err) => console.error('[vsv-bot] UnhandledRejection:', err));

let isXuatRunning = false;

function formatXuatRuleShortName(c) {
  if (!c.khachFilter) {
    return c.chuhang && c.chuhang !== 'ALL' ? c.chuhang : 'Tất cả';
  }
  const ownerTag = c.chuhang && c.chuhang !== 'ALL' ? `[${c.chuhang}] ` : '';
  return `${ownerTag}${c.khachFilter}${c.filterField === 'khoTra' ? ' (Kho)' : ''}`;
}

function buildXuatDaySection(dayYmd, dayStats, vnParts, isPreview = false) {
  const dayIcon = dayYmd === vnParts.todayYmd ? '📅' : dayYmd === vnParts.tomorrowYmd ? '📆' : '🗓';
  const dayLabel = dayYmd === vnParts.todayYmd ? 'HÔM NAY' : dayYmd === vnParts.tomorrowYmd ? 'NGÀY MAI' : 'NGÀY';
  const dmy = formatYmdToDmy(dayYmd);

  const statusBadge =
    dayStats.missing > 0 || dayStats.ready > 0
      ? ` · thiếu <b>${dayStats.missing + dayStats.ready}</b>`
      : dayStats.total > 0
        ? ' ✅'
        : '';

  const lines = [
    `${dayIcon} <b>${dayLabel} — ${dmy}</b> (<code>${dayStats.sent}/${dayStats.total}</code>${statusBadge})`
  ];

  const quoteLines = [];
  if (dayStats.changedLines.length) {
    quoteLines.push(`🆕 <b>Vừa gửi / cập nhật:</b>`);
    quoteLines.push(...dayStats.changedLines);
  }
  if (dayStats.pendingLines.length) {
    if (quoteLines.length) quoteLines.push('');
    const title = isPreview ? '⏳ <b>Chờ gửi / Thiếu ĐK:</b>' : '⏳ <b>Thiếu ĐK gửi:</b>';
    quoteLines.push(title);
    quoteLines.push(...dayStats.pendingLines);
  }
  if (dayStats.errorLines.length) {
    if (quoteLines.length) quoteLines.push('');
    quoteLines.push(`❌ <b>Lỗi:</b>`);
    quoteLines.push(...dayStats.errorLines);
  }

  if (quoteLines.length) {
    const tag = quoteLines.length > 10 ? 'blockquote expandable' : 'blockquote';
    lines.push(`<${tag}>${quoteLines.join('\n')}</${tag.split(' ')[0]}>`);
  }

  if (dayStats.doneChips.length) {
    lines.push(`✅ <i>Đủ (${dayStats.doneChips.length}): ${dayStats.doneChips.join(', ')}</i>`);
  }
  if (dayStats.emptyChips.length) {
    lines.push(`⚪ <i>0 chuyến (${dayStats.emptyChips.length}): ${dayStats.emptyChips.join(', ')}</i>`);
  }

  return lines.join('\n');
}

async function runXuatForCustomers(targetKey = null, forcedDates = null) {
  if (isXuatRunning) {
    return { text: '⏳ Luồng Hàng Xuất đang chạy, vui lòng đợi...', hasChanges: false, pendingTotal: -1 };
  }
  isXuatRunning = true;
  try {
    const cfg = loadConfig();
    const sent = loadSent();
    const vnParts = getVnNowParts();
    const { todayYmd, tomorrowYmd } = vnParts;
    const targetDates = Array.isArray(forcedDates) && forcedDates.length ? forcedDates : getDefaultXuatDates(cfg, vnParts);
    for (const d of targetDates) {
      if (!sent[d]) sent[d] = {};
    }

    const enabledAll = cfg.customers
      .filter((c) => c.enabled !== false && c.nhapXuat === 'X')
      .sort((a, b) => getRulePriority(a) - getRulePriority(b));

    const matchTarget = (c) => {
      if (!targetKey) return true;
      const kw = targetKey.toUpperCase();
      return c.chuhang.toUpperCase() === kw || String(c.khachFilter || '').toUpperCase().includes(kw);
    };

    if (!enabledAll.some(matchTarget)) {
      return { text: '⚠️ Chưa có cấu hình Hàng Xuất (X) nào.', hasChanges: false, pendingTotal: 0 };
    }

    const allXuatRows = await fetchXuatRows(targetDates, cfg.xuatLoaiCont || "20' + 40'VS");
    const dayStatsMap = new Map();
    for (const d of targetDates) {
      dayStatsMap.set(d, {
        total: 0,
        sent: 0,
        ready: 0,
        missing: 0,
        changedLines: [],
        pendingLines: [],
        doneChips: [],
        emptyChips: [],
        errorLines: []
      });
    }

    let pendingTotal = 0;
    let totalChanges = 0;
    let grandTotal = 0;
    let grandSent = 0;
    let grandMissing = 0;

    for (const d of targetDates) {
      const ds = dayStatsMap.get(d);
      const dayAllRows = allXuatRows.filter((r) => String(r.ngayTraHang || '').trim() === d);
      const claimedTrips = new Set();

      for (const c of enabledAll) {
        const safeName = escapeHtml(formatXuatRuleShortName(c));
        const matched = filterXuatRowsForRule(dayAllRows, c);
        const rows = [];
        for (const row of matched) {
          const tKey = getXuatTripKey(row);
          if (claimedTrips.has(tKey)) continue;
          claimedTrips.add(tKey);
          rows.push(row);
        }

        if (!matchTarget(c)) continue;

        try {
          if (rows.length === 0) {
            ds.emptyChips.push(safeName);
            continue;
          }

          let newlySent = 0;
          let updatedSent = 0;
          let recalledSent = 0;
          let alreadySent = 0;
          let missingInfo = 0;
          const missingItems = [];
          const updateNotes = [];

          for (const row of rows) {
            const rKey = `X|${c.zaloId}|${getXuatTripKey(row)}`;
            const driverSig = getXuatDriverSig(row);
            const prev = sent[d]?.[rKey];

            if (prev?.skipped) {
              alreadySent++;
              continue;
            }

            if (!isXuatRowComplete(row)) {
              const lbl = String(row.soCont || '').trim() || `PO:${row.idPo || '?'}`;
              if (prev) {
                const recallRes = await recallZaloMessage(c.zaloId, prev);
                delete sent[d][rKey];
                saveSent(sent);
                recalledSent++;
                if (recallRes.ok) {
                  updateNotes.push(`⏪ Thu hồi ${lbl} (thiếu ĐK)`);
                  await new Promise((res) => setTimeout(res, 500));
                } else {
                  updateNotes.push(`⚠️ ${lbl}: chưa thu hồi được trên Zalo, đưa về chờ đủ ĐK`);
                }
              }
              missingInfo++;
              missingItems.push(lbl);
              continue;
            }

            const changeLabels = prev ? buildXuatChangeLabels(prev, row) : [];
            if (prev && changeLabels.length === 0) {
              alreadySent++;
              continue;
            }

            let prefix = '';
            if (prev && changeLabels.length > 0) {
              await recallZaloMessage(c.zaloId, prev);
              const note = changeLabels.join(' / ');
              prefix = `🔄 ${note}:\n`;
              updateNotes.push(`${row.soCont || row.idPo}: ${note}`);
            }

            const text = prefix + formatXuatRow(row);
            const r = await fetch(`${PUSH_URL}/send`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              signal: AbortSignal.timeout(20000),
              body: JSON.stringify({ zaloId: c.zaloId, type: 1, text })
            });
            const j = await r.json();
            if (!j.ok) throw new Error(j.error || 'Push failed');

            if (!sent[d]) sent[d] = {};
            sent[d][rKey] = {
              sig: driverSig,
              fields: getXuatSnapshot(row),
              msgId: j.msgId ?? null,
              cliMsgId: j.cliMsgId ?? 0,
              updatedAt: Date.now()
            };
            saveSent(sent);

            if (prev) updatedSent++;
            else newlySent++;
            await new Promise((res) => setTimeout(res, cfg.delayMs || 1500));
          }

          const totalSentNow = alreadySent + newlySent + updatedSent;
          ds.total += rows.length;
          ds.sent += totalSentNow;
          ds.missing += missingInfo;
          grandTotal += rows.length;
          grandSent += totalSentNow;
          grandMissing += missingInfo;
          totalChanges += newlySent + updatedSent + recalledSent;
          pendingTotal += missingInfo;

          if (newlySent > 0 || updatedSent > 0 || recalledSent > 0) {
            const parts = [];
            if (newlySent > 0) parts.push(`<b>+${newlySent}</b> mới`);
            if (updatedSent > 0) parts.push(`🔄 <b>${updatedSent}</b> cập nhật`);
            if (recalledSent > 0) parts.push(`⏪ <b>${recalledSent}</b> thu hồi`);
            let line = `• <b>${safeName}</b> — ${parts.join(' · ')} (<code>${totalSentNow}/${rows.length}</code>)`;
            if (updateNotes.length) {
              line += `\n  └ <i>${escapeHtml(updateNotes.slice(0, 4).join('; '))}</i>`;
            }
            ds.changedLines.push(line);
          }

          if (missingInfo > 0) {
            const maxShow = 4;
            const badges = missingItems.slice(0, maxShow).map((x) => `<code>${escapeHtml(x)}</code>`).join(', ');
            const extra = missingItems.length > maxShow ? ` <i>(+${missingItems.length - maxShow})</i>` : '';
            ds.pendingLines.push(`• <b>${safeName}</b> — <code>${totalSentNow}/${rows.length}</code> (thiếu <b>${missingInfo}</b>)\n  └ ${badges}${extra}`);
          } else {
            ds.doneChips.push(`${safeName} (<code>${totalSentNow}/${rows.length}</code>)`);
          }
        } catch (err) {
          pendingTotal++;
          ds.errorLines.push(`• <b>${safeName}</b>: <code>${escapeHtml(err.message)}</code>`);
        }
      }
    }

    const header =
      `📤 <b>HÀNG XUẤT · Cont ${escapeHtml(cfg.xuatLoaiCont || "20' + 40'VS")}</b>\n` +
      `<i>Tổng: <b>${grandSent}/${grandTotal}</b> đã gửi · Còn thiếu: <b>${grandMissing}</b></i>`;

    const daySections = targetDates.map((d) => buildXuatDaySection(d, dayStatsMap.get(d), vnParts, false));
    return {
      text: [header, ...daySections].join('\n\n'),
      hasChanges: totalChanges > 0,
      pendingTotal
    };
  } finally {
    isXuatRunning = false;
  }
}

const bot = new Telegraf(BOT_TOKEN);
bot.catch((err) => console.error('[vsv-bot] Telegraf error:', err));

// Cho phep go lenh bang chu HOA (/MENU, /PREVIEW, /RUN...)
bot.use((ctx, next) => {
  if (ctx.message && typeof ctx.message.text === 'string' && ctx.message.text.startsWith('/')) {
    ctx.message.text = ctx.message.text.replace(/^\/([A-Za-z0-9_]+)/, (_, cmd) => `/${cmd.toLowerCase()}`);
  }
  return next();
});

bot.use((ctx, next) => {
  const uid = String(ctx.from?.id || '');
  if (ADMIN_IDS.size > 0 && !ADMIN_IDS.has(uid)) {
    return ctx.reply(`⛔ Bạn không có quyền dùng bot này (ID của bạn: ${uid}).`);
  }
  return next();
});

bot.start((ctx) =>
  ctx.reply(
    '🤖 Bot Kế Hoạch VSV (Nhập + Xuất) → Zalo\n\n' +
      '• /menu - Mở bảng điều khiển nhanh\n' +
      '• /groups - Xem danh sách nhóm Zalo\n' +
      '• /preview [homnay|ngaymai|ngaymot] - Xem trước Hàng Nhập (N)\n' +
      '• /run [homnay|ngaymai|ngaymot] [tên] - Gửi Hàng Nhập (N)\n' +
      '• /previewx - Xem trước Hàng Xuất (X · 20\' · Nay+Mai)\n' +
      '• /runx [homnay|ngaymai|tên] - Quét & gửi Hàng Xuất (X)\n' +
      '• /recallx [30p|2h|homnay|ngaymai] - Thu hồi tin Xuất đã gửi\n' +
      '• /list - Xem toàn bộ cấu hình Nhập & Xuất\n' +
      '• /settime <HH:MM> - Đổi giờ gửi Hàng Nhập'
  )
);

registerDashboardActions(bot, {
  loadConfig,
  saveConfig,
  loadSent,
  getVnNowParts,
  getDefaultXuatDates,
  runForCustomers,
  runXuatForCustomers,
  recallExportBatch,
  pushUrl: PUSH_URL
});

bot.command('groups', async (ctx) => {
  try {
    const res = await fetch(`${PUSH_URL}/groups`);
    const data = await res.json();
    if (!data.ok) throw new Error(data.error);
    if (!data.groups.length) return ctx.reply('Chưa tìm thấy nhóm Zalo nào.');
    const lines = data.groups.map((g, i) => `${i + 1}. ${g.name}\n   ID: ${g.zaloId}`);
    for (let i = 0; i < lines.length; i += 25) {
      await ctx.reply(lines.slice(i, i + 25).join('\n\n'));
    }
  } catch (err) {
    ctx.reply(`❌ Lỗi lấy nhóm Zalo: ${err.message}`);
  }
});

async function listFieldCounts(ctx, fieldName, titleLabel) {
  const args = ctx.message.text.trim().split(/\s+/).slice(1);
  const p0 = parseDateArg(args[0]);
  let chuhang = 'VSV';
  let targetYmd = getVnNowParts().tomorrowYmd;
  if (p0.consumed) {
    targetYmd = p0.dateYmd;
    if (args[1]) chuhang = args[1].toUpperCase();
  } else {
    if (args[0]) chuhang = args[0].toUpperCase();
    const p1 = parseDateArg(args[1]);
    if (p1.consumed) targetYmd = p1.dateYmd;
  }
  try {
    const rows = await fetchRowsByDate(chuhang, targetYmd);
    const counts = new Map();
    for (const r of rows) {
      const k = r[fieldName] || '(Trống)';
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    if (!counts.size) return ctx.reply(`Không có chuyến Nhập (N) nào cho ${chuhang} ngày ${targetYmd}.`);
    const lines = [...counts.entries()].map(([k, n], i) => `${i + 1}. ${k} (${n} chuyến)`);
    ctx.reply(`📋 ${titleLabel} ${chuhang} ngày ${targetYmd} (chỉ Hàng Nhập):\n\n${lines.join('\n')}`);
  } catch (err) {
    ctx.reply(`❌ Lỗi: ${err.message}`);
  }
}

bot.command('khach', (ctx) => listFieldCounts(ctx, 'khachHang', 'Khách hàng'));
bot.command('kho', (ctx) => listFieldCounts(ctx, 'khoTra', 'Kho trả'));

async function handleAddRule(ctx, filterField) {
  const parts = ctx.message.text.trim().split(/\s+/);
  const minArgs = filterField === 'khoTra' ? 4 : 3;
  if (parts.length < minArgs) {
    return ctx.reply(
      filterField === 'khoTra'
        ? 'Cú pháp: /addkho <chuhang> <zaloId> <từ_khóa_kho>\nVí dụ: /addkho VSV 3708084055492340286 Cty Sơn Kenny'
        : 'Cú pháp:\n• Gửi hết: /add VSV <zaloId>\n• Lọc theo khách: /add VSV <zaloId> <từ_khóa_khách>'
    );
  }
  const chuhang = parts[1].toUpperCase();
  const zaloId = parts[2];
  const khachFilter = parts.slice(3).join(' ').trim();

  let zaloName = zaloId;
  try {
    const res = await fetch(`${PUSH_URL}/groups`);
    const data = await res.json();
    const found = (data.groups || []).find((g) => g.zaloId === zaloId);
    if (found) zaloName = found.name;
  } catch {}

  const cfg = loadConfig();
  const idx = cfg.customers.findIndex(
    (c) =>
      c.chuhang.toUpperCase() === chuhang &&
      c.zaloId === zaloId &&
      (c.filterField || 'khachHang') === filterField &&
      (c.khachFilter || '').toLowerCase() === khachFilter.toLowerCase()
  );
  const item = {
    chuhang,
    zaloId,
    zaloName,
    khachFilter,
    ...(filterField === 'khoTra' ? { filterField: 'khoTra' } : {}),
    enabled: true
  };
  if (idx >= 0) cfg.customers[idx] = item;
  else cfg.customers.push(item);
  saveConfig(cfg);

  const label =
    filterField === 'khoTra'
      ? `${chuhang} [Kho: ${khachFilter}]`
      : khachFilter
        ? `${chuhang} [Khách: ${khachFilter}]`
        : `${chuhang} [Tất cả]`;
  ctx.reply(`✅ Đã lưu: ${label} → ${zaloName} (${zaloId})`);
}

bot.command('add', (ctx) => handleAddRule(ctx, 'khachHang'));
bot.command('addkho', (ctx) => handleAddRule(ctx, 'khoTra'));

bot.command('remove', (ctx) => {
  const parts = ctx.message.text.trim().split(/\s+/);
  const cfg = loadConfig();
  const arg = parts[1];
  if (!arg) return ctx.reply('Cú pháp: /remove <STT trong /list> hoặc /remove <chuhang>');
  const num = Number(arg);
  if (Number.isInteger(num) && num >= 1 && num <= cfg.customers.length) {
    const removed = cfg.customers.splice(num - 1, 1)[0];
    saveConfig(cfg);
    return ctx.reply(`🗑 Đã xóa #${num}: ${removed.chuhang} ${removed.khachFilter || ''}`);
  }
  const before = cfg.customers.length;
  cfg.customers = cfg.customers.filter((c) => c.chuhang.toUpperCase() !== arg.toUpperCase());
  saveConfig(cfg);
  ctx.reply(`🗑 Đã xóa ${before - cfg.customers.length} mục của ${arg.toUpperCase()}`);
});

bot.command('list', (ctx) => {
  const cfg = loadConfig();
  let retryInfo = 'Không có lượt chờ bổ sung';
  if (cfg.nextCheckAt && cfg.activeTargetDate) {
    const vnTime = new Intl.DateTimeFormat('vi-VN', {
      timeZone: 'Asia/Ho_Chi_Minh',
      hour: '2-digit',
      minute: '2-digit'
    }).format(new Date(cfg.nextCheckAt));
    retryInfo = `Đang theo dõi ngày ${cfg.activeTargetDate} · check lại lúc ${vnTime}`;
  }
  if (!cfg.customers.length) {
    return ctx.reply(`⏰ Giờ chạy: ${cfg.schedule} (VN)\n🔄 ${retryInfo}\nChưa có cấu hình.`);
  }
  const lines = cfg.customers.map((c, i) => {
    const state = c.enabled === false ? ' [TẮT]' : '';
    const nx = c.nhapXuat === 'X' ? '[XUẤT]' : '[NHẬP]';
    const tag =
      c.filterField === 'khoTra'
        ? `[Kho: ${c.khachFilter}]`
        : c.khachFilter
          ? `[Khách: ${c.khachFilter}]`
          : '[Tất cả]';
    return `${i + 1}. ${nx} ${c.chuhang} ${tag}${state} → ${c.zaloName || c.zaloId} (${c.zaloId})`;
  });
  const xuatStatus = cfg.xuatEnabled !== false ? `BẬT (5p/lần · Cont ${cfg.xuatLoaiCont || "20'"})` : 'TẮT';
  ctx.reply(`⏰ Nhập (N): ${cfg.schedule} (VN) | ${retryInfo}\n📤 Xuất (X): ${xuatStatus}\n\n${lines.join('\n')}`);
});

bot.command('preview', async (ctx) => {
  const args = ctx.message.text.trim().split(/\s+/).slice(1);
  const { dateYmd } = parseDateArg(args[0]);
  const targetYmd = dateYmd || getVnNowParts().tomorrowYmd;
  const cfg = loadConfig();
  const sent = loadSent();
  const enabledAll = cfg.customers
    .filter((c) => c.enabled !== false && (c.nhapXuat || 'N') === 'N')
    .sort((a, b) => getRulePriority(a) - getRulePriority(b));
  if (!enabledAll.length) return ctx.reply('Chưa có cấu hình nào. Dùng /khach VSV để xem danh sách khách.');

  const rowsByChuhang = new Map();
  for (const ch of [...new Set(enabledAll.map((c) => c.chuhang))]) {
    rowsByChuhang.set(ch, await fetchRowsByDate(ch, targetYmd));
  }

  const claimedTrips = new Set();
  const pendingBlocks = [];
  const doneBlocks = [];
  const emptyNames = [];
  const errorBlocks = [];
  let totalTrips = 0;
  let totalSent = 0;
  let totalReady = 0;
  let totalMissing = 0;
  let doneTripSum = 0;

  for (const c of enabledAll) {
    const shortName = c.khachFilter
      ? `${c.khachFilter}${c.filterField === 'khoTra' ? ' (Kho)' : ''}`
      : c.chuhang;
    const safeName = escapeHtml(shortName);
    try {
      const matched = filterRowsForRule(rowsByChuhang.get(c.chuhang) || [], c);
      const rows = [];
      for (const r of matched) {
        const tKey = getTripKey(c, r);
        if (claimedTrips.has(tKey)) continue;
        claimedTrips.add(tKey);
        rows.push(r);
      }
      if (rows.length === 0) {
        emptyNames.push(`• ${safeName}`);
        continue;
      }
      let daGui = 0;
      let sanSang = 0;
      let thieu = 0;
      const missingConts = [];
      for (const r of rows) {
        if (sent[targetYmd]?.[getRowKey(c, r)]) daGui++;
        else if (isRowComplete(r)) sanSang++;
        else {
          thieu++;
          missingConts.push(String(r.soCont || '').trim() || String(r.khoTra || 'chưa rõ').trim());
        }
      }
      totalTrips += rows.length;
      totalSent += daGui;
      totalReady += sanSang;
      totalMissing += thieu;

      if (sanSang > 0 || thieu > 0) {
        const badges = [];
        if (sanSang > 0) badges.push(`sẵn sàng <b>${sanSang}</b>`);
        if (thieu > 0) badges.push(`thiếu <b>${thieu}</b>`);
        let line = `• <b>${safeName}</b> — <code>${daGui}/${rows.length}</code> (${badges.join(' · ')})`;
        if (missingConts.length) {
          const contBadges = missingConts.slice(0, 6).map((x) => `<code>${escapeHtml(x)}</code>`).join(', ');
          const extra = missingConts.length > 6 ? ` <i>(+${missingConts.length - 6})</i>` : '';
          line += `\n  └ ${contBadges}${extra}`;
        }
        pendingBlocks.push(line);
      } else {
        doneTripSum += rows.length;
        doneBlocks.push(`• <b>${safeName}</b> — <code>${daGui}/${rows.length}</code>`);
      }
    } catch (err) {
      errorBlocks.push(`• <b>${safeName}</b>: <code>${escapeHtml(err.message)}</code>`);
    }
  }

  const sections = [
    `📋 <b>XEM TRƯỚC KẾ HOẠCH (${targetYmd})</b>\n<i>Tổng: <b>${totalTrips}</b> chuyến · Đã gửi: <b>${totalSent}</b> · Sẵn sàng: <b>${totalReady}</b> · Thiếu TT: <b>${totalMissing}</b></i>`
  ];
  if (pendingBlocks.length) {
    sections.push(`⏳ <b>CHƯA GỬI / THIẾU THÔNG TIN (${pendingBlocks.length} khách)</b>\n<blockquote>${pendingBlocks.join('\n')}</blockquote>`);
  }
  if (doneBlocks.length) {
    sections.push(`✅ <b>ĐÃ GỬI ĐỦ (${doneBlocks.length} khách · ${doneTripSum} chuyến)</b>\n<blockquote expandable>${doneBlocks.join('\n')}</blockquote>`);
  }
  if (errorBlocks.length) {
    sections.push(`❌ <b>LỖI (${errorBlocks.length})</b>\n<blockquote>${errorBlocks.join('\n')}</blockquote>`);
  }
  if (emptyNames.length) {
    sections.push(`⚪ <b>KHÔNG CÓ CHUYẾN (${emptyNames.length} khách)</b>\n<blockquote expandable>${emptyNames.join('\n')}</blockquote>`);
  }
  ctx.reply(sections.join('\n\n'), { parse_mode: 'HTML' });
});

bot.command('run', async (ctx) => {
  const args = ctx.message.text.trim().split(/\s+/).slice(1);
  const { dateYmd, consumed } = parseDateArg(args[0]);
  const targetYmd = dateYmd || getVnNowParts().tomorrowYmd;
  const targetKey = (consumed ? args.slice(1) : args).join(' ').trim() || null;
  await ctx.reply(`⏳ Đang kiểm tra chuyến Nhập (N) ngày <code>${targetYmd}</code>...`, { parse_mode: 'HTML' });
  const res = await runForCustomers(targetKey, targetYmd);
  ctx.reply(`📦 <b>KẾT QUẢ GỬI (${res.targetYmd || targetYmd})</b>\n\n${res.text}`, { parse_mode: 'HTML' });
});

bot.command('previewx', async (ctx) => {
  const args = ctx.message.text.trim().split(/\s+/).slice(1);
  const { dateYmd } = parseDateArg(args[0]);
  const vnParts = getVnNowParts();
  const cfg = loadConfig();
  const targetDates = dateYmd ? [dateYmd] : getDefaultXuatDates(cfg, vnParts);
  const sent = loadSent();
  const enabledAll = cfg.customers
    .filter((c) => c.enabled !== false && c.nhapXuat === 'X')
    .sort((a, b) => getRulePriority(a) - getRulePriority(b));
  if (!enabledAll.length) {
    return ctx.reply('Chưa có cấu hình Hàng Xuất (X) nào. Mở /menu → ➕ Xuất: Thêm Kho/Khách để thêm.');
  }

  try {
    const allXuatRows = await fetchXuatRows(targetDates, cfg.xuatLoaiCont || "20' + 40'VS");
    let grandTotal = 0;
    let grandSent = 0;
    let grandReady = 0;
    let grandMissing = 0;
    const daySections = [];

    for (const d of targetDates) {
      const ds = {
        total: 0,
        sent: 0,
        ready: 0,
        missing: 0,
        changedLines: [],
        pendingLines: [],
        doneChips: [],
        emptyChips: [],
        errorLines: []
      };
      const dayAllRows = allXuatRows.filter((r) => String(r.ngayTraHang || '').trim() === d);
      const claimedTrips = new Set();

      for (const c of enabledAll) {
        const safeName = escapeHtml(formatXuatRuleShortName(c));
        const matched = filterXuatRowsForRule(dayAllRows, c);
        const rows = [];
        for (const r of matched) {
          const tKey = getXuatTripKey(r);
          if (claimedTrips.has(tKey)) continue;
          claimedTrips.add(tKey);
          rows.push(r);
        }
        if (!rows.length) {
          ds.emptyChips.push(safeName);
          continue;
        }

        let daGui = 0, sanSang = 0, thieu = 0;
        const missingItems = [];
        for (const r of rows) {
          const rKey = `X|${c.zaloId}|${getXuatTripKey(r)}`;
          const prev = sent[d]?.[rKey];
          const wasSent = Boolean(prev);
          if (prev?.skipped || (wasSent && isXuatRowComplete(r))) daGui++;
          else if (isXuatRowComplete(r)) sanSang++;
          else {
            thieu++;
            const lbl = String(r.soCont || '').trim() || `PO:${r.idPo || '?'}`;
            missingItems.push(wasSent ? `${lbl} (thu hồi)` : lbl);
          }
        }
        ds.total += rows.length;
        ds.sent += daGui;
        ds.ready += sanSang;
        ds.missing += thieu;
        grandTotal += rows.length;
        grandSent += daGui;
        grandReady += sanSang;
        grandMissing += thieu;

        if (sanSang > 0 || thieu > 0) {
          const badges = [];
          if (sanSang > 0) badges.push(`sẵn sàng <b>${sanSang}</b>`);
          if (thieu > 0) badges.push(`thiếu <b>${thieu}</b>`);
          let line = `• <b>${safeName}</b> — <code>${daGui}/${rows.length}</code> (${badges.join(' · ')})`;
          if (missingItems.length) {
            const maxShow = 4;
            const contBadges = missingItems.slice(0, maxShow).map((x) => `<code>${escapeHtml(x)}</code>`).join(', ');
            const extra = missingItems.length > maxShow ? ` <i>(+${missingItems.length - maxShow})</i>` : '';
            line += `\n  └ ${contBadges}${extra}`;
          }
          ds.pendingLines.push(line);
        } else {
          ds.doneChips.push(`${safeName} (<code>${daGui}/${rows.length}</code>)`);
        }
      }
      daySections.push(buildXuatDaySection(d, ds, vnParts, true));
    }

    const header =
      `📤 <b>XEM TRƯỚC HÀNG XUẤT · Cont ${escapeHtml(cfg.xuatLoaiCont || "20' + 40'VS")}</b>\n` +
      `<i>Tổng: <b>${grandTotal}</b> · Đã gửi: <b>${grandSent}</b> · Sẵn sàng: <b>${grandReady}</b> · Thiếu ĐK: <b>${grandMissing}</b></i>`;

    ctx.reply([header, ...daySections].join('\n\n'), { parse_mode: 'HTML' });
  } catch (err) {
    ctx.reply(`❌ Lỗi xem trước Hàng Xuất: ${err.message}`);
  }
});

bot.command('runx', async (ctx) => {
  const args = ctx.message.text.trim().split(/\s+/).slice(1);
  const { dateYmd, consumed } = parseDateArg(args[0]);
  const vnParts = getVnNowParts();
  const targetDates = dateYmd ? [dateYmd] : getDefaultXuatDates(loadConfig(), vnParts);
  const targetKey = (consumed ? args.slice(1) : args).join(' ').trim() || null;
  await ctx.reply(`⏳ Đang quét Hàng Xuất (X · Cont 20') ngày <code>${targetDates.join(' & ')}</code>...`, { parse_mode: 'HTML' });
  const res = await runXuatForCustomers(targetKey, targetDates);
  await ctx.reply(res.text, { parse_mode: 'HTML' });
  const cfg = loadConfig();
  if (res.hasChanges && cfg.xuatReportChatId && String(ctx.chat?.id) !== String(cfg.xuatReportChatId)) {
    await notifyXuat(`📤 <b>CẬP NHẬT HÀNG XUẤT</b>\n\n${res.text}`);
  }
});

bot.command('setxuatgroup', async (ctx) => {
  const arg = ctx.message.text.trim().split(/\s+/)[1];
  const cfg = loadConfig();
  if (arg && arg.toLowerCase() === 'off') {
    cfg.xuatReportChatId = '';
    cfg.xuatReportThreadId = 0;
    cfg.xuatReportChatTitle = '';
    saveConfig(cfg);
    return ctx.reply('✅ Đã tắt gửi báo cáo Hàng Xuất sang nhóm riêng (sẽ gửi về chat riêng Admin).');
  }
  if (arg && /^-?\d+$/.test(arg)) {
    cfg.xuatReportChatId = arg;
    cfg.xuatReportThreadId = 0;
    cfg.xuatReportChatTitle = arg;
    saveConfig(cfg);
    return ctx.reply(`✅ Đã đặt nhóm nhận báo cáo Hàng Xuất: <code>${arg}</code>`, { parse_mode: 'HTML' });
  }
  if (ctx.chat?.type === 'private') {
    return ctx.reply(
      'ℹ️ Hãy thêm Bot vào nhóm Telegram muốn nhận báo cáo Hàng Xuất, rồi gõ <code>/setxuatgroup</code> ngay trong nhóm (hoặc trong Topic) đó!\n\nHoặc gõ: <code>/setxuatgroup -100xxxxxxxxxx</code>\nTắt: <code>/setxuatgroup off</code>',
      { parse_mode: 'HTML' }
    );
  }
  cfg.xuatReportChatId = String(ctx.chat.id);
  cfg.xuatReportThreadId = ctx.message.message_thread_id || 0;
  cfg.xuatReportChatTitle = ctx.chat.title || String(ctx.chat.id);
  saveConfig(cfg);
  const topicNote = cfg.xuatReportThreadId ? ` (Topic ID: <code>${cfg.xuatReportThreadId}</code>)` : '';
  ctx.reply(
    `✅ Đã đặt nhóm này làm nơi nhận báo cáo Hàng Xuất:\n• Nhóm: <b>${escapeHtml(cfg.xuatReportChatTitle)}</b> (<code>${cfg.xuatReportChatId}</code>)${topicNote}`,
    { parse_mode: 'HTML' }
  );
});

bot.command('settime', (ctx) => {
  const parts = ctx.message.text.trim().split(/\s+/);
  if (!/^\d{2}:\d{2}$/.test(parts[1] || '')) return ctx.reply('Cú pháp: /settime 18:00');
  const cfg = loadConfig();
  cfg.schedule = parts[1];
  saveConfig(cfg);
  ctx.reply(`✅ Đã đổi giờ gửi tự động thành ${cfg.schedule} (giờ VN)`);
});

async function sendHtmlSafe(chatId, msg, extra = {}) {
  const safeMsg = msg.length > 4000 ? msg.slice(0, 3980) + '\n... (rút gọn)' : msg;
  try {
    await bot.telegram.sendMessage(chatId, safeMsg, { parse_mode: 'HTML', ...extra });
  } catch (err) {
    console.error(`[vsv-bot] sendHtmlSafe(${chatId}) failed:`, err?.message || err);
    await bot.telegram.sendMessage(chatId, safeMsg.replace(/<[^>]+>/g, ''), extra).catch(() => {});
  }
}

async function notifyAdmins(msg) {
  for (const adminId of ADMIN_IDS) {
    await sendHtmlSafe(adminId, msg);
  }
}

async function notifyXuat(msg) {
  const cfg = loadConfig();
  if (cfg.xuatReportChatId) {
    const extra = cfg.xuatReportThreadId ? { message_thread_id: cfg.xuatReportThreadId } : {};
    await sendHtmlSafe(cfg.xuatReportChatId, msg, extra);
    return;
  }
  await notifyAdmins(msg);
}

setInterval(async () => {
  try {
    const cfg = loadConfig();
    const { todayYmd, tomorrowYmd, hm } = getVnNowParts();
    const now = Date.now();

    if (hm === cfg.schedule && cfg.lastRunDate !== todayYmd) {
      console.log(`[vsv-bot] Running daily schedule ${cfg.schedule} for ${tomorrowYmd}`);
      cfg.lastRunDate = todayYmd;
      cfg.activeTargetDate = tomorrowYmd;
      cfg.nextCheckAt = 0;
      saveConfig(cfg);

      const res = await runForCustomers(null, tomorrowYmd);
      const freshCfg = loadConfig();
      if (res.pendingTotal > 0 || res.pendingTotal === -1) {
        freshCfg.nextCheckAt = Date.now() + RETRY_INTERVAL_MS;
        saveConfig(freshCfg);
        notifyAdmins(
          `🕗 <b>BÁO CÁO ${cfg.schedule} (${tomorrowYmd})</b>\n\n${res.text}\n\n⏳ Còn <b>${Math.max(0, res.pendingTotal)}</b> chuyến thiếu thông tin → tự kiểm tra lại sau <b>15 phút</b>.`
        );
      } else {
        freshCfg.nextCheckAt = 0;
        freshCfg.activeTargetDate = '';
        saveConfig(freshCfg);
        notifyAdmins(
          `🕗 <b>BÁO CÁO ${cfg.schedule} (${tomorrowYmd})</b>\n\n${res.text}\n\n🎉 <b>Đã gửi đủ toàn bộ các chuyến cho tất cả khách hàng!</b>`
        );
      }
      return;
    }

    if (cfg.nextCheckAt > 0 && now >= cfg.nextCheckAt && cfg.activeTargetDate) {
      const targetYmd = cfg.activeTargetDate;
      console.log(`[vsv-bot] Running 15m retry check for ${targetYmd}`);
      const res = await runForCustomers(null, targetYmd);
      const freshCfg = loadConfig();
      if (res.pendingTotal === -1) {
        freshCfg.nextCheckAt = Date.now() + 60 * 1000;
        saveConfig(freshCfg);
        return;
      }
      if (res.pendingTotal > 0) {
        freshCfg.nextCheckAt = Date.now() + RETRY_INTERVAL_MS;
        saveConfig(freshCfg);
        notifyAdmins(
          `🔄 <b>KIỂM TRA BỔ SUNG (${targetYmd})</b>\n\n${res.text}\n\n⏳ Vẫn còn <b>${res.pendingTotal}</b> chuyến thiếu thông tin → kiểm tra lại sau <b>15 phút</b>.`
        );
      } else if (res.pendingTotal === 0) {
        freshCfg.nextCheckAt = 0;
        freshCfg.activeTargetDate = '';
        saveConfig(freshCfg);
        notifyAdmins(
          `🔄 <b>KIỂM TRA BỔ SUNG (${targetYmd})</b>\n\n${res.text}\n\n🎉 <b>Đã gửi đủ toàn bộ các chuyến cho tất cả khách hàng!</b>`
        );
      }
    }

    // Luong Hang Xuat (X): quet ngam moi 5 phut cho Ca Hom Nay + Ngay Mai
    const latestCfg = loadConfig();
    const hasXuatRules = latestCfg.customers.some((c) => c.enabled !== false && c.nhapXuat === 'X');
    if (latestCfg.xuatEnabled !== false && hasXuatRules && now >= (latestCfg.xuatNextCheckAt || 0)) {
      latestCfg.xuatNextCheckAt = Date.now() + XUAT_INTERVAL_MS;
      saveConfig(latestCfg);

      const scanDates = getDefaultXuatDates(latestCfg, { todayYmd, tomorrowYmd });
      console.log(`[vsv-bot] Running 5m Export (X) scan for ${scanDates.join(' & ')}`);
      const xRes = await runXuatForCustomers(null, scanDates);
      if (xRes.hasChanges) {
        notifyXuat(`📤 <b>CẬP NHẬT HÀNG XUẤT (Tự động 5p)</b>\n\n${xRes.text}`);
      }
    }
  } catch (err) {
    console.error('[vsv-bot] Scheduler error:', err);
    try {
      const cfg = loadConfig();
      if (cfg.activeTargetDate) {
        cfg.nextCheckAt = Date.now() + 5 * 60 * 1000;
        saveConfig(cfg);
      }
    } catch {}
  }
}, 20000);

bot.launch();
console.log('vsv-bot started!');
