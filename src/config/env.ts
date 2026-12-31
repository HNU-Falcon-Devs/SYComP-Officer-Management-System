import { z } from "zod";

const postgresUrlSchema = z
    .string()
    .trim()
    .pipe(
        z.url({
            protocol: /^postgres(ql)?$/,
            error: "Must be a valid PostgreSQL connection URL (postgres:// or postgresql://)",
        }),
    );

const httpUrlSchema = z
    .string()
    .trim()
    .pipe(
        z.url({
            protocol: /^https?$/,
            error: "Must be a valid http:// or https:// URL",
        }),
    );

const optionalNonEmptyString = z.preprocess(
    (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
    z.string().trim().min(1).optional(),
);

const BASE64URL_UNPADDED_RE = /^[A-Za-z0-9_-]+$/;
const MAILTO_SUBJECT_RE = /^mailto:[^\s@]+@[^\s@]+\.[^\s@]+$/i;
export const DRIVE_FOLDER_ID_RE = /^(?:root|[A-Za-z0-9_-]{8,128})$/;

function isValidBase64UrlByteLength(value: string, expectedBytes: number): boolean {
    if (!BASE64URL_UNPADDED_RE.test(value)) {
        return false;
    }
    const decoded = Buffer.from(value, "base64url");
    return decoded.length === expectedBytes && decoded.toString("base64url") === value;
}

function isValidVapidSubject(value: string): boolean {
    if (/\s/.test(value)) {
        return false;
    }
    if (MAILTO_SUBJECT_RE.test(value)) {
        return true;
    }
    try {
        return new URL(value).protocol === "https:";
    } catch {
        return false;
    }
}

export interface VapidConfig {
    publicKey: string;
    privateKey: string;
    subject: string;
}

const vapidRawSchema = z.object({
    VAPID_PUBLIC_KEY: optionalNonEmptyString,
    VAPID_PRIVATE_KEY: optionalNonEmptyString,
    VAPID_SUBJECT: optionalNonEmptyString,
});

function validateVapidFields(
    data: {
        VAPID_PUBLIC_KEY?: string;
        VAPID_PRIVATE_KEY?: string;
        VAPID_SUBJECT?: string;
    },
    ctx: z.RefinementCtx,
): void {
    const hasAny = Boolean(
        data.VAPID_PUBLIC_KEY || data.VAPID_PRIVATE_KEY || data.VAPID_SUBJECT,
    );
    if (!hasAny) {
        return;
    }

    if (!data.VAPID_PUBLIC_KEY) {
        ctx.addIssue({
            code: "custom",
            path: ["VAPID_PUBLIC_KEY"],
            message: "Required when any VAPID variable is configured",
        });
    } else if (!isValidBase64UrlByteLength(data.VAPID_PUBLIC_KEY, 65)) {
        ctx.addIssue({
            code: "custom",
            path: ["VAPID_PUBLIC_KEY"],
            message: "Must be a valid 65-byte unpadded base64url VAPID public key",
        });
    }

    if (!data.VAPID_PRIVATE_KEY) {
        ctx.addIssue({
            code: "custom",
            path: ["VAPID_PRIVATE_KEY"],
            message: "Required when any VAPID variable is configured",
        });
    } else if (!isValidBase64UrlByteLength(data.VAPID_PRIVATE_KEY, 32)) {
        ctx.addIssue({
            code: "custom",
            path: ["VAPID_PRIVATE_KEY"],
            message: "Must be a valid 32-byte unpadded base64url VAPID private key",
        });
    }

    if (!data.VAPID_SUBJECT) {
        ctx.addIssue({
            code: "custom",
            path: ["VAPID_SUBJECT"],
            message: "Required when any VAPID variable is configured",
        });
    } else if (!isValidVapidSubject(data.VAPID_SUBJECT)) {
        ctx.addIssue({
            code: "custom",
            path: ["VAPID_SUBJECT"],
            message: "Must be a valid mailto: address or https:// URL",
        });
    }
}

const vapidConfigSchema = vapidRawSchema.superRefine(validateVapidFields);

export const envSchema = z
    .object({
        // Supabase PostgreSQL (Drizzle / postgres-js)
        DATABASE_URL: postgresUrlSchema,
        DIRECT_DATABASE_URL: postgresUrlSchema,

        // App & Security
        APP_URL: httpUrlSchema.default("http://localhost:3000"),
        UNIVERSITY_EMAIL_DOMAIN: z
            .string()
            .trim()
            .toLowerCase()
            .regex(/^[a-z0-9.-]+\.[a-z]{2,}$/, "Must be a valid university domain (e.g. hnu.edu.ph)"),
        OTP_HMAC_SECRET: z.string().trim().min(32, "Must be at least 32 characters"),
        UPLOAD_INTENT_SECRET: z.string().trim().min(32, "Must be at least 32 characters"),

        // Google Drive API v3 (OAuth2 Refresh Token)
        GOOGLE_DRIVE_CLIENT_ID: z.string().trim().min(1, "Required"),
        GOOGLE_DRIVE_CLIENT_SECRET: z.string().trim().min(1, "Required"),
        GOOGLE_DRIVE_REFRESH_TOKEN: z.string().trim().min(1, "Required"),
        GOOGLE_DRIVE_ROOT_FOLDER_ID: z
            .string()
            .trim()
            .min(1, "Required")
            .regex(
                DRIVE_FOLDER_ID_RE,
                "Must be a raw Google Drive folder ID (not a full URL or query string)",
            ),
        DRIVE_SHARE_MODE: z.enum(["domain", "unlisted"]).default("domain"),
        MAX_UPLOAD_SIZE_BYTES: z.coerce.number().int().positive().default(15_728_640),

        // Runtime flags
        NODE_ENV: optionalNonEmptyString,
        CI: optionalNonEmptyString,

        // Transactional Email Adapter
        EMAIL_PROVIDER: z.enum(["console", "resend", "smtp"]).default("console"),
        EMAIL_FROM: z.string().trim().min(1).default("SYComP OMS <no-reply@sycomp.local>"),
        RESEND_API_KEY: optionalNonEmptyString,
        SMTP_HOST: optionalNonEmptyString,
        SMTP_PORT: z.preprocess(
            (val) => (val === "" || val === undefined ? undefined : val),
            z.coerce.number().int().positive().optional(),
        ),
        SMTP_USER: optionalNonEmptyString,
        SMTP_PASS: optionalNonEmptyString,

        // Web Push Notifications (Optional — all-or-none)
        VAPID_PUBLIC_KEY: optionalNonEmptyString,
        VAPID_PRIVATE_KEY: optionalNonEmptyString,
        VAPID_SUBJECT: optionalNonEmptyString,
    })
    .superRefine((data, ctx) => {
        if (data.EMAIL_PROVIDER === "console" && data.NODE_ENV === "production" && data.CI !== "true") {
            ctx.addIssue({
                code: "custom",
                path: ["EMAIL_PROVIDER"],
                message: "Cannot use 'console' email provider in production",
            });
        }
        if (data.EMAIL_PROVIDER === "resend" && !data.RESEND_API_KEY) {
            ctx.addIssue({
                code: "custom",
                path: ["RESEND_API_KEY"],
                message: "Required when EMAIL_PROVIDER is 'resend'",
            });
        }
        if (data.EMAIL_PROVIDER === "smtp") {
            const requiredSmtp = ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS"] as const;
            for (const key of requiredSmtp) {
                if (!data[key]) {
                    ctx.addIssue({
                        code: "custom",
                        path: [key],
                        message: "Required when EMAIL_PROVIDER is 'smtp'",
                    });
                }
            }
        }

        validateVapidFields(data, ctx);
    });

export type Env = z.infer<typeof envSchema>;

export function parseEnv(source: Record<string, string | undefined> = process.env): Env {
    const parsed = envSchema.safeParse(source);

    if (!parsed.success) {
        const issues = parsed.error.issues
            .map((issue) => `  - ${issue.path.join(".") || "env"}: ${issue.message}`)
            .join("\n");

        throw new Error(`Invalid or missing environment variables:\n${issues}`);
    }

    return parsed.data;
}

let cachedEnv: Env | undefined;

export function getEnv(): Env {
    if (!cachedEnv) {
        cachedEnv = parseEnv(process.env);
    }

    return cachedEnv;
}

export function resetEnvCache(): void {
    cachedEnv = undefined;
}

export function getVapidConfig(
    source: Record<string, string | undefined> = process.env,
): VapidConfig | null {
    const parsed = vapidConfigSchema.safeParse(source);
    if (!parsed.success) {
        const issues = parsed.error.issues
            .map((issue) => `  - ${issue.path.join(".") || "env"}: ${issue.message}`)
            .join("\n");
        throw new Error(`Invalid or incomplete VAPID environment variables:\n${issues}`);
    }

    const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT } = parsed.data;
    if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY || !VAPID_SUBJECT) {
        return null;
    }

    return {
        publicKey: VAPID_PUBLIC_KEY,
        privateKey: VAPID_PRIVATE_KEY,
        subject: VAPID_SUBJECT,
    };
}
