import { createHash, timingSafeEqual } from 'node:crypto';
import { neon } from '@neondatabase/serverless';

const CAIRO_TZ = 'Africa/Cairo';
const DEFAULT_TG_CONFIG = {
  delete_service_messages: true,
  invite_ttl_minutes: 15,
  web_daily_limit: 30,
  require_name_web: false,
  welcome_text: 'أهلاً بك في بوت تفعيل المذكرات 🛡️\n\nأرسل كود التفعيل المطبوع على المذكرة (حروف فقط كابيتال أو سمول، بدون شرطات — مثال: KRMFHTNP) ليتم توليد رابط دخول خاص بك لمرة واحدة فقط.'
};
let _tgCfgCache = { value: DEFAULT_TG_CONFIG, expiresAt: 0 };

async function loadTgConfig(sql) {
  if (Date.now() < _tgCfgCache.expiresAt) return _tgCfgCache.value;
  try {
    const rows = await sql`SELECT setting_value FROM site_settings WHERE setting_key = 'tg_config' LIMIT 1`;
    const v = rows?.[0]?.setting_value || {};
    const merged = {
      delete_service_messages: v.delete_service_messages !== false,
      invite_ttl_minutes: Math.max(5, Math.min(1440, Math.floor(Number(v.invite_ttl_minutes) || 15))),
      web_daily_limit: Math.max(5, Math.min(200, Math.floor(Number(v.web_daily_limit) || 30))),
      require_name_web: Boolean(v.require_name_web),
      welcome_text: String(v.welcome_text || '').trim() || DEFAULT_TG_CONFIG.welcome_text
    };
    _tgCfgCache = { value: merged, expiresAt: Date.now() + 30000 };
    return merged;
  } catch {
    return DEFAULT_TG_CONFIG;
  }
}

function getCairoDay(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: CAIRO_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(now);
}

function safeEqualStr(a, b) {
  const ha = createHash('sha256').update(String(a || '')).digest();
  const hb = createHash('sha256').update(String(b || '')).digest();
  return timingSafeEqual(ha, hb);
}

function getClientIp(req) {
  const xff = req.headers?.['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) return xff.split(',')[0].trim();
  return String(req.headers?.['x-real-ip'] || req.socket?.remoteAddress || 'unknown').trim();
}

function normalizeCode(raw) {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 40);
}

async function parseJsonBody(req) {
  if (!req.body) return {};
  if (typeof req.body === 'string') return JSON.parse(req.body);
  return req.body;
}

async function tgCall(method, payload) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN_MISSING');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      const err = new Error(data.description || `TG_HTTP_${res.status}`);
      err.tgStatus = res.status;
      throw err;
    }
    return data.result;
  } finally {
    clearTimeout(timer);
  }
}

async function sendReply(chatId, text, replyMarkup = undefined) {
  if (!process.env.TELEGRAM_BOT_TOKEN || !chatId) return;
  try {
    await tgCall('sendMessage', {
      chat_id: chatId,
      text,
      disable_web_page_preview: true,
      ...(replyMarkup ? { reply_markup: replyMarkup } : {})
    });
  } catch (err) {
    console.error('tg sendMessage error:', err.message);
  }
}

async function logEvent(sql, { codeId = null, channelId = null, rawCode = '', eventType, tgUserId = null, tgUsername = null, details = {} }) {
  try {
    await sql`
      INSERT INTO tg_code_events (code_id, channel_id, raw_code, event_type, tg_user_id, tg_username, details)
      VALUES (${codeId}, ${channelId}, ${String(rawCode || '').slice(0, 60)}, ${eventType}, ${tgUserId}, ${tgUsername ? String(tgUsername).slice(0, 80) : null}, ${JSON.stringify(details || {})}::jsonb)
    `;
  } catch (err) {
    console.error('tg logEvent error:', err.message);
  }
}

function checkSameOrigin(req) {
  const origin = req.headers?.origin;
  if (!origin) return true;
  const host = String(req.headers?.['x-forwarded-host'] || req.headers?.host || '').toLowerCase();
  if (!host) return true;
  try {
    return new URL(origin).host.toLowerCase() === host;
  } catch {
    return false;
  }
}

