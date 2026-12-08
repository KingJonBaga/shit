/**
 * patient-actions.js
 * Makes the buttons on the patient and care-team pages do their job instead of showing
 * "not available yet": notifications, logging a reading, editing the profile, documents,
 * checklists, rescheduling or cancelling visits, acknowledging alerts, bookmarks and sharing.
 *
 * When a mother is signed in, what she records (profile, readings, checklist ticks, visit
 * changes and documents) is saved to the database under her own account (/api/my-record).
 * Without a sign-in (the demo pages) the same changes are kept in this browser instead.
 */

'use strict';

const NA_STORE_KEY = 'nurtura.actions.v1';
const NA_MAX_DOC_BYTES = 700 * 1024;

// Set when a mother signs in: then everything is saved to the database.
let naPatientUser = null;

// The page as it was first loaded, so a mother's own record never mixes with changes
// made on the demo pages in this browser.
const NA_ORIGINAL_HTML = {};
['#page-dashboard .vitals-grid', '#appointments-upcoming .appointments-list'].forEach(selector => {
  const el = document.querySelector(selector);
  if (el) NA_ORIGINAL_HTML[selector] = el.innerHTML;
});

const NA_PROFILE_COLUMNS = {
  'Full name': 'full_name', 'Date of birth': 'date_of_birth', 'Phone': 'phone', 'Email': 'email',
  'Street address': 'street_address', 'City / postcode': 'city_postcode', 'Occupation': 'occupation',
  'Marital status': 'marital_status', 'Preferred language': 'preferred_language',
  'Blood type': 'blood_type', 'Height': 'height', 'Pre-pregnancy weight': 'pre_pregnancy_weight',
  'Expected due date': 'expected_due_date',
  'Contact name': 'emergency_contact_name', 'Relationship': 'emergency_contact_relationship',
  'Contact phone': 'emergency_contact_phone', 'Provider': 'insurance_provider',
  'Policy number': 'insurance_policy_number', 'Coverage': 'insurance_coverage',
};

async function naApi(method, path, body) {
  const response = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Couldn't save. Check that the server is running.");
  return data;
}

