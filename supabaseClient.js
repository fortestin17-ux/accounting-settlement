const env = window.__ENV || {};
const supabaseUrl = env.SUPABASE_URL || '';
const supabaseAnonKey = env.SUPABASE_ANON_KEY || '';

const createClient = supabaseUrl && supabaseAnonKey
  ? (await import('https://esm.sh/@supabase/supabase-js@2.116.0')).createClient
  : null;

export const supabase = createClient
  ? createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        flowType: 'pkce',
        storage: window.localStorage,
        storageKey: 'settlement-auth'
      },

      global: { headers: { 'x-application-name': 'settlement-dashboard' } }
    })
  : null;

/* All tables and functions live in schema public. */
const TABLE_RECORDS = 'records';
const TABLE_SETTINGS = 'app_settings';

/* Accounts are this system's own (profiles). get_my_access() returns the signed-in
   user's profile plus the Settlement employee they are linked to; login_email() turns a username into its email. */

function toDashboardUser(p) {
  const name = p.displayName || p.username || (p.email || '').split('@')[0] || 'User';
  return {
    username: p.username || p.email,
    uid: p.id,
    email: (p.email || '').toLowerCase(),
    name,
    role: p.isAdmin ? 'admin' : 'employee',
    employeeId: p.employeeId == null ? null : Number(p.employeeId),
    employeeCode: p.employeeCode || null
  };
}

async function requireClient() {
  if (!supabase) throw new Error('Supabase is not configured. Set SUPABASE_URL and SUPABASE_ANON_KEY.');
  return supabase;
}

// The signed-in user's Settlement access. Signs out and throws for inactive or unlinked accounts.
async function loadAccessOnce(client) {
  const { data, error } = await client.rpc('get_my_access');
  if (error) throw error;
  if (!data) {
    // No account row at all: leave a request for an admin.
    try { await client.rpc('request_access'); } catch (_) { /* ignore */ }
    await client.auth.signOut({ scope: 'local' });
    const e = new Error('This account is waiting for administrator approval.');
    e.code = 'no_access';
    throw e;
  }
  if (!data.isActive) {
    await client.auth.signOut({ scope: 'local' });
    const e = new Error('This account is not active. Ask an administrator to enable it.');
    e.code = 'account_disabled';
    throw e;
  }
  if (!data.isMember) {
    // Best-effort: leaves a row in access_requests for admin to see/approve. Never blocks sign-out.
    try { await client.rpc('request_access'); } catch (_) { /* ignore */ }
    await client.auth.signOut({ scope: 'local' });
    const e = new Error('This account has no access to Settlement yet. A request has been sent to an administrator.');
    e.code = 'no_access';
    throw e;
  }
  return toDashboardUser(data);
}

// Sign-in runs this twice (login form + SIGNED_IN listener). A turned-away account is signed out by whichever
// runs first, so the second would hit the RPC as anon and show "permission denied": repeat the rejection instead.
let lastAccessRejection = null;
async function loadAccess(client) {
  const { data: s } = await client.auth.getSession();
  if (!s.session && lastAccessRejection && Date.now() - lastAccessRejection.at < 15000) throw lastAccessRejection.error;
  try {
    return await loadAccessOnce(client);
  } catch (e) {
    if (e && (e.code === 'no_access' || e.code === 'account_disabled')) lastAccessRejection = { error: e, at: Date.now() };
    throw e;
  }
}

/* Creates a login. It grants NO Settlement access: the request goes to the admin queue (request_access);
   a Settlement admin approves it and links the employee. Resolves 'confirm' when the email must be confirmed
   first, 'pending' when waiting for approval. */
