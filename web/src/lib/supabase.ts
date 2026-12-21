import { createClient } from "@supabase/supabase-js";
import type { Database } from "./database.types";
import { clientInfoHeaders, SITE_CLIENT_INFO } from "./client-info";
import { timedFetch } from "./supabase-fetch";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

export const supabase = createClient<Database>(supabaseUrl, supabaseAnonKey, {
  auth: { persistSession: false, autoRefreshToken: false },
  global: {
    headers: clientInfoHeaders(SITE_CLIENT_INFO),
    fetch: timedFetch,
  },
}).schema("public");
// timedFetch repeats a failed read once; the SDK would add up to three more.
// createClient() has no option for this, but the PostgrestClient it returns does.
supabase.retry = false;

export const STORAGE_BASE_URL = `${supabaseUrl}/storage/v1/object/public/sources`;
