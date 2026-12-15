/// <reference lib="webworker" />
import { Serwist, type PrecacheEntry } from "serwist";

declare const self: ServiceWorkerGlobalScope & {
    __SW_MANIFEST: (PrecacheEntry | string)[];
};

const worker: Serwist = new Serwist({
    precacheEntries: self.__SW_MANIFEST,
    precacheOptions: { cleanURLs: false, directoryIndex: null, ignoreURLParametersMatching: [] },
    runtimeCaching: [
        {
            matcher: ({ request, sameOrigin, url }) =>
                sameOrigin &&
                request.mode === "navigate" &&
                request.destination === "document" &&
                !/^\/api(?:\/|$)/.test(url.pathname) &&
                !request.headers.has("RSC") &&
                !url.searchParams.has("_rsc") &&
                !request.headers.has("Next-Router-Prefetch") &&
                !request.headers.get("Sec-Purpose")?.includes("prefetch"),
            handler: async ({ request }) => {
                try {
                    return await fetch(request);
                } catch {
                    return (await worker.matchPrecache("/offline.html")) ?? Response.error();
                }
            },
        },
    ],
});

worker.addEventListeners();
