import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token";
const DRIVE_API_BASE = "https://www.googleapis.com/drive/v3";
const DRIVE_UPLOAD_BASE = "https://www.googleapis.com/upload/drive/v3";
const BACKUP_PROP_KEY = "sycompBackup";
const BACKUP_PROP_VALUE = "true";
const DEFAULT_RETENTION_DAYS = 30;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

const REQUIRED_ENV_KEYS = [
    "GOOGLE_DRIVE_CLIENT_ID",
    "GOOGLE_DRIVE_CLIENT_SECRET",
    "GOOGLE_DRIVE_REFRESH_TOKEN",
    "BACKUP_DRIVE_FOLDER_ID",
];

/**
 * @param {string} value
 * @returns {string}
 */
function escapeDriveQueryLiteral(value) {
    return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

/**
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 * @returns {{
 *   clientId: string;
 *   clientSecret: string;
 *   refreshToken: string;
 *   folderId: string;
 *   retentionDays: number;
 * }}
 */
export function readBackupConfig(env = process.env) {
    const missing = REQUIRED_ENV_KEYS.filter((key) => {
        const value = env[key];
        return typeof value !== "string" || value.trim().length === 0;
    });

    if (missing.length > 0) {
        throw new Error(`Missing required backup environment variables: ${missing.join(", ")}`);
    }

    const rawRetention = env.BACKUP_RETENTION_DAYS;
    let retentionDays = DEFAULT_RETENTION_DAYS;
    if (typeof rawRetention === "string" && rawRetention.trim().length > 0) {
        const trimmed = rawRetention.trim();
        if (!/^[1-9][0-9]*$/.test(trimmed)) {
            throw new Error("BACKUP_RETENTION_DAYS must be a positive integer.");
        }
        retentionDays = Number(trimmed);
        if (!Number.isSafeInteger(retentionDays) || retentionDays < 1) {
            throw new Error("BACKUP_RETENTION_DAYS must be a positive safe integer.");
        }
    }

    return {
        clientId: String(env.GOOGLE_DRIVE_CLIENT_ID).trim(),
        clientSecret: String(env.GOOGLE_DRIVE_CLIENT_SECRET).trim(),
        refreshToken: String(env.GOOGLE_DRIVE_REFRESH_TOKEN).trim(),
        folderId: String(env.BACKUP_DRIVE_FOLDER_ID).trim(),
        retentionDays,
    };
}

/**
 * @param {string} filePath
 * @returns {{ resolvedPath: string; filename: string; sizeBytes: number }}
 */
function inspectBackupFile(filePath) {
    if (typeof filePath !== "string" || filePath.trim().length === 0) {
        throw new Error("Backup file path argument is required.");
    }

    const resolvedPath = path.resolve(filePath);
    let stats;
    try {
        stats = statSync(resolvedPath);
    } catch {
        throw new Error(`Backup file does not exist or cannot be read: ${path.basename(filePath)}`);
    }

    if (!stats.isFile() || stats.size <= 0) {
        throw new Error(`Backup file must be a non-empty regular file: ${path.basename(filePath)}`);
    }

    return {
        resolvedPath,
        filename: path.basename(resolvedPath),
        sizeBytes: stats.size,
    };
}

/**
 * @param {{
 *   clientId: string;
 *   clientSecret: string;
 *   refreshToken: string;
 *   fetchFn?: typeof fetch;
 * }} input
 * @returns {Promise<string>}
 */
export async function refreshAccessToken({
    clientId,
    clientSecret,
    refreshToken,
    fetchFn = fetch,
}) {
    const body = new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: "refresh_token",
    });

    const res = await fetchFn(OAUTH_TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
    });

    if (!res.ok) {
        throw new Error(`Google OAuth2 token refresh failed with status ${res.status}.`);
    }

    const payload = /** @type {{ access_token?: unknown }} */ (await res.json());
    if (typeof payload.access_token !== "string" || payload.access_token.trim().length === 0) {
        throw new Error("Google OAuth2 token response did not include an access token.");
    }

    return payload.access_token;
}

