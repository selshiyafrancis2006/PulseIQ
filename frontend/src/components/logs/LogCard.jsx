import {
  AlertCircle,
  AlertTriangle,
  Info,
  Bug,
} from "lucide-react";
import { formatTime } from "../../utils/dateTime";


const levelConfig = {
  ERROR: {
    icon: AlertCircle,
    color: "text-red-400",
  },

  WARN: {
    icon: AlertTriangle,
    color: "text-yellow-400",
  },

  INFO: {
    icon: Info,
    color: "text-blue-400",
  },

  DEBUG: {
    icon: Bug,
    color: "text-zinc-400",
  },
};


export default function LogCard({
  log,
  selected,
  onSelect,
}) {

  const config =
    levelConfig[log.level] || levelConfig.INFO;

  const Icon = config.icon;


  return (
    <button
      type="button"
      data-log-id={log.id}
      aria-pressed={selected}
      onClick={() => onSelect(log)}
      className={`
        flex w-full flex-wrap items-center gap-x-4 gap-y-1 text-left
        focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-emerald-400
        px-4 py-3
        cursor-pointer
        border-b border-zinc-800
        transition
        ${
          selected
          ? "bg-emerald-500/10"
          : "hover:bg-zinc-900"
        }
      `}
    >

      {/* Time */}

      <span className="text-xs text-zinc-500 sm:w-20">
        {
          formatTime(log.created_at)
        }
      </span>


      {/* Level */}

      <div className="flex items-center gap-2 sm:w-24">

        <Icon
          size={16}
          className={config.color}
        />

        <span
          className={`text-sm ${config.color}`}
        >
          {log.level}
        </span>

      </div>


      {/* Service */}

      <span className="min-w-0 flex-1 truncate text-sm text-white">
        {log.service}
      </span>


      {/* Source */}

      <span className="text-sm text-zinc-400 sm:w-24">
        {log.source}
      </span>


      {/* Message */}

      <p
        title={log.message}
        className="min-w-0 basis-full truncate text-sm text-zinc-300"
      >
        {log.message}
      </p>


      {/* Response */}

      <span className="text-xs text-zinc-500">
        {log.response_time_ms == null ? "" : `${log.response_time_ms}ms`}
      </span>


    </button>
  );
}
