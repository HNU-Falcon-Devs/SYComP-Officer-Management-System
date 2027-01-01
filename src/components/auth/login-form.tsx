"use client";

import { useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertCircle, Loader2, LogIn } from "lucide-react";
import { toast } from "sonner";
import { ROUTES } from "@/config/routes";
import { BrandMark } from "@/components/shells/brand-mark";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "./password-input";
import { validateLoginForm } from "./validation";

interface LoginFormProps {
    nextPath?: string | null;
}

export function LoginForm({ nextPath }: LoginFormProps) {
    const router = useRouter();
    const formRef = useRef<HTMLFormElement>(null);
    const [studentIdNumber, setStudentIdNumber] = useState("");
    const [password, setPassword] = useState("");
    const [submitting, setSubmitting] = useState(false);
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const [fieldErrors, setFieldErrors] = useState<
        Partial<Record<"studentIdNumber" | "password", string>>
    >({});

    async function handleSubmit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        setErrorMessage(null);

        const validation = validateLoginForm({ studentIdNumber, password });
        if (validation) {
            setFieldErrors(validation.fieldErrors);
            setErrorMessage(validation.summary);
            formRef.current?.querySelector<HTMLInputElement>(`#${validation.firstInvalidId}`)?.focus();
            return;
        }

        setFieldErrors({});
        setSubmitting(true);

        try {
            const response = await fetch(ROUTES.api.auth.login, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    studentIdNumber: studentIdNumber.trim(),
                    password,
                    ...(nextPath ? { next: nextPath } : {}),
                }),
            });

            const payload = (await response.json()) as {
                data?: { redirectTo: string };
                error?: { code?: string; message?: string; details?: { redirectTo?: string } };
            };

            if (!response.ok) {
                if (payload.error?.code === "ACCOUNT_HOLD" && payload.error.details?.redirectTo) {
                    router.push(payload.error.details.redirectTo);
                    return;
                }
                setErrorMessage(payload.error?.message ?? "Unable to sign in. Please try again.");
                return;
            }

            toast.success("Signed in to SYComP OMS.");
            router.push(payload.data?.redirectTo ?? ROUTES.portal.home);
            router.refresh();
        } catch {
            setErrorMessage("Network error. Check your internet connection and try again.");
        } finally {
            setSubmitting(false);
        }
    }

    return (
        <Card className="w-full max-w-md">
            <CardHeader>
                <BrandMark className="mb-1 size-12" />
                <h1 className="text-2xl font-semibold tracking-tight">Sign in to SYComP OMS</h1>
                <CardDescription>
                    Use your Student ID number and password provisioned for the active semester.
                </CardDescription>
            </CardHeader>
            <CardContent>
                <form ref={formRef} onSubmit={handleSubmit} className="flex flex-col gap-4" noValidate>
                    {errorMessage ? (
                        <div
                            role="alert"
                            aria-live="polite"
                            className="flex items-start gap-2.5 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-xs font-medium text-destructive"
                        >
                            <AlertCircle className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                            <span>{errorMessage}</span>
                        </div>
                    ) : null}

                    <div className="flex flex-col gap-1.5">
                        <label htmlFor="student-id" className="text-xs font-medium text-foreground">
                            Student ID Number
                        </label>
                        <Input
                            id="student-id"
                            name="studentIdNumber"
                            autoComplete="username"
                            placeholder="2024-01234"
                            className="font-mono"
                            value={studentIdNumber}
                            onChange={(e) => {
                                setStudentIdNumber(e.target.value);
                                if (fieldErrors.studentIdNumber) {
                                    setFieldErrors((prev) => ({
                                        ...prev,
                                        studentIdNumber: undefined,
                                    }));
                                }
                            }}
                            aria-invalid={Boolean(fieldErrors.studentIdNumber)}
                            aria-describedby={
                                fieldErrors.studentIdNumber ? "student-id-error" : undefined
                            }
                            required
                        />
                        {fieldErrors.studentIdNumber ? (
                            <p id="student-id-error" className="text-xs font-medium text-destructive">
                                {fieldErrors.studentIdNumber}
                            </p>
                        ) : null}
                    </div>

                    <div className="flex flex-col gap-1.5">
                        <div className="flex items-center justify-between">
                            <label htmlFor="password" className="text-xs font-medium text-foreground">
                                Password
                            </label>
                            <Link
                                href={ROUTES.auth.forgotPassword}
                                className="text-xs font-medium text-primary hover:underline dark:text-brand-accent"
                            >
                                Forgot password?
                            </Link>
                        </div>
                        <PasswordInput
                            id="password"
                            name="password"
                            fieldLabel="password"
                            autoComplete="current-password"
                            value={password}
                            onChange={(e) => {
                                setPassword(e.target.value);
                                if (fieldErrors.password) {
                                    setFieldErrors((prev) => ({
                                        ...prev,
                                        password: undefined,
                                    }));
                                }
                            }}
                            disabled={submitting}
                            aria-invalid={Boolean(fieldErrors.password)}
                            aria-describedby={fieldErrors.password ? "password-error" : undefined}
                            required
                        />
                        {fieldErrors.password ? (
                            <p id="password-error" className="text-xs font-medium text-destructive">
                                {fieldErrors.password}
                            </p>
                        ) : null}
                    </div>

                    <Button type="submit" disabled={submitting} className="mt-1 w-full">
                        {submitting ? (
                            <Loader2 className="size-4 animate-spin" strokeWidth={1.75} aria-hidden="true" />
                        ) : (
                            <LogIn className="size-4" strokeWidth={1.75} aria-hidden="true" />
                        )}
                        <span>{submitting ? "Signing in..." : "Sign in"}</span>
                    </Button>

                    <p className="text-xs leading-relaxed text-muted-foreground">
                        First-time login uses your normalized surname plus Student ID (example:{" "}
                        <span className="font-mono text-foreground">delacruz2024-01234</span>).
                    </p>
                </form>
            </CardContent>
        </Card>
    );
}
