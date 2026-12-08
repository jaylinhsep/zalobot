import fs from 'fs';
import path from 'path';

const targetDir = path.resolve(process.argv[2] || '/root/zalo-tg');
if (!fs.existsSync(path.join(targetDir, 'package.json'))) {
  console.error(`[apply] Khong tim thay zalo-tg tai: ${targetDir}`);
  process.exit(1);
}

// 1. Write src/localPush.ts (khong gui ban sao vao Telegram Topic, ho tro /groups, /send, /recall)
const localPushTs = `import http from 'http';
import { store } from './store.js';
import type { getZaloApi } from './zalo/client.js';

type ApiGetter = () => Awaited<ReturnType<typeof getZaloApi>> | null;

export function startLocalPushServer(getApi: ApiGetter, port = 3005): void {
  const server = http.createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    const url = req.url || '/';

    if (req.method === 'GET' && url === '/groups') {
      try {
        const api = getApi();
        const topicByZalo = new Map<string, number>();
        const groupsMap = new Map<string, { zaloId: string; name: string; topicId?: number }>();

        for (const entry of store.all()) {
          if (entry.type === 1) {
            topicByZalo.set(entry.zaloId, entry.topicId);
            groupsMap.set(entry.zaloId, { zaloId: entry.zaloId, name: entry.name, topicId: entry.topicId });
          }
        }

        if (api) {
          const allGroups = (await api.getAllGroups().catch(() => null)) as { gridVerMap?: Record<string, string> } | null;
          const ids = Object.keys(allGroups?.gridVerMap ?? {});
          for (const gid of ids) {
            if (!groupsMap.has(gid)) {
              let name = gid;
              try {
                const info = (await api.getGroupInfo(gid)) as { gridInfoMap?: Record<string, { name?: string }> };
                name = info?.gridInfoMap?.[gid]?.name || gid;
              } catch {}
              groupsMap.set(gid, { zaloId: gid, name, topicId: topicByZalo.get(gid) });
            }
          }
        }

        res.writeHead(200);
        res.end(JSON.stringify({ ok: true, groups: [...groupsMap.values()] }));
      } catch (err) {
        res.writeHead(500);
        res.end(JSON.stringify({ ok: false, error: String(err) }));
      }
      return;
    }

    if (req.method === 'POST' && url === '/send') {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', async () => {
        try {
          const api = getApi();
          if (!api) {
            res.writeHead(503);
            res.end(JSON.stringify({ ok: false, error: 'Zalo chua dang nhap' }));
            return;
          }
          const { zaloId, type, text } = JSON.parse(body || '{}') as { zaloId?: string; type?: number; text?: string };
          if (!zaloId || !text) {
            res.writeHead(400);
            res.end(JSON.stringify({ ok: false, error: 'Thieu zaloId hoac text' }));
            return;
          }
          const threadType: 0 | 1 = type === 0 ? 0 : 1;
          const sendResult = (await api.sendMessage({ msg: text }, String(zaloId), threadType)) as {
            message?: { msgId?: number | string; cliMsgId?: number | string };
          };
          const msgId = sendResult?.message?.msgId ?? null;
          const cliMsgId = sendResult?.message?.cliMsgId ?? 0;

          res.writeHead(200);
          res.end(JSON.stringify({ ok: true, msgId, cliMsgId }));
        } catch (err) {
          res.writeHead(500);
          res.end(JSON.stringify({ ok: false, error: String(err) }));
        }
      });
      return;
    }

    if (req.method === 'POST' && url === '/recall') {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', async () => {
        try {
          const api = getApi();
          if (!api) {
            res.writeHead(503);
            res.end(JSON.stringify({ ok: false, error: 'Zalo chua dang nhap' }));
            return;
          }
          const { zaloId, type, msgId, cliMsgId } = JSON.parse(body || '{}') as {
            zaloId?: string; type?: number; msgId?: number | string; cliMsgId?: number | string;
          };
          if (!zaloId || msgId == null) {
            res.writeHead(400);
            res.end(JSON.stringify({ ok: false, error: 'Thieu zaloId hoac msgId' }));
            return;
          }
          const threadType: 0 | 1 = type === 0 ? 0 : 1;
          await api.undo(
            { msgId: Number(msgId), cliMsgId: Number(cliMsgId || 0) },
            String(zaloId),
            threadType,
          );
          res.writeHead(200);
          res.end(JSON.stringify({ ok: true }));
        } catch (err) {
          res.writeHead(500);
          res.end(JSON.stringify({ ok: false, error: String(err) }));
        }
      });
      return;
    }

    res.writeHead(404);
    res.end(JSON.stringify({ ok: false, error: 'Not found' }));
  });

  server.listen(port, '127.0.0.1', () => {
    console.log(\`[LocalPush] Listening on http://127.0.0.1:\${port}\`);
  });
}
`;
fs.writeFileSync(path.join(targetDir, 'src', 'localPush.ts'), localPushTs);
console.log('[apply] Wrote src/localPush.ts');

