import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  jidNormalizedUser,
  makeCacheableSignalKeyStore,
  type WASocket,
} from '@whiskeysockets/baileys';
import type { SupabaseClient } from '@supabase/supabase-js';
import QRCode from 'qrcode';
import type { Logger } from 'pino';
import type { GatewayConfig } from '../config.js';
import {
  getOrCreateSession,
  insertOutboundMessage,
  updateOutboundMessage,
  updateSession,
  type SessionRow,
} from '../supabase.js';
import { useSupabaseAuthState } from './auth-store.js';

function toWaJid(phoneE164: string): string {
  const digits = phoneE164.replace(/\D/g, '');
  if (!digits) throw new Error('رقم الجوال غير صالح');
  return `${digits}@s.whatsapp.net`;
}

function phoneFromJid(jid: string | undefined | null): string | null {
  if (!jid) return null;
  const user = jidNormalizedUser(jid).split('@')[0];
  return user ? `+${user}` : null;
}

export class WhatsAppSessionManager {
  private sock: WASocket | null = null;
  private session: SessionRow | null = null;
  private starting = false;
  private shouldRun = true;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private lastHandledConnectRequest: string | null = null;

  constructor(
    private readonly client: SupabaseClient,
    private readonly config: GatewayConfig,
    private readonly logger: Logger,
  ) {}

  async start(): Promise<void> {
    this.session = await getOrCreateSession(this.client, this.config.SESSION_SLUG);
    this.pollTimer = setInterval(() => {
      void this.pollConnectRequest();
    }, 5000);

    const hasCreds = await this.hasStoredCreds();
    if (hasCreds || this.session.connect_requested_at) {
      await this.connect();
    }
  }

  async stop(): Promise<void> {
    this.shouldRun = false;
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    try {
      this.sock?.end(undefined);
    } catch {
      /* ignore */
    }
    this.sock = null;
  }

  getStatus(): {
    connected: boolean;
    session: SessionRow | null;
  } {
    return {
      connected: this.session?.status === 'connected',
      session: this.session,
    };
  }

  async requestConnect(): Promise<void> {
    if (!this.session) {
      this.session = await getOrCreateSession(this.client, this.config.SESSION_SLUG);
    }
    await this.connect(true);
  }

  async logout(): Promise<void> {
    if (!this.session) {
      this.session = await getOrCreateSession(this.client, this.config.SESSION_SLUG);
    }
    try {
      if (this.sock) {
        await this.sock.logout();
      }
    } catch (err) {
      this.logger.warn({ err }, 'logout socket failed; clearing auth anyway');
    }
    const auth = await useSupabaseAuthState({
      client: this.client,
      sessionId: this.session.id,
      sessionSecret: this.config.WHATSAPP_SESSION_SECRET,
    });
    await auth.clear();
    await updateSession(this.client, this.session.id, {
      status: 'disconnected',
      qr_payload: null,
      phone_e164: null,
      display_name: null,
      connected_at: null,
      connect_requested_at: null,
      last_error: null,
    });
    this.session = await getOrCreateSession(this.client, this.config.SESSION_SLUG);
    this.sock = null;
  }

  async sendText(input: {
    to: string;
    text: string;
    createdBy?: string | null;
  }): Promise<{ messageId: string; outboundId: string }> {
    if (!this.session) {
      this.session = await getOrCreateSession(this.client, this.config.SESSION_SLUG);
    }
    if (!this.sock || this.session.status !== 'connected') {
      throw new Error('واتساب غير متصل');
    }

    const outboundId = await insertOutboundMessage(this.client, {
      session_id: this.session.id,
      to_e164: input.to,
      body: input.text,
      status: 'pending',
      created_by: input.createdBy ?? null,
    });

    try {
      const jid = toWaJid(input.to);
      const result = await this.sock.sendMessage(jid, { text: input.text });
      const messageId = result?.key?.id ?? '';
      await updateOutboundMessage(this.client, outboundId, {
        status: 'sent',
        wa_message_id: messageId || null,
        error: null,
      });
      return { messageId, outboundId };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await updateOutboundMessage(this.client, outboundId, {
        status: 'failed',
        error: message,
      });
      throw err;
    }
  }

  private async hasStoredCreds(): Promise<boolean> {
    if (!this.session) return false;
    const { data, error } = await this.client
      .from('whatsapp_auth_state')
      .select('id')
      .eq('session_id', this.session.id)
      .eq('key_type', 'creds')
      .limit(1);
    if (error) throw new Error(error.message);
    return (data?.length ?? 0) > 0;
  }

