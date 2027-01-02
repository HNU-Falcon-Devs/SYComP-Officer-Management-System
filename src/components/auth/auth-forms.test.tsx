import { isValidElement, type ChangeEvent, type FormEvent, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

interface HookSlotState {
    values: unknown[];
    cursor: number;
}

const hookRuntime: { active: HookSlotState | null } = { active: null };

vi.mock("react", async (importOriginal) => {
    const actual = await importOriginal<typeof import("react")>();

    function useState<T>(initialState: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] {
        const state = hookRuntime.active;
        if (!state) {
            return actual.useState(initialState);
        }
        const index = state.cursor++;
        if (!(index in state.values)) {
            state.values[index] =
                typeof initialState === "function"
                    ? (initialState as () => T)()
                    : initialState;
        }
        const setState = (next: T | ((prev: T) => T)) => {
            const current = state.values[index] as T;
            state.values[index] =
                typeof next === "function" ? (next as (prev: T) => T)(current) : next;
        };
        return [state.values[index] as T, setState];
    }

    function useRef<T>(initialValue: T): { current: T } {
        const state = hookRuntime.active;
        if (!state) {
            return actual.useRef(initialValue);
        }
        const index = state.cursor++;
        if (!(index in state.values)) {
            state.values[index] = { current: initialValue };
        }
        return state.values[index] as { current: T };
    }

    return {
        ...actual,
        default: actual,
        useState,
        useRef,
    };
});

vi.mock("sonner", () => ({
    toast: {
        success: vi.fn(),
        error: vi.fn(),
    },
}));

vi.mock("next/navigation", () => ({
    useRouter: () => ({
        push: vi.fn(),
        replace: vi.fn(),
        refresh: vi.fn(),
    }),
}));

import type { SessionActorDto } from "@/lib/auth/dto";
import { AccountSecurityForms } from "./account-security-forms";
import { ForgotPasswordForm } from "./forgot-password-form";
import { LoginForm } from "./login-form";
import { PasswordInput } from "./password-input";
import {
    validateEmailOtpRequestForm,
    validateEmailOtpVerifyForm,
    validateLoginForm,
    validatePasswordChangeForm,
    validateResetConfirmForm,
    validateResetRequestForm,
} from "./validation";

const SAMPLE_ACTOR: SessionActorDto = {
    id: "11111111-1111-4111-8111-111111111111",
    studentIdNumber: "2024-0001",
    fullName: "Juan Dela Cruz",
    universityEmail: null,
    emailVerified: false,
    mustChangePassword: true,
    systemRole: "MEMBER",
    accountStatus: "ACTIVE",
};

describe("auth form validation helpers", () => {
    it("validates login credentials without trimming password whitespace", () => {
        expect(validateLoginForm({ studentIdNumber: "  ", password: "" })).toEqual({
            summary: "Enter your Student ID number and password.",
            fieldErrors: {
                studentIdNumber: "Enter your Student ID number.",
                password: "Enter your password.",
            },
            firstInvalidId: "student-id",
        });

        expect(validateLoginForm({ studentIdNumber: "", password: "secret" })).toEqual({
            summary: "Enter your Student ID number.",
            fieldErrors: { studentIdNumber: "Enter your Student ID number." },
            firstInvalidId: "student-id",
        });

        expect(validateLoginForm({ studentIdNumber: "2024-0001", password: "" })).toEqual({
            summary: "Enter your password.",
            fieldErrors: { password: "Enter your password." },
            firstInvalidId: "password",
        });

        expect(validateLoginForm({ studentIdNumber: "2024-0001", password: " " })).toBeNull();
    });

    it("validates forgot-password step 1 requests", () => {
        expect(
            validateResetRequestForm({
                studentIdNumber: " ",
                email: " ",
                universityDomain: "hnu.edu.ph",
            }),
        ).toEqual({
            summary: "Enter your Student ID number and verified @hnu.edu.ph email.",
            fieldErrors: {
                studentIdNumber: "Enter your Student ID number.",
                email: "Enter your verified @hnu.edu.ph email.",
            },
            firstInvalidId: "reset-student-id",
        });

        expect(
            validateResetRequestForm({
                studentIdNumber: "2024-0001",
                email: "",
                universityDomain: "hnu.edu.ph",
            }),
        ).toEqual({
            summary: "Enter your verified @hnu.edu.ph email.",
            fieldErrors: { email: "Enter your verified @hnu.edu.ph email." },
            firstInvalidId: "reset-email",
        });

        expect(
            validateResetRequestForm({
                studentIdNumber: "2024-0001",
                email: "juan@hnu.edu.ph",
                universityDomain: "hnu.edu.ph",
            }),
        ).toBeNull();
    });

    it("validates forgot-password step 2 empty fields and OTP format before password mismatch", () => {
        expect(
            validateResetConfirmForm({ code: "", newPassword: "", confirmPassword: "" }),
        ).toEqual({
            summary: "Complete all required fields before resetting your password.",
            fieldErrors: {
                code: "Enter the 6-digit verification code sent to your email.",
                newPassword: "Enter a new password.",
                confirmPassword: "Confirm your new password.",
            },
            firstInvalidId: "reset-otp",
        });

        expect(
            validateResetConfirmForm({
                code: "123",
                newPassword: "Password123",
                confirmPassword: "Password123",
            }),
        ).toEqual({
            summary: "Verification code must be a 6-digit number.",
            fieldErrors: { code: "Verification code must be a 6-digit number." },
            firstInvalidId: "reset-otp",
        });

        expect(
            validateResetConfirmForm({
                code: "123456",
                newPassword: "Password123",
                confirmPassword: "Password456",
            }),
        ).toEqual({
            summary: "New password and confirmation do not match.",
            fieldErrors: { confirmPassword: "New password and confirmation do not match." },
            firstInvalidId: "reset-confirm-password",
        });

        expect(
            validateResetConfirmForm({
                code: " 123456 ",
                newPassword: "Password123",
                confirmPassword: "Password123",
            }),
        ).toBeNull();
    });

    it("validates account email binding OTP request and verification forms", () => {
        expect(
            validateEmailOtpRequestForm({ email: "   ", universityDomain: "hnu.edu.ph" }),
        ).toEqual({
            summary: "Enter your official @hnu.edu.ph university email.",
            fieldErrors: { email: "Enter your official @hnu.edu.ph university email." },
            firstInvalidId: "bind-email",
        });

        expect(
            validateEmailOtpRequestForm({
                email: "juan@hnu.edu.ph",
                universityDomain: "hnu.edu.ph",
            }),
        ).toBeNull();

        expect(
            validateEmailOtpVerifyForm({ otpCode: "", targetEmail: "juan@hnu.edu.ph" }),
        ).toEqual({
            summary: "Enter the 6-digit verification code sent to juan@hnu.edu.ph.",
            fieldErrors: {
                otpCode: "Enter the 6-digit verification code sent to juan@hnu.edu.ph.",
            },
            firstInvalidId: "bind-otp",
        });

        expect(
            validateEmailOtpVerifyForm({ otpCode: "12ab56", targetEmail: "juan@hnu.edu.ph" }),
        ).toEqual({
            summary: "Verification code must be a 6-digit number.",
            fieldErrors: { otpCode: "Verification code must be a 6-digit number." },
            firstInvalidId: "bind-otp",
        });

        expect(
            validateEmailOtpVerifyForm({ otpCode: "654321", targetEmail: "juan@hnu.edu.ph" }),
        ).toBeNull();
    });

    it("validates password change empty fields before mismatch", () => {
        expect(
            validatePasswordChangeForm({
                currentPassword: "",
                newPassword: "",
                confirmPassword: "",
            }),
        ).toEqual({
            summary: "Complete all required password fields.",
            fieldErrors: {
                currentPassword: "Enter your current password.",
                newPassword: "Enter a new password.",
                confirmPassword: "Confirm your new password.",
            },
            firstInvalidId: "current-password",
        });

        expect(
            validatePasswordChangeForm({
                currentPassword: "oldPassword1",
                newPassword: "newPassword1",
                confirmPassword: "newPassword2",
            }),
        ).toEqual({
            summary: "New password and confirmation do not match.",
            fieldErrors: { confirmPassword: "New password and confirmation do not match." },
            firstInvalidId: "confirm-new-password",
        });

        expect(
            validatePasswordChangeForm({
                currentPassword: "oldPassword1",
                newPassword: "newPassword1",
                confirmPassword: "newPassword1",
            }),
        ).toBeNull();
    });
});

describe("accessible 44px PasswordInput and auth form markup", () => {
    it("renders PasswordInput with 44px target classes and ARIA toggle metadata", () => {
        const html = renderToStaticMarkup(
            <PasswordInput id="sample-password" fieldLabel="sample password" />,
        );

        expect(html).toContain('type="password"');
        expect(html).toContain("min-h-11");
        expect(html).toContain("sm:min-h-11");
        expect(html).toContain("w-11");
        expect(html).toContain('type="button"');
        expect(html).toContain('aria-label="Show sample password"');
        expect(html).toContain('aria-pressed="false"');
        expect(html).toContain('aria-controls="sample-password"');
    });

    it("renders accessible password toggles on LoginForm and AccountSecurityForms", () => {
        const loginHtml = renderToStaticMarkup(<LoginForm />);
        expect(loginHtml).toContain('aria-label="Show password"');
        expect(loginHtml).toContain('aria-controls="password"');
        expect(loginHtml).toContain('aria-pressed="false"');
        expect(loginHtml).toContain("min-h-11");
        expect(loginHtml).toContain("sm:min-h-11");

        const accountHtml = renderToStaticMarkup(
            <AccountSecurityForms actor={SAMPLE_ACTOR} universityDomain="hnu.edu.ph" />,
        );
        expect(accountHtml).toContain('aria-label="Show current password"');
        expect(accountHtml).toContain('aria-controls="current-password"');
        expect(accountHtml).toContain('aria-label="Show new password"');
        expect(accountHtml).toContain('aria-controls="new-password"');
        expect(accountHtml).toContain('aria-label="Show confirm new password"');
        expect(accountHtml).toContain('aria-controls="confirm-new-password"');

        const forgotHtml = renderToStaticMarkup(
            <ForgotPasswordForm universityDomain="hnu.edu.ph" />,
        );
        expect(forgotHtml).toContain('id="reset-student-id"');
        expect(forgotHtml).toContain('id="reset-email"');
    });
});

type AnyElementProps = { children?: ReactNode; [key: string]: unknown };
type ElementWithProps = ReactElement<AnyElementProps>;

function createHookRenderer<T>(renderFn: () => T): () => T {
    const state: HookSlotState = { values: [], cursor: 0 };
    return () => {
        const previous = hookRuntime.active;
        state.cursor = 0;
        hookRuntime.active = state;
        try {
            return renderFn();
        } finally {
            hookRuntime.active = previous;
        }
    };
}

function findElements(
    node: ReactNode,
    predicate: (element: ElementWithProps) => boolean,
): ElementWithProps[] {
    const matches: ElementWithProps[] = [];
    const visit = (current: ReactNode) => {
        if (Array.isArray(current)) {
            for (const child of current) {
                visit(child);
            }
            return;
        }
        if (!isValidElement<AnyElementProps>(current)) {
            return;
        }
        if (predicate(current)) {
            matches.push(current);
        }
        visit(current.props.children as ReactNode);
    };
    visit(node);
    return matches;
}

function getElementById(tree: ReactNode, id: string): ElementWithProps | undefined {
    return findElements(tree, (el) => el.props.id === id)[0];
}

function textContent(node: ReactNode): string {
    if (typeof node === "string" || typeof node === "number") {
        return String(node);
    }
    if (Array.isArray(node)) {
        return node.map(textContent).join("");
    }
    if (isValidElement<AnyElementProps>(node)) {
        return textContent(node.props.children as ReactNode);
    }
    return "";
}

function setInputValue(tree: ReactNode, id: string, value: string): void {
    const element = getElementById(tree, id);
    expect(element, `Expected input #${id}`).toBeDefined();
    const onChange = element!.props.onChange as ((event: ChangeEvent<HTMLInputElement>) => void) | undefined;
    expect(onChange, `Expected onChange on #${id}`).toBeTypeOf("function");
    onChange!({ target: { value } } as ChangeEvent<HTMLInputElement>);
}

function submitForm(form: ElementWithProps | undefined): Promise<void> {
    expect(form, "Expected form element").toBeDefined();
    const onSubmit = form!.props.onSubmit as
        | ((event: FormEvent<HTMLFormElement>) => void | Promise<void>)
        | undefined;
    expect(onSubmit, "Expected onSubmit handler").toBeTypeOf("function");
    return Promise.resolve(onSubmit!({ preventDefault: vi.fn() } as unknown as FormEvent<HTMLFormElement>));
}

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
    });
}

