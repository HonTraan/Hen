export function ToastBanner({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div role="status" className="pointer-events-none fixed top-4 left-1/2 -translate-x-1/2 z-50 w-max max-w-[calc(100%_-_2rem)] break-words px-4 py-2.5 rounded-xl bg-slate-900 text-white text-sm shadow-lg">
      {message}
    </div>
  );
}
