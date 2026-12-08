/**
 * care-team.js
 * Care team (doctor and midwife) extras:
 * - New appointments: visits mothers book themselves show on the dashboard and in the bell
 *   until someone in the care team marks them seen (saved in the database).
 * - The signed-in staff member's own name on the page.
 * - The midwife's own overview, with a different design from the doctor's.
 */

'use strict';

const CT_POLL_MS = 30000;
let ctRole = null;
let ctPollTimer = null;
let ctLastUnseen = -1;

function ctEl(tag, props, children) {
  const el = Object.assign(document.createElement(tag), props || {});
  (children || []).forEach(child => el.append(child));
  return el;
}

function ctInitials(name) {
  const parts = String(name || '').replace(/^(Dr|Nurse|Midwife)\.?\s+/i, '').split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

function ctVisitWhen(booking) {
  const [y, m, d] = booking.starts_on.split('-').map(Number);
  const [h, min] = booking.starts_at.split(':').map(Number);
  const when = new Date(y, m - 1, d, h, min);
  return when.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })
    + ' · ' + when.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

function ctBookedAgo(value) {
  if (!value) return '';
  const booked = new Date(value.replace(' ', 'T') + 'Z');
  const minutes = Math.round((Date.now() - booked) / 60000);
  if (Number.isNaN(minutes)) return '';
  if (minutes < 1) return 'booked just now';
  if (minutes < 60) return `booked ${minutes} min ago`;
  if (minutes < 60 * 24) return `booked ${Math.round(minutes / 60)} h ago`;
  return 'booked ' + booked.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

// ── New appointments ─────────────────────────────────────────────────────────

let ctBookings = [];

async function loadNewBookings() {
  try {
    const response = await fetch('/api/bookings/recent', { cache: 'no-store' });
    if (!response.ok) return;
    const data = await response.json();
    ctBookings = data.bookings;
    renderNewBookings();
    if (ctLastUnseen >= 0 && data.unseen > ctLastUnseen && typeof showToast === 'function') {
      showToast('New appointment booked by a mother.', 'providerToast');
    }
    ctLastUnseen = data.unseen;
  } catch (error) {
    // Server unreachable: keep what is shown.
  }
}

function renderNewBookings() {
  const unseen = ctBookings.filter(b => !b.seen).length;
  document.querySelectorAll('.new-bookings-list').forEach(list => {
    if (!ctBookings.length) {
      list.replaceChildren(ctEl('p', { className: 'new-bookings-empty', textContent: 'No visits booked by mothers yet.' }));
      return;
    }
    list.replaceChildren(...ctBookings.slice(0, 6).map(booking => {
      const actions = ctEl('div', { className: 'new-booking-actions' }, [
        ctEl('button', { type: 'button', className: 'new-booking-btn', textContent: 'View in schedule', onclick: () => showBookingInSchedule(booking) }),
      ]);
      if (!booking.seen) {
        actions.prepend(ctEl('button', { type: 'button', className: 'new-booking-btn is-primary', textContent: 'Mark seen', onclick: () => markBookingSeen(booking.id) }));
      }
      return ctEl('div', { className: 'new-booking-row' + (booking.seen ? '' : ' is-new') }, [
        ctEl('span', { className: 'new-booking-avatar', textContent: ctInitials(booking.patient_name) }),
        ctEl('div', { className: 'new-booking-info' }, [
          ctEl('strong', {}, [
            document.createTextNode(booking.patient_name),
            ...(booking.seen ? [] : [ctEl('span', { className: 'new-booking-tag', textContent: 'NEW' })]),
          ]),
          ctEl('span', { textContent: `${booking.title} · ${ctVisitWhen(booking)}` }),
          ctEl('small', { textContent: ctBookedAgo(booking.booked_at) }),
        ]),
        actions,
      ]);
    }));
  });
  const stat = document.getElementById('mwStatBookings');
  if (stat) stat.textContent = unseen;
  renderBookingNotifications();
}

function renderBookingNotifications() {
  const list = document.getElementById('providerNotificationList');
  if (!list) return;
  list.querySelectorAll('[data-booking-id]').forEach(item => item.remove());
  ctBookings.filter(b => !b.seen).slice().reverse().forEach(booking => {
    const item = ctEl('button', { type: 'button', className: 'provider-notification-item unread' }, [
      ctEl('span', { className: 'provider-notification-icon booking', innerHTML: '<i class="fa-regular fa-calendar-plus"></i>' }),
      ctEl('span', { className: 'provider-notification-copy' }, [
        ctEl('strong', { textContent: `${booking.patient_name} · new appointment` }),
        ctEl('span', { textContent: `${booking.title} on ${ctVisitWhen(booking)}.` }),
        ctEl('time', { textContent: ctBookedAgo(booking.booked_at).toUpperCase() }),
      ]),
      ctEl('span', { className: 'provider-notification-unread-dot', ariaLabel: 'Unread' }),
    ]);
    item.dataset.unread = 'true';
    item.dataset.bookingId = booking.id;
    item.addEventListener('click', () => markProviderNotificationRead(item));
    list.prepend(item);
  });
  if (typeof updateProviderNotificationCount === 'function') updateProviderNotificationCount();
}

async function markBookingSeen(id) {
  try {
    const response = await fetch(`/api/bookings/${id}/seen`, { method: 'PATCH' });
    if (!response.ok) throw new Error();
    const booking = ctBookings.find(b => b.id === Number(id));
    if (booking) booking.seen = true;
    ctLastUnseen = ctBookings.filter(b => !b.seen).length;
    renderNewBookings();
  } catch (error) {
    showToast("Couldn't save. Check that the server is running.", 'providerToast');
  }
}

async function markAllBookingsSeen(button) {
  if (!ctBookings.some(b => !b.seen)) {
    showToast('No new appointments to mark.', 'providerToast');
    return;
  }
  if (button) button.disabled = true;
  try {
    const response = await fetch('/api/bookings/seen', { method: 'POST' });
    if (!response.ok) throw new Error();
    ctBookings.forEach(b => { b.seen = true; });
    ctLastUnseen = 0;
    renderNewBookings();
    showToast('All new appointments marked as seen.', 'providerToast');
  } catch (error) {
    showToast("Couldn't save. Check that the server is running.", 'providerToast');
  } finally {
    if (button) button.disabled = false;
  }
}

function showBookingInSchedule(booking) {
  if (!booking.seen) markBookingSeen(booking.id);
  const [y, m, d] = booking.starts_on.split('-').map(Number);
  BOARD_WEEK_START = mondayOf(new Date(y, m - 1, d));
  setBoardWeekDates();
  showProviderPanel('appointments', document.querySelector('[data-provider-panel=appointments]'));
  loadProviderSchedule();
}

// Opening a booking notification in the bell also marks it seen in the database.
if (typeof markProviderNotificationRead === 'function') {
  const originalMarkRead = markProviderNotificationRead;
  window.markProviderNotificationRead = function (notification) {
    originalMarkRead(notification);
    if (notification.dataset.bookingId) markBookingSeen(notification.dataset.bookingId);
  };
  // Function declarations elsewhere call the global name, so replace it there too.
  markProviderNotificationRead = window.markProviderNotificationRead; // eslint-disable-line no-func-assign
}

// ── Caseload: mothers who registered online ──────────────────────────────────

async function addRegisteredMothersToCaseload() {
  const grid = document.getElementById('providerCaseloadGrid');
  if (!grid) return;
  let patients = [];
  try {
    const response = await fetch('/api/patients', { cache: 'no-store' });
    if (!response.ok) return;
    patients = (await response.json()).patients;
  } catch (error) {
    return;
  }
  patients.forEach(patient => {
    if (typeof providerPatientSummaries !== 'undefined') {
      const { id, updatedAt, ...summary } = patient;
      providerPatientSummaries[id] = { ...providerPatientSummaries[id], ...summary };
    }
    if (grid.querySelector(`[data-patient-id="${CSS.escape(patient.id)}"]`)) return;
    const card = ctEl('article', { className: 'cl2-card cl2-card--new' });
    card.dataset.patientId = patient.id;
    card.dataset.risk = 'low';
    card.dataset.reviewStatus = 'needs-review';
    card.append(
      ctEl('div', { className: 'cl2-card-top' }, [
        ctEl('div', { className: 'cl2-identity' }, [
          ctEl('span', { className: 'cl2-avatar', textContent: ctInitials(patient.name) }),
          ctEl('div', {}, [
            ctEl('h2', { className: 'cl2-name', textContent: patient.name }),
            ctEl('p', { className: 'cl2-id', textContent: patient.displayId }),
          ]),
        ]),
        ctEl('span', { className: 'cl2-risk cl2-risk--new', textContent: patient.flag || 'New registration' }),
      ]),
      ctEl('div', { className: 'cl2-metrics' }, [
        ctEl('div', {}, [ctEl('span', { textContent: 'Gestation' }), ctEl('strong', { textContent: patient.gestation || '—' })]),
        ctEl('div', {}, [ctEl('span', { textContent: 'Latest BP' }), ctEl('strong', { textContent: patient.bloodPressure || '—' })]),
        ctEl('div', {}, [ctEl('span', { textContent: 'Weight' }), ctEl('strong', { textContent: patient.weight || '—' })]),
        ctEl('div', {}, [ctEl('span', { textContent: 'Next visit' }), ctEl('strong', { textContent: patient.appointment || 'Not booked' })]),
      ]),
      ctEl('div', { className: 'cl2-tags' }, [ctEl('span', { textContent: patient.update || 'Registered online' })]),
      ctEl('div', { className: 'cl2-card-footer' }, [
        ctEl('button', { type: 'button', className: 'cl2-open-btn', textContent: 'Open summary', onclick: event => openProviderSummary(event.currentTarget) }),
      ]),
    );
    grid.prepend(card);
  });
}

// ── Signed-in staff member ───────────────────────────────────────────────────

function startCareTeam(user) {
  ctRole = user.role;
  const name = user.name || '';
  const avatar = document.getElementById('providerAvatar');
  const nameEl = document.getElementById('providerName');
  const greetingName = name.replace(/^(Dr|Nurse|Midwife)\.?\s+/i, '').split(/\s+/)[0] || '';
  if (avatar) avatar.textContent = ctInitials(name);
  if (nameEl && name) nameEl.textContent = name;
  const hour = new Date().getHours();
  const hello = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const doctorGreeting = document.getElementById('providerGreeting');
  if (doctorGreeting) doctorGreeting.textContent = `${hello}${name ? ', ' + name.replace(/^Dr\.?\s+/i, 'Dr. ') : ''}.`;
  const midwifeGreeting = document.getElementById('midwifeGreeting');
  if (midwifeGreeting) midwifeGreeting.textContent = `${hello}${greetingName ? ', ' + greetingName : ''}.`;

  const page = document.getElementById('page-provider');
  const isMidwife = user.role === 'midwife';
  page.classList.toggle('is-midwife', isMidwife);
  page.classList.toggle('is-doctor', !isMidwife);
  showProviderPanel('overview', document.querySelector('[data-provider-panel=overview]'));
  restoreRound();

  loadNewBookings();
  addRegisteredMothersToCaseload();
  window.clearInterval(ctPollTimer);
  ctPollTimer = window.setInterval(() => {
    if (document.getElementById('page-provider').classList.contains('active')) loadNewBookings();
  }, CT_POLL_MS);
}

// The Overview tab opens the midwife's own overview when a midwife is signed in.
if (typeof showProviderPanel === 'function') {
  const originalShowPanel = showProviderPanel;
  window.showProviderPanel = function (name, btn) {
    const isMidwife = document.getElementById('page-provider').classList.contains('is-midwife');
    if (name === 'overview' && isMidwife) {
      originalShowPanel('midwife-overview', btn || document.querySelector('[data-provider-panel=overview]'));
      return;
    }
    originalShowPanel(name, btn);
  };
  showProviderPanel = window.showProviderPanel; // eslint-disable-line no-func-assign
}

// ── Midwife: today's round and visit notes ───────────────────────────────────

function ctRoundKey() {
  return 'nurtura.midwifeRound.' + new Date().toISOString().slice(0, 10);
}

function restoreRound() {
  let done = [];
  try { done = JSON.parse(localStorage.getItem(ctRoundKey())) || []; } catch (error) { done = []; }
  document.querySelectorAll('.mw-timeline li').forEach(stop => {
    setRoundStop(stop, done.includes(stop.dataset.roundId));
  });
  updateRoundCount();
}

function setRoundStop(stop, done) {
  stop.classList.toggle('is-done', done);
  const button = stop.querySelector('.mw-done-btn');
  button.setAttribute('aria-pressed', String(done));
  button.replaceChildren(ctEl('i', { className: done ? 'fa-solid fa-rotate-left' : 'fa-solid fa-check' }),
    document.createTextNode(done ? ' Undo' : ' Done'));
}

function updateRoundCount() {
  const count = document.getElementById('mwRoundDone');
  if (count) count.textContent = document.querySelectorAll('.mw-timeline li.is-done').length;
}

function toggleRoundStop(button) {
  const stop = button.closest('li');
  setRoundStop(stop, !stop.classList.contains('is-done'));
  const done = [...document.querySelectorAll('.mw-timeline li.is-done')].map(li => li.dataset.roundId);
  try { localStorage.setItem(ctRoundKey(), JSON.stringify(done)); } catch (error) { /* storage blocked */ }
  updateRoundCount();
}

function openMidwifeVisitNote(subject) {
  const summaries = typeof providerPatientSummaries !== 'undefined' ? providerPatientSummaries : {};
  const mothers = [...new Set(Object.values(summaries).map(p => p.name).filter(Boolean))].sort();
  naFormDialog({
    eyebrow: 'MIDWIFE',
    title: subject ? 'Class notes' : 'Record a visit',
    intro: 'Saved to the care team notes, so the doctor sees it too.',
    fields: [
      subject
        ? { name: 'mother', label: 'Session', value: subject, readOnly: true, full: true }
        : { name: 'mother', label: 'Mother', type: 'select', options: mothers.length ? mothers : ['Maria Santos'], full: true },
      { name: 'kind', label: 'Visit', type: 'select', options: ['Prenatal check', 'Home visit', 'Postpartum check', 'Antenatal class', 'Phone call'] },
      { name: 'bp', label: 'Blood pressure (optional)', placeholder: '120/80' },
      { name: 'note', label: 'Notes', type: 'textarea', rows: 4, full: true, required: true },
    ],
    submitLabel: 'Save note',
    onSubmit: async values => {
      const text = `${values.mother} · ${values.kind}${values.bp ? ' · BP ' + values.bp : ''}: ${values.note}`.slice(0, 1000);
      const response = await fetch('/api/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: text }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Could not save the note.');
      showToast('Visit note saved for the care team.', 'providerToast');
      if (typeof loadCaseloadNotes === 'function') loadCaseloadNotes();
    },
  });
}

Object.assign(window, {
  loadNewBookings, markBookingSeen, markAllBookingsSeen, startCareTeam,
  toggleRoundStop, openMidwifeVisitNote,
});

// ── Jump links (BHW and caretaker headers) ───────────────────────────────────

// Scrolls to a card and briefly highlights it, so the click shows even when
// the card is already on screen.
function jumpToCard(id) {
  const card = document.getElementById(id);
  if (!card) return;
  card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  card.classList.remove('card-flash');
  void card.offsetWidth; // restart the animation
  card.classList.add('card-flash');
  setTimeout(() => card.classList.remove('card-flash'), 1300);
}