  private async pollConnectRequest(): Promise<void> {
    if (this.starting || !this.shouldRun) return;
    try {
      this.session = await getOrCreateSession(this.client, this.config.SESSION_SLUG);
      const requested = this.session.connect_requested_at;
      if (
        requested &&
        requested !== this.lastHandledConnectRequest &&
        this.session.status !== 'connected'
      ) {
        this.lastHandledConnectRequest = requested;
        await this.connect(true);
      }
    } catch (err) {
      this.logger.error({ err }, 'pollConnectRequest failed');
    }
  }

  private scheduleReconnect(ms: number): void {
    if (!this.shouldRun) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      void this.connect();
    }, ms);
  }

  private async connect(forceQr = false): Promise<void> {
    if (this.starting) return;
    this.starting = true;
    try {
      this.session = await getOrCreateSession(this.client, this.config.SESSION_SLUG);

      if (this.sock) {
        try {
          this.sock.end(undefined);
        } catch {
          /* ignore */
        }
        this.sock = null;
      }

      const { state, saveCreds, clear } = await useSupabaseAuthState({
        client: this.client,
        sessionId: this.session.id,
        sessionSecret: this.config.WHATSAPP_SESSION_SECRET,
      });

      if (forceQr && !state.creds.registered) {
        // keep existing unregistered creds; QR flow continues
      }

      const { version } = await fetchLatestBaileysVersion();
      await updateSession(this.client, this.session.id, {
        status: 'connecting',
        last_error: null,
      });

      const sock = makeWASocket({
        version,
        auth: {
          creds: state.creds,
          keys: makeCacheableSignalKeyStore(state.keys, this.logger),
        },
        logger: this.logger.child({ module: 'baileys' }),
        printQRInTerminal: false,
        syncFullHistory: false,
        markOnlineOnConnect: false,
      });

      this.sock = sock;
      sock.ev.on('creds.update', saveCreds);

      sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;
        try {
          if (qr) {
            const dataUrl = await QRCode.toDataURL(qr, { margin: 1, width: 320 });
            await updateSession(this.client, this.session!.id, {
              status: 'qr',
              qr_payload: dataUrl,
              last_qr_at: new Date().toISOString(),
              last_error: null,
            });
            this.session = await getOrCreateSession(this.client, this.config.SESSION_SLUG);
          }

          if (connection === 'open') {
            const phone = phoneFromJid(sock.user?.id);
            await updateSession(this.client, this.session!.id, {
              status: 'connected',
              qr_payload: null,
              phone_e164: phone,
              display_name: sock.user?.name ?? sock.user?.verifiedName ?? null,
              connected_at: new Date().toISOString(),
              connect_requested_at: null,
              last_error: null,
            });
            this.session = await getOrCreateSession(this.client, this.config.SESSION_SLUG);
            this.logger.info({ phone }, 'WhatsApp connected');
          }

          if (connection === 'close') {
            const statusCode = (lastDisconnect?.error as { output?: { statusCode?: number } })
              ?.output?.statusCode;
            const loggedOut = statusCode === DisconnectReason.loggedOut;
            this.logger.warn({ statusCode, loggedOut }, 'WhatsApp connection closed');

            if (loggedOut) {
              await clear();
              await updateSession(this.client, this.session!.id, {
                status: 'disconnected',
                qr_payload: null,
                phone_e164: null,
                display_name: null,
                connected_at: null,
                last_error: 'تم تسجيل الخروج من الجهاز',
              });
              this.session = await getOrCreateSession(this.client, this.config.SESSION_SLUG);
              this.sock = null;
              return;
            }

            await updateSession(this.client, this.session!.id, {
              status: 'disconnected',
              last_error: lastDisconnect?.error?.message ?? 'انقطع الاتصال',
            });
            this.session = await getOrCreateSession(this.client, this.config.SESSION_SLUG);
            this.sock = null;
            this.scheduleReconnect(3000);
          }
        } catch (err) {
          this.logger.error({ err }, 'connection.update handler failed');
        }
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error({ err }, 'connect failed');
      if (this.session) {
        await updateSession(this.client, this.session.id, {
          status: 'disconnected',
          last_error: message,
        });
      }
      this.scheduleReconnect(8000);
    } finally {
      this.starting = false;
    }
  }
}
