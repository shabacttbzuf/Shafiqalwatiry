import { createFileRoute, Link, Outlet, redirect, useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { isSupabaseConfigured, supabase } from "@/integrations/supabase/client";
import { appNavigationGroups } from "@/components/app-sidebar";
import { AppLauncher } from "@/components/app-launcher";
import { WorkspaceTabs } from "@/components/workspace-tabs";
import { WorkspaceFormStateKeeper } from "@/components/workspace-form-state-keeper";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Moon, Sun, LogOut, User as UserIcon, Loader2, Bell, Maximize2, Minimize2, CalendarDays, Building2, Search, CircleHelp } from "lucide-react";
import { useTheme } from "@/lib/theme";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuthSession } from "@/hooks/use-auth-session";
import { useMemberships } from "@/hooks/use-tenant";
import { toast } from "sonner";
import { useActiveTenant } from "@/hooks/use-active-tenant";
import { useSuperOwner } from "@/hooks/use-super-owner";
import { safeInternalNotificationPath } from "@/lib/notification-links";
import { useNotificationSync } from "@/hooks/use-notification-sync";
import { resolveAvatarUrl } from "@/lib/storage";
import { OFFLINE_AUTH_CACHE_MAX_AGE_MS, withOfflineFallback } from "@/lib/offline-reference-cache";
import { OfflineSyncCenter } from "@/components/offline-sync-center";

export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  beforeLoad: async () => {
    if (!isSupabaseConfigured()) {
      throw redirect({ to: "/auth" });
    }
    // Supabase persists the session locally. Offline navigation may use that
    // existing session only; online navigation still validates it with Auth.
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      const { data } = await supabase.auth.getSession();
      if (!data.session?.user) throw redirect({ to: "/auth" });
      return { userId: data.session.user.id, email: data.session.user.email };
    }
    const { data } = await supabase.auth.getUser();
    if (!data.user) throw redirect({ to: "/auth" });
    return { userId: data.user.id, email: data.user.email };
  },
  component: AuthLayout,
});

function AuthLayout() {
  const { user, loading } = useAuthSession();
  const { data: memberships, isLoading: loadingMemberships } = useMemberships(user?.id);
  const navigate = useNavigate();

  useEffect(() => {
    if (loading || loadingMemberships) return;
    if (user && memberships !== undefined && memberships.length === 0) {
      // No tenant yet — send to onboarding (unless already there)
      if (typeof window !== "undefined" && !window.location.pathname.startsWith("/onboarding")) {
        navigate({ to: "/onboarding" });
      }
    }
  }, [user, memberships, loading, loadingMemberships, navigate]);

  if (loading || loadingMemberships) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }

  // If no memberships, still render Outlet (onboarding page handles this)
  if (!memberships || memberships.length === 0) {
    return <Outlet />;
  }

  return <AuthShell />;
}

function AuthShell() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });

  return (
    <div className="workspace-surface flex min-h-screen w-full flex-col">
      <TopBar />
      <WorkspaceTabs />
      <WorkspaceFormStateKeeper />
      <OfflineSyncCenter />
      <main className="min-w-0 flex-1 p-3 sm:p-4 md:p-6">
        <div key={pathname} className="workspace-page-transition">
          <PermissionRouteGuard />
        </div>
      </main>
    </div>
  );
}

/**
 * UI route checks complement (never replace) the database RLS and server-action
 * permission checks. Keep this map aligned with public.permissions and the applications launcher.
 */
