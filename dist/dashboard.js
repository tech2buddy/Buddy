const sections = new Set(['overview', 'application', 'prepare', 'activity', 'application-progress']);
const sectionNames = { overview: 'Home', application: 'Application', prepare: 'Documents', activity: 'Activity', 'application-progress': 'My loan' };
const amountStorageKey = 'buddy.application.amount';
let activeSection = 'overview';
let activeStep = 1;
let renderedRouteKey = null;

function readRoute() {
  const [section, step] = window.location.hash.slice(1).split('/');
  return {
    section: sections.has(section) ? section : 'overview',
    step: section === 'application' ? Math.min(7, Math.max(1, Number(step) || 1)) : 1
  };
}

function renderRoute({ focus = false, scroll = false } = {}) {
  const route = readRoute();
  if (route.section === 'application' && route.step >= 4) {
    route.section = 'application-progress';
    route.step = 1;
    window.history.replaceState(null, '', `#${route.section}`);
  }
  const routeKey = `${route.section}/${route.step}`;
  if (routeKey === renderedRouteKey) return;
  renderedRouteKey = routeKey;
  activeSection = route.section;
  document.querySelector('.application-controls').hidden = activeSection !== 'application';
  document.querySelectorAll('[data-view]').forEach(panel => { panel.hidden = panel.dataset.view !== activeSection; });
  const tabFor = ['prepare', 'application-progress'].includes(activeSection) ? 'application' : activeSection;
  document.querySelectorAll('[data-view-link]').forEach(link => {
    if (link.dataset.viewLink === tabFor) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  moveNavGliders();
  document.querySelector('#current-section').textContent = sectionNames[activeSection];
  document.title = `${sectionNames[activeSection]} — Buddy Loans`;
  if (activeSection === 'application') renderStep(route.step);
  renderRoad();
  if (activeSection === 'application' && route.step === 3 && activeSession) loadStudentDocuments();
  if (activeSection === 'prepare' && activeSession) loadStudentDocuments();
  if (['overview', 'activity', 'application-progress'].includes(activeSection) && activeSession) loadAccountWorkspace();
  if (!activeSession && activeSection === 'application-progress') renderApplicationProgress(null, null, []);
  if (focus) document.querySelector('#dashboard-main').focus({ preventScroll: true });
  if (scroll) {
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: reducedMotion ? 'auto' : 'smooth' });
  }
}

// The active-tab highlight glides to whichever tab is current.
function moveNavGliders() {
  document.querySelectorAll('.side-nav, .mobile-nav').forEach(nav => {
    const glider = nav.querySelector('.nav-glider');
    const active = nav.querySelector('a[aria-current="page"]');
    if (!glider) return;
    if (!active || !active.offsetWidth) { glider.style.opacity = '0'; return; }
    glider.style.opacity = '1';
    glider.style.width = `${active.offsetWidth}px`;
    glider.style.height = `${active.offsetHeight}px`;
    glider.style.transform = `translate(${active.offsetLeft}px, ${active.offsetTop}px)`;
  });
}
window.addEventListener('resize', () => moveNavGliders(), { passive: true });
(() => {
  const mascot = document.querySelector('.sidebar-mascot');
  const look = mascot?.querySelector('.mascot-look');
  if (!mascot || !look || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  let frame = 0, px = 0, py = 0;
  window.addEventListener('pointermove', event => {
    px = event.clientX; py = event.clientY;
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const box = mascot.getBoundingClientRect();
      if (!box.width) return;
      const dx = px - (box.left + box.width / 2), dy = py - (box.top + box.height / 2);
      const distance = Math.hypot(dx, dy) || 1;
      const reach = Math.min(1, distance / 260);
      look.style.transform = `translate(${(dx / distance * 1.6 * reach).toFixed(2)}px, ${(dy / distance * 1.3 * reach).toFixed(2)}px)`;
    });
  }, { passive: true });
})();

function navigate(section, step = 1) {
  if (!sections.has(section)) return;
  if (section === 'application' && step >= 4) {
    navigate('application-progress');
    return;
  }
  const hash = section === 'application' ? `#application/${step}` : `#${section}`;
  const current = readRoute();
  if (current.section === section && (section !== 'application' || current.step === step)) {
    if (section === 'activity') {
      const updates = document.querySelector('#activity-feed-card');
      updates?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
      updates?.focus({ preventScroll: true });
      loadAccountWorkspace();
    } else if (section === 'application-progress') {
      document.querySelector('#application-progress')?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
      loadAccountWorkspace();
    }
    return;
  }
  window.history.pushState(null, '', hash);
  renderRoute({ focus: true, scroll: true });
}