async function signUp(name, email, password, lang) {
  const client = await requireClient();
  const { data, error } = await client.auth.signUp({
    email, password,
    options: { data: { full_name: name, lang: lang || 'en' }, emailRedirectTo: window.location.origin + window.location.pathname }
  });
  if (error) {
    const err = new Error(error.message);
    if (/registered|exists/i.test(error.message)) err.code = 'email_registered';
    throw err;
  }
  // Supabase hides duplicates by returning a user with no identities.
  if (data.user && Array.isArray(data.user.identities) && !data.user.identities.length) {
    const err = new Error('User already registered');
    err.code = 'email_registered';
    throw err;
  }
  if (!data.session) return 'confirm'; // the request is filed at their first sign-in (loadAccessOnce)
  try { await client.rpc('request_access'); } catch (_) { /* ignore */ }
  await client.auth.signOut();
  return 'pending';
}

/* Username-only sign-up, entirely in the browser (no server key needed): a hidden stand-in address
   (<uuid>@users.noemail.invalid, never shown) is the Supabase login; the username is stored as
   username_requested. Then file the request and sign out. Needs Auth email confirmation OFF.
   Errors carry .code: invalid_username | weak_password | username_taken | too_many_attempts | create_failed */
const STANDIN_DOMAIN = 'users.noemail.invalid';
async function signUpUsername(name, username, password) {
  const client = await requireClient();
  const un = String(username || '').trim();
  const fail = (code, msg) => { const e = new Error(msg || code); e.code = code; return e; };
  if (!/^[A-Za-z0-9가-힣._-]{2,32}$/.test(un)) throw fail('invalid_username');
  if (String(password || '').length < 6) throw fail('weak_password');
  const { data: free } = await client.rpc('username_available', { p_username: un });
  if (free === false) throw fail('username_taken');
  const email = `${crypto.randomUUID()}@${STANDIN_DOMAIN}`;
  const { data, error } = await client.auth.signUp({
    email, password, options: { data: { full_name: String(name || '').trim(), username_requested: un } }
  });
  if (error) throw fail(error.status === 429 || /rate|seconds/i.test(error.message || '') ? 'too_many_attempts' : 'create_failed', error.message);
  if (!data.session) throw fail('create_failed', 'Sign-up needs email confirmation, which a hidden address cannot do.');
  try { await client.rpc('request_access'); } catch (_) { /* ignore */ }
  await client.auth.signOut();
  return 'pending';
}

// Accepts a username (e.g. "alex") or an email, (login_email).
async function resolveLoginEmail(client, login) {
  const value = String(login || '').trim();
  if (!value || value.includes('@')) return value;
  const { data } = await client.rpc('login_email', { p_login: value });
  return data || '';
}

async function signInWithPassword(login, password) {
  const client = await requireClient();
  const email = await resolveLoginEmail(client, login);
  // Unknown usernames get the same message as a wrong password.
  if (!email) throw new Error('Invalid login credentials');
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return loadAccess(client);
}

async function signInWithGoogle() {
  const client = await requireClient();
  const { error } = await client.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: window.location.origin + window.location.pathname }
  });
  if (error) throw error;
}

async function resetPassword(login) {
  const client = await requireClient();
  const email = await resolveLoginEmail(client, login);
  // Say nothing about whether the account exists.
  if (!email) return;
  // A username-only login has a hidden address nobody can read: say so instead of mailing it.
  if (/@users\.noemail\.invalid$/i.test(email)) { const e = new Error('no email'); e.code = 'no_email'; throw e; }
  const { error } = await client.auth.resetPasswordForEmail(email, {
    // ?lv_recovery=1 tells the page to open "Set a new password" after the link signs the user in.
    redirectTo: window.location.origin + window.location.pathname + '?lv_recovery=1'
  });
  if (error) throw error;
}

// Resumes an existing session (reload, Google redirect, reset link); null when signed out.
async function getDashboardUser() {
  const client = await requireClient();
  const { data, error } = await client.auth.getSession();
  if (error) throw error;
  if (!data.session) return null;
  return loadAccess(client);
}

async function updatePassword(password) {
  const client = await requireClient();
  const { error } = await client.auth.updateUser({ password });
  if (error) throw error;
}

