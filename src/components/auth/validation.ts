export interface AuthFormValidationResult<K extends string> {
    summary: string;
    fieldErrors: Partial<Record<K, string>>;
    firstInvalidId: string;
}

const SIX_DIGIT_OTP_RE = /^\d{6}$/;

function finalizeResult<K extends string>(
    fieldErrors: Partial<Record<K, string>>,
    orderedFields: readonly { key: K; id: string }[],
    multipleSummary: string,
): AuthFormValidationResult<K> | null {
    let firstInvalidId: string | null = null;
    let firstErrorMessage: string | null = null;
    let errorCount = 0;

    for (const field of orderedFields) {
        const message = fieldErrors[field.key];
        if (!message) continue;
        errorCount += 1;
        if (firstInvalidId === null) {
            firstInvalidId = field.id;
            firstErrorMessage = message;
        }
    }

    if (errorCount === 0 || firstInvalidId === null || firstErrorMessage === null) {
        return null;
    }

    return {
        summary: errorCount === 1 ? firstErrorMessage : multipleSummary,
        fieldErrors,
        firstInvalidId,
    };
}

export function validateLoginForm(input: {
    studentIdNumber: string;
    password: string;
}): AuthFormValidationResult<"studentIdNumber" | "password"> | null {
    const fieldErrors: Partial<Record<"studentIdNumber" | "password", string>> = {};
    if (!input.studentIdNumber.trim()) {
        fieldErrors.studentIdNumber = "Enter your Student ID number.";
    }
    // Passwords are never trimmed so intentional leading/trailing spaces match the server.
    if (!input.password) {
        fieldErrors.password = "Enter your password.";
    }

    return finalizeResult(
        fieldErrors,
        [
            { key: "studentIdNumber", id: "student-id" },
            { key: "password", id: "password" },
        ],
        "Enter your Student ID number and password.",
    );
}

export function validateResetRequestForm(input: {
    studentIdNumber: string;
    email: string;
    universityDomain: string;
}): AuthFormValidationResult<"studentIdNumber" | "email"> | null {
    const fieldErrors: Partial<Record<"studentIdNumber" | "email", string>> = {};
    if (!input.studentIdNumber.trim()) {
        fieldErrors.studentIdNumber = "Enter your Student ID number.";
    }
    if (!input.email.trim()) {
        fieldErrors.email = `Enter your verified @${input.universityDomain} email.`;
    }

    return finalizeResult(
        fieldErrors,
        [
            { key: "studentIdNumber", id: "reset-student-id" },
            { key: "email", id: "reset-email" },
        ],
        `Enter your Student ID number and verified @${input.universityDomain} email.`,
    );
}

export function validateResetConfirmForm(input: {
    code: string;
    newPassword: string;
    confirmPassword: string;
}): AuthFormValidationResult<"code" | "newPassword" | "confirmPassword"> | null {
    const fieldErrors: Partial<Record<"code" | "newPassword" | "confirmPassword", string>> = {};
    const trimmedCode = input.code.trim();

    if (!trimmedCode) {
        fieldErrors.code = "Enter the 6-digit verification code sent to your email.";
    } else if (!SIX_DIGIT_OTP_RE.test(trimmedCode)) {
        fieldErrors.code = "Verification code must be a 6-digit number.";
    }
    if (!input.newPassword) {
        fieldErrors.newPassword = "Enter a new password.";
    }
    if (!input.confirmPassword) {
        fieldErrors.confirmPassword = "Confirm your new password.";
    }

    const requiredResult = finalizeResult(
        fieldErrors,
        [
            { key: "code", id: "reset-otp" },
            { key: "newPassword", id: "reset-new-password" },
            { key: "confirmPassword", id: "reset-confirm-password" },
        ],
        "Complete all required fields before resetting your password.",
    );
    if (requiredResult) {
        return requiredResult;
    }

    if (input.newPassword !== input.confirmPassword) {
        return {
            summary: "New password and confirmation do not match.",
            fieldErrors: { confirmPassword: "New password and confirmation do not match." },
            firstInvalidId: "reset-confirm-password",
        };
    }

    return null;
}

export function validateEmailOtpRequestForm(input: {
    email: string;
    universityDomain: string;
}): AuthFormValidationResult<"email"> | null {
    if (!input.email.trim()) {
        const message = `Enter your official @${input.universityDomain} university email.`;
        return {
            summary: message,
            fieldErrors: { email: message },
            firstInvalidId: "bind-email",
        };
    }
    return null;
}

export function validateEmailOtpVerifyForm(input: {
    otpCode: string;
    targetEmail: string;
}): AuthFormValidationResult<"otpCode"> | null {
    const trimmedCode = input.otpCode.trim();
    if (!trimmedCode) {
        const message = `Enter the 6-digit verification code sent to ${input.targetEmail || "your university email"}.`;
        return {
            summary: message,
            fieldErrors: { otpCode: message },
            firstInvalidId: "bind-otp",
        };
    }
    if (!SIX_DIGIT_OTP_RE.test(trimmedCode)) {
        const message = "Verification code must be a 6-digit number.";
        return {
            summary: message,
            fieldErrors: { otpCode: message },
            firstInvalidId: "bind-otp",
        };
    }
    return null;
}

export function validatePasswordChangeForm(input: {
    currentPassword: string;
    newPassword: string;
    confirmPassword: string;
}): AuthFormValidationResult<"currentPassword" | "newPassword" | "confirmPassword"> | null {
    const fieldErrors: Partial<
        Record<"currentPassword" | "newPassword" | "confirmPassword", string>
    > = {};

    if (!input.currentPassword) {
        fieldErrors.currentPassword = "Enter your current password.";
    }
    if (!input.newPassword) {
        fieldErrors.newPassword = "Enter a new password.";
    }
    if (!input.confirmPassword) {
        fieldErrors.confirmPassword = "Confirm your new password.";
    }

    const requiredResult = finalizeResult(
        fieldErrors,
        [
            { key: "currentPassword", id: "current-password" },
            { key: "newPassword", id: "new-password" },
            { key: "confirmPassword", id: "confirm-new-password" },
        ],
        "Complete all required password fields.",
    );
    if (requiredResult) {
        return requiredResult;
    }

    if (input.newPassword !== input.confirmPassword) {
        return {
            summary: "New password and confirmation do not match.",
            fieldErrors: { confirmPassword: "New password and confirmation do not match." },
            firstInvalidId: "confirm-new-password",
        };
    }

    return null;
}
