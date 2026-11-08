import "@testing-library/jest-dom/vitest";
import { vi } from "vitest";

// Node-environment tests (roles.integration) have no window.
if (typeof window !== "undefined") {
  Object.defineProperty(window, "scrollTo", {
    writable: true,
    value: () => {},
  });

  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => {},
    }),
  });
}

// AppNav now carries the bell, which imports the notification server functions; page tests that mock @tanstack/react-start without createMiddleware would fail to load them.
// NOTE: this applies to EVERY test file (setupFiles). A test that needs the real module calls vi.unmock("@/lib/notifications.functions") before importing it, or
// registers its own vi.mock("@/lib/notifications.functions", ...) (notification-bell.test.tsx does the latter, with its own fns).
vi.mock("@/lib/notifications.functions", () => ({ getNotifications: vi.fn(async () => ({ alerts: [], seen: [], partial: false })), markNotificationsSeen: vi.fn(async () => undefined) }));
