"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Download, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { BrandMark } from "./brand-mark";

interface InstallEvent extends Event {
    prompt(): Promise<void>;
    userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

const InstallContext = createContext<{
    install?: () => void;
    installed: boolean;
    dismissed: boolean;
    dismiss: () => void;
} | null>(null);

export function PwaRegistration({ children }: { children: ReactNode }) {
    const [prompt, setPrompt] = useState<InstallEvent>();
    const [installed, setInstalled] = useState(false);
    const [dismissed, setDismissed] = useState(false);

    useEffect(() => {
        if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;

        const standalone = window.matchMedia("(display-mode: standalone)");
        function onInstalled() {
            setInstalled(true);
            setPrompt(undefined);
        }
        function onPrompt(event: Event) {
            event.preventDefault();
            setPrompt(event as InstallEvent);
        }
        if (standalone.matches || ("standalone" in navigator && navigator.standalone))
            onInstalled();
        window.addEventListener("beforeinstallprompt", onPrompt);
        window.addEventListener("appinstalled", onInstalled);
        navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
            console.warn("SYComP offline support is unavailable.");
        });
        return () => {
            window.removeEventListener("beforeinstallprompt", onPrompt);
            window.removeEventListener("appinstalled", onInstalled);
        };
    }, []);

    async function install() {
        if (!prompt) return;
        setPrompt(undefined);
        setDismissed(true);
        try {
            await prompt.prompt();
            await prompt.userChoice;
        } catch {
            // The event is single-use. Account still offers browser menu instructions.
        }
    }

    return (
        <InstallContext.Provider
            value={{
                install: prompt ? install : undefined,
                installed,
                dismissed,
                dismiss: () => setDismissed(true),
            }}
        >
            {children}
        </InstallContext.Provider>
    );
}

export function InstallApp({ mobile = false }: { mobile?: boolean }) {
    const state = useContext(InstallContext);
    if (!state || state.installed || (mobile && (!state.install || state.dismissed))) return null;

    if (mobile) {
        return (
            <div className="flex items-center justify-between border-b bg-card px-4 py-1 md:hidden">
                <Button variant="ghost" className="sm:min-h-11" onClick={state.install}>
                    <Download className="size-4" aria-hidden="true" />
                    Install SYComP OMS
                </Button>
                <Button
                    variant="ghost"
                    size="icon"
                    className="sm:size-11"
                    aria-label="Dismiss install prompt"
                    onClick={state.dismiss}
                >
                    <X className="size-4" aria-hidden="true" />
                </Button>
            </div>
        );
    }

    return (
        <section
            aria-label="App installation"
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-4"
        >
            <div className="flex min-w-0 flex-1 basis-64 items-start gap-3">
                <BrandMark className="mt-0.5 size-10" />
                <div className="min-w-0 flex-1">
                    <h2 className="font-semibold">Install App</h2>
                    <p className="mt-1 text-sm text-muted-foreground" role="status">
                        {state.install
                            ? "Open SYComP OMS directly from your device."
                            : "Choose Install app in your browser menu if available. On iPhone or iPad, open Safari, tap Share, then Add to Home Screen."}
                    </p>
                </div>
            </div>
            {state.install && (
                <Button variant="secondary" className="sm:min-h-11" onClick={state.install}>
                    <Download className="size-4" aria-hidden="true" />
                    Install App
                </Button>
            )}
        </section>
    );
}