describe("auth form stateful transitions", () => {
    afterEach(() => {
        hookRuntime.active = null;
        vi.unstubAllGlobals();
    });

    it("disables Resend code and keeps Step 2 stable while password reset confirm is in flight", async () => {
        let resolveConfirm!: (response: Response) => void;
        const confirmPromise = new Promise<Response>((resolve) => {
            resolveConfirm = resolve;
        });

        const fetchMock = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(jsonResponse({ data: { message: "Code sent." } }))
            .mockReturnValueOnce(confirmPromise);
        vi.stubGlobal("fetch", fetchMock);

        const render = createHookRenderer(() =>
            ForgotPasswordForm({ universityDomain: "hnu.edu.ph" }),
        );

        let tree = render();
        setInputValue(tree, "reset-student-id", "2024-0001");
        setInputValue(tree, "reset-email", "juan@hnu.edu.ph");
        tree = render();
        await submitForm(findElements(tree, (el) => el.type === "form")[0]);

        tree = render();
        expect(getElementById(tree, "reset-otp")).toBeDefined();
        const getStep2Buttons = (node: ReactNode) => {
            const buttons = findElements(
                node,
                (el) => el.props.type === "button" || el.props.type === "submit",
            );
            return {
                resend: buttons.find((el) => el.props.type === "button" && textContent(el.props.children) === "Resend code"),
                submit: buttons.find((el) => el.props.type === "submit"),
            };
        };

        let buttons = getStep2Buttons(tree);
        expect(buttons.resend?.props.disabled).toBe(false);
        expect(buttons.submit?.props.disabled).toBe(false);

        setInputValue(tree, "reset-otp", "123456");
        setInputValue(tree, "reset-new-password", "Password123");
        setInputValue(tree, "reset-confirm-password", "Password123");
        tree = render();

        const pendingSubmit = submitForm(findElements(tree, (el) => el.type === "form")[0]);

        tree = render();
        buttons = getStep2Buttons(tree);
        expect(buttons.resend?.props.disabled).toBe(true);
        expect(buttons.submit?.props.disabled).toBe(true);
        expect(textContent(buttons.submit?.props.children)).toBe("Updating...");

        const resendOnClick = buttons.resend?.props.onClick as (() => void) | undefined;
        resendOnClick?.();
        tree = render();
        expect(getElementById(tree, "reset-otp")).toBeDefined();
        expect(getElementById(tree, "reset-student-id")).toBeUndefined();

        resolveConfirm(jsonResponse({ error: { message: "Invalid code." } }, 400));
        await pendingSubmit;

        tree = render();
        const alerts = findElements(tree, (el) => el.props.role === "alert");
        expect(alerts.map(textContent).join(" ")).toContain("Invalid code.");

        buttons = getStep2Buttons(tree);
        expect(buttons.resend?.props.disabled).toBe(false);
        expect(buttons.submit?.props.disabled).toBe(false);

        (buttons.resend?.props.onClick as (() => void) | undefined)?.();
        tree = render();
        expect(getElementById(tree, "reset-student-id")).toBeDefined();
        expect(findElements(tree, (el) => el.props.role === "alert")).toHaveLength(0);
    });

    it("clears stale OTP verification errors when resending a code to an updated email", async () => {
        const fetchMock = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(jsonResponse({ data: { targetEmail: "first@hnu.edu.ph" } }))
            .mockResolvedValueOnce(jsonResponse({ data: { targetEmail: "second@hnu.edu.ph" } }));
        vi.stubGlobal("fetch", fetchMock);

        const render = createHookRenderer(() =>
            AccountSecurityForms({ actor: SAMPLE_ACTOR, universityDomain: "hnu.edu.ph" }),
        );

        let tree = render();
        setInputValue(tree, "bind-email", "first@hnu.edu.ph");
        tree = render();
        await submitForm(findElements(tree, (el) => el.type === "form")[0]);

        tree = render();
        const verifyForm = findElements(tree, (el) => el.type === "form")[1];
        await submitForm(verifyForm);

        tree = render();
        expect(textContent(getElementById(tree, "bind-otp-error")?.props.children)).toBe(
            "Enter the 6-digit verification code sent to first@hnu.edu.ph.",
        );
        expect(getElementById(tree, "bind-otp")?.props["aria-invalid"]).toBe(true);

        setInputValue(tree, "bind-email", "second@hnu.edu.ph");
        tree = render();
        await submitForm(findElements(tree, (el) => el.type === "form")[0]);

        tree = render();
        expect(getElementById(tree, "bind-otp-error")).toBeUndefined();
        expect(getElementById(tree, "bind-otp")?.props["aria-invalid"]).toBe(false);
        expect(getElementById(tree, "bind-otp")?.props["aria-describedby"]).toBeUndefined();
        const alerts = findElements(tree, (el) => el.props.role === "alert");
        expect(alerts.some((el) => textContent(el).includes("first@hnu.edu.ph"))).toBe(false);
        const otpLabel = findElements(
            tree,
            (el) => el.type === "label" && el.props.htmlFor === "bind-otp",
        )[0];
        expect(textContent(otpLabel)).toContain("second@hnu.edu.ph");
    });
});
