// The login token itself is in an httpOnly cookie that scripts cannot read.
// This only remembers that someone is signed in, and who, for display. The
// server verifies the session and the role on every request.
const KEY = "pulseiq_session";

export const SESSION_HEADERS = { "X-PulseIQ-Session": "cookie" };

export const sessionMarker = () => localStorage.getItem(KEY);

export const isSignedIn = () => Boolean(sessionMarker());

export function startSession({ token, email } = {}) {
  let claims = {};

  try {
    const payload = token.split(".")[1];
    const binary = atob(payload.replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    claims = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    // Only the name shown on screen is missing.
  }

  // Older versions kept the token itself here.
  localStorage.removeItem("token");
  localStorage.setItem(KEY, JSON.stringify({
    email: claims.email || email || null,
    role: claims.role || "owner",
    at: Date.now(),
  }));
}

export function endSession() {
  localStorage.removeItem("token");
  localStorage.removeItem(KEY);
}

export function signedIn() {
  try {
    const { email, role } = JSON.parse(sessionMarker());

    return { email: email || null, role: role || "owner" };
  } catch {
    return { email: null, role: null };
  }
}