// 2. Patch src/zalo/handler.ts (1-way mode: chan Zalo -> Telegram)
const zaloHandlerPath = path.join(targetDir, 'src', 'zalo', 'handler.ts');
let zaloHandler = fs.readFileSync(zaloHandlerPath, 'utf8');
if (!zaloHandler.includes('/* ONEWAY */')) {
  const anchor = '_activeMessageHandler = handleZaloMessage;';
  if (!zaloHandler.includes(anchor)) {
    throw new Error('Khong tim thay anchor trong src/zalo/handler.ts');
  }
  zaloHandler = zaloHandler.replace(anchor, `/* ONEWAY */ return;\n  ${anchor}`);
  fs.writeFileSync(zaloHandlerPath, zaloHandler);
}
console.log('[apply] Patched src/zalo/handler.ts (1-way mode)');

// 3. Patch src/index.ts (startLocalPushServer + tach Zalo doc lap voi Telegram polling)
const indexPath = path.join(targetDir, 'src', 'index.ts');
let indexSrc = fs.readFileSync(indexPath, 'utf8');
if (!indexSrc.includes('startLocalPushServer')) {
  indexSrc = `import { startLocalPushServer } from './localPush.js';\n` + indexSrc;
  indexSrc = indexSrc.replace(
    'startUpdateChecker(tgBot);',
    'startLocalPushServer(() => _activeZaloApi);\n  startUpdateChecker(tgBot);'
  );
}
const launchRe = /void tgBot\.launch\([\s\S]*?void requestShutdown\('Telegram polling failure', 43\);\s*\}\);/;
if (launchRe.test(indexSrc)) {
  const replacement = `void tgBot.launch({ allowedUpdates: ['message', 'callback_query', 'message_reaction', 'poll_answer', 'poll'] }, () => {
    terminal.status('telegram', 'polling connected', 'success');
    syncTelegramCommands()
      .then(() => terminal.status('commands', 'menu synchronized', 'success'))
      .catch((err: unknown) => console.warn('[Boot] Failed to sync Telegram commands:', err));
  }).catch((err: unknown) => {
    console.warn('[Boot] Telegram polling stopped (Zalo + LocalPush van chay):', err);
  });

  getZaloApi()
    .then(async (api) => {
      setZaloApi(api);
      await startZalo(api);
    })
    .catch((err: unknown) => {
      console.warn('[Boot] Zalo auto-login failed:', err);
      tgBot.telegram
        .sendMessage(config.telegram.groupId, '⚠️ Chưa đăng nhập Zalo. Gửi <b>/login</b> để đăng nhập.', { parse_mode: 'HTML' })
        .catch(() => undefined);
    });`;
  indexSrc = indexSrc.replace(launchRe, replacement);
}
fs.writeFileSync(indexPath, indexSrc);
console.log('[apply] Patched src/index.ts');

// 4. Patch src/telegram/handler.ts (fix sendQrPhoto hang on Node 22/24/26 using native fetch + FormData)
const tgHandlerPath = path.join(targetDir, 'src', 'telegram', 'handler.ts');
let tgHandler = fs.readFileSync(tgHandlerPath, 'utf8');
const qrRe = /await tgQueue\(\(\) => tgBot\.telegram\.sendPhoto\(\s*chatId,\s*\{ source: image, filename: 'zalo-qr\.png' \},\s*options,\s*\)\);/;
if (qrRe.test(tgHandler)) {
  const qrRep = `const fd = new FormData();
  fd.append('chat_id', String(chatId));
  if (threadId) fd.append('message_thread_id', String(threadId));
  fd.append('caption', options.caption);
  fd.append('parse_mode', options.parse_mode);
  fd.append('reply_markup', JSON.stringify(options.reply_markup));
  fd.append('photo', new Blob([new Uint8Array(image)], { type: 'image/png' }), 'zalo-qr.png');
  const base = (config.telegram.localServer || 'https://api.telegram.org').replace(/\\/+$/, '');
  const r = await fetch(\`\${base}/bot\${config.telegram.token}/sendPhoto\`, {
    method: 'POST',
    body: fd,
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error(\`sendPhoto HTTP \${r.status}: \${await r.text()}\`);`;
  tgHandler = tgHandler.replace(qrRe, qrRep);
  fs.writeFileSync(tgHandlerPath, tgHandler);
  console.log('[apply] Patched src/telegram/handler.ts (native fetch sendQrPhoto)');
}

