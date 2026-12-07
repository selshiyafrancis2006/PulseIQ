import { apiFetch } from '../utils/apiFetch';
import { API_BASE_URL } from '../config/api';

const API = `${API_BASE_URL}/api/alert-rules`;
const PROCESS_API = `${API_BASE_URL}/api/alerts/process-rules`;

async function parseResponse(res) {
  const data = await res.json().catch(() => ({}));

  if (!res.ok) {
    throw new Error(data.error || 'Alert rule request failed');
  }

  return data;
}

export async function getAlertRules() {
  const res = await apiFetch(API);
  return parseResponse(res);
}

export async function createAlertRule(data) {
  const res = await apiFetch(API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data)
  });

  return parseResponse(res);
}

export async function updateAlertRule(id, data) {
  const res = await apiFetch(`${API}/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data)
  });

  return parseResponse(res);
}

export async function deleteAlertRule(id) {
  const res = await apiFetch(`${API}/${id}`, {
    method: 'DELETE'
  });

  return parseResponse(res);
}

// What a rule would have done over the last `hours` of real samples. Nothing
// is saved. `data` holds the rule's condition fields plus optional hours and
// chart_host_id.
export async function previewAlertRule(data) {
  const res = await apiFetch(`${API}/preview`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data)
  });

  return parseResponse(res);
}

export async function getProcessRules() {
  const res = await apiFetch(PROCESS_API);
  return parseResponse(res);
}

export async function createProcessRule(data) {
  const res = await apiFetch(PROCESS_API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data)
  });

  return parseResponse(res);
}

export async function updateProcessRule(id, data) {
  const res = await apiFetch(`${PROCESS_API}/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data)
  });

  return parseResponse(res);
}

export async function deleteProcessRule(id) {
  const res = await apiFetch(`${PROCESS_API}/${id}`, {
    method: 'DELETE'
  });

  return parseResponse(res);
}