async function handleBotUpdate(sql, update) {
  // 0) Auto-discover any Channel / Group / Supergroup where the bot is added, promoted, or removed
  if (update?.my_chat_member) {
    const mcm = update.my_chat_member;
    const chat = mcm.chat;
    const newStatus = mcm.new_chat_member?.status || '';
    if (chat && ['channel', 'supergroup', 'group'].includes(chat.type)) {
      const chatIdStr = String(chat.id);
      const chatTitle = String(chat.title || 'قناة / جروب جديد').trim().slice(0, 140);
      const chatType = chat.type;
      const autoSlug = `tg-${chatIdStr.replace(/[^0-9]/g, '').slice(-16)}`;

      if (newStatus === 'administrator' || newStatus === 'member') {
        const existing = await sql`SELECT id FROM tg_channels WHERE chat_id = ${chatIdStr} LIMIT 1`;
        if (existing.length) {
          await sql`
            UPDATE tg_channels
            SET title_ar = ${chatTitle}, chat_type = ${chatType}, is_active = true, is_demo = false
            WHERE id = ${existing[0].id}
          `;
        } else {
          await sql`
            INSERT INTO tg_channels (slug, title_ar, chat_id, chat_type, library_name, description, use_join_request, is_demo, is_active)
            VALUES (${autoSlug}, ${chatTitle}, ${chatIdStr}, ${chatType}, '', 'تم اكتشافها تلقائياً عند إضافة البوت كمشرف', true, false, true)
            ON CONFLICT (slug) DO UPDATE SET title_ar = EXCLUDED.title_ar, chat_type = EXCLUDED.chat_type, chat_id = EXCLUDED.chat_id, is_active = true, is_demo = false
          `;
        }
      } else if (newStatus === 'left' || newStatus === 'kicked') {
        await sql`UPDATE tg_channels SET is_active = false WHERE chat_id = ${chatIdStr}`;
      }
    }
    return;
  }

  // 1) Anti-sharing: approve Join Request ONLY if Telegram user ID matches the code owner
  if (update?.chat_join_request) {
    const jrq = update.chat_join_request;
    const chatId = String(jrq.chat?.id || '');
    const fromId = jrq.from?.id ? Number(jrq.from.id) : null;
    const fromUser = jrq.from?.username || null;
    const inviteUrl = jrq.invite_link?.invite_link || '';

    if (!chatId || !fromId || !inviteUrl) return;

    const rows = await sql`
      SELECT ac.*, ch.title_ar AS channel_title_ar
      FROM tg_access_codes ac
      JOIN tg_channels ch ON ch.id = ac.channel_id
      WHERE ac.invite_link = ${inviteUrl}
      LIMIT 1
    `;
    const record = rows[0];
    if (record && Number(record.used_by_tg_id) === fromId) {
      await tgCall('approveChatJoinRequest', { chat_id: chatId, user_id: fromId });
      await sql`UPDATE tg_access_codes SET joined_at = COALESCE(joined_at, now()) WHERE id = ${record.id}`;
      await logEvent(sql, {
        codeId: record.id,
        channelId: record.channel_id,
        rawCode: record.code,
        eventType: 'joined',
        tgUserId: fromId,
        tgUsername: fromUser,
        details: { channel: record.channel_title_ar }
      });
      await sendReply(fromId, `تم قبول انضمامك بنجاح إلى قناة:\n${record.channel_title_ar}\n\nبالتوفيق في الامتحانات ❤️`);
    } else {
      await tgCall('declineChatJoinRequest', { chat_id: chatId, user_id: fromId }).catch(() => {});
      await logEvent(sql, {
        codeId: record?.id || null,
        channelId: record?.channel_id || null,
        rawCode: record?.code || '',
        eventType: 'wrong_user_join',
        tgUserId: fromId,
        tgUsername: fromUser,
        details: { reason: record ? 'owner_mismatch' : 'unknown_invite' }
      });
      await sendReply(
        fromId,
        'عذراً، هذا الرابط خاص بحساب تليجرام آخر ولا يمكن استخدامه من حساب مختلف.\nكل كود يُستخدم مرة واحدة لصاحبه فقط.'
      );
    }
    return;
  }

  // 2) Message handler
  const msg = update?.message;
  if (!msg || !msg.chat) return;

  const tgCfg = await loadTgConfig(sql);

  // Auto-delete "joined" / "left" service messages in Groups & Supergroups (configurable in Dashboard)
  if (
    tgCfg.delete_service_messages &&
    (msg.chat.type === 'group' || msg.chat.type === 'supergroup') &&
    (msg.new_chat_members || msg.left_chat_member)
  ) {
    try {
      await tgCall('deleteMessage', { chat_id: msg.chat.id, message_id: msg.message_id });
    } catch (err) {
      console.error('tg delete service msg error:', err.message);
    }
    return;
  }

  if (msg.chat.type !== 'private') return;

  const chatId = msg.chat.id;
  const fromId = msg.from?.id ? Number(msg.from.id) : null;
  const fromUser = msg.from?.username || null;
  const fromName = [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(' ').trim().slice(0, 120);
  const text = String(msg.text || '').trim();

  if (!text || text === '/help' || text === '/start') {
    await sendReply(chatId, tgCfg.welcome_text);
    return;
  }

  const startMatch = text.match(/^\/start(?:@\w+)?\s+(.+)$/i);
  const candidate = normalizeCode(startMatch ? startMatch[1] : text);
  if (!candidate || candidate.length < 6) {
    await sendReply(chatId, 'الكود غير مكتمل أو صيغته غير صحيحة. اكتب حروف الكود فقط (كابيتال أو سمول بدون شرطات، مثال: KRMFHTNP).');
    return;
  }

  // Look up code ignoring dashes/case for maximum student ease
  const existingRows = await sql`
    SELECT ac.*, ch.title_ar AS channel_title_ar, ch.chat_id AS tg_chat_id,
           ch.use_join_request, ch.is_demo, ch.is_active AS channel_active
    FROM tg_access_codes ac
    JOIN tg_channels ch ON ch.id = ac.channel_id
    WHERE REPLACE(UPPER(ac.code), '-', '') = ${candidate}
    LIMIT 1
  `;

  if (!existingRows.length) {
    await logEvent(sql, {
      rawCode: candidate,
      eventType: 'invalid_attempt',
      tgUserId: fromId,
      tgUsername: fromUser,
      details: { source: 'telegram_bot' }
    });
    await sendReply(chatId, 'عذراً، هذا الكود غير موجود في النظام.\nتأكد من الحروف والأرقام وحاول مرة أخرى.');
    return;
  }

  const row = existingRows[0];
  if (!row.channel_active) {
    await sendReply(chatId, 'هذه القناة مغلقة حالياً. يرجى مراجعة المكتبة.');
    return;
  }
  if (row.status === 'revoked') {
    await sql`UPDATE tg_access_codes SET failed_attempts = failed_attempts + 1 WHERE id = ${row.id}`;
    await logEvent(sql, {
      codeId: row.id,
      channelId: row.channel_id,
      rawCode: candidate,
      eventType: 'revoked_attempt',
      tgUserId: fromId,
      tgUsername: fromUser,
      details: { source: 'telegram_bot' }
    });
    await sendReply(chatId, 'تم إلغاء صلاحية هذا الكود من الإدارة. يرجى التواصل مع المكتبة.');
    return;
  }
  if (row.status === 'used') {
    await sql`UPDATE tg_access_codes SET failed_attempts = failed_attempts + 1 WHERE id = ${row.id}`;
    await logEvent(sql, {
      codeId: row.id,
      channelId: row.channel_id,
      rawCode: candidate,
      eventType: 'duplicate_attempt',
      tgUserId: fromId,
      tgUsername: fromUser,
      details: { source: 'telegram_bot', owner_tg_id: row.used_by_tg_id }
    });
    await sendReply(
      chatId,
      '⚠️ تنبيه: هذا الكود مُستخدم مسبقاً!\nتم تسجيل محاولة الاستخدام المكررة في سجل الرقابة.\nإذا كنت تملك المذكرة الأصلية ولم تستخدم الكود، راجع المكتبة.'
    );
    return;
  }

  if (row.is_demo || !row.tg_chat_id) {
    const claimed = await sql`
      UPDATE tg_access_codes
      SET status = 'used',
          used_by_tg_id = ${fromId},
          used_by_username = ${fromUser},
          student_name = COALESCE(NULLIF(student_name, ''), ${fromName || null}),
          used_at = now()
      WHERE id = ${row.id} AND status = 'unused'
      RETURNING id
    `;
    if (!claimed.length) {
      await sendReply(chatId, '⚠️ تم استخدام هذا الكود للتو من جهاز آخر.');
      return;
    }
    await logEvent(sql, {
      codeId: row.id,
      channelId: row.channel_id,
      rawCode: candidate,
      eventType: 'demo_activated',
      tgUserId: fromId,
      tgUsername: fromUser,
      details: { source: 'telegram_bot', demo: true }
    });
    await sendReply(
      chatId,
      `✅ تم التحقق التجريبي بنجاح من الكود:\n${candidate}\n\nالمادة: ${row.channel_title_ar}\nتم قفل الكود باسم حسابك على تليجرام ولن يعمل مرة أخرى.`
    );
    return;
  }

  // Atomic claim for REAL channel
  const claimed = await sql`
    UPDATE tg_access_codes
    SET status = 'used',
        used_by_tg_id = ${fromId},
        used_by_username = ${fromUser},
        student_name = COALESCE(NULLIF(student_name, ''), ${fromName || null}),
        used_at = now()
    WHERE id = ${row.id} AND status = 'unused'
    RETURNING id
  `;
  if (!claimed.length) {
    await logEvent(sql, {
      codeId: row.id,
      channelId: row.channel_id,
      rawCode: candidate,
      eventType: 'duplicate_attempt',
      tgUserId: fromId,
      tgUsername: fromUser,
      details: { source: 'telegram_bot_race' }
    });
    await sendReply(chatId, '⚠️ تم استخدام هذا الكود للتو من حساب آخر.');
    return;
  }

  try {
    const ttlMinutes = tgCfg.invite_ttl_minutes || 15;
    const expireDate = Math.floor(Date.now() / 1000) + ttlMinutes * 60;
    const inviteParams = {
      chat_id: row.tg_chat_id,
      name: `${candidate.slice(0, 20)}-${fromId || 'u'}`,
      expire_date: expireDate,
      ...(row.use_join_request ? { creates_join_request: true } : { member_limit: 1 })
    };
    const invite = await tgCall('createChatInviteLink', inviteParams);
    await sql`
      UPDATE tg_access_codes
      SET invite_link = ${invite.invite_link},
          invite_expires_at = to_timestamp(${expireDate})
      WHERE id = ${row.id}
    `;
    await logEvent(sql, {
      codeId: row.id,
      channelId: row.channel_id,
      rawCode: candidate,
      eventType: 'activated',
      tgUserId: fromId,
      tgUsername: fromUser,
      details: { channel: row.channel_title_ar, join_request: Boolean(row.use_join_request) }
    });

    await sendReply(
      chatId,
      `✅ تم تفعيل كودك بنجاح!\n\nالمادة: ${row.channel_title_ar}\nهذا الرابط مخصّص لحسابك فقط ويعمل لمرة واحدة خلال ${ttlMinutes} دقيقة:\n${invite.invite_link}\n\n${row.use_join_request ? '🔒 عند الضغط على طلب الانضمام سيقبله البوت تلقائياً لحسابك فقط.' : '⚠️ لا تشارك الرابط لأنه ينتهي فور أول دخول.'}`,
      {
        inline_keyboard: [[{ text: 'دخول القناة الآن', url: invite.invite_link }]]
      }
    );
  } catch (err) {
    // Roll back code status if Telegram API failed so student isn't locked out unfairly!
    await sql`
      UPDATE tg_access_codes
      SET status = 'unused', used_by_tg_id = NULL, used_by_username = NULL, used_at = NULL
      WHERE id = ${row.id}
    `.catch(() => {});
    await logEvent(sql, {
      codeId: row.id,
      channelId: row.channel_id,
      rawCode: candidate,
      eventType: 'error',
      tgUserId: fromId,
      tgUsername: fromUser,
      details: { error: err.message }
    });
    await sendReply(chatId, 'حدث خطأ مؤقت أثناء توليد رابط القناة. لم يتم استهلاك كودك — حاول بعد لحظات.');
  }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const action = String(req.query?.action || '').trim();
  const botUsername = String(process.env.TELEGRAM_BOT_USERNAME || '').replace(/^@/, '').trim();

  // Public health endpoint (boolean flags ONLY — never secrets)
  if (req.method === 'GET' && action === 'health') {
    let requireNameWeb = false;
    if (process.env.DATABASE_URL) {
      const cfg = await loadTgConfig(neon(process.env.DATABASE_URL));
      requireNameWeb = Boolean(cfg.require_name_web);
    }
    return res.status(200).json({
      ok: true,
      botTokenConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN),
      botUsernameConfigured: Boolean(botUsername),
      webhookSecretConfigured: Boolean(process.env.TELEGRAM_WEBHOOK_SECRET),
      botUsername: botUsername || null,
      requireNameWeb
    });
  }

  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) {
    return res.status(503).json({ error: 'قاعدة البيانات غير متصلة حالياً.' });
  }
  const sql = neon(dbUrl);

  // Public web lookup / demo redemption for verify.html
  if (req.method === 'POST' && action === 'redeem_web') {
    if (!checkSameOrigin(req)) {
      return res.status(403).json({ error: 'طلب غير مصرح به.' });
    }
    let body = {};
    try {
      body = await parseJsonBody(req);
    } catch {
      return res.status(400).json({ error: 'بيانات غير صالحة.' });
    }

    const tgCfg = await loadTgConfig(sql);
    // Rate limit web attempts per IP per Cairo day to stop brute forcing codes
    const ipHash = createHash('sha256').update(`tgw:${getClientIp(req)}`).digest('hex').slice(0, 24);
    const dayKey = getCairoDay();
    try {
      const rl = await sql`
        INSERT INTO ai_rate_limits (bucket_key, day_key, request_count, updated_at)
        VALUES (${`tgw:${ipHash}`}, ${dayKey}, 1, now())
        ON CONFLICT (bucket_key, day_key) DO UPDATE SET
          request_count = ai_rate_limits.request_count + 1,
          updated_at = now()
        WHERE ai_rate_limits.request_count < ${tgCfg.web_daily_limit}
        RETURNING request_count
      `;
      if (!rl.length) {
        return res.status(429).json({ error: 'تم تجاوز عدد المحاولات المسموح بها اليوم من جهازك. حاول غداً.' });
      }
    } catch {}

    const code = normalizeCode(body?.code);
    const studentName = String(body?.student_name || '').trim().slice(0, 120);
    const studentPhone = String(body?.student_phone || '').replace(/[^\d+]/g, '').slice(0, 20);

    if (!code || code.length < 6) {
      return res.status(400).json({ error: 'يرجى إدخال كود تفعيل صحيح (حروف فقط كابيتال أو سمول، مثال: KRMFHTNP).' });
    }

    const rows = await sql`
      SELECT ac.*, ch.title_ar AS channel_title_ar, ch.chat_id AS tg_chat_id,
             ch.use_join_request, ch.is_demo, ch.is_active AS channel_active
      FROM tg_access_codes ac
      JOIN tg_channels ch ON ch.id = ac.channel_id
      WHERE REPLACE(UPPER(ac.code), '-', '') = ${code}
      LIMIT 1
    `;

    if (!rows.length) {
      await logEvent(sql, {
        rawCode: code,
        eventType: 'invalid_attempt',
        details: { source: 'web_verify', student_name: studentName || null }
      });
      return res.status(404).json({ error: 'الكود غير موجود في النظام. تأكد من الحروف والأرقام.' });
    }

    const row = rows[0];
    if (!row.channel_active) {
      return res.status(403).json({ error: 'هذا الإصدار غير متاح حالياً للتفعيل.' });
    }
    if (row.status === 'revoked') {
      await sql`UPDATE tg_access_codes SET failed_attempts = failed_attempts + 1 WHERE id = ${row.id}`;
      await logEvent(sql, {
        codeId: row.id,
        channelId: row.channel_id,
        rawCode: code,
        eventType: 'revoked_attempt',
        details: { source: 'web_verify' }
      });
      return res.status(403).json({ error: 'تم إلغاء صلاحية هذا الكود من الإدارة. يرجى مراجعة المكتبة.' });
    }
    if (row.status === 'used') {
      await sql`UPDATE tg_access_codes SET failed_attempts = failed_attempts + 1 WHERE id = ${row.id}`;
      await logEvent(sql, {
        codeId: row.id,
        channelId: row.channel_id,
        rawCode: code,
        eventType: 'duplicate_attempt',
        details: { source: 'web_verify', previous_used_at: row.used_at, previous_name: row.student_name }
      });
      return res.status(409).json({
        status: 'duplicate',
        error: '⚠️ هذا الكود مُستخدم مسبقاً! تم تسجيل محاولة الدخول المكررة في سجل الرقابة.',
        channelTitle: row.channel_title_ar,
        usedAt: row.used_at,
        attempts: Number(row.failed_attempts || 0) + 1
      });
    }

    // For real (non-demo) channel with live Telegram bot: redirect directly WITHOUT burning the code!
    if (!row.is_demo && row.tg_chat_id && botUsername) {
      if (studentName || studentPhone) {
        await sql`
          UPDATE tg_access_codes
          SET student_name = COALESCE(NULLIF(${studentName}, ''), student_name),
              student_phone = COALESCE(NULLIF(${studentPhone}, ''), student_phone)
          WHERE id = ${row.id} AND status = 'unused'
        `;
      }
      return res.status(200).json({
        mode: 'telegram_redirect',
        channelTitle: row.channel_title_ar,
        useJoinRequest: Boolean(row.use_join_request),
        botUrl: `https://t.me/${botUsername}?start=${encodeURIComponent(code)}`
      });
    }

    // Demo channel (or bot not wired yet): atomic lock in Neon!
    if (tgCfg.require_name_web && (!studentName || studentName.length < 2)) {
      return res.status(400).json({ error: 'يرجى كتابة اسم الطالب لإتمام التفعيل التجريبي.' });
    }
    const finalName = studentName || 'طالب تجريبي';

    const expireAt = new Date(Date.now() + (tgCfg.invite_ttl_minutes || 15) * 60 * 1000).toISOString();
    const demoInvite = `DEMO://telegram-single-use/${code}`;
    const claimed = await sql`
      UPDATE tg_access_codes
      SET status = 'used',
          student_name = ${finalName},
          student_phone = ${studentPhone || null},
          invite_link = ${demoInvite},
          invite_expires_at = ${expireAt}::timestamptz,
          used_at = now()
      WHERE id = ${row.id} AND status = 'unused'
      RETURNING id, used_at
    `;
    if (!claimed.length) {
      await logEvent(sql, {
        codeId: row.id,
        channelId: row.channel_id,
        rawCode: code,
        eventType: 'duplicate_attempt',
        details: { source: 'web_verify_race' }
      });
      return res.status(409).json({
        status: 'duplicate',
        error: '⚠️ تم استخدام هذا الكود للتو من جهاز آخر!'
      });
    }

    await logEvent(sql, {
      codeId: row.id,
      channelId: row.channel_id,
      rawCode: code,
      eventType: 'demo_activated',
      details: { source: 'web_verify', student_name: studentName, demo: true }
    });

    return res.status(200).json({
      mode: 'demo_activated',
      isDemo: true,
      code,
      channelTitle: row.channel_title_ar,
      studentName,
      studentPhone: studentPhone || null,
      expiresAt: expireAt,
      useJoinRequest: Boolean(row.use_join_request),
      memberLimit: 1,
      botReady: Boolean(process.env.TELEGRAM_BOT_TOKEN && botUsername)
    });
  }

  // Telegram Bot Webhook POST
  if (req.method === 'POST') {
    const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
    if (expectedSecret) {
      const provided = req.headers?.['x-telegram-bot-api-secret-token'] || '';
      if (!safeEqualStr(provided, expectedSecret)) {
        return res.status(401).json({ error: 'Unauthorized webhook' });
      }
    }
    let update = {};
    try {
      update = await parseJsonBody(req);
      await handleBotUpdate(sql, update);
    } catch (err) {
      console.error('telegram webhook error:', err.message);
    }
    // Always return 200 to Telegram so it doesn't retry endlessly on bad payloads
    return res.status(200).json({ ok: true });
  }

  return res.status(405).json({ error: 'Method not allowed' });
}
