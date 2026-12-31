
import {
  LineChart,
  Line,
  ReferenceArea,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts';
import { maintenanceRanges } from '../../utils/maintenance';
import { formatTime } from "../../utils/dateTime";

function ResponseTimeChart({ data }) {
  const chartData = data
    .map((item) => ({
      time: new Date(item.checked_at).getTime(),
      value: item.response_time_ms == null
        ? null
        : Number(item.response_time_ms),
    }));

  return (
    <div className="w-32 h-10">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={chartData}>
          <XAxis
            dataKey="time"
            type="number"
            domain={['dataMin', 'dataMax']}
            hide
          />
          <YAxis hide />

          {maintenanceRanges(data).map((range) => (
            <ReferenceArea
              key={range.x1}
              x1={range.x1}
              x2={range.x2}
              fill="#38bdf8"
              fillOpacity={0.2}
            />
          ))}

          <Tooltip
            formatter={(value) =>
              value == null
                ? ['No response recorded', 'Response Time']
                : [`${value} ms`, 'Response Time']
            }
            labelFormatter={(label) =>
              formatTime(label)
            }
          />

          <Line
            type="monotone"
            dataKey="value"
            stroke="#34d399"
            strokeWidth={2}
            dot={false}
            connectNulls={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

export default ResponseTimeChart;
