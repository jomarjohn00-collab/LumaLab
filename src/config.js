// PUBLIC runtime config. Left empty, LumaLab runs in Local mode (everything on-device, no accounts).
// The build (scripts/build-web.mjs) fills it from the SUPABASE_URL / SUPABASE_ANON_KEY / AI_FUNCTION / PUBLIC_URL environment
// variables (GitHub → Settings → Secrets and variables → Actions → Variables). The anon key is public by design; Row Level
// Security protects the data. NEVER put a service_role key here.
window.LUMALAB_CONFIG = { SUPABASE_URL: '', SUPABASE_ANON_KEY: '', AI_FUNCTION: 'ai-assistant', PUBLIC_URL: '' };
