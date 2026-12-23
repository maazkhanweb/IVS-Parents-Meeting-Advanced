import { createClient, SupabaseClient } from '@supabase/supabase-js';

const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim() || '';
const supabaseAnonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim() || '';

let parsedHost = '';
let hasValidUrl = false;
let configError: string | null = null;

if (supabaseUrl && /^https?:\/\//i.test(supabaseUrl)) {
  try {
    parsedHost = new URL(supabaseUrl).hostname;
    if (supabaseUrl.includes('YOUR_PROJECT_ID')) {
      hasValidUrl = false;
    } else if (/\.vercel\.(com|app)$/i.test(parsedHost)) {
      hasValidUrl = false;
      configError = `Invalid VITE_SUPABASE_URL ("${parsedHost}"). Use your Supabase Project URL (https://<project-ref>.supabase.co), not a Vercel URL.`;
    } else {
      hasValidUrl = Boolean(parsedHost);
    }
  } catch {
    hasValidUrl = false;
    configError = 'VITE_SUPABASE_URL is not a valid URL. Expected https://<project-ref>.supabase.co.';
  }
}

const isSecretKey = /^sb_secret_/i.test(supabaseAnonKey);
if (isSecretKey) {
  configError = 'Refused to initialize Supabase with a secret key (sb_secret_...). Use the Publishable/Anon key in VITE_SUPABASE_ANON_KEY and rotate the exposed secret key in Supabase.';
}

export const supabaseHost = parsedHost;
export const supabaseConfigError = configError;

export const isSupabaseConfigured = Boolean(
  hasValidUrl &&
  supabaseAnonKey &&
  !isSecretKey &&
  !supabaseAnonKey.includes('YOUR_SUPABASE_ANON_KEY')
);

let client: SupabaseClient | null = null;

if (isSupabaseConfigured) {
  client = createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
    realtime: {
      params: {
        eventsPerSecond: 10,
      },
    },
  });
}

export const supabase: SupabaseClient | null = client;