/**
 * @param {{
 *   filePath: string;
 *   folderId: string;
 *   accessToken: string;
 *   fetchFn?: typeof fetch;
 * }} input
 * @returns {Promise<{ fileId: string; filename: string; sizeBytes: number }>}
 */
export async function uploadBackupToDrive({ filePath, folderId, accessToken, fetchFn = fetch }) {
    const { resolvedPath, filename, sizeBytes } = inspectBackupFile(filePath);
    const fileBuffer = readFileSync(resolvedPath);

    const initRes = await fetchFn(
        `${DRIVE_UPLOAD_BASE}/files?uploadType=resumable&fields=id,name,size&supportsAllDrives=true`,
        {
            method: "POST",
            headers: {
                Authorization: `Bearer ${accessToken}`,
                "Content-Type": "application/json; charset=UTF-8",
                "X-Upload-Content-Type": "application/octet-stream",
                "X-Upload-Content-Length": String(sizeBytes),
            },
            body: JSON.stringify({
                name: filename,
                mimeType: "application/octet-stream",
                parents: [folderId],
                appProperties: {
                    [BACKUP_PROP_KEY]: BACKUP_PROP_VALUE,
                },
            }),
        },
    );

    if (!initRes.ok) {
        throw new Error(
            `Google Drive resumable upload initiation failed with status ${initRes.status}.`,
        );
    }

    const uploadUrl = initRes.headers.get("location")?.trim();
    if (!uploadUrl) {
        throw new Error("Google Drive did not return a resumable upload location URI.");
    }

    let parsedUploadUrl;
    try {
        parsedUploadUrl = new URL(uploadUrl);
    } catch {
        throw new Error("Google Drive returned an invalid resumable upload URI.");
    }

    if (parsedUploadUrl.protocol !== "https:") {
        throw new Error("Google Drive resumable upload URI must use https.");
    }

    const uploadRes = await fetchFn(uploadUrl, {
        method: "PUT",
        headers: {
            "Content-Type": "application/octet-stream",
            "Content-Length": String(sizeBytes),
        },
        body: fileBuffer,
    });

    if (!uploadRes.ok) {
        throw new Error(`Google Drive backup upload failed with status ${uploadRes.status}.`);
    }

    const uploaded = /** @type {{ id?: unknown }} */ (await uploadRes.json());
    if (typeof uploaded.id !== "string" || uploaded.id.trim().length === 0) {
        throw new Error("Google Drive upload response did not include a file ID.");
    }

    return {
        fileId: uploaded.id,
        filename,
        sizeBytes,
    };
}

/**
 * @param {{
 *   folderId: string;
 *   accessToken: string;
 *   retentionDays?: number;
 *   protectFileId: string;
 *   nowMs?: number;
 *   fetchFn?: typeof fetch;
 * }} input
 * @returns {Promise<{ deletedIds: string[]; deletedCount: number }>}
 */
