import { type FormHTMLAttributes, type ReactElement, type RefObject } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IdentityField, IdentityForm } from "@/components/identity-form";
import { getMessages } from "@/lib/i18n";

const harness = vi.hoisted(() => ({ cursor: 0, states: [] as unknown[], effects: [] as Array<() => void>, clearState: vi.fn(), refresh: vi.fn(), replace: vi.fn(), finishReauthentication: vi.fn() }));

vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useState: (initial: unknown) => {
    const index = harness.cursor++;
    if (!(index in harness.states)) harness.states[index] = initial;
    return [harness.states[index], (next: unknown) => { harness.states[index] = typeof next === "function" ? next(harness.states[index]) : next; }];
  },
  useRef: (initial: unknown) => ({ current: initial }),
  useId: () => "identity-feedback-test",
  useEffect: (effect: () => void) => { harness.effects.push(effect); },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: harness.refresh, replace: harness.replace }) }));
vi.mock("@/app/account/actions", () => ({ finishReauthenticationAction: harness.finishReauthentication }));
vi.mock("@/lib/client/browser-state-cleanup", () => ({ clearAccountBrowserState: harness.clearState }));

const NativeFormData = FormData;

beforeEach(() => {
  harness.cursor = 0;
  harness.states = [];
  harness.effects = [];
  harness.clearState.mockReset();
  harness.refresh.mockReset();
  harness.replace.mockReset();
  harness.finishReauthentication.mockReset().mockResolvedValue(undefined);
});
afterEach(() => vi.unstubAllGlobals());

describe("identity password confirmation feedback", () => {
  it("clears browser state before finishing reauthentication and never refreshes the revoked route", async () => {
    const order: string[] = [];
    harness.clearState.mockImplementation(() => { order.push("clear"); });
    harness.finishReauthentication.mockImplementation(async () => { order.push("finish"); });
    vi.stubGlobal("FormData", class extends NativeFormData { constructor() { super(); } });
    const form = IdentityForm({ action: async () => ({ ok: true, data: { reauthenticate: true } }), labels: getMessages("zh-CN").identity, submitLabel: "Submit" });
    const event = { preventDefault: vi.fn(), currentTarget: { reset: vi.fn() } } as unknown as Parameters<NonNullable<FormHTMLAttributes<HTMLFormElement>["onSubmit"]>>[0];
    await form.props.onSubmit!(event);
    expect(order).toEqual(["clear", "finish"]);
    expect(harness.refresh).not.toHaveBeenCalled();
    expect(harness.replace).not.toHaveBeenCalled();
  });

  it("associates a mismatch with the confirmation field, focuses it, and clears the error when edited", async () => {
    const labels = getMessages("zh-CN").identity;
    const action = vi.fn().mockResolvedValue({ ok: true, data: { message: "saved" } });
    const confirmation = { focus: vi.fn() };
    const formNode = { querySelector: vi.fn().mockReturnValue(confirmation), reset: vi.fn() };
    let confirmationValue = "different-password";
    vi.stubGlobal("FormData", class extends NativeFormData {
      constructor() { super(); this.set("newPassword", "new-password"); this.set("confirmPassword", confirmationValue); }
    });
    function render() {
      harness.cursor = 0;
      harness.effects = [];
      const form = IdentityForm({ action, labels, comparePasswords: true, submitLabel: labels.changePassword, children: <>
        <IdentityField label={labels.newPassword} name="newPassword" type="password" />
        <IdentityField label={labels.confirmPassword} name="confirmPassword" type="password" />
      </> }) as ReactElement<FormHTMLAttributes<HTMLFormElement> & { ref?: RefObject<HTMLFormElement | null> }>;
      if (form.props.ref) form.props.ref.current = formNode as unknown as HTMLFormElement;
      const markup = renderToStaticMarkup(form);
      for (const effect of harness.effects) effect();
      return { form, markup };
    }
    const event = { preventDefault: vi.fn(), currentTarget: formNode } as unknown as Parameters<NonNullable<FormHTMLAttributes<HTMLFormElement>["onSubmit"]>>[0];
    await render().form.props.onSubmit!(event);
    const mismatch = render();
    expect(action).not.toHaveBeenCalled();
    expect(mismatch.markup).toMatch(/<input[^>]*aria-invalid="true"[^>]*name="confirmPassword"/);
    const description = mismatch.markup.match(/aria-describedby="([^"]+)"/)?.[1];
    expect(description).toBeTruthy();
    expect(mismatch.markup).toContain(`id="${description}"`);
    expect(mismatch.markup).toContain(labels.passwordMismatch);
    expect(confirmation.focus).toHaveBeenCalledOnce();
    mismatch.form.props.onInput!({ target: { name: "confirmPassword" } } as unknown as Parameters<NonNullable<FormHTMLAttributes<HTMLFormElement>["onInput"]>>[0]);
    confirmationValue = "new-password";
    const corrected = render();
    expect(corrected.markup).not.toContain('aria-invalid="true"');
    expect(corrected.markup).not.toContain(labels.passwordMismatch);
    await corrected.form.props.onSubmit!(event);
    expect(action).toHaveBeenCalledOnce();
    expect(formNode.reset).toHaveBeenCalledOnce();
  });
});
