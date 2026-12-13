"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { Button, IconButton } from "@/components/ui/Button";
import { IconMore, IconSearch } from "@/components/ui/icons";
import { Kbd } from "@/components/ui/Kbd";
import { Sheet } from "@/components/ui/Dialog";
import { Skeleton } from "@/components/ui/Skeleton";
import { Tooltip } from "@/components/ui/Tooltip";
import { cx } from "@/components/ui/cx";
import { useModKeyLabel } from "@/hooks/useModKey";
import { useSignOut } from "@/hooks/useSignOut";
import { openCommandPalette } from "@/lib/commands";
import { shortcutLabel } from "@/lib/shortcuts";
import { AccountProvider, useAccount, type AccountInfo } from "./account";
import { CommandPalette } from "./CommandPalette";
import { Logo, LogoMark } from "./Logo";
import { isActive, MAIN_NAV, phase2Nav, SETTINGS_NAV, type NavItem } from "./nav";
import { NotificationBell, useUnreadCount } from "./NotificationBell";
import { OfflineBanner } from "./OfflineBanner";
import { Phase2Commands } from "./Phase2Commands";
import { ShortcutListener } from "./ShortcutListener";
import { UserMenu } from "./UserMenu";

/* Breakpoints (DESIGN.md §10): phone < 768 (bottom bar), rail 768–1179 (64 px), full >= 1180 (240 px). */

function WorkspaceName() {
  const account = useAccount();
  if (!account?.workspace) return null;
  return (
    <p className="truncate px-2.5 text-sm text-ink-2" title={account.workspace.name}>
      {account.workspace.name}
    </p>
  );
}

/**
 * usePathname() is URL data: on dynamic routes (/projects/[id]) it is only known at request time,
 * so with cacheComponents it must sit under <Suspense>. The static shell shows the link without
 * the active mark; the active state streams in with the page.
 */
function SidebarLink({ item }: { item: NavItem }) {
  return (
    <Suspense fallback={<SidebarLinkView item={item} active={false} />}>
      <SidebarLinkActive item={item} />
    </Suspense>
  );
}

function SidebarLinkActive({ item }: { item: NavItem }) {
  const pathname = usePathname();
  return <SidebarLinkView item={item} active={isActive(pathname, item.href)} />;
}

function SidebarLinkView({ item, active }: { item: NavItem; active: boolean }) {
  const Icon = item.icon;
  return (
    <Tooltip content={item.label} shortcut={item.shortcut ? shortcutLabel(item.shortcut) : undefined} side="right">
      <Link
        href={item.href}
        aria-current={active ? "page" : undefined}
        className={cx(
          "flex h-9 items-center justify-center gap-3 px-2.5 text-base transition-colors min-[1180px]:justify-start",
          active ? "font-semibold text-ink" : "text-ink-2 hover:text-ink",
        )}
      >
        <Icon size={18} className={active ? "text-accent" : undefined} />
        <span className="sr-only min-[1180px]:not-sr-only">{item.label}</span>
      </Link>
    </Tooltip>
  );
}

/** Phase 2 links (leaderboard, team). Renders nothing unless the workspace has Phase 2 on. */
function usePhase2Items(): NavItem[] {
  const account = useAccount();
  return account?.workspace?.phase2 ? phase2Nav(account.workspace.role) : [];
}

function Phase2SidebarLinks() {
  return usePhase2Items().map((item) => <SidebarLink key={item.href} item={item} />);
}

function Sidebar() {
  return (
    <aside
      aria-label="Primary"
      className="sticky top-0 hidden h-dvh flex-col gap-4 px-3 py-4 min-[768px]:flex"
    >
      <div className="flex flex-col gap-3">
        <Link href="/projects" aria-label="Reckon, projects" className="flex h-8 items-center justify-center px-1 min-[1180px]:justify-start">
          <span className="min-[1180px]:hidden">
            <LogoMark />
          </span>
          <span className="hidden min-[1180px]:inline-flex">
            <Logo />
          </span>
        </Link>
        <div className="hidden min-[1180px]:block">
          <Suspense fallback={<Skeleton className="mx-2.5 h-4 w-32" />}>
            <WorkspaceName />
          </Suspense>
        </div>
      </div>
      <nav aria-label="Main" className="flex flex-col gap-0.5">
        {MAIN_NAV.map((item) => (
          <SidebarLink key={item.href} item={item} />
        ))}
        <Suspense fallback={null}>
          <Phase2SidebarLinks />
        </Suspense>
      </nav>
      <div className="mt-auto flex flex-col gap-3">
        <div className="flex flex-col gap-0.5">
          <SidebarLink item={SETTINGS_NAV} />
        </div>
        <Suspense fallback={<Skeleton className="h-9 w-full" />}>
          <UserMenu showName side="right" />
        </Suspense>
      </div>
    </aside>
  );
}

