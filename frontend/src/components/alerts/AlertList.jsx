import AlertCard from "./AlertCard";

export default function AlertList({
  alerts,
  onAcknowledge,
  acknowledgingIds = [],
  acknowledgementErrors = {},
  selectedAlertIds = [],
  onSelectAlert,
  onViewDetails,
}) {
  return (
    <div className="space-y-4">
      {alerts.map((alert) => (
        <AlertCard
          key={alert.id}
          alert={alert}
          onAcknowledge={onAcknowledge}
          isAcknowledging={acknowledgingIds.includes(alert.id)}
          acknowledgementError={acknowledgementErrors[alert.id]}
          selectable
          selected={selectedAlertIds.includes(alert.id)}
          onSelect={onSelectAlert}
          onViewDetails={onViewDetails}
        />
      ))}
    </div>
  );
}