let activeProfile = null;
let activeSession = null;
let activeApplication = null;
let activeOffer = null;
let authReady = false;
let activityUnsubscribe = null;
let activityWatchRequest = 0;
let activityReloadTimer = 0;
const documentLabels = { south_african_id: 'South African ID', proof_of_registration: 'Proof of registration', proof_of_residence: 'Proof of residence', bank_statements: 'Three months of bank statements' };
const reviewStatusLabels = { pending: 'Pending review', reviewing: 'In review', accepted: 'Accepted', action_required: 'Action needed' };
const requiredDocumentTypes = Object.keys(documentLabels);
let uploadedDocumentTypes = new Set();
const documentForm = document.querySelector('#document-upload-form');
const documentInput = document.querySelector('#document-file');
const documentConsent = document.querySelector('#document-consent');
const documentUploadButton = document.querySelector('#document-upload-button');
const documentStatus = document.querySelector('#document-upload-status');
const documentList = document.querySelector('#document-list');
const applicationSubmitStatus = document.querySelector('#application-submit-status');
const applicationReviewButton = document.querySelector('#application-review-button');
const applicationFinalSubmitButton = document.querySelector('#application-final-submit-button');
const applicationReviewSubmitStatus = document.querySelector('#application-review-submit-status');
const reviewResidenceConfirm = document.querySelector('#review-residence-confirm');
const reviewBursaryStatus = document.querySelector('#review-bursary-status');
const reviewBursaryName = document.querySelector('#review-bursary-name');
let accountWorkspaceRequest = 0;
const activityEventTitles = {
  application_started: 'Application started',
  application_progressed: 'Application progress saved',
    application_status_changed: 'Application status updated',
  application_amount_changed: 'Requested amount updated',
  document_uploaded: 'Document uploaded',
  document_reviewed: 'Document review updated',
  document_removed: 'Document removed',
  loan_disbursed: 'Loan disbursed',
  staff_reminder: 'A message from the Buddy team'
};
function displayActivityDate(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return 'Date unavailable';
  return new Intl.DateTimeFormat('en-ZA', { timeZone: 'Africa/Johannesburg', day: 'numeric', month: 'short', year: 'numeric' }).format(date);
}
function renderActivityFeed(events, listId, emptyId, limit = 50) {
  const list = document.getElementById(listId);
  const empty = document.getElementById(emptyId);
  if (!list || !empty) return;
  list.replaceChildren();
  const rows = (events || []).slice(0, limit);
  empty.hidden = rows.length > 0;
  for (const event of rows) {
    const item = document.createElement('li'); item.className = 'activity-feed-entry';
    const marker = document.createElement('span'); marker.className = 'activity-feed-marker'; marker.setAttribute('aria-hidden', 'true');
    const copy = document.createElement('div'); copy.className = 'activity-feed-copy';
    const title = document.createElement('strong'); title.textContent = event.title || activityEventTitles[event.event_type] || 'Account update';
    const date = document.createElement('time'); date.dateTime = event.created_at || ''; date.textContent = displayActivityDate(event.created_at);
    const detail = document.createElement('p'); detail.textContent = event.detail || '';
    copy.append(title, date, detail); item.append(marker, copy); list.append(item);
  }
}
function renderApplicationProgress(application, documentCount, events = []) {
  const stateLabel = document.querySelector('#progress-state-label');
  if (!stateLabel) return;
  const label = document.querySelector('#progress-state-heading');
  const copy = document.querySelector('#progress-state-copy');
  const nextTitle = document.querySelector('#progress-next-title');
  const nextCopy = document.querySelector('#progress-next-copy');
  const action = document.querySelector('#progress-next-action');
  const nextContainer = document.querySelector('#progress-next-step');
  const descriptions = {
    draft: ['In progress', 'Your application is in progress.', 'Your amount is saved. Complete your documents and confirm the details before you submit.', 'Finish your application', 'Upload your required documents, then review and submit your application.', 'prepare', 'Continue your application'],
    submitted: ['Submitted', 'Application received.', 'Buddy has received your application and will review your documents and affordability.', 'Nothing to do right now', 'We’ll update this page if we need anything else. Check back for your application status.', '', ''],
    under_review: ['In review', 'Buddy is reviewing your application.', 'Your application is being reviewed. We’ll show any decision or requested information here.', 'Nothing to do right now', 'Your application is in review. We’ll let you know when there is a next step.', '', ''],
    action_required: ['Action needed', 'Buddy needs an update from you.', 'An update is required before the review can continue. See Buddy’s latest message below and in Activity.', 'Review and send the requested information', 'Open your documents to replace or add the information Buddy requested.', 'prepare', 'Open documents'],
    approved: ['Approved', 'Your application is approved.', 'Review the written offer and repayment details below. If you accept, you’ll then complete debit-order authorization with the named provider.', 'Review your offer and authorize your debit order', 'Nothing is collected until you accept the offer and authorize it with the provider.', '', ''],
    declined: ['Unsuccessful', 'Your application was not approved.', 'Your application is closed. The latest message from Buddy is shown below, if available.', 'No action is required', 'You can contact Buddy if you need help understanding the outcome.', '', ''],
    disbursed: ['Funds sent', 'Your loan has been disbursed.', 'Buddy has recorded the disbursement. See the offer and repayment details below.', 'Keep an eye on your repayment date', 'Your written offer shows the agreed repayment date and amount.', '', ''],
    repaid: ['Repaid', 'Your loan is repaid.', 'Your repayment was received and this loan is closed. Thank you.', 'Nothing to do', 'You can start a new application whenever you need one.', '', ''],
    cancelled: ['Closed', 'This application is closed.', 'This application is no longer active. Its account history remains available below.', 'No action is required', 'Contact Buddy if you need help with this application.', '', '']
  };
  const state = application ? application.status : 'none';
  const current = descriptions[state] || ['Not started', 'No application submitted yet.', 'When you submit an application, its progress and any next steps will appear here.', 'Start an application', 'Choose an amount and complete your application when you’re ready.', 'application', 'Choose an amount'];
  stateLabel.textContent = current[0];
  label.textContent = current[1];
  copy.textContent = current[2];
  nextTitle.textContent = current[3];
  nextCopy.textContent = current[4];
  nextContainer.dataset.state = state;
  const actionTarget = state === 'action_required' ? 'prepare' : current[5];
  action.hidden = !actionTarget;
  action.dataset.go = actionTarget || 'activity';
  action.dataset.stepGo = actionTarget === 'application' ? '2' : '1';
  action.innerHTML = `${current[6] || 'View details'} <svg><use href="#i-arrow"/></svg>`;
  const mark = document.querySelector('#progress-state-mark');
  mark.textContent = state === 'action_required' ? '!' : state === 'approved' || state === 'disbursed' || state === 'repaid' ? '✓' : state === 'declined' || state === 'cancelled' ? '–' : '•';
  mark.dataset.state = state;
  const amount = document.querySelector('#progress-amount');
  amount.textContent = application ? formatRand(application.requested_amount) : '—';
  const submittedEvent = (events || []).find(event => event.event_type === 'application_status_changed' && /submitted/i.test(`${event.title || ''} ${event.detail || ''}`));
  document.querySelector('#progress-submitted-date').textContent = submittedEvent?.created_at ? displayActivityDate(submittedEvent.created_at) : application && application.status !== 'draft' ? 'Submitted' : application?.created_at ? 'Not submitted' : '—';
  document.querySelector('#progress-document-count').textContent = documentCount === null ? 'Unavailable' : `${Math.min(documentCount, 4)} of 4 received`;
  const updated = document.querySelector('#progress-updated-label');
  updated.textContent = application?.updated_at ? `UPDATED ${displayActivityDate(application.updated_at).toUpperCase()}` : 'LIVE STATUS';
  const steps = [
    ['Application submitted', 'Your amount and application details'],
    ['Documents received', documentCount === null ? 'Document status unavailable' : `${documentCount} of 4 document types received`],
    ['Buddy review', state === 'under_review' ? 'Your application is being reviewed' : state === 'submitted' ? 'Waiting for review' : 'Document and affordability review'],
    ['Decision and offer', state === 'approved' ? 'Application approved' : state === 'declined' ? 'Application unsuccessful' : 'Decision will appear here'],
    ['DebiCheck debit order', activeOffer?.debit_mandate?.status === 'approved' ? 'Approved by your bank' : activeOffer?.debit_mandate?.status === 'requested' ? 'Approve the request in your banking app' : activeOffer?.offer_status === 'accepted' ? 'Set up your debit order from your offer' : 'Only after you accept an offer'],
    ['Disbursement', state === 'repaid' ? 'Funds sent · loan repaid' : state === 'disbursed' ? 'Funds sent' : 'After your bank approves the debit order']
  ];
  const currentIndex = state === 'draft' || state === 'none' ? 0 : state === 'submitted' ? 2 : state === 'under_review' || state === 'action_required' ? 2 : state === 'approved' ? (activeOffer?.debit_mandate?.status === 'approved' ? 5 : 4) : state === 'disbursed' || state === 'repaid' ? 6 : 3;
  const list = document.querySelector('#progress-timeline');
  list.replaceChildren(...steps.map(([titleText, detail], index) => {
    const item = document.createElement('li');
    item.className = `progress-timeline-step${index < currentIndex ? ' is-complete' : ''}${index === currentIndex ? ' is-current' : ''}`;
    const marker = document.createElement('span'); marker.className = 'progress-timeline-marker'; marker.textContent = index < currentIndex ? '✓' : String(index + 1).padStart(2, '0');
    const body = document.createElement('span'); body.className = 'progress-timeline-copy';
    body.append(Object.assign(document.createElement('strong'), { textContent: titleText }), Object.assign(document.createElement('small'), { textContent: detail }));
    const status = document.createElement('span'); status.className = 'progress-timeline-status'; status.textContent = index < currentIndex ? 'Complete' : index === currentIndex ? 'Current' : 'Next';
    item.append(marker, body, status); return item;
  }));
  document.querySelector('#progress-stage-count').textContent = `${Math.min(currentIndex + 1, steps.length)} of ${steps.length}`;
  const buddyEvents = (events || []).filter(event => event.event_type === 'staff_reminder' || event.event_type === 'application_status_changed' || event.event_type === 'document_reviewed');
  const latest = buddyEvents.find(event => !application?.id || event.application_id === application.id);
  const freshness = document.querySelector('.progress-live-indicator');
  if (freshness) freshness.lastChild.textContent = latest?.created_at ? ` Updated ${displayActivityDate(latest.created_at)}` : ' Up to date';
  document.querySelector('#progress-update-copy').textContent = latest?.detail || (latest?.title ? latest.title : state === 'action_required' ? 'Buddy has requested an update. Use the action above to open the documents page.' : 'There are no direct messages from Buddy yet. Application status changes will appear here.');
  const updateDate = document.querySelector('#progress-update-date');
  updateDate.hidden = !latest?.created_at;
  if (latest?.created_at) { updateDate.dateTime = latest.created_at; updateDate.textContent = displayActivityDate(latest.created_at); }
}
function updateApplicationSummary(application, documentCount = null) {
  const statusLabels = { draft: 'In progress', submitted: 'Submitted · awaiting review', under_review: 'In review', action_required: 'Update requested', approved: 'Approved · debit order next', disbursed: 'Funds sent', repaid: 'Repaid', declined: 'Unsuccessful', cancelled: 'Cancelled' };
  const status = application ? (statusLabels[application.status] || 'In progress') : 'Not started';
  const hint = application?.status === 'draft'
    ? `Amount ${application.requested_amount ? `R${application.requested_amount} · ` : ''}${Number(application.current_step) >= 3 ? 'documents next' : 'ready to continue'} · saved ${displayActivityDate(application.updated_at)}`
    : application ? `Updated ${displayActivityDate(application.updated_at)}` : 'Choose an amount to get started';
  const set = (selector, value) => { const node = document.querySelector(selector); if (node) node.textContent = value; };
  set('#overview-application-status', status);
  set('#overview-application-hint', hint);
  const applicationMessages = {
    draft: 'Your amount is saved. Upload all four required document types and submit when you’re ready.',
    submitted: 'Your application is with Buddy for document and affordability review. We’ll post the decision or next step on your application progress page.',
    under_review: 'Buddy is reviewing your application. Check your application progress page for a decision or a request for more information.',
    action_required: 'Buddy has asked for an update before the review can continue. Open the application progress page to see what needs attention, then replace any requested documents.',
    approved: 'Buddy will share your final offer and debit-order mandate for you to review and accept separately. Nothing is collected until you authorise it.',
    declined: 'Your application was unsuccessful. We’ll show any update here; contact Buddy if you need help.',
    disbursed: 'Your loan has been disbursed. Your application progress page shows the latest repayment and loan updates.',
    repaid: 'Your loan is repaid and closed. Thank you.',
    cancelled: 'This application is closed. You can contact Buddy if you need help.'
  };
  set('#activity-application-title', application ? `Application ${status.toLowerCase()}` : 'No application in progress');
  set('#activity-application-description', application ? applicationMessages[application.status] || 'Your application updates will appear here.' : 'Start an application to keep your requested amount, documents and progress together.');
  set('#activity-application-status', status);
  set('#activity-application-amount', application ? `R${application.requested_amount}` : 'Not selected');
  set('#activity-document-count', documentCount === null ? (activeSession ? 'Unable to load uploads' : 'Sign in to view your uploads') : `${documentCount} document${documentCount === 1 ? '' : 's'} uploaded`);
  const hasDraft = application?.status === 'draft';
  const awaitingUpdate = application && ['submitted', 'under_review', 'approved', 'declined', 'disbursed', 'repaid', 'cancelled'].includes(application.status);
  const needsStudentUpdate = application?.status === 'action_required';
  const nextStep = hasDraft ? Number(application.current_step) : 2;
  const nextDestination = nextStep >= 3 ? 'prepare' : 'application';
  for (const selector of ['#activity-continue-button', '#activity-empty-state button']) {
    const button = document.querySelector(selector);
    if (!button) continue;
    button.dataset.go = needsStudentUpdate || awaitingUpdate ? 'application-progress' : application ? 'application-progress' : nextDestination;
    button.dataset.stepGo = String(nextStep);
    const text = needsStudentUpdate ? 'View requested update' : hasDraft ? (nextStep >= 3 ? 'Continue to documents' : 'Continue application') : awaitingUpdate ? 'View application status' : application ? 'View application progress' : 'Start application';
    if (button.childNodes[0]?.nodeType === Node.TEXT_NODE) button.childNodes[0].textContent = text + ' ';
    else button.textContent = text;
  }
  renderApplicationJourney(application);
}
function renderApplicationJourney(application = activeApplication) {
  const list = document.querySelector('#application-journey-steps');
  const title = document.querySelector('#overview-apply-title');
  const description = document.querySelector('#journey-description');
  const statusPill = document.querySelector('#journey-status');
  const confirmation = document.querySelector('#application-submitted-confirmation');
  if (!list) return;

  const profileFields = ['first_name', 'last_name', 'hometown', 'home_address', 'phone', 'personal_email', 'next_of_kin_name', 'next_of_kin_phone', 'referral_source'];
  const profileReady = Boolean(activeProfile?.profile_consent_at && profileFields.every(key => String(activeProfile[key] || '').trim()));
  const docsReady = requiredDocumentTypes.every(type => uploadedDocumentTypes.has(type));
  const sent = Boolean(application && ['submitted', 'under_review', 'approved', 'declined', 'disbursed', 'repaid', 'cancelled'].includes(application.status));
  const status = application?.status || '';
  let titleText = 'A clear next step.';
  let descriptionText = 'Your progress is saved here, so you can continue whenever you’re ready.';
  let statusText = activeSession ? 'Getting started' : 'Sign in to begin';
  let action = !activeSession ? 'profile' : !profileReady ? 'profile' : !application ? 'amount' : status === 'action_required' ? 'documents' : sent ? 'application-progress' : docsReady ? 'review' : 'documents';
  let actionText = !activeSession ? 'Sign in to continue' : !profileReady ? 'Complete your profile' : !application ? 'Choose an amount' : status === 'action_required' ? 'Upload requested updates' : sent ? 'View application update' : docsReady ? 'Review and submit' : 'Continue to documents';
  let actionNote = !activeSession ? 'Sign in to save your application to your account.' : !profileReady ? 'Add your student and contact details before you apply.' : !application ? 'Choose the amount you need. You can change it before submitting.' : status === 'action_required' ? 'Read Buddy’s request on your application page, then update the documents.' : sent ? 'Your live application status, next step and offer are on its progress page.' : docsReady ? 'Your documents are in. Check your details and repayment estimate before submitting.' : `Your R${application.requested_amount} amount is saved. Upload the four required documents to continue.`;

  const rows = [
    { id: 'profile', title: 'Complete your profile', detail: 'Your name, contact details and home address', done: profileReady, current: !profileReady },
    { id: 'amount', title: 'Choose your amount', detail: application ? `R${application.requested_amount} requested` : 'Choose from R100 to R700', done: Boolean(application), current: profileReady && !application },
    { id: 'documents', title: 'Upload your documents', detail: application ? `${uploadedDocumentTypes.size} of 4 required types uploaded` : 'ID, registration, residence and bank statements', done: sent || docsReady, current: Boolean(application && !sent && !docsReady) },
    { id: 'review', title: 'Check and submit', detail: 'Confirm your details, bursary and repayment estimate', done: sent, current: Boolean(application && !sent && docsReady && profileReady) },
    { id: 'decision', title: 'Buddy review and next steps', detail: 'Review, affordability assessment and any offer update', done: ['declined', 'cancelled', 'disbursed', 'repaid'].includes(status), current: sent && ['submitted', 'under_review', 'action_required', 'approved'].includes(status) }
  ];
  if (!activeSession) {
    rows[0].detail = 'Sign in, then add your personal details';
    rows[0].current = true;
  } else if (!application && profileReady) {
    rows[1].current = true;
  }
  if (status === 'action_required') {
    rows[2].done = false;
    rows[2].current = true;
    rows[2].detail = 'Buddy has requested an update';
    rows[3].done = false;
    rows[3].current = false;
  }
  if (status === 'submitted' || status === 'under_review') {
    rows[4].detail = 'Buddy is reviewing your application';
    titleText = 'Your application is with Buddy.';
    descriptionText = 'We’ll post the decision or any requested action on your application progress page.';
    statusText = status === 'submitted' ? 'Submitted' : 'In review';
  } else if (status === 'approved') {
    rows[4].title = 'Offer and debit-order mandate';
    rows[4].detail = 'Buddy will provide both for you to review';
    titleText = 'Your application is approved.';
    descriptionText = 'Buddy will show the written offer and debit-order authorization here for you to review. Nothing is collected until you accept.';
    statusText = 'Approved';
  } else if (status === 'action_required') {
    titleText = 'One update is needed.';
    descriptionText = 'Open your application progress page to see what needs attention, then update your documents.';
    statusText = 'Action needed';
  } else if (status === 'declined') {
    titleText = 'Your application is complete.';
    descriptionText = 'Your application status and the latest update are on its progress page.';
    statusText = 'Closed';
  } else if (status === 'cancelled') {
    titleText = 'This application is closed.';
    descriptionText = 'Your application history and latest status remain available on its progress page.';
    statusText = 'Closed';
  } else if (status === 'repaid') {
    rows[4].title = 'Loan repaid';
    rows[4].detail = 'Your repayment was received';
    titleText = 'Your loan is repaid.';
    descriptionText = 'This loan is closed. You can start a new application whenever you need one.';
    statusText = 'Repaid';
  } else if (status === 'disbursed') {
    rows[4].title = 'Loan disbursed';
    rows[4].detail = 'Follow loan and repayment updates on your application page';
    titleText = 'Your loan is active.';
    descriptionText = 'Your disbursement and repayment updates are available on its progress page.';
    statusText = 'Disbursed';
  } else if (application) {
    titleText = docsReady ? 'Your documents are ready to review.' : 'Continue where you left off.';
    descriptionText = docsReady ? 'Check your personal details and repayment estimate before you submit.' : 'Your selected amount is saved. Complete your documents when you’re ready.';
    statusText = docsReady ? 'Ready to review' : 'In progress';
  } else if (!activeSession) {
    titleText = 'Start your Buddy application.';
    descriptionText = 'Sign in, choose an amount and follow each step from your account.';
  } else if (!profileReady) {
    titleText = 'First, complete your profile.';
    descriptionText = 'We’ll keep your details with your account so you can return to your application.';
    statusText = 'Profile needed';
  } else {
    titleText = 'Your next step is choosing an amount.';
    descriptionText = 'Your application, documents and updates will stay connected here.';
  }
  title.textContent = titleText;
  description.textContent = descriptionText;
  statusPill.textContent = statusText;
  journeyCopy = { titleText, descriptionText, statusText, action, actionText, actionNote };
  statusPill.className = `journey-status${status === 'action_required' ? ' is-action' : sent && status !== 'action_required' ? ' is-live' : ''}`;
  if (confirmation) {
    const showConfirmation = ['submitted', 'under_review'].includes(status);
    confirmation.hidden = !showConfirmation;
    if (showConfirmation) {
      document.querySelector('#submission-confirmation-title').textContent = status === 'submitted' ? 'Your application is with Buddy.' : 'Buddy is reviewing your application.';
      document.querySelector('#submission-confirmation-copy').textContent = status === 'submitted'
        ? 'We’ll review your documents and affordability. Your application page will show any decision or next step.'
        : 'There’s nothing you need to do right now. Check your application page for a decision or a request for more information.';
      document.querySelector('#submission-confirmation-amount').textContent = `R${Number(application?.requested_amount || 0).toLocaleString('en-ZA')}`;
    }
  }
  renderRoad();
}
// ---------------------------------------------------------------------------
// Quick apply: the student only ever sees 3 short steps (about 5 minutes).
// Everything after submitting is Buddy's side, shown as one live status that
// asks for action only when the student needs to do something.
// ---------------------------------------------------------------------------
let journeyCopy = null;
const JOURNEY_PROFILE_FIELDS = ['first_name', 'last_name', 'hometown', 'home_address', 'phone', 'personal_email', 'next_of_kin_name', 'next_of_kin_phone', 'referral_source'];
const APPLY_STEPS = [
  { id: 'amount', label: 'Amount', action: 'amount' },
  { id: 'documents', label: 'Documents', action: 'documents' },
  { id: 'submit', label: 'Submit', action: 'review' }
];
const STATUS_STAGES = ['Received', 'Review', 'Offer', 'Funds'];