// event: SIGNED_IN, SIGNED_OUT, PASSWORD_RECOVERY, TOKEN_REFRESHED, USER_UPDATED …
function onAuthChange(callback) {
  if (!supabase) return () => {};
  const { data } = supabase.auth.onAuthStateChange((event, session) => callback(event, session));
  return () => data.subscription.unsubscribe();
}

async function signOut() {
  if (!supabase) return;
  await supabase.auth.signOut({ scope: 'local' });
}

// Admin only (Settings › Accounts).
async function listMembers() {
  const client = await requireClient();
  const { data, error } = await client.rpc('list_members');
  if (error) throw error;
  return data || [];
}

// Admin only. Links an account (username or email) to a Settlement employee,
// or updates the link if one already exists.
async function setMember(login, employeeId, employeeCode, isAdmin) {
  const client = await requireClient();
  const { error } = await client.rpc('set_member', {
    p_login: login, p_employee_id: employeeId, p_code: employeeCode, p_admin: !!isAdmin
  });
  if (error) throw error;
}

// Admin only. Unlinks an account from Settlement (the login itself is untouched).
async function removeMember(login) {
  const client = await requireClient();
  const { error } = await client.rpc('remove_member', { p_login: login });
  if (error) throw error;
}

// Admin only. Pending access requests (accounts that signed in without a Settlement link).
async function listAccessRequests() {
  const client = await requireClient();
  const { data, error } = await client.rpc('list_access_requests');
  if (error) throw error;
  return data || [];
}

// Admin only. Marks a pending request rejected (the account can request again by signing in).
async function denyAccessRequest(userId) {
  const client = await requireClient();
  const { error } = await client.rpc('deny_access_request', { p_user_id: userId });
  if (error) throw error;
}

/* ── Records (records) ─────────────────────────────────────────────
   Every list the app keeps (incentives, fbSettlements, …) is stored one row per record;
   the record itself is `data`. Deleting is a soft delete (deleted_at). */
const PAGE = 1000;

async function fetchRecords() {
  const client = await requireClient();
  const page = (offset) => client.from(TABLE_RECORDS)
    .select('collection, id, data')
    .is('deleted_at', null)
    .order('collection').order('id')
    .range(offset, offset + PAGE - 1);
  // Pages load a few at a time instead of one after the other; stop at the first short page.
  const BATCH = 3;
  const rows = [];
  for (let start = 0; ; start += BATCH * PAGE) {
    const res = await Promise.all(Array.from({ length: BATCH }, (_, k) => page(start + k * PAGE)));
    let full = true;
    for (const r of res) {
      if (r.error) throw r.error;
      rows.push(...(r.data || []));
      full = full && !!r.data && r.data.length === PAGE;
    }
    if (!full) break;
  }
  const out = {};
  rows.forEach((r) => { (out[r.collection] = out[r.collection] || []).push(r.data); });
  return out;
}

// rows: [{ collection, id, employee_codes, data }]. Throws on the first failed chunk.
async function upsertRecords(rows) {
  const client = await requireClient();
  for (let i = 0; i < rows.length; i += 200) {
    const chunk = rows.slice(i, i + 200).map((r) => ({ ...r, deleted_at: null }));
    const { error } = await client.from(TABLE_RECORDS).upsert(chunk, { onConflict: 'collection,id' });
    if (error) throw error;
  }
}

async function deleteRecords(collection, ids) {
  const client = await requireClient();
  if (!ids.length) return;
  const { error } = await client.from(TABLE_RECORDS)
    .update({ deleted_at: new Date().toISOString() })
    .eq('collection', collection).in('id', ids);
  if (error) throw error;
}

/* ── Settings (app_settings): one JSON value per key ── */
async function fetchSettings() {
  const client = await requireClient();
  const { data, error } = await client.from(TABLE_SETTINGS).select('key, value');
  if (error) throw error;
  return Object.fromEntries((data || []).map((r) => [r.key, r.value]));
}

