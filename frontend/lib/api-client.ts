import axios from 'axios';
import { clearSession, getToken } from './auth';
import { demoAdapter } from './demo-api';

// NEXT_PUBLIC_DEMO_MODE=true runs the app against an in-browser demo backend
// (see lib/demo-api.ts), so it can be hosted as a static site with no API.
export const isDemoMode = process.env.NEXT_PUBLIC_DEMO_MODE === 'true';

export const apiClient = axios.create({
  baseURL: process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000',
  ...(isDemoMode ? { adapter: demoAdapter } : {}),
});

apiClient.interceptors.request.use((config) => {
  const token = getToken();
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

apiClient.interceptors.response.use(
  (response) => response,
  (error) => {
    if (
      error.response?.status === 401 &&
      typeof window !== 'undefined' &&
      window.location.pathname !== '/login'
    ) {
      clearSession();
      window.location.href = '/login';
    }
    return Promise.reject(error);
  },
);
