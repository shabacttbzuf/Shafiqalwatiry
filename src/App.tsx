import { useEffect } from 'react';

export function App() {
  useEffect(() => {
    let active = true;
    const poll = async () => {
      try {
        const res = await fetch('/api/runtime/status', { cache: 'no-store' });
        if (!res.ok) return;
        const data = (await res.json()) as { upstreamReady?: boolean };
        if (active && data.upstreamReady) {
          window.location.reload();
        }
      } catch {
        // Ignore transient startup network errors while upstream boots
      }
    };
    const timer = window.setInterval(poll, 1500);
    void poll();
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  return (
    <main
      dir="rtl"
      className="flex min-h-screen flex-col items-center justify-center bg-slate-50 px-6 text-center text-slate-900"
    >
      <div className="max-w-md rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
        <div className="mx-auto mb-4 h-10 w-10 animate-spin rounded-full border-2 border-slate-200 border-t-emerald-600" />
        <h1 className="text-xl font-bold text-slate-900">
          نظام إدارة الأعمال — إدارة المطاعم
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-slate-600">
          جارٍ تشغيل خادم نظام المطاعم ونقاط البيع والمطبخ، وسيتم فتح الواجهة تلقائياً خلال لحظات.
        </p>
      </div>
    </main>
  );
}

export default App;
