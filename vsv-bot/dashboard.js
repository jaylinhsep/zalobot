import { Markup } from 'telegraf';
import {
  getDriversCount,
  listDrivers,
  upsertManualDriver,
  removeDriverProfile
} from './drivers.js';

const PAGE_SIZE = 8;
const MGR_PAGE_SIZE = 8;
const DRV_PAGE_SIZE = 10;
const XUAT_API_URL = 'https://huuhoanet.jaywoodstore.workers.dev/?refresh=1';
const XUAT_40_START_DATE = '2026-12-12';
const wizardState = new Map();
const dateWizardState = new Map();
const driverWizardState = new Map();

function shortDm(ymd) {
  const p = String(ymd || '').split('-');
  return p.length === 3 ? `${p[2]}/${p[1]}` : String(ymd || '');
}

export function getXuatFilters(cfg) {
  const f = cfg?.xuatFilters;
  const normRule = (val, defEnabled, defFrom = '') => {
    if (val && typeof val === 'object') {
      return {
        enabled: val.enabled !== false,
        from: String(val.from || '').trim(),
        to: String(val.to || '').trim()
      };
    }
    if (typeof val === 'boolean') {
      return { enabled: val, from: defFrom, to: '' };
    }
    return { enabled: defEnabled, from: defFrom, to: '' };
  };
  if (f && typeof f === 'object') {
    return {
      vendor20: normRule(f.vendor20, true, ''),
      vietsun20: normRule(f.vietsun20, true, ''),
      vendor40: normRule(f.vendor40, false, XUAT_40_START_DATE),
      vietsun40: normRule(f.vietsun40, true, XUAT_40_START_DATE)
    };
  }
  const legacy = String(cfg?.xuatLoaiCont || "20' + 40'VS").toUpperCase();
  if (legacy === 'ALL') {
    return {
      vendor20: { enabled: true, from: '', to: '' },
      vietsun20: { enabled: true, from: '', to: '' },
      vendor40: { enabled: true, from: XUAT_40_START_DATE, to: '' },
      vietsun40: { enabled: true, from: XUAT_40_START_DATE, to: '' }
    };
  }
  return {
    vendor20: { enabled: true, from: '', to: '' },
    vietsun20: { enabled: true, from: '', to: '' },
    vendor40: { enabled: false, from: XUAT_40_START_DATE, to: '' },
    vietsun40: { enabled: legacy.includes('40'), from: XUAT_40_START_DATE, to: '' }
  };
}

export function matchXuatFilters(r, cfg) {
  const filters = getXuatFilters(cfg);
  const lc = String(r.loaiCont || '').trim().toUpperCase();
  const ngay = String(r.ngayTraHang || '').trim();
  const isVietsun = String(r.donViVc || '').trim().toUpperCase() === 'VIETSUN';
  let rule = null;
  if (lc.includes('20')) {
    rule = isVietsun ? filters.vietsun20 : filters.vendor20;
  } else if (lc.includes('40')) {
    rule = isVietsun ? filters.vietsun40 : filters.vendor40;
  }
  if (!rule?.enabled) return false;
  if (rule.from && (!ngay || ngay < rule.from)) return false;
  if (rule.to && (!ngay || ngay > rule.to)) return false;
  return true;
}