function journeyModel() {
  const app = activeApplication;
  const status = app?.status || '';
  const profileReady = Boolean(activeProfile?.profile_consent_at && JOURNEY_PROFILE_FIELDS.every(key => String(activeProfile[key] || '').trim()));
  const docsCount = requiredDocumentTypes.filter(type => uploadedDocumentTypes.has(type)).length;
  const phase = ['submitted', 'under_review', 'action_required', 'approved', 'declined', 'disbursed', 'repaid', 'cancelled'].includes(status) ? 'status' : 'apply';
  const stage = activeOffer ? offerStage(activeOffer) : null;
  const stepDone = [Boolean(app), Boolean(app && docsCount === 4), false];
  let current = stepDone.findIndex(done => !done);
  let minutes = 0;
  if (!activeSession) minutes += 2;
  else if (!profileReady) minutes += 1;
  if (!stepDone[0]) minutes += 0.5;
  if (!stepDone[1]) minutes += Math.max(0.75, (4 - docsCount) * 0.75);
  minutes += 1;
  const amount = app ? `R${Number(app.requested_amount).toLocaleString('en-ZA')}` : '';
  const steps = APPLY_STEPS.map((step, index) => ({
    ...step, done: stepDone[index],
    meta: index === 0 ? (amount || 'R100 to R700') : index === 1 ? `${docsCount} of 4` : '1 min'
  }));
  let stageIndex = 0;
  if (['under_review', 'action_required'].includes(status)) stageIndex = 1;
  if (status === 'approved') stageIndex = stage === 'debit_order_approved' ? 3 : 2;
  if (['disbursed', 'repaid'].includes(status)) stageIndex = 3;
  const needsAction = status === 'action_required' || ['offered', 'needs_debit_order', 'awaiting_bank'].includes(stage);
  return {
    phase, steps, current, minutesLeft: Math.max(1, Math.round(minutes)), profileReady, status, stage, stageIndex, needsAction,
    closed: ['declined', 'cancelled'].includes(status), repaid: status === 'repaid', docsCount, amount
  };
}

function journeyMessage(model) {
  if (model.phase === 'apply') {
    if (!activeSession) return { kicker: 'APPLY IN 3 QUICK STEPS', title: 'Get up to R700 in about 5 minutes.', body: 'Sign in with your SPU email, choose an amount, add 4 documents and submit. You’ll see every cost before you commit.', cta: 'Sign in to start', action: 'profile' };
    if (!model.profileReady) return { kicker: 'BEFORE YOU START', title: 'Finish your profile.', body: 'A few contact details, once. It takes about a minute and then you’re straight into your application.', cta: 'Finish profile', action: 'profile' };
    if (model.current === 0) return { kicker: 'STEP 1 OF 3', title: 'How much do you need?', body: 'Pick anything from R100 to R700. You’ll see the full cost before you commit to anything.', cta: 'Choose amount', action: 'amount' };
    if (model.current === 1) {
      const left = 4 - model.docsCount;
      return model.docsCount === 0
        ? { kicker: 'STEP 2 OF 3', title: 'Add your 4 documents.', body: 'Your ID, proof of registration, proof of residence and 3 months of bank statements. Clear phone photos are fine.', cta: 'Upload documents', action: 'documents' }
        : { kicker: 'STEP 2 OF 3', title: `${left} document${left === 1 ? '' : 's'} to go.`, body: `${model.amount} is saved. Add the rest and you’re one tap away from submitting.`, cta: 'Continue uploading', action: 'documents' };
    }
    return { kicker: 'STEP 3 OF 3', title: 'Ready to submit.', body: 'Check your details and send your application. It takes about a minute.', cta: 'Check & submit', action: 'review' };
  }
  const mandate = activeOffer?.debit_mandate;
  const byStage = {
    offered: { title: 'Your offer is ready.', body: 'See what you receive, every cost and your repayment date. Accept it in one tap if it works for you.', cta: 'See my offer' },
    needs_debit_order: { title: 'Last step: your debit order.', body: 'Add the account your repayment comes from and approve it with your bank. About 2 minutes.', cta: 'Set up debit order' },
    awaiting_bank: { title: 'Approve in your banking app.', body: 'Your bank sent you an approval request. This page updates by itself once you approve.', cta: 'Open debit order' },
    debit_order_approved: { title: 'Your money is on the way.', body: 'Your bank approved the debit order. Buddy is sending your funds to the same account.', cta: '' },
    disbursed: { title: 'Your loan is active.', body: mandate ? `Your repayment of ${formatRandCents(mandate.amount_cents)} is collected automatically on ${formatLongDate(mandate.collection_date)}.` : 'Your funds were sent. Your repayment details are on your loan page.', cta: '' }
  };
  const base = { kicker: `YOUR APPLICATION${model.amount ? ` · ${model.amount}` : ''}`, action: 'application-progress' };
  if (model.repaid) return { ...base, kicker: 'ALL DONE', title: 'Loan repaid. Well done.', body: 'This loan is closed. Whenever you need a little support again, applying takes about 5 minutes.', cta: 'Apply again', action: 'amount' };
  if (model.status === 'declined') return { ...base, title: 'Not approved this time.', body: 'See Buddy’s note and what you can do next.', cta: 'View details' };
  if (model.status === 'cancelled') return { ...base, title: 'This application is closed.', body: 'Your history stays here. You can apply again whenever you need to.', cta: 'Apply again', action: 'amount' };
  if (model.status === 'action_required') return { ...base, kicker: 'ACTION NEEDED', title: 'One quick update needed.', body: 'Buddy asked for an updated document. It usually takes about a minute.', cta: 'Upload the update', action: 'documents' };
  if (model.stage && byStage[model.stage]) return { ...base, ...byStage[model.stage] };
  if (model.status === 'approved') return { ...base, title: 'You’re approved!', body: 'Buddy is preparing your written offer. It will appear right here.', cta: '' };
  return { ...base, title: model.status === 'under_review' ? 'Buddy is reviewing.' : 'Your application is in.', body: 'Buddy is checking your documents and affordability. There’s nothing you need to do. We’ll update you right here.', cta: '' };
}

function viewingStep() {
  if (activeSection === 'application') return activeStep === 3 ? 2 : 0;
  if (activeSection === 'prepare') return 1;
  return -1;
}

function stepChips(model, viewing = -1) {
  const list = document.createElement('ol'); list.className = 'quick-steps';
  model.steps.forEach((step, index) => {
    const isCurrent = index === model.current && model.phase === 'apply';
    const item = document.createElement('li');
    item.className = `quick-step${step.done ? ' is-done' : ''}${isCurrent ? ' is-current' : ''}${index === viewing ? ' is-viewing' : ''}`;
    const reachable = activeSession && (step.done || isCurrent);
    const node = document.createElement(reachable ? 'button' : 'span');
    if (reachable) { node.type = 'button'; node.dataset.journeyAction = step.action; }
    node.className = 'quick-step-node';
    node.setAttribute('aria-label', `Step ${index + 1}, ${step.label}: ${step.done ? 'done' : isCurrent ? 'next' : 'later'}`);
    if (index === viewing) node.setAttribute('aria-current', 'step');
    node.append(
      Object.assign(document.createElement('span'), { className: 'quick-step-dot', textContent: step.done ? '✓' : String(index + 1) }),
      Object.assign(document.createElement('span'), { className: 'quick-step-label', textContent: step.label }),
      Object.assign(document.createElement('small'), { className: 'quick-step-meta', textContent: step.meta })
    );
    item.append(node); list.append(item);
  });
  return list;
}

function stageTracker(model) {
  const list = document.createElement('ol'); list.className = 'quick-stages';
  list.style.setProperty('--stage', String(model.repaid ? 4 : model.stageIndex));
  STATUS_STAGES.forEach((name, index) => {
    const done = model.repaid || index < model.stageIndex;
    const current = !model.repaid && index === model.stageIndex;
    const item = document.createElement('li');
    item.className = `quick-stage${done ? ' is-done' : ''}${current ? ' is-current' : ''}${current && model.needsAction ? ' is-action' : ''}${model.closed && index > model.stageIndex ? ' is-skipped' : ''}`;
    item.append(Object.assign(document.createElement('span'), { className: 'quick-stage-dot', textContent: done ? '✓' : '' }), Object.assign(document.createElement('span'), { className: 'quick-stage-label', textContent: name }));
    list.append(item);
  });
  return list;
}

