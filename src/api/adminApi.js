import { request, toQuery } from './client.js';

export const adminApi = {
  dashboard: () => request('/admin/me/dashboard'),
  users: (params = {}) => request(`/admin/me/users${toQuery(params)}`),
  auditLogs: (params = {}) => request(`/admin/me/audit-logs${toQuery(params)}`),
  accessLogs: (params = {}) => request(`/admin/me/access-logs${toQuery(params)}`),
  system: () => request('/admin/me/system'),
  recordReliabilityCheck: (payload) => request('/admin/me/system/reliability-checks', {
    method: 'POST', body: JSON.stringify(payload),
  }),
  setPatientAccount: (id, active) => request(`/admin/me/patients/${id}/account`, { method: 'PATCH', body: JSON.stringify({ active }) }),
  setDoctorStatus: (id, isAvailable) =>
    request(`/admin/me/doctors/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ isAvailable }),
    }),
  deleteDoctor: (id, force = false) => request(`/admin/me/doctors/${id}${force ? '?force=true' : ''}`, { method: 'DELETE' }),
  createPharmacy: (payload) => request('/admin/me/pharmacies', { method: 'POST', body: JSON.stringify(payload) }),
  createDoctor: (payload) => request('/admin/me/doctors', {
    method: 'POST',
    body: JSON.stringify(payload),
  }),
  changeOwnPassword: (currentPassword, newPassword) => request('/auth/password/self-change', {
    method: 'POST',
    body: JSON.stringify({ currentPassword, newPassword }),
  }),
  me: () => request('/auth/me'),
  createDoctorLogin: (doctorId, phone) => request(`/admin/me/doctors/${doctorId}/account`, {
    method: 'POST',
    body: JSON.stringify({ phone }),
  }),
  resetPassword: (userId) => request(`/admin/me/users/${userId}/reset-password`, { method: 'POST' }),
  // Double validation des réinitialisations de comptes sensibles (médecin, admin, santé publique).
  resetRequests: () => request('/admin/me/reset-requests'),
  decideReset: (requestId, approve) => request(`/admin/me/reset-requests/${requestId}/${approve ? 'approve' : 'reject'}`, { method: 'POST' }),
  // Pharmacien ou gouverneur (les médecins passent par createDoctor).
  createAccount: (payload) => request('/admin/me/accounts', {
    method: 'POST',
    body: JSON.stringify(payload),
  }),
  setPharmacyStatus: (id, isOpen) =>
    request(`/admin/me/pharmacies/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ isOpen }),
    }),
};
