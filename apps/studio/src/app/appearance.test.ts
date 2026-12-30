// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { APPEARANCE_STORAGE_KEY, readAppearance, useAppearance } from "./appearance";
import { renderHook } from "./render-hook";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  delete document.documentElement.dataset.appearance;
});

it("follows system changes, respects a saved override, and resumes following the system", () => {
  let dark = false;
  const media = new EventTarget();
  Object.defineProperty(media, "matches", { get: () => dark });
  vi.spyOn(window, "matchMedia").mockReturnValue(media as unknown as MediaQueryList);
  const change = (next: boolean) => act(() => { dark = next; media.dispatchEvent(new Event("change")); });
  const { result, unmount } = renderHook(useAppearance);
  expect(result.current).toMatchObject({ appearance: "system", resolvedAppearance: "light" });
  change(true);
  expect(result.current.resolvedAppearance).toBe("dark");
  act(() => result.current.setAppearance("light"));
  expect(readAppearance()).toBe("light");
  expect(document.documentElement.dataset.appearance).toBe("light");
  change(false);
  change(true);
  expect(result.current.resolvedAppearance).toBe("light");
  unmount();
  const next = renderHook(useAppearance);
  expect(next.result.current).toMatchObject({ appearance: "light", resolvedAppearance: "light" });
  act(() => next.result.current.setAppearance("system"));
  expect(next.result.current.resolvedAppearance).toBe("dark");
  change(false);
  expect(next.result.current.resolvedAppearance).toBe("light");
  next.unmount();
});

it("ignores an invalid preference", () => {
  localStorage.setItem(APPEARANCE_STORAGE_KEY, "sepia");
  expect(readAppearance()).toBe("system");
});