/**
 * Sets `data-scrolled` on the element once the window has scrolled, without re-rendering.
 * The floating pill reads it to gain its frosted backdrop.
 */
function useScrolledAttr<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const el = ref.current;
      if (!el) return;
      if (window.scrollY > 4) el.setAttribute("data-scrolled", "");
      else el.removeAttribute("data-scrolled");
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);
  return ref;
}

/**
 * Top bar (DESIGN.md §10, §17). From 768 px it is a floating pill at the top right: rounded, 1 px
 * hairline, no fill while the page is at the top; once the page scrolls it gains a canvas veil
 * (black at 72%) with a backdrop blur, so content passing under it stays legible. The header
 * strip itself is transparent and lets clicks through. Phone keeps a solid bar with the logo.
 */
function TopBar({ demoBadge }: { demoBadge?: ReactNode }) {
  const mod = useModKeyLabel();
  const ref = useScrolledAttr<HTMLElement>();
  const unread = useUnreadCount();
  return (
    <header
      ref={ref}
      className={cx(
        "group/top sticky top-0 z-30 flex h-14 items-center justify-between gap-3 px-4",
        "border-b border-line bg-canvas",
        // Desktop: transparent at the top; once scrolled the whole strip turns solid with a hairline, so
        // content never slides under the search pill (it used to overlap form fields).
        "min-[768px]:h-16 min-[768px]:justify-end min-[768px]:border-b-0 min-[768px]:bg-transparent min-[768px]:px-5 min-[1180px]:px-8",
        "min-[768px]:transition-colors min-[768px]:data-[scrolled]:border-b min-[768px]:data-[scrolled]:bg-canvas",
      )}
    >
      <div className="flex min-w-0 items-center gap-3 min-[768px]:hidden">
        <Link href="/projects" aria-label="Reckon, projects" className="flex items-center">
          <Logo />
        </Link>
        {demoBadge}
      </div>
      <div
        data-slot="floating-bar"
        className={cx(
          "hidden items-center gap-1 rounded-full border border-line py-1 pr-1 pl-1 min-[768px]:pointer-events-auto min-[768px]:flex",
          "transition-[background-color,box-shadow,backdrop-filter] duration-200",
          "group-data-[scrolled]/top:bg-canvas/72 group-data-[scrolled]/top:shadow-[0_10px_30px_-12px_oklch(0_0_0/0.9)] group-data-[scrolled]/top:backdrop-blur-xl",
        )}
      >
        {demoBadge ? <span className="flex items-center pl-2">{demoBadge}</span> : null}
        <button
          type="button"
          onClick={openCommandPalette}
          className="flex h-9 w-60 items-center gap-2.5 rounded-full px-3.5 text-base text-ink-3 transition-colors hover:text-ink"
        >
          <IconSearch size={15} />
          {/* Named by its text ("Search and commands"), so the visible word is part of the name (WCAG 2.5.3). */}
          <span className="flex-1 text-left">
            Search<span className="sr-only"> and commands</span>
          </span>
          <Kbd aria-hidden>{mod}</Kbd>
        </button>
        <NotificationBell unread={unread.count} setUnread={unread.setCount} />
      </div>
      <span className="flex items-center min-[768px]:hidden">
        <NotificationBell unread={unread.count} setUnread={unread.setCount} size="lg" />
        {/* 44 px like the bell beside it: a 40 px button's widened hit area would overlap the bell. */}
        <IconButton label="Search and commands" icon={<IconSearch size={18} />} size="lg" className="size-11" onClick={openCommandPalette} noTooltip />
      </span>
      <span role="status" aria-live="polite" className="sr-only">
        {unread.announce}
      </span>
    </header>
  );
}

