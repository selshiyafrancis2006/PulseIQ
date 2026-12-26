export default function ScopeOptions({ monitors, hosts }) {
  return (
    <>
      <option value="">Everything</option>
      {monitors.length > 0 && (
        <optgroup label="Monitors">
          {monitors.map((monitor) => (
            <option key={monitor.id} value={String(monitor.id)}>
              {monitor.name}
            </option>
          ))}
        </optgroup>
      )}
      {hosts.length > 0 && (
        <optgroup label="Hosts">
          {hosts.map((host) => (
            <option key={host.id} value={`host:${host.id}`}>
              {host.name}
            </option>
          ))}
        </optgroup>
      )}
    </>
  );
}
