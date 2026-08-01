import {
  BufferJSON,
  initAuthCreds,
  proto,
  type AuthenticationCreds,
  type SignalDataTypeMap,
} from '@whiskeysockets/baileys';
import type { SupabaseClient } from '@supabase/supabase-js';
import { decryptText, encryptText } from '../crypto.js';
import {
  clearAuthState,
  deleteAuthStateKey,
  listAuthState,
  upsertAuthState,
  type AuthStateRow,
} from '../supabase.js';

const CREDS_KEY_TYPE = 'creds';
const CREDS_KEY_ID = '';

function serialize(value: unknown): string {
  return JSON.stringify(value, BufferJSON.replacer);
}

function deserialize<T>(raw: string): T {
  return JSON.parse(raw, BufferJSON.reviver) as T;
}

function rowKey(type: string, id: string): string {
  return `${type}\0${id}`;
}

export async function useSupabaseAuthState(options: {
  client: SupabaseClient;
  sessionId: string;
  sessionSecret: string;
}) {
  const { client, sessionId, sessionSecret } = options;
  const rows = await listAuthState(client, sessionId);
  const byKey = new Map(rows.map((r) => [rowKey(r.key_type, r.key_id), r]));

  const credsRow = byKey.get(rowKey(CREDS_KEY_TYPE, CREDS_KEY_ID));
  const creds: AuthenticationCreds = credsRow
    ? deserialize<AuthenticationCreds>(
        decryptText(sessionSecret, {
          ciphertext: credsRow.ciphertext,
          iv: credsRow.iv,
          authTag: credsRow.auth_tag,
        }),
      )
    : initAuthCreds();

  async function writeEncrypted(keyType: string, keyId: string, value: unknown): Promise<void> {
    const blob = encryptText(sessionSecret, serialize(value));
    await upsertAuthState(client, {
      session_id: sessionId,
      key_type: keyType,
      key_id: keyId,
      ciphertext: blob.ciphertext,
      iv: blob.iv,
      auth_tag: blob.authTag,
    });
    byKey.set(rowKey(keyType, keyId), {
      id: '',
      session_id: sessionId,
      key_type: keyType,
      key_id: keyId,
      ciphertext: blob.ciphertext,
      iv: blob.iv,
      auth_tag: blob.authTag,
    } satisfies AuthStateRow);
  }

  const keys = {
    get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
      const data: { [id: string]: SignalDataTypeMap[T] } = {};
      await Promise.all(
        ids.map(async (id) => {
          let row = byKey.get(rowKey(type, id));
          if (!row) {
            const fresh = await listAuthState(client, sessionId);
            for (const r of fresh) byKey.set(rowKey(r.key_type, r.key_id), r);
            row = byKey.get(rowKey(type, id));
          }
          if (!row) return;
          let value = deserialize<SignalDataTypeMap[T]>(
            decryptText(sessionSecret, {
              ciphertext: row.ciphertext,
              iv: row.iv,
              authTag: row.auth_tag,
            }),
          );
          if (type === 'app-state-sync-key' && value) {
            value = proto.Message.AppStateSyncKeyData.fromObject(
              value as object,
            ) as unknown as SignalDataTypeMap[T];
          }
          data[id] = value;
        }),
      );
      return data;
    },
    set: async (data: {
      [T in keyof SignalDataTypeMap]?: {
        [id: string]: SignalDataTypeMap[T] | null;
      };
    }) => {
      const tasks: Promise<void>[] = [];
      for (const category of Object.keys(data) as (keyof SignalDataTypeMap)[]) {
        const entries = data[category];
        if (!entries) continue;
        for (const id of Object.keys(entries)) {
          const value = entries[id];
          if (value === null || value === undefined) {
            tasks.push(
              deleteAuthStateKey(client, sessionId, category, id).then(() => {
                byKey.delete(rowKey(category, id));
              }),
            );
          } else {
            tasks.push(writeEncrypted(category, id, value));
          }
        }
      }
      await Promise.all(tasks);
    },
  };

  return {
    state: { creds, keys },
    saveCreds: async () => {
      await writeEncrypted(CREDS_KEY_TYPE, CREDS_KEY_ID, creds);
    },
    clear: async () => {
      await clearAuthState(client, sessionId);
      byKey.clear();
    },
  };
}
