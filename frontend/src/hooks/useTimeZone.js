import { isSignedIn } from '../utils/session';
import { useEffect, useState } from "react";
import api from "../services/api";
import { getTimeZone, setTimeZone } from "../utils/dateTime";

// The saved zone follows the account to every browser. Until the server
// answers, the last known one is used.
export default function useTimeZone() {
  const [zone, setZone] = useState(getTimeZone);

  useEffect(() => {
    if (!isSignedIn()) return undefined;

    let cancelled = false;

    api
      .get("/account/preferences")
      .then(({ data }) => {
        if (cancelled || !data || !("timezone" in data)) return;

        setTimeZone(data.timezone);
        setZone(data.timezone || undefined);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, []);

  return zone;
}