const ROUTE_PERMISSION_RULES: Array<{ prefix: string; permission: string }> = [
  { prefix: "/dashboard", permission: "dashboard.view" },
  { prefix: "/reports", permission: "reports.view" },
  { prefix: "/pos", permission: "pos.use" },
  { prefix: "/kitchen", permission: "kitchen.view" },
  { prefix: "/tables", permission: "tables.view" },
  { prefix: "/sales", permission: "sales.view" },
  { prefix: "/cash-sessions", permission: "cash.view" },
  { prefix: "/customers", permission: "customers.view" },
  { prefix: "/inventory/movements", permission: "inventory.movements.view" },
  { prefix: "/inventory", permission: "inventory.view" },
  { prefix: "/suppliers", permission: "suppliers.view" },
  { prefix: "/purchases", permission: "purchases.view" },
  { prefix: "/expenses", permission: "expenses.view" },
  { prefix: "/expense-categories", permission: "expense_categories.manage" },
  { prefix: "/hr/employees", permission: "hr.employees.view" },
  { prefix: "/hr/attendance", permission: "hr.attendance.view" },
  { prefix: "/hr/leaves", permission: "hr.leaves.view" },
  { prefix: "/hr/compensation", permission: "hr.compensation.view" },
  { prefix: "/hr/payroll", permission: "hr.payroll.view" },
  { prefix: "/branches", permission: "branches.view" },
  { prefix: "/products", permission: "products.view" },
  { prefix: "/categories", permission: "categories.view" },
  { prefix: "/users", permission: "users.view" },
  { prefix: "/users-admin", permission: "users.view" },
  { prefix: "/team-permissions", permission: "permissions.view" },
  { prefix: "/roles", permission: "roles.view" },
  { prefix: "/companies", permission: "companies.view" },
  { prefix: "/departments", permission: "departments.view" },
  { prefix: "/job-titles", permission: "job_titles.view" },
  { prefix: "/employment-types", permission: "employment_types.view" },
  { prefix: "/notifications", permission: "notifications.view" },
  { prefix: "/login-history", permission: "login_history.view" },
  { prefix: "/audit-logs", permission: "audit.view" },
  { prefix: "/system-audit", permission: "audit.view" },
  { prefix: "/ads", permission: "ads.view" },
  { prefix: "/promotions", permission: "promotions.view" },
  { prefix: "/settings", permission: "settings.view" },
];

const AUTHENTICATED_OPEN_PATHS = new Set(["/profile", "/support"]);

function normalizeRoutePath(pathname: string) {
  return pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
}

function permissionForPath(pathname: string): string | null {
  const match = ROUTE_PERMISSION_RULES
    .filter((rule) => pathname === rule.prefix || pathname.startsWith(rule.prefix + "/"))
    .sort((a, b) => b.prefix.length - a.prefix.length)[0];
  return match?.permission ?? null;
}

function PermissionRouteGuard() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const normalizedPath = normalizeRoutePath(pathname);
  const { tenantId, userId, tenant, membership, loading: tenantLoading } = useActiveTenant();
  const {
    isSuperOwner, totalCount, loading: ownerLoading, statusKnown: superOwnerStatusKnown,
    statusError: superOwnerStatusError, refetch: refetchSuperOwnerStatus,
  } = useSuperOwner();
  const requiredPermission = permissionForPath(normalizedPath);
  const isFirstOwnerBootstrap = normalizedPath === "/admin" && superOwnerStatusKnown && totalCount === 0 && tenant?.owner_id === userId;
  const ownerOnly = normalizedPath === "/owner-center" ||
    (normalizedPath === "/admin" && (!superOwnerStatusKnown || totalCount > 0 || tenant?.owner_id !== userId));
  const isExplicitlyPublic = AUTHENTICATED_OPEN_PATHS.has(normalizedPath);
  const isKnownRoute = !!requiredPermission || ownerOnly || isExplicitlyPublic || isFirstOwnerBootstrap;

  const permissionsQuery = useQuery({
    queryKey: ["route-effective-permissions", tenantId, userId, membership?.role, membership?.company_id, membership?.branch_id, membership?.custom_role_id],
    queryFn: async () => {
      if (!tenantId || !userId) return new Set<string>();
      const { data, error } = await supabase.rpc("get_my_permissions", { _tenant_id: tenantId });
      if (error) throw error;
      return new Set<string>((data ?? []) as string[]);
    },
    enabled: !!tenantId && !!userId && !isSuperOwner && !!requiredPermission && !ownerOnly,
    staleTime: 15_000,
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
  });

  if (tenantLoading || ownerLoading || (!!requiredPermission && !isSuperOwner && permissionsQuery.isLoading)) {
    return <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>;
  }

  if (!isKnownRoute) {
    return <div role="alert" className="mx-auto max-w-xl rounded-lg border border-destructive/30 p-6 text-center text-sm">
      لم يتم ربط هذا المسار بصلاحية معتمدة؛ تم منع الوصول احتياطياً حتى تتم مراجعته.
    </div>;
  }

  if (normalizedPath === "/admin" && !superOwnerStatusKnown) {
    return <div role="alert" className="mx-auto max-w-xl rounded-lg border border-destructive/30 p-6 text-center text-sm">
      <p>تعذر التحقق من حالة المالك الرئيسي. تم إيقاف الوصول إلى شاشة الإدارة احتياطياً.</p>
      {superOwnerStatusError instanceof Error && <p className="mt-2 text-xs text-muted-foreground">{superOwnerStatusError.message}</p>}
      <Button type="button" variant="outline" className="mt-3" onClick={() => void refetchSuperOwnerStatus()}>إعادة التحقق</Button>
    </div>;
  }

  if (ownerOnly && !isSuperOwner) {
    return <div role="alert" className="mx-auto max-w-xl rounded-lg border border-destructive/30 p-6 text-center text-sm">هذه الصفحة متاحة لمالك النظام الرئيسي فقط.</div>;
  }

  if (requiredPermission && !isSuperOwner) {
    const granted = !permissionsQuery.isError && !!permissionsQuery.data?.has(requiredPermission);
    if (!granted) {
      return <div role="alert" className="mx-auto max-w-xl rounded-lg border border-destructive/30 p-6 text-center text-sm">
        <p>{permissionsQuery.isError ? "تعذر التحقق من الصلاحيات؛ تم منع الوصول احتياطياً." : "ليس لديك صلاحية الوصول إلى هذه الصفحة."}</p>
        {permissionsQuery.isError && <Button type="button" variant="outline" className="mt-3" onClick={() => void permissionsQuery.refetch()}>إعادة التحقق من الصلاحيات</Button>}
      </div>;
    }
  }

  return <Outlet />;
}