function BottomLink({ item }: { item: NavItem }) {
  return (
    <Suspense fallback={<BottomLinkView item={item} active={false} />}>
      <BottomLinkActive item={item} />
    </Suspense>
  );
}

function BottomLinkActive({ item }: { item: NavItem }) {
  const pathname = usePathname();
  return <BottomLinkView item={item} active={isActive(pathname, item.href)} />;
}

function BottomLinkView({ item, active }: { item: NavItem; active: boolean }) {
  const Icon = item.icon;
  return (
    <Link
      href={item.href}
      aria-current={active ? "page" : undefined}
      className="flex min-h-14 flex-1 flex-col items-center justify-center gap-1 text-xs font-semibold"
    >
      <span className={cx("flex h-7 w-12 items-center justify-center", active ? "text-accent" : "text-ink-2")}>
        <Icon size={19} />
      </span>
      <span className={active ? "text-ink" : "text-ink-2"}>{item.label}</span>
    </Link>
  );
}

function MoreSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const account = useAccount();
  const signOut = useSignOut();
  const extra = [MAIN_NAV[2], MAIN_NAV[3], ...usePhase2Items(), SETTINGS_NAV];
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title="More"
      description={account?.workspace?.name}
      footer={
        <Button variant="secondary" size="lg" onClick={() => void signOut()} className="w-full">
          Sign out
        </Button>
      }
    >
      <nav aria-label="More" className="flex flex-col gap-1">
        {extra.map((item) => {
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              href={item.href}
              onClick={() => onOpenChange(false)}
              className="flex h-12 items-center gap-3 px-3 text-base text-ink hover:text-accent"
            >
              <Icon size={19} className="text-ink-2" />
              {item.label}
            </Link>
          );
        })}
      </nav>
      {account ? <p className="mt-4 truncate px-3 text-sm text-ink-3">Signed in as {account.user.email}</p> : null}
    </Sheet>
  );
}

function BottomBar() {
  const [more, setMore] = useState(false);
  return (
    <nav
      aria-label="Main"
      className="fixed inset-x-0 bottom-0 z-30 flex border-t border-line bg-canvas px-2 pb-[env(safe-area-inset-bottom)] min-[768px]:hidden"
    >
      <BottomLink item={MAIN_NAV[0]} />
      <BottomLink item={MAIN_NAV[1]} />
      <BottomLink item={MAIN_NAV[4]} />
      <button
        type="button"
        onClick={() => setMore(true)}
        className="flex min-h-14 flex-1 flex-col items-center justify-center gap-1 text-xs font-semibold text-ink-2"
      >
        <span className="flex h-7 w-12 items-center justify-center">
          <IconMore size={19} />
        </span>
        More
      </button>
      <Suspense fallback={null}>
        <MoreSheet open={more} onOpenChange={setMore} />
      </Suspense>
    </nav>
  );
}

/**
 * The signed-in frame: sidebar / rail / bottom bar, top bar with search, offline banner,
 * command palette, shortcuts. Everything that needs the session reads `account` (a promise from
 * the server layout) under its own <Suspense>, so the frame itself is part of the static shell.
 */
export function AppFrame({
  account,
  demoBadge,
  children,
}: {
  account: Promise<AccountInfo | null>;
  /** Pass `<DemoBadge />` when the workspace holds demo data. */
  demoBadge?: ReactNode;
  children: ReactNode;
}) {
  return (
    <AccountProvider account={account}>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:bg-canvas focus:px-3 focus:py-2 focus:text-base focus:shadow-2"
      >
        Skip to content
      </a>
      <div className="min-h-dvh min-[768px]:grid min-[768px]:grid-cols-[64px_minmax(0,1fr)] min-[1180px]:grid-cols-[240px_minmax(0,1fr)]">
        <Sidebar />
        <div className="flex min-w-0 flex-col">
          <TopBar demoBadge={demoBadge} />
          <OfflineBanner />
          <main
            id="main"
            className="mx-auto w-full max-w-[1244px] px-4 pt-6 pb-[calc(96px+env(safe-area-inset-bottom))] min-[768px]:px-5 min-[768px]:pb-12 min-[1180px]:px-8"
          >
            {children}
          </main>
        </div>
      </div>
      <BottomBar />
      <CommandPalette />
      <ShortcutListener />
      <Suspense fallback={null}>
        <Phase2Commands />
      </Suspense>
    </AccountProvider>
  );
}

