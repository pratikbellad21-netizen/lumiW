import axios from 'axios';

const BACKEND_URL = (import.meta.env.VITE_API_URL || '').trim().replace(/\/+$/, '');

export const SOCKET_URL = BACKEND_URL || undefined;

export function mediaUrl(path) {
  if (!path) return path;
  if (/^https?:\/\//i.test(path)) return path;
  return BACKEND_URL ? `${BACKEND_URL}${path.startsWith('/') ? path : `/${path}`}` : path;
}

export const api = axios.create({
  baseURL: BACKEND_URL ? `${BACKEND_URL}/api` : '/api'
});

api.interceptors.request.use(c => {
  const t = localStorage.getItem('lw_token');
  if (t) c.headers.Authorization = `Bearer ${t}`;
  return c;
});
