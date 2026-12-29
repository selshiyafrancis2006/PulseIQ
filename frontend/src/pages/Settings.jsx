import { useState } from "react";

import AccountSection from "../components/settings/AccountSection";
import HistorySection from "../components/settings/HistorySection";
import PreferencesSection from "../components/settings/PreferencesSection";
import NotificationChannels from "../components/settings/NotificationChannels";
import ServerSections from "../components/settings/ServerSections";
import TeamSection from "../components/settings/TeamSection";

export default function Settings() {
  // Saving preferences redraws every time on the page in the new zone.
  const [version, setVersion] = useState(0);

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

      <TeamSection />

      {/* Its own heading is the section title. */}
      <NotificationChannels />

      <PreferencesSection onSaved={() => setVersion((value) => value + 1)} />

      <ServerSections />

      <HistorySection key={version} />
    </div>
  );
}
