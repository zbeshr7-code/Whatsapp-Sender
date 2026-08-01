import { config as loadEnv } from 'dotenv';
import { z } from 'zod';

loadEnv();

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(8080),
  SUPABASE_URL: z.string().url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(20),
  WHATSAPP_SESSION_SECRET: z.string().min(32),
  GATEWAY_SHARED_SECRET: z.string().min(16),
  SESSION_SLUG: z.string().min(1).default('default'),
  LOG_LEVEL: z.string().default('info'),
});

export type GatewayConfig = z.infer<typeof envSchema>;

export function loadConfig(): GatewayConfig {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid gateway env: ${details}`);
  }
  return parsed.data;
}
