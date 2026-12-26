import { useCallback } from "react";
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

export default function useServiceHealth() {
  const fetchServiceHealth = useCallback(async (signal) => {
    const { data } = await api.get("/service-health", { signal });

    if (!Array.isArray(data?.services) || !data.summary) {
      throw new Error("Unexpected response from the service health endpoint");
    }

    return data;
  }, []);

  const {
    data,
    error,
    loading,
    updatedAt,
    refetch,
  } = usePolledResource(fetchServiceHealth, {
    key: "service-health",
    intervalMs: 30000,
  });

  return {
    services: data?.services ?? [],
    summary: data?.summary ?? EMPTY_SUMMARY,
    loading,
    error,
    updatedAt,
    refresh: refetch,
  };
}