function renderRoad() {
  const model = journeyModel();
  const message = journeyMessage(model);

  // Home greets the student and only shows the loan account once a loan exists.
  const homeTitle = document.querySelector('#overview-title');
  if (homeTitle) homeTitle.textContent = activeProfile?.first_name ? `Hi ${activeProfile.first_name}.` : 'Welcome to Buddy.';
  const homeLead = homeTitle?.nextElementSibling;
  if (homeLead) homeLead.textContent = model.phase === 'apply' ? 'Apply in about 5 minutes. Everything you need is right here.' : 'Your application and loan, all in one place.';
  const snapshot = document.querySelector('.account-snapshot');
  if (snapshot) snapshot.hidden = !['disbursed', 'repaid'].includes(model.status);
  // Menu: "Apply" becomes "My loan" once the student has applied.
  document.querySelectorAll('[data-view-link="application"] span:not(.nav-tile)').forEach(label => { label.textContent = model.phase === 'status' ? 'My loan' : 'Apply'; });
  // Live progress ring and badge on the Apply / My loan tab.
  const doneSteps = model.steps.filter(step => step.done).length;
  const navProgress = model.phase === 'apply' ? doneSteps / 3 : model.repaid ? 1 : (model.stageIndex + 1) / 4;
  document.querySelectorAll('[data-view-link="application"]').forEach(link => {
    link.style.setProperty('--nav-progress', navProgress.toFixed(3));
    link.classList.toggle('needs-action', model.needsAction);
    const badge = link.querySelector('b');
    if (badge) badge.textContent = model.needsAction ? '!' : model.phase === 'apply' ? (activeSession ? `${doneSteps}/3` : '') : model.repaid ? '✓' : 'Live';
  });

  const body = document.querySelector('#application-journey-steps');
  if (body) {
    const card = body.closest('.quick-journey');
    card?.classList.toggle('is-status', model.phase === 'status');
    card?.classList.toggle('is-action', model.needsAction);
    const kicker = document.querySelector('#quick-kicker');
    if (kicker) kicker.textContent = message.kicker;
    document.querySelector('#overview-apply-title').textContent = message.title;
    document.querySelector('#journey-description').textContent = message.body;
    const pill = document.querySelector('#journey-status');
    if (pill) {
      pill.className = 'journey-status quick-time';
      pill.hidden = model.phase !== 'apply';
      pill.textContent = `≈ ${model.minutesLeft} min left`;
    }
    const parts = [model.phase === 'apply' ? stepChips(model) : stageTracker(model)];
    if (message.cta) {
      const cta = document.createElement('button'); cta.type = 'button'; cta.className = 'quick-cta';
      cta.dataset.journeyAction = message.action;
      cta.append(document.createTextNode(`${message.cta} `)); cta.insertAdjacentHTML('beforeend', '<svg aria-hidden="true"><use href="#i-arrow"/></svg>');
      parts.push(cta);
    } else if (model.phase === 'status') {
      const view = document.createElement('button'); view.type = 'button'; view.className = 'quick-secondary';
      view.dataset.journeyAction = 'application-progress'; view.textContent = 'View details';
      parts.push(view);
    }
    if (model.phase === 'apply') parts.push(Object.assign(document.createElement('p'), { className: 'quick-reassure', textContent: 'Your progress saves automatically. Nothing is final until you accept a written offer.' }));
    body.replaceChildren(...parts);
  }

  // Buddy's speech bubble: a short, live tip that takes the student straight there.
  const tip = document.querySelector('#buddy-tip');
  if (tip) {
    const doneSteps = model.steps.filter(step => step.done).length;
    let text = 'Hi! I’m Buddy.'; let action = 'profile';
    if (!activeSession) { text = 'Hi! I’m Buddy. Let’s get you started.'; action = 'profile'; }
    else if (model.phase === 'apply') {
      const left = 4 - model.docsCount;
      text = model.current === 0 ? 'How much do you need?' : model.current === 1 ? (left === 4 ? 'Time for your 4 documents!' : `${left} document${left === 1 ? '' : 's'} to go!`) : 'You’re ready to submit!';
      action = model.steps[Math.max(0, model.current)].action;
      if (doneSteps > 0) text += ` ≈ ${model.minutesLeft} min left.`;
    } else {
      action = message.action;
      text = model.needsAction ? message.title : model.repaid ? 'Loan repaid. Nice work!' : model.stageIndex >= 3 ? 'Your money’s on its way!' : 'I’ll ping you here with updates.';
    }
    if (tip.textContent !== text) {
      tip.textContent = text;
      tip.classList.remove('is-new'); void tip.offsetWidth; tip.classList.add('is-new');
    }
    tip.dataset.journeyAction = action;
    tip.classList.toggle('is-action', model.needsAction);
  }

  // Slim bar on every working screen.
  const viewing = viewingStep();
  document.querySelectorAll('[data-road-strip]').forEach(strip => {
    const onStatusPage = strip.closest('#application-progress');
    const caption = document.createElement('div'); caption.className = 'quick-bar-caption';
    if (onStatusPage) {
      caption.append(Object.assign(document.createElement('strong'), { textContent: message.title }));
      strip.replaceChildren(caption, stageTracker(model));
      strip.classList.add('is-status');
      return;
    }
    const at = viewing >= 0 ? viewing : Math.max(0, model.current);
    caption.append(
      Object.assign(document.createElement('strong'), { textContent: `Step ${at + 1} of 3 · ${model.steps[at].label}` }),
      Object.assign(document.createElement('span'), { className: 'quick-bar-time', textContent: `≈ ${model.minutesLeft} min left` })
    );
    strip.replaceChildren(caption, stepChips(model, viewing));
  });
}
document.addEventListener('click', event => {
  const node = event.target.closest('.road-strip [data-journey-action], .quick-journey [data-journey-action], .sidebar-buddy [data-journey-action]');
  if (!node) return;
  event.stopPropagation();
  runJourneyAction(node.dataset.journeyAction);
}, true);
const DEBIT_BANKS = [['capitec', 'Capitec'], ['fnb', 'FNB'], ['absa', 'Absa'], ['standard_bank', 'Standard Bank'], ['nedbank', 'Nedbank'], ['tymebank', 'TymeBank'], ['african_bank', 'African Bank'], ['discovery_bank', 'Discovery Bank']];
const formatRandCents = cents => `R${(Number(cents) / 100).toLocaleString('en-ZA')}`;
const formatLongDate = value => { const date = new Date(`${value}T12:00:00`); return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat('en-ZA', { day: 'numeric', month: 'long', year: 'numeric' }).format(date) : value; };
function offerStage(offer) {
  const mandate = offer.debit_mandate;
  const latestCollection = (offer.collections || [])[0];
  if (latestCollection?.status === 'collected') return 'repaid';
  if (offer.payment_reference) return 'disbursed';
  if (offer.offer_status !== 'accepted') return offer.offer_status;
  if (!mandate || ['declined', 'expired', 'cancelled'].includes(mandate.status)) return 'needs_debit_order';
  return mandate.status === 'approved' ? 'debit_order_approved' : 'awaiting_bank';
}
function renderBuddyOffer(offer, error = null) {
  const card = document.querySelector('#buddy-offer-card');
  if (!card) return;
  activeOffer = offer || null;
  card.replaceChildren();
  card.hidden = !offer && !error;
  renderRoad();
  if (!offer && !error) return;
  if (error) {
    card.append(Object.assign(document.createElement('span'), { className: 'section-kicker', textContent: 'YOUR WRITTEN OFFER' }), Object.assign(document.createElement('h2'), { textContent: 'Offer details unavailable' }), Object.assign(document.createElement('p'), { className: 'buddy-offer-copy', textContent: 'We could not load the latest offer. Refresh Activity or contact Buddy for help.' }));
    return;
  }
  const stage = offerStage(offer);
  const mandate = offer.debit_mandate;
  const stageText = {
    offered: ['Your decision needed', 'Offer ready', 'offered'],
    declined: ['Offer declined', 'Closed', 'closed'],
    withdrawn: ['Offer withdrawn', 'Closed', 'closed'],
    needs_debit_order: ['Set up your debit order', 'Debit order next', 'awaiting_student'],
    awaiting_bank: ['Approve in your banking app', 'Waiting for your bank', 'proof_received'],
    debit_order_approved: ['Debit order approved', 'Approved by your bank', 'verified'],
    disbursed: ['Funds sent', 'Disbursed', 'verified'],
    repaid: ['Loan repaid', 'Repaid', 'verified']
  }[stage] || ['Offer update', 'Offer', 'offered'];
  const heading = document.createElement('div'); heading.className = 'buddy-offer-heading';
  const copy = document.createElement('div'); copy.append(Object.assign(document.createElement('span'), { className: 'section-kicker', textContent: 'YOUR WRITTEN OFFER' }), Object.assign(document.createElement('h2'), { textContent: stageText[0] }));
  const badge = Object.assign(document.createElement('span'), { className: `buddy-offer-status is-${stageText[2]}`, textContent: stageText[1] });
  heading.append(copy, badge); card.append(heading);
  const description = document.createElement('p'); description.className = 'buddy-offer-copy';
  description.textContent = {
    offered: 'Review the full cost and repayment date. If you accept, you will approve a DebiCheck debit order with your own bank.',
    declined: 'You declined this written offer. Contact Buddy if you need help or want to discuss your application.',
    withdrawn: 'This offer is no longer available. Contact Buddy if you need help.',
    needs_debit_order: mandate?.status === 'declined' ? 'Your bank reports the last request was declined. You can try again below.'
      : mandate?.status === 'expired' ? 'The last approval request timed out. You can send a new one below.'
        : 'Add the bank account your repayment will come from. Buddy checks with your bank that it is in your own name and ID number, then your bank asks you to approve the debit order.',
    awaiting_bank: `Your bank has sent a DebiCheck approval request for ${mandate ? formatRandCents(mandate.amount_cents) : 'your repayment'}. Open your banking app or USSD to approve it. This page updates by itself.`,
    debit_order_approved: 'Your bank confirmed the debit order. Buddy will send your funds to the same account and update you here.',
    disbursed: 'Your funds were sent to the account on your debit order. Your repayment will be collected on the date below.',
    repaid: 'Thank you. Your repayment was received and this loan is closed.'
  }[stage] || '';
  card.append(description);
  const rows = [
    ['Amount to you', offer.principal_amount], ['Interest', offer.interest_amount], ['Initiation fee', offer.initiation_fee],
    ['Service fee', offer.service_fee], ['Total repayment', offer.total_repayment]
  ];
  const breakdown = document.createElement('dl'); breakdown.className = 'buddy-offer-breakdown';
  rows.forEach(([label, amount], index) => { const line = document.createElement('div'); line.className = index === rows.length - 1 ? 'is-total' : ''; line.append(Object.assign(document.createElement('dt'), { textContent: label }), Object.assign(document.createElement('dd'), { textContent: `R${Number(amount).toLocaleString('en-ZA')}` })); breakdown.append(line); });
  const repay = document.createElement('p'); repay.className = 'buddy-offer-date'; repay.textContent = `One repayment on ${formatLongDate(offer.repayment_date)}.`;
  card.append(breakdown, repay);
  if (mandate && ['awaiting_bank', 'debit_order_approved', 'disbursed', 'repaid'].includes(stage)) {
    const account = document.createElement('p'); account.className = 'buddy-offer-provider';
    account.textContent = `DebiCheck debit order · ${mandate.account_bank} account ending ${mandate.account_last4} · ${formatRandCents(mandate.amount_cents)} on ${formatLongDate(mandate.collection_date)}`;
    card.append(account);
  }
  const latestCollection = (offer.collections || [])[0];
  if (latestCollection && stage !== 'repaid') {
    const collection = document.createElement('p'); collection.className = 'buddy-offer-provider';
    collection.textContent = ({ submitted: 'Repayment scheduled with your bank.', tracking: 'Your bank will collect the repayment as soon as funds arrive.', failed: 'The repayment could not be collected. Buddy will contact you.', disputed: 'This repayment was disputed with your bank. Buddy will contact you.', reversed: 'This repayment was reversed by your bank. Buddy will contact you.' })[latestCollection.status] || '';
    if (collection.textContent) card.append(collection);
  }
  if (stage === 'offered') {
    const consent = document.createElement('label'); consent.className = 'buddy-offer-consent';
    const check = document.createElement('input'); check.type = 'checkbox';
    consent.append(check, Object.assign(document.createElement('span'), { textContent: `I have reviewed the written offer and accept the total repayment of R${Number(offer.total_repayment).toLocaleString('en-ZA')} on the date shown above.` }));
    const accept = Object.assign(document.createElement('button'), { className: 'buddy-offer-primary', type: 'button', textContent: 'Accept written offer' }); accept.disabled = true; check.addEventListener('change', () => { accept.disabled = !check.checked; });
    const decline = Object.assign(document.createElement('button'), { className: 'buddy-offer-secondary', type: 'button', textContent: 'Decline offer' });
    const decide = async accepted => { accept.disabled = decline.disabled = true; const result = await window.BuddyAuth.decideOffer(offer.id, accepted); if (result.error) { description.textContent = 'We could not save your decision. Refresh and try again.'; accept.disabled = false; decline.disabled = false; return; } await loadAccountWorkspace(); };
    accept.addEventListener('click', () => decide(true)); decline.addEventListener('click', () => { if (window.confirm('Decline this written offer?')) decide(false); });
    const actions = document.createElement('div'); actions.className = 'buddy-offer-actions'; actions.append(accept, decline); card.append(consent, actions);
  } else if (stage === 'needs_debit_order') {
    card.append(buildDebitOrderForm(offer));
  }
}
function buildDebitOrderForm(offer) {
  const form = document.createElement('form'); form.className = 'buddy-offer-proof-form buddy-debit-form'; form.noValidate = true;
  const field = (labelText, control, hint) => { const label = document.createElement('label'); label.append(document.createTextNode(labelText), control); if (hint) label.append(Object.assign(document.createElement('small'), { textContent: hint })); return label; };
  const bank = document.createElement('select'); bank.required = true;
  bank.append(Object.assign(document.createElement('option'), { value: '', textContent: 'Choose your bank' }));
  DEBIT_BANKS.forEach(([value, label]) => bank.append(Object.assign(document.createElement('option'), { value, textContent: label })));
  const type = document.createElement('select'); type.required = true;
  [['', 'Choose account type'], ['savings', 'Savings'], ['cheque', 'Cheque / current'], ['transmission', 'Transmission']].forEach(([value, label]) => type.append(Object.assign(document.createElement('option'), { value, textContent: label })));
  const account = Object.assign(document.createElement('input'), { type: 'text', inputMode: 'numeric', autocomplete: 'off', maxLength: 20, required: true, placeholder: 'Account number' });
  const id = Object.assign(document.createElement('input'), { type: 'text', inputMode: 'numeric', autocomplete: 'off', maxLength: 13, required: true, placeholder: '13-digit SA ID number' });
  const consent = document.createElement('label'); consent.className = 'buddy-offer-consent';
  const agree = document.createElement('input'); agree.type = 'checkbox';
  consent.append(agree, Object.assign(document.createElement('span'), { textContent: `I authorise one DebiCheck debit order of R${Number(offer.total_repayment).toLocaleString('en-ZA')} on ${formatLongDate(offer.repayment_date)} from this account, which is in my own name. My bank may retry for up to 10 days if funds are not yet available.` }));
  const status = Object.assign(document.createElement('p'), { className: 'buddy-debit-status' }); status.setAttribute('role', 'status');
  const submit = Object.assign(document.createElement('button'), { className: 'buddy-offer-primary', type: 'submit', textContent: 'Send approval request to my bank' }); submit.disabled = true;
  agree.addEventListener('change', () => { submit.disabled = !agree.checked; });
  form.append(
    field('Bank', bank), field('Account type', type),
    field('Account number', account, 'The account must be in your own name. Funds are paid into this same account.'),
    field('South African ID number', id, 'Used only to confirm with your bank that the account is yours. It is not stored.'),
    consent, submit, status
  );
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const details = { offer_id: offer.id, bank: bank.value, account_type: type.value, account_number: account.value.replace(/[\s-]/g, ''), id_number: id.value.replace(/\s/g, '') };
    if (!details.bank || !details.account_type) { status.textContent = 'Choose your bank and account type.'; return; }
    if (!/^\d{6,16}$/.test(details.account_number)) { status.textContent = 'Enter your account number using digits only.'; return; }
    if (!/^\d{13}$/.test(details.id_number)) { status.textContent = 'Enter your 13-digit South African ID number.'; return; }
    submit.disabled = true; status.textContent = 'Checking your account with your bank…';
    const result = await window.BuddyAuth.startDebitOrder(details);
    if (result.error) { status.textContent = result.error.message; submit.disabled = !agree.checked; return; }
    account.value = ''; id.value = '';
    await loadAccountWorkspace();
  });
  return form;
}
async function loadAccountWorkspace() {
  const request = ++accountWorkspaceRequest;
  const activityStatus = document.querySelector('#activity-load-status');
  const loanTitle = document.querySelector('#overview-loan-title');
  const loanDescription = document.querySelector('#overview-loan-description');
  if (loanTitle) loanTitle.textContent = activeSession ? 'Checking loan history…' : 'No active loan';
  if (loanDescription) loanDescription.textContent = activeSession ? 'Checking for a Buddy loan disbursed to your account.' : 'Your current loan and its progress will appear here after a loan is disbursed.';
  if (!activeSession || !window.BuddyAuth?.getActivityEvents) {
    if (activityStatus) activityStatus.textContent = 'Sign in to see your account updates.';
    renderActivityFeed([], 'activity-feed', 'activity-empty-state');
    renderActivityFeed([], 'overview-activity-feed', 'overview-activity-empty', 3);
    updateApplicationSummary(null, null);
    renderApplicationProgress(null, null, []);
    renderBuddyOffer(null);
    return;
  }
  if (activityStatus) activityStatus.textContent = 'Loading your account updates…';
  let applicationResult, activityResult, documentResult, loanResult;
  try {
    [applicationResult, activityResult, documentResult, loanResult] = await Promise.all([
      window.BuddyAuth.getCurrentApplication(),
      window.BuddyAuth.getActivityEvents(),
      window.BuddyAuth.listDocuments(),
      window.BuddyAuth.getLoanHistory()
    ]);
  } catch {
    if (request !== accountWorkspaceRequest) return;
    if (activityStatus) activityStatus.textContent = 'We couldn’t load your updates. Check your connection and refresh.';
    if (loanTitle) loanTitle.textContent = 'Loan history unavailable';
    if (loanDescription) loanDescription.textContent = 'We couldn’t check your disbursement history right now.';
    return;
  }
  if (request !== accountWorkspaceRequest) return;
  activeApplication = applicationResult.error ? null : applicationResult.data;
  if (activeApplication && window.BuddyAuth?.getCurrentOffer) {
    const offerResult = await window.BuddyAuth.getCurrentOffer(activeApplication.id);
    if (request !== accountWorkspaceRequest) return;
    const offerFeatureActive = ['approved', 'disbursed', 'repaid'].includes(activeApplication.status);
    renderBuddyOffer(offerResult.error ? null : offerResult.data, offerResult.error && offerFeatureActive ? offerResult.error : null);
  } else renderBuddyOffer(null);
  renderApplicationReview();
  if (activeApplication && ['prepare', 'application-progress'].includes(activeSection) || (activeSection === 'application' && activeStep === 3)) loadStudentDocuments();
  updateDocumentWorkflowVisibility();
  if (activeApplication?.status === 'draft' && Number(amountRange?.value) !== activeApplication.requested_amount) {
    amountRange.value = String(activeApplication.requested_amount);
    amountRange.dispatchEvent(new Event('input', { bubbles: true }));
  }
  const uploadedDocuments = documentResult.error ? null : (documentResult.data || []).filter(file => file.name && !file.name.startsWith('.')).length;
  updateApplicationSummary(activeApplication, uploadedDocuments);
  if (applicationResult.error) {
    const appStatus = document.querySelector('#overview-application-status');
    const appHint = document.querySelector('#overview-application-hint');
    const appTitle = document.querySelector('#activity-application-title');
    const appDescription = document.querySelector('#activity-application-description');
    if (appStatus) appStatus.textContent = 'Unavailable';
    if (appHint) appHint.textContent = 'Refresh to check your saved progress';
    if (appTitle) appTitle.textContent = 'Couldn’t load application';
    if (appDescription) appDescription.textContent = 'We couldn’t check your saved application right now.';
  }
  const events = activityResult.error ? [] : activityResult.data || [];
  if (activeApplication?.status === 'submitted' && !events.some(event => event.application_id === activeApplication.id && event.event_type === 'application_status_changed' && /submitted/i.test(`${event.title || ''} ${event.detail || ''}`))) {
    events.unshift({
      application_id: activeApplication.id,
      event_type: 'application_status_changed',
      title: 'Application submitted',
      detail: 'Buddy has received your application and will review your documents and affordability.',
      created_at: activeApplication.updated_at || activeApplication.created_at
    });
  }
  const progressDocuments = documentResult.error ? null : (documentResult.data || []).filter(file => file.name && !file.name.startsWith('.') && file.review?.application_id === activeApplication?.id);
  const progressDocumentTypes = progressDocuments === null ? null : new Set(progressDocuments.map(file => file.name.match(/^([a-z_]+)-/)?.[1]).filter(type => documentLabels[type]));
  renderApplicationProgress(activeApplication, progressDocumentTypes === null ? null : progressDocumentTypes.size, events);
  renderActivityFeed(events, 'activity-feed', 'activity-empty-state');
  renderActivityFeed(events, 'overview-activity-feed', 'overview-activity-empty', 3);
  if (activityResult.error) {
    const activityEmpty = document.querySelector('#activity-empty-state');
    const overviewEmpty = document.querySelector('#overview-activity-empty');
    if (activityEmpty) activityEmpty.hidden = true;
    if (overviewEmpty) {
      overviewEmpty.hidden = false;
      overviewEmpty.textContent = 'We couldn’t load your updates right now.';
    }
  } else if (!events.length) {
    const overviewEmpty = document.querySelector('#overview-activity-empty');
    if (overviewEmpty) overviewEmpty.textContent = 'Your document and application updates will appear here.';
  }
  if (activityStatus) {
    if (activityResult.error) activityStatus.textContent = ['42P01', 'PGRST205'].includes(activityResult.error.code)
      ? 'Your account updates aren’t available yet. Please try again later.'
      : 'We couldn’t load your updates. Check your connection and refresh.';
    else activityStatus.textContent = events.length ? `${events.length} recent account update${events.length === 1 ? '' : 's'}` : '';
  }
  if (loanResult.error) {
    if (loanTitle) loanTitle.textContent = 'Loan history unavailable';
    if (loanDescription) loanDescription.textContent = 'We couldn’t check your disbursement history right now.';
  } else if (loanResult.data?.length) {
    const latest = loanResult.data[0];
    if (loanTitle) loanTitle.textContent = 'Latest loan disbursed';
    if (loanDescription) loanDescription.textContent = `${formatRand(latest.principal_amount)} disbursed ${displayActivityDate(latest.disbursed_at)}. Repayment details will appear when they’re recorded.`;
  } else {
    if (loanTitle) loanTitle.textContent = 'No active loan';
    if (loanDescription) loanDescription.textContent = 'Your current loan and its progress will appear here after a loan is disbursed.';
  }
}
async function connectActivityRealtime() {
  const request = ++activityWatchRequest;
  if (activityUnsubscribe) {
    activityUnsubscribe();
    activityUnsubscribe = null;
  }
  if (!activeSession || !window.BuddyAuth?.subscribeToActivity) return;
  const userId = activeSession.user?.id;
  let result;
  try {
    result = await window.BuddyAuth.subscribeToActivity(() => {
      window.clearTimeout(activityReloadTimer);
      activityReloadTimer = window.setTimeout(() => {
        loadAccountWorkspace();
        if (['prepare', 'application-progress'].includes(activeSection)) loadStudentDocuments();
      }, 120);
    });
  } catch { return; }
  const { data, error } = result;
  if (request !== activityWatchRequest || activeSession?.user?.id !== userId) {
    data?.unsubscribe?.();
    return;
  }
  if (!error && data?.unsubscribe) activityUnsubscribe = data.unsubscribe;
}
function updateDocumentsAccess() {
  const signedIn = Boolean(activeSession);
  const gate = document.querySelector('#documents-signin-gate');
  const content = document.querySelector('#documents-authenticated');
  if (gate) gate.hidden = signedIn;
  if (content) content.hidden = !signedIn;
  if (!signedIn) {
    documentForm?.reset();
    const fileLabel = document.querySelector('#document-file-label');
    if (fileLabel) fileLabel.textContent = 'Choose a file';
    documentStatus.textContent = '';
    documentList?.replaceChildren(Object.assign(document.createElement('p'), { className: 'document-list-empty', textContent: 'Sign in to see your secure uploads.' }));
    document.querySelectorAll('[data-document-status]').forEach(badge => { badge.textContent = 'Not uploaded'; badge.className = 'doc-review-status is-missing'; });
    const progressCount = document.querySelector('#documents-progress-count');
    if (progressCount) progressCount.textContent = '0/4';
    uploadedDocumentTypes = new Set();
    updateDocumentUploadButton();
  }
  updateDocumentWorkflowVisibility();
  if (signedIn && (activeSection === 'prepare' || (activeSection === 'application' && activeStep === 3))) loadStudentDocuments();
}
function updateDocumentWorkflowVisibility() {
  const signedIn = Boolean(activeSession);
  const canPrepare = ['draft', 'action_required'].includes(activeApplication?.status);
  const startGate = document.querySelector('#documents-start-gate');
  const lockedNotice = document.querySelector('#documents-locked-notice');
  const form = document.querySelector('#document-upload-form');
  const submitPanel = document.querySelector('#application-submit-panel');
  if (startGate) startGate.hidden = !signedIn || Boolean(activeApplication);
  if (lockedNotice) lockedNotice.hidden = !signedIn || !activeApplication || canPrepare;
  if (form) form.hidden = !signedIn || !canPrepare;
  const board = document.querySelector('#doc-board');
  if (board) board.hidden = !signedIn || !activeApplication;
  document.querySelector('#documents-authenticated')?.classList.toggle('has-board', Boolean(signedIn && activeApplication));
  if (board && !board.hidden) renderDocumentBoard();
  if (submitPanel) submitPanel.hidden = !signedIn || !canPrepare;
  const amountBack = document.querySelector('.documents-back');
  if (amountBack) amountBack.hidden = Boolean(activeApplication && !canPrepare);
  if (!canPrepare && signedIn) {
    const statusCopy = {
      submitted: ['Application submitted', 'Your application status and next steps are on its progress page.'],
      under_review: ['Application in review', 'Buddy is reviewing your application. Your progress page will show updates.'],
      action_required: ['Action needed', 'Open the application progress page to see Buddy’s request.'],
      approved: ['Application approved', 'Buddy will share your offer and debit-order mandate for you to review.'],
      declined: ['Application unsuccessful', 'Your application is closed. Contact Buddy if you need help.'],
      disbursed: ['Funds sent', 'Your loan and repayment updates appear on the application progress page.'],
      repaid: ['Loan repaid', 'Your repayment was received and this loan is closed.'],
      cancelled: ['Application closed', 'Contact Buddy if you need help with this application.']
    }[activeApplication?.status] || ['Application update', 'Check your application progress page for the latest update.'];
    const title = document.querySelector('#documents-locked-title');
    const copy = document.querySelector('#documents-locked-copy');
    if (title) title.textContent = statusCopy[0];
    if (copy) copy.textContent = statusCopy[1];
  }
  if (activeApplication && !canPrepare && activeSection === 'application' && activeStep === 3) {
    navigate('application-progress');
    return;
  }
  updateApplicationSubmitButton();
}
function updateApplicationSubmitButton() {
  if (!applicationReviewButton) return;
  const ready = Boolean(activeSession && activeApplication?.status === 'draft'
    && requiredDocumentTypes.every(type => uploadedDocumentTypes.has(type)));
  const canResubmit = activeApplication?.status === 'action_required'
    && requiredDocumentTypes.every(type => uploadedDocumentTypes.has(type));
  const canSubmit = ready || canResubmit;
  applicationReviewButton.disabled = !activeSession || !canSubmit;
  applicationReviewButton.firstChild.textContent = (activeApplication?.status === 'action_required' ? 'Review and resubmit ' : 'Review details ');
  if (applicationSubmitStatus && ['draft', 'action_required'].includes(activeApplication?.status)) {
    const missing = requiredDocumentTypes.filter(type => !uploadedDocumentTypes.has(type)).length;
    applicationSubmitStatus.textContent = canSubmit
      ? activeApplication.status === 'action_required' ? 'Your requested updates are uploaded. Review your details before resubmitting.' : 'All four documents are uploaded. Review your details before submitting.'
      : `Upload ${missing} more required document type${missing === 1 ? '' : 's'} to continue.`;
  }
}
function updateApplicationReviewButton() {
  if (!applicationFinalSubmitButton) return;
  const hasProfile = Boolean(activeProfile?.first_name?.trim() && activeProfile?.last_name?.trim() && activeProfile?.home_address?.trim());
  const bursaryStatus = reviewBursaryStatus?.value || '';
  const bursaryName = reviewBursaryName?.value?.trim() || '';
  const bursaryReady = bursaryStatus === 'none' || (bursaryStatus === 'using' && bursaryName.length > 0);
  const docsReady = requiredDocumentTypes.every(type => uploadedDocumentTypes.has(type));
  const applicationOpen = ['draft', 'action_required'].includes(activeApplication?.status);
  applicationFinalSubmitButton.disabled = !activeSession || !applicationOpen || !hasProfile || !reviewResidenceConfirm?.checked || !bursaryReady || !docsReady;
  if (applicationReviewSubmitStatus && !applicationReviewSubmitStatus.dataset.submitting) {
    if (!activeSession) applicationReviewSubmitStatus.textContent = 'Sign in to submit this application.';
    else if (!applicationOpen) applicationReviewSubmitStatus.textContent = 'Your saved application is unavailable. Return to your amount and documents, then try again.';
    else if (!hasProfile) applicationReviewSubmitStatus.textContent = 'Complete your name and home address in your profile to continue.';
    else if (!reviewResidenceConfirm.checked) applicationReviewSubmitStatus.textContent = 'Confirm your home address above to continue.';
    else if (!bursaryStatus) applicationReviewSubmitStatus.textContent = 'Choose a bursary option above to enable submission.';
    else if (bursaryStatus === 'using' && !bursaryName) applicationReviewSubmitStatus.textContent = 'Enter your bursary name above to enable submission.';
    else if (!docsReady) applicationReviewSubmitStatus.textContent = 'All four required documents must be uploaded before you submit.';
    else applicationReviewSubmitStatus.textContent = '';
    applicationReviewSubmitStatus.hidden = !applicationReviewSubmitStatus.textContent;
  }
}
function renderApplicationReview() {
  const firstName = document.querySelector('#review-first-name');
  const surname = document.querySelector('#review-surname');
  const homeAddress = document.querySelector('#review-home-address');
  const hint = document.querySelector('#review-profile-hint');
  const profileReady = Boolean(activeProfile?.first_name?.trim() && activeProfile?.last_name?.trim() && activeProfile?.home_address?.trim());
  if (firstName) firstName.textContent = activeProfile?.first_name?.trim() || (activeProfile ? 'Add your name to your profile' : 'Loading your profile…');
  if (surname) surname.textContent = activeProfile?.last_name?.trim() || (activeProfile ? 'Add your surname to your profile' : 'Loading your profile…');
  if (homeAddress) homeAddress.textContent = activeProfile?.home_address?.trim() || (activeProfile ? 'Add your current home address in your profile' : 'Loading your profile…');
  if (hint) {
    hint.hidden = profileReady;
    hint.textContent = activeProfile ? 'Some details are missing. Update your profile before you submit.' : 'We couldn’t load your profile yet. Try again or open Profile & preferences.';
  }
  if (reviewBursaryStatus && activeApplication && !reviewBursaryStatus.value && activeApplication.bursary_status) reviewBursaryStatus.value = activeApplication.bursary_status;
  if (reviewBursaryName && activeApplication && !reviewBursaryName.value && activeApplication.bursary_name) reviewBursaryName.value = activeApplication.bursary_name;
  const usingBursary = reviewBursaryStatus?.value === 'using';
  const bursaryNameField = document.querySelector('#review-bursary-name-field');
  if (bursaryNameField) bursaryNameField.hidden = !usingBursary;
  const requested = Number(activeApplication?.requested_amount || amountRange?.value || 0);
  document.querySelector('#review-requested-amount').textContent = formatRand(requested);
  const estimate = document.querySelector('#review-estimated-repayment');
  if (estimate) estimate.textContent = currentLoanHistory
    ? (document.querySelector('#estimate-total')?.textContent || 'Estimate unavailable')
    : loanHistoryState === 'loading' ? 'Checking your loan history…' : 'Confirmed in your written offer';
  updateApplicationReviewButton();
}
function updateDocumentUploadButton() {
  if (documentUploadButton) documentUploadButton.disabled = !activeSession || !['draft', 'action_required'].includes(activeApplication?.status) || !documentConsent?.checked || !documentInput?.files?.length;
}
async function loadStudentDocuments() {
  if (!documentList || !activeSession || !window.BuddyAuth?.listDocuments) return;
  documentList.replaceChildren(Object.assign(document.createElement('p'), { className: 'document-list-empty', textContent: 'Loading your documents…' }));
  try {
    const { data, error } = await window.BuddyAuth.listDocuments();
    if (error) throw error;
    const files = (data || []).filter(file => file.name && !file.name.startsWith('.')).filter(file => /^[a-z_]+-[0-9a-f-]+\.(pdf|jpg|png)$/i.test(file.name));
    const currentApplicationFiles = files.filter(file => file.review?.application_id === activeApplication?.id);
    uploadedDocumentTypes = new Set(files
      .filter(file => file.review?.application_id === activeApplication?.id)
      .filter(file => ['pending', 'reviewing', 'accepted'].includes(file.review?.review_status))
      .map(file => file.name.match(/^([a-z_]+)-/)?.[1])
      .filter(type => documentLabels[type]));
    updateApplicationReviewButton();
    updateApplicationSubmitButton();
    renderApplicationJourney(activeApplication);
    document.querySelector('#documents-progress-count').textContent = `${uploadedDocumentTypes.size}/4`;
    renderDocumentBoard(files);
    documentList.replaceChildren();
    if (!files.length) {
      documentList.append(Object.assign(document.createElement('p'), { className: 'document-list-empty', textContent: 'No documents uploaded yet.' }));
      return;
    }
    for (const file of files) {
      const match = file.name.match(/^([a-z_]+)-([0-9a-f-]+)\.(pdf|jpg|png)$/i);
      const type = match?.[1];
      if (!documentLabels[type]) continue;
      const row = document.createElement('div'); row.className = 'document-upload-row';
      const description = document.createElement('span'); description.className = 'document-upload-description';
      const title = document.createElement('strong'); title.textContent = documentLabels[type];
      const meta = document.createElement('small');
      const created = file.created_at ? new Date(file.created_at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : 'Uploaded';
      const size = Number(file.metadata?.size);
      meta.textContent = `${created}${size ? ` · ${(size / 1024 / 1024).toFixed(1)} MB` : ''}`;
      const status = file.review?.review_status || 'status_unavailable';
      const statusPill = document.createElement('span'); statusPill.className = `document-upload-state is-${status}`; statusPill.textContent = reviewStatusLabels[status] || 'Status unavailable';
      description.append(title, statusPill, meta);
      if (status === 'action_required' && file.review?.review_note) {
        const note = document.createElement('small'); note.className = 'document-review-note'; note.textContent = `Please update: ${file.review.review_note}`; description.append(note);
      }
      const actions = document.createElement('span'); actions.className = 'document-upload-actions';
      const download = document.createElement('button'); download.type = 'button'; download.textContent = 'Open'; download.addEventListener('click', async () => {
        download.disabled = true;
        try { const result = await window.BuddyAuth.downloadDocument(`${activeSession.user.id}/${file.name}`); if (result.error) throw result.error; const url = URL.createObjectURL(result.data); const anchor = document.createElement('a'); anchor.href = url; anchor.download = `Buddy-Loans-${type}.${match[3]}`; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
        catch { documentStatus.textContent = 'We couldn’t open that file. Refresh and try again.'; }
        finally { download.disabled = false; }
      });
      actions.append(download);
      const canRemoveDocument = !file.review?.application_id
        || (file.review.application_id === activeApplication?.id && ['draft', 'action_required'].includes(activeApplication?.status));
      if (canRemoveDocument) {
        const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = 'Remove'; remove.addEventListener('click', async () => {
          if (!window.confirm(`Remove your ${documentLabels[type].toLowerCase()} from secure uploads?`)) return;
          remove.disabled = true;
          try { const result = await window.BuddyAuth.deleteDocument(`${activeSession.user.id}/${file.name}`); if (result.error) throw result.error; documentStatus.textContent = 'Document removed.'; await loadStudentDocuments(); await loadAccountWorkspace(); }
          catch { remove.disabled = false; documentStatus.textContent = 'We couldn’t remove that file. Please try again.'; }
        });
        actions.append(remove);
      } else {
        const locked = document.createElement('small'); locked.className = 'document-upload-locked'; locked.textContent = 'Attached to submitted application'; actions.append(locked);
      }
      row.append(description, actions); documentList.append(row);
    }
  } catch (error) {
    uploadedDocumentTypes = new Set();
    updateApplicationReviewButton();
    renderDocumentBoard([]);
    const trackingNotReady = ['42P01', 'PGRST205'].includes(error?.code);
    documentList.replaceChildren(Object.assign(document.createElement('p'), { className: 'document-list-empty', textContent: trackingNotReady ? 'Document review tracking is not configured yet. Run the student document review status SQL migration, then refresh.' : 'We couldn’t load your document status. Check your connection and refresh.' }));
  }
}
// ---------------------------------------------------------------------------
// Document board: one card per required document. Tap (or drop a file on) a
// card to upload straight into that slot. Uses the same upload/download/remove
// API and rules as before: PDF/JPG/PNG under 10 MB, consent required, files
// attached to a submitted application can't be removed.
// ---------------------------------------------------------------------------
const DOC_SLOTS = [
  { type: 'south_african_id', title: 'South African ID', hint: 'Smart ID card (both sides), green ID book or passport', icon: '#i-id' },
  { type: 'proof_of_registration', title: 'Proof of registration', hint: 'Your current-year registration from SPU', icon: '#i-file' },
  { type: 'proof_of_residence', title: 'Proof of residence', hint: 'Utility bill or official letter, under 3 months old', icon: '#i-home' },
  { type: 'bank_statements', title: 'Bank statements', hint: 'Your latest 3 months, combined into one file', icon: '#i-bank' }
];
const boardInput = document.querySelector('#doc-slot-input');
const boardConsent = document.querySelector('#board-consent');
const boardStatus = document.querySelector('#doc-board-status');
let boardFiles = [];
let boardBusyType = null;
let boardTarget = null;

function boardCanPrepare() { return ['draft', 'action_required'].includes(activeApplication?.status); }
function boardFileFor(type) {
  return boardFiles.find(file => file.name.startsWith(`${type}-`) && (!file.review?.application_id || file.review.application_id === activeApplication?.id));
}
function boardCanRemove(file) {
  return !file.review?.application_id || (file.review.application_id === activeApplication?.id && boardCanPrepare());
}
function boardButton(label, className, onClick) {
  const button = Object.assign(document.createElement('button'), { type: 'button', className, textContent: label });
  button.addEventListener('click', onClick);
  return button;
}
function boardIcon(href) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use'); use.setAttribute('href', href); svg.append(use);
  svg.setAttribute('aria-hidden', 'true');
  return svg;
}

function renderDocumentBoard(files) {
  if (files) boardFiles = files;
  const slots = document.querySelector('#doc-slots');
  if (!slots) return;
  const canPrepare = boardCanPrepare();
  const count = requiredDocumentTypes.filter(type => uploadedDocumentTypes.has(type)).length;
  const ring = document.querySelector('#doc-ring');
  ring?.style.setProperty('--doc-progress', String(count / 4));
  ring?.setAttribute('aria-label', `${count} of 4 documents added`);
  document.querySelector('#doc-ring-count').textContent = `${count}/4`;
  document.querySelector('#doc-board-title').textContent = !canPrepare ? 'Your documents' : count === 4 ? 'All 4 documents added' : count === 0 ? 'Add your 4 documents' : `${4 - count} to go`;
  document.querySelector('#doc-board-sub').textContent = !canPrepare ? 'These are attached to your submitted application.'
    : count === 4 ? 'Nice work. Next, review your details and submit.' : 'Tap a card to upload. Clear phone photos are fine.';
  document.querySelector('#doc-board-consent').hidden = !canPrepare || count === 4;
  document.querySelector('#doc-board').classList.toggle('is-complete', count === 4);

  slots.replaceChildren(...DOC_SLOTS.map(slot => {
    const file = boardFileFor(slot.type);
    const status = file?.review?.review_status;
    const state = boardBusyType === slot.type ? 'busy' : !file ? 'empty' : status === 'action_required' ? 'action' : status === 'accepted' ? 'accepted' : 'uploaded';
    const card = document.createElement('article');
    card.className = `doc-slot is-${state}`;
    card.dataset.docType = slot.type;

    const top = document.createElement('div'); top.className = 'doc-slot-top';
    const tile = document.createElement('span'); tile.className = 'doc-slot-icon'; tile.append(boardIcon(state === 'uploaded' || state === 'accepted' ? '#i-check' : slot.icon));
    const chip = Object.assign(document.createElement('span'), { className: 'doc-slot-chip', textContent: ({ empty: 'Needed', busy: 'Uploading', uploaded: 'Added', accepted: 'Accepted', action: 'Update needed' })[state] });
    top.append(tile, chip);

    const title = Object.assign(document.createElement('h3'), { textContent: slot.title });
    const hint = Object.assign(document.createElement('p'), { className: 'doc-slot-hint', textContent: slot.hint });
    card.append(top, title, hint);

    if (file && state !== 'busy') {
      const ext = (file.name.split('.').pop() || '').toUpperCase();
      const size = Number(file.metadata?.size);
      const date = file.created_at ? new Date(file.created_at).toLocaleDateString('en-ZA', { day: 'numeric', month: 'short' }) : '';
      card.append(Object.assign(document.createElement('p'), { className: 'doc-slot-file', textContent: [ext, size ? `${(size / 1024 / 1024).toFixed(1)} MB` : '', date].filter(Boolean).join(' · ') }));
    }
    if (state === 'action' && file.review?.review_note) {
      card.append(Object.assign(document.createElement('p'), { className: 'doc-slot-note', textContent: `Buddy says: ${file.review.review_note}` }));
    }

    const actions = document.createElement('div'); actions.className = 'doc-slot-actions';
    if (state === 'busy') {
      actions.append(Object.assign(document.createElement('span'), { className: 'doc-slot-progress', textContent: 'Uploading securely…' }));
    } else if (state === 'empty') {
      if (canPrepare) actions.append(boardButton('+ Add', 'doc-slot-add', () => boardPick(slot.type, null)));
    } else {
      if (state === 'action' && canPrepare) actions.append(boardButton('Upload new', 'doc-slot-add', () => boardPick(slot.type, file)));
      actions.append(boardButton('Open', 'doc-slot-link', () => boardOpen(file, slot.type)));
      if (canPrepare && state !== 'action') actions.append(boardButton('Replace', 'doc-slot-link', () => boardPick(slot.type, file)));
      if (boardCanRemove(file) && canPrepare) actions.append(boardButton('Remove', 'doc-slot-link is-quiet', () => boardRemove(file, slot.title)));
    }
    card.append(actions);

    if (canPrepare && state !== 'busy') {
      card.addEventListener('dragover', event => { event.preventDefault(); card.classList.add('is-dragging'); });
      card.addEventListener('dragleave', () => card.classList.remove('is-dragging'));
      card.addEventListener('drop', event => {
        event.preventDefault(); card.classList.remove('is-dragging');
        const dropped = event.dataTransfer?.files?.[0];
        if (dropped) boardUpload(slot.type, dropped, file && state !== 'empty' ? file : null);
      });
    }
    return card;
  }));
}

function boardNeedsConsent() {
  if (boardConsent?.checked) return false;
  const label = document.querySelector('#doc-board-consent');
  label?.classList.remove('needs-consent'); void label?.offsetWidth; label?.classList.add('needs-consent');
  boardConsent?.focus();
  if (boardStatus) boardStatus.textContent = 'Tick the box above to confirm these are your documents, then try again.';
  return true;
}
function boardPick(type, replacing) {
  if (boardNeedsConsent()) return;
  boardTarget = { type, replacing };
  boardInput.value = '';
  boardInput.click();
}
boardInput?.addEventListener('change', () => {
  const file = boardInput.files?.[0];
  if (file && boardTarget) boardUpload(boardTarget.type, file, boardTarget.replacing);
});
boardConsent?.addEventListener('change', () => {
  document.querySelector('#doc-board-consent')?.classList.remove('needs-consent');
  if (boardConsent.checked && boardStatus) boardStatus.textContent = '';
});

async function boardUpload(type, file, replacing) {
  if (!activeSession || !boardCanPrepare()) return;
  if (boardNeedsConsent()) return;
  if (file.size > 10 * 1024 * 1024 || !['application/pdf', 'image/jpeg', 'image/png'].includes(file.type)) {
    boardStatus.textContent = 'Choose a PDF, JPG or PNG file under 10 MB.';
    return;
  }
  const title = DOC_SLOTS.find(slot => slot.type === type)?.title || 'Document';
  boardBusyType = type; boardStatus.textContent = ''; renderDocumentBoard();
  try {
    const { error } = await window.BuddyAuth.uploadDocument(type, file, activeApplication?.id || null);
    if (error) throw error;
    if (replacing && boardCanRemove(replacing)) {
      await window.BuddyAuth.deleteDocument(`${activeSession.user.id}/${replacing.name}`).catch(() => null);
    }
    boardBusyType = null;
    boardStatus.textContent = `${title} added securely.`;
    await loadStudentDocuments();
    await loadAccountWorkspace();
  } catch (error) {
    boardBusyType = null; renderDocumentBoard();
    boardStatus.textContent = error?.message?.includes('10 MB') ? error.message
      : ['42P01', 'PGRST205'].includes(error?.code) ? 'Document tracking isn’t set up yet, so the file wasn’t kept. Please contact Buddy.'
        : 'We couldn’t upload that file. Check your connection and try again.';
  }
}
async function boardOpen(file, type) {
  try {
    const result = await window.BuddyAuth.downloadDocument(`${activeSession.user.id}/${file.name}`);
    if (result.error) throw result.error;
    const url = URL.createObjectURL(result.data);
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = `Buddy-Loans-${type}.${file.name.split('.').pop()}`; anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch { boardStatus.textContent = 'We couldn’t open that file. Refresh and try again.'; }
}
async function boardRemove(file, title) {
  if (!window.confirm(`Remove your ${title.toLowerCase()}?`)) return;
  try {
    const result = await window.BuddyAuth.deleteDocument(`${activeSession.user.id}/${file.name}`);
    if (result.error) throw result.error;
    boardStatus.textContent = `${title} removed.`;
    await loadStudentDocuments(); await loadAccountWorkspace();
  } catch { boardStatus.textContent = 'We couldn’t remove that file. Please try again.'; }
}
const profileDialog = document.querySelector('#profile-settings-dialog');
const profileOpenButton = document.querySelector('#profile-open-button');
const accountDialog = document.querySelector('#account-dialog');
const profileEditForm = document.querySelector('#profile-edit-form');
const profileEditMessage = document.querySelector('#profile-edit-message');
const preferencesMessage = document.querySelector('#preference-save-message');
const profilePreferenceTab = document.querySelector('#profile-tab-preferences');
const profileDetailsTab = document.querySelector('#profile-tab-details');
const profileDetailsPanel = document.querySelector('#profile-edit-form');
const profilePreferencesPanel = document.querySelector('#profile-panel-preferences');
function showProfileSettingsTab(tab) {
  const showPreferences = tab === 'preferences';
  profileDetailsTab.setAttribute('aria-selected', String(!showPreferences));
  profilePreferenceTab.setAttribute('aria-selected', String(showPreferences));
  profileDetailsPanel.hidden = showPreferences;
  profilePreferencesPanel.hidden = !showPreferences;
}
function fillProfileSettings(profile) {
  for (const [key, value] of Object.entries(profile)) {
    const field = profileEditForm.elements.namedItem(key);
    if (field) field.value = value ?? '';
  }
  const otherField = document.querySelector('#profile-edit-referral-other');
  otherField.hidden = profile.referral_source !== 'Other';
  document.querySelector('#preferred-contact-method').value = profile.preferred_contact_method || 'WhatsApp';
  document.querySelector('#profile-product-updates').checked = Boolean(profile.product_updates);
}
function updateProfileControl() {
  const signedIn = Boolean(activeSession);
  profileOpenButton.dataset.authenticated = String(signedIn);
  profileOpenButton.setAttribute('aria-label', signedIn ? 'Open profile and preferences' : 'Sign in to your student account');
  document.querySelector('#profile-header-name').textContent = signedIn ? (activeProfile?.display_name || 'My account') : 'Sign in';
  document.querySelector('#profile-header-caption').textContent = signedIn ? 'Profile & preferences' : 'Student account';
  document.querySelector('#profile-avatar').textContent = signedIn
    ? (activeProfile ? `${activeProfile.first_name?.[0] || ''}${activeProfile.last_name?.[0] || ''}`.toUpperCase() : 'ME')
    : '↗';
}
window.addEventListener('buddy-profile-ready', event => {
  const profile = event.detail?.profile;
  if (!profile) return;
  activeProfile = profile;
  const name = profile.display_name || `${profile.first_name} ${profile.last_name}`.trim();
  document.querySelector('#profile-avatar').textContent = event.detail.initials || `${profile.first_name?.[0] || ''}${profile.last_name?.[0] || ''}`.toUpperCase();
  document.querySelector('#profile-header-name').textContent = name;
  profileOpenButton.setAttribute('aria-label', `Signed in as ${name}. Open profile and preferences`);
  updateProfileControl();
  fillProfileSettings(profile);
  renderApplicationReview();
  renderApplicationJourney(activeApplication);
});
window.addEventListener('buddy-auth-ready', async event => {
  authReady = true;
  activeSession = event.detail?.session || null;
  updateProfileControl();
  updateDocumentsAccess();
  renderApplicationReview();
  loadAccountWorkspace();
  connectActivityRealtime();
  if (activeSession && window.BuddyAuth?.getLoanHistory) refreshLoanHistory();
  else window.BuddyLoansDashboard?.setAccountContext({ authenticated: false });
  if (!activeSession || !window.BuddyAuth?.getProfile) return;
  try {
    const { data, error } = await window.BuddyAuth.getProfile();
    if (!error && data) window.dispatchEvent(new CustomEvent('buddy-profile-ready', { detail: { profile: { ...data, display_name: `${data.first_name} ${data.last_name}`.trim() } } }));
  } catch { /* Keep the account entry point available if profile loading is temporarily unavailable. */ }
});
window.addEventListener('buddy-auth-state', event => {
  if (event.detail?.event === 'SIGNED_OUT') {
    activeProfile = null;
    activeSession = null;
    authReady = true;
    updateProfileControl();
    updateDocumentsAccess();
    renderApplicationReview();
    activityUnsubscribe?.();
    activityUnsubscribe = null;
    activityWatchRequest++;
    window.BuddyLoansDashboard?.setAccountContext({ authenticated: false });
    activeApplication = null;
    loadAccountWorkspace();
    if (profileDialog.open) profileDialog.close();
  } else if (event.detail?.session) {
    activeSession = event.detail.session;
    authReady = true;
    updateProfileControl();
    updateDocumentsAccess();
    renderApplicationReview();
    loadAccountWorkspace();
    connectActivityRealtime();
    if (window.BuddyAuth?.getLoanHistory) refreshLoanHistory();
  }
});
document.querySelector('#documents-signin-button')?.addEventListener('click', () => {
  if (!accountDialog.open) accountDialog.showModal();
  document.querySelector('#auth-login-tab')?.click();
});
documentForm?.addEventListener('change', updateDocumentUploadButton);
documentInput?.addEventListener('change', () => {
  documentStatus.textContent = '';
  const file = documentInput.files?.[0];
  if (file && (file.size > 10 * 1024 * 1024 || !['application/pdf', 'image/jpeg', 'image/png'].includes(file.type))) {
    documentStatus.textContent = 'Choose a PDF, JPG or PNG file under 10 MB.';
    documentInput.value = '';
  }
  const fileLabel = document.querySelector('#document-file-label');
  if (fileLabel) fileLabel.textContent = documentInput.files?.[0]?.name || 'Choose a file';
  updateDocumentUploadButton();
});
documentForm?.addEventListener('submit', async event => {
  event.preventDefault();
  const file = documentInput.files?.[0];
  if (!activeSession || !file || !documentConsent.checked) return;
  documentUploadButton.disabled = true;
  documentUploadButton.textContent = 'Uploading…';
  documentStatus.textContent = '';
  try {
    const { error } = await window.BuddyAuth.uploadDocument(document.querySelector('#document-type').value, file, activeApplication?.id || null);
    if (error) throw error;
    documentForm.reset();
    document.querySelector('#document-file-label').textContent = 'Choose a file';
    documentStatus.textContent = 'Uploaded securely to your account.';
    await loadStudentDocuments();
    await loadAccountWorkspace();
  } catch (error) {
    documentStatus.textContent = error?.message?.includes('10 MB') ? error.message
      : ['42P01', 'PGRST205'].includes(error?.code) ? 'Status tracking isn’t configured yet, so the document was not kept. Ask the Buddy Loans team to run the review-status SQL migration.'
        : 'We couldn’t upload this file. Check your connection and storage setup, then try again.';
  } finally {
    documentUploadButton.replaceChildren(document.createTextNode('Upload securely '));
    const arrow = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use'); use.setAttribute('href', '#i-arrow'); arrow.append(use); documentUploadButton.append(arrow);
    updateDocumentUploadButton();
  }
});
applicationReviewButton?.addEventListener('click', async () => {
  if (applicationReviewButton.disabled) return;
  if (!activeProfile && window.BuddyAuth?.getProfile) {
    applicationReviewButton.disabled = true;
    applicationSubmitStatus.textContent = 'Loading your profile…';
    const { data } = await window.BuddyAuth.getProfile();
    if (data) window.dispatchEvent(new CustomEvent('buddy-profile-ready', { detail: { profile: { ...data, display_name: `${data.first_name} ${data.last_name}`.trim() } } }));
  }
  applicationSubmitStatus.textContent = '';
  navigate('application', 3);
  renderApplicationReview();
});
applicationFinalSubmitButton?.addEventListener('click', async () => {
  if (applicationFinalSubmitButton.disabled) return;
  applicationFinalSubmitButton.disabled = true;
  applicationReviewSubmitStatus.dataset.submitting = 'true';
  applicationReviewSubmitStatus.hidden = false;
  applicationReviewSubmitStatus.textContent = 'Submitting your application…';
  try {
    const bursaryStatus = reviewBursaryStatus.value;
    const bursaryName = bursaryStatus === 'using' ? reviewBursaryName.value.trim() : null;
    const { data, error } = await window.BuddyAuth.submitApplication({
      bursaryStatus,
      bursaryName,
      residenceConfirmed: reviewResidenceConfirm.checked
    });
    if (error) throw error;
    activeApplication = Array.isArray(data) ? data[0] : data;
    if (!activeApplication) throw new Error('No application was returned');
    applicationReviewSubmitStatus.textContent = 'Application submitted. Your application progress page will show the next step.';
    await loadAccountWorkspace();
    updateDocumentWorkflowVisibility();
    navigate('application-progress');
  } catch (error) {
    const message = error?.code === '23514'
      ? (error.message?.includes('profile') ? 'Complete your name and home address in Profile & preferences before submitting.' : 'Please confirm your home address and upload all four required document types before submitting.')
      : error?.code === '42883'
        ? 'Application submission needs a database update before it can be completed. Please contact Buddy Loans.'
        : 'We couldn’t submit your application. Check your connection and try again.';
    applicationReviewSubmitStatus.dataset.submitting = '';
    updateApplicationReviewButton();
    applicationReviewSubmitStatus.textContent = message;
    applicationReviewSubmitStatus.hidden = false;
  }
});
reviewBursaryStatus?.addEventListener('change', () => { renderApplicationReview(); });
reviewBursaryName?.addEventListener('input', updateApplicationReviewButton);
reviewResidenceConfirm?.addEventListener('change', updateApplicationReviewButton);
document.querySelector('#review-edit-profile')?.addEventListener('click', () => profileOpenButton.click());
document.querySelector('#review-back-documents')?.addEventListener('click', () => navigate('prepare'));
document.querySelector('#review-change-amount')?.addEventListener('click', () => navigate('application', 2));
document.querySelector('#document-refresh-button')?.addEventListener('click', loadStudentDocuments);
document.querySelector('#activity-refresh-button')?.addEventListener('click', loadAccountWorkspace);
profileOpenButton.addEventListener('click', async () => {
  if (!authReady || !activeSession) {
    if (!accountDialog.open) accountDialog.showModal();
    document.querySelector('#auth-login-tab')?.click();
    return;
  }
  // Open synchronously inside the tap. Mobile Safari can discard the user
  // gesture after an async Supabase request, preventing showModal() from opening.
  showProfileSettingsTab('details');
  if (!profileDialog.open) profileDialog.showModal();
  const wasMissingProfile = !activeProfile;
  profileEditMessage.hidden = true;
  if (wasMissingProfile) {
    profileEditMessage.textContent = 'Loading your profile…';
    profileEditMessage.hidden = false;
  } else {
    fillProfileSettings(activeProfile);
  }

  try {
    if (!activeProfile && window.BuddyAuth?.getProfile) {
      const { data, error } = await window.BuddyAuth.getProfile();
      if (error) throw error;
      if (!data) throw new Error('Profile not found');
      const profile = { ...data, display_name: `${data.first_name} ${data.last_name}`.trim() };
      window.dispatchEvent(new CustomEvent('buddy-profile-ready', { detail: { profile } }));
    }
    const { data: userResult, error: userError } = await window.BuddyAuth.getUser();
    if (userError) throw userError;
    document.querySelector('#profile-university-email').textContent = userResult?.user?.email || 'Student email unavailable';
    if (activeProfile) fillProfileSettings(activeProfile);
    profileEditMessage.hidden = true;
  } catch {
    profileEditMessage.textContent = activeProfile
      ? 'Your profile opened, but some account details could not be refreshed.'
      : 'We couldn’t load your profile. Check your connection and try again.';
    profileEditMessage.hidden = false;
  }
});
profileDialog.querySelector('.profile-settings-close').addEventListener('click', () => profileDialog.close());
profileDetailsTab.addEventListener('click', () => showProfileSettingsTab('details'));
profilePreferenceTab.addEventListener('click', () => showProfileSettingsTab('preferences'));
profileEditForm.elements.referral_source.addEventListener('change', event => {
  document.querySelector('#profile-edit-referral-other').hidden = event.target.value !== 'Other';
});
profileEditForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (!profileEditForm.reportValidity()) return;
  const changes = Object.fromEntries(new FormData(profileEditForm).entries());
  for (const key of ['first_name','last_name','hometown','home_address','phone','whatsapp_phone','personal_email','next_of_kin_name','next_of_kin_phone','referral_other']) changes[key] = String(changes[key] || '').trim();
  changes.personal_email = changes.personal_email.toLowerCase();
  changes.whatsapp_phone ||= changes.phone;
  changes.referral_other = changes.referral_source === 'Other' ? changes.referral_other : '';
  const button = profileEditForm.querySelector('.profile-save');
  button.disabled = true;
  try {
    const { data, error } = await window.BuddyAuth.updateProfile(changes);
    if (error) throw error;
    const profile = { ...data, display_name: `${data.first_name} ${data.last_name}`.trim() };
    window.dispatchEvent(new CustomEvent('buddy-profile-ready', { detail: { profile } }));
    profileEditMessage.textContent = 'Your profile has been updated.';
    profileEditMessage.hidden = false;
  } catch {
    profileEditMessage.textContent = 'We couldn’t update your profile. Please try again.';
    profileEditMessage.hidden = false;
  } finally { button.disabled = false; }
});
document.querySelector('#save-preferences-button').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  preferencesMessage.hidden = true;
  try {
    const { data, error } = await window.BuddyAuth.updateProfile({
      preferred_contact_method: document.querySelector('#preferred-contact-method').value,
      product_updates: document.querySelector('#profile-product-updates').checked
    });
    if (error) throw error;
    const profile = { ...data, display_name: `${data.first_name} ${data.last_name}`.trim() };
    window.dispatchEvent(new CustomEvent('buddy-profile-ready', { detail: { profile } }));
    preferencesMessage.textContent = 'Your preferences have been saved.';
  } catch {
    preferencesMessage.textContent = 'We couldn’t save your preferences. Please try again.';
  } finally { preferencesMessage.hidden = false; button.disabled = false; }
});
document.querySelector('#profile-signout-button').addEventListener('click', async event => {
  event.currentTarget.disabled = true;
  const { error } = await window.BuddyAuth.signOut();
  if (error) event.currentTarget.disabled = false;
  else window.location.assign('index.html?open=account');
});

