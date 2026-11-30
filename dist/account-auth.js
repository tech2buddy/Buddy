(() => {
  const SUPABASE_URL = window.BuddyConfig?.supabaseUrl;
  const SUPABASE_PUBLISHABLE_KEY = window.BuddyConfig?.supabasePublishableKey;
  const dialog = document.querySelector('#account-dialog');
  const accountState = dialog?.querySelector('.account-access-state');
  const sdk = window.supabase;

  if (!sdk?.createClient) {
    if (accountState) {
      const message = document.createElement('p');
      message.textContent = 'Account services could not load. Please try again shortly.';
      accountState.replaceChildren(message);
    }
    return;
  }

  if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) {
    if (accountState) {
      const message = document.createElement('p');
      message.textContent = 'Account services are not configured yet. Please try again later.';
      accountState.replaceChildren(message);
    }
    return;
  }

  const client = sdk.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    auth: {
      autoRefreshToken: true,
      detectSessionInUrl: true,
      flowType: 'pkce',
      persistSession: true
    }
  });

  const safeReturnPath = () => {
    const requested = new URLSearchParams(window.location.search).get('return');
    if (!requested) return '';
    try {
      const target = new URL(requested, window.location.origin);
      if (target.origin !== window.location.origin || !target.pathname.endsWith('/dashboard.html')) return '';
      if (!/^#application\/[1-7]$/.test(target.hash)) return '';
      return `${target.pathname}${target.hash}`;
    } catch {
      return '';
    }
  };

  const confirmationRedirect = () => {
    const target = new URL('index.html', window.location.origin);
    target.searchParams.set('open', 'account');
    const returnPath = safeReturnPath();
    if (returnPath) target.searchParams.set('return', returnPath);
    return target.toString();
  };

  const passwordRecoveryRedirect = () => {
    const target = new URL('index.html', window.location.origin);
    target.searchParams.set('open', 'account');
    target.searchParams.set('recovery', '1');
    return target.toString();
  };

  const completeSignIn = () => {
    const returnPath = safeReturnPath();
    if (returnPath) window.location.replace(`${window.location.origin}${returnPath}`);
  };

  window.BuddyAuth = Object.freeze({
    getSession: () => client.auth.getSession(),
    getUser: () => client.auth.getUser(),
    signOut: () => client.auth.signOut(),
    async getProfile() {
      const { data: { user }, error: authError } = await client.auth.getUser();
      if (authError || !user) return { data: null, error: authError || new Error('Sign in required') };
      return client.from('profiles').select('*').eq('id', user.id).maybeSingle();
    },
    async getLoanHistory() {
      const { data: { user }, error: authError } = await client.auth.getUser();
      if (authError || !user) return { data: null, error: authError || new Error('Sign in required') };
      return client.from('buddy_loan_disbursements')
        .select('principal_amount,disbursed_at')
        .eq('user_id', user.id)
        .order('disbursed_at', { ascending: false });
    },
    async getCurrentApplication() {
      const { data: { user }, error: authError } = await client.auth.getUser();
      if (authError || !user) return { data: null, error: authError || new Error('Sign in required') };
      return client.from('student_loan_applications')
        .select('id,requested_amount,current_step,status,bursary_status,bursary_name,residence_confirmed_at,created_at,updated_at')
        .eq('user_id', user.id)
        .order('updated_at', { ascending: false }).limit(1).maybeSingle();
    },
    async getCurrentOffer(applicationId) {
      const { data: { user }, error: authError } = await client.auth.getUser();
      if (authError || !user) return { data: null, error: authError || new Error('Sign in required') };
      let targetId = applicationId;
      if (!targetId) {
        const current = await this.getCurrentApplication();
        if (current.error) return current;
        targetId = current.data?.id;
      }
      if (!targetId) return { data: null, error: null };
      const offerResult = await client.from('buddy_application_offers').select('id,application_id,principal_amount,interest_amount,initiation_fee,service_fee,total_repayment,repayment_date,offer_status,payment_reference,created_at')
        .eq('application_id', targetId).maybeSingle();
      if (offerResult.error || !offerResult.data) return offerResult;
      const [mandateResult, collectionResult] = await Promise.all([
        client.from('debit_mandates').select('id,provider,status,status_detail,account_bank,account_last4,amount_cents,collection_date,tracking_days,approved_at,created_at')
          .eq('offer_id', offerResult.data.id).order('created_at', { ascending: false }).limit(1).maybeSingle(),
        client.from('loan_collections').select('id,status,amount_cents,status_detail,updated_at')
          .eq('application_id', targetId).order('updated_at', { ascending: false }).limit(5)
      ]);
      return {
        data: { ...offerResult.data, debit_mandate: mandateResult.data || null, collections: collectionResult.data || [] },
        error: null
      };
    },
    async decideOffer(offerId, accept) {
      return client.rpc('student_accept_buddy_offer', { p_offer_id: offerId, p_accept: Boolean(accept) });
    },
    // Sends bank details straight to Buddy's server, which checks the account holder with the
    // payment provider and asks the bank for a DebiCheck approval. Nothing here marks it approved.
    async startDebitOrder(details) {
      const { data: { session }, error: sessionError } = await client.auth.getSession();
      if (sessionError || !session) return { data: null, error: sessionError || new Error('Sign in required') };
      try {
        const response = await fetch(`${SUPABASE_URL}/functions/v1/mandate-start`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}`, apikey: SUPABASE_PUBLISHABLE_KEY },
          body: JSON.stringify(details)
        });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) return { data: null, error: new Error(body.error || 'We could not set up the debit order.') };
        return { data: body, error: null };
      } catch {
        return { data: null, error: new Error('We could not reach Buddy. Check your connection and try again.') };
      }
    },
    async saveDraftApplication(applicationId, requestedAmount, currentStep) {
      const { data: { user }, error: authError } = await client.auth.getUser();
      if (authError || !user) return { data: null, error: authError || new Error('Sign in required') };
      const values = { requested_amount: requestedAmount, current_step: currentStep };
      if (applicationId) {
        return client.from('student_loan_applications').update(values)
          .eq('id', applicationId).eq('user_id', user.id).eq('status', 'draft')
          .select('id,requested_amount,current_step,status,created_at,updated_at').maybeSingle();
      }
      const { data: existing, error: lookupError } = await client.from('student_loan_applications')
        .select('id').eq('user_id', user.id).eq('status', 'draft')
        .order('updated_at', { ascending: false }).limit(1).maybeSingle();
      if (lookupError) return { data: null, error: lookupError };
      if (existing?.id) {
        return client.from('student_loan_applications').update(values)
          .eq('id', existing.id).eq('user_id', user.id).eq('status', 'draft')
          .select('id,requested_amount,current_step,status,created_at,updated_at').maybeSingle();
      }
      return client.from('student_loan_applications').insert({ ...values, user_id: user.id })
        .select('id,requested_amount,current_step,status,created_at,updated_at').single();
    },
    async submitApplication({ bursaryStatus, bursaryName, residenceConfirmed }) {
      const { data: { user }, error: authError } = await client.auth.getUser();
      if (authError || !user) return { data: null, error: authError || new Error('Sign in required') };
      return client.rpc('submit_student_application', {
        p_bursary_status: bursaryStatus,
        p_bursary_name: bursaryName,
        p_residence_confirmed: residenceConfirmed
      });
    },
    async getActivityEvents() {
      const { data: { user }, error: authError } = await client.auth.getUser();
      if (authError || !user) return { data: null, error: authError || new Error('Sign in required') };
      return client.from('student_activity_events')
        .select('id,event_type,title,detail,created_at,application_id')
        .eq('user_id', user.id).order('created_at', { ascending: false }).limit(50);
    },
    async subscribeToActivity(onUpdate) {
      const { data: { user }, error: authError } = await client.auth.getUser();
      if (authError || !user) return { data: null, error: authError || new Error('Sign in required') };
      const channel = client.channel(`buddy-activity-${user.id}-${crypto.randomUUID()}`)
        .on('postgres_changes', {
          event: 'INSERT', schema: 'public', table: 'student_activity_events', filter: `user_id=eq.${user.id}`
        }, onUpdate)
        .on('postgres_changes', {
          event: '*', schema: 'public', table: 'student_document_reviews', filter: `user_id=eq.${user.id}`
        }, onUpdate)
        .on('postgres_changes', {
          event: '*', schema: 'public', table: 'buddy_application_offers', filter: `user_id=eq.${user.id}`
        }, onUpdate)
        .on('postgres_changes', {
          event: '*', schema: 'public', table: 'debit_mandates', filter: `user_id=eq.${user.id}`
        }, onUpdate)
        .on('postgres_changes', {
          event: '*', schema: 'public', table: 'loan_collections', filter: `user_id=eq.${user.id}`
        }, onUpdate)
        .subscribe();
      return { data: { unsubscribe: () => client.removeChannel(channel) }, error: null };
    },
    async updateProfile(changes) {
      const { data: { user }, error: authError } = await client.auth.getUser();
      if (authError || !user) return { data: null, error: authError || new Error('Sign in required') };
      return client.from('profiles').update({ ...changes, updated_at: new Date().toISOString() }).eq('id', user.id).select('*').single();
    },
    async listDocuments() {
      const { data: { user }, error: authError } = await client.auth.getUser();
      if (authError || !user) return { data: null, error: authError || new Error('Sign in required') };
      const { data: files, error: storageError } = await client.storage.from('student-documents').list(user.id, { limit: 40, sortBy: { column: 'created_at', order: 'desc' } });
      if (storageError) return { data: null, error: storageError };
      const { data: reviews, error: reviewError } = await client.from('student_document_reviews')
        .select('object_path,application_id,document_type,review_status,review_note,reviewed_at,created_at')
        .eq('user_id', user.id);
      if (reviewError) return { data: null, error: reviewError };
      const reviewByPath = new Map((reviews || []).map(review => [review.object_path, review]));
      return { data: (files || []).map(file => ({ ...file, review: reviewByPath.get(`${user.id}/${file.name}`) || null })), error: null };
    },
    async uploadDocument(type, file, applicationId = null) {
      const types = new Set(['south_african_id', 'proof_of_registration', 'proof_of_residence', 'bank_statements']);
      const mimeExtensions = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png' };
      if (!types.has(type) || !file || !mimeExtensions[file.type] || file.size <= 0 || file.size > 10 * 1024 * 1024) {
        return { data: null, error: new Error('Choose a PDF, JPG or PNG file under 10 MB.') };
      }
      const { data: { user }, error: authError } = await client.auth.getUser();
      if (authError || !user) return { data: null, error: authError || new Error('Sign in required') };
      const path = `${user.id}/${type}-${crypto.randomUUID()}.${mimeExtensions[file.type]}`;
      const { data, error } = await client.storage.from('student-documents').upload(path, file, { contentType: file.type, cacheControl: '0', upsert: false });
      if (error) return { data: null, error };
      const { error: reviewError } = await client.from('student_document_reviews').insert({
        user_id: user.id,
        object_path: path,
        document_type: type,
        ...(applicationId ? { application_id: applicationId } : {})
      });
      if (reviewError) {
        await client.storage.from('student-documents').remove([path]);
        return { data: null, error: reviewError };
      }
      return { data, error: null };
    },
    async downloadDocument(path) {
      const { data: { user }, error: authError } = await client.auth.getUser();
      if (authError || !user) return { data: null, error: authError || new Error('Sign in required') };
      const pattern = new RegExp(`^${user.id}/(south_african_id|proof_of_registration|proof_of_residence|bank_statements)-[0-9a-f-]+\\.(pdf|jpg|png)$`, 'i');
      if (!pattern.test(path || '')) return { data: null, error: new Error('Invalid document path') };
      return client.storage.from('student-documents').download(path);
    },
    async deleteDocument(path) {
      const { data: { user }, error: authError } = await client.auth.getUser();
      if (authError || !user) return { data: null, error: authError || new Error('Sign in required') };
      const pattern = new RegExp(`^${user.id}/(south_african_id|proof_of_registration|proof_of_residence|bank_statements)-[0-9a-f-]+\\.(pdf|jpg|png)$`, 'i');
      if (!pattern.test(path || '')) return { data: null, error: new Error('Invalid document path') };
      const { data, error } = await client.storage.from('student-documents').remove([path]);
      if (error) return { data: null, error };
      await client.from('student_document_reviews').delete().eq('user_id', user.id).eq('object_path', path);
      return { data, error: null };
    }
  });

  if (!dialog || !accountState) {
    client.auth.onAuthStateChange((event, session) => {
      window.dispatchEvent(new CustomEvent('buddy-auth-state', { detail: { event, session } }));
    });
    client.auth.getSession().then(({ data, error }) => {
      window.dispatchEvent(new CustomEvent('buddy-auth-ready', { detail: { session: error ? null : data?.session ?? null } }));
    });
    return;
  }

  accountState.innerHTML = `
    <div class="auth-panel">
      <div class="account-options" role="tablist" aria-label="Account access">
        <button type="button" role="tab" id="auth-signup-tab" aria-selected="true">Sign up</button>
        <button type="button" role="tab" id="auth-login-tab" aria-selected="false">Log in</button>
      </div>
      <form id="account-form" novalidate>
        <label class="account-field" for="account-email">University email
          <input id="account-email" name="email" type="email" inputmode="email" autocomplete="email" placeholder="name@spu.ac.za" required>
          <small>Use your SPU-issued email address.</small>
        </label>
        <div class="account-field">
          <label for="account-password">Password</label>
          <div class="account-password-wrap"><input id="account-password" name="password" type="password" autocomplete="new-password" required><button class="account-show-password" type="button" data-password-toggle="account-password" aria-label="Show password" aria-pressed="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12s3.4-6 9.5-6 9.5 6 9.5 6-3.4 6-9.5 6-9.5-6-9.5-6Z"/><circle cx="12" cy="12" r="2.6"/></svg></button></div>
          <small id="password-help">Use at least 12 characters.</small>
        </div>
        <div class="account-field" id="confirm-password-field">
          <label for="account-confirm-password">Confirm password</label>
          <div class="account-password-wrap"><input id="account-confirm-password" name="confirmPassword" type="password" autocomplete="new-password" required><button class="account-show-password" type="button" data-password-toggle="account-confirm-password" aria-label="Show confirmation password" aria-pressed="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12s3.4-6 9.5-6 9.5 6 9.5 6-3.4 6-9.5 6-9.5-6-9.5-6Z"/><circle cx="12" cy="12" r="2.6"/></svg></button></div>
        </div>
        <p class="account-opening-note">Your university email secures your Buddy account and keeps your application updates connected to you.</p>
        <p class="auth-message" id="account-auth-message" role="status" aria-live="polite"></p>
        <button class="button button-dark account-submit" id="account-auth-submit" type="submit">Create account <span aria-hidden="true">↗</span></button>
        <button class="auth-forgot-password" id="auth-forgot-password" type="button" hidden>Forgot password?</button>
      </form>
      <section class="auth-verification-success" id="auth-verification-success" aria-live="polite" tabindex="-1" hidden>
        <div class="auth-success-mark" aria-hidden="true"><svg viewBox="0 0 48 48"><path d="m13 25 7.5 7.5L35 17"/></svg></div>
        <p class="auth-success-eyebrow">ONE QUICK STEP</p>
        <h3>Check your inbox.</h3>
        <p class="auth-success-copy">We’ve sent a verification link to <strong id="auth-verification-email"></strong>. Open it to confirm your email and finish setting up your account.</p>
        <button type="button" class="auth-return-login" id="auth-return-login">Back to sign in <span aria-hidden="true">↗</span></button>
        <p class="auth-success-footnote">Can’t find it? Check your spam or junk folder.</p>
      </section>
      <div class="auth-signed-in" id="account-signed-in" hidden></div>
    </div>`;

  const signupTab = document.querySelector('#auth-signup-tab');
  const loginTab = document.querySelector('#auth-login-tab');
  const form = document.querySelector('#account-form');
  const emailInput = document.querySelector('#account-email');
  const passwordInput = document.querySelector('#account-password');
  const confirmField = document.querySelector('#confirm-password-field');
  const confirmInput = document.querySelector('#account-confirm-password');
  const passwordHelp = document.querySelector('#password-help');
  const message = document.querySelector('#account-auth-message');
  const submit = document.querySelector('#account-auth-submit');
  const forgotPassword = document.querySelector('#auth-forgot-password');
  const signedIn = document.querySelector('#account-signed-in');
  let profileDialog = null;
  let profileCheck = null;
  const initialsFor = profile => `${profile.first_name?.[0] || ''}${profile.last_name?.[0] || ''}`.toUpperCase();
  const ensureProfile = async user => {
    if (!user?.id) return;
    if (profileCheck) return profileCheck;
    profileCheck = (async () => {
      try {
        const { data, error } = await client.from('profiles').select('*').eq('id', user.id).maybeSingle();
        if (error) throw error;
        if (data?.first_name && data?.last_name) {
          const profile = { ...data, display_name: `${data.first_name} ${data.last_name}`.trim() };
          window.dispatchEvent(new CustomEvent('buddy-profile-ready', { detail: { profile, initials: initialsFor(profile) } }));
          if (profileDialog?.open) profileDialog.close();
          showSignedIn(user);
          completeSignIn();
        } else showProfileForm(user);
      } catch {
        profileCheck = null;
        showProfileForm(user);
      }
    })();
    return profileCheck;
  };
  const showProfileForm = user => {
    if (!profileDialog) {
      profileDialog = document.createElement('dialog');
      profileDialog.id = 'profile-onboarding-dialog';
      profileDialog.className = 'profile-onboarding-dialog';
      profileDialog.setAttribute('aria-labelledby', 'profile-onboarding-title');
      document.body.append(profileDialog);
      profileDialog.addEventListener('cancel', event => event.preventDefault());
    }
    profileDialog.innerHTML = `
      <section class="profile-onboarding">
        <span class="profile-kicker">YOUR STUDENT PROFILE · 1 OF 1</span>
        <h2 id="profile-onboarding-title">Let’s get to know you.</h2>
        <p class="profile-intro">Add your contact details once to complete your account. Your name will appear on your profile.</p>
        <p class="profile-privacy"><span aria-hidden="true">●</span> These details complete your account profile and help us contact you. Share a next-of-kin’s details only with their permission.</p>
        <form id="profile-onboarding-form" class="profile-form" novalidate>
          <div class="profile-form-grid">
            <label>First name<input name="first_name" autocomplete="given-name" required maxlength="80"></label>
            <label>Surname<input name="last_name" autocomplete="family-name" required maxlength="80"></label>
            <label>Where are you from?<input name="hometown" autocomplete="address-level2" placeholder="Town or city" required maxlength="100"></label>
            <label>Gender <span class="profile-optional">Optional</span><select name="gender"><option value="">Prefer not to say</option><option>Female</option><option>Male</option><option>Non-binary</option><option>Self-describe</option></select></label>
            <label class="profile-wide">Home address<input name="home_address" autocomplete="street-address" placeholder="Street address, suburb, town/city, province" required maxlength="300"></label>
            <label>Call / mobile number<input name="phone" type="tel" autocomplete="tel" inputmode="tel" placeholder="+27 …" required maxlength="32"></label>
            <label>WhatsApp number <span class="profile-optional">Optional</span><input name="whatsapp_phone" type="tel" inputmode="tel" placeholder="Leave blank if same as mobile" maxlength="32"></label>
            <label class="profile-wide">Personal email<input name="personal_email" type="email" autocomplete="email" placeholder="you@example.com" required maxlength="254"></label>
          </div>
          <div class="profile-section-title"><span>IN CASE WE NEED TO REACH SOMEONE</span><small>Next of kin</small></div>
          <div class="profile-form-grid">
            <label>Full name<input name="next_of_kin_name" required maxlength="160"></label>
            <label>Cell number<input name="next_of_kin_phone" type="tel" inputmode="tel" placeholder="+27 …" required maxlength="32"></label>
            <label class="profile-wide">Where did you hear about Buddy?<select name="referral_source" required><option value="">Choose one</option><option>Friend or family</option><option>Campus / university</option><option>Social media</option><option>Online search</option><option>Student organisation</option><option>Other</option></select></label>
            <label class="profile-wide" id="profile-referral-other" hidden>Tell us where<input name="referral_other" maxlength="120"></label>
          </div>
          <label class="profile-consent"><input name="profile_consent" type="checkbox" required><span>I confirm these details are correct and I have permission to provide my next-of-kin’s contact details.</span></label>
          <p class="profile-save-error" role="alert" hidden></p>
          <button class="profile-save" type="submit">Save profile <span aria-hidden="true">↗</span></button>
          <p class="profile-footnote">You can update your profile later.</p>
        </form>
      </section>`;
    if (!profileDialog.open) profileDialog.showModal();
    const onboarding = profileDialog.querySelector('#profile-onboarding-form');
    const referralSelect = onboarding.elements.referral_source;
    const otherField = profileDialog.querySelector('#profile-referral-other');
    referralSelect.addEventListener('change', () => { otherField.hidden = referralSelect.value !== 'Other'; });
    onboarding.addEventListener('submit', async event => {
      event.preventDefault();
      if (!onboarding.reportValidity()) return;
      const profile = Object.fromEntries(new FormData(onboarding).entries());
      delete profile.profile_consent;
      for (const key of ['first_name', 'last_name', 'hometown', 'home_address', 'phone', 'next_of_kin_name', 'next_of_kin_phone', 'personal_email', 'referral_other']) profile[key] = String(profile[key] || '').trim();
      profile.personal_email = profile.personal_email.toLowerCase();
      profile.whatsapp_phone = String(profile.whatsapp_phone || profile.phone).trim();
      profile.referral_other = profile.referral_source === 'Other' ? profile.referral_other : '';
      if (profile.referral_source === 'Other' && !profile.referral_other) {
        const err = onboarding.querySelector('.profile-save-error'); err.textContent = 'Please tell us where you heard about Buddy.'; err.hidden = false; return;
      }
      profile.id = user.id;
      profile.updated_at = new Date().toISOString();
      profile.profile_consent_at = new Date().toISOString();
      const button = onboarding.querySelector('.profile-save');
      const err = onboarding.querySelector('.profile-save-error');
      button.disabled = true; err.hidden = true; button.querySelector('span').textContent = 'Saving…';
      try {
        const { error } = await client.from('profiles').upsert(profile, { onConflict: 'id' });
        if (error) throw error;
        profile.display_name = `${profile.first_name} ${profile.last_name}`.trim();
        window.dispatchEvent(new CustomEvent('buddy-profile-ready', { detail: { profile, initials: initialsFor(profile) } }));
        profileDialog.close();
        profileCheck = Promise.resolve();
        showSignedIn(user);
        completeSignIn();
      } catch (error) {
        console.warn('Buddy profile save failed; database error code:', error?.code || 'network');
        button.disabled = false; button.querySelector('span').textContent = '↗';
        const code = error?.code;
        err.textContent = code === '42501'
          ? 'Supabase blocked access. Check the profile table permissions and your own-profile security policies.'
          : ['42P01', 'PGRST205'].includes(code)
            ? 'Supabase can’t find the profiles table in the website API yet. Check that the profile SQL ran successfully, then refresh.'
            : code === '23514' || code === '23502'
              ? 'One of these details was not accepted. Check the required fields and try again.'
              : code === 'PGRST204'
                ? 'The profile fields need to be refreshed. Reload Buddy Loans and try again.'
                : `We couldn’t save your profile. Please try again${code ? ` (code ${code})` : ''}.`;
        err.hidden = false;
      }
    });
  };
  const verificationSuccess = document.querySelector('#auth-verification-success');
  const verificationEmail = document.querySelector('#auth-verification-email');
  let mode = 'signup';

  const setMessage = (text, kind = '') => {
    message.textContent = text;
    message.dataset.kind = kind;
  };

  document.querySelectorAll('[data-password-toggle]').forEach(toggle => {
    toggle.addEventListener('click', () => {
      const input = document.getElementById(toggle.dataset.passwordToggle);
      if (!input) return;
      const reveal = input.type === 'password';
      input.type = reveal ? 'text' : 'password';
      toggle.setAttribute('aria-label', `${reveal ? 'Hide' : 'Show'} ${input.id === 'account-password' ? 'password' : 'confirmation password'}`);
      toggle.setAttribute('aria-pressed', String(reveal));
      toggle.classList.toggle('is-visible', reveal);
    });
  });

  const setMode = nextMode => {
    mode = nextMode;
    const signup = mode === 'signup';
    const login = mode === 'login';
    const passwordEntry = signup || login || mode === 'reset';
    document.querySelector('.account-options').hidden = mode === 'recover' || mode === 'reset';
    signupTab.setAttribute('aria-selected', String(signup));
    loginTab.setAttribute('aria-selected', String(login));
    const dialogHeading = document.querySelector('#account-dialog h2');
    if (dialogHeading) dialogHeading.innerHTML = mode === 'recover'
      ? 'Reset your<br><span>password.</span>'
      : mode === 'reset' ? 'Choose a new<br><span>password.</span>' : 'Your student<br><span>account.</span>';
    const dialogLead = document.querySelector('#account-dialog .account-lead');
    if (dialogLead) dialogLead.textContent = mode === 'recover'
      ? 'We’ll email you a secure link to reset your password.'
      : mode === 'reset' ? 'Choose a new password for your Buddy account.'
        : 'Sign up with your SPU email or sign in to continue.';
    passwordInput.closest('.account-field').hidden = !passwordEntry;
    confirmField.hidden = !(signup || mode === 'reset');
    passwordInput.required = passwordEntry;
    confirmInput.required = signup || mode === 'reset';
    passwordInput.autocomplete = signup || mode === 'reset' ? 'new-password' : 'current-password';
    confirmInput.value = '';
    passwordHelp.textContent = signup || mode === 'reset' ? 'Use at least 12 characters.' : 'Enter your password.';
    submit.innerHTML = `${signup ? 'Create account' : login ? 'Log in' : mode === 'recover' ? 'Email reset link' : 'Save new password'} <span aria-hidden="true">↗</span>`;
    forgotPassword.hidden = !login;
    document.querySelector('.account-opening-note').hidden = mode === 'recover' || mode === 'reset';
    setMessage('');
  };

  const showSignedIn = user => {
    form.hidden = true;
    document.querySelector('.account-options').hidden = true;
    verificationSuccess.hidden = true;
    signedIn.hidden = false;
    signedIn.replaceChildren();
    const title = document.createElement('h3');
    title.textContent = 'You’re signed in.';
    const detail = document.createElement('p');
    detail.textContent = user.email ? `Account: ${user.email}` : 'Your Buddy account is ready.';
    const dashboardLink = document.createElement('a');
    dashboardLink.className = 'account-dashboard-link';
    dashboardLink.href = 'dashboard.html#overview';
    dashboardLink.textContent = 'Open your student space ↗';
    const signOutButton = document.createElement('button');
    signOutButton.className = 'auth-signout';
    signOutButton.type = 'button';
    signOutButton.textContent = 'Sign out';
    signOutButton.addEventListener('click', async () => {
      signOutButton.disabled = true;
      const { error } = await client.auth.signOut();
      if (error) {
        signOutButton.disabled = false;
        return;
      }
      showSignedOut();
      profileCheck = null;
      if (profileDialog?.open) profileDialog.close();
    });
    signedIn.append(title, detail, dashboardLink, signOutButton);
  };

  const showSignedOut = () => {
    form.hidden = false;
    document.querySelector('.account-options').hidden = false;
    verificationSuccess.hidden = true;
    signedIn.hidden = true;
    setMessage('');
  };

  const isEmailConfirmed = user => Boolean(user?.email_confirmed_at || user?.confirmed_at);

  signupTab.addEventListener('click', () => setMode('signup'));
  loginTab.addEventListener('click', () => setMode('login'));
  document.querySelector('#auth-return-login').addEventListener('click', () => {
    verificationSuccess.hidden = true;
    form.hidden = false;
    document.querySelector('.account-options').hidden = false;
    passwordInput.value = '';
    confirmInput.value = '';
    document.querySelectorAll('[data-password-toggle]').forEach(toggle => {
      const input = document.getElementById(toggle.dataset.passwordToggle);
      input.type = 'password';
      toggle.setAttribute('aria-label', 'Show password');
      toggle.setAttribute('aria-pressed', 'false');
      toggle.classList.remove('is-visible');
    });
    setMode('login');
    passwordInput.focus();
  });

  forgotPassword.addEventListener('click', () => {
    setMode('recover');
    emailInput.focus();
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const email = emailInput.value.trim().toLowerCase();
    const password = passwordInput.value;
    if (!email.endsWith('@spu.ac.za')) {
      setMessage('Use your SPU-issued @spu.ac.za email address.', 'error');
      return;
    }
    if ((mode === 'signup' || mode === 'reset') && password.length < 12) {
      setMessage('Choose a password with at least 12 characters.', 'error');
      return;
    }
    if ((mode === 'signup' || mode === 'reset') && password !== confirmInput.value) {
      setMessage('Your passwords don’t match.', 'error');
      return;
    }

    submit.disabled = true;
    setMessage(mode === 'signup' ? 'Creating your account…' : mode === 'login' ? 'Signing you in…' : mode === 'recover' ? 'Sending a secure reset link…' : 'Updating your password…');
    try {
      if (mode === 'signup') {
        const { data, error } = await client.auth.signUp({
          email,
          password,
          options: { emailRedirectTo: confirmationRedirect() }
        });
        if (error) throw error;
        if (data.session && !data.user?.email_confirmed_at) {
          await client.auth.signOut();
          setMessage('Email confirmation must be enabled in Supabase before sign-up can continue.', 'error');
        } else if (data.session) {
          await client.auth.signOut();
          setMode('login');
          emailInput.value = email;
          setMessage('Your account is created. Log in to continue.', 'success');
        } else {
          verificationEmail.textContent = email;
          form.hidden = true;
          document.querySelector('.account-options').hidden = true;
          verificationSuccess.hidden = false;
          verificationSuccess.focus({ preventScroll: true });
        }
      } else if (mode === 'login') {
        const { data, error } = await client.auth.signInWithPassword({ email, password });
        if (error) throw error;
        setMessage('You’re signed in.', 'success');
        await ensureProfile(data.user);
      } else if (mode === 'recover') {
        const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo: passwordRecoveryRedirect() });
        if (error) throw error;
        setMessage('If an account exists for that email, we’ve sent a secure password reset link.', 'success');
      } else {
        const { error } = await client.auth.updateUser({ password });
        if (error) throw error;
        await client.auth.signOut();
        passwordInput.value = '';
        confirmInput.value = '';
        setMode('login');
        emailInput.value = email;
        setMessage('Password updated. Sign in with your new password.', 'success');
      }
    } catch (error) {
      setMessage(error?.message || 'We couldn’t complete account access. Please try again.', 'error');
    } finally {
      submit.disabled = false;
    }
  });

  client.auth.onAuthStateChange((event, session) => {
    if (event === 'PASSWORD_RECOVERY') {
      setMode('reset');
      if (!dialog.open) dialog.showModal();
      passwordInput.focus({ preventScroll: true });
    }
    window.dispatchEvent(new CustomEvent('buddy-auth-state', { detail: { event, session } }));
  });

  client.auth.getSession().then(({ data, error }) => {
    if (!error && data.session?.user && !isEmailConfirmed(data.session.user)) {
      setMessage('Verify your email before signing in.', 'error');
      window.setTimeout(() => client.auth.signOut(), 0);
    }
    window.dispatchEvent(new CustomEvent('buddy-auth-ready', { detail: { session: data?.session ?? null } }));
  });

  setMode('signup');
})();
