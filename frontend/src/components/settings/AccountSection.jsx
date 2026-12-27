import { useNavigate } from "react-router-dom";
import SettingsBlock from "./SettingsBlock";
import { ChangePasswordForm, DeleteAccountForm } from "./PasswordForms";

// Display only. The server verifies the token on every request.
function signedInEmail() {
  try {
    const payload = localStorage.getItem("token").split(".")[1];
    const binary = atob(payload.replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));

    return JSON.parse(new TextDecoder().decode(bytes)).email || null;
  } catch {
    return null;
  }
}

export default function AccountSection() {
  const navigate = useNavigate();
  const email = signedInEmail();

  const signOut = () => {
    localStorage.removeItem("token");
    navigate("/login");
  };

  return (
    <SettingsBlock title="Account" description="Who is signed in on this browser.">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 break-all text-sm text-white">
          {email || "Email unavailable"}
        </p>

        <button
          type="button"
          onClick={signOut}
          className="rounded-lg bg-[#2a2a2a] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#333]"
        >
          Sign out
        </button>
      </div>

      <div className="mt-6 space-y-6 border-t border-[#2a2a2a] pt-6">
        <ChangePasswordForm />
        <DeleteAccountForm />
      </div>
    </SettingsBlock>
  );
}
