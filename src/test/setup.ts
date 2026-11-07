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
// notification-bell.test.tsx replaces this with its own mock.
vi.mock("@/lib/notifications.functions", () => ({ getNotifications: vi.fn(async () => ({ alerts: [], seen: [], partial: false })), markNotificationsSeen: vi.fn(async () => undefined) }));