export async function pruneExpiredBackups({
    folderId,
    accessToken,
    retentionDays = DEFAULT_RETENTION_DAYS,
    protectFileId,
    nowMs = Date.now(),
    fetchFn = fetch,
}) {
    const escapedFolderId = escapeDriveQueryLiteral(folderId);
    const query = `'${escapedFolderId}' in parents and trashed=false and appProperties has { key='${BACKUP_PROP_KEY}' and value='${BACKUP_PROP_VALUE}' }`;
    const cutoffMs = nowMs - retentionDays * MS_PER_DAY;
    /** @type {string[]} */
    const deletedIds = [];
    /** @type {string | undefined} */
    let pageToken;

    do {
        const params = new URLSearchParams({
            q: query,
            fields: "nextPageToken,files(id,name,createdTime,appProperties)",
            pageSize: "100",
            supportsAllDrives: "true",
            includeItemsFromAllDrives: "true",
        });
        if (pageToken) {
            params.set("pageToken", pageToken);
        }

        const listRes = await fetchFn(`${DRIVE_API_BASE}/files?${params.toString()}`, {
            method: "GET",
            headers: {
                Authorization: `Bearer ${accessToken}`,
            },
        });

        if (!listRes.ok) {
            throw new Error(`Google Drive backup listing failed with status ${listRes.status}.`);
        }

        const payload =
            /** @type {{ nextPageToken?: string; files?: Array<{ id?: string; createdTime?: string; appProperties?: Record<string, string> }> }} */ (
                await listRes.json()
            );

        for (const file of payload.files ?? []) {
            if (!file.id || file.id === protectFileId) {
                continue;
            }
            if (file.appProperties?.[BACKUP_PROP_KEY] !== BACKUP_PROP_VALUE) {
                continue;
            }
            const createdMs =
                typeof file.createdTime === "string" ? Date.parse(file.createdTime) : Number.NaN;
            if (!Number.isFinite(createdMs) || createdMs >= cutoffMs) {
                continue;
            }

            const deleteRes = await fetchFn(
                `${DRIVE_API_BASE}/files/${encodeURIComponent(file.id)}?supportsAllDrives=true`,
                {
                    method: "DELETE",
                    headers: {
                        Authorization: `Bearer ${accessToken}`,
                    },
                },
            );

            if (!deleteRes.ok && deleteRes.status !== 404) {
                throw new Error(
                    `Google Drive backup deletion failed with status ${deleteRes.status}.`,
                );
            }

            deletedIds.push(file.id);
        }

        pageToken =
            typeof payload.nextPageToken === "string" && payload.nextPageToken.length > 0
                ? payload.nextPageToken
                : undefined;
    } while (pageToken);

    return { deletedIds, deletedCount: deletedIds.length };
}

/**
 * @param {{
 *   filePath: string;
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>;
 *   fetchFn?: typeof fetch;
 *   nowMs?: number;
 *   log?: (...args: unknown[]) => void;
 * }} input
 * @returns {Promise<{
 *   fileId: string;
 *   filename: string;
 *   sizeBytes: number;
 *   deletedIds: string[];
 *   prunedCount: number;
 * }>}
 */
export async function runDriveBackupUpload({
    filePath,
    env = process.env,
    fetchFn = fetch,
    nowMs = Date.now(),
    log = console.log,
}) {
    inspectBackupFile(filePath);
    const config = readBackupConfig(env);
    const accessToken = await refreshAccessToken({
        clientId: config.clientId,
        clientSecret: config.clientSecret,
        refreshToken: config.refreshToken,
        fetchFn,
    });

    const uploaded = await uploadBackupToDrive({
        filePath,
        folderId: config.folderId,
        accessToken,
        fetchFn,
    });

    const pruned = await pruneExpiredBackups({
        folderId: config.folderId,
        accessToken,
        retentionDays: config.retentionDays,
        protectFileId: uploaded.fileId,
        nowMs,
        fetchFn,
    });

    log(
        `[backup-upload] Uploaded ${uploaded.filename} (${uploaded.sizeBytes} bytes, driveFileId=${uploaded.fileId}); pruned=${pruned.deletedCount}.`,
    );

    return {
        fileId: uploaded.fileId,
        filename: uploaded.filename,
        sizeBytes: uploaded.sizeBytes,
        deletedIds: pruned.deletedIds,
        prunedCount: pruned.deletedCount,
    };
}

function isMainModule() {
    if (!process.argv[1]) {
        return false;
    }
    const entryPath = path.resolve(process.argv[1]);
    const currentPath = path.resolve(fileURLToPath(import.meta.url));
    return process.platform === "win32"
        ? entryPath.toLowerCase() === currentPath.toLowerCase()
        : entryPath === currentPath;
}

if (isMainModule()) {
    const filePath = process.argv[2] ?? "";
    runDriveBackupUpload({ filePath }).catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`[backup-upload] ${message}`);
        process.exit(1);
    });
}
