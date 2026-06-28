type Props = {
  values: readonly number[];
  width?: number;
  height?: number;
  accent?: boolean;
  area?: boolean;
  endDot?: boolean;
  className?: string;
};

const ACCENT = "#FF3B2F";
const FG = "#0B0B0B";

export function Sparkline({
  values,
  width = 96,
  height = 24,
  accent = false,
  area = false,
  endDot = false,
  className,
}: Props) {
  if (values.length < 2) {
    return <svg width={width} height={height} className={className} aria-hidden />;
  }

  const max = Math.max(...values);
  const min = Math.min(...values);
  const range = max - min || 1;
  const step = width / (values.length - 1);

  const stroke = accent ? ACCENT : FG;
  const fill = accent ? "rgba(255,59,47,0.14)" : "rgba(11,11,11,0.08)";

  const points = values
    .map((v, i) => `${i * step},${height - ((v - min) / range) * height}`)
    .join(" ");
  const areaPoints = `0,${height} ${points} ${width},${height}`;
  const lastY = height - (((values.at(-1) ?? 0) - min) / range) * height;

  return (
    <svg
      width={width}
      height={height}
      className={`inline-block align-middle ${className ?? ""}`}
    >
      {area ? <polygon points={areaPoints} fill={fill} /> : null}
      <polyline
        points={points}
        fill="none"
        stroke={stroke}
        strokeWidth="2"
        vectorEffect="non-scaling-stroke"
      />
      {endDot ? <circle cx={width} cy={lastY} r={3} fill={stroke} /> : null}
    </svg>
  );
}
