
export default function RecentAlerts({
  alerts,
}) {
  return (
    <>
      {/* RECENT ALERTS */}

      {alerts.length > 0 && (

        <div className="mb-8">

          <div className="flex items-center justify-between mb-4">

            <h2 className="
          text-2xl
          font-bold
          text-emerald-400
        ">
          Recent Alerts
            </h2>

          </div>

          <div className="
        bg-[#1a1a1a]
        border border-[#2a2a2a]
        rounded-xl
        overflow-hidden
      ">

            {alerts.slice(0, 5).map((alert, index) => {

              const severity = {
                label: alert.severity,
                color:
      alert.severity === "Critical"
        ? "text-red-400"
        : alert.severity === "Warning"
          ? "text-yellow-400"
          : alert.severity === "Normal"
            ? "text-emerald-400"
            : "text-gray-400"
              }

              return (

                <div
                  key={alert.id}
                  className={`
                flex items-center
                justify-between
                px-5 py-4
                ${
                index !== 4
                  ? 'border-b border-[#2a2a2a]'
                  : ''
                }
              `}
                >

                  <div className="flex items-center gap-3">

                    <span className={severity.color}>
                      {'\u25CF'}
                    </span>

                    <div>

                      <p className="text-white text-sm">

                        {(alert.metric_name ?? 'Unknown Metric').replace(/_/g, ' ')}

                        {' '}exceeded threshold

                      </p>

                      <p className="
                    text-xs
                    text-gray-500
                    mt-1
                  ">

                    Current:{' '}
                        {parseFloat(
                          alert.current_value
                        ).toFixed(2)}
                        {' '}|

                    Threshold:
                        {' '}
                        {parseFloat(
                          alert.threshold_value
                        ).toFixed(2)}

                      </p>

                    </div>

                  </div>

                  <span className={`
                text-xs
                font-semibold
                uppercase
                ${severity.color}
              `}>
                    {severity.label}
                  </span>

                </div>

              )

            })}

          </div>

        </div>

      )}
    </>
  );
}
