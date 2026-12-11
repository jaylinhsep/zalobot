import { Markup } from 'telegraf';

const PAGE_SIZE = 8;
const MGR_PAGE_SIZE = 8;
const XUAT_API_URL = 'https://huuhoanet.jaywoodstore.workers.dev/?refresh=1';
const XUAT_40_START_DATE = '2026-12-12';
const wizardState = new Map();

function matchXuatPickerRow(r, loaiContFilter = "20' + 40'VS") {
  const f = String(loaiContFilter || "20' + 40'VS").toUpperCase();
  if (f === 'ALL') return true;
  const lc = String(r.loaiCont || '').toUpperCase();
  const ngay = String(r.ngayTraHang || '').trim();
  const dvv = String(r.donViVc || '').trim().toUpperCase();
  if (lc.includes('20')) return true;
  if (lc.includes('40') && f.includes('40')) {
    return ngay >= XUAT_40_START_DATE && dvv === 'VIETSUN';
  }
  return false;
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

async function fetchXuatFieldOptions(fieldName, targetDates, loaiContFilter = "20' + 40'VS") {
  const dateSet = new Set(Array.isArray(targetDates) ? targetDates : [targetDates]);
  const res = await fetch(XUAT_API_URL, { cache: 'no-store', signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (!data.ok) throw new Error(data.error || 'API error');

  const counts = new Map();
  for (const r of data.rows || []) {
    if (!dateSet.has(String(r.ngayTraHang || '').trim())) continue;
    if (String(r.nhapXuat || '').trim().toUpperCase() !== 'X') continue;
    if (!matchXuatPickerRow(r, loaiContFilter)) continue;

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

async function fetchXuatOwnerOptions(targetDates, loaiContFilter = "20' + 40'VS") {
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
    if (!matchXuatPickerRow(r, loaiContFilter)) continue;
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
  const xuatAll = cfg.customers.filter((c) => c.nhapXuat === 'X');
  const xuatOn = xuatAll.filter((c) => c.enabled !== false).length;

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

  let xuatStatus = '⚪ Đang tắt';
  if (cfg.xuatEnabled !== false) {
    if (xuatOn === 0) {
      xuatStatus = '🟡 Bật (chưa có khách Xuất)';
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
    ? ` · Nhóm BC: <b>${escapeHtml(cfg.xuatReportChatTitle || cfg.xuatReportChatId)}</b>`
    : ' · Nhóm BC: <i>Admin</i>';
  const skipTodayNote =
    cfg.xuatSkipDate === vnParts.todayYmd ? ` · <i>Đang tắt quét Hôm nay</i>` : '';

  const text = [
    '🎛 <b>BẢNG ĐIỀU KHIỂN VSV-BOT</b>',
    `• Hôm nay: <code>${vnParts.todayYmd}</code> | Mai: <code>${vnParts.tomorrowYmd}</code>`,
    `• 📥 <b>Nhập (N):</b> <code>${cfg.schedule}</code> · ${nhapStatus} (theo dõi: <b>${watchLine}</b>) · <b>${nhapOn}/${nhapAll.length}</b>`,
    `• 📤 <b>Xuất (X · ${escapeHtml(cfg.xuatLoaiCont || "20'")}):</b> ${xuatStatus} · <b>${xuatOn}/${xuatAll.length}</b>${xuatTarget}${skipTodayNote}`
  ].join('\n');

  const xuatToggleLabel = cfg.xuatEnabled !== false ? '⏸ Tắt Xuất 5p' : '▶️ Bật Xuất 5p';
  const xuatScanLabel =
    cfg.xuatSkipDate === vnParts.todayYmd ? '📤 Xuất: Quét Mai' : '📤 Xuất: Quét Nay+Mai';

  const keyboard = Markup.inlineKeyboard([
    [
      Markup.button.callback('🔍 Nhập: Quét mai', 'dash_scan_tomorrow'),
      Markup.button.callback('📅 Nhập: Quét nay', 'dash_scan_today')
    ],
    [
      Markup.button.callback(xuatScanLabel, 'dash_scan_xuat'),
      Markup.button.callback(xuatToggleLabel, 'dash_toggle_xuat')
    ],
    [
      Markup.button.callback('⏪ Thu hồi Xuất / Tắt Hôm nay', 'dash_recall_xuat')
    ],
    [
      Markup.button.callback('➕ Nhập: Kho trả', 'dash_add_kho'),
      Markup.button.callback('➕ Nhập: Khách hàng', 'dash_add_khach')
    ],
    [
      Markup.button.callback('➕ Xuất: Thêm Kho/Khách', 'dash_add_xuat_type')
    ],
    [
      Markup.button.callback('👥 Quản lý / Xóa (Nhập & Xuất)', 'dash_mgr_0')
    ],
    [
      Markup.button.callback('⏹ Dừng lặp Nhập 15p', 'dash_stop_loop'),
      Markup.button.callback('🔄 Làm mới', 'dash_refresh')
    ]
  ]);

  return { text, extra: { parse_mode: 'HTML', ...keyboard } };
}

function buildOptionsKeyboard(items, page, prefix, showOwner = false) {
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
  rows.push([Markup.button.callback('⬅️ Quay lại Menu', 'dash_back_menu')]);

  return { rows, safePage, totalPages };
}

function buildGroupsKeyboard(groups, page) {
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
  rows.push([Markup.button.callback('⬅️ Quay lại Menu', 'dash_back_menu')]);

  return { rows, safePage, totalPages };
}

function buildManagerKeyboard(cfg, page) {
  const totalPages = Math.max(1, Math.ceil(cfg.customers.length / MGR_PAGE_SIZE));
  const safePage = Math.max(0, Math.min(page, totalPages - 1));
  const slice = cfg.customers.slice(safePage * MGR_PAGE_SIZE, (safePage + 1) * MGR_PAGE_SIZE);

  const rows = slice.map((c, idx) => {
    const realIdx = safePage * MGR_PAGE_SIZE + idx;
    const icon = c.enabled === false ? '❌' : '✅';
    const nx = c.nhapXuat === 'X' ? '[X]' : '[N]';
    const tag = c.filterField === 'khoTra' ? '(Kho)' : '';
    const label = `${icon}${nx} ${realIdx + 1}. ${c.khachFilter || c.chuhang}${tag}`;
    return [
      Markup.button.callback(label.slice(0, 44), `dmgr_tog_${safePage}_${realIdx}`),
      Markup.button.callback('🗑 Xóa', `dmgr_ask_${safePage}_${realIdx}`)
    ];
  });

  const nav = [];
  if (safePage > 0) nav.push(Markup.button.callback('◀️ Trước', `dash_mgr_${safePage - 1}`));
  if (safePage < totalPages - 1) nav.push(Markup.button.callback('Sau ▶️', `dash_mgr_${safePage + 1}`));
  if (nav.length) rows.push(nav);
  rows.push([Markup.button.callback('⬅️ Quay lại Menu', 'dash_back_menu')]);

  return { rows, safePage, totalPages };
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
        [Markup.button.callback('⬅️ Quay lại Menu', 'dash_back_menu')]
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
    buttons.push([Markup.button.callback('⏪ Menu Thu hồi', 'dash_recall_xuat'), Markup.button.callback('🏠 Menu chính', 'dash_back_menu')]);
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
    const { text, extra } = buildDashboardMessage(cfg, getVnNowParts());
    await ctx.editMessageText(text, extra).catch(() => undefined);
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
    await ctx.editMessageText(
      '📤 <b>THÊM CẤU HÌNH HÀNG XUẤT (Cont 20\' + 40\' VS)</b>\nChọn cách lọc muốn thêm (ưu tiên: Kho → Khách → Chủ hàng):',
      {
        parse_mode: 'HTML',
        ...Markup.inlineKeyboard([
          [Markup.button.callback('🏭 Xuất theo Kho đóng (Ưu tiên)', 'dash_add_xkho')],
          [Markup.button.callback('🏢 Xuất theo Khách hàng', 'dash_add_xkhach')],
          [Markup.button.callback('📦 Xuất theo Chủ hàng (VSV, LOG, DPT...)', 'dash_add_xchuhang')],
          [Markup.button.callback('⬅️ Quay lại Menu', 'dash_back_menu')]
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
        items = await fetchXuatOwnerOptions([todayYmd, tomorrowYmd], cfg.xuatLoaiCont || "20'");
      } else if (nhapXuat === 'X') {
        items = await fetchXuatFieldOptions(fieldName, [todayYmd, tomorrowYmd], cfg.xuatLoaiCont || "20'");
      } else {
        items = await fetchFieldOptions('VSV', fieldName, [todayYmd, tomorrowYmd]);
      }

      if (!items.length) {
        return ctx.editMessageText(
          `⚠️ Không tìm thấy dữ liệu ${nhapXuat === 'X' ? 'Hàng Xuất (20\')' : 'Hàng Nhập'} trong hôm nay & ngày mai (${dateLabel}).`,
          Markup.inlineKeyboard([[Markup.button.callback('⬅️ Quay lại Menu', 'dash_back_menu')]])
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
      const { rows, safePage, totalPages } = buildOptionsKeyboard(items, 0, prefix, nhapXuat === 'X' && fieldName !== 'chuHang');
      const nxLabel = nhapXuat === 'X' ? `XUẤT (Cont ${cfg.xuatLoaiCont || "20'"})` : 'NHẬP (VSV)';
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
    if (!st?.items?.length) return ctx.answerCbQuery('Phiên đã hết hạn, bấm lại từ /menu');
    await ctx.answerCbQuery();
    const { rows, safePage, totalPages } = buildOptionsKeyboard(st.items, page, prefix, st.nhapXuat === 'X' && st.fieldName !== 'chuHang');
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
    if (!chosen) return ctx.answerCbQuery('Phiên đã hết hạn, bấm lại từ /menu');

    await ctx.answerCbQuery('Đang tải nhóm Zalo...');
    try {
      const groups = await fetchZaloGroups(pushUrl);
      if (!groups.length) {
        return ctx.editMessageText(
          '⚠️ Chưa tìm thấy nhóm Zalo nào.',
          Markup.inlineKeyboard([[Markup.button.callback('⬅️ Quay lại Menu', 'dash_back_menu')]])
        );
      }
      st.selectedName = st.fieldName === 'chuHang' ? '' : chosen.name;
      st.selectedDisplay = chosen.name;
      st.selectedChuhang = chosen.chuhang || 'VSV';
      st.groups = groups;
      const { rows, safePage, totalPages } = buildGroupsKeyboard(groups, 0);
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
    if (!st?.groups?.length) return ctx.answerCbQuery('Phiên đã hết hạn, bấm lại từ /menu');
    await ctx.answerCbQuery();
    const { rows, safePage, totalPages } = buildGroupsKeyboard(st.groups, page);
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
      return ctx.answerCbQuery('Phiên đã hết hạn, bấm lại từ /menu');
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
          [Markup.button.callback('👥 Quản lý / Xóa khách', 'dash_mgr_0')],
          [Markup.button.callback('⬅️ Quay lại Menu', 'dash_back_menu')]
        ])
      }
    ).catch(() => undefined);
  });

  bot.action(/^dash_mgr_(\d+)$/, async (ctx) => {
    const page = Number(ctx.match[1]);
    await ctx.answerCbQuery();
    const cfg = loadConfig();
    if (!cfg.customers.length) {
      return ctx.editMessageText(
        'Chưa có khách hàng / kho nào.',
        Markup.inlineKeyboard([[Markup.button.callback('⬅️ Quay lại Menu', 'dash_back_menu')]])
      ).catch(() => undefined);
    }
    const { rows, safePage, totalPages } = buildManagerKeyboard(cfg, page);
    await ctx.editMessageText(
      `👥 <b>QUẢN LÝ NHẬP [N] & XUẤT [X]</b> (Trang ${safePage + 1}/${totalPages})\n<i>Bấm tên để Bật/Tắt · Bấm 🗑 để Xóa</i>`,
      { parse_mode: 'HTML', ...Markup.inlineKeyboard(rows) }
    ).catch(() => undefined);
  });

  bot.action(/^dmgr_tog_(\d+)_(\d+)$/, async (ctx) => {
    const page = Number(ctx.match[1]);
    const idx = Number(ctx.match[2]);
    const cfg = loadConfig();
    const item = cfg.customers[idx];
    if (!item) return ctx.answerCbQuery('Không tìm thấy');
    item.enabled = item.enabled === false;
    saveConfig(cfg);
    await ctx.answerCbQuery(item.enabled ? 'Đã bật' : 'Đã tắt');
    const { rows } = buildManagerKeyboard(cfg, page);
    await ctx.editMessageReplyMarkup(Markup.inlineKeyboard(rows).reply_markup).catch(() => undefined);
  });

  bot.action(/^dmgr_ask_(\d+)_(\d+)$/, async (ctx) => {
    const page = Number(ctx.match[1]);
    const idx = Number(ctx.match[2]);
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
            Markup.button.callback('✅ Xác nhận xóa', `dmgr_del_${page}_${idx}`),
            Markup.button.callback('❌ Hủy', `dash_mgr_${page}`)
          ]
        ])
      }
    ).catch(() => undefined);
  });

  bot.action(/^dmgr_del_(\d+)_(\d+)$/, async (ctx) => {
    const page = Number(ctx.match[1]);
    const idx = Number(ctx.match[2]);
    const cfg = loadConfig();
    const removed = cfg.customers.splice(idx, 1)[0];
    saveConfig(cfg);
    await ctx.answerCbQuery(removed ? `Đã xóa ${removed.khachFilter || removed.chuhang}` : 'Đã xóa');
    if (!cfg.customers.length) {
      return ctx.editMessageText(
        '🗑 Đã xóa hết. Chưa có khách hàng / kho nào.',
        Markup.inlineKeyboard([[Markup.button.callback('⬅️ Quay lại Menu', 'dash_back_menu')]])
      ).catch(() => undefined);
    }
    const { rows, safePage, totalPages } = buildManagerKeyboard(cfg, page);
    await ctx.editMessageText(
      `👥 <b>QUẢN LÝ NHẬP [N] & XUẤT [X]</b> (Trang ${safePage + 1}/${totalPages})\n<i>Bấm tên để Bật/Tắt · Bấm 🗑 để Xóa</i>`,
      { parse_mode: 'HTML', ...Markup.inlineKeyboard(rows) }
    ).catch(() => undefined);
  });
}
