import { useState } from 'react';

export function AvatarBadge({
  name,
  src,
  size = 'md',
}: {
  name: string;
  src?: string | null;
  size?: 'sm' | 'md' | 'lg';
}) {
  const [failedSource, setFailedSource] = useState<string | null>(null);
  const sizeClass =
    size === 'sm'
      ? 'w-9 h-9 text-sm'
      : size === 'lg'
        ? 'w-16 h-16 text-xl'
        : 'w-10 h-10 text-sm';

  return (
    <div
      className={`${sizeClass} overflow-hidden rounded-full bg-hen-100 text-hen-700 font-semibold flex items-center justify-center shrink-0`}
    >
      {src && failedSource !== src
        ? <img src={src} alt="" referrerPolicy="no-referrer" className="h-full w-full object-cover" onError={() => setFailedSource(src)} />
        : (name || 'H').slice(0, 1).toUpperCase()}
    </div>
  );
}
