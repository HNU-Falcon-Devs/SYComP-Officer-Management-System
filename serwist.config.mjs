import { serwist } from "@serwist/next/config";

function normalizeDistDir(distDir = ".next") {
    let normalized = distDir.startsWith("/") ? distDir.slice(1) : distDir;
    if (!normalized.endsWith("/")) {
        normalized += "/";
    }
    return normalized;
}

const config = await serwist.withNextConfig((nextConfig) => {
    const distDir = normalizeDistDir(nextConfig.distDir);

    return {
        swSrc: "src/app/sw.ts",
        swDest: "public/sw.js",
        precachePrerendered: false,
        globPatterns: [
            `${distDir}static/**/*.{js,css,ico,apng,png,avif,jpg,jpeg,gif,svg,webp,woff,woff2,ttf,otf}`,
            "public/offline.html",
            "public/icons/**/*.{png,svg,ico,webp}",
            "public/brand/**/*.{png,svg,webp}",
        ],
        esbuildOptions: {
            format: "iife",
        },
    };
});

// Upstream @serwist/next strips ".html" before stripping "public/", turning "public/offline.html" into "/public/offline".
config.manifestTransforms = [
    ...(config.manifestTransforms ?? []),
    (manifestEntries) => ({
        manifest: manifestEntries.map((entry) =>
            entry.url === "/public/offline" ? { ...entry, url: "/offline.html" } : entry,
        ),
        warnings: [],
    }),
];

export default config;
