import AccountSection from "../components/settings/AccountSection";
import NotificationChannels from "../components/settings/NotificationChannels";
import ServerSections from "../components/settings/ServerSections";

export default function Settings() {
  return (
    <div className="space-y-8 text-white">
      <div>
        <h1 className="text-3xl font-bold">Configuration</h1>

        <p className="mt-2 text-gray-400">
          Your account, where alerts are sent, and how this server keeps and
          shares data.
        </p>
      </div>

      <AccountSection />

      {/* Its own heading is the section title. */}
      <NotificationChannels />

      <ServerSections />
    </div>
  );
}
