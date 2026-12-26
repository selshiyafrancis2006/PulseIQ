import { useCallback, useEffect, useState } from "react";
import api from "../services/api";
import usePolledResource from "./usePolledResource";

const EMPTY_SUMMARY = {
  total: 0,
  healthy: 0,
  degraded: 0,
  down: 0,
  no_data: 0,
  maintenance: 0,
};

export default function useServiceHealth(range = "24h") {
  const fetchServiceHealth = useCallback(async (signal) => {
    const { data } = await api.get("/service-health", {
      signal,
      params: { range },
    });

    if (!Array.isArray(data?.services) || !data.summary) {
      throw new Error("Unexpected response from the service health endpoint");
    }

    return data;
  }, [range]);

  const {
    data,
    error,
    loading,
    updatedAt,
    refetch,
  } = usePolledResource(fetchServiceHealth, {
    key: `service-health:${range}`,
    intervalMs: 30000,
  });

  // Keep the previous range on screen until the new one arrives.
  const [last, setLast] = useState({ data: null, range });

  useEffect(() => {
    if (data) setLast({ data, range });
  }, [data, range]);

  const shown = data ? { data, range } : last;

  return {
    services: shown.data?.services ?? [],
    summary: shown.data?.summary ?? EMPTY_SUMMARY,
    // The range of the data on screen, for timeline and uptime labels.
    shownRange: shown.data ? shown.range : range,
    loading,
    error,
    updatedAt,
    refresh: refetch,
  };
}
