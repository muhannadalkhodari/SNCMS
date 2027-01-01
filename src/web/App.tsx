import { useEffect, useState } from 'react';
interface Health { service: string; status: string; mode: string; version: string }
export function App() {
  const [health, setHealth] = useState<Health | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/v1/health', { signal: controller.signal, cache: 'no-store' })
      .then(r => { if (!r.ok) throw new Error('Health failed'); return r.json() as Promise<Health>; })
      .then(h => setHealth(h))
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, []);
  return <main>
    <header><span className="brand">SNCMS</span><span className="badge">بيئة اختبار محلية</span></header>
    <section className="card">
      <h1>نظام إدارة تحدي سايبوتس الوطني</h1>
      <p>الأساس التقني قيد البناء. الواجهات التشغيلية والمصادقة والبيانات ستُضاف بالترتيب المعتمد في الـBacklog.</p>
      <h2>حالة الاتصال بواجهة الاختبار</h2>
      <p role="status">{health ? 'متصل — ' + health.mode + ' / ' + health.version : failed ? 'الاتصال غير متاح' : 'جارٍ التحقق…'}</p>
      <p className="warning">لا بيانات مشاركين حقيقية، ولا تحكيم أو اعتماد نتائج عبر هذه النسخة.</p>
    </section>
  </main>;
}
