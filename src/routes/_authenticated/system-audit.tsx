import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Activity, AlertTriangle, CheckCircle2, CircleStop, Clock3, Download, Printer, RefreshCw, ShieldCheck, XCircle } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { supabase } from "@/integrations/supabase/client";
import { useActiveTenant } from "@/hooks/use-active-tenant";
import { useSuperOwner } from "@/hooks/use-super-owner";
import { auditHistoryKey, calculateAuditProgress, classifyDatabaseProbe, classifyWorkflowRun, safeAuditError, summarizeAudit, summarizeWorkflowJobs } from "@/lib/system-audit.mjs";

export const Route = createFileRoute("/_authenticated/system-audit")({ component: SystemAuditPage });
type State = "pending" | "running" | "passed" | "warning" | "failed" | "not_run" | "cancelled";
type Item = { id: string; group: string; title: string; description: string; state: State; detail: string; checkedAt?: string; durationMs?: number };
const definitions: Item[] = [
  { id: "session", group: "المصادقة", title: "جلسة المستخدم", description: "التحقق من جلسة Supabase ومطابقة المستخدم.", state: "pending", detail: "لم يبدأ الفحص." },
  { id: "permission", group: "الأمان", title: "صلاحية التدقيق", description: "التحقق من audit.view عبر RPC الخادم.", state: "pending", detail: "لم يبدأ الفحص." },
  ...(["profiles", "branches", "products", "sales", "notifications"] as const).map((table) => ({ id: "db-" + table, group: "قاعدة البيانات", title: "جدول " + table, description: "استعلام HEAD للقراءة فقط، دون تنزيل سجلات.", state: "pending" as State, detail: "لم يبدأ الفحص." })),
  { id: "rest-inventory", group: "قاعدة البيانات", title: "جرد موارد Supabase REST", description: "اكتشاف موارد REST المكشوفة وفحص استجابتها عبر HEAD دون تنزيل سجلات وباستخدام جلسة المستخدم وسياسات RLS نفسها.", state: "pending", detail: "لم يبدأ الفحص." },
  { id: "network", group: "الاتصال", title: "اتصال المتصفح", description: "حالة الشبكة التي يبلغ عنها المتصفح.", state: "pending", detail: "لم يبدأ الفحص." },
  { id: "pwa", group: "Offline First", title: "Service Worker", description: "التحقق من دعم المتصفح والتسجيل.", state: "pending", detail: "لم يبدأ الفحص." },
  { id: "ci", group: "الاختبارات والنشر", title: "نتيجة GitHub Actions", description: "قراءة آخر تشغيل CI للفرع الرئيسي، مع حالة الوظائف والاختبارات والبناء وترحيلات قاعدة الاختبار.", state: "pending", detail: "لم يبدأ الفحص." },
  { id: "code", group: "الأكواد", title: "TypeScript وLint والاعتماديات والبناء", description: "يتطلب مشغل CI موثوقاً؛ لا يمكن تشغيله بأمان من المتصفح.", state: "not_run", detail: "غير منفذ: يلزم ربطه بمشغل CI." },
  { id: "catalog", group: "قاعدة البيانات", title: "مخطط PostgreSQL وRLS والدوال", description: "يتطلب وصولاً خادمياً محمياً إلى كتالوجات PostgreSQL.", state: "not_run", detail: "غير منفذ: لا تُكشف مفاتيح الإدارة للمتصفح." },
  { id: "functions", group: "الخدمات", title: "Edge Functions وRealtime", description: "يتطلب نقاط فحص خادمية واختبارات اشتراك.", state: "not_run", detail: "غير منفذ في هذه المرحلة." },
  { id: "flows", group: "التكامل الوظيفي", title: "المبيعات والمحاسبة والمخزون والمرتجعات", description: "يتطلب بيئة اختبار معزولة وبيانات اصطناعية.", state: "not_run", detail: "لم تُنفذ عمليات اختبار على بيانات الإنتاج." },
  { id: "e2e", group: "الواجهة", title: "اختبار الصفحات والأزرار", description: "يتطلب مشغل Playwright وحسابات اختبار.", state: "not_run", detail: "لم ينفذ اختبار متصفح آلي من هذه الشاشة." },
  { id: "performance", group: "الأداء", title: "قياس الأداء والاستعلامات", description: "يتطلب قياساً خادمياً وأدوات مراقبة.", state: "not_run", detail: "غير منفذ في هذه المرحلة." },
];
const labels: Record<State, string> = { pending: "بانتظار الفحص", running: "جارٍ الفحص", passed: "سليم", warning: "تحذير", failed: "فشل", not_run: "لم يُفحص", cancelled: "أُلغي" };
function Icon({ state }: { state: State }) {
  if (state === "passed") return <CheckCircle2 className="h-5 w-5 text-emerald-600" />;
  if (state === "failed") return <XCircle className="h-5 w-5 text-destructive" />;
  if (state === "warning" || state === "not_run") return <AlertTriangle className="h-5 w-5 text-amber-600" />;
  if (state === "running") return <RefreshCw className="h-5 w-5 animate-spin text-primary" />;
  return <Activity className="h-5 w-5 text-muted-foreground" />;
}
function SystemAuditPage() {
  const { tenantId, userId, hasPermission } = useActiveTenant();
  const { isSuperOwner } = useSuperOwner();
  const canViewAudit = isSuperOwner || hasPermission("audit.view");
  const [items, setItems] = useState<Item[]>(definitions);
  const [running, setRunning] = useState(false);
  const [startedAt, setStartedAt] = useState<string | null>(null);
  const [finishedAt, setFinishedAt] = useState<string | null>(null);
  const [history, setHistory] = useState<Array<{ id: string; at: string; summary: ReturnType<typeof summarizeAudit> }>>([]);
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(auditHistoryKey());
      if (raw) {
        setHistory(JSON.parse(raw).slice(0, 8));
      }
    } catch { /* optional */ }
  }, []);
  const cancelRef = useRef(false);
  const summary = useMemo(() => summarizeAudit(items.filter((item) => item.state !== "pending" && item.state !== "running")), [items]);
  const progressStats = calculateAuditProgress(items);
  const completed = startedAt ? progressStats.resolved : 0;
  const progress = startedAt ? progressStats.percent : 0;
  const activeItem = items.find((item) => item.state === "running");
  const overallLabel = summary.overall === "passed" ? "كل الفحوص المنفذة نجحت" : summary.overall === "failed" ? "توجد اختبارات فاشلة" : summary.overall === "partial" ? "النتيجة جزئية — توجد تحذيرات أو فحوص لم تنفذ" : "لم تكتمل دورة فحص بعد";
  const update = (id: string, patch: Partial<Item>) => setItems((current) => current.map((item) => item.id === id ? { ...item, ...patch } : item));

  const runAudit = useCallback(async () => {
    if (running || !tenantId || !userId) return;
    cancelRef.current = false;
    setRunning(true); setStartedAt(new Date().toISOString()); setFinishedAt(null);
    setItems(definitions.map((item) => ({ ...item, state: item.state === "not_run" ? "not_run" : "pending", detail: item.state === "not_run" ? item.detail : "بانتظار تنفيذ الاختبار." })));
    const execute = async (id: string, task: () => Promise<{ state: State; detail: string }>) => {
      if (cancelRef.current) return;
      update(id, { state: "running", detail: "جارٍ تنفيذ الاختبار..." });
      const start = performance.now();
      try { const result = await task(); update(id, { ...result, checkedAt: new Date().toISOString(), durationMs: Math.round(performance.now() - start) }); }
      catch (error) { const safe = safeAuditError(error); update(id, { state: "warning", detail: "تعذر تأكيد النتيجة (" + safe.code + "): " + safe.message, checkedAt: new Date().toISOString(), durationMs: Math.round(performance.now() - start) }); }
    };
    await execute("session", async () => {
      const results = await Promise.all([supabase.auth.getSession(), supabase.auth.getUser()]);
      const session = results[0], user = results[1];
      if (session.error || user.error || !session.data.session?.user || user.data.user?.id !== userId) return { state: "failed", detail: "الجلسة غير متاحة أو لا تطابق المستخدم الحالي." };
      return { state: "passed", detail: "الجلسة صالحة والمستخدم مطابق." };
    });
    await execute("permission", async () => {
      const { data, error } = await supabase.rpc("get_my_permissions", { _tenant_id: tenantId });
      if (error) return { state: "warning", detail: "تعذر تأكيد الصلاحية: " + safeAuditError(error).message };
      const permissions = (data ?? []) as string[];
      return isSuperOwner || permissions.includes("audit.view") ? { state: "passed", detail: "تم تأكيد audit.view أو حالة Super Owner." } : { state: "failed", detail: "لم تُرجع خدمة الصلاحيات audit.view." };
    });
    for (const table of ["profiles", "branches", "products", "sales", "notifications"] as const) {
      await execute("db-" + table, async () => {
        const result = await supabase.from(table).select("id", { head: true }).limit(1);
        const state = classifyDatabaseProbe(result.error);
        if (state === "passed") return { state, detail: "استجاب الجدول لاستعلام HEAD محدود دون تنزيل سجلات أو حساب إجماليها. هذا يؤكد إمكانية الوصول وفق RLS فقط، ولا يثبت سلامة محتوى البيانات." };
        if (state === "failed") return { state, detail: "الجدول أو العمود المتوقع غير متاح (" + safeAuditError(result.error).code + ")." };
        return { state, detail: "تعذر تأكيد القراءة أو الاتصال (" + safeAuditError(result.error).code + ")؛ لا يثبت ذلك فساد البيانات." };
      });
    }
    await execute("ci", async () => {
      const response = await fetch("https://api.github.com/repos/shabacttbzuf/clean-code-cloud/actions/runs?branch=main&per_page=1", {
        headers: { Accept: "application/vnd.github+json" }, cache: "no-store", signal: AbortSignal.timeout(12000),
      });
      if (!response.ok) return { state: "warning", detail: "تعذر قراءة GitHub Actions (HTTP " + response.status + "). لا يعني ذلك نجاح الاختبارات أو فشلها." };
      const payload = await response.json();
      const run = payload.workflow_runs?.[0];
      if (!run) return { state: "warning", detail: "لا يوجد تشغيل CI مسجل للفرع main." };
      const jobsResponse = await fetch("https://api.github.com/repos/shabacttbzuf/clean-code-cloud/actions/runs/" + run.id + "/jobs?per_page=100", {
        headers: { Accept: "application/vnd.github+json" }, cache: "no-store", signal: AbortSignal.timeout(12000),
      });
      const jobsPayload = jobsResponse.ok ? await jobsResponse.json() : { jobs: [] };
      const counts = summarizeWorkflowJobs(jobsPayload.jobs);
      const state = classifyWorkflowRun(run);
      const detail = "الفرع: " + run.head_branch + " · SHA: " + String(run.head_sha || "").slice(0, 12) +
        " · الحالة: " + run.status + "/" + (run.conclusion || "غير نهائية") +
        " · الوظائف: " + counts.success + " ناجحة، " + counts.failed + " فاشلة، " + counts.running + " قيد التنفيذ، " + counts.skipped + " متجاوزة." +
        (jobsResponse.ok ? "" : " تعذر قراءة تفاصيل الوظائف.") +
        " · " + new Date(run.updated_at || run.created_at).toLocaleString("ar-YE");
      return { state, detail };
    });
    await execute("rest-inventory", async () => {
      const { data, error } = await supabase.functions.invoke("system-health-audit", {
        body: { tenant_id: tenantId },
      });
      if (error || !data?.success || !data?.summary) {
        return { state: "warning", detail: "تعذر تنفيذ جرد REST الخادمي أو التحقق من صلاحية audit.view: " + safeAuditError(error ?? data).message };
      }
      const counts = data.summary;
      const checks = Array.isArray(data.checks) ? data.checks : [];
      const missing = checks.filter((item: { http_status?: number | null }) => item.http_status === 404).length;
      const attention = checks.filter((item: { status?: string }) => item.status !== "reachable").slice(0, 12).map((item: { resource?: string; status?: string; http_status?: number | null }) => (item.resource || "مورد غير معروف") + ": " + (item.status || "unknown") + (item.http_status ? " (HTTP " + item.http_status + ")" : ""));
      const restricted = Number(counts.access_restricted || 0);
      const probeErrors = Number(counts.probe_errors || 0);
      const unavailable = Number(counts.unavailable || 0);
      const detail = "اكتُشف " + counts.discovered + " مورداً، وفُحص " + counts.checked +
        " دون قراءة أي صفوف. المتاح: " + counts.reachable +
        " · وصول مقيد وفق RLS/GRANT: " + restricted +
        " · غير متاح: " + unavailable +
        " · أخطاء اتصال: " + probeErrors +
        (counts.omitted_by_safety_limit ? " · لم يُفحص بسبب حد الأمان: " + counts.omitted_by_safety_limit : "") +
        ". الفحص يستخدم JWT المستخدم ولا يتجاوز سياسات قاعدة البيانات." +
        (attention.length ? " · تفاصيل أولى للمراجعة: " + attention.join("؛ ") : " · لم تظهر موارد تحتاج مراجعة.");
      if (missing) return { state: "failed", detail: detail + " توجد موارد معلنة في OpenAPI لكنها أعادت 404." };
      if (restricted || probeErrors || unavailable || counts.omitted_by_safety_limit) {
        return { state: "warning", detail: detail + " تقييد الوصول قد يكون مقصوداً؛ راجع التفاصيل قبل اعتباره خللاً." };
      }
      return { state: counts.checked > 0 ? "passed" : "warning", detail };
    });
    await execute("network", async () => navigator.onLine ? { state: "passed", detail: "المتصفح يعلن توفر الشبكة؛ لا يثبت ذلك توفر كل الخدمات." } : { state: "warning", detail: "المتصفح يعلن انقطاع الشبكة." });
    await execute("pwa", async () => {
      if (!("serviceWorker" in navigator)) return { state: "warning", detail: "المتصفح لا يدعم Service Worker." };
      const registration = await navigator.serviceWorker.getRegistration();
      return registration ? { state: "passed", detail: "يوجد Service Worker مسجل." } : { state: "warning", detail: "لا يوجد Service Worker مسجل لهذا النطاق." };
    });
    if (cancelRef.current) setItems((current) => current.map((item) => item.state === "pending" ? { ...item, state: "cancelled", detail: "أوقف الفحص قبل تنفيذ هذا الاختبار." } : item));
    const end = new Date().toISOString();
    setFinishedAt(end); setRunning(false);
    setItems((current) => {
      const report = summarizeAudit(current);
      const entry = { id: "audit-" + Date.now(), at: end, summary: report };
      try {
        const previous = JSON.parse(window.localStorage.getItem(auditHistoryKey()) || "[]");
        const next = [entry, ...(Array.isArray(previous) ? previous : [])].slice(0, 8);
        window.localStorage.setItem(auditHistoryKey(), JSON.stringify(next));
        window.setTimeout(() => setHistory(next), 0);
      } catch { /* browser storage may be disabled */ }
      return current;
    });
    toast.success("اكتملت دورة الفحص المتاحة من المتصفح.");
  }, [running, tenantId, userId, isSuperOwner]);

  const exportReport = () => {
    const rows = [["المعرف", "المجموعة", "الفحص", "الحالة", "التفاصيل", "وقت الفحص", "المدة ms"], ...items.map((item) => [item.id, item.group, item.title, labels[item.state], item.detail, item.checkedAt || "", String(item.durationMs || "")])];
    const csv = "\uFEFF" + rows.map((row) => row.map((value) => '"' + String(value).replace(/"/g, '""') + '"').join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const anchor = document.createElement("a"); anchor.href = url; anchor.download = "system-audit-" + new Date().toISOString().slice(0, 10) + ".csv"; anchor.click(); URL.revokeObjectURL(url);
  };
  const groups = useMemo(() => Array.from(new Set(items.map((item) => item.group))), [items]);

  if (!canViewAudit) {
    return (
      <div role="alert" className="mx-auto max-w-xl rounded-lg border border-destructive/30 p-6 text-center text-sm" dir="rtl">
        ليس لديك صلاحية الوصول إلى مركز فحص وصحة النظام.
      </div>
    );
  }

  return <div className="space-y-6" dir="rtl">
    <PageHeader title="مركز فحص وصحة النظام" subtitle="فحوصات فعلية آمنة للقراءة فقط، مع توضيح صريح لما لم يُفحص بعد." />
    <Card className="border-primary/20 bg-gradient-to-l from-primary/5 to-card"><CardContent className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-6">
      <div className="flex items-start gap-3"><span className="grid h-12 w-12 place-items-center rounded-xl bg-primary/10 text-primary"><ShieldCheck className="h-6 w-6" /></span><div><h2 className="font-bold">الفحص الهندسي الشامل</h2><p className="mt-1 text-sm text-muted-foreground">يشمل حالياً الجلسة والصلاحيات واتصال جداول أساسية وحالة PWA. بقية المحركات تظهر كغير منفذة حتى ربط مشغل خادمي آمن.</p></div></div>
      <div className="flex flex-wrap gap-2"><Button onClick={() => void runAudit()} disabled={running || !tenantId || !userId}><RefreshCw className="ml-2 h-4 w-4" />{running ? "الفحص جارٍ..." : "بدء الفحص الشامل"}</Button><Button variant="outline" onClick={() => { cancelRef.current = true; }} disabled={!running}><CircleStop className="ml-2 h-4 w-4" />إيقاف آمن</Button><Button variant="outline" onClick={exportReport} disabled={!finishedAt}><Download className="ml-2 h-4 w-4" />تصدير CSV</Button><Button variant="outline" onClick={() => window.print()} disabled={!finishedAt}><Printer className="ml-2 h-4 w-4" />طباعة التقرير</Button></div>
    </CardContent></Card>
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <Card><CardContent className="p-4"><p className="text-xs text-muted-foreground">نسبة نجاح المنفذ</p><div className="mt-2 text-3xl font-bold">{summary.score}%</div></CardContent></Card>
      <Card><CardContent className="p-4"><p className="text-xs text-muted-foreground">ناجح</p><div className="mt-2 text-3xl font-bold text-emerald-600">{summary.passed}</div></CardContent></Card>
      <Card><CardContent className="p-4"><p className="text-xs text-muted-foreground">تحذير / فشل</p><div className="mt-2 text-3xl font-bold text-amber-600">{summary.warning + summary.failed}</div></CardContent></Card>
      <Card><CardContent className="p-4"><p className="text-xs text-muted-foreground">لم يُفحص</p><div className="mt-2 text-3xl font-bold">{items.filter((item) => item.state === "not_run").length}</div></CardContent></Card>
    </div>
    <Card><CardHeader><CardTitle>تقدم الفحص</CardTitle><CardDescription>{running ? "المرحلة الحالية: " + (activeItem?.title || "تهيئة الفحص") : finishedAt ? overallLabel + " · " + new Date(finishedAt).toLocaleString("ar-YE") : "لم يبدأ الفحص بعد."}</CardDescription></CardHeader><CardContent className="space-y-2"><Progress value={progress} /><div className="flex justify-between text-xs text-muted-foreground"><span>{completed} من {progressStats.eligible} اختباراً قابلاً للتنفيذ</span><span>{progress}%</span></div>{startedAt && <p className="text-xs text-muted-foreground"><Clock3 className="ml-1 inline h-3 w-3" />بدأ: {new Date(startedAt).toLocaleString("ar-YE")}</p>}</CardContent></Card>
    {groups.map((group) => <section key={group} className="space-y-3"><h2 className="text-lg font-bold">{group}</h2><div className="grid gap-3 lg:grid-cols-2">{items.filter((item) => item.group === group).map((item) => <Card key={item.id}><CardContent className="flex items-start gap-3 p-4"><Icon state={item.state} /><div className="min-w-0 flex-1"><div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold">{item.title}</h3><Badge variant={item.state === "passed" ? "default" : item.state === "failed" ? "destructive" : "secondary"}>{labels[item.state]}</Badge></div><p className="mt-1 text-sm text-muted-foreground">{item.description}</p><p className="mt-2 text-sm">{item.detail}</p>{item.checkedAt && <p className="mt-2 text-[11px] text-muted-foreground">{new Date(item.checkedAt).toLocaleTimeString("ar-YE")} · {item.durationMs || 0} ms</p>}</div></CardContent></Card>)}</div></section>)}
    <Card><CardHeader><CardTitle>سجل الفحوصات على هذا المتصفح</CardTitle><CardDescription>ملخصات محلية لهذا المتصفح فقط؛ ليست سجلاً مركزياً ولا بديلاً عن سجل التدقيق الخادمي.</CardDescription></CardHeader><CardContent>{history.length ? <div className="space-y-2">{history.map((entry) => <div key={entry.id} className="flex flex-wrap justify-between gap-2 rounded-lg border p-3 text-sm"><span>{new Date(entry.at).toLocaleString("ar-YE")}</span><span>نجاح {entry.summary.passed} · تحذير {entry.summary.warning} · فشل {entry.summary.failed} · لم يفحص {entry.summary.notRun}</span></div>)}</div> : <p className="text-sm text-muted-foreground">لا توجد دورات محفوظة بعد.</p>}</CardContent></Card>
    <Card className="border-amber-500/30 bg-amber-500/5"><CardContent className="flex gap-3 p-4 text-sm"><AlertTriangle className="h-5 w-5 shrink-0 text-amber-600" /><p>لا ينفذ هذا الإصدار إصلاحات تلقائية أو كتابة لقاعدة البيانات. فحص كتالوج PostgreSQL وRLS وTypeScript والبناء والاختبارات المالية يتطلب مشغلاً خادمياً وCI بصلاحيات محدودة؛ يمنع وضع service_role أو أسرار GitHub في المتصفح.</p></CardContent></Card>
  </div>;
}
