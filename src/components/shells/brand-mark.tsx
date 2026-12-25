import Image from "next/image";
import { cn } from "@/lib/utils";

export function BrandMark({ className }: { className?: string }) {
    return (
        <Image
            src="/icons/icon-192.png"
            alt=""
            width={32}
            height={32}
            unoptimized
            loading="eager"
            aria-hidden="true"
            className={cn("size-8 shrink-0 rounded-full object-contain", className)}
        />
    );
}