function TopBar() {
  const { theme, toggle } = useTheme();
  const { tenantId, tenant, membership, memberships, switchTenant, companyOptions, activeCompanyId, switchCompany, companyLoading, companyError, permissions, permissionsLoading, permissionsError, branchOptions, activeBranchId, switchBranch, branchLoading } = useActiveTenant();
  const { user } = useAuthSession();
  useNotificationSync(tenantId, user?.id);
  const { isSuperOwner } = useSuperOwner();
  const [globalSearch, setGlobalSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const mobileSearchPanelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!mobileSearchOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (mobileSearchPanelRef.current?.contains(target) || target.closest('[aria-label="فتح البحث الشامل"]')) return;
      setMobileSearchOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") setMobileSearchOpen(false); };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [mobileSearchOpen]);
  const tenantOptionsQuery = useQuery({
    queryKey: ["topbar-tenant-options", user?.id, memberships.map((item) => item.tenant_id).sort().join(":")],
    queryFn: async () => {
      const ids = memberships.map((item) => item.tenant_id);
      if (!ids.length) return [];
      const { data, error } = await supabase.from("tenants").select("id,name").in("id", ids);
      if (error) throw error;
      return data ?? [];
    },
    enabled: new Set(memberships.map((item) => item.tenant_id)).size > 1,
    staleTime: 60_000,
  });
  const [clock, setClock] = useState(() => new Date());
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    const timer = window.setInterval(() => setClock(new Date()), 30_000);
    const sync = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", sync);
    return () => { window.clearInterval(timer); document.removeEventListener("fullscreenchange", sync); };
  }, []);
  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch { toast.error("تعذر تغيير وضع ملء الشاشة في هذا المتصفح."); }
  }
  const { data: currentProfile } = useQuery({
    queryKey: ["topbar-profile-name", user?.id],
    queryFn: async () => {
      if (!user?.id) return null;
      const { data, error } = await supabase.from("profiles").select("full_name, username, avatar_url, job_title").eq("id", user.id).maybeSingle();
      if (error) throw error;
      return data;
    },
    enabled: !!user?.id,
    staleTime: 60_000,
  });
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void resolveAvatarUrl(currentProfile?.avatar_url ?? null).then((url) => {
      if (!cancelled) setAvatarUrl(url);
    }).catch(() => {
      if (!cancelled) setAvatarUrl(null);
    });
    return () => { cancelled = true; };
  }, [currentProfile?.avatar_url]);
  const displayName =
    currentProfile?.full_name?.trim() ||
    user?.user_metadata?.full_name?.trim() ||
    currentProfile?.username?.trim() ||
    user?.email?.split("@")[0]?.trim() ||
    "مستخدم";
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [signingOut, setSigningOut] = useState(false);
  const notificationsQuery = useQuery({
    queryKey: ["topbar-notifications", tenantId, user?.id, membership?.company_id ?? "tenant", membership?.branch_id ?? "all"],
    queryFn: async () => {
      if (!tenantId || !user?.id) return { items: [], readIds: new Set<string>(), unreadCount: 0 };
      const [itemsResult, totalResult, readCountResult] = await Promise.all([
        supabase.from("notifications")
          .select("id,title,body,urgency,kind,created_at,audience_type,action_path,action_label")
          .eq("tenant_id", tenantId).order("created_at", { ascending: false }).limit(12),
        supabase.from("notifications").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId),
        (supabase.from("notification_reads" as any) as any)
          .select("notification_id,notifications!inner(tenant_id)", { count: "exact", head: true })
          .eq("user_id", user.id).eq("notifications.tenant_id", tenantId),
      ]);
      if (itemsResult.error) throw itemsResult.error;
      if (totalResult.error) throw totalResult.error;
      if (readCountResult.error) throw readCountResult.error;
      const recentIds = (itemsResult.data ?? []).map((row) => row.id);
      const recentReads = recentIds.length
        ? await (supabase.from("notification_reads" as any) as any)
            .select("notification_id,archived_at").eq("user_id", user.id).in("notification_id", recentIds)
        : { data: [], error: null };
      if (recentReads.error) throw recentReads.error;
      return {
        items: (itemsResult.data ?? []).filter((row) => !(recentReads.data ?? []).some((receipt: { notification_id: string; archived_at: string | null }) => receipt.notification_id === row.id && receipt.archived_at)),
        readIds: new Set<string>((recentReads.data ?? []).map((row: { notification_id: string }) => row.notification_id)),
        unreadCount: Math.max(0, (totalResult.count ?? 0) - (readCountResult.count ?? 0)),
      };
    },
    enabled: !!tenantId && !!user?.id,
    refetchInterval: 30_000,
    staleTime: 10_000,
  });
  const unreadCount = notificationsQuery.data?.unreadCount ?? 0;
  async function markNotificationRead(notificationId: string): Promise<boolean> {
    if (!user?.id) return false;
    const { error } = await (supabase.from("notification_reads" as any) as any)
      .upsert({ notification_id: notificationId, user_id: user.id }, { onConflict: "notification_id,user_id" });
    if (error) { toast.error("تعذر تحديث حالة الإشعار"); return false; }
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["topbar-notifications", tenantId, user.id] }),
      qc.invalidateQueries({ queryKey: ["notifications-list", tenantId, user.id] }),
    ]);
    return true;
  }
  async function markAllNotificationsRead() {
    if (!user?.id || !tenantId) return;
    try {
      const allIds: string[] = [];
      for (let from = 0; ; from += 500) {
        const { data, error } = await supabase.from("notifications").select("id")
          .eq("tenant_id", tenantId).order("created_at", { ascending: false }).range(from, from + 499);
        if (error) throw error;
        allIds.push(...(data ?? []).map((row) => row.id));
        if ((data ?? []).length < 500) break;
      }
      const readIds = new Set<string>();
      for (let from = 0; ; from += 500) {
        const { data, error } = await (supabase.from("notification_reads" as any) as any)
          .select("notification_id").eq("user_id", user.id).range(from, from + 499);
        if (error) throw error;
        for (const row of data ?? []) readIds.add(row.notification_id);
        if ((data ?? []).length < 500) break;
      }
      const unreadIds = allIds.filter((id) => !readIds.has(id));
      for (let i = 0; i < unreadIds.length; i += 500) {
        const { error } = await (supabase.from("notification_reads" as any) as any).upsert(
          unreadIds.slice(i, i + 500).map((notification_id) => ({ notification_id, user_id: user.id })),
          { onConflict: "notification_id,user_id" },
        );
        if (error) throw error;
      }
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["topbar-notifications", tenantId, user.id] }),
        qc.invalidateQueries({ queryKey: ["notifications-list", tenantId, user.id] }),
      ]);
    } catch {
      toast.error("تعذر تحديث الإشعارات");
    }
  }
  async function openNotification(notification: any) {
    const target = safeInternalNotificationPath(notification.action_path);
    if (!target) {
      await markNotificationRead(notification.id);
      return;
    }
    const targetPath = target.split(/[?#]/, 1)[0];
    const requiredPermission = permissionForPath(targetPath);
    const allowed = isSuperOwner || (requiredPermission
      ? permissions.has(requiredPermission) === true
      : targetPath === "/profile" || targetPath === "/notifications");
    if (!allowed) {
      toast.error("لا تملك صلاحية فتح وجهة هذا الإشعار.");
      return;
    }
    if (await markNotificationRead(notification.id)) navigate({ to: target as any });
  }

  async function handleSignOut() {
    setSigningOut(true);
    try {
      await qc.cancelQueries();
      qc.clear();
      try {
        const loginHistoryId = sessionStorage.getItem("clean-code-cloud-login-history-id");
        const { recordLogout } = await import("@/lib/enterprise.functions");
        await recordLogout({
          data: loginHistoryId ? { login_history_id: loginHistoryId } : {},
        });
        sessionStorage.removeItem("clean-code-cloud-login-history-id");
      } catch (historyError) {
        console.warn("Could not record logout history", historyError);
      }
      try {
        for (let index = window.sessionStorage.length - 1; index >= 0; index--) {
          const key = window.sessionStorage.key(index);
          if (key?.startsWith("pos-access-unlocked-v1:")) window.sessionStorage.removeItem(key);
        }
      } catch { /* session storage may be unavailable */ }
      await supabase.auth.signOut();
      navigate({ to: "/auth", replace: true });
      toast.success("تم تسجيل الخروج");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "فشل تسجيل الخروج");
    } finally {
      setSigningOut(false);
    }
  }

  const globalSearchCatalog = [
    ...appNavigationGroups.flatMap((group) => group.items),
    { title: "إدارة المستخدمين", url: "/users-admin", permission: "users.manage" },
    { title: "الشركات", url: "/companies", permission: "companies.view" },
    { title: "الأقسام الإدارية", url: "/departments", permission: "departments.view" },
    { title: "المسميات الوظيفية", url: "/job-titles", permission: "job_titles.view" },
    { title: "أنواع التوظيف", url: "/employment-types", permission: "employment_types.view" },
    { title: "إدارة الأدوار", url: "/roles", permission: "roles.view" },
    { title: "سجل التدقيق", url: "/audit-logs", permission: "audit.view" },
    { title: "سجل الدخول", url: "/login-history", permission: "login_history.view" },
    { title: "الإشعارات", url: "/notifications", permission: "notifications.view" },
    { title: "الإعدادات", url: "/settings", permission: "settings.view" },
    { title: "ملفي الشخصي", url: "/profile", permission: undefined },
    { title: "مركز المساعدة والدعم", url: "/support", permission: undefined },
  ];
  const searchQuery = globalSearch.trim().toLocaleLowerCase("ar");
  const searchItems = globalSearchCatalog
    .filter((item, index, all) => all.findIndex((candidate) => candidate.url === item.url) === index)
    .filter((item) => {
      const permitted = isSuperOwner || (item.permission
        ? !!permissions.has(item.permission)
        : item.url === "/profile" || item.url === "/support");
      return permitted && searchQuery.length > 0 && item.title.toLocaleLowerCase("ar").includes(searchQuery);
    }).slice(0, 10);

  const canSelectAllBranches = !membership?.branch_id && (isSuperOwner || ["owner", "manager", "accountant"].includes(membership?.role ?? ""));
  const activeBranchLabel = activeBranchId
    ? branchOptions.find((item) => item.id === activeBranchId)?.name || "الفرع المحدد"
    : canSelectAllBranches ? "جميع الفروع" : branchOptions[0]?.name || "لم يحدد فرع";

  const initial = displayName.charAt(0) || "?";

  return (
    <header className="responsive-topbar relative sticky top-0 z-40 flex min-h-[64px] w-full items-center justify-between gap-2 border-b border-border bg-background/95 px-2 py-2 shadow-sm backdrop-blur-xl sm:min-h-[68px] sm:gap-3 sm:px-4 lg:px-5" dir="rtl">
      <div className="topbar-primary flex min-w-0 items-center gap-2 sm:gap-3">
        <Link to="/support" className="topbar-help-link" aria-label="مركز المساعدة والدعم" title="مركز المساعدة والدعم">
          <Button variant="outline" size="icon" className="rounded-xl border-[#dce5f3] bg-white text-[#174b91] shadow-sm">
            <CircleHelp className="h-5 w-5" />
          </Button>
        </Link>
        <AppLauncher />
        <div className="topbar-brand grid h-10 w-10 shrink-0 place-items-center overflow-hidden rounded-xl bg-gradient-to-br from-[#174b91] to-[#102f5c] text-[#f5c65b] shadow-sm" aria-label="شعار النظام">{tenant?.logo_url ? <img src={tenant.logo_url} alt={`شعار ${tenant.name || "الشركة"}`} className="h-full w-full object-contain" loading="lazy" /> : <Building2 className="h-5 w-5" />}</div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className="topbar-tenant-trigger min-w-0 rounded-lg px-1 text-right outline-none transition hover:bg-blue-50 focus-visible:ring-2 focus-visible:ring-[#174b91]" aria-label="اختيار الشركة">
              <span className="block truncate text-sm font-extrabold text-[#102f5c] sm:text-base">{tenant?.name || "نظام إدارة المطاعم"}</span>
              <span className="block max-w-44 truncate text-[10px] text-slate-500">{(companyOptions.length > 0 ? companyOptions.find((item) => item.id === activeCompanyId)?.name || "كل الشركات" : tenant?.name) ? `${companyOptions.find((item) => item.id === activeCompanyId)?.name || (companyOptions.length > 1 ? "كل الشركات" : "")}${companyOptions.length > 0 ? " · " : ""}${activeBranchLabel}` : activeBranchLabel}</span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-64">
            <DropdownMenuLabel>نطاق الشركة</DropdownMenuLabel>
            <DropdownMenuSeparator />
            {companyError ? <DropdownMenuItem disabled>تعذر تحميل الشركات المتاحة</DropdownMenuItem> : companyLoading ? <DropdownMenuItem disabled>جارٍ تحميل الشركات...</DropdownMenuItem> : null}
            {companyOptions.length > 1 && memberships.some((item) => item.tenant_id === tenantId && item.company_id === null && item.branch_id === null) && (
              <DropdownMenuItem onSelect={() => { switchCompany(null); toast.success("تم اختيار جميع الشركات"); }}>
                <Building2 className="ml-2 h-4 w-4" />جميع الشركات
                {!activeCompanyId && <span className="mr-auto text-xs text-emerald-600">الحالي</span>}
              </DropdownMenuItem>
            )}
            {companyOptions.map((item) => (
              <DropdownMenuItem key={item.id} onSelect={() => {
                if (item.id !== activeCompanyId) {
                  switchCompany(item.id);
                  toast.success(`تم التبديل إلى ${item.name}`);
                }
              }} className="cursor-pointer">
                <Building2 className="ml-2 h-4 w-4" />
                <span className="min-w-0 flex-1 truncate">{item.name}</span>
                {item.id === activeCompanyId ? <span className="text-xs text-emerald-600">الحالية</span> : null}
              </DropdownMenuItem>
            ))}
            {memberships.length > 1 && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuLabel>المؤسسات المرتبطة بحسابك</DropdownMenuLabel>
                {[...new Set(memberships.map((item) => item.tenant_id))].map((id) => (
                  <DropdownMenuItem key={id} onSelect={() => {
                    if (id !== tenantId) {
                      switchTenant(id);
                      toast.success("تم تبديل المؤسسة بنجاح");
                    }
                  }} className="cursor-pointer">
                    <Building2 className="ml-2 h-4 w-4" />
                    <span className="min-w-0 flex-1 truncate">{tenantOptionsQuery.data?.find((option) => option.id === id)?.name || (id === tenantId ? tenant?.name : "مؤسسة") || "مؤسسة"}</span>
                    {id === tenantId ? <span className="text-xs text-emerald-600">الحالية</span> : null}
                  </DropdownMenuItem>
                ))}
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        {branchOptions.length > 0 && (branchOptions.length > 1 || canSelectAllBranches) ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="outline" className="topbar-branch-trigger inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-border bg-background px-0 text-xs font-bold sm:h-10 sm:w-auto sm:max-w-44 sm:gap-2 sm:px-3" aria-label="اختيار الفرع" disabled={branchLoading}>
                <Building2 className="h-4 w-4 shrink-0" /><span className="hidden truncate sm:inline">{branchLoading ? "جارٍ تحميل الفروع..." : activeBranchLabel}</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-60">
              <DropdownMenuLabel>نطاق الفرع</DropdownMenuLabel><DropdownMenuSeparator /><DropdownMenuLabel>الفروع المتاحة لحسابك</DropdownMenuLabel>
              <DropdownMenuSeparator />
              {canSelectAllBranches && (
                <DropdownMenuItem onSelect={() => { switchBranch(null); toast.success("تم اختيار جميع الفروع"); }}>
                  <Building2 className="ml-2 h-4 w-4" />جميع الفروع
                  {!activeBranchId && <span className="mr-auto text-xs text-emerald-600">الحالي</span>}
                </DropdownMenuItem>
              )}
              {branchOptions.map((item) => (
                <DropdownMenuItem key={item.id} onSelect={() => {
                  if (item.id !== activeBranchId) {
                    switchBranch(item.id);
                    toast.success(`تم التبديل إلى ${item.name}`);
                  }
                }}>
                  <Building2 className="ml-2 h-4 w-4" /><span className="min-w-0 flex-1 truncate">{item.name}</span>
                  {item.id === activeBranchId && <span className="text-xs text-emerald-600">الحالي</span>}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <div className="hidden items-center gap-2 rounded-full border border-border bg-background px-3 py-2 text-xs font-bold text-foreground lg:flex"><Building2 className="h-4 w-4" />{activeBranchLabel}</div>
        )}
      </div>
      <div className="topbar-actions flex shrink-0 items-center gap-1.5 sm:gap-2">
        <div className="hidden items-center gap-2 rounded-full border border-[#dce5f3] bg-white px-3 py-2 text-[11px] font-semibold text-[#425b7d] shadow-sm md:flex" aria-label={clock.toLocaleString("ar-YE")}><CalendarDays className="h-4 w-4 text-[#174b91]" /><span>{clock.toLocaleDateString("ar-YE",{weekday:"long",day:"numeric",month:"long"})}</span><span aria-hidden="true" className="text-slate-300">•</span><time dateTime={clock.toISOString()}>{clock.toLocaleTimeString("ar-YE",{hour:"2-digit",minute:"2-digit"})}</time></div>
        <Button type="button" variant="outline" size="icon" className="topbar-mobile-search rounded-xl border-[#dce5f3] bg-white text-[#174b91] shadow-sm lg:hidden" aria-label="فتح البحث الشامل" aria-expanded={mobileSearchOpen} onClick={() => setMobileSearchOpen((value) => !value)}><Search className="h-4 w-4" /></Button>
        {mobileSearchOpen && <div ref={mobileSearchPanelRef} className="absolute right-2 left-2 top-full z-50 mt-2 rounded-2xl border bg-white p-3 text-slate-800 shadow-xl lg:hidden" dir="rtl">
          <div className="flex items-center gap-2 rounded-xl border px-3 py-2"><Search className="h-4 w-4 shrink-0 text-primary" /><input autoFocus value={globalSearch} onChange={(event) => setGlobalSearch(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape") { setMobileSearchOpen(false); setGlobalSearch(""); } if (event.key === "Enter" && searchItems[0]) { navigate({ to: searchItems[0].url as any }); setGlobalSearch(""); setMobileSearchOpen(false); } }} placeholder="ابحث عن صفحة أو قسم..." aria-label="البحث الشامل داخل النظام" className="min-w-0 flex-1 bg-transparent text-sm outline-none" /></div>
          {globalSearch.trim() && <div className="mt-2 max-h-60 overflow-y-auto">{permissionsError ? <p role="alert" className="p-3 text-xs text-destructive">تعذر التحقق من صلاحيات البحث.</p> : permissionsLoading && !isSuperOwner ? <p className="p-3 text-xs text-muted-foreground">جارٍ التحقق من الصلاحيات...</p> : searchItems.length ? searchItems.map((item) => <button key={item.url} type="button" onClick={() => { navigate({ to: item.url as any }); setGlobalSearch(""); setMobileSearchOpen(false); }} className="flex w-full items-center rounded-lg px-3 py-3 text-right text-sm hover:bg-blue-50">{item.title}</button>) : <p className="p-3 text-xs text-muted-foreground">لا توجد نتائج متاحة.</p>}</div>}
        </div>}
        <div className="topbar-global-search relative hidden w-[min(28vw,300px)] lg:block">
          <div className="flex items-center gap-2 rounded-full border border-[#dce5f3] bg-white px-3 py-2 shadow-sm focus-within:border-primary/50">
            <Search className="h-4 w-4 shrink-0 text-[#174b91]" />
            <input value={globalSearch} onChange={(event) => setGlobalSearch(event.target.value)} onFocus={() => setSearchOpen(true)} onBlur={() => window.setTimeout(() => setSearchOpen(false), 150)} onKeyDown={(event) => { if (event.key === "Escape") { setGlobalSearch(""); setSearchOpen(false); } if (event.key === "Enter" && searchItems[0]) { navigate({ to: searchItems[0].url as any }); setGlobalSearch(""); setSearchOpen(false); } }} placeholder="البحث في النظام..." aria-label="البحث الشامل داخل النظام" className="min-w-0 flex-1 bg-transparent text-xs text-slate-700 outline-none placeholder:text-slate-400" />
          </div>
          {searchOpen && globalSearch.trim() && <div className="absolute right-0 top-full z-50 mt-2 max-h-80 w-full overflow-y-auto rounded-xl border bg-white p-2 text-slate-800 shadow-xl" dir="rtl">
            {permissionsError ? <p role="alert" className="p-3 text-xs text-destructive">تعذر التحقق من صلاحيات البحث.</p> : permissionsLoading && !isSuperOwner ? <p className="p-3 text-xs text-slate-500">جارٍ التحقق من الصلاحيات...</p> : searchItems.length ? searchItems.map((item) => <button key={item.url} type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => { navigate({ to: item.url as any }); setGlobalSearch(""); setSearchOpen(false); }} className="flex w-full items-center rounded-lg px-3 py-2 text-right text-sm hover:bg-blue-50">{item.title}</button>) : <p className="p-3 text-xs text-slate-500">لا توجد نتائج متاحة.</p>}
          </div>}
        </div>
        <Button type="button" variant="outline" size="icon" onClick={toggleFullscreen} aria-label={fullscreen ? "الخروج من ملء الشاشة" : "ملء الشاشة"} title={fullscreen ? "الخروج من ملء الشاشة" : "ملء الشاشة"} className="topbar-fullscreen-toggle h-9 w-9 shrink-0 rounded-xl border-[#dce5f3] bg-white text-[#174b91] shadow-sm sm:h-10 sm:w-10">{fullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}</Button>
        <Button variant="outline" size="icon" onClick={toggle} aria-label="تبديل الوضع" className="topbar-theme-toggle hidden rounded-xl border-[#dce5f3] bg-white text-[#174b91] shadow-sm sm:inline-flex">{theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}</Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="outline" size="icon" className="topbar-notifications-trigger relative rounded-xl border-[#dce5f3] bg-white text-[#174b91] shadow-sm" aria-label="الإشعارات"><Bell className="h-5 w-5" />{unreadCount > 0 && <span className="absolute -right-1 -top-1 grid h-5 min-w-5 place-items-center rounded-full border-2 border-white bg-red-500 px-1 text-[10px] font-bold text-white">{unreadCount > 9 ? "9+" : unreadCount}</span>}</Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-[min(92vw,360px)]">
            <div className="flex items-center justify-between px-2 py-1.5"><DropdownMenuLabel className="p-0">الإشعارات {unreadCount > 0 ? "(" + unreadCount + ")" : ""}</DropdownMenuLabel><Button size="sm" variant="ghost" className="h-7 text-xs" onClick={markAllNotificationsRead}>قراءة الكل</Button></div><DropdownMenuSeparator />
            {notificationsQuery.isLoading ? <div className="px-3 py-6 text-center text-sm text-muted-foreground" role="status">جارٍ تحميل الإشعارات...</div> : notificationsQuery.isError ? <div className="px-3 py-6 text-center text-sm text-destructive" role="alert"><p>تعذر تحميل الإشعارات. تحقق من الاتصال والصلاحيات.</p><Button type="button" size="sm" variant="outline" className="mt-2" onClick={() => void notificationsQuery.refetch()} disabled={notificationsQuery.isFetching}>إعادة المحاولة</Button></div> : (notificationsQuery.data?.items ?? []).length === 0 ? <div className="px-3 py-6 text-center text-sm text-muted-foreground">لا توجد إشعارات</div> : (notificationsQuery.data?.items ?? []).map((n: any) => { const isRead = notificationsQuery.data?.readIds.has(n.id); return <DropdownMenuItem key={n.id} className="block cursor-pointer whitespace-normal py-2" onSelect={() => { void openNotification(n); }}><div className="flex items-start gap-2">{!isRead && <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-red-500" />}<div className="min-w-0 flex-1"><div className={isRead ? "text-sm font-normal" : "text-sm font-semibold"}>{n.title}</div>{n.body && <div className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{n.body}</div>}<div className="mt-1 flex items-center justify-between gap-2 text-[10px] text-muted-foreground"><span>{new Date(n.created_at).toLocaleString("ar-YE")}</span>{n.action_path && <span className="font-semibold text-primary">{n.action_label || "فتح"}</span>}</div></div></div></DropdownMenuItem>; })}
            <DropdownMenuSeparator /><DropdownMenuItem onSelect={() => navigate({ to: "/notifications" })} className="justify-center text-primary">عرض كل الإشعارات</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu><DropdownMenuTrigger asChild><Button variant="ghost" className="topbar-profile-trigger h-10 max-w-[44px] gap-2 rounded-full px-1.5 sm:h-11 sm:max-w-none sm:px-2" aria-label={`الملف الشخصي: ${displayName}`}><Avatar className="h-9 w-9 border-2 border-[#dce5f3]"><AvatarImage src={avatarUrl ?? undefined} alt="" /><AvatarFallback className="bg-[#e8effb] font-bold text-[#174b91]">{initial}</AvatarFallback></Avatar><span className="hidden min-w-0 text-right sm:block"><span className="block max-w-28 truncate text-xs font-extrabold text-[#102f5c]">{displayName}</span><span className="block max-w-28 truncate text-[10px] text-slate-500">{currentProfile?.job_title?.trim() || "حساب المستخدم"}</span></span></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end"><DropdownMenuLabel className="text-sm font-semibold">{displayName}</DropdownMenuLabel><DropdownMenuSeparator /><DropdownMenuItem onClick={() => navigate({ to: "/profile" })}><UserIcon className="ml-2 h-4 w-4" />ملفي الشخصي</DropdownMenuItem><DropdownMenuItem onClick={() => navigate({ to: "/settings" })}><UserIcon className="ml-2 h-4 w-4" />الإعدادات</DropdownMenuItem><DropdownMenuItem onClick={handleSignOut} disabled={signingOut}><LogOut className="ml-2 h-4 w-4" />تسجيل الخروج</DropdownMenuItem></DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}
