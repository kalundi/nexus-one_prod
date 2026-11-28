/* Nexus Driver Schedule — self-service availability requests.
 * A driver sees their own approved schedules and their own requests, and
 * can submit / edit / withdraw requests. Requests stay PENDING and never
 * affect availability until dispatch approves them in Admin.
 */
(function () {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const tok = () => sessionStorage.getItem('nexusAccessToken') || localStorage.getItem('nexusAccessToken');
  const headers = () => ({ authorization: `Bearer ${tok()}`, 'content-type': 'application/json' });
  const DAYS = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  let state = { today: '', minRegularDate: '', requests: [], editingId: null, armedWithdrawId: null };

  async function api(path, options = {}) {
    const r = await fetch(path, { headers: headers(), cache: 'no-store', ...options });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.error || 'Something went wrong. Please try again.');
    return body;
  }
  function timeLabel(time) {
    const [h, m] = String(time).slice(0, 5).split(':').map(Number);
    return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
  }
  function dateLabel(value) {
    if (!value) return '';
    const d = new Date(`${value}T12:00:00Z`);
    return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  }
  function patternText(weekdays, start, end, from, through) {
    const days = [...new Set(weekdays.map(Number))].sort((a, b) => a - b).map((d) => DAYS[d]).join(', ');
    return `<strong>${esc(timeLabel(start))} – ${esc(timeLabel(end))}</strong> · ${esc(days)}<br><span class="meta">From ${esc(dateLabel(from))}${through ? ` through ${esc(dateLabel(through))}` : ' · No end date'}</span>`;
  }
  function renderApproved(rows) {
    const grouped = new Map();
    for (const row of rows) {
      const key = [row.start_time, row.end_time, row.effective_start_date, row.effective_end_date, row.active].join('|');
      if (!grouped.has(key)) grouped.set(key, { ...row, days: [] });
      grouped.get(key).days.push(Number(row.weekday_iso));
    }
    const groups = [...grouped.values()];
    $('#approvedList').innerHTML = groups.length ? groups.map((g) => {
      const expired = g.effective_end_date && g.effective_end_date < state.today;
      const future = g.effective_start_date > state.today;
      const label = !g.active ? ['Inactive', 'muted'] : expired ? ['Ended', 'muted'] : future ? ['Upcoming', 'amber'] : ['Active', 'green'];
      return `<div class="rowItem">${patternText(g.days, g.start_time, g.end_time, g.effective_start_date, g.effective_end_date)}<div style="margin-top:8px"><span class="pill ${label[1]}">${label[0]}</span></div></div>`;
    }).join('') : '<p class="empty">You do not have an approved schedule yet. Submit your availability below and dispatch will review it.</p>';
  }
  function statusPill(r) {
    if (r.status === 'PENDING') return '<span class="pill amber">Pending review</span>';
    if (r.status === 'APPROVED') return '<span class="pill green">Approved</span>';
    if (r.status === 'DECLINED') return '<span class="pill red">Declined</span>';
    return '<span class="pill muted">Withdrawn</span>';
  }
  function renderRequests() {
    $('#requestList').innerHTML = state.requests.length ? state.requests.map((r) => `
      <div class="rowItem">
        ${patternText(r.weekdays, r.startTime, r.endTime, r.effectiveStartDate, r.effectiveEndDate)}
        <div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap">${statusPill(r)}${r.late ? '<span class="pill red">Late — under 2 weeks</span>' : ''}</div>
        ${r.notes ? `<p class="meta" style="margin:8px 0 0">Your note: ${esc(r.notes)}</p>` : ''}
        ${r.status === 'DECLINED' && r.decisionNote ? `<p class="meta" style="margin:8px 0 0">Dispatch note: ${esc(r.decisionNote)}</p>` : ''}
        ${r.status === 'PENDING' ? (state.armedWithdrawId === r.id
          ? `<div class="actions"><span>Withdraw this request?</span><button type="button" class="btn danger sm" data-confirm-withdraw="${esc(r.id)}">Yes, withdraw</button><button type="button" class="btn ghost sm" data-cancel-withdraw="1">Keep</button></div>`
          : `<div class="actions"><button type="button" class="btn ghost sm" data-edit-request="${esc(r.id)}">Edit</button><button type="button" class="btn danger sm" data-withdraw-request="${esc(r.id)}">Withdraw</button></div>`) : ''}
      </div>`).join('') : '<p class="empty">No requests yet.</p>';
  }
  async function load() {
    const data = await api('/api/driver/schedule-requests');
    state.today = data.today; state.minRegularDate = data.minRegularDate; state.requests = data.requests || []; state.armedWithdrawId = null;
    $('#ruleDates').textContent = `Today is ${dateLabel(data.today)}. For a regular (not late) request, pick a first day on or after ${dateLabel(data.minRegularDate)}.`;
    const from = $('#effectiveFrom');
    from.min = data.today;
    if (!state.editingId && (!from.value || from.value < data.today)) from.value = data.minRegularDate;
    renderApproved(data.approvedSchedules || []);
    renderRequests();
    updateLateWarning();
  }
  function updateLateWarning() {
    const from = $('#effectiveFrom').value, box = $('#lateWarning');
    if (from && state.minRegularDate && from < state.minRegularDate) {
      box.hidden = false;
      box.textContent = `This starts ${dateLabel(from)}, less than 2 weeks from today. You can still submit it, but it will be flagged LATE and dispatch decides whether it can be approved. For a regular request, choose ${dateLabel(state.minRegularDate)} or later.`;
    } else box.hidden = true;
  }
  function formMsg(text, kind) {
    const el = $('#formMsg');
    el.hidden = !text; el.className = `notice ${kind || 'info'}`; el.textContent = text || '';
  }
  function payload() {
    return {
      weekdays: $$('#weekdayGroup input:checked').map((el) => Number(el.value)),
      startTime: $('#startTime').value,
      endTime: $('#endTime').value,
      effectiveStartDate: $('#effectiveFrom').value,
      effectiveEndDate: $('#effectiveThrough').value,
      notes: $('#requestNotes').value.trim(),
    };
  }
  function fillForm(r) {
    $$('#weekdayGroup input').forEach((el) => { el.checked = r.weekdays.includes(Number(el.value)); });
    $('#startTime').value = r.startTime; $('#endTime').value = r.endTime;
    $('#effectiveFrom').value = r.effectiveStartDate; $('#effectiveThrough').value = r.effectiveEndDate || '';
    $('#requestNotes').value = r.notes || '';
    updateLateWarning();
  }
  function resetForm() {
    state.editingId = null;
    $('#formTitle').textContent = 'Submit availability';
    $('#submitBtn').textContent = 'Submit for approval';
    $('#editingBanner').hidden = true;
    $('#requestForm').reset();
    $('#startTime').value = '06:00'; $('#endTime').value = '15:00';
    if (state.minRegularDate) $('#effectiveFrom').value = state.minRegularDate;
    formMsg('');
    updateLateWarning();
  }
  $('#effectiveFrom').addEventListener('change', updateLateWarning);
  $('#cancelEditBtn').addEventListener('click', resetForm);
  $('#requestList').addEventListener('click', async (e) => {
    const edit = e.target.closest('[data-edit-request]');
    const withdraw = e.target.closest('[data-withdraw-request]');
    const confirmWithdraw = e.target.closest('[data-confirm-withdraw]');
    const cancelWithdraw = e.target.closest('[data-cancel-withdraw]');
    if (cancelWithdraw) { state.armedWithdrawId = null; renderRequests(); return; }
    if (withdraw) { state.armedWithdrawId = withdraw.dataset.withdrawRequest; renderRequests(); return; }
    if (confirmWithdraw) {
      const btn = confirmWithdraw;
      btn.disabled = true;
      try {
        await api(`/api/driver/schedule-requests/${encodeURIComponent(btn.dataset.confirmWithdraw)}`, { method: 'DELETE' });
        if (state.editingId === btn.dataset.confirmWithdraw) resetForm();
        state.armedWithdrawId = null;
        await load();
      } catch (err) { formMsg(err.message, 'err'); state.armedWithdrawId = null; renderRequests(); }
      return;
    }
    if (edit) {
      const r = state.requests.find((x) => x.id === edit.dataset.editRequest);
      if (!r) return;
      state.editingId = r.id; fillForm(r);
      $('#formTitle').textContent = 'Edit schedule request';
      $('#submitBtn').textContent = 'Save changes';
      $('#editingBanner').hidden = false;
      formMsg('');
      $('#requestForm').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });
  $('#requestForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = payload();
    if (!body.weekdays.length) { formMsg('Select at least one day you can drive.', 'err'); return; }
    if (!body.startTime || !body.endTime || body.endTime <= body.startTime) { formMsg('Choose a start time and an end time later on the same day.', 'err'); return; }
    if (!body.effectiveStartDate) { formMsg('Choose the first day this availability starts.', 'err'); return; }
    if (body.effectiveEndDate && body.effectiveEndDate < body.effectiveStartDate) { formMsg('The last day must be on or after the first day.', 'err'); return; }
    const btn = $('#submitBtn'); btn.disabled = true; btn.textContent = 'Submitting…';
    try {
      const data = state.editingId
        ? await api(`/api/driver/schedule-requests/${encodeURIComponent(state.editingId)}`, { method: 'PATCH', body: JSON.stringify(body) })
        : await api('/api/driver/schedule-requests', { method: 'POST', body: JSON.stringify(body) });
      resetForm();
      await load();
      formMsg(data.request?.late
        ? 'Submitted and flagged LATE (starts in under 2 weeks). Dispatch will review it.'
        : 'Submitted. Dispatch will review it — it becomes your schedule only after approval.', 'ok');
    } catch (err) { formMsg(err.message, 'err'); }
    finally { btn.disabled = false; btn.textContent = state.editingId ? 'Save changes' : 'Submit for approval'; }
  });
  load().catch((err) => {
    $('#approvedList').innerHTML = `<p class="empty">${esc(err.message)}</p>`;
    $('#requestList').innerHTML = '';
    formMsg(err.message, 'err');
  });
})();
