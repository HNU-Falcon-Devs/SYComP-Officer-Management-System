import type { SystemRole } from "@/config/permissions";

export const NOTIFICATION_CATEGORIES = [
    "ANNOUNCEMENT_PUBLISHED",
    "EVENT_PUBLISHED",
    "PROPOSAL_SUBMITTED",
    "PROPOSAL_REVIEWED",
    "TASK_ASSIGNED",
    "TASK_UPDATED",
] as const;

export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

export const NOTIFICATION_VISIBILITIES = ["ALL_MEMBERS", "OFFICERS_ONLY"] as const;

export type NotificationVisibility = (typeof NOTIFICATION_VISIBILITIES)[number];

export const NOTIFICATION_AUDIENCE_SCOPES = [
    "ALL_MEMBERS",
    "OFFICERS_ONLY",
    "EXECUTIVES_ONLY",
] as const;

export type NotificationAudienceScope = (typeof NOTIFICATION_AUDIENCE_SCOPES)[number];

export interface NotificationDto {
    id: string;
    academicTermId: string | null;
    category: NotificationCategory;
    visibility: NotificationVisibility;
    title: string;
    body: string;
    actionUrl: string;
    entityType: string;
    entityId: string;
    actorId: string | null;
    readAt: string | null;
    createdAt: string;
}

export type NotificationFeedFilter = "all" | "unread";

export interface NotificationFeedQuery {
    filter: NotificationFeedFilter;
    limit: number;
    cursor?: string;
}

export interface NotificationFeedResponseDto {
    items: NotificationDto[];
    nextCursor: string | null;
    unreadCount: number;
}

export type MarkNotificationsReadInput =
    | { mode: "single"; notificationId: string }
    | { mode: "all" };

export interface MarkNotificationsReadResultDto {
    updatedCount: number;
    unreadCount: number;
}

export interface NotificationRecipientInput {
    userId: string;
    actionUrl: string;
}

export interface EligibleRecipient {
    userId: string;
    systemRole: SystemRole;
}

export interface PendingPushItem {
    notificationId: string;
    userId: string;
    category: NotificationCategory;
    visibility: NotificationVisibility;
    title: string;
    body: string;
    actionUrl: string;
    entityType: string;
    entityId: string;
    createdAt: string;
}

export interface PendingPushBatch {
    items: PendingPushItem[];
}

export interface PushClientPayload {
    notificationId: string;
    category: NotificationCategory;
    title: string;
    body: string;
    actionUrl: string;
    tag: string;
    createdAt: string;
}

export interface PushSubscriptionDeviceDto {
    id: string;
    deviceLabel: string | null;
    endpointHash: string;
    createdAt: string;
    lastSuccessAt: string | null;
}

export interface PushSubscriptionStatusDto {
    pushEnabled: boolean;
    vapidPublicKey: string | null;
    activeDeviceCount: number;
    devices: PushSubscriptionDeviceDto[];
}

export interface RegisterPushSubscriptionInput {
    endpoint: string;
    keys: {
        p256dh: string;
        auth: string;
    };
    deviceLabel?: string;
}

export type DeletePushSubscriptionSelector =
    | { endpoint: string }
    | { subscriptionId: string }
    | { allDevices: true };