// entries: [{ key, value, admin_only }]
async function saveSettings(entries) {
  const client = await requireClient();
  if (!entries.length) return;
  const { error } = await client.from(TABLE_SETTINGS).upsert(entries, { onConflict: 'key' });
  if (error) throw error;
}


/* ── Demo mode ─────────────────────────────────────────────────────
   With no SUPABASE_URL / SUPABASE_ANON_KEY the app runs against the browser's localStorage:
   demo sign-ins, records and settings persist on this device only and nothing leaves the browser. */
const DEMO_USERS = {
  admin: { pw: 'admin1234', user: { username: 'admin', uid: 'demo-admin', email: 'admin@example.com', name: 'Demo Admin', role: 'admin', employeeId: null, employeeCode: null } },
  alex:  { pw: 'demo1234',  user: { username: 'alex', uid: 'demo-alex', email: 'alex@example.com', name: 'Alex Kim', role: 'employee', employeeId: 1, employeeCode: 'EK' } },
};
const demoRead = (k, d) => { try { return JSON.parse(localStorage.getItem('settlement:demo:' + k)) ?? d; } catch (_) { return d; } };
const demoWrite = (k, v) => localStorage.setItem('settlement:demo:' + k, JSON.stringify(v));
const demoApi = {
  supabase: {},   /* truthy so the app treats the backend as available; never called in demo mode */
  demo: true,
  async signInWithPassword(login, password) {
    const a = DEMO_USERS[String(login || '').trim().toLowerCase()];
    if (!a || a.pw !== password) { const e = new Error('Invalid login credentials'); e.code = 'invalid_credentials'; throw e; }
    sessionStorage.setItem('settlement:demo:user', a.user.username);
    return a.user;
  },
  async signInWithGoogle() { throw new Error('Google sign-in is not available in demo mode.'); },
  async signUp() { throw new Error('Sign-up is not available in demo mode.'); },
  async signUpUsername() { throw new Error('Sign-up is not available in demo mode.'); },
  async resetPassword() { throw new Error('Password reset is not available in demo mode.'); },
  async getDashboardUser() { const u = sessionStorage.getItem('settlement:demo:user'); return u && DEMO_USERS[u] ? DEMO_USERS[u].user : null; },
  async updatePassword() { throw new Error('Not available in demo mode.'); },
  onAuthChange() { return () => {}; },
  async signOut() { sessionStorage.removeItem('settlement:demo:user'); },
  async listMembers() { return []; },
  async setMember() {},
  async removeMember() {},
  async listAccessRequests() { return []; },
  async denyAccessRequest() {},
  async fetchRecords() {
    const store = demoRead('records', {}); const out = {};
    Object.keys(store).forEach((c) => { out[c] = Object.keys(store[c]).map((id) => store[c][id]); });
    return out;
  },
  async upsertRecords(rows) {
    const store = demoRead('records', {});
    rows.forEach((r) => { (store[r.collection] = store[r.collection] || {})[r.id] = r.data; });
    demoWrite('records', store);
  },
  async deleteRecords(collection, ids) {
    const store = demoRead('records', {});
    ids.forEach((id) => { if (store[collection]) delete store[collection][id]; });
    demoWrite('records', store);
  },
  async fetchSettings() { return demoRead('settings', {}); },
  async saveSettings(entries) {
    const st = demoRead('settings', {});
    entries.forEach((e) => { st[e.key] = e.value; });
    demoWrite('settings', st);
  },
};

window.AppSupabase = supabase ? {
  supabase,
  signInWithPassword,
  signInWithGoogle,
  signUp,
  signUpUsername,
  resetPassword,
  getDashboardUser,
  updatePassword,
  onAuthChange,
  signOut,
  listMembers,
  setMember,
  removeMember,
  listAccessRequests,
  denyAccessRequest,
  fetchRecords,
  upsertRecords,
  deleteRecords,
  fetchSettings,
  saveSettings,
} : demoApi;