function naFormatServerTime(value) {
  if (!value) return '';
  const date = new Date(value.replace(' ', 'T') + 'Z');
  return Number.isNaN(date.getTime()) ? value
    : date.toLocaleString(undefined, { day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit' });
}

function naReadingFromServer(row) {
  const blank = value => (value === null || value === undefined ? '' : value);
  return {
    systolic: row.systolic, diastolic: row.diastolic, weight: blank(row.weight_kg),
    fetalHeartRate: blank(row.fetal_heart_rate), glucose: blank(row.glucose_mmol),
    note: row.note, when: naFormatServerTime(row.recorded_at),
  };
}

// ── Saved state ──────────────────────────────────────────────────────────────

function naLoad() {
  try {
    return JSON.parse(localStorage.getItem(NA_STORE_KEY)) || {};
  } catch (error) {
    return {};
  }
}

function naSave(patch) {
  const state = Object.assign(naLoad(), patch);
  try {
    localStorage.setItem(NA_STORE_KEY, JSON.stringify(state));
    return true;
  } catch (error) {
    return false; // storage full (large documents)
  }
}

function naEl(tag, props, children) {
  const el = Object.assign(document.createElement(tag), props || {});
  (children || []).forEach(child => el.append(child));
  return el;
}

function naToastIdFor(el) {
  const page = el && el.closest('.page');
  const toast = page && page.querySelector('.app-toast');
  return toast ? toast.id : 'patientToast';
}

function naNow() {
  return new Date().toLocaleString(undefined, { day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit' });
}

// ── Form dialog ──────────────────────────────────────────────────────────────
// fields: [{ name, label, type, value, options, required, full, min, max, step, placeholder }]

function naFormDialog({ eyebrow, title, intro, fields, submitLabel, onSubmit }) {
  const dialog = naEl('dialog', { className: 'na-dialog' });
  const form = naEl('form', { className: 'na-form', method: 'dialog', noValidate: false });
  const heading = naEl('div', { className: 'na-dialog-head' }, [
    naEl('div', {}, [
      naEl('p', { className: 'na-dialog-eyebrow', textContent: eyebrow || '' }),
      naEl('h2', { textContent: title }),
    ]),
    naEl('button', { type: 'button', className: 'na-dialog-close', ariaLabel: 'Close', innerHTML: '<i class="fa-solid fa-xmark"></i>', onclick: () => dialog.close() }),
  ]);
  form.append(heading);
  if (intro) form.append(naEl('p', { className: 'na-dialog-intro', textContent: intro }));

  const grid = naEl('div', { className: 'na-form-grid' });
  fields.forEach(field => {
    let input;
    if (field.type === 'select') {
      input = naEl('select', {}, field.options.map(option => naEl('option', { value: option, textContent: option })));
    } else if (field.type === 'textarea') {
      input = naEl('textarea', { rows: field.rows || 4 });
    } else {
      input = naEl('input', { type: field.type || 'text' });
      ['min', 'max', 'step'].forEach(key => { if (field[key] !== undefined) input[key] = field[key]; });
    }
    input.name = field.name;
    input.required = !!field.required;
    if (field.placeholder) input.placeholder = field.placeholder;
    if (field.value !== undefined && field.value !== null) input.value = field.value;
    if (field.readOnly) input.readOnly = true;
    grid.append(naEl('label', { className: 'na-field' + (field.full ? ' full' : '') }, [document.createTextNode(field.label), input]));
  });
  form.append(grid);

  const error = naEl('p', { className: 'na-form-error', role: 'alert' });
  form.append(error);
  form.append(naEl('div', { className: 'na-form-actions' }, [
    naEl('button', { type: 'button', className: 'patient-button patient-button-light', textContent: 'Cancel', onclick: () => dialog.close() }),
    naEl('button', { type: 'submit', className: 'patient-button patient-button-primary', textContent: submitLabel || 'Save' }),
  ]));

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    const values = Object.fromEntries(new FormData(form).entries());
    error.textContent = '';
    try {
      const message = await onSubmit(values);
      if (typeof message === 'string' && message) {
        error.textContent = message; // validation message: keep the dialog open
        return;
      }
      dialog.close();
    } catch (problem) {
      error.textContent = problem.message || 'Something went wrong.';
    }
  });

  dialog.append(form);
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  const first = form.querySelector('input:not([readonly]), select, textarea');
  if (first) first.focus();
  return dialog;
}

// ── Notifications ────────────────────────────────────────────────────────────

const NA_BASE_NOTIFICATIONS = [
  { id: 'lab', title: 'Lab result available', text: 'Glucose tolerance test · Normal', when: '22 Oct 2026' },
  { id: 'appt', title: 'Appointment confirmed', text: '28-week prenatal check with Dr. Okafor', when: '20 Oct 2026' },
];

function naNotifications() {
  return (naLoad().notifications || []).concat(NA_BASE_NOTIFICATIONS);
}

function naAddNotification(title, text) {
  const state = naLoad();
  const list = state.notifications || [];
  list.unshift({ id: 'n' + Date.now(), title, text, when: naNow() });
  const read = (state.readNotifications || []).filter(id => id !== list[0].id);
  naSave({ notifications: list.slice(0, 20), readNotifications: read });
  naRenderBadges();
}

function naUnreadCount() {
  const read = new Set(naLoad().readNotifications || []);
  return naNotifications().filter(item => !read.has(item.id)).length;
}

function naRenderBadges() {
  const count = naUnreadCount();
  document.querySelectorAll('.patient-notification > span').forEach(badge => {
    badge.textContent = count;
    badge.hidden = count === 0;
  });
}

function toggleNotifications(button) {
  const existing = document.querySelector('.na-notify-panel');
  if (existing) {
    const sameButton = existing._button === button;
    existing.remove();
    if (sameButton) return;
  }
  const read = new Set(naLoad().readNotifications || []);
  const items = naNotifications();
  const panel = naEl('div', { className: 'na-notify-panel', role: 'dialog', ariaLabel: 'Notifications' });
  panel._button = button;
  panel.append(naEl('div', { className: 'na-notify-head' }, [
    naEl('strong', { textContent: 'Notifications' }),
    naEl('button', { type: 'button', textContent: 'Clear all', onclick: () => { naSave({ notifications: [], readNotifications: NA_BASE_NOTIFICATIONS.map(n => n.id) }); panel.remove(); naRenderBadges(); } }),
  ]));
  if (!items.length) {
    panel.append(naEl('p', { className: 'na-notify-empty', textContent: 'You are all caught up.' }));
  }
  items.forEach(item => {
    panel.append(naEl('div', { className: 'na-notify-item' + (read.has(item.id) ? '' : ' is-unread') }, [
      naEl('strong', { textContent: item.title }),
      naEl('p', { textContent: item.text }),
      naEl('small', { textContent: item.when }),
    ]));
  });
  const rect = button.getBoundingClientRect();
  panel.style.top = (rect.bottom + window.scrollY + 8) + 'px';
  panel.style.right = Math.max(12, document.documentElement.clientWidth - rect.right) + 'px';
  document.body.append(panel);
  // Opening the list marks everything in it as read.
  naSave({ readNotifications: items.map(item => item.id) });
  naRenderBadges();
}

document.addEventListener('click', event => {
  const panel = document.querySelector('.na-notify-panel');
  if (panel && !panel.contains(event.target) && !event.target.closest('.patient-notification, .notif-btn')) panel.remove();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') document.querySelector('.na-notify-panel')?.remove();
});

// ── Vital signs ──────────────────────────────────────────────────────────────

function naBpStatus(sys, dia) {
  if (sys >= 140 || dia >= 90) return 'High — tell your care team today';
  if (sys < 90 || dia < 60) return 'Low — tell your care team if you feel faint';
  return 'Normal';
}

function naApplyReading(reading) {
  const cards = document.querySelectorAll('#page-dashboard .vital-card');
  const set = (index, value, unit, note) => {
    const card = cards[index];
    if (!card || value === '' || value === undefined) return;
    card.querySelector('strong').replaceChildren(document.createTextNode(value + ' '), naEl('small', { textContent: unit }));
    card.querySelector('p').textContent = note;
  };
  set(0, `${reading.systolic}/${reading.diastolic}`, 'mmHg', naBpStatus(+reading.systolic, +reading.diastolic));
  set(1, reading.weight, 'kg', 'Logged ' + reading.when);
  set(2, reading.fetalHeartRate, 'bpm', 'Logged ' + reading.when);
  set(3, reading.glucose, 'mmol/L', 'Logged ' + reading.when);
}

function naAddActivity(title, text, when) {
  const list = document.querySelector('#page-dashboard .patient-activity-list');
  if (!list) return;
  list.prepend(naEl('li', { className: 'na-new' }, [
    naEl('strong', { textContent: title }),
    naEl('p', { textContent: text }),
    naEl('small', { textContent: when }),
  ]));
}

function openLogReading() {
  naFormDialog({
    eyebrow: 'VITAL SIGNS',
    title: 'Log a reading',
    intro: 'Enter what you measured at home. Leave a box empty if you did not measure it.',
    fields: [
      { name: 'systolic', label: 'Blood pressure — top number', type: 'number', min: 60, max: 250, required: true, placeholder: '114' },
      { name: 'diastolic', label: 'Blood pressure — bottom number', type: 'number', min: 30, max: 160, required: true, placeholder: '71' },
      { name: 'weight', label: 'Weight (kg)', type: 'number', min: 30, max: 250, step: '0.1', placeholder: '66.4' },
      { name: 'fetalHeartRate', label: 'Baby heart rate (bpm)', type: 'number', min: 60, max: 220, placeholder: 'Optional' },
      { name: 'glucose', label: 'Blood glucose (mmol/L)', type: 'number', min: 1, max: 35, step: '0.1', placeholder: 'Optional' },
      { name: 'note', label: 'Note', type: 'textarea', rows: 2, full: true, placeholder: 'How are you feeling? (optional)' },
    ],
    submitLabel: 'Save reading',
    onSubmit: async values => {
      let reading;
      if (naPatientUser) {
        reading = naReadingFromServer((await naApi('POST', '/api/my-record/readings', values)).reading);
      } else {
        reading = Object.assign(values, { when: naNow() });
        const readings = naLoad().readings || [];
        readings.unshift(reading);
        naSave({ readings: readings.slice(0, 50) });
      }
      naApplyReading(reading);
      const status = naBpStatus(+reading.systolic, +reading.diastolic);
      naAddActivity('Blood pressure recorded', `${reading.systolic}/${reading.diastolic} mmHg · ${status}`, reading.when);
      naAddNotification('Reading saved', `${reading.systolic}/${reading.diastolic} mmHg · ${status}`);
      showToast(status === 'Normal' ? 'Reading saved.' : 'Reading saved. ' + status + '.', 'patientToast');
    },
  });
}

// ── Profile ──────────────────────────────────────────────────────────────────

function naProfileFields() {
  return [...document.querySelectorAll('#profile-info .patient-profile-field')].map(field => ({
    label: field.querySelector('label').textContent.trim(),
    valueEl: field.querySelector('div'),
    full: field.classList.contains('full'),
  }));
}

function naApplyProfile(saved) {
  if (!saved) return;
  naProfileFields().forEach(field => {
    if (saved[field.label] !== undefined) field.valueEl.textContent = saved[field.label] || '—';
  });
  const name = saved['Full name'];
  if (name) {
    const first = name.split(/\s+/)[0];
    const parts = name.split(/\s+/).filter(Boolean);
    const initials = (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
    document.querySelectorAll('.patient-user-info strong').forEach(el => { el.textContent = first; });
    document.querySelectorAll('.patient-user-avatar, .patient-profile-avatar').forEach(el => { el.textContent = initials; });
    const identity = document.querySelector('.patient-profile-identity strong');
    if (identity) identity.textContent = name;
    const greeting = document.querySelector('#page-dashboard .patient-welcome h1');
    if (greeting) greeting.textContent = greeting.textContent.replace(/,\s*[^.]+\./, ', ' + first + '.');
  }
}

function openEditProfile() {
  const fields = naProfileFields();
  naFormDialog({
    eyebrow: 'MY PROFILE',
    title: 'Edit profile',
    intro: 'Update how your care team reaches you.',
    fields: fields.map((field, index) => ({
      name: 'f' + index,
      label: field.label,
      value: field.valueEl.textContent.trim() === '—' ? '' : field.valueEl.textContent.trim(),
      full: field.full,
      required: field.label === 'Full name',
      type: /email/i.test(field.label) ? 'email' : /phone/i.test(field.label) ? 'tel' : 'text',
    })),
    submitLabel: 'Save changes',
    onSubmit: async values => {
      const saved = {};
      fields.forEach((field, index) => { saved[field.label] = String(values['f' + index] || '').trim(); });
      if (naPatientUser) {
        const body = {};
        Object.entries(saved).forEach(([label, value]) => { if (NA_PROFILE_COLUMNS[label]) body[NA_PROFILE_COLUMNS[label]] = value; });
        await naApi('PATCH', '/api/my-record/profile', body);
      } else {
        naSave({ profile: saved });
      }
      naApplyProfile(saved);
      showToast('Profile saved.', 'profileToast');
    },
  });
}

// ── Documents ────────────────────────────────────────────────────────────────

function naFormatBytes(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + ' KB';
  return (bytes / 1024 / 1024).toFixed(1) + ' MB';
}

function naRenderDocuments() {
  const panel = document.getElementById('documents-info');
  if (!panel) return;
  const docs = naPatientUser ? (naPatientUser.documents || []) : (naLoad().documents || []);
  const input = naEl('input', { type: 'file', id: 'naDocInput', hidden: true, accept: '.pdf,.jpg,.jpeg,.png,.doc,.docx,.txt' });
  input.addEventListener('change', () => { naUploadDocuments(input.files); input.value = ''; });
  const list = naEl('ul', { className: 'na-doc-list' });
  if (!docs.length) {
    list.append(naEl('li', { className: 'na-doc-empty', textContent: 'No documents yet. Add scans, lab results or referral letters.' }));
  }
  docs.forEach((doc, index) => {
    const name = doc.file_name || doc.name;
    const size = doc.size_bytes || doc.size;
    const when = doc.uploaded_at ? naFormatServerTime(doc.uploaded_at) : doc.when;
    const download = doc.id
      ? naEl('button', { type: 'button', className: 'na-doc-action', textContent: 'Download', onclick: () => naDownloadDocument(doc) })
      : naEl('a', { className: 'na-doc-action', href: doc.data, download: name, textContent: 'Download' });
    list.append(naEl('li', {}, [
      naEl('i', { className: 'fa-regular fa-file-lines', ariaHidden: 'true' }),
      naEl('div', {}, [naEl('strong', { textContent: name }), naEl('small', { textContent: `${naFormatBytes(size)} · added ${when}` })]),
      download,
      naEl('button', { type: 'button', className: 'na-doc-action is-danger', textContent: 'Remove', onclick: () => naRemoveDocument(index) }),
    ]));
  });
  panel.replaceChildren(naEl('section', { className: 'profile-section-card na-docs' }, [
    naEl('div', { className: 'na-docs-head' }, [
      naEl('div', {}, [
        naEl('h4', { className: 'profile-section-title', textContent: 'Documents' }),
        naEl('p', { className: 'profile-section-sub', textContent: naPatientUser
          ? 'PDF, image, Word or text files up to 700 KB, saved to your record.'
          : 'Files up to 700 KB, kept on this device.' }),
      ]),
      naEl('button', { type: 'button', className: 'patient-button patient-button-primary', innerHTML: '<i class="fa-solid fa-upload"></i> Upload', onclick: () => input.click() }),
    ]),
    input,
    list,
  ]));
}

function naReadFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

async function naUploadDocuments(files) {
  if (naPatientUser) {
    for (const file of files) {
      if (file.size > NA_MAX_DOC_BYTES) {
        showToast(`${file.name} is larger than 700 KB.`, 'profileToast');
        continue;
      }
      const dataUrl = await naReadFile(file);
      try {
        const { document: saved } = await naApi('POST', '/api/my-record/documents', {
          fileName: file.name, contentType: file.type || 'application/octet-stream', data: dataUrl.split(',')[1] || '',
        });
        naPatientUser.documents.unshift(saved);
        showToast('Document saved to your record.', 'profileToast');
      } catch (error) {
        showToast(error.message, 'profileToast');
      }
    }
    naRenderDocuments();
    return;
  }
  const docs = naLoad().documents || [];
  for (const file of files) {
    if (file.size > NA_MAX_DOC_BYTES) {
      showToast(`${file.name} is larger than 700 KB.`, 'profileToast');
      continue;
    }
    docs.unshift({ name: file.name, size: file.size, when: naNow(), data: await naReadFile(file) });
  }
  if (!naSave({ documents: docs })) {
    showToast('Not enough space on this device. Remove a document first.', 'profileToast');
    return;
  }
  naRenderDocuments();
  showToast('Document added.', 'profileToast');
}

async function naDownloadDocument(doc) {
  try {
    const { document: full } = await naApi('GET', '/api/my-record/documents/' + doc.id);
    const link = naEl('a', { href: `data:${full.content_type};base64,${full.data}`, download: full.file_name });
    document.body.append(link);
    link.click();
    link.remove();
  } catch (error) {
    showToast(error.message, 'profileToast');
  }
}

async function naRemoveDocument(index) {
  if (naPatientUser) {
    const doc = naPatientUser.documents[index];
    if (!doc || !window.confirm(`Remove ${doc.file_name}?`)) return;
    try {
      await naApi('DELETE', '/api/my-record/documents/' + doc.id);
      naPatientUser.documents.splice(index, 1);
      naRenderDocuments();
      showToast('Document removed.', 'profileToast');
    } catch (error) {
      showToast(error.message, 'profileToast');
    }
    return;
  }
  const docs = naLoad().documents || [];
  const [removed] = docs.splice(index, 1);
  if (!removed || !window.confirm(`Remove ${removed.name}?`)) return;
  naSave({ documents: docs });
  naRenderDocuments();
  showToast('Document removed.', 'profileToast');
}

// ── Checklists (care plan, visit preparation, postpartum) ────────────────────

const NA_CHECKLIST_SELECTOR = [
  '#page-dashboard .care-plan-list input[type="checkbox"]',
  '#page-appointments .appointment-checklist input[type="checkbox"]',
  '#page-postpartum .postpartum-task-list input[type="checkbox"]',
  '#page-postpartum .postpartum-checklist-card input[type="checkbox"]',
  '#postpartum-info .postpartum-list input[type="checkbox"]',
].join(',');

function naUpdateCarePlanCount() {
  const boxes = [...document.querySelectorAll('#page-dashboard .care-plan-list input[type="checkbox"]')];
  const done = boxes.filter(box => box.checked).length;
  boxes.forEach(box => box.closest('li').classList.toggle('is-complete', box.checked));
  const count = document.querySelector('#page-dashboard .care-plan-count');
  if (count) count.textContent = done;
  const sub = document.querySelector('#page-dashboard .care-plan-panel .patient-panel-heading p');
  if (sub) sub.textContent = `${done} of ${boxes.length} complete`;
}

function naChecklistItem(box) {
  const checklist = box.closest('.care-plan-list') ? 'care_plan'
    : box.closest('.appointment-checklist') ? 'visit_preparation' : 'postpartum';
  const label = box.closest('label');
  const small = label.querySelector('small');
  let item = label.textContent;
  if (small) item = item.replace(small.textContent, '');
  return { checklist, item: item.replace(/\s+/g, ' ').trim() };
}

function naApplyServerChecklists(rows) {
  const ticked = new Map(rows.map(row => [row.checklist + '|' + row.item, !!row.checked]));
  document.querySelectorAll(NA_CHECKLIST_SELECTOR).forEach(box => {
    const { checklist, item } = naChecklistItem(box);
    box.checked = ticked.get(checklist + '|' + item) || false;
  });
  naUpdateCarePlanCount();
  if (typeof updatePostpartumProgress === 'function' && document.getElementById('postpartumCompletedCount')) {
    updatePostpartumProgress();
  }
}

function naInitChecklists() {
  const boxes = [...document.querySelectorAll(NA_CHECKLIST_SELECTOR)];
  const saved = naLoad().checklists || {};
  boxes.forEach((box, index) => {
    const key = 'c' + index;
    if (saved[key] !== undefined) box.checked = saved[key];
    box.addEventListener('change', () => {
      naUpdateCarePlanCount();
      if (naPatientUser) {
        naApi('PATCH', '/api/my-record/checklist', { ...naChecklistItem(box), checked: box.checked })
          .catch(error => showToast(error.message, naToastIdFor(box)));
        return;
      }
      const state = naLoad().checklists || {};
      state[key] = box.checked;
      naSave({ checklists: state });
    });
  });
  naUpdateCarePlanCount();
  if (typeof updatePostpartumProgress === 'function' && document.getElementById('postpartumCompletedCount')) {
    updatePostpartumProgress();
  }
  document.querySelectorAll('.prototype-inline-note').forEach(note => {
    if (/not saved yet|saved on this device/i.test(note.textContent)) note.dataset.naChecklistNote = '1';
  });
  naUpdateChecklistNotes();
}

function naUpdateChecklistNotes() {
  document.querySelectorAll('[data-na-checklist-note]').forEach(note => {
    note.textContent = naPatientUser ? 'Your ticks are saved to your record.' : 'Your ticks are saved on this device.';
  });
}

// ── Appointments ─────────────────────────────────────────────────────────────

function requestAppointment() {
  showPage('dashboard');
  if (typeof openBookingCard === 'function') openBookingCard();
}

function naAppointmentCards() {
  return [...document.querySelectorAll('#appointments-upcoming .appointment-card')];
}

function naApplyAppointment(card, change) {
  const status = card.querySelector('.appointment-status');
  const [dateSpan, timeSpan] = card.querySelectorAll('.appointment-datetime > span');
  if (change.cancelled) {
    card.classList.add('is-cancelled');
    status.textContent = 'Cancelled';
    status.className = 'appointment-status appointment-status-cancelled';
    card.querySelectorAll('.appointment-action').forEach(button => button.remove());
    return;
  }
  if (change.date) {
    const date = new Date(change.date + 'T00:00');
    dateSpan.replaceChildren(naEl('i', { className: 'fa-regular fa-calendar' }), document.createTextNode(' ' + date.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' })));
    const [h, m] = change.time.split(':').map(Number);
    const label = new Date(2000, 0, 1, h, m).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    timeSpan.replaceChildren(naEl('i', { className: 'fa-regular fa-clock' }), document.createTextNode(' ' + label));
    status.textContent = 'Reschedule requested';
    status.className = 'appointment-status appointment-status-pending';
  }
}

function naSaveAppointment(index, change) {
  if (naPatientUser) {
    const card = naAppointmentCards()[index];
    return naApi('POST', '/api/my-record/appointment-requests', {
      appointment: card.querySelector('h2').textContent.trim(),
      request: change.cancelled ? 'cancel' : 'reschedule',
      newDate: change.date || '', newTime: change.time || '', reason: change.reason || '',
    });
  }
  const state = naLoad().appointments || {};
  state[index] = Object.assign(state[index] || {}, change);
  naSave({ appointments: state });
}

function rescheduleAppointment(button) {
  const card = button.closest('.appointment-card');
  const index = naAppointmentCards().indexOf(card);
  const title = card.querySelector('h2').textContent;
  const today = new Date().toISOString().slice(0, 10);
  naFormDialog({
    eyebrow: 'RESCHEDULE',
    title,
    intro: 'Choose a new day and time. The clinic confirms the change.',
    fields: [
      { name: 'date', label: 'New date', type: 'date', min: today, required: true },
      { name: 'time', label: 'New time', type: 'time', min: '08:00', max: '17:00', required: true },
      { name: 'reason', label: 'Reason (optional)', type: 'textarea', rows: 2, full: true },
    ],
    submitLabel: 'Request change',
    onSubmit: async values => {
      const day = new Date(values.date + 'T00:00').getDay();
      if (day === 0 || day === 6) return 'The clinic is open on weekdays. Choose a weekday.';
      const change = { date: values.date, time: values.time, reason: values.reason, cancelled: false };
      await naSaveAppointment(index, change);
      naApplyAppointment(card, change);
      naAddNotification('Reschedule requested', `${title} · waiting for the clinic to confirm`);
      showToast('Reschedule requested. The clinic will confirm the new time.', 'appointmentsToast');
    },
  });
}

async function cancelAppointment(button) {
  const card = button.closest('.appointment-card');
  const index = naAppointmentCards().indexOf(card);
  const title = card.querySelector('h2').textContent;
  if (!window.confirm(`Cancel "${title}"?`)) return;
  try {
    await naSaveAppointment(index, { cancelled: true });
  } catch (error) {
    showToast(error.message, 'appointmentsToast');
    return;
  }
  naApplyAppointment(card, { cancelled: true });
  naAddNotification('Appointment cancelled', title);
  showToast('Appointment cancelled.', 'appointmentsToast');
}

// ── Care team: alerts and bookmarks ──────────────────────────────────────────

function naApplyAcknowledged() {
  const button = document.querySelector('.pov-acknowledge-btn');
  if (!button) return;
  const card = button.closest('section');
  card.querySelectorAll('.pov-alert-item').forEach(item => item.classList.add('is-acknowledged'));
  button.disabled = true;
  button.replaceChildren(naEl('i', { className: 'fa-solid fa-check-double' }), document.createTextNode(' Acknowledged'));
}

function acknowledgeAlerts(button) {
  const when = naNow();
  naSave({ alertsAcknowledged: when });
  naApplyAcknowledged();
  showToast('All alerts acknowledged.', naToastIdFor(button));
}

function naApplyBookmark(button, on) {
  button.classList.toggle('is-bookmarked', on);
  button.setAttribute('aria-pressed', String(on));
  const icon = button.querySelector('i');
  if (icon) icon.className = (on ? 'fa-solid' : 'fa-regular') + ' fa-bookmark';
}

function toggleBookmark(button) {
  const card = button.closest('[data-patient-id]');
  const id = card ? card.dataset.patientId : button.getAttribute('aria-label');
  const marks = naLoad().bookmarks || {};
  marks[id] = !marks[id];
  naSave({ bookmarks: marks });
  naApplyBookmark(button, marks[id]);
  const name = card ? card.querySelector('.cl2-name').textContent : 'Patient';
  showToast(marks[id] ? `${name} bookmarked.` : `Bookmark removed from ${name}.`, naToastIdFor(button));
}

// ── Postpartum: share ────────────────────────────────────────────────────────

function naCareSummary() {
  const lines = ['NURTURA postpartum care plan', ''];
  document.querySelectorAll('#page-postpartum .postpartum-plan-summary > div').forEach(item => {
    lines.push(`${item.querySelector('span').textContent}: ${item.querySelector('strong').textContent}`);
  });
  lines.push('', 'Checklist:');
  document.querySelectorAll('#page-postpartum .postpartum-checklist-card li').forEach(item => {
    const box = item.querySelector('input');
    lines.push(`${box && box.checked ? '[x]' : '[ ]'} ${item.textContent.replace(/\s+/g, ' ').trim()}`);
  });
  return lines.join('\n');
}

function shareCarePlan(button) {
  const summary = naCareSummary();
  const toastId = naToastIdFor(button);
  naFormDialog({
    eyebrow: 'SHARE',
    title: 'Share with your care team',
    intro: 'Copy this summary into a message to your midwife, or send it by email.',
    fields: [{ name: 'summary', label: 'Summary', type: 'textarea', rows: 10, full: true, value: summary }],
    submitLabel: 'Copy summary',
    onSubmit: async values => {
      try {
        await navigator.clipboard.writeText(values.summary);
        showToast('Summary copied. Paste it into a message to your care team.', toastId);
      } catch (error) {
        window.location.href = 'mailto:?subject=' + encodeURIComponent('My postpartum care plan') + '&body=' + encodeURIComponent(values.summary);
      }
    },
  });
  const actions = document.querySelector('.na-dialog:last-of-type .na-form-actions');
  if (actions) {
    actions.prepend(naEl('a', {
      className: 'patient-button patient-button-light',
      textContent: 'Send by email',
      href: 'mailto:?subject=' + encodeURIComponent('My postpartum care plan') + '&body=' + encodeURIComponent(summary),
    }));
  }
}

// ── Landing page contact form ────────────────────────────────────────────────

async function sendContactMessage(event) {
  event.preventDefault();
  const form = event.target;
  const status = document.getElementById('contactFormStatus');
  const submit = form.querySelector('[type="submit"]');
  const body = Object.fromEntries(new FormData(form).entries());
  submit.disabled = true;
  status.classList.remove('is-error');
  status.textContent = 'Sending…';
  try {
    const response = await fetch('/api/contact', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not send your message.');
    form.reset();
    status.textContent = 'Thank you. Your message was sent — the clinic team will reply by email.';
  } catch (error) {
    status.classList.add('is-error');
    status.textContent = error.message === 'Failed to fetch'
      ? "Couldn't reach the server. Please try again in a moment."
      : error.message;
  } finally {
    submit.disabled = false;
  }
}

// ── Admin: messages from the contact form ────────────────────────────────────

async function naFetchContactMessages() {
  const response = await fetch('/api/contact', { cache: 'no-store' });
  if (!response.ok) throw new Error(response.status === 401 || response.status === 403
    ? 'Sign in as an administrator to see messages.' : 'Could not load messages.');
  return (await response.json()).messages;
}

async function naRefreshAdminCount() {
  const dot = document.getElementById('adminMessageCount');
  if (!dot) return;
  try {
    const messages = await naFetchContactMessages();
    const seen = naLoad().adminSeenMessage || 0;
    const unread = messages.filter(message => message.id > seen).length;
    dot.textContent = unread;
    dot.hidden = unread === 0;
  } catch (error) {
    dot.hidden = true;
  }
}

async function toggleAdminMessages(button) {
  const existing = document.querySelector('.na-notify-panel');
  if (existing) {
    const sameButton = existing._button === button;
    existing.remove();
    if (sameButton) return;
  }
  const panel = naEl('div', { className: 'na-notify-panel', role: 'dialog', ariaLabel: 'Contact form messages' });
  panel._button = button;
  panel.append(naEl('div', { className: 'na-notify-head' }, [naEl('strong', { textContent: 'Contact form messages' })]));
  const body = naEl('div', {}, [naEl('p', { className: 'na-notify-empty', textContent: 'Loading…' })]);
  panel.append(body);
  const rect = button.getBoundingClientRect();
  panel.style.top = (rect.bottom + window.scrollY + 8) + 'px';
  panel.style.right = Math.max(12, document.documentElement.clientWidth - rect.right) + 'px';
  document.body.append(panel);
  try {
    const messages = await naFetchContactMessages();
    const seen = naLoad().adminSeenMessage || 0;
    body.replaceChildren(...(messages.length ? messages.map(message => naEl('div', { className: 'na-notify-item' + (message.id > seen ? ' is-unread' : '') }, [
      naEl('strong', { textContent: message.name }),
      naEl('p', { textContent: message.body }),
      naEl('small', {}, [
        naEl('a', { href: 'mailto:' + encodeURIComponent(message.email).replace('%40', '@'), textContent: message.email }),
        document.createTextNode((message.phone ? ' · ' + message.phone : '') + ' · ' + message.created_at),
      ]),
    ])) : [naEl('p', { className: 'na-notify-empty', textContent: 'No messages yet.' })]));
    if (messages.length) naSave({ adminSeenMessage: messages[0].id });
    naRefreshAdminCount();
  } catch (error) {
    body.replaceChildren(naEl('p', { className: 'na-notify-empty', textContent: error.message }));
  }
}

// ── Signed-in mother: load her own record from the database ──────────────────

async function loadPatientRecord(user) {
  let record;
  try {
    record = await naApi('GET', '/api/my-record');
  } catch (error) {
    showToast("Couldn't load your record: " + error.message, 'patientToast');
    return;
  }
  naPatientUser = Object.assign({}, user, { documents: record.documents });
  Object.entries(NA_ORIGINAL_HTML).forEach(([selector, html]) => {
    const el = document.querySelector(selector);
    if (el) el.innerHTML = html;
  });

  // Profile: her own details replace the demo ones.
  const labels = {};
  Object.entries(NA_PROFILE_COLUMNS).forEach(([label, column]) => { labels[label] = record.profile[column] || ''; });
  naApplyProfile(labels);
  document.querySelectorAll('.patient-user-info small').forEach(el => { el.textContent = 'Patient'; });
  const idLine = document.querySelector('.patient-profile-identity small');
  if (idLine) idLine.textContent = user.email;

  // Readings: newest first on the cards, all of them in recent activity.
  document.querySelectorAll('#page-dashboard .patient-activity-list .na-new').forEach(item => item.remove());
  const readings = record.readings.map(naReadingFromServer);
  readings.slice().reverse().forEach(reading => {
    naAddActivity('Blood pressure recorded', `${reading.systolic}/${reading.diastolic} mmHg · ${naBpStatus(+reading.systolic, +reading.diastolic)}`, reading.when);
  });
  if (readings[0]) naApplyReading(readings[0]);

  naApplyServerChecklists(record.checklists);
  naUpdateChecklistNotes();

  // Visit changes: the latest request for each visit wins.
  const cards = naAppointmentCards();
  record.appointmentRequests.forEach(request => {
    const card = cards.find(c => c.querySelector('h2').textContent.trim() === request.appointment);
    if (card) naApplyAppointment(card, request.request === 'cancel'
      ? { cancelled: true }
      : { date: request.new_date, time: request.new_time });
  });

  naRenderDocuments();
}

// ── Start-up: put saved changes back on the page ─────────────────────────────

function initPatientActions() {
  const state = naLoad();
  naRenderBadges();
  (state.readings || []).slice().reverse().forEach(reading => {
    naAddActivity('Blood pressure recorded', `${reading.systolic}/${reading.diastolic} mmHg · ${naBpStatus(+reading.systolic, +reading.diastolic)}`, reading.when);
  });
  if (state.readings && state.readings[0]) naApplyReading(state.readings[0]);
  naApplyProfile(state.profile);
  naRenderDocuments();
  naInitChecklists();
  const cards = naAppointmentCards();
  Object.entries(state.appointments || {}).forEach(([index, change]) => {
    if (cards[index]) naApplyAppointment(cards[index], change);
  });
  if (state.alertsAcknowledged) naApplyAcknowledged();
  naRefreshAdminCount();
  window.setInterval(() => {
    if (document.getElementById('page-admin')?.classList.contains('active')) naRefreshAdminCount();
  }, 60000);
  const marks = state.bookmarks || {};
  document.querySelectorAll('.cl2-bookmark-btn').forEach(button => {
    const card = button.closest('[data-patient-id]');
    naApplyBookmark(button, !!(card && marks[card.dataset.patientId]));
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initPatientActions);
} else {
  initPatientActions();
}

Object.assign(window, {
  toggleNotifications, openLogReading, openEditProfile, requestAppointment,
  rescheduleAppointment, cancelAppointment, acknowledgeAlerts, toggleBookmark,
  shareCarePlan, sendContactMessage, toggleAdminMessages, loadPatientRecord,
});