document.querySelectorAll('[data-go]').forEach(button => button.addEventListener('click', () => {
  if (button.dataset.journeyAction) {
    runJourneyAction(button.dataset.journeyAction);
    return;
  }
  if (button.id === 'progress-next-action' && button.dataset.go === 'prepare') {
    navigate('prepare');
    return;
  }
  navigate(button.dataset.go, Number(button.dataset.stepGo) || 1);
}));
function runJourneyAction(action) {
  if (action === 'profile') { profileOpenButton.click(); return; }
  if (action === 'amount') { navigate('application', 2); return; }
  if (action === 'documents') { navigate('prepare'); return; }
  if (action === 'review') {
    if (activeApplication?.status === 'action_required' && !uploadedDocumentTypes.size) { navigate('application-progress'); return; }
    navigate('application', 3);
    return;
  }
  if (action === 'decision' || action === 'application-progress') navigate('application-progress');
}
document.querySelector('#application-journey-steps')?.addEventListener('click', event => {
  const task = event.target.closest('[data-journey-action]');
  if (task) runJourneyAction(task.dataset.journeyAction);
});
document.querySelectorAll('[data-view-link]').forEach(link => link.addEventListener('click', event => {
  event.preventDefault();
  if (link.dataset.viewLink === 'application') {
    if (activeSession) {
      const model = journeyModel();
      if (model.phase === 'status') { runJourneyAction(model.status === 'action_required' ? 'documents' : 'application-progress'); return; }
      runJourneyAction(model.steps[Math.max(0, model.current)].action);
      return;
    }
    if (activeApplication?.status === 'action_required') {
      navigate('prepare');
      return;
    }
    const waitingOnBuddy = activeApplication && ['submitted', 'under_review', 'action_required', 'approved', 'declined', 'disbursed', 'repaid', 'cancelled'].includes(activeApplication.status);
    if (waitingOnBuddy) {
      navigate('application-progress');
      return;
    }
    // Apply always opens the amount selector so students can revise a saved request.
    navigate('application', 2);
    return;
  }
  navigate(link.dataset.viewLink);
}));
window.addEventListener('hashchange', () => renderRoute({ focus: true, scroll: true }));
window.addEventListener('popstate', () => renderRoute({ focus: true, scroll: true }));
if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual';

