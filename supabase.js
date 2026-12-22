// ERINA BUSINESS - Supabase接続設定

const SUPABASE_URL = "https://xwnoxgkupekdmwfdrixd.supabase.co";

// 自分のメモに保存したPublishable keyを貼り付ける
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_0cjVerVn0MLM648TK8CMfg_ziA3G2uu";

const supabaseClient = window.supabase.createClient(
  SUPABASE_URL,
  SUPABASE_PUBLISHABLE_KEY
);

window.supabaseClient = supabaseClient;
