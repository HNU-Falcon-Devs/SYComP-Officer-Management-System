import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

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
