/**
 * The server sends the sign-in form before React can answer it. A click in that
 * window is a native POST: the page comes back empty and nobody signed in. The
 * end-to-end suite waits for the mark proved here (`tests/e2e/helpers/test.ts`).
 */
import { act } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

import { LoginForm } from "./LoginForm";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (value: string) => value }));
vi.mock("@/app/actions/auth/signInWithPassword", () => ({ signInWithPassword: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));

const NOT_READY = "form[data-formulario-de-login]:not([data-hidratado])";
let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

it("marks the form as ready only once React answers it", async () => {
  const box = document.createElement("div");
  box.innerHTML = renderToString(<LoginForm />);
  document.body.append(box);
  expect(box.querySelector(NOT_READY)).not.toBeNull();

  const errors: unknown[] = [];
  await act(async () => {
    root = hydrateRoot(box, <LoginForm />, { onRecoverableError: (error) => errors.push(error) });
  });

  expect(box.querySelector("form[data-formulario-de-login][data-hidratado]")).not.toBeNull();
  expect(box.querySelector(NOT_READY)).toBeNull();
  expect(errors).toEqual([]);
});
