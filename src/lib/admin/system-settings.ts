import "server-only";
import { DRIVE_FOLDER_ID_RE } from "@/config/env";
import { isPlaceholderDriveConfig } from "@/lib/drive/adapter";
import type { SystemSettingsSummary } from "./settings";

function extractSenderDomain(emailFrom: string): string | null {
    const trimmed = emailFrom.trim();
    const angleMatch = /<([^<>]+)>\s*$/.exec(trimmed);
    const addrSpec = (angleMatch ? angleMatch[1] : trimmed).trim();
    const atIndex = addrSpec.lastIndexOf("@");
    if (atIndex <= 0 || atIndex === addrSpec.length - 1) {
        return null;
    }
    const domain = addrSpec.slice(atIndex + 1).trim().toLowerCase().replace(/\.$/, "");
    if (!domain || /\s/.test(domain)) {
        return null;
    }
    return domain;
}

export function isResendSandboxSender(
    emailProvider: "console" | "resend" | "smtp",
    emailFrom: string,
): boolean {
    if (emailProvider !== "resend") {
        return false;
    }
    const domain = extractSenderDomain(emailFrom);
    return domain === "resend.dev" || Boolean(domain?.endsWith(".resend.dev"));
}

function nonEmpty(value: string | undefined): string | null {
    const trimmed = value?.trim();
    return trimmed ? trimmed : null;
}

export function buildSystemSettingsSummary(
    source: Record<string, string | undefined> = process.env,
): SystemSettingsSummary {
    const rawProvider = source.EMAIL_PROVIDER?.trim().toLowerCase();
    const emailProvider: "console" | "resend" | "smtp" =
        rawProvider === "resend" || rawProvider === "smtp" ? rawProvider : "console";

    const rawShareMode = source.DRIVE_SHARE_MODE?.trim().toLowerCase();
    const driveShareMode: "domain" | "unlisted" =
        rawShareMode === "unlisted" ? "unlisted" : "domain";

    const parsedBytes = Number(source.MAX_UPLOAD_SIZE_BYTES);
    const maxUploadSizeBytes =
        Number.isFinite(parsedBytes) && parsedBytes > 0 ? Math.trunc(parsedBytes) : 15_728_640;

    const driveRootFolderId = nonEmpty(source.GOOGLE_DRIVE_ROOT_FOLDER_ID);
    const driveConfigured =
        !isPlaceholderDriveConfig(source) &&
        Boolean(driveRootFolderId && DRIVE_FOLDER_ID_RE.test(driveRootFolderId));

    const emailFrom = nonEmpty(source.EMAIL_FROM) ?? "SYComP OMS <no-reply@sycomp.local>";

    const emailTransportConfigured =
        emailProvider === "console"
            ? true
            : emailProvider === "resend"
              ? Boolean(nonEmpty(source.RESEND_API_KEY))
              : Boolean(
                    nonEmpty(source.SMTP_HOST) &&
                        nonEmpty(source.SMTP_PORT) &&
                        nonEmpty(source.SMTP_USER) &&
                        nonEmpty(source.SMTP_PASS),
                );

    const otpSecret = nonEmpty(source.OTP_HMAC_SECRET);
    const uploadSecret = nonEmpty(source.UPLOAD_INTENT_SECRET);

    return {
        runtime: {
            appUrl: nonEmpty(source.APP_URL) ?? "http://localhost:3000",
            universityEmailDomain: nonEmpty(source.UNIVERSITY_EMAIL_DOMAIN)?.toLowerCase() ?? null,
            emailProvider,
            emailFrom,
            emailSenderSandbox: isResendSandboxSender(emailProvider, emailFrom),
            driveShareMode,
            maxUploadSizeBytes,
        },
        integrations: {
            databaseConnected: true,
            driveConfigured,
            emailTransportConfigured,
            otpSecretConfigured: Boolean(otpSecret && otpSecret.length >= 32),
            uploadIntentSecretConfigured: Boolean(uploadSecret && uploadSecret.length >= 32),
        },
    };
}
