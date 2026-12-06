export type ApiFetchResult<T> =
    | { ok: true; status: number; data: T }
    | {
          ok: false;
          status: number;
          code: string;
          message: string;
          details?: unknown;
          aborted?: boolean;
      };

export interface ApiFetchOptions extends RequestInit {
    fallbackError?: string;
}

function isAbortError(error: unknown): boolean {
    return error instanceof Error && error.name === "AbortError";
}

export async function apiFetch<T>(
    input: RequestInfo | URL,
    options?: ApiFetchOptions,
): Promise<ApiFetchResult<T>> {
    const { fallbackError, ...init } = options ?? {};

    let response: Response;
    try {
        response = await fetch(input, init);
    } catch (error) {
        if (isAbortError(error)) {
            return {
                ok: false,
                status: 0,
                code: "ABORTED",
                message: "Request cancelled.",
                aborted: true,
            };
        }
        return {
            ok: false,
            status: 0,
            code: "NETWORK_ERROR",
            message: fallbackError ?? "Network request failed. Check your connection and try again.",
        };
    }

    if (response.status === 204) {
        return { ok: true, status: 204, data: undefined as T };
    }

    let payload: {
        data?: T;
        error?: { code?: string; message?: string; details?: unknown };
    } | null = null;

    try {
        payload = (await response.json()) as {
            data?: T;
            error?: { code?: string; message?: string; details?: unknown };
        };
    } catch {
        return {
            ok: false,
            status: response.status,
            code: "INVALID_RESPONSE",
            message:
                fallbackError ??
                (response.status >= 500
                    ? "Server error. Please try again shortly."
                    : "Received an invalid response from the server."),
        };
    }

    if (!response.ok || !payload || payload.data === undefined) {
        return {
            ok: false,
            status: response.status,
            code: payload?.error?.code ?? "REQUEST_FAILED",
            message:
                payload?.error?.message ??
                fallbackError ??
                (response.status >= 500
                    ? "Server error. Please try again shortly."
                    : "Request failed."),
            details: payload?.error?.details,
        };
    }

    return { ok: true, status: response.status, data: payload.data };
}
