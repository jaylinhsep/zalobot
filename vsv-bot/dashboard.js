import { Markup } from 'telegraf';

export function buildDashboardMessage(cfg, vnParts) {
  const enabledCount = cfg.customers.filter((c) => c.enabled !== false).length;
  const totalCount = cfg.customers.length;

  let statusLine = '⚪ Đang nghỉ';
  let watchLine = 'Không';

  if (cfg.nextCheckAt > 0 && cfg.activeTargetDate) {
    const vnTime = new Intl.DateTimeFormat('vi-VN', {
      timeZone: 'Asia/Ho_Chi_Minh',
      hour: '2-digit',
      minute: '2-digit'
    }).format(new Date(cfg.nextCheckAt));
    statusLine = `🟢 Đang theo dõi (check lại lúc ${vnTime})`;
    watchLine = cfg.activeTargetDate;
  }

  const text = [
    '🎛 <b>BẢNG ĐIỀU KHIỂN VSV-BOT</b>',
    `• Hôm nay: <code>${vnParts.todayYmd}</code> | Mai: <code>${vnParts.tomorrowYmd}</code>`,
    `• Giờ tự động: <code>${cfg.schedule}</code> (VN) | Lặp: <code>15p</code>`,
    `• Trạng thái: ${statusLine}`,
    `• Đang theo dõi: <b>${watchLine}</b>`,
    `• Khách bật: <b>${enabledCount}/${totalCount}</b>`
  ].join('\n');

  const keyboard = Markup.inlineKeyboard([
    [
      Markup.button.callback('🔍 Quét ngày mai', 'dash_scan_tomorrow'),
      Markup.button.callback('📅 Quét hôm nay', 'dash_scan_today')
    ],
    [
      Markup.button.callback('➕ Thêm khách (Kho trả PO)', 'dash_add_kho'),
      Markup.button.callback('👥 Bật/Tắt khách', 'dash_toggle_list')
    ],
    [
      Markup.button.callback('⏹ Dừng lặp 15p', 'dash_stop_loop'),
      Markup.button.callback('🔄 Làm mới', 'dash_refresh')
    ]
  ]);

  return { text, extra: { parse_mode: 'HTML', ...keyboard } };
}

export function registerDashboardActions(bot, deps) {
  const { loadConfig, saveConfig, getVnNowParts, runForCustomers, pushUrl } = deps;

  bot.command('menu', async (ctx) => {
    const { text, extra } = buildDashboardMessage(loadConfig(), getVnNowParts());
    await ctx.reply(text, extra);
  });

  bot.action('dash_refresh', async (ctx) => {
    await ctx.answerCbQuery('Đã làm mới');
    const { text, extra } = buildDashboardMessage(loadConfig(), getVnNowParts());
    await ctx.editMessageText(text, extra).catch(() => undefined);
  });

  bot.action('dash_stop_loop', async (ctx) => {
    const cfg = loadConfig();
    cfg.nextCheckAt = 0;
    cfg.activeTargetDate = '';
    saveConfig(cfg);
    await ctx.answerCbQuery('Đã dừng lặp 15p');
    const { text, extra } = buildDashboardMessage(cfg, getVnNowParts());
    await ctx.editMessageText(text, extra).catch(() => undefined);
  });

  bot.action('dash_scan_tomorrow', async (ctx) => {
    await ctx.answerCbQuery('Đang quét ngày mai...');
    const { tomorrowYmd } = getVnNowParts();
    const res = await runForCustomers(null, tomorrowYmd);
    await ctx.reply(`🔍 <b>Kết quả quét ngày mai (${tomorrowYmd})</b>\n\n${res.text}`, { parse_mode: 'HTML' });
  });

  bot.action('dash_scan_today', async (ctx) => {
    await ctx.answerCbQuery('Đang quét hôm nay...');
    const { todayYmd } = getVnNowParts();
    const res = await runForCustomers(null, todayYmd);
    await ctx.reply(`📅 <b>Kết quả quét hôm nay (${todayYmd})</b>\n\n${res.text}`, { parse_mode: 'HTML' });
  });

  bot.action('dash_add_kho', async (ctx) => {
    await ctx.answerCbQuery();
    let groupHint = '';
    try {
      const r = await fetch(`${pushUrl}/groups`);
      const d = await r.json();
      if (d.ok && Array.isArray(d.groups) && d.groups.length) {
        groupHint = '\n\n📋 Một số nhóm Zalo:\n' +
          d.groups.slice(0, 15).map((g) => `• ${g.name}: <code>${g.zaloId}</code>`).join('\n');
      }
    } catch {}
    await ctx.reply(
      '➕ <b>Thêm nhóm ưu tiên theo Kho trả PO:</b>\n' +
      'Dùng lệnh:\n<code>/addkho VSV &lt;zaloId&gt; &lt;từ_khóa_kho&gt;</code>\n\n' +
      'Ví dụ:\n<code>/addkho VSV 3708084055492340286 Cty Sơn Kenny</code>\n\n' +
      '💡 Xem danh sách kho ngày mai bằng lệnh: <code>/kho VSV</code>' +
      groupHint,
      { parse_mode: 'HTML' }
    );
  });

  bot.action('dash_toggle_list', async (ctx) => {
    await ctx.answerCbQuery();
    const cfg = loadConfig();
    if (!cfg.customers.length) {
      return ctx.reply('Chưa có khách hàng nào. Dùng /add hoặc /addkho để thêm.');
    }
    const buttons = cfg.customers.map((c, idx) => {
      const icon = c.enabled === false ? '❌' : '✅';
      const tag = c.filterField === 'khoTra' ? ' [Kho]' : '';
      const label = `${icon} ${idx + 1}. ${c.khachFilter || c.chuhang}${tag}`;
      return [Markup.button.callback(label.slice(0, 60), `dash_toggle_${idx}`)];
    });
    buttons.push([Markup.button.callback('⬅️ Quay lại Menu', 'dash_back_menu')]);
    await ctx.editMessageText(
      '👥 <b>Bấm vào từng khách để Bật / Tắt:</b>',
      { parse_mode: 'HTML', ...Markup.inlineKeyboard(buttons) }
    ).catch(() => undefined);
  });

  bot.action(/^dash_toggle_(\d+)$/, async (ctx) => {
    const idx = Number(ctx.match[1]);
    const cfg = loadConfig();
    const item = cfg.customers[idx];
    if (!item) return ctx.answerCbQuery('Không tìm thấy');
    item.enabled = item.enabled === false;
    saveConfig(cfg);
    await ctx.answerCbQuery(item.enabled ? 'Đã bật' : 'Đã tắt');

    const buttons = cfg.customers.map((c, i) => {
      const icon = c.enabled === false ? '❌' : '✅';
      const tag = c.filterField === 'khoTra' ? ' [Kho]' : '';
      const label = `${icon} ${i + 1}. ${c.khachFilter || c.chuhang}${tag}`;
      return [Markup.button.callback(label.slice(0, 60), `dash_toggle_${i}`)];
    });
    buttons.push([Markup.button.callback('⬅️ Quay lại Menu', 'dash_back_menu')]);
    await ctx.editMessageReplyMarkup(Markup.inlineKeyboard(buttons).reply_markup).catch(() => undefined);
  });

  bot.action('dash_back_menu', async (ctx) => {
    await ctx.answerCbQuery();
    const { text, extra } = buildDashboardMessage(loadConfig(), getVnNowParts());
    await ctx.editMessageText(text, extra).catch(() => undefined);
  });
}
