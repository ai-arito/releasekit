import type { HourlyTrendPoint } from "@service-arito/clip-core/browser";

export function Sparkline({
  points,
  label,
  className = "",
}: {
  points: readonly HourlyTrendPoint[];
  label: string;
  className?: string;
}) {
  const safePoints = points.length > 0 ? points : [{ bucketHour: 0, occurrences: 0, sampledDropped: 0 }];
  const maxVal = Math.max(1, ...safePoints.map((p) => p.occurrences));
  const width = 144;
  const height = 28;
  const barGap = 2;
  const barWidth = Math.max(2, (width - barGap * (safePoints.length - 1)) / safePoints.length);

  return (
    <svg
      className={`clip-sparkline${className ? ` ${className}` : ""}`}
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={label}
      focusable="false"
    >
      {safePoints.map((pt, idx) => {
        const ratio = pt.occurrences > 0 ? pt.occurrences / maxVal : 0;
        const barHeight = pt.occurrences > 0 ? Math.max(3, Math.round(ratio * (height - 2))) : 1.5;
        const x = Number((idx * (barWidth + barGap)).toFixed(2));
        const y = Number((height - barHeight).toFixed(2));
        return (
          <rect
            key={pt.bucketHour || idx}
            x={x}
            y={y}
            width={Number(barWidth.toFixed(2))}
            height={barHeight}
            rx={1}
            className={pt.occurrences > 0 ? "clip-sparkline__bar" : "clip-sparkline__bar--empty"}
          />
        );
      })}
    </svg>
  );
}