export function formatXuatFilterSummary(cfg) {
  const f = getXuatFilters(cfg);
  const items = [
    ["Vendor 20'", f.vendor20],
    ["VS 20'", f.vietsun20],
    ["Vendor 40'", f.vendor40],
    ["VS 40'", f.vietsun40]
  ];
  const on = [];
  for (const [label, rule] of items) {
    if (!rule.enabled) continue;
    if (rule.from && rule.to) on.push(`${label} (${shortDm(rule.from)}→${shortDm(rule.to)})`);
    else if (rule.from) on.push(`${label} (≥${shortDm(rule.from)})`);
    else if (rule.to) on.push(`${label} (≤${shortDm(rule.to)})`);
    else on.push(label);
  }
  return on.length ? on.join(' · ') : 'Đang tắt tất cả';
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

async function fetchFieldOptions(chuhang, fieldName, targetDates) {
  const dateSet = new Set(Array.isArray(targetDates) ? targetDates : [targetDates]);
  const url = `https://track.jaywoodstore.workers.dev/?chuhang=${encodeURIComponent(chuhang)}&refresh=1`;
  const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (!data.ok) throw new Error(data.error || 'API error');

  const counts = new Map();
  for (const r of data.rows || []) {
    if (!dateSet.has(String(r.ngayTraHang || '').trim())) continue;
    if (String(r.nhapXuat || '').trim().toUpperCase() !== 'N') continue;
    const val = String(r[fieldName] || '').trim();
    if (!val) continue;
    counts.set(val, (counts.get(val) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => a[0].localeCompare(b[0], 'vi'))
    .map(([name, count]) => ({ name, count, chuhang }));
}

async function fetchXuatFieldOptions(fieldName, targetDates, cfg) {
  const dateSet = new Set(Array.isArray(targetDates) ? targetDates : [targetDates]);
  const res = await fetch(XUAT_API_URL, { cache: 'no-store', signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (!data.ok) throw new Error(data.error || 'API error');

  const counts = new Map();
  for (const r of data.rows || []) {
    if (!dateSet.has(String(r.ngayTraHang || '').trim())) continue;
    if (String(r.nhapXuat || '').trim().toUpperCase() !== 'X') continue;
    if (!matchXuatFilters(r, cfg)) continue;

    const owner = String(r.chuHang || 'ALL').trim().toUpperCase();
    const val = String(r[fieldName] || '').trim();
    if (!val) continue;
    const key = `${owner}::${val}`;
    const prev = counts.get(key) || { name: val, chuhang: owner, count: 0 };
    prev.count++;
    counts.set(key, prev);
  }
  return [...counts.values()].sort((a, b) =>
    `${a.chuhang} ${a.name}`.localeCompare(`${b.chuhang} ${b.name}`, 'vi')
  );
}

async function fetchXuatOwnerOptions(targetDates, cfg) {
  const dateSet = new Set(Array.isArray(targetDates) ? targetDates : [targetDates]);
  const res = await fetch(XUAT_API_URL, { cache: 'no-store', signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (!data.ok) throw new Error(data.error || 'API error');

  const counts = new Map();
  for (const own of Array.isArray(data.owners) ? data.owners : []) {
    const key = String(own || '').trim().toUpperCase();
    if (key) counts.set(key, 0);
  }
  for (const r of data.rows || []) {
    const owner = String(r.chuHang || '').trim().toUpperCase();
    if (owner && !counts.has(owner)) counts.set(owner, 0);
    if (!dateSet.has(String(r.ngayTraHang || '').trim())) continue;
    if (String(r.nhapXuat || '').trim().toUpperCase() !== 'X') continue;
    if (!matchXuatFilters(r, cfg)) continue;
    if (owner) counts.set(owner, (counts.get(owner) || 0) + 1);
  }
  const list = [...counts.entries()]
    .sort((a, b) => a[0].localeCompare(b[0], 'vi'))
    .map(([owner, count]) => ({ name: owner, chuhang: owner, count }));
  const totalCount = list.reduce((sum, x) => sum + x.count, 0);
  list.push({ name: 'ALL (Tất cả chủ hàng)', chuhang: 'ALL', count: totalCount });
  return list;
}

async function fetchZaloGroups(pushUrl) {
  const res = await fetch(`${pushUrl}/groups`, { signal: AbortSignal.timeout(15000) });
  const data = await res.json();
  if (!data.ok) throw new Error(data.error || 'Không lấy được nhóm Zalo');
  return (data.groups || []).sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'vi'));
}

export function buildDashboardMessage(cfg, vnParts) {
  const nhapAll = cfg.customers.filter((c) => (c.nhapXuat || 'N') === 'N');
  const nhapOn = nhapAll.filter((c) => c.enabled !== false).length;

  let nhapStatus = '⚪ Đang nghỉ';
  let watchLine = 'Không';
  if (cfg.nextCheckAt > 0 && cfg.activeTargetDate) {
    const vnTime = new Intl.DateTimeFormat('vi-VN', {
      timeZone: 'Asia/Ho_Chi_Minh',
      hour: '2-digit',
      minute: '2-digit'
    }).format(new Date(cfg.nextCheckAt));
    nhapStatus = `🟢 Đang theo dõi (check ${vnTime})`;
    watchLine = cfg.activeTargetDate;
  }

  const text = [
    '📥 <b>BẢNG ĐIỀU KHIỂN HÀNG NHẬP (N)</b>',
    `• Hôm nay: <code>${vnParts.todayYmd}</code> | Mai: <code>${vnParts.tomorrowYmd}</code>`,
    `• Giờ tự động: <code>${cfg.schedule}</code> (VN) | Lặp: <code>15p</code>`,
    `• Trạng thái: ${nhapStatus}`,
    `• Đang theo dõi: <b>${watchLine}</b> · Khách bật: <b>${nhapOn}/${nhapAll.length}</b>`,
    '<i>(Gõ /menux để mở bảng điều khiển Hàng Xuất)</i>'
  ].join('\n');

  const keyboard = Markup.inlineKeyboard([
    [
      Markup.button.callback('🔍 Quét ngày mai', 'dash_scan_tomorrow'),
      Markup.button.callback('📅 Quét hôm nay', 'dash_scan_today')
    ],
    [
      Markup.button.callback('➕ Thêm Kho trả PO', 'dash_add_kho'),
      Markup.button.callback('➕ Thêm Khách hàng', 'dash_add_khach')
    ],
    [
      Markup.button.callback('👥 Quản lý / Xóa khách Nhập', 'dash_mgr_N_0')
    ],
    [
      Markup.button.callback('⏹ Dừng lặp 15p', 'dash_stop_loop'),
      Markup.button.callback('🔄 Làm mới', 'dash_refresh')
    ],
    [
      Markup.button.callback('📤 Sang Menu Hàng Xuất (/menux)', 'dash_open_menux')
    ]
  ]);

  return { text, extra: { parse_mode: 'HTML', ...keyboard } };
}

export function buildExportDashboardMessage(cfg, vnParts) {
  const xuatAll = cfg.customers.filter((c) => c.nhapXuat === 'X');
  const xuatOn = xuatAll.filter((c) => c.enabled !== false).length;
  const f = getXuatFilters(cfg);

  let xuatStatus = '⚪ Đang tắt';
  if (cfg.xuatEnabled !== false) {
    if (xuatOn === 0) {
      xuatStatus = '🟡 Bật (chưa có cấu hình Xuất)';
    } else if (cfg.xuatNextCheckAt > 0) {
      const xTime = new Intl.DateTimeFormat('vi-VN', {
        timeZone: 'Asia/Ho_Chi_Minh',
        hour: '2-digit',
        minute: '2-digit'
      }).format(new Date(cfg.xuatNextCheckAt));
      xuatStatus = `🟢 Quét 5p (check ${xTime})`;
    } else {
      xuatStatus = '🟢 Đang bật (quét mỗi 5p)';
    }
  }

  const xuatTarget = cfg.xuatReportChatId
    ? `<b>${escapeHtml(cfg.xuatReportChatTitle || cfg.xuatReportChatId)}</b>`
    : '<i>Admin</i>';
  const skipTodayNote =
    cfg.xuatSkipDate === vnParts.todayYmd ? ' · 🚫 <i>Đang tắt quét Hôm nay</i>' : '';
  const driversTotal = getDriversCount();

  const text = [
    '📤 <b>BẢNG ĐIỀU KHIỂN HÀNG XUẤT (X)</b>',
    `• Hôm nay: <code>${vnParts.todayYmd}</code> | Mai: <code>${vnParts.tomorrowYmd}</code>`,
    `• Trạng thái: ${xuatStatus}${skipTodayNote}`,
    `• Phạm vi áp dụng: <b>${escapeHtml(formatXuatFilterSummary(cfg))}</b>`,
    `• Nhóm báo cáo TG: ${xuatTarget} · Cấu hình bật: <b>${xuatOn}/${xuatAll.length}</b> · Danh bạ TX: <b>${driversTotal}</b>`,
    '<i>(Gõ /menu để về bảng điều khiển Hàng Nhập)</i>'
  ].join('\n');

  const xuatToggleLabel = cfg.xuatEnabled !== false ? '⏸ Tắt Xuất 5p' : '▶️ Bật Xuất 5p';
  const xuatScanLabel =
    cfg.xuatSkipDate === vnParts.todayYmd ? '🔍 Quét Xuất (Mai)' : '🔍 Quét Xuất (Nay+Mai)';
  const fltBtn = (rule, label, cb) => {
    let tag = '';
    if (rule.enabled) {
      if (rule.from && rule.to) tag = ` (${shortDm(rule.from)}→${shortDm(rule.to)})`;
      else if (rule.from) tag = ` (≥${shortDm(rule.from)})`;
      else if (rule.to) tag = ` (≤${shortDm(rule.to)})`;
    }
    return Markup.button.callback(`${rule.enabled ? '✅' : '❌'} ${label}${tag}`, cb);
  };

  const keyboard = Markup.inlineKeyboard([
    [
      Markup.button.callback(xuatScanLabel, 'dash_scan_xuat'),
      Markup.button.callback(xuatToggleLabel, 'dash_toggle_xuat')
    ],
    [
      fltBtn(f.vendor20, "Vendor 20'", 'dx_flt_vendor20'),
      fltBtn(f.vietsun20, "VS 20'", 'dx_flt_vietsun20')
    ],
    [
      fltBtn(f.vendor40, "Vendor 40'", 'dx_flt_vendor40'),
      fltBtn(f.vietsun40, "VS 40'", 'dx_flt_vietsun40')
    ],
    [
      Markup.button.callback('➕ Thêm Kho/Khách/Chủ hàng Xuất', 'dash_add_xuat_type')
    ],
    [
      Markup.button.callback('👥 Quản lý / Xóa cấu hình Xuất', 'dash_mgr_X_0')
    ],
    [
      Markup.button.callback(`📒 Danh bạ Tài xế (${driversTotal})`, 'drv_list_all_0')
    ],
    [
      Markup.button.callback('⏪ Thu hồi Xuất / Tắt Hôm nay', 'dash_recall_xuat')
    ],
    [
      Markup.button.callback('🔄 Làm mới', 'dash_x_refresh'),
      Markup.button.callback('📥 Menu Hàng Nhập (/menu)', 'dash_back_menu')
    ]
  ]);

  return { text, extra: { parse_mode: 'HTML', ...keyboard } };
}

function buildOptionsKeyboard(items, page, prefix, showOwner = false, backAction = 'dash_back_menu') {
  const totalPages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const safePage = Math.max(0, Math.min(page, totalPages - 1));
  const slice = items.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

  const rows = slice.map((item, idx) => {
    const realIdx = safePage * PAGE_SIZE + idx;
    const ownerPrefix = showOwner && item.chuhang ? `[${item.chuhang}] ` : '';
    const label = `${realIdx + 1}. ${ownerPrefix}${item.name} (${item.count})`;
    return [Markup.button.callback(label.slice(0, 60), `${prefix}_sel_${realIdx}`)];
  });

  const nav = [];
  if (safePage > 0) nav.push(Markup.button.callback('◀️ Trước', `${prefix}_p_${safePage - 1}`));
  if (safePage < totalPages - 1) nav.push(Markup.button.callback('Sau ▶️', `${prefix}_p_${safePage + 1}`));
  if (nav.length) rows.push(nav);
  rows.push([Markup.button.callback('⬅️ Quay lại Menu', backAction)]);

  return { rows, safePage, totalPages };
}

function buildGroupsKeyboard(groups, page, backAction = 'dash_back_menu') {
  const totalPages = Math.max(1, Math.ceil(groups.length / PAGE_SIZE));
  const safePage = Math.max(0, Math.min(page, totalPages - 1));
  const slice = groups.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

  const rows = slice.map((g, idx) => {
    const realIdx = safePage * PAGE_SIZE + idx;
    const label = `${realIdx + 1}. ${g.name || g.zaloId}`;
    return [Markup.button.callback(label.slice(0, 60), `dgrp_sel_${realIdx}`)];
  });

  const nav = [];
  if (safePage > 0) nav.push(Markup.button.callback('◀️ Trước', `dgrp_p_${safePage - 1}`));
  if (safePage < totalPages - 1) nav.push(Markup.button.callback('Sau ▶️', `dgrp_p_${safePage + 1}`));
  if (nav.length) rows.push(nav);
  rows.push([Markup.button.callback('⬅️ Quay lại Menu', backAction)]);

  return { rows, safePage, totalPages };
}

function buildManagerKeyboard(cfg, page, scope = 'N') {
  const filtered = cfg.customers
    .map((c, realIdx) => ({ c, realIdx }))
    .filter(({ c }) => (c.nhapXuat || 'N') === scope);
  const totalPages = Math.max(1, Math.ceil(filtered.length / MGR_PAGE_SIZE));
  const safePage = Math.max(0, Math.min(page, totalPages - 1));
  const slice = filtered.slice(safePage * MGR_PAGE_SIZE, (safePage + 1) * MGR_PAGE_SIZE);

  const rows = slice.map(({ c, realIdx }, idx) => {
    const num = safePage * MGR_PAGE_SIZE + idx + 1;
    const icon = c.enabled === false ? '❌' : '✅';
    const tag = c.filterField === 'khoTra' ? '(Kho)' : '';
    const ownerTag = scope === 'X' && c.chuhang && c.khachFilter ? `[${c.chuhang}] ` : '';
    const label = `${icon} ${num}. ${ownerTag}${c.khachFilter || c.chuhang}${tag}`;
    return [
      Markup.button.callback(label.slice(0, 44), `dmgr_tog_${scope}_${safePage}_${realIdx}`),
      Markup.button.callback('🗑 Xóa', `dmgr_ask_${scope}_${safePage}_${realIdx}`)
    ];
  });

  const nav = [];
  if (safePage > 0) nav.push(Markup.button.callback('◀️ Trước', `dash_mgr_${scope}_${safePage - 1}`));
  if (safePage < totalPages - 1) nav.push(Markup.button.callback('Sau ▶️', `dash_mgr_${scope}_${safePage + 1}`));
  if (nav.length) rows.push(nav);
  const backAction = scope === 'X' ? 'dash_back_menux' : 'dash_back_menu';
  rows.push([Markup.button.callback(scope === 'X' ? '⬅️ Quay lại Menu Xuất' : '⬅️ Quay lại Menu Nhập', backAction)]);

  return { rows, safePage, totalPages, count: filtered.length };
}

export function registerDashboardActions(bot, deps) {
  const {
    loadConfig,
    saveConfig,
    loadSent,
    getVnNowParts,
    getDefaultXuatDates,
    runForCustomers,
    runXuatForCustomers,
    recallExportBatch,
    pushUrl
  } = deps;

  function buildRecallXPayload() {
    const cfg = loadConfig();
    const sent = loadSent();
    const vnParts = getVnNowParts();
    const now = Date.now();
    const countRecent = (ymd, maxMin) => {
      const m = sent[ymd];
      if (!m || typeof m !== 'object') return 0;
      const cutoff = maxMin != null ? now - maxMin * 60 * 1000 : 0;
      return Object.entries(m).filter(
        ([k, v]) => k.startsWith('X|') && v && v.msgId != null && (maxMin == null || Number(v.updatedAt || 0) >= cutoff)
      ).length;
    };
    const cToday30 = countRecent(vnParts.todayYmd, 30);
    const cToday2h = countRecent(vnParts.todayYmd, 120);
    const cTodayAll = countRecent(vnParts.todayYmd, null);
    const cTomorrowAll = countRecent(vnParts.tomorrowYmd, null);
    const isSkipToday = cfg.xuatSkipDate === vnParts.todayYmd;

    const text =
      `⏪ <b>THU HỒI TIN HÀNG XUẤT ĐÃ GỬI ZALO</b>\n\n` +
      `• Hôm nay (<code>${vnParts.todayYmd}</code>): <b>${cTodayAll}</b> tin (30p qua: <b>${cToday30}</b> · 2h qua: <b>${cToday2h}</b>)\n` +
      `• Ngày mai (<code>${vnParts.tomorrowYmd}</code>): <b>${cTomorrowAll}</b> tin\n` +
      `• Quét Xuất Hôm nay: ${isSkipToday ? '🚫 <b>Đang tắt</b> (chỉ quét Ngày mai)' : '🟢 Đang bật'}\n\n` +
      `<i>Tin đã thu hồi sẽ được đánh dấu bỏ qua để bot không tự gửi lại nữa.</i>`;

    const skipLabel = isSkipToday
      ? `✅ Bật lại quét Xuất Nay (${vnParts.todayYmd})`
      : `🚫 Tắt quét Xuất Hôm Nay (${vnParts.todayYmd})`;

    const extra = {
      parse_mode: 'HTML',
      ...Markup.inlineKeyboard([
        [Markup.button.callback(`⏪ Hôm nay · 30p gần nhất (${cToday30})`, 'rx_run_today_30')],
        [Markup.button.callback(`⏪ Hôm nay · 2 giờ gần nhất (${cToday2h})`, 'rx_run_today_120')],
        [Markup.button.callback(`⏪ Hôm nay · TẤT CẢ (${cTodayAll})`, 'rx_run_today_all')],
        [Markup.button.callback(`⏪ Ngày mai · TẤT CẢ (${cTomorrowAll})`, 'rx_run_tomorrow_all')],
        [Markup.button.callback(skipLabel, 'rx_toggle_skiptoday')],
        [Markup.button.callback('⬅️ Quay lại Menu Xuất', 'dash_back_menux')]
      ])
    };
    return { text, extra };
  }

  function formatRecallResult(targetYmd, res, cfg, vnParts) {
    let msg =
      `⏪ <b>KẾT QUẢ THU HỒI HÀNG XUẤT (${targetYmd})</b>\n\n` +
      `• Thu hồi trên Zalo: <b>${res.okCount}/${res.total}</b> tin`;
    if (res.failCount > 0) {
      msg += `\n• ⚠️ Lỗi / quá hạn thu hồi Zalo: <b>${res.failCount}</b>`;
      if (res.sampleErrors?.length) {
        msg += ` (<code>${escapeHtml(res.sampleErrors[0])}</code>)`;
      }
    }
    if (res.total > 0) {
      msg += `\n• Đã khóa <b>${res.total}</b> chuyến này để bot không tự gửi lại.`;
    } else {
      msg += `\n<i>Không có tin nào khớp điều kiện thu hồi.</i>`;
    }
    const buttons = [];
    if (targetYmd === vnParts.todayYmd && cfg.xuatSkipDate !== vnParts.todayYmd) {
      buttons.push([
        Markup.button.callback(`🚫 Dừng hẳn quét Xuất Hôm Nay (${vnParts.todayYmd})`, 'rx_toggle_skiptoday')
      ]);
    }
    buttons.push([
      Markup.button.callback('⏪ Menu Thu hồi', 'dash_recall_xuat'),
      Markup.button.callback('📤 Menu Hàng Xuất', 'dash_back_menux')
    ]);
    return { text: msg, extra: { parse_mode: 'HTML', ...Markup.inlineKeyboard(buttons) } };
  }

  bot.command('recallx', async (ctx) => {
    const arg = (ctx.message.text.trim().split(/\s+/)[1] || '').toLowerCase();
    const vnParts = getVnNowParts();
    const cfg = loadConfig();
    if (!arg) {
      const { text, extra } = buildRecallXPayload();
      return ctx.reply(text, extra);
    }
    let targetYmd = vnParts.todayYmd;
    let maxMin = null;
    if (arg === '30p' || arg === '30m' || arg === '30') maxMin = 30;
    else if (arg === '60p' || arg === '1h') maxMin = 60;
    else if (arg === '2h' || arg === '120p') maxMin = 120;
    else if (arg === 'ngaymai' || arg === 'tomorrow') targetYmd = vnParts.tomorrowYmd;
    else if (/^\d{4}-\d{2}-\d{2}$/.test(arg)) targetYmd = arg;
    else if (arg !== 'homnay' && arg !== 'today' && arg !== 'all') {
      const { text, extra } = buildRecallXPayload();
      return ctx.reply(text, extra);
    }
    await ctx.reply(`⏳ Đang thu hồi tin Hàng Xuất ngày <code>${targetYmd}</code>...`, { parse_mode: 'HTML' });
    const res = await recallExportBatch(targetYmd, maxMin);
    const out = formatRecallResult(targetYmd, res, cfg, vnParts);
    await ctx.reply(out.text, out.extra);
  });

  bot.action('dash_recall_xuat', async (ctx) => {
    await ctx.answerCbQuery();
    const { text, extra } = buildRecallXPayload();
    await ctx.editMessageText(text, extra).catch(() => undefined);
  });

  const handleRecallAction = (scope, maxMin) => async (ctx) => {
    await ctx.answerCbQuery('Đang thu hồi trên Zalo...');
    const vnParts = getVnNowParts();
    const targetYmd = scope === 'tomorrow' ? vnParts.tomorrowYmd : vnParts.todayYmd;
    const res = await recallExportBatch(targetYmd, maxMin);
    const out = formatRecallResult(targetYmd, res, loadConfig(), vnParts);
    await ctx.editMessageText(out.text, out.extra).catch(() => undefined);
  };

  bot.action('rx_run_today_30', handleRecallAction('today', 30));
  bot.action('rx_run_today_120', handleRecallAction('today', 120));
  bot.action('rx_run_today_all', handleRecallAction('today', null));
  bot.action('rx_run_tomorrow_all', handleRecallAction('tomorrow', null));

  bot.action('rx_toggle_skiptoday', async (ctx) => {
    const cfg = loadConfig();
    const vnParts = getVnNowParts();
    const turningOffToday = cfg.xuatSkipDate !== vnParts.todayYmd;
    cfg.xuatSkipDate = turningOffToday ? vnParts.todayYmd : '';
    saveConfig(cfg);
    await ctx.answerCbQuery(turningOffToday ? `Đã TẮT quét Xuất hôm nay (${vnParts.todayYmd})` : 'Đã BẬT lại quét Xuất hôm nay');
    const { text, extra } = buildRecallXPayload();
    await ctx.editMessageText(text, extra).catch(() => undefined);
  });

  bot.command('menu', async (ctx) => {
    const { text, extra } = buildDashboardMessage(loadConfig(), getVnNowParts());
    await ctx.reply(text, extra);
  });

  bot.command('menux', async (ctx) => {
    const { text, extra } = buildExportDashboardMessage(loadConfig(), getVnNowParts());
    await ctx.reply(text, extra);
  });

  bot.action('dash_refresh', async (ctx) => {
    await ctx.answerCbQuery('Đã làm mới');
    const { text, extra } = buildDashboardMessage(loadConfig(), getVnNowParts());
    await ctx.editMessageText(text, extra).catch(() => undefined);
  });

  bot.action('dash_back_menu', async (ctx) => {
    await ctx.answerCbQuery();
    const { text, extra } = buildDashboardMessage(loadConfig(), getVnNowParts());
    await ctx.editMessageText(text, extra).catch(() => undefined);
  });

  bot.action(['dash_open_menux', 'dash_back_menux', 'dash_x_refresh'], async (ctx) => {
    await ctx.answerCbQuery(ctx.match?.[0] === 'dash_x_refresh' ? 'Đã làm mới' : undefined);
    const { text, extra } = buildExportDashboardMessage(loadConfig(), getVnNowParts());
    await ctx.editMessageText(text, extra).catch(() => undefined);
  });

  bot.action('dash_stop_loop', async (ctx) => {
    const cfg = loadConfig();
    cfg.nextCheckAt = 0;
    cfg.activeTargetDate = '';
    saveConfig(cfg);
    await ctx.answerCbQuery('Đã dừng lặp Nhập 15p');
    const { text, extra } = buildDashboardMessage(cfg, getVnNowParts());
    await ctx.editMessageText(text, extra).catch(() => undefined);
  });

  bot.action('dash_toggle_xuat', async (ctx) => {
    const cfg = loadConfig();
    cfg.xuatEnabled = cfg.xuatEnabled === false;
    if (cfg.xuatEnabled) cfg.xuatNextCheckAt = Date.now() + 3000;
    saveConfig(cfg);
    await ctx.answerCbQuery(cfg.xuatEnabled ? 'Đã BẬT quét Xuất 5p' : 'Đã TẮT quét Xuất 5p');
    const { text, extra } = buildExportDashboardMessage(cfg, getVnNowParts());
    await ctx.editMessageText(text, extra).catch(() => undefined);
  });

  const XUAT_FILTER_LABELS = {
    vendor20: "Vendor 20'",
    vietsun20: "VIETSUN 20'",
    vendor40: "Vendor 40'",
    vietsun40: "VIETSUN 40'"
  };

  function buildXuatFilterConfigMessage(key, cfg, vnParts) {
    const filters = getXuatFilters(cfg);
    const rule = filters[key];
    const label = XUAT_FILTER_LABELS[key];
    const { todayYmd, tomorrowYmd, day2Ymd } = vnParts;
    const mark = (cond, txt) => (cond ? `• ${txt}` : txt);

    const statusLine = rule.enabled ? '✅ <b>ĐANG BẬT</b>' : '❌ <b>ĐANG TẮT</b>';
    const fromText = rule.from ? `<code>${rule.from}</code> (${shortDm(rule.from)})` : '<i>Không giới hạn</i>';
    const toText = rule.to ? `<code>${rule.to}</code> (${shortDm(rule.to)})` : '<i>Không giới hạn</i>';

    const text = [
      `⚙️ <b>CẤU HÌNH ÁP DỤNG: ${escapeHtml(label)}</b>`,
      `• Trạng thái: ${statusLine}`,
      `• Ngày bắt đầu (Từ ngày): ${fromText}`,
      `• Ngày kết thúc (Đến ngày): ${toText}`,
      '',
      '<i>💡 Chọn ngày bắt đầu là <b>Ngày mai</b> nếu hôm nay nhân viên đã gửi trước rồi để tránh gửi trùng!</i>'
    ].join('\n');

    const topRow = rule.enabled
      ? [Markup.button.callback('⏸ TẮT áp dụng mục này', `dx_rule_off_${key}`)]
      : [
          Markup.button.callback(`🚀 BẬT từ Mai (${shortDm(tomorrowYmd)})`, `dx_rule_tom_${key}`),
          Markup.button.callback('✅ BẬT (dùng ngày dưới)', `dx_rule_on_${key}`)
        ];

    const fromRow = [
      Markup.button.callback(mark(!rule.from, 'Từ: ∞'), `dx_from_${key}_none`),
      Markup.button.callback(mark(rule.from === todayYmd, `Từ: ${shortDm(todayYmd)}`), `dx_from_${key}_today`),
      Markup.button.callback(mark(rule.from === tomorrowYmd, `Từ: ${shortDm(tomorrowYmd)}`), `dx_from_${key}_tomorrow`),
      Markup.button.callback(mark(rule.from === day2Ymd, `Từ: ${shortDm(day2Ymd)}`), `dx_from_${key}_day2`)
    ];

    const toRow = [
      Markup.button.callback(mark(!rule.to, 'Đến: ∞'), `dx_to_${key}_none`),
      Markup.button.callback(mark(rule.to === todayYmd, `Đến: ${shortDm(todayYmd)}`), `dx_to_${key}_today`),
      Markup.button.callback(mark(rule.to === tomorrowYmd, `Đến: ${shortDm(tomorrowYmd)}`), `dx_to_${key}_tomorrow`),
      Markup.button.callback(mark(rule.to === day2Ymd, `Đến: ${shortDm(day2Ymd)}`), `dx_to_${key}_day2`)
    ];

    const footerRow = [
      Markup.button.callback('⌨️ Nhập ngày khác', `dx_custom_${key}`),
      Markup.button.callback('⬅️ Quay lại Menu Xuất', 'dash_back_menux')
    ];

    return {
      text,
      extra: {
        parse_mode: 'HTML',
        ...Markup.inlineKeyboard([topRow, fromRow, toRow, footerRow])
      }
    };
  }

  function resolveDateChoice(choice, vnParts) {
    if (choice === 'today') return vnParts.todayYmd;
    if (choice === 'tomorrow') return vnParts.tomorrowYmd;
    if (choice === 'day2') return vnParts.day2Ymd;
    return '';
  }

  function parseUserDateToken(token, refYmd) {
    const t = String(token || '').trim();
    if (!t || t === '-' || t === '0' || t.toLowerCase() === 'none') return '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
    const dmY = t.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
    if (dmY) {
      return `${dmY[3]}-${dmY[2].padStart(2, '0')}-${dmY[1].padStart(2, '0')}`;
    }
    const dm = t.match(/^(\d{1,2})[\/-](\d{1,2})$/);
    if (dm) {
      const year = String(refYmd || '2026-01-01').slice(0, 4);
      return `${year}-${dm[2].padStart(2, '0')}-${dm[1].padStart(2, '0')}`;
    }
    return null;
  }

  bot.action(/^dx_flt_(vendor20|vietsun20|vendor40|vietsun40)$/, async (ctx) => {
    const key = ctx.match[1];
    await ctx.answerCbQuery();
    const { text, extra } = buildXuatFilterConfigMessage(key, loadConfig(), getVnNowParts());
    await ctx.editMessageText(text, extra).catch(() => undefined);
  });

  bot.action(/^dx_rule_(on|off|tom)_(vendor20|vietsun20|vendor40|vietsun40)$/, async (ctx) => {
    const mode = ctx.match[1];
    const key = ctx.match[2];
    const cfg = loadConfig();
    const vnParts = getVnNowParts();
    const filters = getXuatFilters(cfg);
    const rule = filters[key];
    if (mode === 'off') {
      rule.enabled = false;
    } else if (mode === 'tom') {
      rule.enabled = true;
      rule.from = vnParts.tomorrowYmd;
      if (rule.to && rule.to < rule.from) rule.to = '';
    } else {
      rule.enabled = true;
    }
    cfg.xuatFilters = filters;
    saveConfig(cfg);
    await ctx.answerCbQuery(`${XUAT_FILTER_LABELS[key]}: ${rule.enabled ? 'ĐÃ BẬT' : 'ĐÃ TẮT'}`);
    const { text, extra } = buildXuatFilterConfigMessage(key, cfg, vnParts);
    await ctx.editMessageText(text, extra).catch(() => undefined);
  });

  bot.action(/^dx_(from|to)_(vendor20|vietsun20|vendor40|vietsun40)_(none|today|tomorrow|day2)$/, async (ctx) => {
    const bound = ctx.match[1];
    const key = ctx.match[2];
    const choice = ctx.match[3];
    const cfg = loadConfig();
    const vnParts = getVnNowParts();
    const filters = getXuatFilters(cfg);
    const rule = filters[key];
    const val = resolveDateChoice(choice, vnParts);
    rule[bound] = val;
    if (rule.from && rule.to && rule.from > rule.to) {
      if (bound === 'from') rule.to = '';
      else rule.from = '';
    }
    cfg.xuatFilters = filters;
    saveConfig(cfg);
    await ctx.answerCbQuery(val ? `Đã đặt: ${shortDm(val)}` : 'Đã đặt: Không giới hạn');
    const { text, extra } = buildXuatFilterConfigMessage(key, cfg, vnParts);
    await ctx.editMessageText(text, extra).catch(() => undefined);
  });

  bot.action(/^dx_custom_(vendor20|vietsun20|vendor40|vietsun40)$/, async (ctx) => {
    const uid = String(ctx.from?.id || '');
    const key = ctx.match[1];
    driverWizardState.delete(uid);
    dateWizardState.set(uid, key);
    await ctx.answerCbQuery();
    await ctx.reply(
      `⌨️ <b>NHẬP KHUNG NGÀY CHO ${escapeHtml(XUAT_FILTER_LABELS[key])}</b>\n` +
        'Gửi 1 ngày (ngày bắt đầu) hoặc 2 ngày (bắt đầu và kết thúc), định dạng <code>DD/MM</code> hoặc <code>YYYY-MM-DD</code>:\n' +
        '• Ví dụ 1: <code>13/12</code> → từ 13/12 trở đi\n' +
        '• Ví dụ 2: <code>13/12 15/12</code> → từ 13/12 đến hết 15/12\n' +
        '• Ví dụ 3: <code>- 15/12</code> → đến hết 15/12\n' +
        '• Gõ <code>huy</code> để hủy.',
      { parse_mode: 'HTML' }
    );
  });

  function buildDriversListPayload(mode = 'all', page = 0) {
    const all = listDrivers({});
    const missingList = all.filter((d) => !d.cccd);
    const items = mode === 'missing' ? missingList : all;
    const totalPages = Math.max(1, Math.ceil(items.length / DRV_PAGE_SIZE));
    const safePage = Math.max(0, Math.min(page, totalPages - 1));
    const slice = items.slice(safePage * DRV_PAGE_SIZE, (safePage + 1) * DRV_PAGE_SIZE);

    const header =
      `📒 <b>DANH BẠ TÀI XẾ (${all.length} tài xế)</b>\n` +
      `• Có CCCD: <b>${all.length - missingList.length}</b> · Thiếu CCCD: <b>${missingList.length}</b>\n` +
      `• Đang xem: <b>${mode === 'missing' ? 'Thiếu CCCD' : 'Tất cả'}</b> (Trang ${safePage + 1}/${totalPages})`;

    const body = slice.length
      ? slice
          .map((d, i) => {
            const num = safePage * DRV_PAGE_SIZE + i + 1;
            const cccdTxt = d.cccd ? `<code>${escapeHtml(d.cccd)}</code>` : '⚠️ <b>THIẾU</b>';
            const gplxTxt = d.gplx ? `<code>${escapeHtml(d.gplx)}</code>` : '<i>-</i>';
            return (
              `${num}. <b>${escapeHtml(d.tenTaiXe)}</b> · <code>${escapeHtml(d.soDienThoai || '-')}</code> · <code>${escapeHtml(d.bienSoXe || '-')}</code>\n` +
              `   CCCD: ${cccdTxt} · GPLX: ${gplxTxt}`
            );
          })
          .join('\n')
      : '<i>Chưa có dữ liệu tài xế nào khớp.</i>';

    const nav = [];
    if (safePage > 0) nav.push(Markup.button.callback('◀️ Trước', `drv_list_${mode}_${safePage - 1}`));
    if (safePage < totalPages - 1) nav.push(Markup.button.callback('Sau ▶️', `drv_list_${mode}_${safePage + 1}`));

    const rows = [
      [
        Markup.button.callback('🔍 Tìm / Sửa TX', 'drv_search'),
        Markup.button.callback('➕ Thêm / Cập nhật TX', 'drv_add')
      ],
      [
        Markup.button.callback(
          mode === 'missing' ? `📋 Xem tất cả (${all.length})` : `⚠️ Thiếu CCCD (${missingList.length})`,
          `drv_list_${mode === 'missing' ? 'all' : 'missing'}_0`
        )
      ]
    ];
    if (nav.length) rows.push(nav);
    rows.push([
      Markup.button.callback('🔄 Làm mới', `drv_list_${mode}_${safePage}`),
      Markup.button.callback('⬅️ Menu Xuất', 'dash_back_menux')
    ]);

    return {
      text: `${header}\n\n${body}`,
      extra: { parse_mode: 'HTML', ...Markup.inlineKeyboard(rows) }
    };
  }

  function renderDriverSearchReply(uid, query) {
    const matches = listDrivers({ query });
    if (!matches.length) {
      return {
        text: `🔍 Không tìm thấy tài xế nào khớp "<b>${escapeHtml(query)}</b>".\n<i>Thử nhập tên, SĐT hoặc biển số xe khác (hoặc gõ huy).</i>`,
        extra: {
          parse_mode: 'HTML',
          ...Markup.inlineKeyboard([[Markup.button.callback('📒 Mở Danh bạ TX', 'drv_list_all_0')]])
        }
      };
    }
    const shown = matches.slice(0, 8);
    driverWizardState.set(uid, { mode: 'picked', results: shown });
    const lines = shown.map((d, i) => {
      const cccdTxt = d.cccd ? `<code>${escapeHtml(d.cccd)}</code>` : '⚠️ <b>THIẾU</b>';
      const gplxTxt = d.gplx ? `<code>${escapeHtml(d.gplx)}</code>` : '<i>-</i>';
      return (
        `${i + 1}. <b>${escapeHtml(d.tenTaiXe)}</b> · <code>${escapeHtml(d.soDienThoai || '-')}</code> · <code>${escapeHtml(d.bienSoXe || '-')}</code>\n` +
        `   CCCD: ${cccdTxt} · GPLX: ${gplxTxt}`
      );
    });
    const extraNote = matches.length > 8 ? `\n<i>(Hiển thị 8/${matches.length} kết quả, hãy gõ cụ thể hơn nếu chưa thấy)</i>` : '';
    const btns = shown.map((d, i) => [
      Markup.button.callback(`✏️ Sửa #${i + 1} ${d.tenTaiXe}`.slice(0, 38), `drv_edit_${i}`),
      Markup.button.callback('🗑 Xóa', `drv_del_${i}`)
    ]);
    btns.push([
      Markup.button.callback('🔍 Tìm khác', 'drv_search'),
      Markup.button.callback('📒 Danh bạ', 'drv_list_all_0')
    ]);
    return {
      text: `🔍 <b>KẾT QUẢ TÌM "${escapeHtml(query)}"</b>\n\n${lines.join('\n')}${extraNote}`,
      extra: { parse_mode: 'HTML', ...Markup.inlineKeyboard(btns) }
    };
  }

  bot.command('drivers', async (ctx) => {
    const uid = String(ctx.from?.id || '');
    const query = ctx.message.text.trim().split(/\s+/).slice(1).join(' ').trim();
    if (query) {
      const out = renderDriverSearchReply(uid, query);
      return ctx.reply(out.text, out.extra);
    }
    const { text, extra } = buildDriversListPayload('all', 0);
    return ctx.reply(text, extra);
  });

  bot.action(/^drv_list_(all|missing)_(\d+)$/, async (ctx) => {
    const mode = ctx.match[1];
    const page = Number(ctx.match[2]);
    await ctx.answerCbQuery();
    const { text, extra } = buildDriversListPayload(mode, page);
    await ctx.editMessageText(text, extra).catch(() => undefined);
  });

  bot.action('drv_search', async (ctx) => {
    const uid = String(ctx.from?.id || '');
    dateWizardState.delete(uid);
    driverWizardState.set(uid, { mode: 'search' });
    await ctx.answerCbQuery();
    await ctx.reply(
      '🔍 <b>TÌM / SỬA TÀI XẾ</b>\nGửi <b>tên</b>, <b>SĐT</b> hoặc <b>biển số xe</b> cần tìm (hoặc gõ <code>huy</code> để hủy):',
      { parse_mode: 'HTML' }
    );
  });

  bot.action('drv_add', async (ctx) => {
    const uid = String(ctx.from?.id || '');
    dateWizardState.delete(uid);
    driverWizardState.set(uid, { mode: 'add' });
    await ctx.answerCbQuery();
    await ctx.reply(
      '➕ <b>THÊM / CẬP NHẬT TÀI XẾ CỐ ĐỊNH</b>\n' +
        'Gửi 1 dòng theo mẫu (cách nhau bằng dấu <code>|</code>):\n' +
        '<code>Tên Lái Xe | SĐT | Biển số | CCCD | GPLX</code>\n\n' +
        'Ví dụ:\n<code>NGUYỄN VĂN A | 0901234567 | 50H12345 | 079090001234 | 790123456789</code>\n' +
        '<i>(Có thể bỏ trống GPLX nếu chưa có; gõ huy để hủy)</i>',
      { parse_mode: 'HTML' }
    );
  });

  bot.action(/^drv_edit_(\d+)$/, async (ctx) => {
    const uid = String(ctx.from?.id || '');
    const idx = Number(ctx.match[1]);
    const st = driverWizardState.get(uid);
    const target = st?.results?.[idx];
    if (!target) return ctx.answerCbQuery('Phiên tìm kiếm đã hết hạn, bấm Tìm lại');
    driverWizardState.set(uid, { mode: 'edit', target });
    await ctx.answerCbQuery();
    await ctx.reply(
      `✏️ <b>SỬA TÀI XẾ: ${escapeHtml(target.tenTaiXe)}</b>\n` +
        `• SĐT: <code>${escapeHtml(target.soDienThoai || '-')}</code> · Xe: <code>${escapeHtml(target.bienSoXe || '-')}</code>\n` +
        `• CCCD cũ: <code>${escapeHtml(target.cccd || '-')}</code> · GPLX cũ: <code>${escapeHtml(target.gplx || '-')}</code>\n\n` +
        'Gửi theo mẫu: <code>CCCD</code> hoặc <code>CCCD | GPLX</code>\n' +
        'Hoặc đầy đủ: <code>CCCD | GPLX | SĐT | Biển số</code>\n<i>(Gõ huy để hủy)</i>',
      { parse_mode: 'HTML' }
    );
  });

  bot.action(/^drv_del_(\d+)$/, async (ctx) => {
    const uid = String(ctx.from?.id || '');
    const idx = Number(ctx.match[1]);
    const st = driverWizardState.get(uid);
    const target = st?.results?.[idx];
    if (!target) return ctx.answerCbQuery('Phiên tìm kiếm đã hết hạn, bấm Tìm lại');
    const ok = removeDriverProfile(target);
    await ctx.answerCbQuery(ok ? `Đã xóa ${target.tenTaiXe}` : 'Không tìm thấy để xóa');
    const { text, extra } = buildDriversListPayload('all', 0);
    await ctx.editMessageText(text, extra).catch(() => undefined);
  });

  bot.on('text', async (ctx, next) => {
    const uid = String(ctx.from?.id || '');
    const txt = String(ctx.message?.text || '').trim();
    const hasDateWiz = dateWizardState.has(uid);
    const drvWiz = driverWizardState.get(uid);
    const hasDrvWiz = drvWiz && (drvWiz.mode === 'search' || drvWiz.mode === 'add' || drvWiz.mode === 'edit');
    if (!hasDateWiz && !hasDrvWiz) return next();

    if (txt.startsWith('/')) {
      dateWizardState.delete(uid);
      if (hasDrvWiz) driverWizardState.delete(uid);
      return next();
    }
    if (txt.toLowerCase() === 'huy' || txt.toLowerCase() === 'hủy') {
      dateWizardState.delete(uid);
      if (hasDrvWiz) driverWizardState.delete(uid);
      return ctx.reply('❎ Đã hủy thao tác.');
    }

    if (hasDateWiz) {
      const key = dateWizardState.get(uid);
      const vnParts = getVnNowParts();
      const tokens = txt.split(/[\s,>→]+/).filter(Boolean);
      const fromVal = parseUserDateToken(tokens[0], vnParts.todayYmd);
      const toVal = tokens.length > 1 ? parseUserDateToken(tokens[1], vnParts.todayYmd) : '';
      if (fromVal === null || toVal === null) {
        return ctx.reply('⚠️ Định dạng ngày chưa đúng. Ví dụ hợp lệ: 13/12 hoặc 13/12 15/12 (hoặc gõ huy).');
      }
      if (fromVal && toVal && fromVal > toVal) {
        return ctx.reply(`⚠️ Ngày bắt đầu (${fromVal}) đang lớn hơn ngày kết thúc (${toVal}). Vui lòng nhập lại.`);
      }
      dateWizardState.delete(uid);
      const cfg = loadConfig();
      const filters = getXuatFilters(cfg);
      filters[key].from = fromVal;
      filters[key].to = toVal;
      cfg.xuatFilters = filters;
      saveConfig(cfg);
      const { text, extra } = buildXuatFilterConfigMessage(key, cfg, vnParts);
      return ctx.reply(text, extra);
    }

    if (drvWiz.mode === 'search') {
      const out = renderDriverSearchReply(uid, txt);
      return ctx.reply(out.text, out.extra);
    }

    if (drvWiz.mode === 'add') {
      const parts = txt.split('|').map((s) => s.trim());
      if (parts.length < 4 || !parts[0] || (!parts[1] && !parts[2]) || !parts[3]) {
        return ctx.reply('⚠️ Thiếu thông tin. Cần ít nhất: Tên Lái Xe | SĐT | Biển số | CCCD (hoặc gõ huy).');
      }
      driverWizardState.delete(uid);
      upsertManualDriver({
        tenTaiXe: parts[0],
        soDienThoai: parts[1] || '',
        bienSoXe: parts[2] || '',
        cccd: parts[3],
        gplx: parts[4] || ''
      });
      return ctx.reply(
        `✅ Đã lưu tài xế <b>${escapeHtml(parts[0])}</b> (CCCD: <code>${escapeHtml(parts[3])}</code>) vào danh bạ!`,
        {
          parse_mode: 'HTML',
          ...Markup.inlineKeyboard([[Markup.button.callback('📒 Mở Danh bạ TX', 'drv_list_all_0')]])
        }
      );
    }

    if (drvWiz.mode === 'edit') {
      const parts = txt.split('|').map((s) => s.trim());
      const t = drvWiz.target;
      driverWizardState.delete(uid);
      const updated = {
        tenTaiXe: t.tenTaiXe,
        soDienThoai: parts[2] || t.soDienThoai || '',
        bienSoXe: parts[3] || t.bienSoXe || '',
        cccd: parts[0] || t.cccd || '',
        gplx: parts[1] !== undefined && parts[1] !== '' ? parts[1] : (t.gplx || '')
      };
      upsertManualDriver(updated);
      return ctx.reply(
        `✅ Đã cập nhật <b>${escapeHtml(updated.tenTaiXe)}</b>:\n• SĐT: <code>${escapeHtml(updated.soDienThoai || '-')}</code> · Xe: <code>${escapeHtml(updated.bienSoXe || '-')}</code>\n• CCCD: <code>${escapeHtml(updated.cccd || '-')}</code> · GPLX: <code>${escapeHtml(updated.gplx || '-')}</code>`,
        {
          parse_mode: 'HTML',
          ...Markup.inlineKeyboard([[Markup.button.callback('📒 Mở Danh bạ TX', 'drv_list_all_0')]])
        }
      );
    }
  });

  bot.action('dash_scan_tomorrow', async (ctx) => {
    await ctx.answerCbQuery('Đang quét Nhập ngày mai...');
    const { tomorrowYmd } = getVnNowParts();
    const res = await runForCustomers(null, tomorrowYmd);
    await ctx.reply(`🔍 <b>Kết quả Nhập ngày mai (${tomorrowYmd})</b>\n\n${res.text}`, { parse_mode: 'HTML' });
  });

  bot.action('dash_scan_today', async (ctx) => {
    await ctx.answerCbQuery('Đang quét Nhập hôm nay...');
    const { todayYmd } = getVnNowParts();
    const res = await runForCustomers(null, todayYmd);
    await ctx.reply(`📅 <b>Kết quả Nhập hôm nay (${todayYmd})</b>\n\n${res.text}`, { parse_mode: 'HTML' });
  });

  bot.action('dash_scan_xuat', async (ctx) => {
    const cfg = loadConfig();
    const vnParts = getVnNowParts();
    const dates = getDefaultXuatDates(cfg, vnParts);
    await ctx.answerCbQuery(`Đang quét Xuất (${dates.join(' & ')})...`);
    const res = await runXuatForCustomers(null, dates);
    await ctx.reply(res.text, { parse_mode: 'HTML' });
  });

  bot.action('dash_add_xuat_type', async (ctx) => {
    await ctx.answerCbQuery();
    const cfg = loadConfig();
    await ctx.editMessageText(
      `📤 <b>THÊM CẤU HÌNH HÀNG XUẤT (${escapeHtml(formatXuatFilterSummary(cfg))})</b>\nChọn cách lọc muốn thêm (ưu tiên: Kho → Khách → Chủ hàng):`,
      {
        parse_mode: 'HTML',
        ...Markup.inlineKeyboard([
          [Markup.button.callback('🏭 Xuất theo Kho đóng (Ưu tiên)', 'dash_add_xkho')],
          [Markup.button.callback('🏢 Xuất theo Khách hàng', 'dash_add_xkhach')],
          [Markup.button.callback('📦 Xuất theo Chủ hàng (VSV, LOG, DPT...)', 'dash_add_xchuhang')],
          [Markup.button.callback('⬅️ Quay lại Menu Xuất', 'dash_back_menux')]
        ])
      }
    ).catch(() => undefined);
  });

  async function openPicker(ctx, fieldName, nhapXuat = 'N') {
    const uid = String(ctx.from?.id || '');
    await ctx.answerCbQuery('Đang tải danh sách từ TMS...');
    try {
      const cfg = loadConfig();
      const { todayYmd, tomorrowYmd } = getVnNowParts();
      const dateLabel = `${todayYmd} & ${tomorrowYmd}`;
      let items;
      if (nhapXuat === 'X' && fieldName === 'chuHang') {
        items = await fetchXuatOwnerOptions([todayYmd, tomorrowYmd], cfg);
      } else if (nhapXuat === 'X') {
        items = await fetchXuatFieldOptions(fieldName, [todayYmd, tomorrowYmd], cfg);
      } else {
        items = await fetchFieldOptions('VSV', fieldName, [todayYmd, tomorrowYmd]);
      }

      const backAction = nhapXuat === 'X' ? 'dash_back_menux' : 'dash_back_menu';
      if (!items.length) {
        return ctx.editMessageText(
          `⚠️ Không tìm thấy dữ liệu ${nhapXuat === 'X' ? `Hàng Xuất (${escapeHtml(formatXuatFilterSummary(cfg))})` : 'Hàng Nhập'} trong hôm nay & ngày mai (${dateLabel}).`,
          Markup.inlineKeyboard([[Markup.button.callback('⬅️ Quay lại Menu', backAction)]])
        );
      }
      wizardState.set(uid, {
        nhapXuat,
        fieldName,
        targetYmd: dateLabel,
        items,
        groups: [],
        selectedName: '',
        selectedChuhang: 'VSV'
      });
      const prefix = nhapXuat === 'X'
        ? (fieldName === 'khoTra' ? 'dxkho' : fieldName === 'chuHang' ? 'dxown' : 'dxkh')
        : (fieldName === 'khoTra' ? 'dkho' : 'dkh');
      const { rows, safePage, totalPages } = buildOptionsKeyboard(items, 0, prefix, nhapXuat === 'X' && fieldName !== 'chuHang', backAction);
      const nxLabel = nhapXuat === 'X' ? `XUẤT (${escapeHtml(formatXuatFilterSummary(cfg))})` : 'NHẬP (VSV)';
      const title = fieldName === 'khoTra'
        ? `🏭 <b>CHỌN KHO ${nxLabel} (ưu tiên):</b>`
        : fieldName === 'chuHang'
          ? `📦 <b>CHỌN CHỦ HÀNG ${nxLabel}:</b>`
          : `🏢 <b>CHỌN KHÁCH HÀNG ${nxLabel}:</b>`;
      await ctx.editMessageText(
        `${title}\n<i>Hôm nay & Mai (${dateLabel}) · Trang ${safePage + 1}/${totalPages} · Tổng ${items.length} mục</i>`,
        { parse_mode: 'HTML', ...Markup.inlineKeyboard(rows) }
      ).catch(() => undefined);
    } catch (err) {
      await ctx.reply(`❌ Lỗi tải danh sách: ${err.message}`);
    }
  }

  bot.action('dash_add_kho', (ctx) => openPicker(ctx, 'khoTra', 'N'));
  bot.action('dash_add_khach', (ctx) => openPicker(ctx, 'khachHang', 'N'));
  bot.action('dash_add_xkho', (ctx) => openPicker(ctx, 'khoTra', 'X'));
  bot.action('dash_add_xkhach', (ctx) => openPicker(ctx, 'khachHang', 'X'));
  bot.action('dash_add_xchuhang', (ctx) => openPicker(ctx, 'chuHang', 'X'));

  bot.action(/^(dkho|dkh|dxkho|dxkh|dxown)_p_(\d+)$/, async (ctx) => {
    const uid = String(ctx.from?.id || '');
    const prefix = ctx.match[1];
    const page = Number(ctx.match[2]);
    const st = wizardState.get(uid);
    if (!st?.items?.length) return ctx.answerCbQuery('Phiên đã hết hạn, bấm lại từ /menu hoặc /menux');
    await ctx.answerCbQuery();
    const backAction = st.nhapXuat === 'X' ? 'dash_back_menux' : 'dash_back_menu';
    const { rows, safePage, totalPages } = buildOptionsKeyboard(st.items, page, prefix, st.nhapXuat === 'X' && st.fieldName !== 'chuHang', backAction);
    const nxLabel = st.nhapXuat === 'X' ? 'XUẤT' : 'NHẬP';
    const title = st.fieldName === 'khoTra'
      ? `🏭 <b>CHỌN KHO ${nxLabel} (ưu tiên):</b>`
      : st.fieldName === 'chuHang'
        ? `📦 <b>CHỌN CHỦ HÀNG ${nxLabel}:</b>`
        : `🏢 <b>CHỌN KHÁCH HÀNG ${nxLabel}:</b>`;
    await ctx.editMessageText(
      `${title}\n<i>Hôm nay & Mai (${st.targetYmd || ''}) · Trang ${safePage + 1}/${totalPages} · Tổng ${st.items.length} mục</i>`,
      { parse_mode: 'HTML', ...Markup.inlineKeyboard(rows) }
    ).catch(() => undefined);
  });

  bot.action(/^(dkho|dkh|dxkho|dxkh|dxown)_sel_(\d+)$/, async (ctx) => {
    const uid = String(ctx.from?.id || '');
    const idx = Number(ctx.match[2]);
    const st = wizardState.get(uid);
    const chosen = st?.items?.[idx];
    if (!chosen) return ctx.answerCbQuery('Phiên đã hết hạn, bấm lại từ /menu hoặc /menux');

    await ctx.answerCbQuery('Đang tải nhóm Zalo...');
    try {
      const groups = await fetchZaloGroups(pushUrl);
      const backAction = st.nhapXuat === 'X' ? 'dash_back_menux' : 'dash_back_menu';
      if (!groups.length) {
        return ctx.editMessageText(
          '⚠️ Chưa tìm thấy nhóm Zalo nào.',
          Markup.inlineKeyboard([[Markup.button.callback('⬅️ Quay lại Menu', backAction)]])
        );
      }
      st.selectedName = st.fieldName === 'chuHang' ? '' : chosen.name;
      st.selectedDisplay = chosen.name;
      st.selectedChuhang = chosen.chuhang || 'VSV';
      st.groups = groups;
      const { rows, safePage, totalPages } = buildGroupsKeyboard(groups, 0, backAction);
      const kind = st.fieldName === 'khoTra' ? 'Kho' : st.fieldName === 'chuHang' ? 'Chủ hàng' : 'Khách hàng';
      const nx = st.nhapXuat === 'X' ? 'HÀNG XUẤT' : 'HÀNG NHẬP';
      await ctx.editMessageText(
        `✅ [${nx}] Đã chọn ${kind}: <b>[${escapeHtml(st.selectedChuhang)}] ${escapeHtml(chosen.name)}</b>\n\n💬 <b>CHỌN NHÓM ZALO ĐỂ GÁN:</b>\n<i>Trang ${safePage + 1}/${totalPages}</i>`,
        { parse_mode: 'HTML', ...Markup.inlineKeyboard(rows) }
      ).catch(() => undefined);
    } catch (err) {
      await ctx.reply(`❌ Lỗi lấy nhóm Zalo: ${err.message}`);
    }
  });

  bot.action(/^dgrp_p_(\d+)$/, async (ctx) => {
    const uid = String(ctx.from?.id || '');
    const page = Number(ctx.match[1]);
    const st = wizardState.get(uid);
    if (!st?.groups?.length) return ctx.answerCbQuery('Phiên đã hết hạn, bấm lại từ /menu hoặc /menux');
    await ctx.answerCbQuery();
    const backAction = st.nhapXuat === 'X' ? 'dash_back_menux' : 'dash_back_menu';
    const { rows, safePage, totalPages } = buildGroupsKeyboard(st.groups, page, backAction);
    const kind = st.fieldName === 'khoTra' ? 'Kho' : st.fieldName === 'chuHang' ? 'Chủ hàng' : 'Khách hàng';
    await ctx.editMessageText(
      `✅ Đã chọn ${kind}: <b>${escapeHtml(st.selectedDisplay || st.selectedChuhang)}</b>\n\n💬 <b>CHỌN NHÓM ZALO ĐỂ GÁN:</b>\n<i>Trang ${safePage + 1}/${totalPages}</i>`,
      { parse_mode: 'HTML', ...Markup.inlineKeyboard(rows) }
    ).catch(() => undefined);
  });

  bot.action(/^dgrp_sel_(\d+)$/, async (ctx) => {
    const uid = String(ctx.from?.id || '');
    const idx = Number(ctx.match[1]);
    const st = wizardState.get(uid);
    const grp = st?.groups?.[idx];
    if (!st || !grp || (st.fieldName !== 'chuHang' && !st.selectedName)) {
      return ctx.answerCbQuery('Phiên đã hết hạn, bấm lại từ /menu hoặc /menux');
    }

    const chuhang = st.selectedChuhang || 'VSV';
    const nhapXuat = st.nhapXuat || 'N';
    const filterFieldSave = st.fieldName === 'khoTra' ? 'khoTra' : 'khachHang';
    const khachFilterSave = st.fieldName === 'chuHang' ? '' : st.selectedName;
    const cfg = loadConfig();
    const matchIdx = cfg.customers.findIndex(
      (c) =>
        (c.nhapXuat || 'N') === nhapXuat &&
        c.chuhang.toUpperCase() === chuhang.toUpperCase() &&
        c.zaloId === grp.zaloId &&
        (c.filterField || 'khachHang') === filterFieldSave &&
        (c.khachFilter || '').toLowerCase() === khachFilterSave.toLowerCase()
    );
    const item = {
      nhapXuat,
      chuhang,
      zaloId: grp.zaloId,
      zaloName: grp.name || grp.zaloId,
      khachFilter: khachFilterSave,
      ...(st.fieldName === 'khoTra' ? { filterField: 'khoTra' } : {}),
      enabled: true
    };
    if (matchIdx >= 0) cfg.customers[matchIdx] = item;
    else cfg.customers.push(item);

    // Neu them Hang Xuat -> kich hoat quet ngay o chu ky 5p ke tiep
    if (nhapXuat === 'X' && cfg.xuatEnabled !== false) {
      cfg.xuatNextCheckAt = Date.now() + 2000;
    }
    saveConfig(cfg);

    await ctx.answerCbQuery('Đã lưu thành công!');
    const nxTag = nhapXuat === 'X' ? '📤 HÀNG XUẤT' : '📥 HÀNG NHẬP';
    const tag = st.fieldName === 'khoTra'
      ? ' [Kho - Ưu tiên]'
      : st.fieldName === 'chuHang'
        ? ' [Toàn bộ Chủ hàng]'
        : ' [Khách hàng]';
    const addMoreBtn = nhapXuat === 'X'
      ? Markup.button.callback('➕ Thêm Xuất khác', 'dash_add_xuat_type')
      : (st.fieldName === 'khoTra'
          ? Markup.button.callback('➕ Thêm Kho Nhập khác', 'dash_add_kho')
          : Markup.button.callback('➕ Thêm Khách Nhập khác', 'dash_add_khach'));
    const mgrAction = nhapXuat === 'X' ? 'dash_mgr_X_0' : 'dash_mgr_N_0';
    const backAction = nhapXuat === 'X' ? 'dash_back_menux' : 'dash_back_menu';

    await ctx.editMessageText(
      `🎉 <b>ĐÃ GÁN THÀNH CÔNG (${nxTag})!</b>\n\n` +
      `• Chủ hàng: <code>${escapeHtml(chuhang)}</code>\n` +
      `• Mục: <b>${escapeHtml(st.selectedDisplay || chuhang)}</b>${tag}\n` +
      `• Nhóm Zalo: <b>${escapeHtml(item.zaloName)}</b>\n` +
      `• Zalo ID: <code>${item.zaloId}</code>`,
      {
        parse_mode: 'HTML',
        ...Markup.inlineKeyboard([
          [addMoreBtn],
          [Markup.button.callback(nhapXuat === 'X' ? '👥 Quản lý / Xóa Xuất' : '👥 Quản lý / Xóa Nhập', mgrAction)],
          [Markup.button.callback(nhapXuat === 'X' ? '⬅️ Quay lại Menu Xuất' : '⬅️ Quay lại Menu Nhập', backAction)]
        ])
      }
    ).catch(() => undefined);
  });

  async function renderManager(ctx, scope, page) {
    const cfg = loadConfig();
    const { rows, safePage, totalPages, count } = buildManagerKeyboard(cfg, page, scope);
    const backAction = scope === 'X' ? 'dash_back_menux' : 'dash_back_menu';
    const label = scope === 'X' ? 'HÀNG XUẤT [X]' : 'HÀNG NHẬP [N]';
    if (!count) {
      return ctx.editMessageText(
        `Chưa có cấu hình ${label} nào.`,
        Markup.inlineKeyboard([[Markup.button.callback('⬅️ Quay lại Menu', backAction)]])
      ).catch(() => undefined);
    }
    await ctx.editMessageText(
      `👥 <b>QUẢN LÝ ${label}</b> (Trang ${safePage + 1}/${totalPages})\n<i>Bấm tên để Bật/Tắt · Bấm 🗑 để Xóa</i>`,
      { parse_mode: 'HTML', ...Markup.inlineKeyboard(rows) }
    ).catch(() => undefined);
  }

  bot.action('dash_mgr_0', async (ctx) => {
    await ctx.answerCbQuery();
    await renderManager(ctx, 'N', 0);
  });

  bot.action(/^dash_mgr_(N|X)_(\d+)$/, async (ctx) => {
    const scope = ctx.match[1];
    const page = Number(ctx.match[2]);
    await ctx.answerCbQuery();
    await renderManager(ctx, scope, page);
  });

  bot.action(/^dmgr_tog_(N|X)_(\d+)_(\d+)$/, async (ctx) => {
    const scope = ctx.match[1];
    const page = Number(ctx.match[2]);
    const idx = Number(ctx.match[3]);
    const cfg = loadConfig();
    const item = cfg.customers[idx];
    if (!item) return ctx.answerCbQuery('Không tìm thấy');
    item.enabled = item.enabled === false;
    saveConfig(cfg);
    await ctx.answerCbQuery(item.enabled ? 'Đã bật' : 'Đã tắt');
    const { rows } = buildManagerKeyboard(cfg, page, scope);
    await ctx.editMessageReplyMarkup(Markup.inlineKeyboard(rows).reply_markup).catch(() => undefined);
  });

  bot.action(/^dmgr_ask_(N|X)_(\d+)_(\d+)$/, async (ctx) => {
    const scope = ctx.match[1];
    const page = Number(ctx.match[2]);
    const idx = Number(ctx.match[3]);
    const cfg = loadConfig();
    const item = cfg.customers[idx];
    if (!item) return ctx.answerCbQuery('Không tìm thấy');
    await ctx.answerCbQuery();
    const nx = item.nhapXuat === 'X' ? '[XUẤT]' : '[NHẬP]';
    const tag = item.filterField === 'khoTra' ? ' [Kho]' : '';
    await ctx.editMessageText(
      `⚠️ <b>Xác nhận xóa mục #${idx + 1}?</b>\n\n` +
      `• ${nx} <b>[${escapeHtml(item.chuhang)}] ${escapeHtml(item.khachFilter || item.chuhang)}${tag}</b>\n` +
      `• Nhóm Zalo: ${escapeHtml(item.zaloName || item.zaloId)}`,
      {
        parse_mode: 'HTML',
        ...Markup.inlineKeyboard([
          [
            Markup.button.callback('✅ Xác nhận xóa', `dmgr_del_${scope}_${page}_${idx}`),
            Markup.button.callback('❌ Hủy', `dash_mgr_${scope}_${page}`)
          ]
        ])
      }
    ).catch(() => undefined);
  });

  bot.action(/^dmgr_del_(N|X)_(\d+)_(\d+)$/, async (ctx) => {
    const scope = ctx.match[1];
    const page = Number(ctx.match[2]);
    const idx = Number(ctx.match[3]);
    const cfg = loadConfig();
    const removed = cfg.customers.splice(idx, 1)[0];
    saveConfig(cfg);
    await ctx.answerCbQuery(removed ? `Đã xóa ${removed.khachFilter || removed.chuhang}` : 'Đã xóa');
    await renderManager(ctx, scope, page);
  });
}