const amountRange = document.querySelector('#amount-range');
const amountOutput = document.querySelector('#amount-output');
const reviewAmount = document.querySelector('#review-amount');
function formatRand(value) { return `R${Math.round(value).toLocaleString('en-ZA')}`; }
let currentLoanHistory = null;
let loanHistoryState = 'loading';
let loanHistoryRequest = 0;
function southAfricanYear(value = new Date()) {
  return new Intl.DateTimeFormat('en-ZA', { timeZone: 'Africa/Johannesburg', year: 'numeric' }).format(value);
}
function deriveLoanHistory(account) {
  if (!account || account.authenticated !== true || !Array.isArray(account.loans)) return null;
  const year = southAfricanYear();
  const disbursedThisYear = account.loans.some(loan => {
    if (loan?.status !== 'disbursed' || !loan.disbursedAt) return false;
    const date = new Date(loan.disbursedAt);
    return Number.isFinite(date.getTime()) && date.getTime() <= Date.now() && southAfricanYear(date) === year;
  });
  return disbursedThisYear ? 'repeat' : 'first';
}
function calculateEstimate(amount, repeat) {
  const interestRate = repeat ? 0.03 : 0.05;
  const serviceRate = repeat ? 0.22 : 0.20;
  const interest = Math.round(amount * interestRate);
  const initiation = Math.round(amount * 0.15);
  const service = Math.min(60, Math.round(amount * serviceRate));
  return { interestRate, interest, initiation, service, total: amount + interest + initiation + service };
}
function updateEstimate(amount) {
  const label = document.querySelector('#loan-history-label');
  const note = document.querySelector('#pricing-note');
  const breakdown = document.querySelector('#estimate-breakdown');
  const legal = document.querySelector('#pricing-legal');
  const total = document.querySelector('#estimate-total');
  if (!currentLoanHistory) {
    label.textContent = loanHistoryState === 'signed-out' ? 'SIGN IN REQUIRED' : loanHistoryState === 'error' || loanHistoryState === 'setup' ? 'HISTORY UNAVAILABLE' : 'CHECKING ACCOUNT';
    document.querySelector('#estimate-caption').textContent = loanHistoryState === 'error'
      ? 'We couldn’t load your loan history'
      : loanHistoryState === 'setup'
        ? 'We couldn’t verify prior loans'
      : loanHistoryState === 'signed-out'
        ? 'Sign in to see your repayment estimate'
        : 'Checking your Buddy loan history';
    total.textContent = '—';
    breakdown.hidden = true;
    legal.hidden = true;
    note.hidden = false;
    note.textContent = loanHistoryState === 'error'
      ? 'Your estimate is temporarily unavailable. Please refresh this page and try again.'
      : loanHistoryState === 'setup'
        ? 'We can’t show an interest rate or repayment total until your Buddy loan history can be checked. Please try again later.'
      : loanHistoryState === 'signed-out'
        ? 'Sign in to check whether this is your first Buddy loan this calendar year and see the matching estimate.'
        : 'We’re checking whether a Buddy loan was disbursed to you earlier this calendar year.';
    return;
  }
  const repeat = currentLoanHistory === 'repeat';
  const { interestRate, interest, initiation, service, total: repaymentTotal } = calculateEstimate(amount, repeat);
  label.textContent = repeat ? 'REPEAT LOAN THIS YEAR' : 'FIRST LOAN THIS YEAR';
  document.querySelector('#estimate-caption').textContent = 'Total due if approved';
  document.querySelector('#quote-principal').textContent = formatRand(amount);
  document.querySelector('#quote-interest-label').textContent = `Interest · ${Math.round(interestRate * 100)}%`;
  document.querySelector('#quote-interest').textContent = formatRand(interest);
  document.querySelector('#quote-initiation').textContent = formatRand(initiation);
  document.querySelector('#quote-service').textContent = formatRand(service);
  total.textContent = formatRand(repaymentTotal);
  document.querySelector('#quote-total').textContent = total.textContent;
  breakdown.hidden = false;
  legal.hidden = false;
  note.hidden = true;
}
async function refreshLoanHistory() {
  const request = ++loanHistoryRequest;
  loanHistoryState = 'loading';
  currentLoanHistory = null;
  updateEstimate(Number(amountRange.value));
  try {
    const { data, error } = await window.BuddyAuth.getLoanHistory();
    if (request !== loanHistoryRequest) return;
    if (error || !Array.isArray(data)) {
      loanHistoryState = ['42P01', 'PGRST205', '42703', 'PGRST204'].includes(error?.code) ? 'setup' : 'error';
      updateEstimate(Number(amountRange.value));
      return;
    }
    loanHistoryState = 'loaded';
    window.BuddyLoansDashboard?.setAccountContext({
      authenticated: true,
      loans: data.map(row => ({ status: 'disbursed', disbursedAt: row.disbursed_at }))
    });
  } catch {
    if (request !== loanHistoryRequest) return;
    loanHistoryState = 'error';
    updateEstimate(Number(amountRange.value));
  }
}
window.BuddyLoansDashboard = Object.freeze({
  setAccountContext(account) {
    currentLoanHistory = deriveLoanHistory(account);
    if (!account?.authenticated) loanHistoryState = 'signed-out';
    updateEstimate(Number(amountRange.value));
    renderApplicationReview();
  }
});
function updateAmount() {
  const amount = Number(amountRange.value);
  amountOutput.value = String(amount);
  updateEstimate(amount);
  if (reviewAmount) reviewAmount.textContent = `R${amount}`;
  sessionStorage.setItem(amountStorageKey, String(amount));
  const percentage = ((amount - Number(amountRange.min)) / (Number(amountRange.max) - Number(amountRange.min))) * 100;
  amountRange.style.setProperty('--range-fill', `${percentage}%`);
}
const savedAmount = Number(sessionStorage.getItem(amountStorageKey));
if (savedAmount >= 100 && savedAmount <= 700) amountRange.value = String(Math.round(savedAmount / 100) * 100);
amountRange.addEventListener('input', updateAmount);
updateAmount();
async function persistApplicationProgress(nextStep) {
  if (!activeSession || !window.BuddyAuth?.saveDraftApplication) throw new Error('Sign in to save your application.');
  const { data, error } = await window.BuddyAuth.saveDraftApplication(
    activeApplication?.status === 'draft' ? activeApplication.id : null,
    Number(amountRange.value),
    nextStep
  );
  if (error || !data) throw error || new Error('Your application was not saved.');
  activeApplication = data;
  await loadAccountWorkspace();
}
function renderStep(step) {
  activeStep = step;
  const nextButton = document.querySelector('#next-step');
  const controls = document.querySelector('.application-controls');
  nextButton.dataset.finished = 'false';
  document.querySelectorAll('[data-application-step]').forEach(panel => {
    panel.hidden = Number(panel.dataset.applicationStep) !== activeStep;
  });
  const amountStage = activeStep === 2;
  const reviewStage = activeStep === 3;
  if (controls) {
    controls.hidden = reviewStage;
  }
  nextButton.hidden = reviewStage;
  applicationFinalSubmitButton.hidden = !reviewStage;
  document.querySelector('#step-label').textContent = amountStage ? 'Choose an amount' : reviewStage ? 'Review your details' : 'Account access';
  document.querySelector('#step-count').textContent = amountStage ? 'Step 1 of 3' : reviewStage ? 'Step 3 of 3' : 'Account access';
  document.querySelector('#step-index').textContent = amountStage ? '01 / 03' : reviewStage ? '03 / 03' : 'ACCOUNT';
  document.querySelector('#step-description').textContent = amountStage
    ? 'Choose the amount you need. Next, upload your documents and review everything before you submit.'
    : reviewStage ? 'Confirm your details, bursary and amount before sending your application.'
      : 'Sign in to your student account before continuing.';
  const heading = document.querySelector('#plan-title');
  heading.replaceChildren(document.createTextNode(amountStage ? 'Choose an ' : reviewStage ? 'Review your ' : 'Create your '));
  const accent = document.createElement('em');
  accent.textContent = amountStage ? 'amount.' : reviewStage ? 'application.' : 'student account.';
  heading.append(accent);
  const progressTrack = document.querySelector('.application-intro .progress-track');
  progressTrack.setAttribute('aria-valuenow', amountStage ? '1' : reviewStage ? '3' : '0');
  progressTrack.setAttribute('aria-valuemax', '3');
  progressTrack.setAttribute('aria-valuetext', amountStage ? 'Step 1 of 3' : reviewStage ? 'Step 3 of 3' : 'Account access');
  document.querySelector('#progress-fill').style.width = amountStage ? '33.333%' : reviewStage ? '100%' : '0%';
  document.querySelector('#back-step').disabled = false;
  document.querySelector('#back-step').textContent = reviewStage ? '← Back to documents' : amountStage ? '← Back' : '← Back';
  document.querySelector('#back-step').setAttribute('aria-label', reviewStage ? 'Back to documents' : 'Back to previous step');
  nextButton.innerHTML = (amountStage ? 'Continue to documents' : 'Open account access') + ' <svg><use href="#i-arrow"/></svg>';
  if (reviewStage) renderApplicationReview();
  const appStatus = document.querySelector('#application-status');
  appStatus.classList.remove('completion-note');
  appStatus.textContent = amountStage
    ? 'Your amount is saved when you continue. You can return here from Docs to change it.'
    : reviewStage ? 'Submit when your details are correct. Your next update will appear on your application progress page.'
      : 'Sign in with your SPU email to continue with your application.';
}

