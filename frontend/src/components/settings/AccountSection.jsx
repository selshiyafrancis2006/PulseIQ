import { useNavigate } from "react-router-dom";
import SettingsBlock from "./SettingsBlock";
import { ChangePasswordForm, DeleteAccountForm } from "./PasswordForms";
import TwoFactorSection from "./TwoFactorSection";
import api from "../../services/api";
import { signedIn, endSession } from "../../utils/session";

export default function AccountSection() {
  const navigate = useNavigate();
  const { email, role } = signedIn();

  const signOut = async () => {
    // Only the server can remove the cookie.
    try {
      await api.post("/auth/logout");
    } catch {
      // Still sign out here.
    }
    endSession();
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
        <TwoFactorSection />
        <DeleteAccountForm member={role !== "owner"} />
      </div>
    </SettingsBlock>
  );
}
