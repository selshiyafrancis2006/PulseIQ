// Display only. The server verifies the token and the role on every request.
export function signedIn() {
  try {
    const payload = localStorage.getItem("token").split(".")[1];
    const binary = atob(payload.replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    const { email, role } = JSON.parse(new TextDecoder().decode(bytes));

    return { email: email || null, role: role || "owner" };
  } catch {
    return { email: null, role: null };
  }
}
