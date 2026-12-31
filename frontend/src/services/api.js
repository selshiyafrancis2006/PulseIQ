import axios from "axios";
import { API_BASE_URL } from "../config/api";
import { SESSION_HEADERS, endSession, sessionMarker } from "../utils/session";

const api = axios.create({
  baseURL: `${API_BASE_URL}/api`,
  headers: {
    "Content-Type": "application/json",
    ...SESSION_HEADERS,
  },
  withCredentials: true,
});

api.interceptors.request.use((config) => {
  config.sessionMarker = sessionMarker();
  return config;
});

// A 401 means this session is over: signed out elsewhere or account deleted.
// A late reply to a request made before signing in again is ignored.
api.interceptors.response.use(
  (response) => response,
  (error) => {
    const marker = sessionMarker();

    if (error.response?.status === 401 && marker && error.config?.sessionMarker === marker) {
      endSession();
      if (window.location.pathname !== "/login") window.location.assign("/login");
    }

    return Promise.reject(error);
  }
);

export default api;