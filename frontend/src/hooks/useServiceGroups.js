import { useCallback } from "react";
import api from "../services/api";
import usePolledResource from "./usePolledResource";

export default function useServiceGroups() {
  const fetchGroups = useCallback(async (signal) => {
    const { data } = await api.get("/service-health/groups", { signal });

    if (!Array.isArray(data?.groups)) {
      throw new Error("Unexpected response from the service groups endpoint");
    }

    return data.groups;
  }, []);

  const { data, error, refetch } = usePolledResource(fetchGroups, {
    key: "service-groups",
    intervalMs: 30000,
  });

  return { groups: data, error, refresh: refetch };
}
