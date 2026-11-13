const HUES = [162, 190, 212, 236, 264, 292, 326, 12, 34, 48];

export function avatarColor(id: string): { bg: string; fg: string } {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  const hue = HUES[h % HUES.length] ?? 162;
  return {
    bg: `linear-gradient(150deg, hsl(${hue} 42% 26%), hsl(${(hue + 26) % 360} 46% 16%))`,
    fg: `hsl(${hue} 70% 82%)`,
  };
}

export function initials(id: string): string {
  const clean = id.replace(/[^a-z0-9]/gi, "");
  return (clean.slice(0, 2) || "?").toUpperCase();
}

export function Avatar({
  id,
  size = 40,
  ring = false,
  circle = false,
}: {
  id: string;
  size?: number;
  ring?: boolean;
  circle?: boolean;
}) {
  const { bg, fg } = avatarColor(id);
  return (
    <div
      className={ring ? "avatar ring" : "avatar"}
      style={{
        width: size,
        height: size,
        background: bg,
        color: fg,
        fontSize: Math.round(size * 0.36),
        borderRadius: circle ? "50%" : Math.round(size * 0.34),
      }}
      aria-hidden
    >
      {initials(id)}
    </div>
  );
}