document.querySelector('#back-step').addEventListener('click', () => navigate(activeStep === 3 ? 'prepare' : activeStep === 2 ? 'overview' : 'overview'));
function sendToAccount(returnStep = 2) {
  const target = new URL('index.html', window.location.href);
  target.searchParams.set('open', 'account');
  target.searchParams.set('return', `/dashboard.html#application/${returnStep}`);
  window.location.assign(target.toString());
}

window.addEventListener('buddy-auth-ready', event => {
  const route = readRoute();
  if (!event.detail?.session && route.section === 'application' && route.step > 1) sendToAccount(route.step);
});
window.addEventListener('buddy-auth-state', event => {
  const route = readRoute();
  if (event.detail?.event === 'SIGNED_OUT' && route.section === 'application' && route.step > 1) sendToAccount(route.step);
});

document.querySelector('#next-step').addEventListener('click', async () => {
  const next = document.querySelector('#next-step');
  const status = document.querySelector('#application-status');
  if (activeStep === 1) {
    try {
      const { data } = await window.BuddyAuth?.getSession();
      if (!data?.session) {
        sendToAccount(2);
        return;
      }
    } catch {
      sendToAccount(2);
      return;
    }
    navigate('application', 2);
    return;
  }
  if (next.dataset.finished === 'true') {
    navigate('overview');
    return;
  }
  if (activeApplication && activeApplication.status !== 'draft') {
    navigate('application-progress');
    return;
  }
  next.disabled = true;
  status.textContent = 'Saving your amount…';
  try {
    await persistApplicationProgress(3);
  } catch {
    status.textContent = 'We couldn’t save your amount. Check your connection and try again.';
    next.disabled = false;
    return;
  }
  next.disabled = false;
  navigate('prepare');
});

renderRoute();
