import AlertCard from "./AlertCard";

export default function AlertList({
  alerts,
  onAcknowledge,
  acknowledgingIds = [],
  acknowledgementErrors = {},
  onUnacknowledge,
  unacknowledgingIds = [],
  unacknowledgementErrors = {},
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
          onUnacknowledge={onUnacknowledge}
          isUnacknowledging={unacknowledgingIds.includes(alert.id)}
          unacknowledgementError={unacknowledgementErrors[alert.id]}
          selectable
          selected={selectedAlertIds.includes(alert.id)}
          onSelect={onSelectAlert}
          onViewDetails={onViewDetails}
        />
      ))}
    </div>
  );
}