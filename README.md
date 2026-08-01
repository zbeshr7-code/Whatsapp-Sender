# WhatsApp Gateway (Baileys)

Always-on Node service that keeps a WhatsApp Web session alive, stores encrypted
auth state in Supabase, and exposes internal HTTP endpoints for connect / logout / send.

## Architecture

- App Settings UI → Supabase Realtime/`whatsapp_get_session` for QR + status
- App → Edge Functions (`whatsapp-connect`, `whatsapp-logout`, `whatsapp-send`) → Gateway
- Gateway → Supabase (`whatsapp_sessions`, `whatsapp_auth_state`, `whatsapp_outbound_messages`)
- Gateway → WhatsApp via `@whiskeysockets/baileys`

## Local run

```bash
cd services/whatsapp-gateway
cp .env.example .env
# fill SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, WHATSAPP_SESSION_SECRET, GATEWAY_SHARED_SECRET
npm install
npm run dev
```

Health: `GET http://localhost:8080/health`

## Railway deploy

1. Create a new Railway project/service from this folder (`services/whatsapp-gateway`).
2. Set environment variables:

| Variable | Notes |
|----------|--------|
| `SUPABASE_URL` | Project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Service role (never expose to browser) |
| `WHATSAPP_SESSION_SECRET` | ≥32 chars; encrypts Baileys keys in DB |
| `GATEWAY_SHARED_SECRET` | Shared with Edge Function secrets |
| `PORT` | Railway usually injects this |
| `SESSION_SLUG` | `default` |
| `LOG_LEVEL` | `info` |

3. Deploy with the included `Dockerfile` (Railway auto-detects).
4. Copy the public HTTPS URL, e.g. `https://whatsapp-gateway-xxx.up.railway.app`.

## Supabase Edge secrets

In Supabase Dashboard → Edge Functions → Secrets, set:

- `WHATSAPP_GATEWAY_URL` = Railway public URL (no trailing slash)
- `GATEWAY_SHARED_SECRET` = same value as gateway

CLI alternative:

```bash
supabase secrets set WHATSAPP_GATEWAY_URL=https://YOUR_RAILWAY_URL GATEWAY_SHARED_SECRET=YOUR_SECRET --project-ref ctmwkukajqktfxtsaumi
```

## First connect runbook

1. Ensure gateway is healthy (`/health` returns `ok: true`).
2. Sign in as admin/accountant (roles with `whatsapp.manage`).
3. Open **الإعدادات → واتساب**.
4. Click **ربط الجهاز**.
5. Scan the QR with WhatsApp → Linked devices.
6. Status becomes **متصل** and the phone number appears.
7. Use **إرسال رسالة** to verify outbound text.

### Disconnect

Click **فصل الجهاز** — clears encrypted keys and marks session disconnected.

## Permissions

- `whatsapp.manage` — connect / disconnect / view settings
- `whatsapp.send` — send text messages

Granted by default to `admin` and `accountant`.

## Security notes

- Unofficial Baileys linkage may violate WhatsApp ToS and risk account bans.
- `whatsapp_auth_state` is service-role only; clients never read ciphertext.
- Never put `GATEWAY_SHARED_SECRET` or service role key in the Vite client.
