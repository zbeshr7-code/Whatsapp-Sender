import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { GatewayConfig } from './config.js';

export type SessionRow = {
  id: string;
  slug: string;
  status: 'disconnected' | 'qr' | 'connecting' | 'connected';
  phone_e164: string | null;
  display_name: string | null;
  qr_payload: string | null;
  last_qr_at: string | null;
  connect_requested_at: string | null;
  connected_at: string | null;
  last_error: string | null;
  updated_at: string;
};

export type AuthStateRow = {
  id: string;
  session_id: string;
  key_type: string;
  key_id: string;
  ciphertext: string;
  iv: string;
  auth_tag: string;
};

export function createSupabase(config: GatewayConfig): SupabaseClient {
  return createClient(config.SUPABASE_URL, config.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function getOrCreateSession(
  client: SupabaseClient,
  slug: string,
): Promise<SessionRow> {
  const { data, error } = await client
    .from('whatsapp_sessions')
    .select('*')
    .eq('slug', slug)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (data) return data as SessionRow;

  const { data: inserted, error: insertError } = await client
    .from('whatsapp_sessions')
    .insert({ slug, status: 'disconnected' })
    .select('*')
    .single();
  if (insertError) throw new Error(insertError.message);
  return inserted as SessionRow;
}

export async function updateSession(
  client: SupabaseClient,
  sessionId: string,
  patch: Partial<SessionRow>,
): Promise<void> {
  const { error } = await client
    .from('whatsapp_sessions')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', sessionId);
  if (error) throw new Error(error.message);
}

export async function listAuthState(
  client: SupabaseClient,
  sessionId: string,
): Promise<AuthStateRow[]> {
  const { data, error } = await client
    .from('whatsapp_auth_state')
    .select('*')
    .eq('session_id', sessionId);
  if (error) throw new Error(error.message);
  return (data ?? []) as AuthStateRow[];
}

export async function upsertAuthState(
  client: SupabaseClient,
  row: {
    session_id: string;
    key_type: string;
    key_id: string;
    ciphertext: string;
    iv: string;
    auth_tag: string;
  },
): Promise<void> {
  const { error } = await client.from('whatsapp_auth_state').upsert(
    { ...row, updated_at: new Date().toISOString() },
    { onConflict: 'session_id,key_type,key_id' },
  );
  if (error) throw new Error(error.message);
}

export async function deleteAuthStateKey(
  client: SupabaseClient,
  sessionId: string,
  keyType: string,
  keyId: string,
): Promise<void> {
  const { error } = await client
    .from('whatsapp_auth_state')
    .delete()
    .eq('session_id', sessionId)
    .eq('key_type', keyType)
    .eq('key_id', keyId);
  if (error) throw new Error(error.message);
}

export async function clearAuthState(client: SupabaseClient, sessionId: string): Promise<void> {
  const { error } = await client.from('whatsapp_auth_state').delete().eq('session_id', sessionId);
  if (error) throw new Error(error.message);
}

export async function insertOutboundMessage(
  client: SupabaseClient,
  input: {
    session_id: string;
    to_e164: string;
    body: string;
    status: 'pending' | 'sent' | 'failed';
    error?: string | null;
    wa_message_id?: string | null;
    created_by?: string | null;
  },
): Promise<string> {
  const { data, error } = await client
    .from('whatsapp_outbound_messages')
    .insert(input)
    .select('id')
    .single();
  if (error) throw new Error(error.message);
  return data.id as string;
}

export async function updateOutboundMessage(
  client: SupabaseClient,
  id: string,
  patch: {
    status: 'pending' | 'sent' | 'failed';
    error?: string | null;
    wa_message_id?: string | null;
  },
): Promise<void> {
  const { error } = await client.from('whatsapp_outbound_messages').update(patch).eq('id', id);
  if (error) throw new Error(error.message);
}
