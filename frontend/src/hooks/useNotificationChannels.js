import { useCallback, useEffect, useState } from "react";
import api from "../services/api";

export function getErrorMessage(err, fallback) {
  return (
    err.response?.data?.message ||
    err.response?.data?.error ||
    fallback
  );
}

export default function useNotificationChannels() {
  const [channels, setChannels] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  // A new webhook secret, held only until it is dismissed.
  const [newSecret, setNewSecret] = useState(null);

  const fetchChannels = useCallback(async () => {
    try {
      const { data } = await api.get("/notification-channels");
      setChannels(data);
      setError("");
    } catch (err) {
      console.error("Failed to load notification channels:", err);
      setError("Unable to load notification channels.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchChannels();
  }, [fetchChannels]);

  // The secret is shown once and is not kept with the channel.
  const keepSecret = ({ signing_secret: secret, ...channel }) => {
    if (secret) setNewSecret({ name: channel.name, secret });
    return channel;
  };

  const createChannel = async ({ type, name, url, email }) => {
    const { data } = await api.post("/notification-channels", {
      type,
      name,
      url: url || null,
      email: email || null,
    });
    const channel = keepSecret(data);
    setChannels((prev) => [...prev, channel]);
    return channel;
  };

  const setChannelActive = async (id, isActive) => {
    const { data } = await api.patch(`/notification-channels/${id}`, {
      is_active: isActive,
    });
    setChannels((prev) => prev.map((c) => (c.id === id ? data : c)));
    return data;
  };

  const replace = (data) =>
    setChannels((prev) => prev.map((c) => (c.id === data.id ? data : c)));

  const updateChannel = async (id, changes) => {
    const { data } = await api.patch(`/notification-channels/${id}`, changes);
    replace(data);
    return data;
  };

  const verifyChannel = async (id, code) => {
    const { data } = await api.post(`/notification-channels/${id}/verify`, { code });
    replace(data);
  };

  const resendCode = async (id) => {
    await api.post(`/notification-channels/${id}/send-verification`);
  };

  const rotateSecret = async (id) => {
    const { data } = await api.post(`/notification-channels/${id}/signing-secret`);
    replace(keepSecret(data));
  };

  const deleteChannel = async (id) => {
    await api.delete(`/notification-channels/${id}`);
    setChannels((prev) => prev.filter((c) => c.id !== id));
  };

  // Resolves to { ok, message } instead of throwing, so the UI can show
  // the result inline next to the channel.
  const testChannel = async (id) => {
    try {
      await api.post(`/notification-channels/${id}/test`);
      await fetchChannels();
      return { ok: true, message: "Test notification sent" };
    } catch (err) {
      await fetchChannels();
      return {
        ok: false,
        message: getErrorMessage(err, "Test failed"),
      };
    }
  };

  return {
    channels,
    loading,
    error,
    createChannel,
    setChannelActive,
    deleteChannel,
    testChannel,
    updateChannel,
    verifyChannel,
    resendCode,
    rotateSecret,
    newSecret,
    dismissSecret: () => setNewSecret(null),
  };
}